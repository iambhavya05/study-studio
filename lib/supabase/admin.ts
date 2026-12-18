import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig, getSupabaseServiceKey } from "./env";

declare global {
  var __studyStudioSupabaseAdmin: SupabaseClient | undefined;
}

/**
 * Returns a lazy singleton server-only Supabase admin client (bypasses RLS via service_role).
 * Returns `null` if required env vars are absent. Never import from client components.
 */
export function getSupabaseAdminClient(): SupabaseClient | null {
  if (globalThis.__studyStudioSupabaseAdmin) {
    return globalThis.__studyStudioSupabaseAdmin;
  }
  const config = getSupabasePublicConfig();
  const serviceKey = getSupabaseServiceKey();
  if (!config || !serviceKey) return null;

  const client = createClient(config.url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  globalThis.__studyStudioSupabaseAdmin = client;
  return client;
}
