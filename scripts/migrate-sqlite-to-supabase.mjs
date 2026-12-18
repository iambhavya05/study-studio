#!/usr/bin/env node
/**
 * Idempotent SQLite -> Supabase Postgres data migration script.
 *
 * - Opens `data/study-studio.db` in read-only mode (`readonly: true`).
 * - Excludes `sqlite_%` internal tables and `search_index_%` FTS5 shadow tables.
 * - Sorts tables topologically (parents first) and handles cycles cleanly.
 * - In `--dry-run` mode: inspects schema, topological order, FTS skip, and row counts
 *   without requiring Postgres credentials or opening a network connection.
 * - In live mode (`--live` or omitting `--dry-run`): connects using `DIRECT_URL ?? DATABASE_URL`,
 *   runs inside a transaction with `SET LOCAL session_replication_role = 'replica'` (when permitted)
 *   or relies on topological insert order, batch-upserts with `ON CONFLICT DO NOTHING`, and prints
 *   exact `sqlite_count` vs `pg_count` per table.
 *
 * Usage:
 *   node scripts/migrate-sqlite-to-supabase.mjs --dry-run
 *   node scripts/migrate-sqlite-to-supabase.mjs --live [--batch-size 250] [--db data/study-studio.db]
 */

import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  let dbPath = path.join(ROOT_DIR, "data", "study-studio.db");
  let dryRun = argv.includes("--dry-run") || !argv.includes("--live");
  let batchSize = 250;

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--db" && argv[i + 1]) {
      dbPath = path.resolve(process.cwd(), argv[++i]);
    } else if (argv[i] === "--batch-size" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1000) {
        batchSize = parsed;
      }
    } else if (argv[i] === "--live") {
      dryRun = false;
    } else if (argv[i] === "--dry-run") {
      dryRun = true;
    }
  }

  return { dbPath, dryRun, batchSize };
}

function q(ident) {
  return `"${String(ident).replace(/"/g, '""')}"`;
}

function isSupabaseHost(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname.endsWith(".supabase.co") ||
      parsed.hostname.endsWith(".supabase.com") ||
      parsed.hostname.endsWith(".pooler.supabase.com")
    );
  } catch {
    return /supabase\.(co|com)/i.test(url);
  }
}

/**
 * Computes parent-first topological order via Kahn's algorithm.
 * Any remaining cyclic tables are appended deterministically in alphabetical order.
 */
function topologicalSort(tableNames, depsByTable) {
  const tableSet = new Set(tableNames);
  const inDegree = new Map();
  const children = new Map();

  for (const name of tableNames) {
    inDegree.set(name, 0);
    children.set(name, new Set());
  }

  for (const name of tableNames) {
    const rawDeps = depsByTable.get(name) || new Set();
    for (const dep of rawDeps) {
      if (dep === name || !tableSet.has(dep)) continue;
      if (!children.get(dep).has(name)) {
        children.get(dep).add(name);
        inDegree.set(name, inDegree.get(name) + 1);
      }
    }
  }

  const ready = tableNames.filter((n) => inDegree.get(n) === 0).sort((a, b) => a.localeCompare(b));
  const ordered = [];

  while (ready.length > 0) {
    const current = ready.shift();
    ordered.push(current);
    const nexts = [...children.get(current)].sort((a, b) => a.localeCompare(b));
    for (const next of nexts) {
      const deg = inDegree.get(next) - 1;
      inDegree.set(next, deg);
      if (deg === 0) {
        ready.push(next);
        ready.sort((a, b) => a.localeCompare(b));
      }
    }
  }

  const cyclicTables = tableNames
    .filter((n) => !ordered.includes(n))
    .sort((a, b) => a.localeCompare(b));
  return { ordered: [...ordered, ...cyclicTables], cyclicTables };
}

