"use client";

import { useMemo, useState, useEffect } from "react";
import {
  Calendar,
  Clock,
  Flame,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  Target,
} from "lucide-react";
import type { DeadlineMode, PrepPhase, PrepPhaseKind } from "@/types/study-studio-v6-6";

export interface PrepPhaseTimelineProps {
  trackId: string;
  refreshNonce?: number;
}

interface PrepOverviewPayload {
  phases: PrepPhase[];
  activePhase: PrepPhase | null;
  deadlineMode: DeadlineMode;
  daysRemaining: number | null;
  activeStageTitle: string | null;
  stageMix: Array<{ stageId: string; stageTitle: string; percent: number }>;
}

const DEADLINE_MODE_META: Record<
  DeadlineMode,
  { label: string; className: string }
> = {
  normal: {
    label: "Normal",
    className: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  intensive: {
    label: "Intensive",
    className: "border-amber-200 bg-amber-50 text-amber-900",
  },
  final_revision: {
    label: "Final Revision",
    className: "border-orange-200 bg-[#fff7ed] text-[#9a3412]",
  },
  last_7_days: {
    label: "Last 7 Days",
    className: "border-rose-200 bg-rose-50 text-[#9a3412]",
  },
  last_24_hours: {
    label: "Last 24 Hours",
    className: "border-red-300 bg-red-50 text-red-900",
  },
};

const PHASE_KIND_LABEL: Record<PrepPhaseKind, string> = {
  integrated_foundation: "Foundation",
  stage_sprint: "Stage Sprint",
  revision_mock: "Revision & Mocks",
  peak_recall: "Peak Recall",
  practical_training: "Practical / Viva",
};

function formatDateRange(startDate: string, endDate: string): string {
  const fmt = (iso: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    });
  };
  return `${fmt(startDate)} – ${fmt(endDate)}`;
}

function getPhaseDurationDays(startDate: string, endDate: string): number {
  const s = Date.parse(`${startDate}T00:00:00Z`);
  const e = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 1;
  return Math.max(1, Math.round((e - s) / 86_400_000) + 1);
}

