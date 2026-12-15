"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Flame,
  HelpCircle,
  Highlighter,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Target,
} from "lucide-react";
import type {
  KnowledgeGap,
  KnowledgeGapSignals,
  KnowledgeGapStatus,
} from "@/types/study-studio-v5";

export interface KnowledgeGapsPanelProps {
  subjectId: string;
  onExplainGap?: (gap: KnowledgeGap) => void;
  onLaunchTutor?: (gap: KnowledgeGap) => void;
  onLaunchMiniQuiz?: (gap: KnowledgeGap) => void;
  onJumpToChunk?: (chunkId: string) => void;
  compact?: boolean;
  refreshNonce?: number;
}

type GapFilterTab = "active" | "resolved" | "all";

interface KnowledgeGapsApiResponse {
  gaps?: KnowledgeGap[];
  counts?: {
    active: number;
    resolved: number;
    total: number;
  };
  gap?: KnowledgeGap;
  error?: string;
}

function parseGapSignals(gap: KnowledgeGap): KnowledgeGapSignals {
  if (gap.signals) return gap.signals;
  try {
    const parsed = JSON.parse(gap.signals_json) as Partial<KnowledgeGapSignals>;
    return {
      dwell_ms: Number(parsed.dwell_ms ?? 0) || 0,
      word_count: Number(parsed.word_count ?? 0) || 0,
      dwell_z_score: Number(parsed.dwell_z_score ?? 0) || 0,
      revisit_count: Number(parsed.revisit_count ?? 0) || 0,
      doubt_count: Number(parsed.doubt_count ?? 0) || 0,
      red_orange_highlight_count:
        Number(parsed.red_orange_highlight_count ?? 0) || 0,
      evaluation_miss_count: Number(parsed.evaluation_miss_count ?? 0) || 0,
      tutor_mistake_count: Number(parsed.tutor_mistake_count ?? 0) || 0,
      reasons: Array.isArray(parsed.reasons)
        ? parsed.reasons.filter((r): r is string => typeof r === "string")
        : [],
    };
  } catch {
    return {
      dwell_ms: 0,
      word_count: 0,
      dwell_z_score: 0,
      revisit_count: 0,
      doubt_count: 0,
      red_orange_highlight_count: 0,
      evaluation_miss_count: 0,
      tutor_mistake_count: 0,
      reasons: [],
    };
  }
}

