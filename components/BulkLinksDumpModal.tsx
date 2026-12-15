"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FileText,
  Globe,
  Link2,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { STUDY_DOMAINS } from "@/lib/domains";
import type { DomainCategory, Subject } from "@/lib/types";
import type {
  BulkLinkItem,
  BulkLinkSourceType,
  ObjectiveWithMetrics,
} from "@/types/study-studio-v5";

export interface BulkLinksDumpModalProps {
  open: boolean;
  onClose: () => void;
  onCommitted?: (summary?: {
    ingestedCount: number;
    createdSubjectIds: string[];
  }) => void;
}

type ModalStep = "paste" | "inbox";

interface ItemDraftDecision {
  action: "ingest" | "dismiss";
  mode: "existing" | "create" | "unassigned";
  subjectId: string;
  objectiveId: string;
  createSubjectTitle: string;
  domainCategory: DomainCategory;
}

const SOURCE_TYPE_META: Record<
  BulkLinkSourceType,
  { label: string; badgeClass: string; Icon: typeof Globe }
> = {
  youtube: {
    label: "YouTube",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
    Icon: Video,
  },
  pdf: {
    label: "PDF",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
    Icon: FileText,
  },
  webpage: {
    label: "Web",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
    Icon: Globe,
  },
  other: {
    label: "Doc / Link",
    badgeClass: "bg-stone-100 text-stone-700 border-stone-200",
    Icon: Link2,
  },
};

function buildDefaultDraft(item: BulkLinkItem): ItemDraftDecision {
  if (item.suggested_subject_id) {
    return {
      action: "ingest",
      mode: "existing",
      subjectId: item.suggested_subject_id,
      objectiveId: item.suggested_objective_id || "",
      createSubjectTitle: item.proposed_new_subject_title || "",
      domainCategory: "other",
    };
  }
  if (item.proposed_new_subject_title) {
    return {
      action: "ingest",
      mode: "create",
      subjectId: "",
      objectiveId: "",
      createSubjectTitle: item.proposed_new_subject_title,
      domainCategory: "other",
    };
  }
  return {
    action: "ingest",
    mode: "unassigned",
    subjectId: "",
    objectiveId: "",
    createSubjectTitle: "",
    domainCategory: "other",
  };
}

function getConfidenceBadge(item: BulkLinkItem): {
  label: string;
  className: string;
} {
  if (!item.suggested_subject_id && item.proposed_new_subject_title) {
    return {
      label: "New Subject Suggested",
      className: "bg-violet-50 text-violet-800 border-violet-200",
    };
  }
  if (item.confidence >= 0.8) {
    return {
      label: `High (${Math.round(item.confidence * 100)}%)`,
      className: "bg-emerald-50 text-emerald-800 border-emerald-200",
    };
  }
  return {
    label: `Medium (${Math.round(item.confidence * 100)}%)`,
    className: "bg-amber-50 text-amber-800 border-amber-200",
  };
}

