import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import ts from "typescript";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ss-db-client-"));

function resolveLocal(base) {
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, path.join(base, "index.ts")]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return pathToFileURL(c).href;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const url = resolveLocal(path.join(ROOT_DIR, specifier.slice(2)));
      if (url) return { url, shortCircuit: true };
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const url = resolveLocal(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
      if (url) return { url, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const transpiled = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
        fileName: filePath,
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true, isolatedModules: true },
      });
      return { format: "module", source: transpiled.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { convertPlaceholdersToPostgres, translateSqliteToPostgres } = await import("../db/dialect.ts");
const { createSqliteDbClient } = await import("../db/sqlite-adapter.ts");
const { createPostgresDbClient } = await import("../db/postgres-adapter.ts");

after(() => {
  try { fs.rmSync(TEMP_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
});

test("dialect converts placeholders and SQLite idioms safely without corrupting literals or comments", () => {
  const sql = `
    SELECT id, '?' AS literal_q, "col?name" -- comment with ?
    /* block ? LIKE */
    FROM subjects
    WHERE title LIKE ? AND note NOT LIKE ? AND created_at <= datetime('now')
  `;
  const pgSql = translateSqliteToPostgres(sql);
  assert.ok(pgSql.includes("'?' AS literal_q"));
  assert.ok(pgSql.includes('"col?name"'));
  assert.ok(pgSql.includes("comment with ?"));
  assert.ok(pgSql.includes("/* block ? LIKE */"));
  assert.ok(pgSql.includes("title ILIKE $1"));
  assert.ok(pgSql.includes("note NOT ILIKE $2"));
  assert.ok(pgSql.includes("CURRENT_TIMESTAMP::text"));

  const ignoreSql = translateSqliteToPostgres(
    "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?);"
  );
  assert.equal(
    ignoreSql,
    "INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING;"
  );

  const explicitConflict = translateSqliteToPostgres(
    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING"
  );
  assert.equal((explicitConflict.match(/ON CONFLICT/gi) || []).length, 1);
  assert.equal(convertPlaceholdersToPostgres("SELECT ?, '?'"), "SELECT $1, '?'");
});

test("sqlite-adapter executes CRUD, nested savepoint transactions, rollback, and FTS5 search", async () => {
  const raw = new Database(path.join(TEMP_DIR, "t.db"));
  raw.exec(`
    CREATE TABLE items (id TEXT PRIMARY KEY, title TEXT NOT NULL);
    CREATE TABLE subjects (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, domain_category TEXT);
    CREATE TABLE chunks (id TEXT PRIMARY KEY, material_id TEXT, source_id TEXT);
    CREATE TABLE study_materials (id TEXT PRIMARY KEY, is_active INTEGER DEFAULT 1);
    CREATE VIRTUAL TABLE search_index USING fts5(entity_type UNINDEXED, entity_id UNINDEXED, subject_id UNINDEXED, chunk_id UNINDEXED, title, body);
  `);
  const client = createSqliteDbClient(raw);
  assert.equal(client.dialect, "sqlite");

  const r1 = await client.execute("INSERT INTO items (id, title) VALUES (?, ?)", ["a", "Alpha"]);
  assert.equal(r1.changes, 1);
  assert.equal((await client.queryOne("SELECT title FROM items WHERE id = ?", ["a"])).title, "Alpha");

  await client.transaction(async (tx) => {
    await tx.execute("INSERT INTO items (id, title) VALUES (?, ?)", ["b", "Beta"]);
    await assert.rejects(
      tx.transaction(async (inner) => {
        await inner.execute("INSERT INTO items (id, title) VALUES (?, ?)", ["c", "Gamma"]);
        throw new Error("boom");
      })
    );
  });

  const rows = await client.query("SELECT id FROM items ORDER BY id ASC");
  assert.deepEqual(rows.map((r) => r.id), ["a", "b"]);

  await client.execute("INSERT INTO subjects VALUES (?, ?, ?, ?)", ["s1", "u1", "Constitutional Law", "legal"]);
  await client.execute("INSERT INTO search_index VALUES ('chunk', 'c1', 's1', 'c1', 'Article 21', 'Right to life and liberty')");
  const hits = await client.searchFullText("liberty", { userId: "u1", limit: 5 });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].subject_title, "Constitutional Law");
  assert.equal((await client.searchFullText("liberty", { userId: "u2" })).length, 0);
  raw.close();
});

test("postgres-adapter translates SQL, manages transactions/savepoints, and executes tsvector FTS", async () => {
  const executed = [];
  const fakeClient = {
    async query(text, params) {
      executed.push({ text: text.replace(/\s+/g, " ").trim(), params });
      if (text.includes("websearch_to_tsquery")) {
        return {
          rowCount: 1,
          rows: [{
            entity_type: "chunk", entity_id: "c1", subject_id: "s1", chunk_id: "c1",
            title: "Art 21", snippet: "[[MARK]]liberty[[/MARK]]", rank: 0.5,
            subject_title: "Law", domain_category: "legal",
          }],
        };
      }
      return { rowCount: 1, rows: [{ id: "1" }] };
    },
    release() {},
  };
  const fakePool = { async connect() { return fakeClient; } };

  const pg = createPostgresDbClient(fakePool);
  assert.equal(pg.dialect, "postgres");

  const run = await pg.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", ["k", "v"]);
  assert.equal(run.changes, 1);
  assert.ok(executed[0].text.includes("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT DO NOTHING"));

  await pg.transaction(async (tx) => {
    await tx.query("SELECT * FROM subjects WHERE title LIKE ?", ["%Law%"]);
    await assert.rejects(
      tx.transaction(async (inner) => {
        await inner.execute("DELETE FROM subjects WHERE id = ?", ["s1"]);
        throw new Error("nested abort");
      })
    );
  });

  const texts = executed.map((e) => e.text);
  assert.ok(texts.includes("BEGIN"));
  assert.ok(texts.some((t) => t.includes("title ILIKE $1")));
  assert.ok(texts.some((t) => t.startsWith("SAVEPOINT ")));
  assert.ok(texts.some((t) => t.startsWith("ROLLBACK TO SAVEPOINT ")));
  assert.ok(texts.includes("COMMIT"));

  const hits = await pg.searchFullText("liberty", { userId: "u1", subjectId: "s1", limit: 10 });
  assert.equal(hits.length, 1);
  assert.ok(executed[executed.length - 1].text.includes("websearch_to_tsquery"));
});

test("postgres-adapter batched transaction reuses a single pooled client with 1 BEGIN, 1 set_config, and 1 COMMIT", async () => {
  const { runWithUserScope } = await import("../db.ts");
  const { getActiveTxClient } = await import("../db/client.ts");

  let connectCount = 0;
  let releaseCount = 0;
  const executed = [];
  const fakeClient = {
    async query(text, params) {
      executed.push({ text: text.replace(/\s+/g, " ").trim(), params });
      return { rowCount: 1, rows: [{ id: "1" }] };
    },
    release() {
      releaseCount += 1;
    },
  };
  const fakePool = {
    async connect() {
      connectCount += 1;
      return fakeClient;
    },
  };

  const pg = createPostgresDbClient(fakePool);

  await runWithUserScope("user_batch_test", async () => {
    await pg.transaction(async (tx) => {
      assert.equal(getActiveTxClient(), tx);
      // Multiple sequential queries via tx
      await tx.query("SELECT * FROM subjects WHERE id = ?", ["s1"]);
      await tx.queryOne("SELECT * FROM sources WHERE subject_id = ?", ["s1"]);
      await tx.execute("UPDATE subjects SET title = ? WHERE id = ?", ["New", "s1"]);
      // Re-entrant query via root adapter reference captured before tx
      await pg.query("SELECT * FROM notes WHERE subject_id = ?", ["s1"]);
      await pg.queryOne("SELECT * FROM anomalies WHERE subject_id = ?", ["s1"]);
      // Re-entrant nested transaction via root adapter uses SAVEPOINT on same client
      await pg.transaction(async (inner) => {
        await inner.query("SELECT * FROM chunks WHERE subject_id = ?", ["s1"]);
      });
    });
  });

  const texts = executed.map((e) => e.text);
  assert.equal(connectCount, 1);
  assert.equal(releaseCount, 1);
  assert.equal(texts.filter((t) => t === "BEGIN").length, 1);
  assert.equal(
    texts.filter((t) => t === "SELECT set_config('app.current_user_id', $1, true)").length,
    1
  );
  assert.equal(texts.filter((t) => t === "COMMIT").length, 1);
  assert.equal(texts.filter((t) => t === "ROLLBACK").length, 0);
  assert.equal(texts.filter((t) => t.startsWith("SAVEPOINT ")).length, 1);
  assert.equal(texts.filter((t) => t.startsWith("RELEASE SAVEPOINT ")).length, 1);
});
