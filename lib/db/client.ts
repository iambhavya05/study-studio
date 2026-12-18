import { AsyncLocalStorage } from "node:async_hooks";
import type { DbDialect } from "./dialect";
import { getActiveDialect } from "./dialect";

export interface RunResult {
  changes: number;
}

export interface SearchHitRow {
  entity_type: string;
  entity_id: string;
  subject_id: string;
  chunk_id: string;
  title: string;
  snippet: string;
  rank: number;
  subject_title: string;
  domain_category: string;
}

export interface FullTextSearchOptions {
  userId?: string | null;
  subjectId?: string;
  limit?: number;
}

export interface DbClient {
  readonly dialect: DbDialect;
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<T | null>;
  execute(sql: string, params?: readonly unknown[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  searchFullText(
    rawQuery: string,
    opts?: FullTextSearchOptions
  ): Promise<SearchHitRow[]>;
}

const activeTxStorage = new AsyncLocalStorage<DbClient>();

export function runWithDbTransactionClient<T>(
  txClient: DbClient,
  fn: () => Promise<T>
): Promise<T> {
  return activeTxStorage.run(txClient, fn);
}

export function getActiveTxClient(): DbClient | undefined {
  return activeTxStorage.getStore();
}

declare global {
  var __studyStudioSqliteAdapter: DbClient | undefined;
  var __studyStudioPostgresAdapter: DbClient | undefined;
}

/**
 * Returns the active async `DbClient` matching `DB_BACKEND` / Vercel environment.
 * If called inside an active `transaction()` callback, returns the transaction-bound
 * client so nested helpers automatically share the same connection/transaction.
 */
export async function getDbClient(): Promise<DbClient> {
  const activeTx = activeTxStorage.getStore();
  if (activeTx) {
    return activeTx;
  }

  const dialect = getActiveDialect();
  if (dialect === "postgres") {
    if (!globalThis.__studyStudioPostgresAdapter) {
      const { createPostgresDbClient } = await import("./postgres-adapter");
      globalThis.__studyStudioPostgresAdapter = createPostgresDbClient();
    }
    return globalThis.__studyStudioPostgresAdapter;
  }

  if (!globalThis.__studyStudioSqliteAdapter) {
    const { createSqliteDbClient } = await import("./sqlite-adapter");
    globalThis.__studyStudioSqliteAdapter = createSqliteDbClient();
  }
  return globalThis.__studyStudioSqliteAdapter;
}

/**
 * Clears cached adapter references (for tests switching DB files/backends).
 */
export function resetDbClientCache(): void {
  globalThis.__studyStudioSqliteAdapter = undefined;
  globalThis.__studyStudioPostgresAdapter = undefined;
}