function countRoughUrls(rawText: string): number {
  const matches = rawText.match(/https?:\/\/[^\s<>"{}|\\^`]+/gi);
  return matches ? new Set(matches).size : 0;
}

export function BulkLinksDumpModal({
  open,
  onClose,
  onCommitted,
}: BulkLinksDumpModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [step, setStep] = useState<ModalStep>("paste");
  const [rawText, setRawText] = useState("");
  const [items, setItems] = useState<BulkLinkItem[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [objectivesBySubject, setObjectivesBySubject] = useState<
    Record<string, ObjectiveWithMetrics[]>
  >({});
  const [drafts, setDrafts] = useState<Record<string, ItemDraftDecision>>({});

  const [loadingInbox, setLoadingInbox] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [committingIds, setCommittingIds] = useState<Set<string>>(new Set());
  const [clearingCompleted, setClearingCompleted] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [prevOpen, setPrevOpen] = useState(false);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setLoadingInbox(true);
      setErrorBanner(null);
      setStatusBanner(null);
    }
  }

  const syncDraftsWithItems = useCallback((nextItems: BulkLinkItem[]) => {
    setDrafts((prev) => {
      const next: Record<string, ItemDraftDecision> = {};
      for (const item of nextItems) {
        if (item.status === "ingested" || item.status === "dismissed") {
          continue;
        }
        next[item.id] = prev[item.id] ?? buildDefaultDraft(item);
      }
      return next;
    });
  }, []);

  const applyQueuePayload = useCallback(
    (payload: {
      items?: BulkLinkItem[];
      subjects?: Subject[];
      objectivesBySubject?: Record<string, ObjectiveWithMetrics[]>;
    }) => {
      if (Array.isArray(payload.items)) {
        setItems(payload.items);
        syncDraftsWithItems(payload.items);
      }
      if (Array.isArray(payload.subjects)) {
        setSubjects(payload.subjects);
      }
      if (payload.objectivesBySubject) {
        setObjectivesBySubject(payload.objectivesBySubject);
      }
    },
    [syncDraftsWithItems]
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    void fetch("/api/bulk-links")
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as {
          items?: BulkLinkItem[];
          subjects?: Subject[];
          objectivesBySubject?: Record<string, ObjectiveWithMetrics[]>;
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setErrorBanner(data.error || "Failed to load bulk links inbox.");
          return;
        }
        applyQueuePayload(data);
        const hasActiveReview = (data.items || []).some(
          (i) =>
            i.status === "ready_for_review" ||
            i.status === "pending" ||
            i.status === "failed"
        );
        setStep(hasActiveReview ? "inbox" : "paste");
      })
      .catch(() => {
        if (!cancelled) {
          setErrorBanner("Network error loading bulk links inbox.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingInbox(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, applyQueuePayload]);

  // Native <dialog> lifecycle + Safari light-dismiss fallback (modern-web-guidance)
  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleClose = () => {
      el.returnValue = "";
      onClose();
    };
    el.addEventListener("close", handleClose);

    let cleanupLightDismiss: (() => void) | undefined;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        );
      };
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          el.close();
        }
        pressedOutside = false;
      };
      el.addEventListener("pointerdown", onPointerDown);
      el.addEventListener("pointerup", onPointerUp);
      cleanupLightDismiss = () => {
        el.removeEventListener("pointerdown", onPointerDown);
        el.removeEventListener("pointerup", onPointerUp);
      };
    }

    return () => {
      el.removeEventListener("close", handleClose);
      cleanupLightDismiss?.();
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    if (open) {
      if (!el.open) {
        el.showModal();
      }
    } else if (el.open) {
      el.close();
    }

    return () => {
      if (el.open) {
        el.close();
      }
    };
  }, [open]);

  const detectedUrlEstimate = useMemo(() => countRoughUrls(rawText), [rawText]);

  const activeItems = useMemo(
    () =>
      items.filter(
        (i) => i.status !== "ingested" && i.status !== "dismissed"
      ),
    [items]
  );

  const completedItems = useMemo(
    () =>
      items.filter(
        (i) => i.status === "ingested" || i.status === "dismissed"
      ),
    [items]
  );

  const highConfidenceReadyItems = useMemo(
    () =>
      activeItems.filter((item) => {
        if (item.status !== "ready_for_review") return false;
        if (item.confidence < 0.8) return false;
        const draft = drafts[item.id] ?? buildDefaultDraft(item);
        if (draft.action !== "ingest") return false;
        return Boolean(
          (draft.mode === "existing" && draft.subjectId) ||
            (draft.mode === "create" && draft.createSubjectTitle.trim()) ||
            item.suggested_subject_id
        );
      }),
    [activeItems, drafts]
  );

  const committableItems = useMemo(
    () =>
      activeItems.filter((item) => {
        const draft = drafts[item.id] ?? buildDefaultDraft(item);
        if (draft.action === "dismiss") return true;
        if (draft.mode === "existing" && draft.subjectId) return true;
        if (draft.mode === "create" && draft.createSubjectTitle.trim()) {
          return true;
        }
        return false;
      }),
    [activeItems, drafts]
  );

  function updateDraft(itemId: string, patch: Partial<ItemDraftDecision>) {
    setDrafts((prev) => {
      const item = items.find((i) => i.id === itemId);
      const current = prev[itemId] ?? (item ? buildDefaultDraft(item) : undefined);
      if (!current) return prev;
      return {
        ...prev,
        [itemId]: { ...current, ...patch },
      };
    });
  }

  async function handleExtractAndRoute(e: React.FormEvent) {
    e.preventDefault();
    if (!rawText.trim() || extracting) return;

    setExtracting(true);
    setErrorBanner(null);
    setStatusBanner(null);

    try {
      const enqueueRes = await fetch("/api/bulk-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rawText }),
      });
      const enqueueData = (await enqueueRes.json().catch(() => ({}))) as {
        items?: BulkLinkItem[];
        addedItems?: BulkLinkItem[];
        addedCount?: number;
        error?: string;
      };

      if (!enqueueRes.ok) {
        throw new Error(
          enqueueData.error || "Could not extract links from pasted text."
        );
      }

      const addedIds = (enqueueData.addedItems || []).map((i) => i.id);
      const classifyRes = await fetch("/api/bulk-links/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          addedIds.length > 0 ? { itemIds: addedIds } : {}
        ),
      });
      const classifyData = (await classifyRes.json().catch(() => ({}))) as {
        items?: BulkLinkItem[];
        error?: string;
      };

      if (!classifyRes.ok) {
        throw new Error(
          classifyData.error || "Failed to classify extracted links."
        );
      }

      // Refresh full inbox + subjects/objectives
      const refreshRes = await fetch("/api/bulk-links");
      if (refreshRes.ok) {
        const refreshData = await refreshRes.json();
        applyQueuePayload(refreshData);
      } else if (classifyData.items) {
        applyQueuePayload({ items: classifyData.items });
      }

      // Re-seed drafts for newly classified items so new suggestions populate cleanly
      if (classifyData.items) {
        setDrafts((prev) => {
          const next = { ...prev };
          for (const item of classifyData.items || []) {
            if (
              addedIds.includes(item.id) ||
              !next[item.id]
            ) {
              if (item.status !== "ingested" && item.status !== "dismissed") {
                next[item.id] = buildDefaultDraft(item);
              }
            }
          }
          return next;
        });
      }

      setRawText("");
      setStep("inbox");
      const count = enqueueData.addedCount ?? addedIds.length;
      setStatusBanner(
        count > 0
          ? `Extracted and routed ${count} ${count === 1 ? "link" : "links"} for review.`
          : "All detected links were already queued; inbox refreshed."
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to extract & route links."
      );
    } finally {
      setExtracting(false);
    }
  }

  async function executeCommit(targetItems: BulkLinkItem[]) {
    if (targetItems.length === 0 || committingIds.size > 0) return;

    const decisions = targetItems.map((item) => {
      const draft = drafts[item.id] ?? buildDefaultDraft(item);
      if (draft.action === "dismiss") {
        return { id: item.id, action: "dismiss" as const };
      }
      if (draft.mode === "create" && draft.createSubjectTitle.trim()) {
        return {
          id: item.id,
          action: "ingest" as const,
          createSubjectTitle: draft.createSubjectTitle.trim(),
          domainCategory: draft.domainCategory,
        };
      }
      return {
        id: item.id,
        action: "ingest" as const,
        subjectId: draft.subjectId || item.suggested_subject_id,
        objectiveId: draft.objectiveId || null,
      };
    });

    setCommittingIds(new Set(decisions.map((d) => d.id)));
    setErrorBanner(null);
    setStatusBanner(null);

    try {
      const res = await fetch("/api/bulk-links/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decisions }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        results?: Array<{ id: string; status: string; error?: string }>;
        items?: BulkLinkItem[];
        createdSubjects?: Subject[];
        subjects?: Subject[];
        error?: string;
      };

      if (!res.ok) {
        throw new Error(data.error || "Failed to commit selected links.");
      }

      const refreshRes = await fetch("/api/bulk-links");
      if (refreshRes.ok) {
        const refreshData = await refreshRes.json();
        applyQueuePayload(refreshData);
      } else {
        applyQueuePayload({
          items: data.items,
          subjects: data.subjects,
        });
      }

      const ingestedCount = (data.results || []).filter(
        (r) => r.status === "ingested"
      ).length;
      const dismissedCount = (data.results || []).filter(
        (r) => r.status === "dismissed"
      ).length;
      const failedCount = (data.results || []).filter(
        (r) => r.status === "failed"
      ).length;
      const createdSubjectIds = (data.createdSubjects || []).map((s) => s.id);

      const parts: string[] = [];
      if (ingestedCount > 0) parts.push(`${ingestedCount} ingested`);
      if (createdSubjectIds.length > 0) {
        parts.push(
          `${createdSubjectIds.length} new ${createdSubjectIds.length === 1 ? "subject" : "subjects"} created`
        );
      }
      if (dismissedCount > 0) parts.push(`${dismissedCount} dismissed`);
      if (failedCount > 0) parts.push(`${failedCount} failed`);

      setStatusBanner(parts.join(" · ") || "Batch commit finished.");
      if (failedCount > 0) {
        setErrorBanner(
          `${failedCount} ${failedCount === 1 ? "link" : "links"} failed to ingest. Inspect the error message below to adjust or retry.`
        );
      }

      if (ingestedCount > 0 || createdSubjectIds.length > 0) {
        onCommitted?.({ ingestedCount, createdSubjectIds });
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to commit batch."
      );
    } finally {
      setCommittingIds(new Set());
    }
  }

  async function handleDeleteItem(id: string) {
    setErrorBanner(null);
    try {
      const res = await fetch(
        `/api/bulk-links?id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        items?: BulkLinkItem[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Could not remove link.");
      }
      if (data.items) {
        applyQueuePayload({ items: data.items });
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Could not delete link."
      );
    }
  }

  async function handleClearCompleted() {
    if (clearingCompleted) return;
    setClearingCompleted(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/bulk-links", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearCompleted: true }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        items?: BulkLinkItem[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Could not clear completed links.");
      }
      if (data.items) {
        applyQueuePayload({ items: data.items });
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Could not clear completed links."
      );
    } finally {
      setClearingCompleted(false);
    }
  }

  const isBusy = extracting || committingIds.size > 0 || clearingCompleted;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="bulk-links-title"
      {...({ closedby: "any" } as Record<string, string>)}
      className="w-[calc(100vw-2rem)] max-w-4xl overflow-hidden"
    >
      <div className="flex max-h-[88dvh] flex-col overflow-hidden bg-white">
        {/* Header */}
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e5dfd5] px-6 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
              <h1
                id="bulk-links-title"
                className="text-base font-semibold tracking-tight text-[#1c1917]"
                style={{ textWrap: "balance" }}
              >
                Bulk Knowledge Links Router
              </h1>
            </div>
            <p className="mt-0.5 text-xs text-[#57534e]">
              Paste WhatsApp logs, HTML bookmarks, Markdown lists, or raw URLs
              and route them straight into your subjects.
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="flex rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-xs font-medium">
              <button
                type="button"
                onClick={() => setStep("paste")}
                disabled={isBusy}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  step === "paste"
                    ? "bg-white text-[#1c1917] shadow-xs"
                    : "text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                1. Paste Links
              </button>
              <button
                type="button"
                onClick={() => setStep("inbox")}
                disabled={isBusy}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  step === "inbox"
                    ? "bg-white text-[#1c1917] shadow-xs"
                    : "text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                2. Triage Inbox ({activeItems.length})
              </button>
            </div>

            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label="Close modal"
              className="inline-flex items-center gap-1 rounded-md border border-transparent px-2 py-1.5 text-xs font-medium text-[#57534e] transition-colors hover:border-[#e5dfd5] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Close</span>
            </button>
          </div>
        </header>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {errorBanner && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
              <span className="flex-1">{errorBanner}</span>
            </div>
          )}

          {statusBanner && (
            <div
              role="status"
              className="mb-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
              <span className="flex-1">{statusBanner}</span>
            </div>
          )}

          {loadingInbox ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-[#57534e]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading captured links inbox...</span>
            </div>
          ) : step === "paste" ? (
            <form onSubmit={handleExtractAndRoute} className="space-y-4">
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="bulk-links-dump-input"
                    className="text-xs font-medium text-[#1c1917]"
                  >
                    Paste links, WhatsApp messages, Markdown, or HTML bookmarks
                  </label>
                  <span className="text-[11px] font-medium text-[#57534e]">
                    {detectedUrlEstimate > 0
                      ? `~${detectedUrlEstimate} ${detectedUrlEstimate === 1 ? "URL" : "URLs"} detected`
                      : "Supports YouTube, PDFs, & Web articles"}
                  </span>
                </div>
                <textarea
                  ref={textareaRef}
                  id="bulk-links-dump-input"
                  autoFocus
                  rows={10}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  disabled={extracting}
                  placeholder={`Examples:\n[14/12/26, 9:30 AM] Study Notes: Watch https://youtu.be/dQw4w9WgXcQ\n- [Constitutional Law Notes](https://example.com/conlaw.pdf)\n<a href="https://example.com/btree-indexing">PostgreSQL B-Tree Guide</a>`}
                  className="w-full rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5 font-mono text-xs leading-relaxed text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-xs text-[#57534e]">
                  Duplicates, tracking parameters, and non-HTTP URLs are
                  automatically stripped before metadata lookup.
                </p>
                <div className="flex items-center gap-2">
                  {items.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setStep("inbox")}
                      disabled={extracting}
                      className="rounded-lg border border-[#e5dfd5] bg-white px-3.5 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
                    >
                      View Inbox ({activeItems.length})
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={extracting || !rawText.trim()}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {extracting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Extracting & Routing...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Extract & Route Links</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Inbox action bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-4 py-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-[#1c1917]">
                    {activeItems.length} pending triage
                  </span>
                  {completedItems.length > 0 && (
                    <span className="text-[#57534e]">
                      · {completedItems.length} completed
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStep("paste")}
                    disabled={isBusy}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add More Links</span>
                  </button>

                  {completedItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleClearCompleted()}
                      disabled={isBusy}
                      className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917] disabled:opacity-50"
                    >
                      Clear Completed
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void executeCommit(highConfidenceReadyItems)}
                    disabled={isBusy || highConfidenceReadyItems.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      Auto-Ingest All High Confidence (
                      {highConfidenceReadyItems.length})
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void executeCommit(committableItems)}
                    disabled={isBusy || committableItems.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {committingIds.size > 0 ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Committing ({committingIds.size})...</span>
                      </>
                    ) : (
                      <span>
                        Commit Selected ({committableItems.length})
                      </span>
                    )}
                  </button>
                </div>
              </div>

              {items.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#e5dfd5] py-12 text-center">
                  <p className="text-sm font-medium text-[#1c1917]">
                    No links in your triage inbox yet.
                  </p>
                  <p className="mt-1 text-xs text-[#57534e]">
                    Switch to Paste Links to drop URLs, bookmarks, or chat logs.
                  </p>
                  <button
                    type="button"
                    onClick={() => setStep("paste")}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Paste Links</span>
                  </button>
                </div>
              ) : (
                <ul className="space-y-3">
                  {items.map((item) => {
                    const sourceMeta = SOURCE_TYPE_META[item.source_type];
                    const SourceIcon = sourceMeta.Icon;
                    const confidenceBadge = getConfidenceBadge(item);
                    const draft = drafts[item.id] ?? buildDefaultDraft(item);
                    const isCommitting = committingIds.has(item.id);
                    const isCompleted =
                      item.status === "ingested" || item.status === "dismissed";

                    const subjectObjectives =
                      draft.mode === "existing" && draft.subjectId
                        ? objectivesBySubject[draft.subjectId] || []
                        : [];

                    const selectValue =
                      draft.mode === "existing" && draft.subjectId
                        ? `subject:${draft.subjectId}`
                        : draft.mode === "create"
                          ? "create:__custom__"
                          : "";

                    return (
                      <li
                        key={item.id}
                        className={`rounded-xl border p-4 transition-colors ${
                          item.status === "failed"
                            ? "border-rose-200 bg-rose-50/40"
                            : item.status === "ingested"
                              ? "border-emerald-200 bg-emerald-50/40"
                              : item.status === "dismissed"
                                ? "border-[#e5dfd5] bg-[#faf8f5] opacity-70"
                                : "border-[#e5dfd5] bg-white"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${sourceMeta.badgeClass}`}
                              >
                                <SourceIcon className="h-3 w-3" />
                                {sourceMeta.label}
                              </span>

                              <span
                                className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${confidenceBadge.className}`}
                              >
                                {confidenceBadge.label}
                              </span>

                              {isCommitting ? (
                                <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  Ingesting...
                                </span>
                              ) : item.status === "ingested" ? (
                                <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
                                  <CheckCircle2 className="h-3 w-3" />
                                  Ingested
                                </span>
                              ) : item.status === "dismissed" ? (
                                <span className="inline-flex items-center rounded-md border border-stone-200 bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                                  Dismissed
                                </span>
                              ) : item.status === "failed" ? (
                                <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-900">
                                  <AlertCircle className="h-3 w-3" />
                                  Failed
                                </span>
                              ) : null}
                            </div>

                            <div className="flex items-baseline gap-2">
                              <p className="truncate text-sm font-semibold text-[#1c1917]">
                                {item.fetched_title || item.url}
                              </p>
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[#9a3412] hover:underline"
                              >
                                <span>Open</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </div>

                            <p className="truncate font-mono text-[11px] text-[#78716c]">
                              {item.url}
                            </p>

                            {item.fetched_description && (
                              <p className="line-clamp-2 text-xs text-[#57534e]">
                                {item.fetched_description}
                              </p>
                            )}

                            {item.reasoning && (
                              <p className="rounded-md bg-[#faf8f5] px-2.5 py-1.5 text-[11px] text-[#57534e]">
                                <span className="font-semibold text-[#1c1917]">
                                  Router:
                                </span>{" "}
                                {item.reasoning}
                              </p>
                            )}

                            {item.error_message && (
                              <p className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800">
                                {item.error_message}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleDeleteItem(item.id)}
                            disabled={isBusy}
                            aria-label={`Remove ${item.fetched_title || item.url}`}
                            className="shrink-0 rounded-md p-1.5 text-[#78716c] hover:bg-[#f3efe9] hover:text-rose-700 disabled:opacity-50"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        {!isCompleted && (
                          <div className="mt-3 flex flex-col gap-2.5 border-t border-[#f3efe9] pt-3 sm:flex-row sm:items-center sm:justify-between">
                            {/* Ingest / Dismiss Toggle */}
                            <div
                              role="group"
                              aria-label="Triage decision"
                              className="inline-flex shrink-0 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-xs font-medium"
                            >
                              <button
                                type="button"
                                aria-pressed={draft.action === "ingest"}
                                disabled={isBusy}
                                onClick={() =>
                                  updateDraft(item.id, { action: "ingest" })
                                }
                                className={`rounded-md px-3 py-1 transition-colors ${
                                  draft.action === "ingest"
                                    ? "bg-[#9a3412] text-white"
                                    : "text-[#57534e] hover:text-[#1c1917]"
                                }`}
                              >
                                Ingest
                              </button>
                              <button
                                type="button"
                                aria-pressed={draft.action === "dismiss"}
                                disabled={isBusy}
                                onClick={() =>
                                  updateDraft(item.id, { action: "dismiss" })
                                }
                                className={`rounded-md px-3 py-1 transition-colors ${
                                  draft.action === "dismiss"
                                    ? "bg-[#57534e] text-white"
                                    : "text-[#57534e] hover:text-[#1c1917]"
                                }`}
                              >
                                Dismiss
                              </button>
                            </div>

                            {/* Subject + Objective Routing Selectors */}
                            {draft.action === "ingest" && (
                              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                                <select
                                  aria-label="Target subject"
                                  disabled={isBusy}
                                  value={selectValue}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    if (val.startsWith("subject:")) {
                                      const nextSubjId = val.slice(
                                        "subject:".length
                                      );
                                      updateDraft(item.id, {
                                        mode: "existing",
                                        subjectId: nextSubjId,
                                        objectiveId:
                                          nextSubjId ===
                                          item.suggested_subject_id
                                            ? item.suggested_objective_id || ""
                                            : "",
                                      });
                                    } else if (val === "create:__custom__") {
                                      updateDraft(item.id, {
                                        mode: "create",
                                        subjectId: "",
                                        objectiveId: "",
                                        createSubjectTitle:
                                          draft.createSubjectTitle ||
                                          item.proposed_new_subject_title ||
                                          item.fetched_title?.slice(0, 48) ||
                                          "New Study Subject",
                                      });
                                    } else {
                                      updateDraft(item.id, {
                                        mode: "unassigned",
                                        subjectId: "",
                                        objectiveId: "",
                                      });
                                    }
                                  }}
                                  className="min-w-[12rem] flex-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                                >
                                  <option value="">
                                    Select target subject...
                                  </option>
                                  {subjects.length > 0 && (
                                    <optgroup label="Existing Subjects">
                                      {subjects.map((s) => (
                                        <option
                                          key={s.id}
                                          value={`subject:${s.id}`}
                                        >
                                          {s.title}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                  <optgroup label="Create New">
                                    <option value="create:__custom__">
                                      + Create Proposed Subject
                                      {item.proposed_new_subject_title
                                        ? `: ${item.proposed_new_subject_title}`
                                        : ""}
                                    </option>
                                  </optgroup>
                                </select>

                                {draft.mode === "existing" &&
                                  draft.subjectId && (
                                    <select
                                      aria-label="Target objective"
                                      disabled={isBusy}
                                      value={draft.objectiveId}
                                      onChange={(e) =>
                                        updateDraft(item.id, {
                                          objectiveId: e.target.value,
                                        })
                                      }
                                      className="min-w-[11rem] flex-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                                    >
                                      <option value="">
                                        No specific objective
                                      </option>
                                      {subjectObjectives.map((obj) => (
                                        <option key={obj.id} value={obj.id}>
                                          {obj.title}
                                        </option>
                                      ))}
                                    </select>
                                  )}

                                {draft.mode === "create" && (
                                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                                    <input
                                      type="text"
                                      aria-label="Proposed new subject title"
                                      disabled={isBusy}
                                      value={draft.createSubjectTitle}
                                      onChange={(e) =>
                                        updateDraft(item.id, {
                                          createSubjectTitle: e.target.value,
                                        })
                                      }
                                      placeholder="New subject title..."
                                      className="min-w-[10rem] flex-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                                    />
                                    <select
                                      aria-label="New subject domain"
                                      disabled={isBusy}
                                      value={draft.domainCategory}
                                      onChange={(e) =>
                                        updateDraft(item.id, {
                                          domainCategory: e.target
                                            .value as DomainCategory,
                                        })
                                      }
                                      className="rounded-lg border border-[#e5dfd5] bg-white px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                                    >
                                      {STUDY_DOMAINS.map((d) => (
                                        <option key={d.id} value={d.id}>
                                          {d.label}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
