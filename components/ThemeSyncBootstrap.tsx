"use client";

import { useEffect } from "react";
import {
  COLOR_SCHEME_STORAGE_KEY,
  applyColorSchemeToDocument,
  normalizeColorSchemePreference,
  readStoredColorScheme,
} from "@/lib/ui/color-scheme";

export function ThemeSyncBootstrap() {
  useEffect(() => {
    const syncFromStorage = () => {
      const stored = readStoredColorScheme();
      applyColorSchemeToDocument(stored, { persistLocal: false });
    };

    syncFromStorage();

    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === COLOR_SCHEME_STORAGE_KEY) {
        syncFromStorage();
      }
    };

    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const p = window.location.pathname || "/";
    if (
      p === "/signin" ||
      p.startsWith("/signin/") ||
      p === "/verify-email" ||
      p.startsWith("/verify-email/")
    ) {
      return;
    }

    let active = true;
    void fetch("/api/settings", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { colorScheme?: unknown } | null) => {
        if (!active || !data) return;
        const dbPref = normalizeColorSchemePreference(data.colorScheme);
        if (dbPref !== "system") {
          applyColorSchemeToDocument(dbPref, { persistLocal: true });
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, []);

  return null;
}