export function PrepPhaseTimeline({
  trackId,
  refreshNonce,
}: PrepPhaseTimelineProps) {
  const requestKey = `${trackId}:${refreshNonce ?? 0}`;
  const [overview, setOverview] = useState<PrepOverviewPayload | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recalculating, setRecalculating] = useState(false);
  const [customStartDate, setCustomStartDate] = useState("");
  const [showDateControls, setShowDateControls] = useState(false);

  const loading = loadedKey !== requestKey;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    fetch(`/api/tracks/${encodeURIComponent(trackId)}/prep-phases`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const errPayload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            errPayload?.error || `Failed to load prep phases (${res.status})`
          );
        }
        return (await res.json()) as PrepOverviewPayload;
      })
      .then((payload) => {
        if (!active) return;
        setOverview(payload);
        setErrorMsg(null);
        setLoadedKey(requestKey);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setErrorMsg(
          err instanceof Error ? err.message : "Could not load prep phases."
        );
        setLoadedKey(requestKey);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [trackId, requestKey]);

  async function handleRecalculate() {
    setRecalculating(true);
    setErrorMsg(null);
    try {
      const payload: Record<string, unknown> = {};
      if (customStartDate.trim()) {
        payload.startDate = customStartDate.trim();
      }
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/prep-phases`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          errBody?.error || `Recalculate failed (${res.status})`
        );
      }
      const next = (await res.json()) as PrepOverviewPayload;
      setOverview(next);
      setLoadedKey(requestKey);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not recalculate prep phases."
      );
    } finally {
      setRecalculating(false);
    }
  }

  const deadlineMeta = overview
    ? DEADLINE_MODE_META[overview.deadlineMode] ?? DEADLINE_MODE_META.normal
    : DEADLINE_MODE_META.normal;

  const visibleMix = useMemo(() => {
    if (!overview) return [];
    return overview.stageMix.filter((item) => item.percent > 0);
  }, [overview]);

  const activePhaseId = overview?.activePhase?.id ?? null;

  return (
    <section
      aria-label="Backward Prep Phase Timeline"
      className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917] shadow-xs"
    >
      {/* Header strip */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              Backward Prep Cycle
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${deadlineMeta.className}`}
            >
              <Flame className="h-3 w-3" aria-hidden="true" />
              {deadlineMeta.label}
            </span>
            {overview?.daysRemaining !== null &&
              overview?.daysRemaining !== undefined && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 font-mono text-[11px] font-medium text-[#1c1917]">
                  <Clock className="h-3 w-3 text-[#0f766e]" aria-hidden="true" />
                  {overview.daysRemaining >= 0
                    ? `${overview.daysRemaining}d remaining`
                    : `${Math.abs(overview.daysRemaining)}d elapsed`}
                </span>
              )}
            {overview?.activeStageTitle && (
              <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50/70 px-2.5 py-0.5 text-[11px] font-medium text-[#0f766e]">
                <Target className="h-3 w-3" aria-hidden="true" />
                Focus: {overview.activeStageTitle}
              </span>
            )}
          </div>
          <h3 className="mt-1 font-serif text-base font-semibold text-[#1c1917]">
            {overview?.activePhase
              ? `Current Phase: ${overview.activePhase.title}`
              : "Staggered Preparation Timeline"}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowDateControls((prev) => !prev)}
            className="rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] transition-colors hover:border-[#9a3412]/40 hover:text-[#1c1917]"
          >
            {showDateControls ? "Hide Start Date" : "Prep Start Date"}
          </button>
          <button
            type="button"
            onClick={handleRecalculate}
            disabled={recalculating || loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412] bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-50"
          >
            {recalculating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Recalculate Phases
          </button>
        </div>
      </div>

      {/* Optional prep start date adjuster */}
      {showDateControls && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#e5dfd5] bg-white px-3 py-2 text-xs">
          <label
            htmlFor={`prep-start-${trackId}`}
            className="font-medium text-[#57534e]"
          >
            Anchor Prep Start Date:
          </label>
          <input
            id={`prep-start-${trackId}`}
            type="date"
            value={customStartDate}
            onChange={(e) => setCustomStartDate(e.target.value)}
            className="rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 font-mono text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
          />
          <span className="text-[11px] text-[#57534e]">
            Leave blank to anchor from today, then click Recalculate Phases.
          </span>
        </div>
      )}

      {/* Today's stage split pills */}
      {visibleMix.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <Layers className="h-3 w-3 text-[#0f766e]" aria-hidden="true" />
            Today&apos;s Stage Split:
          </span>
          {visibleMix.map((mix, index) => (
            <span
              key={mix.stageId}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                index === 0
                  ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                  : "border-orange-200 bg-[#fff7ed] text-[#9a3412]"
              }`}
            >
              <span>{mix.stageTitle}</span>
              <span className="font-mono font-semibold">{mix.percent}%</span>
            </span>
          ))}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {errorMsg}
        </div>
      )}

      {/* Horizontal visual timeline */}
      {loading ? (
        <div className="mt-4 flex items-center gap-2 py-4 text-xs text-[#57534e]">
          <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
          Building staggered backward preparation phases...
        </div>
      ) : !overview || overview.phases.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-[#e5dfd5] bg-white px-4 py-5 text-center text-xs text-[#57534e]">
          No preparation phases generated yet. Click{" "}
          <strong className="text-[#1c1917]">Recalculate Phases</strong> to
          compute backward phases from your exam stages.
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto pb-1">
          <ol className="flex min-w-max items-stretch gap-3">
            {overview.phases.map((phase, idx) => {
              const isActive = phase.id === activePhaseId;
              const phaseDuration = getPhaseDurationDays(
                phase.start_date,
                phase.end_date
              );
              const phaseMixEntries = Object.entries(phase.stage_mix ?? {}).filter(
                ([, pct]) => pct > 0
              );

              return (
                <li
                  key={phase.id}
                  className={`relative flex w-60 shrink-0 flex-col justify-between rounded-xl border p-3 transition-all ${
                    isActive
                      ? "border-[#9a3412] bg-white ring-2 ring-[#9a3412]/15"
                      : "border-[#e5dfd5] bg-white/80 hover:border-[#0f766e]/40"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          isActive
                            ? "bg-[#9a3412] text-white"
                            : "bg-[#f3efe9] text-[#57534e]"
                        }`}
                      >
                        {isActive && (
                          <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                        )}
                        {PHASE_KIND_LABEL[phase.phase_kind] ?? phase.phase_kind}
                      </span>
                      <span className="font-mono text-[11px] text-[#57534e]">
                        P{idx + 1} · {phaseDuration}d
                      </span>
                    </div>

                    <h4 className="mt-2 font-serif text-sm font-semibold text-[#1c1917]">
                      {phase.title}
                    </h4>

                    {phase.focus_stage_title && (
                      <p className="mt-0.5 truncate text-[11px] font-medium text-[#0f766e]">
                        Target: {phase.focus_stage_title}
                      </p>
                    )}

                    <p className="mt-1 font-mono text-[11px] text-[#57534e]">
                      {formatDateRange(phase.start_date, phase.end_date)}
                    </p>
                  </div>

                  {/* Mix bar */}
                  <div className="mt-3 pt-2 border-t border-[#f0ebe3]">
                    {phaseMixEntries.length > 0 && (
                      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#f3efe9]">
                        {phaseMixEntries.map(([sid, pct], mIdx) => (
                          <div
                            key={sid}
                            style={{ width: `${pct}%` }}
                            className={
                              mIdx === 0
                                ? "bg-[#0f766e]"
                                : mIdx === 1
                                  ? "bg-[#9a3412]"
                                  : "bg-amber-500"
                            }
                            title={`${pct}%`}
                          />
                        ))}
                      </div>
                    )}
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-[#57534e]">
                      <span>
                        {isActive ? "Active Window" : "Scheduled Phase"}
                      </span>
                      <span className="font-mono">
                        {DEADLINE_MODE_META[phase.deadline_mode]?.label ??
                          phase.deadline_mode}
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
