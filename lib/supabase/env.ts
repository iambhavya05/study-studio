export type DatabaseBackend = "sqlite" | "supabase_postgres";

export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

function readEnv(name: string): string | null {
  const value = process.env[name];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Returns public Supabase URL and anon key when both are configured.
 * Safe to call during build time and SSR without throwing.
 */
export function getSupabasePublicConfig(): SupabasePublicConfig | null {
  const url = readEnv("NEXT_PUBLIC_SUPABASE_URL");
  const anonKey = readEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

/**
 * Returns the Supabase service-role key (server-only). Never expose to clients.
 */
export function getSupabaseServiceKey(): string | null {
  return readEnv("SUPABASE_SERVICE_ROLE_KEY");
}

/**
 * Resolves the Postgres connection URL.
 * - Pooled (default, serverless runtime): DATABASE_URL_POOLED ?? DATABASE_URL ?? POSTGRES_URL
 * - Direct (migrations / DDL): DIRECT_URL ?? POSTGRES_URL_NON_POOLING ?? DATABASE_URL ?? POSTGRES_URL
 */
export function getPostgresConnectionUrl(options?: { pooled?: boolean }): string | null {
  const pooled = options?.pooled ?? true;
  if (pooled) {
    return (
      readEnv("DATABASE_URL_POOLED") ??
      readEnv("DATABASE_URL") ??
      readEnv("POSTGRES_URL")
    );
  }
  return (
    readEnv("DIRECT_URL") ??
    readEnv("POSTGRES_URL_NON_POOLING") ??
    readEnv("DATABASE_URL") ??
    readEnv("POSTGRES_URL")
  );
}

/**
 * Determines the active database backend.
 * Respects explicit `DB_BACKEND`; otherwise auto-selects `supabase_postgres` on Vercel
 * only when a Postgres connection string is present.
 */
export function getDatabaseBackend(): DatabaseBackend {
  const raw = readEnv("DB_BACKEND")?.toLowerCase();
  if (raw === "postgres" || raw === "supabase" || raw === "supabase_postgres") {
    return "supabase_postgres";
  }
  if (raw === "sqlite") {
    return "sqlite";
  }
  if (readEnv("VERCEL") === "1" && getPostgresConnectionUrl({ pooled: true })) {
    return "supabase_postgres";
  }
  return "sqlite";
}

export function isSupabasePostgresHost(connectionUrl: string): boolean {
  try {
    const parsed = new URL(connectionUrl);
    return (
      parsed.hostname.endsWith(".supabase.co") ||
      parsed.hostname.endsWith(".supabase.com") ||
      parsed.hostname.endsWith(".pooler.supabase.com")
    );
  } catch {
    return /supabase\.(co|com)/i.test(connectionUrl);
  }
}
