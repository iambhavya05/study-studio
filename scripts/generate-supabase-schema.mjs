#!/usr/bin/env node
/**
 * Generates deterministic PostgreSQL DDL (`supabase/migrations/0001_initial_schema.sql`)
 * by introspecting the live SQLite database (`data/study-studio.db`) in read-only mode.
 *
 * Guarantees:
 * - Never writes to SQLite (`readonly: true`).
 * - Excludes `sqlite_%` internal tables and `search_index_%` FTS5 shadow tables.
 * - Converts `search_index` FTS5 virtual table to a Postgres table with stored `tsvector` + GIN index.
 * - Always includes `users.email_verified_at` and `email_verification_tokens` (+ indexes), even if
 *   run before the local SQLite database has been migrated.
 * - Emits all foreign keys after all `CREATE TABLE` statements inside idempotent `DO $$` blocks
 *   so circular references cannot break execution order.
 *
 * Usage:
 *   node scripts/generate-supabase-schema.mjs
 *   node scripts/generate-supabase-schema.mjs --db data/study-studio.db --out supabase/migrations/0001_initial_schema.sql
 */

import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  let dbPath = path.join(ROOT_DIR, "data", "study-studio.db");
  let outPath = path.join(ROOT_DIR, "supabase", "migrations", "0001_initial_schema.sql");
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--db" && argv[i + 1]) {
      dbPath = path.resolve(process.cwd(), argv[++i]);
    } else if (argv[i] === "--out" && argv[i + 1]) {
      outPath = path.resolve(process.cwd(), argv[++i]);
    }
  }
  return { dbPath, outPath };
}

function q(ident) {
  return `"${String(ident).replace(/"/g, '""')}"`;
}

function constraintName(prefix, parts) {
  const raw = `${prefix}_${parts.join("_")}`.toLowerCase().replace(/[^a-z0-9_]+/g, "_");
  if (raw.length <= 63) return raw;
  const hash = crypto.createHash("sha1").update(raw).digest("hex").slice(0, 8);
  return `${raw.slice(0, 54)}_${hash}`;
}

/**
 * Splits a SQL body inside parentheses on top-level commas while respecting quotes and nested parens.
 */
function splitTopLevelCommas(body) {
  const items = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inSingle) {
      current += ch;
      if (ch === "'" && body[i + 1] === "'") {
        current += body[++i];
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === '"' && body[i + 1] === '"') {
        current += body[++i];
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      current += ch;
    } else if (ch === '"') {
      inDouble = true;
      current += ch;
    } else if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed) items.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) items.push(tail);
  return items;
}

/**
 * Extracts all balanced `CHECK (...)` expressions from a SQLite `CREATE TABLE` statement.
 */
