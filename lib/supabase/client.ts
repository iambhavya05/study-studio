"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "./env";

/**
 * Creates a browser Supabase client using `@supabase/ssr`.
 * Returns `null` when public Supabase env vars are not configured so callers
 * and build-time prerenders never crash.
 */
export function createSupabaseBrowserClient(): SupabaseClient | null {
  const config = getSupabasePublicConfig();
  if (!config) return null;
  return createBrowserClient(config.url, config.anonKey);
}
