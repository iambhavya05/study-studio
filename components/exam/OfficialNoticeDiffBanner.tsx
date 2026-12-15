"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  Check,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";
import type { GoalTrack } from "@/types/study-studio-v6";
import type { OfficialNoticeDiff } from "@/types/study-studio-v6-5";

export interface OfficialNoticeDiffBannerProps {
  trackId: string;
  diffs?: OfficialNoticeDiff[];
  initialDiffs?: OfficialNoticeDiff[];
  scouting?: boolean;
  portalStatus?: "ok" | "portal_unreachable" | "offline_brochure_only" | null;
  warnings?: string[];
  onScoutNow?: () => void | Promise<void>;
  onResolved?: (result: {
    diff: OfficialNoticeDiff;
    updatedTrack: GoalTrack | null;
  }) => void | Promise<void>;
  onTrackUpdated?: () => void | Promise<void>;
  className?: string;
}

const FIELD_LABELS: Record<string, string> = {
  target_date: "Target Exam Date",
  application_deadline: "Application Deadline",
  daily_minutes: "Daily Study Target (min)",
  correct_marks: "Correct Answer Marks",
  wrong_penalty: "Wrong Answer Penalty",
  blank_penalty: "Blank Question Penalty",
  unanswered_penalty: "Unanswered Question Penalty",
};

function formatFieldLabel(field: string): string {
  if (FIELD_LABELS[field]) return FIELD_LABELS[field];
  const stageMatch = field.match(/^stage_(\d+)_date$/);
  if (stageMatch) {
    return `Stage ${Number(stageMatch[1]) + 1} Date`;
  }
  return field
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function toSafeExternalHref(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatSourceHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.hostname.replace(/^www\./, "");
    }
    return rawUrl === "offline://brochure-text"
      ? "Brochure Text"
      : rawUrl;
  } catch {
    return rawUrl;
  }
}