function getSqliteMetadata(db) {
  const allRows = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`
    )
    .all();

  const skippedShadowTables = [];
  const logicalTables = [];

  for (const row of allRows) {
    if (row.name.startsWith("search_index_")) {
      skippedShadowTables.push(row.name);
      continue;
    }
    logicalTables.push(row.name);
  }

  const depsByTable = new Map();
  const columnsByTable = new Map();
  const rowCounts = new Map();

  for (const name of logicalTables) {
    if (name === "search_index") {
      depsByTable.set(name, new Set(["chunks", "notes", "explanations", "anomalies", "live_turns", "ca_entries"]));
      columnsByTable.set(name, ["entity_type", "entity_id", "subject_id", "chunk_id", "title", "body"]);
      rowCounts.set(name, db.prepare("SELECT COUNT(*) AS c FROM search_index").get().c);
      continue;
    }

    const cols = db.prepare(`PRAGMA table_info(${q(name)})`).all().map((c) => c.name);
    columnsByTable.set(name, cols);

    const fks = db.prepare(`PRAGMA foreign_key_list(${q(name)})`).all();
    depsByTable.set(name, new Set(fks.map((fk) => fk.table)));

    rowCounts.set(name, db.prepare(`SELECT COUNT(*) AS c FROM ${q(name)}`).get().c);
  }

  const { ordered, cyclicTables } = topologicalSort(logicalTables, depsByTable);
  return { ordered, cyclicTables, skippedShadowTables, columnsByTable, rowCounts };
}

async function batchInsertTable(client, tableName, columns, rows, batchSize) {
  if (rows.length === 0) return 0;
  let inserted = 0;

  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const slice = rows.slice(offset, offset + batchSize);
    const params = [];
    const valueTuples = [];

    for (const row of slice) {
      const placeholders = [];
      for (const col of columns) {
        const rawVal = row[col];
        const val =
          rawVal === undefined
            ? null
            : typeof rawVal === "string" && rawVal.includes("\u0000")
              ? rawVal.replace(/\u0000/g, "")
              : rawVal;
        params.push(val);
        placeholders.push(`$${params.length}`);
      }
      valueTuples.push(`(${placeholders.join(", ")})`);
    }

    const colSql = columns.map(q).join(", ");
    const sql =
      tableName === "search_index"
        ? `INSERT INTO public.${q(tableName)} (${colSql}) VALUES ${valueTuples.join(", ")}`
        : `INSERT INTO public.${q(tableName)} (${colSql}) VALUES ${valueTuples.join(", ")} ON CONFLICT DO NOTHING`;

    const res = await client.query(sql, params);
    inserted += res.rowCount ?? 0;
  }

  return inserted;
}

function redactHost(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || "5432"}/${parsed.pathname.replace(/^\//, "")}`;
  } catch {
    return "<configured>";
  }
}

