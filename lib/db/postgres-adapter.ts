import { types, type Pool, type PoolClient, type QueryResultRow } from "pg";
import {
  getActiveTxClient,
  runWithDbTransactionClient,
  type DbClient,
  type FullTextSearchOptions,
  type RunResult,
  type SearchHitRow,
} from "./client";
import { translateSqliteToPostgres } from "./dialect";
import { getPgPool } from "./postgres";

let int8ParserConfigured = false;

function ensurePgTypeParsers(): void {
  if (int8ParserConfigured) return;
  int8ParserConfigured = true;
  // OID 20 = int8 (BIGINT). Parse safe integers as JS numbers to match SQLite.
  types.setTypeParser(20, (val: string) => {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  });
}

async function resolveCurrentUserScope(): Promise<string | null> {
  try {
    const { getActiveUserScope, LOCAL_GUEST_USER_ID } = await import("../db");
    const scope = getActiveUserScope();
    if (!scope || scope === LOCAL_GUEST_USER_ID) {
      return null;
    }
    return scope;
  } catch {
    return null;
  }
}

function normalizeUserScope(userId?: string | null): string | null {
  const trimmed = (userId || "").trim();
  if (!trimmed || trimmed === "__local__") return null;
  return trimmed;
}

function sanitizePgParams(params: readonly unknown[]): unknown[] {
  return params.map((p) =>
    typeof p === "string" && p.includes("\u0000") ? p.replace(/\u0000/g, "") : p
  );
}

function buildBoundPgClient(
  client: PoolClient,
  savepointCounter: { value: number }
): DbClient {
  const bound: DbClient = {
    dialect: "postgres",

    async query<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T[]> {
      const pgSql = translateSqliteToPostgres(sql);
      const res = await client.query<QueryResultRow>(pgSql, sanitizePgParams(params));
      return res.rows as T[];
    },

    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | null> {
      const rows = await bound.query<T>(sql, params);
      return rows[0] ?? null;
    },

    async execute(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<RunResult> {
      const pgSql = translateSqliteToPostgres(sql);
      const res = await client.query(pgSql, sanitizePgParams(params));
      return { changes: res.rowCount ?? 0 };
    },

    async exec(sql: string): Promise<void> {
      await client.query(sql);
    },

    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      const spName = `sp_nested_${++savepointCounter.value}`;
      await client.query(`SAVEPOINT ${spName}`);
      try {
        const result = await runWithDbTransactionClient(bound, () => fn(bound));
        await client.query(`RELEASE SAVEPOINT ${spName}`);
        return result;
      } catch (err) {
        await client.query(`ROLLBACK TO SAVEPOINT ${spName}`).catch(() => {});
        await client.query(`RELEASE SAVEPOINT ${spName}`).catch(() => {});
        throw err;
      }
    },

    async searchFullText(
      rawQuery: string,
      opts: FullTextSearchOptions = {}
    ): Promise<SearchHitRow[]> {
      const trimmed = (rawQuery || "").trim();
      if (!trimmed) return [];
      const limit = Math.max(1, Math.min(200, Number(opts.limit ?? 30)));
      const scopedUser = normalizeUserScope(opts.userId);

      const conditions: string[] = [
        "si.tsv @@ websearch_to_tsquery('english', $1)",
        "(si.entity_type != 'chunk' OR COALESCE(m.is_active, 1) = 1)",
      ];
      const params: unknown[] = [trimmed];

      if (opts.subjectId) {
        params.push(opts.subjectId);
        conditions.push(`si.subject_id = $${params.length}`);
      }

      if (scopedUser) {
        params.push(scopedUser);
        conditions.push(`s.user_id = $${params.length}`);
      }

      params.push(limit);
      const sql = `
        SELECT
          si.entity_type,
          si.entity_id,
          si.subject_id,
          COALESCE(si.chunk_id, '') AS chunk_id,
          COALESCE(si.title, '') AS title,
          ts_headline(
            'english',
            COALESCE(si.body, ''),
            websearch_to_tsquery('english', $1),
            'StartSel=[[MARK]], StopSel=[[/MARK]], MaxWords=25, MinWords=10, ShortWord=2'
          ) AS snippet,
          ts_rank_cd(si.tsv, websearch_to_tsquery('english', $1)) AS rank,
          s.title AS subject_title,
          s.domain_category AS domain_category
        FROM public."search_index" si
        JOIN public."subjects" s ON s."id" = si.subject_id
        LEFT JOIN public."chunks" c ON si.entity_type = 'chunk' AND c."id" = si.entity_id
        LEFT JOIN public."study_materials" m ON m."id" = COALESCE(c."material_id", c."source_id")
        WHERE ${conditions.join(" AND ")}
        ORDER BY rank DESC
        LIMIT $${params.length}
      `;
      const res = await client.query<QueryResultRow>(sql, params);
      return res.rows as SearchHitRow[];
    },
  };

  return bound;
}