export function OfficialNoticeDiffBanner({
  trackId,
  diffs: controlledDiffs,
  initialDiffs,
  scouting: controlledScouting,
  portalStatus: controlledPortalStatus = null,
  warnings: controlledWarnings,
  onScoutNow,
  onResolved,
  onTrackUpdated,
  className = "",
}: OfficialNoticeDiffBannerProps) {
  const isControlled = controlledDiffs !== undefined;

  const [fetchedDiffs, setFetchedDiffs] = useState<OfficialNoticeDiff[]>(
    () => initialDiffs ?? []
  );
  const [prevInitialDiffs, setPrevInitialDiffs] = useState(initialDiffs);
  if (initialDiffs !== prevInitialDiffs) {
    setPrevInitialDiffs(initialDiffs);
    if (initialDiffs !== undefined) {
      setFetchedDiffs(initialDiffs);
    }
  }
  const [optimisticHiddenIds, setOptimisticHiddenIds] = useState<string[]>([]);
  const [busyById, setBusyById] = useState<Record<string, "apply" | "dismiss">>(
    {}
  );
  const [internalScouting, setInternalScouting] = useState(false);
  const [internalStatus, setInternalStatus] = useState<
    "ok" | "portal_unreachable" | "offline_brochure_only" | null
  >(null);
  const [internalWarnings, setInternalWarnings] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeCollapsed, setNoticeCollapsed] = useState(false);

  const fetchPendingDiffs = useCallback(
    async (signal?: AbortSignal): Promise<OfficialNoticeDiff[] | null> => {
      try {
        const res = await fetch(
          `/api/tracks/${encodeURIComponent(trackId)}/scout-official?status=pending`,
          { cache: "no-store", signal }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as { diffs?: OfficialNoticeDiff[] };
        return Array.isArray(data.diffs) ? data.diffs : null;
      } catch {
        return null;
      }
    },
    [trackId]
  );

  const hasInitialDiffs = initialDiffs !== undefined;
  useEffect(() => {
    if (isControlled || hasInitialDiffs) return;
    const controller = new AbortController();
    let active = true;
    void fetchPendingDiffs(controller.signal).then((diffs) => {
      if (!active || !diffs) return;
      setFetchedDiffs(diffs);
      setOptimisticHiddenIds([]);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [isControlled, hasInitialDiffs, fetchPendingDiffs]);

  const rawPendingDiffs = useMemo(() => {
    const source = isControlled ? controlledDiffs : fetchedDiffs;
    return source.filter(
      (d) => d.status === "pending" && !optimisticHiddenIds.includes(d.id)
    );
  }, [isControlled, controlledDiffs, fetchedDiffs, optimisticHiddenIds]);

  const isScouting = Boolean(controlledScouting ?? internalScouting);
  const activePortalStatus = controlledPortalStatus ?? internalStatus;
  const activeWarnings = controlledWarnings ?? internalWarnings;

  const handleScoutTrigger = async () => {
    setErrorMessage(null);
    setNoticeCollapsed(false);
    if (onScoutNow) {
      await onScoutNow();
      return;
    }
    setInternalScouting(true);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/scout-official`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const data = (await res.json()) as {
        portalStatus?: "ok" | "portal_unreachable" | "offline_brochure_only";
        warnings?: string[];
        pendingDiffs?: OfficialNoticeDiff[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to check official exam notices.");
      }
      setInternalStatus(data.portalStatus ?? null);
      setInternalWarnings(Array.isArray(data.warnings) ? data.warnings : []);
      if (Array.isArray(data.pendingDiffs)) {
        setFetchedDiffs(data.pendingDiffs);
        setOptimisticHiddenIds([]);
      } else {
        const reloaded = await fetchPendingDiffs();
        if (reloaded) {
          setFetchedDiffs(reloaded);
          setOptimisticHiddenIds([]);
        }
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Could not check official exam portals."
      );
    } finally {
      setInternalScouting(false);
    }
  };

  const handleResolve = async (
    diff: OfficialNoticeDiff,
    action: "apply" | "dismiss"
  ) => {
    setErrorMessage(null);
    setBusyById((prev) => ({ ...prev, [diff.id]: action }));
    setOptimisticHiddenIds((prev) =>
      prev.includes(diff.id) ? prev : [...prev, diff.id]
    );

    try {
      const res = await fetch(
        `/api/official-notice-diffs/${encodeURIComponent(diff.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        }
      );
      const data = (await res.json()) as {
        diff?: OfficialNoticeDiff;
        updatedTrack?: GoalTrack | null;
        error?: string;
      };
      if (!res.ok || !data.diff) {
        throw new Error(
          data.error || `Failed to ${action} official notice update.`
        );
      }

      if (!isControlled) {
        setFetchedDiffs((prev) => prev.filter((item) => item.id !== diff.id));
      }

      await onResolved?.({
        diff: data.diff,
        updatedTrack: data.updatedTrack ?? null,
      });
      if (action === "apply") {
        await onTrackUpdated?.();
      }
    } catch (err) {
      // Roll back optimistic removal on error
      setOptimisticHiddenIds((prev) => prev.filter((id) => id !== diff.id));
      setErrorMessage(
        err instanceof Error
          ? err.message
          : `Failed to ${action} official notice diff.`
      );
    } finally {
      setBusyById((prev) => {
        const next = { ...prev };
        delete next[diff.id];
        return next;
      });
    }
  };

  const showUnreachableAlert =
    !noticeCollapsed &&
    activePortalStatus === "portal_unreachable" &&
    activeWarnings.length > 0;

  if (
    rawPendingDiffs.length === 0 &&
    !isScouting &&
    !showUnreachableAlert &&
    !errorMessage
  ) {
    return null;
  }

  return (
    <section
      aria-label="Official Exam Notice Updates"
      className={`rounded-xl border border-[#e5dfd5] bg-[#fff7ed] p-3.5 text-[#1c1917] shadow-xs ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-orange-200 bg-white text-[#9a3412]">
            {isScouting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <BellRing className="h-4 w-4" aria-hidden="true" />
            )}
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#9a3412]">
                Official Exam Scout
              </h3>
              {rawPendingDiffs.length > 0 && (
                <span className="rounded-full border border-orange-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-[#1c1917]">
                  {rawPendingDiffs.length} pending{" "}
                  {rawPendingDiffs.length === 1 ? "update" : "updates"}
                </span>
              )}
              {isScouting && (
                <span className="text-xs text-[#57534e]">
                  Checking official exam portal...
                </span>
              )}
            </div>
            {rawPendingDiffs.length > 0 && (
              <p className="text-[11px] text-[#57534e]">
                Review official portal changes below before applying them to
                your track schedule or scoring rules.
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {(onScoutNow || rawPendingDiffs.length > 0) && (
            <button
              type="button"
              onClick={() => void handleScoutTrigger()}
              disabled={isScouting}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#faf8f5] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isScouting ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {isScouting ? "Checking..." : "Re-check Official"}
            </button>
          )}
        </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
        >
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {errorMessage}
          </span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            aria-label="Dismiss error"
            className="rounded p-0.5 hover:bg-rose-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {showUnreachableAlert && (
        <div className="mt-2.5 flex items-start justify-between gap-2 rounded-lg border border-amber-200 bg-white/90 px-3 py-2 text-xs text-[#57534e]">
          <div className="flex items-start gap-2">
            <ShieldAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9a3412]"
              aria-hidden="true"
            />
            <div>
              <span className="font-medium text-[#1c1917]">
                Official portal could not be reached automatically.
              </span>{" "}
              <span>
                {activeWarnings[0]} Track defaults were left unchanged.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setNoticeCollapsed(true)}
            aria-label="Dismiss portal warning"
            className="rounded p-0.5 text-[#57534e] hover:bg-[#faf8f5]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {rawPendingDiffs.length > 0 && (
        <ul className="mt-3 space-y-2">
          {rawPendingDiffs.map((diff) => {
            const safeHref = toSafeExternalHref(diff.source_url);
            const busyAction = busyById[diff.id];
            const confidencePct = Math.round(
              Math.min(1, Math.max(0, diff.confidence)) * 100
            );

            return (
              <li
                key={diff.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e5dfd5] bg-white px-3 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[#1c1917]">
                      {formatFieldLabel(diff.detected_field)}
                    </span>
                    <code className="rounded bg-[#faf8f5] px-1.5 py-0.5 font-mono text-[11px] text-[#57534e]">
                      {diff.detected_field}
                    </code>
                    <span className="inline-flex items-center rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                      {confidencePct}% confidence
                    </span>
                    {safeHref ? (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0f766e] underline-offset-2 hover:underline"
                      >
                        <span>{formatSourceHost(diff.source_url)}</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 text-[10px] text-[#57534e]">
                        {formatSourceHost(diff.source_url)}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[#57534e]">
                      {diff.old_value || "Not set"}
                    </span>
                    <ArrowRight
                      className="h-3.5 w-3.5 shrink-0 text-[#9a3412]"
                      aria-hidden="true"
                    />
                    <span className="rounded border border-teal-200 bg-teal-50/70 px-2 py-0.5 font-mono font-semibold text-[#0f766e]">
                      {diff.new_value}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => void handleResolve(diff, "apply")}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#0d5f59] disabled:opacity-50"
                  >
                    {busyAction === "apply" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    Apply
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => void handleResolve(diff, "dismiss")}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs font-medium text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917] disabled:opacity-50"
                  >
                    {busyAction === "dismiss" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    Dismiss
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
