"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import {
  BookMarked,
  Link2,
  LogIn,
  LogOut,
  Search,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { BulkLinksDumpModal } from "./BulkLinksDumpModal";
import { LiveDigitalClock } from "./LiveDigitalClock";
import type { AppSettings } from "@/lib/types";
import type { UserProfile } from "@/types/study-studio-v5";

export interface TopBarProps {
  settings: AppSettings;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
  initialUser?: UserProfile | null;
  userCount?: number;
  onBulkLinksCommitted?: () => void;
  activeExamTitle?: string | null;
  activeTargetDate?: string | null;
  breadcrumb?: {
    subjectTitle: string;
    domainLabel: string;
    domainBadgeClass: string;
  };
  collapsed?: boolean;
  compact?: boolean;
}

export function TopBar({
  settings,
  onOpenSettings,
  onOpenSearch,
  initialUser,
  onBulkLinksCommitted,
  activeExamTitle,
  activeTargetDate,
  breadcrumb,
  collapsed = false,
  compact = false,
}: TopBarProps) {
  const router = useRouter();
  const accountChipId = useId();
  const [bulkLinksOpen, setBulkLinksOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const isSignedInAccount = Boolean(
    initialUser &&
      !initialUser.email?.toLowerCase().endsWith("@localhost") &&
      initialUser.role !== "local"
  );
  const accountLabel =
    initialUser?.display_name?.trim() || initialUser?.email || "Account";
  const accountInitial = accountLabel.charAt(0).toUpperCase() || "U";

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (res.ok) {
        window.location.assign("/signin");
        return;
      }
    } catch {
      // Allow retry if network failed
    }
    setSigningOut(false);
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === "l") {
        e.preventDefault();
        setBulkLinksOpen(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && key === "k") {
        e.preventDefault();
        onOpenSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenSearch]);

  return (
    <>
      {!collapsed && (
        <header className="sticky top-0 z-30 border-b border-[#e5dfd5] bg-[#faf8f5]/95 backdrop-blur">
          <div
            className={`mx-auto flex max-w-[1600px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6 ${
              compact ? "h-11" : "h-14"
            }`}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <Link
              href="/"
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-sm font-semibold tracking-tight text-[#1c1917] hover:text-[#9a3412]"
            >
              <BookMarked className="h-4 w-4 shrink-0 text-[#9a3412]" />
              <span>Study Studio</span>
            </Link>

            {breadcrumb && (
              <>
                <span className="shrink-0 text-[#a8a29e]">/</span>
                <span className="min-w-0 truncate text-sm font-medium text-[#1c1917]">
                  {breadcrumb.subjectTitle}
                </span>
                <span
                  className={`hidden shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium md:inline-flex ${breadcrumb.domainBadgeClass}`}
                >
                  {breadcrumb.domainLabel}
                </span>
              </>
            )}
          </div>

          <div className="flex min-w-0 shrink items-center gap-1.5 sm:gap-2">
            <LiveDigitalClock
              activeExamTitle={activeExamTitle}
              activeTargetDate={activeTargetDate}
              onOpenClockSettings={onOpenSettings}
              className="min-w-0 shrink max-lg:[&_.rounded-full]:hidden max-sm:gap-1 max-sm:px-2 max-sm:[&>svg]:hidden"
            />

            <button
              type="button"
              onClick={() => setBulkLinksOpen(true)}
              aria-label="Open Bulk Knowledge Links Dump"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:border-[#0f766e]/50 hover:bg-[#f3efe9] sm:px-2.5"
            >
              <Link2 className="h-3.5 w-3.5 shrink-0 text-[#0f766e]" aria-hidden="true" />
              <span className="hidden whitespace-nowrap xl:inline">Dump Links</span>
              <kbd className="hidden rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 font-mono text-[10px] text-[#78716c] 2xl:inline">
                ⌘⇧L
              </kbd>
            </button>

            <button
              type="button"
              onClick={onOpenSearch}
              aria-label="Search knowledge"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#57534e] transition-colors hover:border-[#9a3412]/50 hover:text-[#1c1917] sm:gap-2 sm:px-3"
            >
              <Search className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden whitespace-nowrap lg:inline">Search knowledge…</span>
              <kbd className="hidden rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 font-mono text-[10px] text-[#78716c] xl:inline">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Open BYOK AI Settings"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] sm:px-2.5"
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  settings.hasApiKey ? "bg-[#0f766e]" : "bg-amber-500"
                }`}
              />
              <Settings className="h-3.5 w-3.5 shrink-0 text-[#57534e]" />
              <span className="hidden whitespace-nowrap sm:inline">Settings</span>
            </button>

              {isSignedInAccount ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    id={accountChipId}
                    title={
                      initialUser?.role === "guest"
                        ? "Temporary 24-hour guest testing workspace"
                        : initialUser?.email || accountLabel
                    }
                    className="hidden shrink-0 items-center gap-1.5 rounded-full border border-[#e5dfd5] bg-[#faf8f5] py-0.5 pl-0.5 pr-1 text-[11px] font-medium text-[#1c1917] sm:inline-flex xl:pr-2.5"
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#9a3412]/12 text-[10px] font-semibold text-[#9a3412]"
                    >
                      {accountInitial}
                    </span>
                    <span className="hidden max-w-[96px] truncate xl:inline">
                      {accountLabel}
                    </span>
                    {initialUser?.role === "guest" && (
                      <span className="hidden rounded bg-amber-100 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-amber-900 xl:inline">
                        24h
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    disabled={signingOut}
                    aria-label="Sign out"
                    aria-describedby={accountChipId}
                    title="Sign out"
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs font-medium text-[#57534e] transition-colors hover:border-[#9a3412]/40 hover:bg-[#f3efe9] hover:text-[#1c1917] disabled:cursor-not-allowed disabled:opacity-60 sm:px-2.5"
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="hidden lg:inline">
                      {signingOut ? "Signing out…" : "Sign out"}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    title="Strictly Local-First Single-User Mode"
                    className="hidden shrink-0 items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#57534e] xl:inline-flex"
                  >
                    <ShieldCheck className="h-3 w-3 shrink-0 text-[#0f766e]" />
                    Local
                  </span>
                  <Link
                    href="/signin"
                    aria-label="Sign in"
                    title="Sign in"
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs font-medium text-[#9a3412] transition-colors hover:border-[#9a3412]/50 hover:bg-[#fff7ed] sm:px-2.5"
                  >
                    <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="hidden lg:inline">Sign in</span>
                  </Link>
                </div>
              )}
            </div>
          </div>
        </header>
      )}

      <BulkLinksDumpModal
        open={bulkLinksOpen}
        onClose={() => setBulkLinksOpen(false)}
        onCommitted={() => {
          if (onBulkLinksCommitted) {
            onBulkLinksCommitted();
          } else {
            router.refresh();
          }
        }}
      />
    </>
  );
}