function formatDwellMs(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function getSeverityTheme(score: number): {
  label: string;
  barClass: string;
  badgeClass: string;
} {
  if (score >= 70) {
    return {
      label: "High friction",
      barClass: "bg-[#dc2626]",
      badgeClass: "border-[#fecaca] bg-[#fef2f2] text-[#991b1b]",
    };
  }
  if (score >= 40) {
    return {
      label: "Moderate",
      barClass: "bg-[#ea580c]",
      badgeClass: "border-[#fed7aa] bg-[#fff7ed] text-[#9a3412]",
    };
  }
  return {
    label: "Watchlist",
    barClass: "bg-[#ca8a04]",
    badgeClass: "border-[#fde68a] bg-[#fefce8] text-[#854d0e]",
  };
}

const FILTER_TABS: ReadonlyArray<{ id: GapFilterTab; label: string }> = [
  { id: "active", label: "Active" },
  { id: "resolved", label: "Resolved" },
  { id: "all", label: "All" },
];

export function KnowledgeGapsPanel({
  subjectId,
  onExplainGap,
  onLaunchTutor,
  onLaunchMiniQuiz,
  onJumpToChunk,
  compact = false,
  refreshNonce = 0,
}: KnowledgeGapsPanelProps) {
  const [gaps, setGaps] = useState<KnowledgeGap[]>([]);
  const [filterTab, setFilterTab] = useState<GapFilterTab>("active");
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [updatingGapId, setUpdatingGapId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const tabIdPrefix = useId();
  const tabRefs = useRef<Record<GapFilterTab, HTMLButtonElement | null>>({
    active: null,
    resolved: null,
    all: null,
  });

  const fetchGapsPayload = useCallback(
    async (signal?: AbortSignal) => {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/knowledge-gaps`,
        { signal }
      );
      const data = (await res.json()) as KnowledgeGapsApiResponse;
      if (!res.ok) {
        throw new Error(data.error || "Failed to load knowledge gaps.");
      }
      return Array.isArray(data.gaps) ? data.gaps : [];
    },
    [subjectId]
  );

  const loadGaps = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const nextGaps = await fetchGapsPayload();
      setGaps(nextGaps);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to load knowledge gaps."
      );
    } finally {
      setLoading(false);
    }
  }, [fetchGapsPayload]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    fetchGapsPayload(controller.signal)
      .then((nextGaps) => {
        if (cancelled) return;
        setErrorMsg(null);
        setGaps(nextGaps);
      })
      .catch((err: unknown) => {
        if (cancelled || (err as { name?: string })?.name === "AbortError") {
          return;
        }
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to load knowledge gaps."
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [fetchGapsPayload, refreshNonce]);

  const handleAnalyzeGaps = async () => {
    setAnalyzing(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/knowledge-gaps`,
        { method: "POST" }
      );
      const data = (await res.json()) as KnowledgeGapsApiResponse;
      if (!res.ok) {
        throw new Error(data.error || "Failed to analyze knowledge gaps.");
      }
      setGaps(Array.isArray(data.gaps) ? data.gaps : []);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to analyze knowledge gaps."
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleToggleStatus = async (gap: KnowledgeGap) => {
    const nextStatus: KnowledgeGapStatus =
      gap.status === "resolved" ? "open" : "resolved";
    setUpdatingGapId(gap.id);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/knowledge-gaps`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ gapId: gap.id, status: nextStatus }),
        }
      );
      const data = (await res.json()) as KnowledgeGapsApiResponse;
      if (!res.ok || !data.gap) {
        throw new Error(data.error || "Failed to update gap status.");
      }
      const updated = data.gap;
      setGaps((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update gap status."
      );
    } finally {
      setUpdatingGapId(null);
    }
  };

  const counts = useMemo(() => {
    let active = 0;
    let resolved = 0;
    for (const g of gaps) {
      if (g.status === "resolved") resolved += 1;
      else active += 1;
    }
    return { active, resolved, all: gaps.length };
  }, [gaps]);

  const filteredGaps = useMemo(() => {
    if (filterTab === "active") {
      return gaps.filter((g) => g.status !== "resolved");
    }
    if (filterTab === "resolved") {
      return gaps.filter((g) => g.status === "resolved");
    }
    return gaps;
  }, [gaps, filterTab]);

  const handleTabKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number
  ) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % FILTER_TABS.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + FILTER_TABS.length) % FILTER_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = FILTER_TABS.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const targetTab = FILTER_TABS[nextIdx].id;
      setFilterTab(targetTab);
      tabRefs.current[targetTab]?.focus();
    }
  };

  const selectedTabId = `${tabIdPrefix}-${filterTab}-tab`;

  return (
    <section
      aria-label="Attention and Knowledge Gaps"
      className={`rounded-xl border border-[#e5dfd5] bg-white text-[#1c1917] ${
        compact ? "p-3" : "p-4 sm:p-5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#fff7ed] text-[#9a3412]">
            <Target className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h3
              className={`font-semibold tracking-tight text-[#1c1917] ${
                compact ? "text-sm" : "text-base"
              }`}
            >
              Knowledge Gaps
            </h3>
            {!compact && (
              <p className="text-xs text-[#57534e]">
                Detected from reading dwell, revisits, doubts, struggle
                highlights, evaluations, and tutor mistakes.
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={handleAnalyzeGaps}
          disabled={analyzing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412]/30 bg-[#fff7ed] px-3 py-1.5 text-xs font-medium text-[#9a3412] transition-colors hover:bg-[#ffedd5] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
        >
          {analyzing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{analyzing ? "Analyzing…" : "Analyze Gaps"}</span>
        </button>
      </div>

      {/* Filter tabs */}
      <div
        role="tablist"
        aria-label="Knowledge gap filters"
        className="mt-3 flex items-center gap-1 border-b border-[#e5dfd5]"
      >
        {FILTER_TABS.map((tab, idx) => {
          const isSelected = filterTab === tab.id;
          const count = counts[tab.id];
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              id={`${tabIdPrefix}-${tab.id}-tab`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setFilterTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] ${
                isSelected
                  ? "text-[#1c1917]"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                  isSelected
                    ? "bg-[#ffedd5] text-[#9a3412]"
                    : "bg-[#f3efe9] text-[#57534e]"
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-xs text-[#991b1b]"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </span>
          <button
            type="button"
            onClick={() => void loadGaps()}
            className="font-medium underline underline-offset-2 hover:text-[#7f1d1d]"
          >
            Retry
          </button>
        </div>
      )}

      <div
        role="tabpanel"
        aria-labelledby={selectedTabId}
        tabIndex={0}
        className="mt-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
      >
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#57534e]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading knowledge gaps…</span>
          </div>
        ) : filteredGaps.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5] px-4 py-6 text-center">
            <p className="text-sm font-medium text-[#1c1917]">
              {filterTab === "resolved"
                ? "No resolved gaps yet"
                : gaps.length === 0
                  ? "No knowledge gaps flagged yet"
                  : "No active knowledge gaps"}
            </p>
            <p className="mt-1 text-xs text-[#57534e]">
              {gaps.length === 0
                ? "Read sections, ask doubts, highlight struggles, or run Analyze Gaps to surface friction points."
                : "All detected gaps are resolved or try switching filter tabs."}
            </p>
            {gaps.length === 0 && (
              <button
                type="button"
                onClick={handleAnalyzeGaps}
                disabled={analyzing}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-60"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Analyze Gaps</span>
              </button>
            )}
          </div>
        ) : (
          <ul className={compact ? "space-y-2.5" : "space-y-3"}>
            {filteredGaps.map((gap) => {
              const signals = parseGapSignals(gap);
              const score = Math.round(Math.min(100, Math.max(0, gap.gap_score)));
              const severity = getSeverityTheme(score);
              const isResolved = gap.status === "resolved";
              const isUpdating = updatingGapId === gap.id;
              const visibleReasons = compact
                ? signals.reasons.slice(0, 2)
                : signals.reasons;

              return (
                <li
                  key={gap.id}
                  className={`rounded-lg border transition-colors ${
                    isResolved
                      ? "border-[#e5dfd5] bg-[#faf8f5]/75 opacity-85"
                      : "border-[#e5dfd5] bg-[#faf8f5]/40"
                  } ${compact ? "p-2.5" : "p-3.5"}`}
                >
                  {/* Top row: concept label + score */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h4
                          className={`font-semibold text-[#1c1917] ${
                            compact ? "text-xs" : "text-sm"
                          }`}
                        >
                          {gap.concept_label}
                        </h4>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            gap.status === "resolved"
                              ? "border-[#99f6e4] bg-[#f0fdfa] text-[#0f766e]"
                              : gap.status === "practicing"
                                ? "border-[#bfdbfe] bg-[#eff6ff] text-[#1d4ed8]"
                                : severity.badgeClass
                          }`}
                        >
                          {gap.status === "resolved"
                            ? "Resolved"
                            : gap.status === "practicing"
                              ? "Practicing"
                              : severity.label}
                        </span>
                      </div>

                      {(gap.chunk_title || gap.block_index !== null) && (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#57534e]">
                          {gap.chunk_id && onJumpToChunk ? (
                            <button
                              type="button"
                              onClick={() => onJumpToChunk(gap.chunk_id!)}
                              className="font-medium text-[#9a3412] underline decoration-[#9a3412]/40 underline-offset-2 hover:decoration-[#9a3412]"
                            >
                              {gap.chunk_title || "Jump to section"}
                            </button>
                          ) : gap.chunk_title ? (
                            <span className="font-medium text-[#57534e]">
                              {gap.chunk_title}
                            </span>
                          ) : null}
                          {gap.block_index !== null && (
                            <span className="rounded bg-[#f3efe9] px-1.5 py-0.5 font-mono text-[10px] text-[#57534e]">
                              Para {gap.block_index + 1}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Flame
                        className="h-3.5 w-3.5 text-[#9a3412]"
                        aria-hidden="true"
                      />
                      <span className="text-xs font-semibold tabular-nums text-[#1c1917]">
                        {score}
                        <span className="font-normal text-[#78716c]">/100</span>
                      </span>
                    </div>
                  </div>

                  {/* Severity bar */}
                  <div
                    className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]"
                    role="progressbar"
                    aria-label={`Friction score ${score} out of 100`}
                    aria-valuenow={score}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div
                      className={`h-full rounded-full transition-all ${
                        isResolved ? "bg-[#0f766e]" : severity.barClass
                      }`}
                      style={{ width: `${score}%` }}
                    />
                  </div>

                  {/* Human-readable reasons */}
                  {visibleReasons.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-xs text-[#44403c]">
                      {visibleReasons.map((reason, idx) => (
                        <li key={idx} className="flex items-start gap-1.5">
                          <span
                            className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#9a3412]"
                            aria-hidden="true"
                          />
                          <span>{reason}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Signal breakdown pills */}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {signals.dwell_ms > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-0.5 text-[#57534e] tabular-nums">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {formatDwellMs(signals.dwell_ms)}
                          {signals.dwell_z_score > 0
                            ? ` (z=${signals.dwell_z_score.toFixed(1)})`
                            : ""}
                        </span>
                      </span>
                    )}
                    {signals.revisit_count > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-0.5 text-[#57534e] tabular-nums">
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        <span>{signals.revisit_count} revisits</span>
                      </span>
                    )}
                    {signals.doubt_count > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-0.5 text-[#57534e] tabular-nums">
                        <HelpCircle className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {signals.doubt_count}{" "}
                          {signals.doubt_count === 1 ? "doubt" : "doubts"}
                        </span>
                      </span>
                    )}
                    {signals.red_orange_highlight_count > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#fed7aa] bg-[#fff7ed] px-2 py-0.5 text-[#9a3412] tabular-nums">
                        <Highlighter className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {signals.red_orange_highlight_count} red/orange
                        </span>
                      </span>
                    )}
                    {signals.evaluation_miss_count > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#fecaca] bg-[#fef2f2] px-2 py-0.5 text-[#991b1b] tabular-nums">
                        <ClipboardCheck className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {signals.evaluation_miss_count} eval{" "}
                          {signals.evaluation_miss_count === 1 ? "miss" : "misses"}
                        </span>
                      </span>
                    )}
                    {signals.tutor_mistake_count > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#fecaca] bg-[#fef2f2] px-2 py-0.5 text-[#991b1b] tabular-nums">
                        <Brain className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {signals.tutor_mistake_count} tutor{" "}
                          {signals.tutor_mistake_count === 1
                            ? "mistake"
                            : "mistakes"}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Action controls */}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[#e5dfd5]/80 pt-2.5">
                    <button
                      type="button"
                      onClick={() => onExplainGap?.(gap)}
                      disabled={!onExplainGap}
                      className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Sparkles className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                      <span>Explain This Gap</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onLaunchTutor?.(gap)}
                      disabled={!onLaunchTutor}
                      className="inline-flex items-center gap-1 rounded-md border border-[#9a3412]/30 bg-[#fff7ed] px-2.5 py-1 text-xs font-medium text-[#9a3412] transition-colors hover:bg-[#ffedd5] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Brain className="h-3 w-3" aria-hidden="true" />
                      <span>Launch Socratic Tutor</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onLaunchMiniQuiz?.(gap)}
                      disabled={!onLaunchMiniQuiz}
                      className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <ClipboardCheck
                        className="h-3 w-3 text-[#0f766e]"
                        aria-hidden="true"
                      />
                      <span>Targeted Mini-Quiz</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleToggleStatus(gap)}
                      disabled={isUpdating}
                      className={`ml-auto inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                        isResolved
                          ? "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#f3efe9]"
                          : "border-[#99f6e4] bg-[#f0fdfa] text-[#0f766e] hover:bg-[#ccfbf1]"
                      }`}
                    >
                      {isUpdating ? (
                        <Loader2
                          className="h-3 w-3 animate-spin"
                          aria-hidden="true"
                        />
                      ) : isResolved ? (
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{isResolved ? "Reopen" : "Mark Resolved"}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
