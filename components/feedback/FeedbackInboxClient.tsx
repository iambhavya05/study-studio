"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bug,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  HelpCircle,
  History,
  Loader2,
  MinusCircle,
  MousePointerClick,
  PlusCircle,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  SquareDashed,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { GLITCH_FEATURE_KEY } from "@/lib/feedback/types";

type FeedbackMark = "clear" | "confusing" | "missing_needed" | "unwanted";
type FeedbackTargetKind = "element" | "empty_space" | "session";
type FeedbackSeverity = "low" | "medium" | "high";
type FeedbackItemStatus =
  | "open"
  | "triaged"
  | "prompted"
  | "resolved"
  | "dismissed";

interface FeedbackInteractionEvent {
  type: "route" | "click" | "error" | "api_error" | "mark" | "glitch" | "state";
  label: string;
  route: string;
  ts: string;
  meta?: Record<string, string | number | boolean | null>;
}

interface FeedbackItemRecord {
  id: string;
  user_id: string;
  author_name: string | null;
  author_email: string | null;
  session_id: string | null;
  route: string;
  element_mark: FeedbackMark;
  target_kind: FeedbackTargetKind;
  element_label: string | null;
  element_selector: string | null;
  element_tag: string | null;
  feature_key: string | null;
  bbox_json: string | null;
  point_json: string | null;
  note: string | null;
  severity: FeedbackSeverity;
  viewport_json: string | null;
  recent_events_json: string | null;
  status: FeedbackItemStatus;
  owner_note: string | null;
  created_at: string;
  updated_at: string;
}

interface FeedbackCounts {
  total: number;
  clear: number;
  confusing: number;
  missing_needed: number;
  unwanted: number;
  open: number;
}

interface FeedbackPromptRecord {
  id: string;
  owner_user_id: string;
  title: string;
  model_used: string;
  feedback_item_ids: string[] | string;
  prompt_markdown: string;
  summary: string | null;
  created_at: string;
}

interface PromptGenErrorState {
  error: string;
  code?: string;
  rawContext?: string;
  status?: number;
}

const MARK_CONFIG: Record<
  FeedbackMark,
  {
    label: string;
    icon: typeof CheckCircle2;
    badgeClass: string;
    pillActiveClass: string;
    kpiAccent: string;
  }
> = {
  clear: {
    label: "Clear",
    icon: CheckCircle2,
    badgeClass: "border-emerald-200 bg-emerald-50 text-emerald-800",
    pillActiveClass: "border-emerald-600 bg-emerald-600 text-white",
    kpiAccent: "text-emerald-700",
  },
  confusing: {
    label: "Confusing",
    icon: HelpCircle,
    badgeClass: "border-amber-200 bg-amber-50 text-amber-800",
    pillActiveClass: "border-amber-600 bg-amber-600 text-white",
    kpiAccent: "text-amber-700",
  },
  missing_needed: {
    label: "Missing / Needed",
    icon: PlusCircle,
    badgeClass: "border-sky-200 bg-sky-50 text-sky-800",
    pillActiveClass: "border-sky-600 bg-sky-600 text-white",
    kpiAccent: "text-sky-700",
  },
  unwanted: {
    label: "Unwanted",
    icon: MinusCircle,
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
    pillActiveClass: "border-rose-600 bg-rose-600 text-white",
    kpiAccent: "text-rose-700",
  },
};

const MARK_ORDER: readonly FeedbackMark[] = [
  "clear",
  "confusing",
  "missing_needed",
  "unwanted",
];