function extractCheckExpressions(createSql) {
  if (!createSql) return [];
  const openIdx = createSql.indexOf("(");
  const closeIdx = createSql.lastIndexOf(")");
  if (openIdx === -1 || closeIdx <= openIdx) return [];

  const body = createSql.slice(openIdx + 1, closeIdx);
  const clauses = splitTopLevelCommas(body);
  const checks = [];

  for (const clause of clauses) {
    let idx = 0;
    while (idx < clause.length) {
      // Skip strings so "CHECK" inside quotes is ignored.
      if (clause[idx] === "'") {
        idx++;
        while (idx < clause.length) {
          if (clause[idx] === "'" && clause[idx + 1] === "'") {
            idx += 2;
          } else if (clause[idx] === "'") {
            idx++;
            break;
          } else {
            idx++;
          }
        }
        continue;
      }
      const rest = clause.slice(idx);
      const match = /^CHECK\s*\(/i.exec(rest);
      const prevChar = idx === 0 ? " " : clause[idx - 1];
      if (match && !/[A-Za-z0-9_]/.test(prevChar)) {
        const parenStart = idx + match[0].length - 1;
        let depth = 0;
        let inSingle = false;
        let end = parenStart;
        for (; end < clause.length; end++) {
          const ch = clause[end];
          if (inSingle) {
            if (ch === "'" && clause[end + 1] === "'") end++;
            else if (ch === "'") inSingle = false;
          } else {
            if (ch === "'") inSingle = true;
            else if (ch === "(") depth++;
            else if (ch === ")") {
              depth--;
              if (depth === 0) break;
            }
          }
        }
        if (depth === 0) {
          const expr = clause.slice(parenStart + 1, end).trim();
          if (expr) checks.push(expr);
          idx = end + 1;
          continue;
        }
      }
      idx++;
    }
  }
  return checks;
}

/**
 * Extracts column specs (name + sort direction) from a SQLite `CREATE INDEX` statement.
 */
function parseIndexSql(indexSql, fallbackColumns) {
  if (!indexSql) {
    return { unique: false, where: null, columnsSql: fallbackColumns.map((c) => q(c)).join(", ") };
  }
  const unique = /\bCREATE\s+UNIQUE\s+INDEX\b/i.test(indexSql);
  const openIdx = indexSql.indexOf("(");
  const closeIdx = indexSql.lastIndexOf(")");
  let columnsSql = fallbackColumns.map((c) => q(c)).join(", ");
  let where = null;

  if (openIdx !== -1 && closeIdx > openIdx) {
    // Handle optional WHERE clause after the closing paren of the column list.
    let depth = 0;
    let inSingle = false;
    let matchingClose = openIdx;
    for (let i = openIdx; i < indexSql.length; i++) {
      const ch = indexSql[i];
      if (inSingle) {
        if (ch === "'" && indexSql[i + 1] === "'") i++;
        else if (ch === "'") inSingle = false;
      } else {
        if (ch === "'") inSingle = true;
        else if (ch === "(") depth++;
        else if (ch === ")") {
          depth--;
          if (depth === 0) {
            matchingClose = i;
            break;
          }
        }
      }
    }
    const colBody = indexSql.slice(openIdx + 1, matchingClose);
    const items = splitTopLevelCommas(colBody);
    columnsSql = items
      .map((item) => {
        const m = /^"?([A-Za-z0-9_]+)"?(?:\s+COLLATE\s+[A-Za-z0-9_]+)?(?:\s+(ASC|DESC))?(?:\s+NULLS\s+(FIRST|LAST))?$/i.exec(
          item.trim()
        );
        if (!m) return item.trim();
        let part = q(m[1]);
        if (m[2]) part += ` ${m[2].toUpperCase()}`;
        if (m[3]) part += ` NULLS ${m[3].toUpperCase()}`;
        return part;
      })
      .join(", ");

    const trailing = indexSql.slice(matchingClose + 1).trim();
    const whereMatch = /^WHERE\s+([\s\S]+)$/i.exec(trailing);
    if (whereMatch) {
      where = whereMatch[1].trim();
    }
  }

  return { unique, where, columnsSql };
}

function mapSqliteType(colName, sqliteType) {
  const name = colName.toLowerCase();
  const raw = (sqliteType || "TEXT").trim().toUpperCase();

  if (raw.includes("INT")) {
    // Use BIGINT for byte counts and millisecond timers/durations to prevent int32 overflow.
    // Keep 0/1 flags and normal counts/indices/seconds as INTEGER so node-postgres returns JS numbers.
    if (/(?:_bytes$|^bytes_|_ms$)/.test(name)) {
      return "BIGINT";
    }
    return "INTEGER";
  }
  if (raw.includes("REAL") || raw.includes("FLOA") || raw.includes("DOUB")) {
    return "DOUBLE PRECISION";
  }
  if (raw.includes("BLOB")) {
    return "BYTEA";
  }
  if (raw.includes("NUM") || raw.includes("DEC")) {
    return "DOUBLE PRECISION";
  }
  return "TEXT";
}

function convertDefaultValue(dfltValue, pgType) {
  if (dfltValue === null || dfltValue === undefined) return null;
  const trimmed = String(dfltValue).trim();
  if (!trimmed) return null;

  if (/^datetime\s*\(\s*'now'\s*\)$/i.test(trimmed)) {
    return pgType === "TEXT" ? "CURRENT_TIMESTAMP::TEXT" : "CURRENT_TIMESTAMP";
  }
  if (/^CURRENT_TIMESTAMP$/i.test(trimmed)) {
    return pgType === "TEXT" ? "CURRENT_TIMESTAMP::TEXT" : "CURRENT_TIMESTAMP";
  }
  if (/^date\s*\(\s*'now'\s*\)$/i.test(trimmed)) {
    return pgType === "TEXT" ? "CURRENT_DATE::TEXT" : "CURRENT_DATE";
  }
  if (/^NULL$/i.test(trimmed)) {
    return "NULL";
  }
  // Unwrap redundant outer SQLite parens around literals (e.g. ('foo') or (0)).
  return trimmed;
}

function sanitizeFkAction(action) {
  const upper = String(action || "NO ACTION").trim().toUpperCase();
  const allowed = new Set(["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"]);
  return allowed.has(upper) ? upper : "NO ACTION";
}

function generateSchema({ dbPath, outPath }) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`SQLite database not found at ${dbPath}`);
  }

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const rawTables = db
      .prepare(
        `SELECT name, sql
         FROM sqlite_master
         WHERE type = 'table'
           AND name NOT LIKE 'sqlite_%'
           AND name NOT LIKE 'search_index_%'
         ORDER BY name ASC`
      )
      .all();

    const tableMap = new Map();
    for (const row of rawTables) {
      if (row.name === "search_index") {
        tableMap.set("search_index", {
          name: "search_index",
          isSearchIndex: true,
        });
        continue;
      }

      const columns = db.prepare(`PRAGMA table_info(${q(row.name)})`).all().map((c) => {
        const pgType = mapSqliteType(c.name, c.type);
        return {
          cid: c.cid,
          name: c.name,
          sqliteType: c.type || "TEXT",
          pgType,
          notNull: c.notnull === 1,
          defaultSql: convertDefaultValue(c.dflt_value, pgType),
          pk: c.pk,
        };
      });

      const primaryKeyCols = columns
        .filter((c) => c.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((c) => c.name);

      // Unique constraints declared in CREATE TABLE (origin = 'u').
      const indexList = db.prepare(`PRAGMA index_list(${q(row.name)})`).all();
      const uniqueConstraints = [];
      for (const idx of indexList) {
        if (idx.unique === 1 && idx.origin === "u") {
          const cols = db
            .prepare(`PRAGMA index_info(${q(idx.name)})`)
            .all()
            .sort((a, b) => a.seqno - b.seqno)
            .map((c) => c.name)
            .filter(Boolean);
          if (cols.length > 0) {
            uniqueConstraints.push(cols);
          }
        }
      }
      uniqueConstraints.sort((a, b) => a.join(",").localeCompare(b.join(",")));

      // Foreign keys grouped by `id` (supports composite FKs).
      const rawFks = db.prepare(`PRAGMA foreign_key_list(${q(row.name)})`).all();
      const fkGroups = new Map();
      for (const fk of rawFks) {
        if (!fkGroups.has(fk.id)) {
          fkGroups.set(fk.id, {
            refTable: fk.table,
            onDelete: sanitizeFkAction(fk.on_delete),
            onUpdate: sanitizeFkAction(fk.on_update),
            cols: [],
          });
        }
        fkGroups.get(fk.id).cols.push({ seq: fk.seq, from: fk.from, to: fk.to });
      }
      const foreignKeys = [...fkGroups.values()]
        .map((g) => {
          const sorted = g.cols.sort((a, b) => a.seq - b.seq);
          return {
            table: row.name,
            fromCols: sorted.map((c) => c.from),
            refTable: g.refTable,
            toCols: sorted.map((c) => c.to),
            onDelete: g.onDelete,
            onUpdate: g.onUpdate,
          };
        })
        .sort((a, b) =>
          `${a.fromCols.join(",")}:${a.refTable}:${a.toCols.join(",")}`.localeCompare(
            `${b.fromCols.join(",")}:${b.refTable}:${b.toCols.join(",")}`
          )
        );

      // Explicit indexes created with CREATE [UNIQUE] INDEX.
      const rawIndexes = db
        .prepare(
          `SELECT name, sql
           FROM sqlite_master
           WHERE type = 'index'
             AND tbl_name = ?
             AND sql IS NOT NULL
           ORDER BY name ASC`
        )
        .all(row.name);
      const indexes = rawIndexes.map((idx) => {
        const infoCols = db
          .prepare(`PRAGMA index_info(${q(idx.name)})`)
          .all()
          .sort((a, b) => a.seqno - b.seqno)
          .map((c) => c.name)
          .filter(Boolean);
        const parsed = parseIndexSql(idx.sql, infoCols);
        return {
          name: idx.name,
          table: row.name,
          unique: parsed.unique,
          columnsSql: parsed.columnsSql,
          where: parsed.where,
        };
      });

      const checks = extractCheckExpressions(row.sql);

      tableMap.set(row.name, {
        name: row.name,
        isSearchIndex: false,
        columns,
        primaryKeyCols,
        uniqueConstraints,
        foreignKeys,
        indexes,
        checks,
      });
    }

    // Guarantee `users.email_verified_at TEXT` is present even if generated before email-auth-api migrates SQLite.
    const usersTable = tableMap.get("users");
    if (usersTable && !usersTable.columns.some((c) => c.name === "email_verified_at")) {
      usersTable.columns.push({
        cid: usersTable.columns.length,
        name: "email_verified_at",
        sqliteType: "TEXT",
        pgType: "TEXT",
        notNull: false,
        defaultSql: null,
        pk: 0,
      });
    }

    // Guarantee `email_verification_tokens` (+ indexes) is present even if not yet in SQLite.
    if (!tableMap.has("email_verification_tokens")) {
      tableMap.set("email_verification_tokens", {
        name: "email_verification_tokens",
        isSearchIndex: false,
        columns: [
          { cid: 0, name: "id", sqliteType: "TEXT", pgType: "TEXT", notNull: false, defaultSql: null, pk: 1 },
          { cid: 1, name: "user_id", sqliteType: "TEXT", pgType: "TEXT", notNull: true, defaultSql: null, pk: 0 },
          { cid: 2, name: "email", sqliteType: "TEXT", pgType: "TEXT", notNull: true, defaultSql: null, pk: 0 },
          { cid: 3, name: "token_hash", sqliteType: "TEXT", pgType: "TEXT", notNull: true, defaultSql: null, pk: 0 },
          { cid: 4, name: "expires_at", sqliteType: "TEXT", pgType: "TEXT", notNull: true, defaultSql: null, pk: 0 },
          { cid: 5, name: "used_at", sqliteType: "TEXT", pgType: "TEXT", notNull: false, defaultSql: null, pk: 0 },
          { cid: 6, name: "created_at", sqliteType: "TEXT", pgType: "TEXT", notNull: true, defaultSql: null, pk: 0 },
        ],
        primaryKeyCols: ["id"],
        uniqueConstraints: [["token_hash"]],
        foreignKeys: [
          {
            table: "email_verification_tokens",
            fromCols: ["user_id"],
            refTable: "users",
            toCols: ["id"],
            onDelete: "CASCADE",
            onUpdate: "NO ACTION",
          },
        ],
        indexes: [
          {
            name: "idx_email_verif_email",
            table: "email_verification_tokens",
            unique: false,
            columnsSql: `${q("email")}, ${q("created_at")} DESC`,
            where: null,
          },
          {
            name: "idx_email_verif_user",
            table: "email_verification_tokens",
            unique: false,
            columnsSql: `${q("user_id")}, ${q("created_at")} DESC`,
            where: null,
          },
        ],
        checks: [],
      });
    } else {
      // Ensure required indexes exist even if table came from SQLite.
      const evt = tableMap.get("email_verification_tokens");
      const existingIdxNames = new Set(evt.indexes.map((i) => i.name));
      if (!existingIdxNames.has("idx_email_verif_email")) {
        evt.indexes.push({
          name: "idx_email_verif_email",
          table: "email_verification_tokens",
          unique: false,
          columnsSql: `${q("email")}, ${q("created_at")} DESC`,
          where: null,
        });
      }
      if (!existingIdxNames.has("idx_email_verif_user")) {
        evt.indexes.push({
          name: "idx_email_verif_user",
          table: "email_verification_tokens",
          unique: false,
          columnsSql: `${q("user_id")}, ${q("created_at")} DESC`,
          where: null,
        });
      }
      evt.indexes.sort((a, b) => a.name.localeCompare(b.name));
    }

    // Guarantee `search_index` exists even if omitted from source DB.
    if (!tableMap.has("search_index")) {
      tableMap.set("search_index", {
        name: "search_index",
        isSearchIndex: true,
      });
    }

    const sortedTableNames = [...tableMap.keys()].sort((a, b) => a.localeCompare(b));
    const lines = [];
    let checkCount = 0;
    let fkCount = 0;
    let indexCount = 0;

    lines.push("-- =============================================================================");
    lines.push("-- Study Studio — Initial Supabase Postgres Schema");
    lines.push("-- Generated deterministically by scripts/generate-supabase-schema.mjs");
    lines.push(`-- Logical tables: ${sortedTableNames.length}`);
    lines.push("--");
    lines.push("-- Notes:");
    lines.push("-- - Integer 0/1 flags and standard counters stay INTEGER so node-postgres");
    lines.push("--   returns JS numbers matching SQLite types; *_bytes and *_ms use BIGINT.");
    lines.push("-- - SQLite FTS5 `search_index` is converted to a stored tsvector + GIN index.");
    lines.push("-- - All foreign keys are emitted via idempotent ALTER TABLE blocks after all");
    lines.push("--   CREATE TABLE statements to avoid circular ordering failures.");
    lines.push("-- - Local guest seed row (`__local__`) is intentionally NOT seeded in DDL;");
    lines.push("--   create it only in local/dev environments or during explicit data migration.");
    lines.push("-- =============================================================================");
    lines.push("");

    lines.push("-- -----------------------------------------------------------------------------");
    lines.push("-- 1. Tables");
    lines.push("-- -----------------------------------------------------------------------------");
    lines.push("");

    for (const tableName of sortedTableNames) {
      const table = tableMap.get(tableName);
      if (table.isSearchIndex) {
        lines.push(`CREATE TABLE IF NOT EXISTS public.${q("search_index")} (`);
        lines.push(`  ${q("id")} BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,`);
        lines.push(`  ${q("entity_type")} TEXT NOT NULL,`);
        lines.push(`  ${q("entity_id")} TEXT NOT NULL,`);
        lines.push(`  ${q("subject_id")} TEXT NOT NULL,`);
        lines.push(`  ${q("chunk_id")} TEXT,`);
        lines.push(`  ${q("title")} TEXT,`);
        lines.push(`  ${q("body")} TEXT,`);
        lines.push(
          `  ${q("tsv")} tsvector GENERATED ALWAYS AS (to_tsvector('english', COALESCE(${q("title")}, '') || ' ' || COALESCE(${q("body")}, ''))) STORED`
        );
        lines.push(");");
        lines.push("");
        continue;
      }

      const defs = [];
      for (const col of table.columns) {
        let def = `  ${q(col.name)} ${col.pgType}`;
        if (col.notNull) def += " NOT NULL";
        if (col.defaultSql !== null) def += ` DEFAULT ${col.defaultSql}`;
        defs.push(def);
      }

      if (table.primaryKeyCols.length > 0) {
        defs.push(`  PRIMARY KEY (${table.primaryKeyCols.map(q).join(", ")})`);
      }

      for (const uniqCols of table.uniqueConstraints) {
        const uqName = constraintName("uq", [table.name, ...uniqCols]);
        defs.push(`  CONSTRAINT ${q(uqName)} UNIQUE (${uniqCols.map(q).join(", ")})`);
      }

      table.checks.forEach((expr, i) => {
        checkCount++;
        const chkName = constraintName("chk", [table.name, String(i + 1)]);
        defs.push(`  CONSTRAINT ${q(chkName)} CHECK (${expr})`);
      });

      lines.push(`CREATE TABLE IF NOT EXISTS public.${q(table.name)} (`);
      lines.push(defs.join(",\n"));
      lines.push(");");
      lines.push("");
    }

    lines.push("-- -----------------------------------------------------------------------------");
    lines.push("-- 2. Foreign Keys (deferred and idempotent for cycle safety)");
    lines.push("-- -----------------------------------------------------------------------------");
    lines.push("");

    const allFks = [];
    for (const tableName of sortedTableNames) {
      const table = tableMap.get(tableName);
      if (!table.isSearchIndex) {
        allFks.push(...table.foreignKeys);
      }
    }
    allFks.sort((a, b) =>
      `${a.table}:${a.fromCols.join(",")}:${a.refTable}:${a.toCols.join(",")}`.localeCompare(
        `${b.table}:${b.fromCols.join(",")}:${b.refTable}:${b.toCols.join(",")}`
      )
    );

    for (const fk of allFks) {
      if (!tableMap.has(fk.refTable)) {
        throw new Error(`Foreign key in ${fk.table} references missing table ${fk.refTable}`);
      }
      fkCount++;
      const fkName = constraintName("fk", [fk.table, ...fk.fromCols, fk.refTable]);
      const onDeleteSql = fk.onDelete !== "NO ACTION" ? ` ON DELETE ${fk.onDelete}` : "";
      const onUpdateSql = fk.onUpdate !== "NO ACTION" ? ` ON UPDATE ${fk.onUpdate}` : "";
      lines.push("DO $$ BEGIN");
      lines.push(`  ALTER TABLE public.${q(fk.table)}`);
      lines.push(
        `    ADD CONSTRAINT ${q(fkName)} FOREIGN KEY (${fk.fromCols.map(q).join(", ")})`
      );
      lines.push(
        `    REFERENCES public.${q(fk.refTable)} (${fk.toCols.map(q).join(", ")})${onDeleteSql}${onUpdateSql};`
      );
      lines.push("EXCEPTION WHEN duplicate_object THEN NULL;");
      lines.push("END $$;");
      lines.push("");
    }

    lines.push("-- -----------------------------------------------------------------------------");
    lines.push("-- 3. Indexes");
    lines.push("-- -----------------------------------------------------------------------------");
    lines.push("");

    const allIndexes = [];
    for (const tableName of sortedTableNames) {
      const table = tableMap.get(tableName);
      if (table.isSearchIndex) {
        allIndexes.push({
          raw: `CREATE INDEX IF NOT EXISTS ${q("idx_search_index_tsv")} ON public.${q("search_index")} USING GIN (${q("tsv")});`,
          sortKey: "search_index:idx_search_index_tsv",
        });
        allIndexes.push({
          raw: `CREATE INDEX IF NOT EXISTS ${q("idx_search_index_subject")} ON public.${q("search_index")} (${q("subject_id")});`,
          sortKey: "search_index:idx_search_index_subject",
        });
        continue;
      }
      for (const idx of table.indexes) {
        const uniqueSql = idx.unique ? "UNIQUE " : "";
        const whereSql = idx.where ? ` WHERE ${idx.where}` : "";
        allIndexes.push({
          raw: `CREATE ${uniqueSql}INDEX IF NOT EXISTS ${q(idx.name)} ON public.${q(idx.table)} (${idx.columnsSql})${whereSql};`,
          sortKey: `${idx.table}:${idx.name}`,
        });
      }
    }
    allIndexes.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

    for (const idx of allIndexes) {
      indexCount++;
      lines.push(idx.raw);
    }
    lines.push("");

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, lines.join("\n"), "utf8");

    console.log(
      JSON.stringify(
        {
          outPath: path.relative(ROOT_DIR, outPath).replace(/\\/g, "/"),
          tableCount: sortedTableNames.length,
          checkCount,
          foreignKeyCount: fkCount,
          indexCount,
          ensuredUsersEmailVerifiedAt: true,
          ensuredEmailVerificationTokens: true,
        },
        null,
        2
      )
    );
  } finally {
    db.close();
  }
}

const args = parseArgs(process.argv.slice(2));
generateSchema(args);
