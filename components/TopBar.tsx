"use client";

import Link from "next/link";
import { useEffect } from "react";
import { BookMarked, Search, Settings } from "lucide-react";
import type { AppSettings } from "@/lib/types";

interface TopBarProps {
  settings: AppSettings;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
  breadcrumb?: {
    subjectTitle: string;
    domainLabel: string;
    domainBadgeClass: string;
  };
}

export function TopBar({
  settings,
  onOpenSettings,
  onOpenSearch,
  breadcrumb,
}: TopBarProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenSearch]);

  return (
    <header className="sticky top-0 z-30 border-b border-[#e5dfd5] bg-[#faf8f5]/95 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-[1600px] items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/"
            className="inline-flex shrink-0 items-center gap-2 text-sm font-semibold tracking-tight text-[#1c1917] hover:text-[#9a3412]"
          >
            <BookMarked className="h-4 w-4 text-[#9a3412]" />
            <span>Study Studio</span>
          </Link>

          {breadcrumb && (
            <>
              <span className="text-[#a8a29e]">/</span>
              <span className="truncate text-sm font-medium text-[#1c1917]">
                {breadcrumb.subjectTitle}
              </span>
              <span
                className={`hidden shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium sm:inline-flex ${breadcrumb.domainBadgeClass}`}
              >
                {breadcrumb.domainLabel}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenSearch}
            className="inline-flex items-center gap-2 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs text-[#57534e] transition-colors hover:border-[#9a3412]/50 hover:text-[#1c1917]"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Search knowledge…</span>
            <kbd className="rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 font-mono text-[10px] text-[#78716c]">
              ⌘K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Open BYOK AI Settings"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                settings.hasApiKey ? "bg-[#0f766e]" : "bg-amber-500"
              }`}
            />
            <Settings className="h-3.5 w-3.5 text-[#57534e]" />
            <span className="hidden sm:inline">Settings</span>
          </button>
        </div>
      </div>
    </header>
  );
}
