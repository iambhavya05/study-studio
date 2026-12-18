import { getDatabaseBackend } from "../supabase/env";

export type DbDialect = "sqlite" | "postgres";

export function isPostgresBackend(): boolean {
  return getDatabaseBackend() === "supabase_postgres";
}

export function getActiveDialect(): DbDialect {
  return isPostgresBackend() ? "postgres" : "sqlite";
}

interface SqlToken {
  type: "code" | "literal";
  text: string;
}

/**
 * Splits SQL into code segments vs quoted literals/comments so parameter
 * conversion and dialect rewrites never corrupt string contents or comments.
 */
function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let buf = "";
  let i = 0;

  const flushCode = () => {
    if (buf) {
      tokens.push({ type: "code", text: buf });
      buf = "";
    }
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Single-line SQL comment: -- ... \n
    if (ch === "-" && next === "-") {
      flushCode();
      let end = i + 2;
      while (end < sql.length && sql[end] !== "\n") end++;
      if (end < sql.length) end++;
      tokens.push({ type: "literal", text: sql.slice(i, end) });
      i = end;
      continue;
    }

    // Block comment: /* ... */
    if (ch === "/" && next === "*") {
      flushCode();
      let end = i + 2;
      while (end < sql.length && !(sql[end] === "*" && sql[end + 1] === "/")) {
        end++;
      }
      end = Math.min(sql.length, end + 2);
      tokens.push({ type: "literal", text: sql.slice(i, end) });
      i = end;
      continue;
    }

    // Single-quoted string literal (handles '' escapes)
    if (ch === "'") {
      flushCode();
      let end = i + 1;
      while (end < sql.length) {
        if (sql[end] === "'" && sql[end + 1] === "'") {
          end += 2;
          continue;
        }
        if (sql[end] === "'") {
          end++;
          break;
        }
        end++;
      }
      tokens.push({ type: "literal", text: sql.slice(i, end) });
      i = end;
      continue;
    }

    // Double-quoted identifier (handles "" escapes)
    if (ch === '"') {
      flushCode();
      let end = i + 1;
      while (end < sql.length) {
        if (sql[end] === '"' && sql[end + 1] === '"') {
          end += 2;
          continue;
        }
        if (sql[end] === '"') {
          end++;
          break;
        }
        end++;
      }
      tokens.push({ type: "literal", text: sql.slice(i, end) });
      i = end;
      continue;
    }

    buf += ch;
    i++;
  }

  flushCode();
  return tokens;
}

/**
 * Replaces positional `?` parameter placeholders with `$1, $2, ...`,
 * skipping string literals, double-quoted identifiers, and SQL comments.
 */
export function convertPlaceholdersToPostgres(sql: string): string {
  const tokens = tokenizeSql(sql);
  let paramIdx = 0;
  return tokens
    .map((tok) => {
      if (tok.type === "literal") return tok.text;
      return tok.text.replace(/\?/g, () => `$${++paramIdx}`);
    })
    .join("");
}

/**
 * Translates common SQLite SQL idioms to PostgreSQL equivalents safely:
 * - `?` -> `$1, $2, ...` (respecting quotes & comments)
 * - `INSERT OR IGNORE INTO` -> `INSERT INTO ... ON CONFLICT DO NOTHING`
 *   (when no explicit `ON CONFLICT` clause is already present)
 * - `datetime('now')` -> `CURRENT_TIMESTAMP::text`
 * - `LIKE` -> `ILIKE` (matching SQLite's case-insensitive ASCII LIKE behavior)
 */
export function translateSqliteToPostgres(sql: string): string {
  const tokens = tokenizeSql(sql);
  let hasInsertOrIgnore = false;
  let hasOnConflict = false;
  let paramIdx = 0;

  const rewritten = tokens.map((tok) => {
    if (tok.type === "literal") return tok.text;

    let code = tok.text;

    if (/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(code)) {
      hasInsertOrIgnore = true;
      code = code.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, "INSERT INTO");
    }

    if (/\bON\s+CONFLICT\b/i.test(code)) {
      hasOnConflict = true;
    }

    // Match SQLite's case-insensitive LIKE semantics on ASCII text.
    code = code.replace(/\bNOT\s+LIKE\b/gi, "NOT ILIKE");
    code = code.replace(/(?<!NOT\s)\bLIKE\b/gi, "ILIKE");

    // Convert positional `?` -> `$1..$n`.
    code = code.replace(/\?/g, () => `$${++paramIdx}`);

    return code;
  });

  // Handle datetime('now') across code+literal token boundaries cleanly.
  let out = rewritten
    .join("")
    .replace(/\bdatetime\s*\(\s*'now'\s*\)/gi, "CURRENT_TIMESTAMP::text");

  if (hasInsertOrIgnore && !hasOnConflict) {
    const trimmedEnd = out.trimEnd();
    if (trimmedEnd.endsWith(";")) {
      out = `${trimmedEnd.slice(0, -1).trimEnd()} ON CONFLICT DO NOTHING;`;
    } else {
      out = `${trimmedEnd} ON CONFLICT DO NOTHING`;
    }
  }

  return out;
}

/**
 * Returns a SQLite/Postgres compatible SQL expression for concatenating text values.
 */
export function sqlGroupConcat(
  expr: string,
  separatorLiteral = "' | '",
  dialect: DbDialect = getActiveDialect()
): string {
  if (dialect === "postgres") {
    return `STRING_AGG(${expr}::text, ${separatorLiteral})`;
  }
  return `GROUP_CONCAT(${expr}, ${separatorLiteral})`;
}