async function run() {
  const { dbPath, dryRun, batchSize } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(dbPath)) {
    throw new Error(`SQLite database not found at ${dbPath}`);
  }

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const { ordered, cyclicTables, skippedShadowTables, columnsByTable, rowCounts } =
      getSqliteMetadata(db);

    const totalRows = ordered.reduce((sum, name) => sum + (rowCounts.get(name) || 0), 0);

    if (dryRun) {
      console.log("=== SQLite -> Supabase Postgres Migration (DRY RUN) ===");
      console.log(`Source DB: ${path.relative(ROOT_DIR, dbPath).replace(/\\/g, "/")}`);
      console.log(`Logical tables discovered: ${ordered.length}`);
      console.log(`Skipped FTS5 shadow tables (${skippedShadowTables.length}): ${skippedShadowTables.join(", ") || "none"}`);
      console.log(`Cyclic tables appended last (${cyclicTables.length}): ${cyclicTables.join(", ") || "none"}`);
      console.log(`Total rows to migrate: ${totalRows}`);
      console.log("");
      console.log("Order | Table                            | Rows   | Mode");
      console.log("------+----------------------------------+--------+-------------------------");
      ordered.forEach((name, idx) => {
        const count = rowCounts.get(name) || 0;
        const mode = name === "search_index" ? "re-index (tsv generated)" : "upsert ON CONFLICT SKIP";
        console.log(
          `${String(idx + 1).padStart(5)} | ${name.padEnd(32)} | ${String(count).padStart(6)} | ${mode}`
        );
      });
      console.log("");
      console.log("Dry run complete. Zero connections opened to Postgres.");
      console.log("To migrate live, set DIRECT_URL (or DATABASE_URL) and run with --live.");
      return;
    }

    const connectionString =
      process.env.DIRECT_URL || process.env.POSTGRES_URL_NON_POOLING || process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "Missing Postgres connection string. Set DIRECT_URL (preferred) or DATABASE_URL before running --live."
      );
    }

    const { default: pg } = await import("pg");
    const disableSsl = (process.env.PGSSLMODE || "").toLowerCase() === "disable";
    const useSsl = !disableSsl && isSupabaseHost(connectionString);

    const client = new pg.Client({
      connectionString,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    });

    console.log(`Connecting to Postgres target (${redactHost(connectionString)})...`);
    await client.connect();

    try {
      await client.query("BEGIN");
      let usedReplicaRole = false;
      await client.query("SAVEPOINT try_replica_role");
      try {
        await client.query("SET LOCAL session_replication_role = 'replica'");
        await client.query("RELEASE SAVEPOINT try_replica_role");
        usedReplicaRole = true;
      } catch {
        await client.query("ROLLBACK TO SAVEPOINT try_replica_role");
        await client.query("RELEASE SAVEPOINT try_replica_role");
        console.warn(
          "Note: session_replication_role='replica' not permitted for this DB role; relying on topological parent-first order."
        );
      }

      // Inspect target table existence and column lists so partial/older schemas fail fast or intersect cleanly.
      const pgTablesRes = await client.query(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
         ORDER BY table_name, ordinal_position`
      );
      const pgColsByTable = new Map();
      for (const r of pgTablesRes.rows) {
        if (!pgColsByTable.has(r.table_name)) pgColsByTable.set(r.table_name, new Set());
        pgColsByTable.get(r.table_name).add(r.column_name);
      }

      const missingTables = ordered.filter((t) => !pgColsByTable.has(t));
      if (missingTables.length > 0) {
        throw new Error(
          `Target Postgres schema is missing tables: ${missingTables.join(", ")}. Run supabase/migrations/0001_initial_schema.sql first.`
        );
      }

      const summary = [];
      for (const tableName of ordered) {
        const sqliteCols = columnsByTable.get(tableName);
        const pgColSet = pgColsByTable.get(tableName);
        const sharedCols = sqliteCols.filter((c) => pgColSet.has(c));
        const sqliteCount = rowCounts.get(tableName) || 0;

        let inserted = 0;
        if (sqliteCount > 0 && sharedCols.length > 0) {
          if (tableName === "search_index") {
            // Keep search_index idempotent across re-runs by clearing before reloading FTS rows.
            await client.query(`DELETE FROM public.${q("search_index")}`);
          }
          const rows =
            tableName === "search_index"
              ? db.prepare(`SELECT ${sharedCols.map(q).join(", ")} FROM search_index`).all()
              : db.prepare(`SELECT ${sharedCols.map(q).join(", ")} FROM ${q(tableName)}`).all();
          inserted = await batchInsertTable(client, tableName, sharedCols, rows, batchSize);
        }

        const pgCountRes = await client.query(`SELECT COUNT(*)::int AS c FROM public.${q(tableName)}`);
        const pgCount = pgCountRes.rows[0].c;
        summary.push({ table: tableName, sqliteCount, inserted, pgCount });
      }

      await client.query("COMMIT");

      console.log("");
      console.log(`=== Migration Committed (replicaRole=${usedReplicaRole}) ===`);
      console.log("Table                            | sqlite_count | inserted | pg_count | status");
      console.log("---------------------------------+--------------+----------+----------+--------");
      let mismatches = 0;
      for (const row of summary) {
        const ok = row.pgCount >= row.sqliteCount;
        if (!ok) mismatches++;
        console.log(
          `${row.table.padEnd(32)} | ${String(row.sqliteCount).padStart(12)} | ${String(row.inserted).padStart(8)} | ${String(row.pgCount).padStart(8)} | ${ok ? "OK" : "CHECK"}`
        );
      }
      if (mismatches > 0) {
        console.warn(`\nCompleted with ${mismatches} table count mismatch(es). Inspect rows above.`);
        process.exitCode = 1;
      } else {
        console.log(`\nAll ${summary.length} tables verified (pg_count >= sqlite_count).`);
      }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      await client.end();
    }
  } finally {
    db.close();
  }
}

run().catch((err) => {
  console.error("Migration failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
