"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Inbox,
  Loader2,
  RefreshCw,
  Save,
  Search,
  ServerCrash,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  ErrorLogCounts,
  ErrorLogRecord,
  ErrorLogSource,
  ErrorLogStatus,
} from "@/lib/errors/types";

interface PromptRecord {
  id: string;
  title: string;
  model_used: string;
  prompt_markdown: string;
  summary: string | null;
  created_at: string;
}

interface PromptGenErrorState {
  error: string;
  code?: string;
  rawContext?: string;
}

const SOURCE_META: Record<
  ErrorLogSource,
  { label: string; badgeClass: string; pillClass: string }
> = {
  api_error: {
    label: "API / HTTP",
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
    pillClass: "border-rose-700 bg-rose-700 text-white",
  },
  ai_fallback: {
    label: "AI Fallback",
    badgeClass: "border-amber-200 bg-amber-50 text-amber-900",
    pillClass: "border-amber-700 bg-amber-700 text-white",
  },
  runtime_error: {
    label: "Runtime JS",
    badgeClass: "border-purple-200 bg-purple-50 text-purple-800",
    pillClass: "border-purple-700 bg-purple-700 text-white",
  },
  unhandled_rejection: {
    label: "Promise Rejection",
    badgeClass: "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-800",
    pillClass: "border-fuchsia-700 bg-fuchsia-700 text-white",
  },
  ui_error: {
    label: "UI Guard",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-800",
    pillClass: "border-sky-700 bg-sky-700 text-white",
  },
};