const STATUS_OPTIONS: ReadonlyArray<{
  value: FeedbackItemStatus;
  label: string;
  chipClass: string;
}> = [
  {
    value: "open",
    label: "Open",
    chipClass: "border-[#fed7aa] bg-[#fff7ed] text-[#9a3412]",
  },
  {
    value: "triaged",
    label: "Triaged",
    chipClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  {
    value: "prompted",
    label: "Prompted",
    chipClass: "border-violet-200 bg-violet-50 text-violet-800",
  },
  {
    value: "resolved",
    label: "Resolved",
    chipClass: "border-emerald-200 bg-emerald-50 text-emerald-800",
  },
  {
    value: "dismissed",
    label: "Dismissed",
    chipClass: "border-[#e5dfd5] bg-[#f3efe9] text-[#57534e]",
  },
];

const SEVERITY_CLASS: Record<FeedbackSeverity, string> = {
  low: "border-[#e5dfd5] bg-[#f3efe9] text-[#57534e]",
  medium: "border-amber-200 bg-amber-50 text-amber-800",
  high: "border-rose-200 bg-rose-50 text-rose-800",
};

const EVENT_TYPE_CLASS: Record<string, string> = {
  route: "bg-[#f3efe9] text-[#57534e]",
  click: "bg-sky-50 text-sky-800",
  error: "bg-rose-50 text-rose-800",
  api_error: "bg-amber-50 text-amber-800",
  mark: "bg-emerald-50 text-emerald-800",
};

function parseEvents(raw: string | null): FeedbackInteractionEvent[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseCoords(
  pointJson: string | null,
  bboxJson: string | null
): string | null {
  const parts: string[] = [];
  if (pointJson) {
    try {
      const p = JSON.parse(pointJson) as { x?: number; y?: number };
      if (typeof p.x === "number" && typeof p.y === "number") {
        parts.push(`pt (${Math.round(p.x)}, ${Math.round(p.y)})`);
      }
    } catch {
      // ignore invalid JSON
    }
  }
  if (bboxJson) {
    try {
      const b = JSON.parse(bboxJson) as {
        x?: number;
        y?: number;
        width?: number;
        height?: number;
      };
      if (typeof b.width === "number" && typeof b.height === "number") {
        parts.push(`${Math.round(b.width)}×${Math.round(b.height)}px`);
      }
    } catch {
      // ignore invalid JSON
    }
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function parsePromptItemCount(ids: string[] | string): number {
  if (Array.isArray(ids)) return ids.length;
  try {
    const parsed = JSON.parse(ids);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function formatTimestamp(iso: string): string {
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

function formatTimeOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function downloadMarkdown(title: string, markdown: string) {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "antigravity-feedback-prompt";
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slug}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function FeedbackInboxClient() {
  const router = useRouter();

  const [loadState, setLoadState] = useState<
    "loading" | "ready" | "forbidden" | "error"
  >("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ownerLabel, setOwnerLabel] = useState("Bhavya Choudhary");
  const [openErrorCount, setOpenErrorCount] = useState(0);
  const [items, setItems] = useState<FeedbackItemRecord[]>([]);
  const [counts, setCounts] = useState<FeedbackCounts>({
    total: 0,
    clear: 0,
    confusing: 0,
    missing_needed: 0,
    unwanted: 0,
    open: 0,
  });
  const [prompts, setPrompts] = useState<FeedbackPromptRecord[]>([]);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [expandedPromptId, setExpandedPromptId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Filters
  const [markFilter, setMarkFilter] = useState<FeedbackMark | "glitch" | "all">(
    "all"
  );
  const [statusFilter, setStatusFilter] = useState<FeedbackItemStatus | "all">(
    "all"
  );
  const [routeFilter, setRouteFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Selection & per-card UI state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedTimelines, setExpandedTimelines] = useState<Set<string>>(
    new Set()
  );
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Prompt modal state
  const [promptModalOpen, setPromptModalOpen] = useState(false);
  const [focusNote, setFocusNote] = useState("");
  const [markAsPrompted, setMarkAsPrompted] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [generatedPrompt, setGeneratedPrompt] =
    useState<FeedbackPromptRecord | null>(null);
  const [updatedCount, setUpdatedCount] = useState<number>(0);
  const [promptError, setPromptError] = useState<PromptGenErrorState | null>(
    null
  );
  const [showRawContext, setShowRawContext] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fetchPrompts = useCallback(async () => {
    try {
      const res = await fetch("/api/feedback/prompts", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { prompts?: FeedbackPromptRecord[] };
      if (Array.isArray(data.prompts)) {
        setPrompts(data.prompts);
      }
    } catch {
      // Prompt history is secondary; keep inbox usable.
    }
  }, []);

  const fetchInbox = useCallback(
    async (mode: "initial" | "retry" | "refresh" = "refresh") => {
      if (mode === "refresh") setRefreshing(true);
      else if (mode === "retry") setLoadState("loading");
      setLoadError(null);
      try {
        const res = await fetch("/api/feedback?scope=inbox", {
          cache: "no-store",
        });
        if (res.status === 401) {
          router.replace("/signin?callbackUrl=/feedback");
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
          setLoadError(payload?.error || `Failed to load inbox (${res.status})`);
          setLoadState("error");
          return;
        }
        const data = (await res.json()) as {
          items?: FeedbackItemRecord[];
          ownerLabel?: string;
          counts?: FeedbackCounts;
          openErrorCount?: number;
        };
        const nextItems = Array.isArray(data.items) ? data.items : [];
        setItems(nextItems);
        if (data.ownerLabel) setOwnerLabel(data.ownerLabel);
        if (typeof data.openErrorCount === "number") {
          setOpenErrorCount(data.openErrorCount);
        }
        if (data.counts) {
          setCounts(data.counts);
        } else {
          setCounts({
            total: nextItems.length,
            clear: nextItems.filter((i) => i.element_mark === "clear").length,
            confusing: nextItems.filter((i) => i.element_mark === "confusing")
              .length,
            missing_needed: nextItems.filter(
              (i) => i.element_mark === "missing_needed"
            ).length,
            unwanted: nextItems.filter((i) => i.element_mark === "unwanted")
              .length,
            open: nextItems.filter((i) => i.status === "open").length,
          });
        }
        setNoteDrafts((prev) => {
          const merged: Record<string, string> = { ...prev };
          for (const item of nextItems) {
            if (!(item.id in merged)) {
              merged[item.id] = item.owner_note ?? "";
            }
          }
          return merged;
        });
        setLoadState("ready");
        void fetchPrompts();
      } catch {
        setLoadError("Network error while loading feedback inbox.");
        setLoadState("error");
      } finally {
        if (mode === "refresh") setRefreshing(false);
      }
    },
    [router, fetchPrompts]
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (!active) return;
      await fetchInbox("initial");
    })();
    return () => {
      active = false;
    };
  }, [fetchInbox]);

  useEffect(() => {
    if (!promptModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPromptModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [promptModalOpen]);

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
      if (
        markFilter === "all" ||
        (markFilter === "glitch"
          ? item.feature_key === "glitch_recording"
          : item.element_mark === markFilter)
      ) {
        if (statusFilter !== "all" && item.status !== statusFilter) return false;
        if (routeFilter !== "all" && item.route !== routeFilter) return false;
        if (q) {
          const hay = [
            item.element_label,
            item.element_selector,
            item.route,
            item.note,
            item.owner_note,
            item.author_name,
            item.author_email,
            item.feature_key,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }
      return false;
    });
  }, [items, markFilter, statusFilter, routeFilter, searchQuery]);

  const hasActiveFilters =
    markFilter !== "all" ||
    statusFilter !== "all" ||
    routeFilter !== "all" ||
    searchQuery.trim().length > 0;

  const allFilteredSelected =
    filteredItems.length > 0 &&
    filteredItems.every((item) => selectedIds.has(item.id));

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
        for (const item of filteredItems) next.delete(item.id);
      } else {
        for (const item of filteredItems) next.add(item.id);
      }
      return next;
    });
  };

  const toggleTimeline = (id: string) => {
    setExpandedTimelines((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    } catch {
      setActionError("Clipboard permission denied — select and copy manually.");
    }
  };

  const handlePatchItem = async (
    id: string,
    patch: { status?: FeedbackItemStatus; ownerNote?: string }
  ) => {
    setSavingId(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/feedback/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setActionError(err?.error || "Failed to update feedback item.");
        return;
      }
      const data = (await res.json()) as { item?: FeedbackItemRecord };
      if (data.item) {
        const updated = data.item;
        setItems((prev) => {
          const next = prev.map((it) => (it.id === id ? updated : it));
          setCounts({
            total: next.length,
            clear: next.filter((i) => i.element_mark === "clear").length,
            confusing: next.filter((i) => i.element_mark === "confusing").length,
            missing_needed: next.filter(
              (i) => i.element_mark === "missing_needed"
            ).length,
            unwanted: next.filter((i) => i.element_mark === "unwanted").length,
            open: next.filter((i) => i.status === "open").length,
          });
          return next;
        });
        setNoteDrafts((prev) => ({
          ...prev,
          [id]: updated.owner_note ?? "",
        }));
      }
      setSavedId(id);
      window.setTimeout(() => {
        setSavedId((prev) => (prev === id ? null : prev));
      }, 1800);
    } catch {
      setActionError("Network error while saving update.");
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteItem = async (id: string) => {
    setDeletingId(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/feedback/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setActionError(err?.error || "Failed to delete feedback item.");
        return;
      }
      setItems((prev) => {
        const next = prev.filter((it) => it.id !== id);
        setCounts({
          total: next.length,
          clear: next.filter((i) => i.element_mark === "clear").length,
          confusing: next.filter((i) => i.element_mark === "confusing").length,
          missing_needed: next.filter(
            (i) => i.element_mark === "missing_needed"
          ).length,
          unwanted: next.filter((i) => i.element_mark === "unwanted").length,
          open: next.filter((i) => i.status === "open").length,
        });
        return next;
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setConfirmDeleteId(null);
    } catch {
      setActionError("Network error while deleting feedback.");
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
      const res = await fetch("/api/feedback/generate-prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(ids.length > 0 ? { itemIds: ids } : {}),
          ...(ids.length === 0 && statusFilter !== "all"
            ? { statusFilter }
            : {}),
          ...(focusNote.trim() ? { focusNote: focusNote.trim() } : {}),
          markAsPrompted,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        prompt?: FeedbackPromptRecord;
        updatedCount?: number;
        error?: string;
        code?: string;
        rawContext?: string;
      };
      if (!res.ok) {
        setPromptError({
          error:
            payload.error ||
            `Prompt generation failed (HTTP ${res.status}).`,
          code: payload.code,
          rawContext: payload.rawContext,
          status: res.status,
        });
        return;
      }
      if (payload.prompt) {
        setGeneratedPrompt(payload.prompt);
        setUpdatedCount(payload.updatedCount ?? 0);
        setPrompts((prev) => [payload.prompt!, ...prev]);
        setExpandedPromptId(payload.prompt.id);
        if ((payload.updatedCount ?? 0) > 0) {
          void fetchInbox("refresh");
        }
      }
    } catch {
      setPromptError({
        error: "Network error while contacting Helium prompt generator.",
      });
    } finally {
      setGenerating(false);
    }
  };

  if (loadState === "loading") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#faf8f5] px-4 text-[#57534e]">
        <div className="flex items-center gap-2.5 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
          Loading Beta Feedback Inbox…
        </div>
      </main>
    );
  }

  if (loadState === "forbidden") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#faf8f5] px-4 py-12 text-[#1c1917]">
        <div className="w-full max-w-md rounded-2xl border border-[#e5dfd5] bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-800">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="mt-5 font-serif text-2xl font-medium text-[#1c1917]">
            Owner Access Only
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#57534e]">
            This inbox is restricted to the Study Studio owner ({ownerLabel}).
            You can still submit and manage your own notes from the floating{" "}
            <span className="font-medium text-[#1c1917]">Feedback</span> button.
          </p>
          <Link
            href="/"
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-[#9a3412] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#7c2d12]"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Study Studio
          </Link>
        </div>
      </main>
    );
  }

  if (loadState === "error") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#faf8f5] px-4 py-12 text-[#1c1917]">
        <div className="w-full max-w-md rounded-2xl border border-[#e5dfd5] bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h1 className="mt-5 font-serif text-2xl font-medium text-[#1c1917]">
            Could Not Load Inbox
          </h1>
          <p className="mt-2 text-sm text-[#57534e]">
            {loadError || "An unexpected error occurred."}
          </p>
          <div className="mt-6 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void fetchInbox("retry")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#9a3412] px-4 py-2 text-sm font-medium text-white hover:bg-[#7c2d12]"
            >
              <RefreshCw className="h-4 w-4" />
              Retry
            </button>
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#e5dfd5] bg-white px-4 py-2 text-sm font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              Back home
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-[#faf8f5] text-[#1c1917]">
      {/* Warm-paper Editorial Header */}
      <header className="sticky top-0 z-20 border-b border-[#e5dfd5] bg-[#faf8f5]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href="/"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] transition hover:border-[#9a3412]/40 hover:text-[#9a3412]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Study Studio</span>
            </Link>
            <span className="hidden h-4 w-px bg-[#d6cbbd] sm:inline-block" />
            <h1 className="truncate font-serif text-xl font-medium tracking-tight text-[#1c1917] sm:text-2xl">
              Beta Feedback Inbox
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/errors"
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-1.5 text-xs font-semibold text-rose-800 transition hover:border-rose-400 hover:bg-rose-100"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>Error Inbox</span>
              {openErrorCount > 0 && (
                <span className="rounded-full bg-rose-700 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                  {openErrorCount}
                </span>
              )}
            </Link>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e5dfd5] bg-white px-3 py-1 font-mono text-[11px] font-medium text-[#57534e]">
              <Sparkles className="h-3 w-3 text-[#9a3412]" />
              Model: gemini-helium
            </span>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchInbox("refresh")}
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
          aria-label="Feedback summary"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
        >
          {[
            {
              key: "total",
              label: "Total",
              value: counts.total,
              accent: "text-[#1c1917]",
              onClick: () => {
                setMarkFilter("all");
                setStatusFilter("all");
              },
            },
            {
              key: "clear",
              label: "Clear",
              value: counts.clear,
              accent: "text-emerald-700",
              onClick: () => setMarkFilter("clear"),
            },
            {
              key: "confusing",
              label: "Confusing",
              value: counts.confusing,
              accent: "text-amber-700",
              onClick: () => setMarkFilter("confusing"),
            },
            {
              key: "missing_needed",
              label: "Missing / Needed",
              value: counts.missing_needed,
              accent: "text-sky-700",
              onClick: () => setMarkFilter("missing_needed"),
            },
            {
              key: "unwanted",
              label: "Unwanted",
              value: counts.unwanted,
              accent: "text-rose-700",
              onClick: () => setMarkFilter("unwanted"),
            },
            {
              key: "open",
              label: "Open",
              value: counts.open,
              accent: "text-[#9a3412]",
              onClick: () => setStatusFilter("open"),
            },
          ].map((kpi) => (
            <button
              key={kpi.key}
              type="button"
              onClick={kpi.onClick}
              className="rounded-xl border border-[#e5dfd5] bg-white px-3.5 py-3 text-left transition hover:border-[#9a3412]/40 hover:bg-[#fffdf9]"
            >
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#78716c]">
                {kpi.label}
              </p>
              <p
                className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${kpi.accent}`}
              >
                {kpi.value}
              </p>
            </button>
          ))}
        </section>

        {/* Action & Prompt Generation Bar */}
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e5dfd5] bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#1c1917]">
              <input
                type="checkbox"
                checked={allFilteredSelected}
                onChange={toggleSelectFiltered}
                disabled={filteredItems.length === 0}
                className="h-4 w-4 rounded border-[#d6cbbd] accent-[#9a3412]"
              />
              <span>Select filtered ({filteredItems.length})</span>
            </label>
            {selectedIds.size > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#fff7ed] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[#9a3412]">
                {selectedIds.size} selected
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  aria-label="Clear selection"
                  className="hover:text-[#7c2d12]"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setPromptsOpen((v) => !v);
                if (!promptsOpen) void fetchPrompts();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs font-medium text-[#1c1917] transition hover:bg-[#f3efe9]"
            >
              <History className="h-3.5 w-3.5 text-[#57534e]" />
              <span>Prompt History</span>
              {prompts.length > 0 && (
                <span className="rounded-full bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#57534e] border border-[#e5dfd5]">
                  {prompts.length}
                </span>
              )}
              {promptsOpen ? (
                <ChevronUp className="h-3.5 w-3.5 text-[#78716c]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[#78716c]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setPromptError(null);
                setShowRawContext(false);
                setPromptModalOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#7c2d12]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Generate Antigravity Prompt (Helium)</span>
            </button>
          </div>
        </section>

        {/* Collapsible Prompt History */}
        {promptsOpen && (
          <section
            aria-label="Prompt history"
            className="rounded-2xl border border-[#e5dfd5] bg-white p-4"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                <History className="h-4 w-4 text-[#9a3412]" />
                Saved Prompt History
              </h2>
              <button
                type="button"
                onClick={() => setPromptsOpen(false)}
                className="text-xs text-[#78716c] hover:text-[#1c1917]"
              >
                Collapse
              </button>
            </div>
            {prompts.length === 0 ? (
              <p className="py-4 text-center text-xs text-[#78716c]">
                No prompts generated yet. Select feedback items and click{" "}
                <span className="font-medium text-[#1c1917]">
                  Generate Antigravity Prompt (Helium)
                </span>
                .
              </p>
            ) : (
              <ul className="divide-y divide-[#e5dfd5]">
                {prompts.map((p) => {
                  const isOpen = expandedPromptId === p.id;
                  const count = parsePromptItemCount(p.feedback_item_ids);
                  return (
                    <li key={p.id} className="py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold text-[#1c1917]">
                              {p.title}
                            </p>
                            <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[10px] text-[#57534e]">
                              {p.model_used}
                            </span>
                            <span className="font-mono text-[10px] text-[#78716c]">
                              {count} item{count === 1 ? "" : "s"}
                            </span>
                          </div>
                          {p.summary && (
                            <p className="mt-1 text-xs text-[#57534e]">
                              {p.summary}
                            </p>
                          )}
                          <p className="mt-0.5 font-mono text-[10px] text-[#78716c]">
                            {formatTimestamp(p.created_at)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopy(`hist-${p.id}`, p.prompt_markdown)
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                          >
                            {copiedKey === `hist-${p.id}` ? (
                              <Check className="h-3 w-3 text-emerald-700" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            {copiedKey === `hist-${p.id}` ? "Copied" : "Copy"}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadMarkdown(p.title, p.prompt_markdown)
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                          >
                            <Download className="h-3 w-3" />
                            .md
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedPromptId(isOpen ? null : p.id)
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#57534e] hover:text-[#1c1917]"
                          >
                            {isOpen ? "Hide" : "View"}
                          </button>
                        </div>
                      </div>
                      {isOpen && (
                        <pre className="mt-2.5 max-h-80 overflow-auto rounded-xl border border-[#e5dfd5] bg-[#1c1917] p-3 font-mono text-[11px] leading-relaxed text-[#faf8f5] whitespace-pre-wrap">
                          {p.prompt_markdown}
                        </pre>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {/* Filter Bar */}
        <section
          aria-label="Filter feedback"
          className="space-y-3 rounded-2xl border border-[#e5dfd5] bg-white p-4"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMarkFilter("all")}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                markFilter === "all"
                  ? "border-[#1c1917] bg-[#1c1917] text-[#faf8f5]"
                  : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              All
            </button>
            {MARK_ORDER.map((m) => {
              const cfg = MARK_CONFIG[m];
              const active = markFilter === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMarkFilter(m)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    active
                      ? cfg.pillActiveClass
                      : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917]"
                  }`}
                >
                  {cfg.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMarkFilter("glitch")}
              className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition ${
                markFilter === "glitch"
                  ? "border-rose-700 bg-rose-700 text-white"
                  : "border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100"
              }`}
            >
              <Bug className="h-3 w-3" />
              Glitch Combos
            </button>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-[180px_220px_minmax(0,1fr)_auto]">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as FeedbackItemStatus | "all")
              }
              className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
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
              className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 font-mono text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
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
                placeholder="Search label, selector, note, tester, route…"
                className="w-full rounded-xl border border-[#e5dfd5] bg-[#faf8f5] py-2 pl-9 pr-3 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none focus:ring-2 focus:ring-[#9a3412]/10"
              />
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setMarkFilter("all");
                  setStatusFilter("all");
                  setRouteFilter("all");
                  setSearchQuery("");
                }}
                className="rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
              >
                Clear filters
              </button>
            )}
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

        {/* Feedback Cards */}
        {filteredItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#d6cbbd] bg-white px-6 py-14 text-center">
            <p className="font-serif text-lg text-[#1c1917]">
              {items.length === 0
                ? "No beta feedback yet"
                : "No items match these filters"}
            </p>
            <p className="mt-1 text-xs text-[#78716c]">
              {items.length === 0
                ? "Once testers pin elements or leave session notes, they will appear here for triage."
                : "Try clearing a mark, status, route, or search filter."}
            </p>
          </div>
        ) : (
          <ul className="space-y-3.5">
            {filteredItems.map((item) => {
              const markMeta =
                MARK_CONFIG[item.element_mark] ?? MARK_CONFIG.confusing;
              const MarkIcon = markMeta.icon;
              const statusMeta =
                STATUS_OPTIONS.find((s) => s.value === item.status) ??
                STATUS_OPTIONS[0];
              const events = parseEvents(item.recent_events_json);
              const timelineOpen = expandedTimelines.has(item.id);
              const coords = parseCoords(item.point_json, item.bbox_json);
              const isSelected = selectedIds.has(item.id);
              const noteDraft = noteDrafts[item.id] ?? item.owner_note ?? "";
              const noteDirty = noteDraft !== (item.owner_note ?? "");

              return (
                <li
                  key={item.id}
                  className={`rounded-2xl border bg-white transition ${
                    isSelected
                      ? "border-[#9a3412]/60 ring-2 ring-[#9a3412]/10"
                      : "border-[#e5dfd5]"
                  }`}
                >
                  <div className="p-4 sm:p-5">
                    {/* Top Row: Checkbox, Badges, Author, Timestamp */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectItem(item.id)}
                          aria-label={`Select feedback on ${
                            item.element_label || item.route
                          }`}
                          className="mt-1 h-4 w-4 shrink-0 rounded border-[#d6cbbd] accent-[#9a3412]"
                        />
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${markMeta.badgeClass}`}
                            >
                              <MarkIcon className="h-3 w-3" />
                              {markMeta.label}
                            </span>

                            {item.feature_key === GLITCH_FEATURE_KEY && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-800">
                                <Bug className="h-3 w-3" />
                                Glitch Combo
                              </span>
                            )}

                            <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
                              {item.target_kind === "empty_space" ? (
                                <SquareDashed className="h-3 w-3 text-sky-700" />
                              ) : item.target_kind === "session" ? (
                                <StickyNote className="h-3 w-3 text-[#78716c]" />
                              ) : (
                                <MousePointerClick className="h-3 w-3 text-[#9a3412]" />
                              )}
                              {item.target_kind === "empty_space"
                                ? "Empty space"
                                : item.target_kind === "session"
                                ? "Session"
                                : "Element"}
                            </span>

                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                                SEVERITY_CLASS[item.severity] ??
                                SEVERITY_CLASS.medium
                              }`}
                            >
                              {item.severity}
                            </span>

                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusMeta.chipClass}`}
                            >
                              {statusMeta.label}
                            </span>

                            <span className="rounded-md bg-[#f3efe9] px-2 py-0.5 font-mono text-[11px] text-[#1c1917]">
                              {item.route}
                            </span>
                          </div>

                          <div className="space-y-0.5">
                            <h3 className="text-sm font-semibold text-[#1c1917]">
                              {item.element_label ||
                                (item.target_kind === "session"
                                  ? "Session-level note"
                                  : "Pinned target")}
                              {item.element_tag && (
                                <span className="ml-2 font-mono text-[11px] font-normal text-[#78716c]">
                                  &lt;{item.element_tag}&gt;
                                </span>
                              )}
                            </h3>
                            {(item.element_selector || coords) && (
                              <p className="break-all font-mono text-[11px] text-[#78716c]">
                                {item.element_selector}
                                {item.element_selector && coords ? " · " : ""}
                                {coords}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 text-right text-[11px] text-[#78716c]">
                        <p className="font-medium text-[#1c1917]">
                          {item.author_name || "Beta Tester"}
                        </p>
                        {item.author_email && (
                          <p className="font-mono text-[10px]">
                            {item.author_email}
                          </p>
                        )}
                        <p className="mt-0.5 font-mono text-[10px]">
                          {formatTimestamp(item.created_at)}
                        </p>
                      </div>
                    </div>

                    {/* Tester Note */}
                    <div className="mt-3 ml-7 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2.5">
                      {item.note ? (
                        <p className="text-sm leading-relaxed text-[#1c1917] whitespace-pre-wrap">
                          {item.note}
                        </p>
                      ) : (
                        <p className="text-xs italic text-[#78716c]">
                          No additional note provided.
                        </p>
                      )}
                    </div>

                    {/* Expandable Session Interaction Timeline */}
                    <div className="mt-3 ml-7">
                      <button
                        type="button"
                        onClick={() => toggleTimeline(item.id)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#57534e] hover:text-[#9a3412]"
                      >
                        <Activity className="h-3.5 w-3.5 text-[#9a3412]" />
                        <span>
                          Session Interaction Timeline ({events.length} event
                          {events.length === 1 ? "" : "s"})
                        </span>
                        {timelineOpen ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>

                      {timelineOpen && (
                        <div className="mt-2 rounded-xl border border-[#e5dfd5] bg-[#fcfbf9] p-3">
                          {events.length === 0 ? (
                            <p className="text-xs text-[#78716c]">
                              No interaction events attached to this submission.
                            </p>
                          ) : (
                            <ol className="max-h-56 space-y-1.5 overflow-y-auto">
                              {events.map((ev, idx) => (
                                <li
                                  key={`${item.id}-ev-${idx}`}
                                  className="flex flex-wrap items-baseline gap-2 text-[11px]"
                                >
                                  <span className="shrink-0 font-mono text-[10px] text-[#78716c]">
                                    {formatTimeOnly(ev.ts)}
                                  </span>
                                  <span
                                    className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                                      EVENT_TYPE_CLASS[ev.type] ??
                                      "bg-[#f3efe9] text-[#57534e]"
                                    }`}
                                  >
                                    {ev.type}
                                  </span>
                                  <span className="min-w-0 flex-1 text-[#1c1917]">
                                    {ev.label}
                                  </span>
                                  <span className="font-mono text-[10px] text-[#78716c]">
                                    {ev.route}
                                  </span>
                                </li>
                              ))}
                            </ol>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Owner Triage Controls */}
                    <div className="mt-4 ml-7 flex flex-col gap-2.5 border-t border-[#e5dfd5] pt-3.5 sm:flex-row sm:items-end">
                      <div className="shrink-0">
                        <label
                          htmlFor={`status-${item.id}`}
                          className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-[#78716c]"
                        >
                          Status
                        </label>
                        <select
                          id={`status-${item.id}`}
                          value={item.status}
                          disabled={savingId === item.id}
                          onChange={(e) =>
                            void handlePatchItem(item.id, {
                              status: e.target.value as FeedbackItemStatus,
                            })
                          }
                          className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs font-medium text-[#1c1917] focus:border-[#9a3412] focus:outline-none disabled:opacity-60"
                        >
                          {STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="min-w-0 flex-1">
                        <label
                          htmlFor={`owner-note-${item.id}`}
                          className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-[#78716c]"
                        >
                          Owner Note
                        </label>
                        <div className="flex gap-2">
                          <input
                            id={`owner-note-${item.id}`}
                            type="text"
                            value={noteDraft}
                            onChange={(e) =>
                              setNoteDrafts((prev) => ({
                                ...prev,
                                [item.id]: e.target.value,
                              }))
                            }
                            placeholder="Add triage decision or follow-up note…"
                            className="min-w-0 flex-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={savingId === item.id || !noteDirty}
                            onClick={() =>
                              void handlePatchItem(item.id, {
                                ownerNote: noteDraft,
                              })
                            }
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:border-[#9a3412]/50 hover:text-[#9a3412] disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            {savingId === item.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : savedId === item.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-700" />
                            ) : (
                              <Save className="h-3.5 w-3.5" />
                            )}
                            <span>{savedId === item.id ? "Saved" : "Save"}</span>
                          </button>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {confirmDeleteId === item.id ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingId === item.id}
                              onClick={() => void handleDeleteItem(item.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
                            >
                              {deletingId === item.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Trash2 className="h-3 w-3" />
                              )}
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-lg border border-[#e5dfd5] bg-white px-2 py-1.5 text-xs text-[#57534e] hover:bg-[#f3efe9]"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            aria-label="Delete feedback item"
                            className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Delete</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </main>

      {/* Generate Antigravity Prompt Modal */}
      {promptModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Generate Antigravity Prompt with Helium"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1c1917]/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPromptModalOpen(false);
          }}
        >
          <div className="flex max-h-[min(88vh,760px)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-[#e5dfd5] bg-white px-5 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[#9a3412]" />
                  <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                    Generate Antigravity Prompt
                  </h2>
                  <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[10px] text-[#57534e]">
                    gemini-helium
                  </span>
                </div>
                <p className="mt-1 text-xs text-[#57534e]">
                  {selectedIds.size > 0
                    ? `Synthesizing ${selectedIds.size} selected feedback item${
                        selectedIds.size === 1 ? "" : "s"
                      } into an actionable engineering prompt.`
                    : statusFilter !== "all"
                    ? `No items checked — will synthesize matching "${statusFilter}" items.`
                    : "No items checked — will synthesize open / eligible feedback items."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPromptModalOpen(false)}
                aria-label="Close prompt generator"
                className="rounded-lg p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div>
                <label
                  htmlFor="helium-focus-note"
                  className="mb-1.5 block text-xs font-medium text-[#1c1917]"
                >
                  Focus note{" "}
                  <span className="font-normal text-[#78716c]">(optional)</span>
                </label>
                <textarea
                  id="helium-focus-note"
                  rows={2}
                  value={focusNote}
                  onChange={(e) => setFocusNote(e.target.value)}
                  placeholder="e.g., Prioritize confusing navigation and empty-space gaps on the dashboard before visual polish."
                  className="w-full resize-none rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none focus:ring-2 focus:ring-[#9a3412]/15"
                />
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#1c1917]">
                <input
                  type="checkbox"
                  checked={markAsPrompted}
                  onChange={(e) => setMarkAsPrompted(e.target.checked)}
                  className="h-4 w-4 rounded border-[#d6cbbd] accent-[#9a3412]"
                />
                <span>Mark selected as Prompted</span>
              </label>

              {/* Honest Error Surface (503 / 429 / key missing) */}
              {promptError && (
                <div
                  role="alert"
                  className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">
                        {promptError.code
                          ? `${promptError.code}${
                              promptError.status
                                ? ` (HTTP ${promptError.status})`
                                : ""
                            }`
                          : "Generation Unavailable"}
                      </p>
                      <p className="mt-1 leading-relaxed text-amber-900">
                        {promptError.error}
                      </p>
                    </div>
                  </div>
                  {promptError.rawContext && (
                    <div className="space-y-2 border-t border-amber-200 pt-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopy(
                              "raw-context",
                              promptError.rawContext!
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-medium text-[#faf8f5] hover:bg-[#44403c]"
                        >
                          {copiedKey === "raw-context" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          {copiedKey === "raw-context"
                            ? "Copied Raw Feedback Context"
                            : "Copy Raw Feedback Context"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowRawContext((v) => !v)}
                          className="text-xs font-medium text-amber-900 underline underline-offset-2"
                        >
                          {showRawContext ? "Hide raw context" : "Preview raw context"}
                        </button>
                      </div>
                      {showRawContext && (
                        <pre className="max-h-52 overflow-auto rounded-lg border border-amber-200 bg-white p-3 font-mono text-[10px] leading-relaxed text-[#1c1917] whitespace-pre-wrap">
                          {promptError.rawContext}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Generated Markdown Prompt Preview */}
              {generatedPrompt && (
                <div className="space-y-2.5 rounded-xl border border-[#e5dfd5] bg-white p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-[#1c1917]">
                        {generatedPrompt.title}
                      </h3>
                      <p className="mt-0.5 font-mono text-[10px] text-[#78716c]">
                        Model: {generatedPrompt.model_used} · {updatedCount}{" "}
                        item{updatedCount === 1 ? "" : "s"} updated
                      </p>
                      {generatedPrompt.summary && (
                        <p className="mt-1 text-xs text-[#57534e]">
                          {generatedPrompt.summary}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(
                            "generated-prompt",
                            generatedPrompt.prompt_markdown
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-medium text-[#faf8f5] hover:bg-[#44403c]"
                      >
                        {copiedKey === "generated-prompt" ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedKey === "generated-prompt"
                          ? "Copied!"
                          : "Copy Prompt"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadMarkdown(
                            generatedPrompt.title,
                            generatedPrompt.prompt_markdown
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download .md
                      </button>
                    </div>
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
                className="rounded-xl border border-[#e5dfd5] bg-white px-4 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
              >
                Close
              </button>
              <button
                type="button"
                disabled={generating}
                onClick={() => void handleGeneratePrompt()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#7c2d12] disabled:opacity-60"
              >
                {generating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>
                  {generating
                    ? "Synthesizing with Helium…"
                    : generatedPrompt
                    ? "Regenerate Prompt"
                    : "Generate Prompt"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