export function createPostgresDbClient(poolOverride?: Pool): DbClient {
  ensurePgTypeParsers();

  const resolvePool = (): Pool => poolOverride ?? getPgPool();
  const boundClients = new WeakSet<DbClient>();

  function getReusableBoundClient(): DbClient | undefined {
    const activeTx = getActiveTxClient();
    return activeTx && boundClients.has(activeTx) ? activeTx : undefined;
  }

  function registerBoundClient(
    client: PoolClient,
    savepointCounter: { value: number }
  ): DbClient {
    const bound = buildBoundPgClient(client, savepointCounter);
    boundClients.add(bound);
    return bound;
  }

  async function withScopedClient<T>(
    fn: (client: PoolClient, savepointCounter: { value: number }) => Promise<T>
  ): Promise<T> {
    const scope = await resolveCurrentUserScope();
    const client = await resolvePool().connect();
    const savepointCounter = { value: 0 };

    if (!scope) {
      try {
        return await fn(client, savepointCounter);
      } finally {
        client.release();
      }
    }

    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('app.current_user_id', $1, true)",
        [scope]
      );
      const result = await fn(client, savepointCounter);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const root: DbClient = {
    dialect: "postgres",

    async query<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T[]> {
      const reused = getReusableBoundClient();
      if (reused) return reused.query<T>(sql, params);
      return withScopedClient(async (client, sp) =>
        registerBoundClient(client, sp).query<T>(sql, params)
      );
    },

    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | null> {
      const reused = getReusableBoundClient();
      if (reused) return reused.queryOne<T>(sql, params);
      return withScopedClient(async (client, sp) =>
        registerBoundClient(client, sp).queryOne<T>(sql, params)
      );
    },

    async execute(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<RunResult> {
      const reused = getReusableBoundClient();
      if (reused) return reused.execute(sql, params);
      return withScopedClient(async (client, sp) =>
        registerBoundClient(client, sp).execute(sql, params)
      );
    },

    async exec(sql: string): Promise<void> {
      const reused = getReusableBoundClient();
      if (reused) return reused.exec(sql);
      return withScopedClient(async (client, sp) =>
        registerBoundClient(client, sp).exec(sql)
      );
    },

    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      const reused = getReusableBoundClient();
      if (reused) return reused.transaction(fn);
      const scope = await resolveCurrentUserScope();
      const client = await resolvePool().connect();
      const savepointCounter = { value: 0 };
      const bound = registerBoundClient(client, savepointCounter);

      try {
        await client.query("BEGIN");
        if (scope) {
          await client.query(
            "SELECT set_config('app.current_user_id', $1, true)",
            [scope]
          );
        }
        const result = await runWithDbTransactionClient(bound, () => fn(bound));
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async searchFullText(
      rawQuery: string,
      opts: FullTextSearchOptions = {}
    ): Promise<SearchHitRow[]> {
      const reused = getReusableBoundClient();
      if (reused) return reused.searchFullText(rawQuery, opts);
      return withScopedClient(async (client, sp) =>
        registerBoundClient(client, sp).searchFullText(rawQuery, opts)
      );
    },
  };

  return root;
}
