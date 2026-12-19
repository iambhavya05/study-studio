import fs from "node:fs";
import path from "node:path";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { attachDatabasePool } from "@vercel/functions";
import {
  getDatabaseBackend,
  getPostgresConnectionUrl,
  isSupabasePostgresHost,
  type DatabaseBackend,
} from "../supabase/env";

declare global {
  var __studyStudioPgPool: Pool | undefined;
}

function resolveSslConfig(connectionString: string): false | { rejectUnauthorized: boolean } | undefined {
  if ((process.env.PGSSLMODE || "").trim().toLowerCase() === "disable") {
    return false;
  }
  if (isSupabasePostgresHost(connectionString)) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

/**
 * Lazily initializes and caches a serverless-safe `pg.Pool`, attaching it to
 * Vercel Fluid Compute's idle-connection lifecycle via `attachDatabasePool()`.
 * Never initializes at module load and never includes DSN credentials in errors.
 */
export function getPgPool(): Pool {
  if (globalThis.__studyStudioPgPool) {
    return globalThis.__studyStudioPgPool;
  }

  const connectionString = getPostgresConnectionUrl({ pooled: true });
  if (!connectionString) {
    throw new Error(
      "Postgres connection URL is not configured (set DATABASE_URL_POOLED, DATABASE_URL, or POSTGRES_URL)."
    );
  }

  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    ssl: resolveSslConfig(connectionString),
  });

  pool.on("error", (err) => {
    const code =
      err && typeof err === "object" && "code" in err && typeof err.code === "string"
        ? err.code
        : undefined;
    console.error("[pg-pool] Unexpected idle client error", {
      code,
      message: sanitizeHealthError(err),
    });
  });

  attachDatabasePool(pool);
  globalThis.__studyStudioPgPool = pool;
  return pool;
}

export async function pgQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: readonly unknown[]
): Promise<QueryResult<T>> {
  const pool = getPgPool();
  return pool.query<T>(text, params ? [...params] : undefined);
}

/**
 * Executes `fn` inside a Postgres transaction with `app.current_user_id` set locally
 * so Row Level Security policies enforce strict tenant isolation.
 */
export async function withPgUserTransaction<T>(
  userId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const trimmedUserId = userId.trim();
  if (!trimmedUserId) {
    throw new Error("withPgUserTransaction requires a non-empty userId.");
  }

  const client = await getPgPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [trimmedUserId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface DatabaseHealthStatus {
  backend: DatabaseBackend;
  ok: boolean;
  latencyMs: number;
  tableCount?: number;
  error?: string;
}

function sanitizeHealthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : "Database health check failed";
  // Strip any accidental postgres:// connection URI fragments or credential pairs.
  return raw
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted-dsn]")
    .replace(/(password|pass|pwd)\s*=\s*[^\s&;]+/gi, "$1=[redacted]")
    .slice(0, 200);
}

export async function checkDatabaseHealth(): Promise<DatabaseHealthStatus> {
  const backend = getDatabaseBackend();
  const startedAt = Date.now();

  if (backend === "supabase_postgres") {
    try {
      const res = await pgQuery<{ table_count: number }>(
        `SELECT COUNT(*)::int AS table_count
         FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
      );
      return {
        backend,
        ok: true,
        latencyMs: Date.now() - startedAt,
        tableCount: res.rows[0]?.table_count ?? 0,
      };
    } catch (err) {
      return {
        backend,
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: sanitizeHealthError(err),
      };
    }
  }

  try {
    const dbPath = path.join(process.cwd(), "data", "study-studio.db");
    if (!fs.existsSync(dbPath)) {
      return {
        backend,
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: "SQLite database file not found.",
      };
    }
    const { default: Database } = await import("better-sqlite3");
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS table_count
           FROM sqlite_master
           WHERE type = 'table'
             AND name NOT LIKE 'sqlite_%'
             AND name NOT LIKE 'search_index_%'`
        )
        .get() as { table_count: number };
      return {
        backend,
        ok: true,
        latencyMs: Date.now() - startedAt,
        tableCount: row.table_count,
      };
    } finally {
      db.close();
    }
  } catch (err) {
    return {
      backend,
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: sanitizeHealthError(err),
    };
  }
}
