import {
  runWithDbTransactionClient,
  type DbClient,
  type FullTextSearchOptions,
  type RunResult,
  type SearchHitRow,
} from "./client";

type SqliteDbLike = {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): { changes: number };
  };
  exec(sql: string): unknown;
};

let savepointSeq = 0;

function sanitizeFtsQuery(raw: string): string {
  const cleaned = raw
    .replace(/['"^()*:{}\[\]\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .filter(Boolean)
    .map((term) => `"${term.replace(/"/g, '""')}"*`)
    .join(" ");
}

async function resolveSqliteDb(
  override?: SqliteDbLike
): Promise<SqliteDbLike> {
  if (override) return override;
  const { getDb } = await import("../db");
  return getDb() as unknown as SqliteDbLike;
}

export function createSqliteDbClient(overrideDb?: SqliteDbLike): DbClient {
  const adapter: DbClient = {
    dialect: "sqlite",

    async query<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T[]> {
      const db = await resolveSqliteDb(overrideDb);
      return db.prepare(sql).all(...params) as T[];
    },

    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | null> {
      const db = await resolveSqliteDb(overrideDb);
      const row = db.prepare(sql).get(...params) as T | undefined;
      return row ?? null;
    },

    async execute(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<RunResult> {
      const db = await resolveSqliteDb(overrideDb);
      const res = db.prepare(sql).run(...params);
      return { changes: Number(res?.changes ?? 0) };
    },

    async exec(sql: string): Promise<void> {
      const db = await resolveSqliteDb(overrideDb);
      db.exec(sql);
    },

    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      const db = await resolveSqliteDb(overrideDb);
      const sp = `sp_ss_${++savepointSeq}`;
      db.exec(`SAVEPOINT ${sp}`);
      try {
        const result = await runWithDbTransactionClient(adapter, () =>
          fn(adapter)
        );
        db.exec(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (err) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          db.exec(`RELEASE SAVEPOINT ${sp}`);
        } catch {
          // ignore cleanup failure after original error
        }
        throw err;
      }
    },

    async searchFullText(
      rawQuery: string,
      opts: FullTextSearchOptions = {}
    ): Promise<SearchHitRow[]> {
      const ftsQuery = sanitizeFtsQuery(rawQuery);
      if (!ftsQuery) return [];
      const db = await resolveSqliteDb(overrideDb);
      const limit = Math.max(1, Math.min(200, Number(opts.limit ?? 30)));
      const scopedUser =
        opts.userId && opts.userId !== "__local__" ? opts.userId.trim() : null;

      const conditions: string[] = [
        "search_index MATCH ?",
        "(si.entity_type != 'chunk' OR COALESCE(m.is_active, 1) = 1)",
      ];
      const params: unknown[] = [ftsQuery];

      if (opts.subjectId) {
        conditions.push("si.subject_id = ?");
        params.push(opts.subjectId);
      }
      if (scopedUser) {
        conditions.push("s.user_id = ?");
        params.push(scopedUser);
      }
      params.push(limit);

      const sql = `
        SELECT
          si.entity_type,
          si.entity_id,
          si.subject_id,
          si.chunk_id,
          si.title,
          snippet(search_index, 5, '[[MARK]]', '[[/MARK]]', '…', 20) AS snippet,
          bm25(search_index) AS rank,
          s.title AS subject_title,
          s.domain_category AS domain_category
        FROM search_index si
        JOIN subjects s ON s.id = si.subject_id
        LEFT JOIN chunks c ON si.entity_type = 'chunk' AND c.id = si.entity_id
        LEFT JOIN study_materials m ON m.id = COALESCE(c.material_id, c.source_id)
        WHERE ${conditions.join(" AND ")}
        ORDER BY rank ASC
        LIMIT ?
      `;
      return db.prepare(sql).all(...params) as SearchHitRow[];
    },
  };

  return adapter;
}