const STATUS_OPTIONS: ReadonlyArray<{
  value: ErrorLogStatus;
  label: string;
  chipClass: string;
}> = [
  {
    value: "open",
    label: "Open",
    chipClass: "border-[#fed7aa] bg-[#fff7ed] text-[#9a3412]",
  },
  {
    value: "acknowledged",
    label: "Acknowledged",
    chipClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  {
    value: "resolved",
    label: "Resolved",
    chipClass: "border-emerald-200 bg-emerald-50 text-emerald-800",
  },
  {
    value: "ignored",
    label: "Ignored",
    chipClass: "border-[#e5dfd5] bg-[#f3efe9] text-[#57534e]",
  },
];

function formatTs(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ErrorInboxClient() {
  const router = useRouter();

  const [loadState, setLoadState] = useState<
    "loading" | "ready" | "forbidden" | "error"
  >("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ownerLabel, setOwnerLabel] = useState("Bhavya Choudhary");
  const [items, setItems] = useState<ErrorLogRecord[]>([]);
  const [counts, setCounts] = useState<ErrorLogCounts>({
    total: 0,
    open: 0,
    totalOccurrences: 0,
    apiError: 0,
    aiFallback: 0,
    runtimeError: 0,
    uiError: 0,
  });
  const [refreshing, setRefreshing] = useState(false);

  // Filters
  const [sourceFilter, setSourceFilter] = useState<ErrorLogSource | "all">(
    "all"
  );
  const [statusFilter, setStatusFilter] = useState<ErrorLogStatus | "all">(
    "all"
  );
  const [routeFilter, setRouteFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Selection & per-card UI
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedDetails, setExpandedDetails] = useState<Set<string>>(
    new Set()
  );
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Helium prompt modal state
  const [promptModalOpen, setPromptModalOpen] = useState(false);
  const [focusNote, setFocusNote] = useState("");
  const [markAsAcknowledged, setMarkAsAcknowledged] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [generatedPrompt, setGeneratedPrompt] = useState<PromptRecord | null>(
    null
  );
  const [updatedCount, setUpdatedCount] = useState(0);
  const [promptError, setPromptError] = useState<PromptGenErrorState | null>(
    null
  );
  const [showRawContext, setShowRawContext] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fetchErrors = useCallback(
    async (mode: "initial" | "refresh" = "initial") => {
      if (mode === "refresh") setRefreshing(true);
      else setLoadState("loading");
      setLoadError(null);

      try {
        const res = await fetch("/api/errors", { cache: "no-store" });
        if (res.status === 401) {
          router.replace("/signin?callbackUrl=/errors");
          return;
        }
        if (res.status === 403) {
          setLoadState("forbidden");
          return;
        }
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          setLoadError(
            payload?.error || `Failed to load Error Inbox (${res.status}).`
          );
          setLoadState("error");
          return;
        }
        const data = (await res.json()) as {
          items?: ErrorLogRecord[];
          counts?: ErrorLogCounts;
          ownerLabel?: string;
        };
        const nextItems = Array.isArray(data.items) ? data.items : [];
        setItems(nextItems);
        if (data.counts) setCounts(data.counts);
        if (data.ownerLabel) setOwnerLabel(data.ownerLabel);
        setNoteDrafts((prev) => {
          const merged = { ...prev };
          for (const it of nextItems) {
            if (!(it.id in merged)) {
              merged[it.id] = it.owner_note ?? "";
            }
          }
          return merged;
        });
        setLoadState("ready");
      } catch {
        setLoadError("Network error while loading Error Inbox.");
        setLoadState("error");
      } finally {
        if (mode === "refresh") setRefreshing(false);
      }
    },
    [router]
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (!active) return;
      await fetchErrors("initial");
    })();
    return () => {
      active = false;
    };
  }, [fetchErrors]);

  const distinctRoutes = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.route) set.add(item.route);
    }
    return Array.from(set).sort();
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (sourceFilter !== "all" && item.source !== sourceFilter) return false;
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (routeFilter !== "all" && item.route !== routeFilter) return false;
      if (q) {
        const hay = [
          item.message,
          item.endpoint,
          item.feature,
          item.route,
          item.reporter_name,
          item.reporter_email,
          item.owner_note,
          String(item.status_code ?? ""),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, sourceFilter, statusFilter, routeFilter, searchQuery]);

  const allFilteredSelected =
    filteredItems.length > 0 &&
    filteredItems.every((i) => selectedIds.has(i.id));

  const toggleSelectItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const it of filteredItems) next.delete(it.id);
      } else {
        for (const it of filteredItems) next.add(it.id);
      }
      return next;
    });
  };

  const handlePatchItem = async (
    id: string,
    patch: { status?: ErrorLogStatus; ownerNote?: string }
  ) => {
    setSavingId(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/errors/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setActionError(err?.error || "Failed to update error log.");
        return;
      }
      const data = (await res.json()) as { item?: ErrorLogRecord };
      if (data.item) {
        const updated = data.item;
        setItems((prev) => prev.map((it) => (it.id === id ? updated : it)));
        void fetchErrors("refresh");
      }
      setSavedId(id);
      window.setTimeout(() => {
        setSavedId((prev) => (prev === id ? null : prev));
      }, 1600);
    } catch {
      setActionError("Network error while updating error log.");
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteItem = async (id: string) => {
    setDeletingId(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/errors/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setActionError(err?.error || "Failed to delete error log.");
        return;
      }
      setItems((prev) => prev.filter((it) => it.id !== id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      void fetchErrors("refresh");
    } catch {
      setActionError("Network error while deleting error log.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleGeneratePrompt = async () => {
    if (generating) return;
    setGenerating(true);
    setPromptError(null);
    setGeneratedPrompt(null);
    setUpdatedCount(0);
    setShowRawContext(false);

    try {
      const ids = Array.from(selectedIds);
      const res = await fetch("/api/errors/generate-prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(ids.length > 0 ? { itemIds: ids } : {}),
          ...(ids.length === 0 && statusFilter !== "all"
            ? { statusFilter }
            : {}),
          ...(focusNote.trim() ? { focusNote: focusNote.trim() } : {}),
          markAsAcknowledged,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | {
            prompt?: PromptRecord;
            updatedCount?: number;
            error?: string;
            code?: string;
            rawContext?: string;
          }
        | null;

      if (!res.ok || !data?.prompt) {
        setPromptError({
          error: data?.error || `Failed to generate prompt (${res.status}).`,
          code: data?.code,
          rawContext: data?.rawContext,
        });
        return;
      }
      setGeneratedPrompt(data.prompt);
      setUpdatedCount(data.updatedCount ?? 0);
      if ((data.updatedCount ?? 0) > 0) {
        void fetchErrors("refresh");
      }
    } catch {
      setPromptError({ error: "Network error while contacting Gemini Helium." });
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      setActionError("Clipboard copy failed — copy manually.");
    }
  };

  if (loadState === "loading") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#faf8f5] px-4">
        <div className="flex items-center gap-2.5 rounded-2xl border border-[#e5dfd5] bg-white px-5 py-4 text-sm text-[#57534e] shadow-sm">
          <Loader2 className="h-4 w-4 animate-spin text-rose-700" />
          <span>Loading Error Inbox…</span>
        </div>
      </main>
    );
  }

  if (loadState === "forbidden") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#faf8f5] px-4">
        <div className="max-w-md rounded-2xl border border-[#e5dfd5] bg-white p-7 text-center shadow-sm">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-rose-200 bg-rose-50 text-rose-700">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <h1 className="mt-4 font-serif text-xl font-medium text-[#1c1917]">
            Owner Inbox Only
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-[#57534e]">
            The Auto-Captured Error Inbox is restricted to {ownerLabel}. Your
            errors are still logged safely when they occur.
          </p>
          <Link
            href="/"
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[#1c1917] px-4 py-2 text-xs font-semibold text-[#faf8f5] hover:bg-[#9a3412]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Study Studio
          </Link>
        </div>
      </main>
    );
  }

  if (loadState === "error") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#faf8f5] px-4">
        <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-7 text-center shadow-sm">
          <AlertTriangle className="mx-auto h-7 w-7 text-rose-700" />
          <h1 className="mt-3 font-serif text-lg font-medium text-[#1c1917]">
            Could not load Error Inbox
          </h1>
          <p className="mt-1.5 text-xs text-[#57534e]">{loadError}</p>
          <button
            type="button"
            onClick={() => void fetchErrors("initial")}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-[#faf8f5] text-[#1c1917]">
      <header className="sticky top-0 z-20 border-b border-[#e5dfd5] bg-[#faf8f5]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href="/"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] transition hover:border-[#9a3412]/40 hover:text-[#9a3412]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Study Studio</span>
            </Link>
            <Link
              href="/feedback"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] transition hover:border-[#9a3412]/40 hover:text-[#9a3412]"
            >
              <Inbox className="h-3.5 w-3.5 text-[#9a3412]" />
              <span>Feedback Inbox</span>
            </Link>
            <span className="hidden h-4 w-px bg-[#d6cbbd] sm:inline-block" />
            <div className="min-w-0">
              <h1 className="truncate font-serif text-xl font-medium tracking-tight text-[#1c1917] sm:text-2xl">
                Error Inbox
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e5dfd5] bg-white px-3 py-1 font-mono text-[11px] font-medium text-[#57534e]">
              <Sparkles className="h-3 w-3 text-[#9a3412]" />
              Model: gemini-helium
            </span>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchErrors("refresh")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 pb-24 sm:px-6">
        {/* KPI Strip */}
        <section
          aria-label="Error summary"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
        >
          {[
            {
              key: "total",
              label: "Unique Logs",
              value: counts.total,
              accent: "text-[#1c1917]",
              onClick: () => {
                setSourceFilter("all");
                setStatusFilter("all");
              },
            },
            {
              key: "open",
              label: "Open",
              value: counts.open,
              accent: "text-rose-700",
              onClick: () => setStatusFilter("open"),
            },
            {
              key: "occ",
              label: "Occurrences",
              value: counts.totalOccurrences,
              accent: "text-[#9a3412]",
              onClick: () => setStatusFilter("all"),
            },
            {
              key: "api",
              label: "API / HTTP",
              value: counts.apiError,
              accent: "text-rose-800",
              onClick: () => setSourceFilter("api_error"),
            },
            {
              key: "ai",
              label: "AI Fallbacks",
              value: counts.aiFallback,
              accent: "text-amber-700",
              onClick: () => setSourceFilter("ai_fallback"),
            },
            {
              key: "rt",
              label: "Runtime / UI",
              value: counts.runtimeError + counts.uiError,
              accent: "text-purple-700",
              onClick: () => setSourceFilter("runtime_error"),
            },
          ].map((kpi) => (
            <button
              key={kpi.key}
              type="button"
              onClick={kpi.onClick}
              className="rounded-2xl border border-[#e5dfd5] bg-white p-4 text-left transition hover:border-rose-300"
            >
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#78716c]">
                {kpi.label}
              </p>
              <p className={`mt-1.5 font-serif text-2xl font-semibold ${kpi.accent}`}>
                {kpi.value}
              </p>
            </button>
          ))}
        </section>

        {/* Action Toolbar */}
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e5dfd5] bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#1c1917]">
              <input
                type="checkbox"
                checked={allFilteredSelected}
                onChange={toggleSelectFiltered}
                disabled={filteredItems.length === 0}
                className="h-4 w-4 rounded border-[#d6cbbd] accent-rose-700"
              />
              <span>Select filtered ({filteredItems.length})</span>
            </label>
            {selectedIds.size > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-800">
                {selectedIds.size} selected
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  aria-label="Clear selection"
                  className="hover:text-rose-950"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={items.length === 0}
            onClick={() => {
              setPromptError(null);
              setGeneratedPrompt(null);
              setShowRawContext(false);
              setPromptModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>
              Generate Fix Prompt (Helium)
              {selectedIds.size > 0 ? ` · ${selectedIds.size}` : ""}
            </span>
          </button>
        </section>

        {/* Filters */}
        <section className="space-y-3 rounded-2xl border border-[#e5dfd5] bg-white p-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSourceFilter("all")}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                sourceFilter === "all"
                  ? "border-[#1c1917] bg-[#1c1917] text-[#faf8f5]"
                  : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              All Sources
            </button>
            {(Object.keys(SOURCE_META) as ErrorLogSource[]).map((src) => {
              const meta = SOURCE_META[src];
              const active = sourceFilter === src;
              return (
                <button
                  key={src}
                  type="button"
                  onClick={() => setSourceFilter(src)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    active
                      ? meta.pillClass
                      : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917]"
                  }`}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-[180px_220px_minmax(0,1fr)]">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as ErrorLogStatus | "all")
              }
              className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs text-[#1c1917] focus:border-rose-600 focus:outline-none"
            >
              <option value="all">All statuses</option>
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by route"
              value={routeFilter}
              onChange={(e) => setRouteFilter(e.target.value)}
              className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 font-mono text-xs text-[#1c1917] focus:border-rose-600 focus:outline-none"
            >
              <option value="all">All routes ({distinctRoutes.length})</option>
              {distinctRoutes.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#78716c]" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search message, endpoint, status code, route…"
                className="w-full rounded-xl border border-[#e5dfd5] bg-[#faf8f5] py-2 pl-9 pr-3 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-rose-600 focus:outline-none"
              />
            </div>
          </div>
        </section>

        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Dismiss error"
              className="rounded p-0.5 hover:bg-rose-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Error Log Cards */}
        {filteredItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#d6cbbd] bg-white px-6 py-14 text-center">
            <ServerCrash className="mx-auto h-7 w-7 text-[#a8a29e]" />
            <p className="mt-2 font-serif text-lg text-[#1c1917]">
              {items.length === 0
                ? "No errors captured yet"
                : "No errors match these filters"}
            </p>
            <p className="mt-1 text-xs text-[#78716c]">
              HTTP 4xx/5xx responses, AI fallback warnings (429/503), and client
              exceptions are automatically logged here.
            </p>
          </div>
        ) : (
          <ul className="space-y-3.5">
            {filteredItems.map((item) => {
              const sMeta = SOURCE_META[item.source] ?? SOURCE_META.api_error;
              const statusMeta =
                STATUS_OPTIONS.find((s) => s.value === item.status) ??
                STATUS_OPTIONS[0];
              const isSelected = selectedIds.has(item.id);
              const detailOpen = expandedDetails.has(item.id);
              const noteDraft = noteDrafts[item.id] ?? item.owner_note ?? "";
              const noteDirty = noteDraft !== (item.owner_note ?? "");

              return (
                <li
                  key={item.id}
                  className={`rounded-2xl border bg-white p-4 sm:p-5 transition ${
                    isSelected
                      ? "border-rose-400 ring-2 ring-rose-500/15"
                      : "border-[#e5dfd5]"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectItem(item.id)}
                        aria-label={`Select error ${item.message.slice(0, 40)}`}
                        className="mt-1 h-4 w-4 shrink-0 rounded border-[#d6cbbd] accent-rose-700"
                      />
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${sMeta.badgeClass}`}
                          >
                            {sMeta.label}
                            {item.status_code ? ` · ${item.status_code}` : ""}
                          </span>
                          <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#1c1917]">
                            &times;{item.occurrence_count}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusMeta.chipClass}`}
                          >
                            {statusMeta.label}
                          </span>
                          <span className="rounded-md bg-[#f3efe9] px-2 py-0.5 font-mono text-[11px] text-[#1c1917]">
                            {item.route}
                          </span>
                          {item.feature && (
                            <span className="rounded-md border border-[#e5dfd5] px-2 py-0.5 font-mono text-[10px] text-[#57534e]">
                              {item.feature}
                            </span>
                          )}
                        </div>

                        {item.endpoint && (
                          <p className="font-mono text-xs font-semibold text-[#1c1917]">
                            {item.http_method ? `${item.http_method} ` : ""}
                            {item.endpoint}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right text-[11px] text-[#78716c]">
                      <p className="font-medium text-[#1c1917]">
                        {item.reporter_name}
                      </p>
                      <p className="font-mono text-[10px]">
                        Last: {formatTs(item.last_seen_at)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 ml-7 rounded-xl border border-rose-200/70 bg-rose-50/40 px-3.5 py-2.5">
                    <p className="break-words font-mono text-xs leading-relaxed text-[#1c1917]">
                      {item.message}
                    </p>
                  </div>

                  <div className="mt-3 ml-7">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDetails((prev) => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        })
                      }
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#57534e] hover:text-rose-700"
                    >
                      <Terminal className="h-3.5 w-3.5 text-rose-700" />
                      <span>Context &amp; Details</span>
                      {detailOpen ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {detailOpen && (
                      <pre className="mt-2 max-h-60 overflow-auto rounded-xl border border-[#e5dfd5] bg-[#1c1917] p-3 font-mono text-[11px] leading-relaxed text-[#faf8f5] whitespace-pre-wrap">
                        {JSON.stringify(
                          {
                            fingerprint: item.fingerprint,
                            firstSeen: item.first_seen_at,
                            lastSeen: item.last_seen_at,
                            ...item.detail,
                          },
                          null,
                          2
                        )}
                      </pre>
                    )}
                  </div>

                  {/* Triage Footer */}
                  <div className="mt-3 ml-7 flex flex-wrap items-center gap-2 border-t border-[#f3efe9] pt-3">
                    <select
                      aria-label="Error status"
                      value={item.status}
                      disabled={savingId === item.id}
                      onChange={(e) =>
                        void handlePatchItem(item.id, {
                          status: e.target.value as ErrorLogStatus,
                        })
                      }
                      className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs font-medium text-[#1c1917] focus:border-rose-600 focus:outline-none"
                    >
                      {STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>

                    <input
                      type="text"
                      value={noteDraft}
                      onChange={(e) =>
                        setNoteDrafts((prev) => ({
                          ...prev,
                          [item.id]: e.target.value,
                        }))
                      }
                      placeholder="Add triage note…"
                      className="min-w-[180px] flex-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-rose-600 focus:outline-none"
                    />

                    <button
                      type="button"
                      disabled={!noteDirty || savingId === item.id}
                      onClick={() =>
                        void handlePatchItem(item.id, { ownerNote: noteDraft })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-45"
                    >
                      {savedId === item.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      <span>Save</span>
                    </button>

                    <button
                      type="button"
                      disabled={deletingId === item.id}
                      onClick={() => void handleDeleteItem(item.id)}
                      aria-label="Delete error log"
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-45"
                    >
                      {deletingId === item.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      <span>Delete</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </main>

      {/* Helium Error Fix Prompt Modal */}
      {promptModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Generate Antigravity fix prompt from errors"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1c1917]/45 p-4 backdrop-blur-xs"
        >
          <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-[#e5dfd5] bg-white px-5 py-4">
              <div>
                <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                  Generate Antigravity Fix Prompt (Helium)
                </h2>
                <p className="mt-0.5 text-xs text-[#78716c]">
                  {selectedIds.size > 0
                    ? `Synthesizing ${selectedIds.size} selected error log(s)`
                    : "Synthesizing open Error Inbox logs"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPromptModalOpen(false)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-[#78716c] hover:bg-[#f3efe9]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {!generatedPrompt && (
                <>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[#1c1917]">
                      Focus instructions (optional)
                    </label>
                    <textarea
                      rows={2}
                      value={focusNote}
                      onChange={(e) => setFocusNote(e.target.value)}
                      placeholder="e.g., Prioritize 413 upload errors and Gemini 503 transient fallbacks"
                      className="w-full rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-xs text-[#1c1917]"
                    />
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#1c1917]">
                    <input
                      type="checkbox"
                      checked={markAsAcknowledged}
                      onChange={(e) => setMarkAsAcknowledged(e.target.checked)}
                      className="h-4 w-4 rounded border-[#d6cbbd] accent-rose-700"
                    />
                    <span>Mark open included errors as Acknowledged</span>
                  </label>
                </>
              )}

              {promptError && (
                <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
                  <p className="font-semibold">{promptError.error}</p>
                  {promptError.rawContext && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowRawContext((v) => !v)}
                        className="font-medium underline"
                      >
                        {showRawContext
                          ? "Hide raw error context"
                          : "Show raw error context for manual copy"}
                      </button>
                      {showRawContext && (
                        <pre className="mt-2 max-h-60 overflow-auto rounded-lg bg-[#1c1917] p-3 font-mono text-[11px] text-[#faf8f5] whitespace-pre-wrap">
                          {promptError.rawContext}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}

              {generatedPrompt && (
                <div className="space-y-3">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
                    <p className="font-semibold">{generatedPrompt.title}</p>
                    {generatedPrompt.summary && (
                      <p className="mt-0.5 text-[11px]">
                        {generatedPrompt.summary}
                      </p>
                    )}
                    {updatedCount > 0 && (
                      <p className="mt-1 font-mono text-[10px]">
                        Marked {updatedCount} error(s) as acknowledged.
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopy(
                          "error-prompt",
                          generatedPrompt.prompt_markdown
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                    >
                      {copiedKey === "error-prompt" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {copiedKey === "error-prompt"
                          ? "Copied"
                          : "Copy Prompt"}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const blob = new Blob(
                          [generatedPrompt.prompt_markdown],
                          { type: "text/markdown;charset=utf-8" }
                        );
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = "error-inbox-fix-prompt.md";
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        URL.revokeObjectURL(url);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download .md</span>
                    </button>
                  </div>
                  <pre className="max-h-72 overflow-auto rounded-xl border border-[#e5dfd5] bg-[#1c1917] p-3.5 font-mono text-[11px] leading-relaxed text-[#faf8f5] whitespace-pre-wrap">
                    {generatedPrompt.prompt_markdown}
                  </pre>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#e5dfd5] bg-white px-5 py-3.5">
              <button
                type="button"
                onClick={() => setPromptModalOpen(false)}
                className="rounded-xl border border-[#e5dfd5] bg-white px-4 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
              >
                Close
              </button>
              {!generatedPrompt && (
                <button
                  type="button"
                  disabled={generating}
                  onClick={() => void handleGeneratePrompt()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
                >
                  {generating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>Generate with Helium</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
