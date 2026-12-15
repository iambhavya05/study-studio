"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sliders,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { ModalDialog } from "@/components/ModalDialog";
import {
  FAIR_REVIEW_FACTOR_META,
  type FairReviewFactorKey,
  type FairReviewFactors,
  type PivotProposalBundle,
  type PivotProposalOption,
  type PivotStrategy,
} from "@/types/study-studio-v6-6";

export interface DynamicPivotModalProps {
  open: boolean;
  onClose: () => void;
  trackId: string;
  onApplied?: () => void;
}

const INITIAL_FACTORS: Record<FairReviewFactorKey, boolean> = {
  effort: false,
  capability: false,
  resources: false,
  externalDependencies: false,
  objectiveClarity: false,
  changedCircumstances: false,
};

const STRATEGY_DISPLAY: Record<
  PivotStrategy,
  {
    label: string;
    subtitle: string;
    accentBadge: string;
    accentBorder: string;
    buttonClass: string;
  }
> = {
  compress: {
    label: "Compress",
    subtitle: "Top 70% Weight & ROI Focus",
    accentBadge: "border-amber-200 bg-[#fff7ed] text-[#9a3412]",
    accentBorder: "border-[#9a3412]/40 bg-[#fffaf5]",
    buttonClass:
      "bg-[#9a3412] text-white hover:bg-[#7c2d12] focus-visible:ring-[#9a3412]",
  },
  reallocate: {
    label: "Reallocate",
    subtitle: "Shift Hours to Deficit & Risks",
    accentBadge: "border-teal-200 bg-teal-50 text-[#0f766e]",
    accentBorder: "border-[#0f766e]/40 bg-[#f4fbfa]",
    buttonClass:
      "bg-[#0f766e] text-white hover:bg-[#115e59] focus-visible:ring-[#0f766e]",
  },
  re_sequence: {
    label: "Re-Sequence",
    subtitle: "Defer Low-Weight Load to Monthly",
    accentBadge: "border-stone-300 bg-stone-100 text-[#1c1917]",
    accentBorder: "border-[#d6cfc4] bg-[#faf8f5]",
    buttonClass:
      "bg-[#1c1917] text-white hover:bg-[#292524] focus-visible:ring-[#1c1917]",
  },
};

function formatMargin(margin: number | null): string {
  if (margin === null || !Number.isFinite(margin)) return "N/A";
  const rounded = Number(margin.toFixed(1));
  return `${rounded >= 0 ? "+" : ""}${rounded} pts`;
}

function formatDelta(delta: number): string {
  if (!Number.isFinite(delta)) return "0.0 pts";
  const rounded = Number(delta.toFixed(1));
  return `${rounded >= 0 ? "+" : ""}${rounded} pts`;
}

function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0h";
  return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}

export function DynamicPivotModal({
  open,
  onClose,
  trackId,
  onApplied,
}: DynamicPivotModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Dynamic Calibration & Meso-Pivot"
      subtitle="Run a fair 6-factor review before choosing a bounded schedule or scope revision"
      maxWidthClass="max-w-4xl"
    >
      {open ? (
        <DynamicPivotModalContent
          key={trackId}
          trackId={trackId}
          onClose={onClose}
          onApplied={onApplied}
        />
      ) : null}
    </ModalDialog>
  );
}

function DynamicPivotModalContent({
  trackId,
  onClose,
  onApplied,
}: Omit<DynamicPivotModalProps, "open">) {
  const [step, setStep] = useState<1 | 2>(1);
  const [factors, setFactors] = useState<Record<FairReviewFactorKey, boolean>>(
    () => ({ ...INITIAL_FACTORS })
  );
  const [contextNote, setContextNote] = useState("");
  const [bundle, setBundle] = useState<PivotProposalBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [applyingStrategy, setApplyingStrategy] = useState<PivotStrategy | null>(
    null
  );
  const [applyError, setApplyError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    void fetch(`/api/tracks/${encodeURIComponent(trackId)}/pivot/propose`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            payload?.error || `Failed to load pivot telemetry (${res.status})`
          );
        }
        return (await res.json()) as PivotProposalBundle;
      })
      .then((data) => {
        if (!active) return;
        setBundle(data);
        setLoadError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : "Could not inspect track telemetry for pivot proposals."
        );
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [trackId]);

  const handleRetryPropose = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/pivot/propose`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            triggerReason: contextNote.trim() || undefined,
          }),
        }
      );
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          payload?.error || `Failed to load pivot telemetry (${res.status})`
        );
      }
      const data = (await res.json()) as PivotProposalBundle;
      setBundle(data);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Could not inspect track telemetry for pivot proposals."
      );
    } finally {
      setLoading(false);
    }
  }, [trackId, contextNote]);

  const selectedFactorKeys = useMemo(
    () =>
      (Object.keys(factors) as FairReviewFactorKey[]).filter((k) => factors[k]),
    [factors]
  );

  const recommendedStrategy = useMemo<PivotStrategy>(() => {
    if (!bundle || bundle.options.length === 0) return "reallocate";
    if (factors.changedCircumstances || factors.externalDependencies) {
      return "re_sequence";
    }
    if (factors.effort || factors.objectiveClarity) {
      return "compress";
    }
    if (
      factors.capability ||
      factors.resources ||
      bundle.telemetrySnapshot.openCriticalRiskCount > 0
    ) {
      return "reallocate";
    }
    if (bundle.telemetrySnapshot.weeklyCompletionRate < 0.65) {
      return "compress";
    }
    return bundle.options[0].strategy;
  }, [bundle, factors]);

  function toggleFactor(key: FairReviewFactorKey) {
    setFactors((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  function buildFairReviewPayload(): FairReviewFactors {
    const trimmed = contextNote.trim();
    return {
      effort: factors.effort,
      capability: factors.capability,
      resources: factors.resources,
      externalDependencies: factors.externalDependencies,
      objectiveClarity: factors.objectiveClarity,
      changedCircumstances: factors.changedCircumstances,
      ...(trimmed ? { summary: trimmed } : {}),
    };
  }

  async function handleApplyPivot(option: PivotProposalOption) {
    if (applyingStrategy) return;
    setApplyingStrategy(option.strategy);
    setApplyError(null);

    try {
      const triggerPieces = [
        contextNote.trim(),
        ...(bundle?.triggerReasons ?? []),
      ].filter((part) => part.length > 0);
      const triggerReason =
        triggerPieces[0] || `User selected ${option.strategy} meso-pivot`;

      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/pivot/apply`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            strategy: option.strategy,
            objectiveId: bundle?.rootObjectiveId ?? undefined,
            fairReviewFactors: buildFairReviewPayload(),
            triggerReason,
          }),
        }
      );

      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          payload?.error || `Failed to apply pivot revision (${res.status})`
        );
      }

      onApplied?.();
      onClose();
    } catch (err) {
      setApplyError(
        err instanceof Error
          ? err.message
          : "Could not apply the selected pivot revision."
      );
      setApplyingStrategy(null);
    }
  }

  const snapshot = bundle?.telemetrySnapshot;
  const completionPercent = snapshot
    ? Math.round(snapshot.weeklyCompletionRate * 100)
    : null;

  return (
    <div className="space-y-5 text-[#1c1917]">
      {/* Stepper Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs font-medium">
          <button
            type="button"
            onClick={() => setStep(1)}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors ${
              step === 1
                ? "bg-[#9a3412] text-white"
                : "bg-white text-[#57534e] ring-1 ring-[#e5dfd5] hover:text-[#1c1917]"
            }`}
          >
            <span className="font-semibold">1</span>
            <span>6-Factor Fair Check-In</span>
          </button>
          <ArrowRight className="h-3.5 w-3.5 text-[#a8a29e]" />
          <button
            type="button"
            disabled={!bundle || loading}
            onClick={() => {
              if (bundle && !loading) setStep(2);
            }}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors disabled:opacity-50 ${
              step === 2
                ? "bg-[#9a3412] text-white"
                : "bg-white text-[#57534e] ring-1 ring-[#e5dfd5] hover:text-[#1c1917]"
            }`}
          >
            <span className="font-semibold">2</span>
            <span>Choose Your Pivot</span>
          </button>
        </div>

        <div className="text-[11px] text-[#57534e]">
          {selectedFactorKeys.length > 0
            ? `${selectedFactorKeys.length} factor${selectedFactorKeys.length === 1 ? "" : "s"} noted`
            : "Non-punitive versioned revision"}
        </div>
      </div>

      {/* Live Telemetry Strip */}
      <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
            Live Accountability Telemetry
          </span>
          {loading ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-[#57534e]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9a3412]" />
              Evaluating track signals…
            </span>
          ) : bundle?.shouldSuggestPivot ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-[#fff7ed] px-2.5 py-0.5 text-[11px] font-semibold text-[#9a3412]">
              <AlertTriangle className="h-3 w-3" />
              Calibration Recommended
            </span>
          ) : bundle ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-[#0f766e]">
              <CheckCircle2 className="h-3 w-3" />
              On Pace — Optional Tuning
            </span>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-2">
            <div className="flex items-center justify-between text-[11px] text-[#57534e]">
              <span>Weekly Completion %</span>
              <Clock className="h-3.5 w-3.5 text-[#9a3412]" />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                className={`text-lg font-semibold ${
                  completionPercent !== null && completionPercent < 80
                    ? "text-[#9a3412]"
                    : "text-[#0f766e]"
                }`}
              >
                {completionPercent !== null ? `${completionPercent}%` : "—"}
              </span>
              {snapshot && snapshot.rolledOverCount > 0 ? (
                <span className="text-[11px] text-[#57534e]">
                  ({snapshot.rolledOverCount} rolled over)
                </span>
              ) : null}
            </div>
          </div>

          <div className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-2">
            <div className="flex items-center justify-between text-[11px] text-[#57534e]">
              <span>Open Critical Risks</span>
              <ShieldAlert className="h-3.5 w-3.5 text-[#9a3412]" />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                className={`text-lg font-semibold ${
                  snapshot && snapshot.openCriticalRiskCount > 0
                    ? "text-[#9a3412]"
                    : "text-[#0f766e]"
                }`}
              >
                {snapshot ? snapshot.openCriticalRiskCount : "—"}
              </span>
              {snapshot && snapshot.pendingNoticeDiffCount > 0 ? (
                <span className="text-[11px] text-[#57534e]">
                  +{snapshot.pendingNoticeDiffCount} notice diff
                  {snapshot.pendingNoticeDiffCount === 1 ? "" : "s"}
                </span>
              ) : null}
            </div>
          </div>

          <div className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-2">
            <div className="flex items-center justify-between text-[11px] text-[#57534e]">
              <span>Cut-Off Margin</span>
              <TrendingUp className="h-3.5 w-3.5 text-[#0f766e]" />
            </div>
            <div className="mt-1">
              <span
                className={`text-lg font-semibold ${
                  snapshot?.overallMargin !== null &&
                  snapshot?.overallMargin !== undefined &&
                  snapshot.overallMargin < 0
                    ? "text-[#9a3412]"
                    : "text-[#0f766e]"
                }`}
              >
                {snapshot ? formatMargin(snapshot.overallMargin) : "—"}
              </span>
            </div>
          </div>
        </div>

        {bundle && bundle.triggerReasons.length > 0 ? (
          <ul className="mt-2.5 space-y-1 border-t border-[#e5dfd5] pt-2 text-xs text-[#57534e]">
            {bundle.triggerReasons.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#9a3412]" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {loadError ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={handleRetryPropose}
            className="inline-flex items-center gap-1.5 rounded-md border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-900 hover:bg-rose-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      ) : null}

      {applyError ? (
        <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{applyError}</span>
        </div>
      ) : null}

      {/* STEP 1: 6-Factor Fair Check-In */}
      {step === 1 ? (
        <div className="space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-[#1c1917]">
              What shifted this week?
            </h2>
            <p className="mt-0.5 text-xs text-[#57534e]">
              Tap any of the 6 Fair Review factors that apply. Prior plan
              versions stay preserved in your immutable audit log.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {FAIR_REVIEW_FACTOR_META.map((meta) => {
              const selected = factors[meta.key];
              return (
                <button
                  key={meta.key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggleFactor(meta.key)}
                  className={`flex flex-col items-start rounded-xl border p-3 text-left transition-all ${
                    selected
                      ? "border-[#9a3412] bg-[#fff7ed] ring-1 ring-[#9a3412]/30"
                      : "border-[#e5dfd5] bg-white hover:border-[#d6cfc4] hover:bg-[#faf8f5]"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span
                      className={`text-xs font-semibold ${
                        selected ? "text-[#9a3412]" : "text-[#1c1917]"
                      }`}
                    >
                      {meta.chipLabel}
                    </span>
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] ${
                        selected
                          ? "border-[#9a3412] bg-[#9a3412] text-white"
                          : "border-[#d6cfc4] bg-[#faf8f5] text-transparent"
                      }`}
                    >
                      <Check className="h-2.5 w-2.5" />
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[#57534e]">
                    {meta.description}
                  </p>
                </button>
              );
            })}
          </div>

          <div>
            <label
              htmlFor="pivot-fair-review-note"
              className="block text-xs font-medium text-[#1c1917]"
            >
              Optional context note
            </label>
            <textarea
              id="pivot-fair-review-note"
              rows={2}
              value={contextNote}
              onChange={(e) => setContextNote(e.target.value)}
              placeholder="e.g., Missed 2 days due to college exams; need focus on Constitutional Law and timed Part B drills."
              className="mt-1.5 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#e5dfd5] bg-white px-3.5 py-2 text-xs font-medium text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={loading || !bundle}
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Loading Options…
                </>
              ) : (
                <>
                  <span>Review 3 Bounded Pivots</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      ) : (
        /* STEP 2: Choose Your Pivot */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#1c1917]">
                Choose a bounded revision strategy
              </h2>
              <p className="mt-0.5 text-xs text-[#57534e]">
                Every option produces an atomic version bump (v1 → v2) and
                recalibrates pending cadence blocks without wiping completed
                progress.
              </p>
            </div>
            {selectedFactorKeys.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                {FAIR_REVIEW_FACTOR_META.filter((m) => factors[m.key]).map(
                  (m) => (
                    <span
                      key={m.key}
                      className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e]"
                    >
                      {m.chipLabel}
                    </span>
                  )
                )}
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {(bundle?.options ?? []).map((option) => {
              const display = STRATEGY_DISPLAY[option.strategy];
              const isRecommended = option.strategy === recommendedStrategy;
              const isApplyingThis = applyingStrategy === option.strategy;
              const isBusy = applyingStrategy !== null;

              return (
                <article
                  key={option.strategy}
                  className={`flex flex-col justify-between rounded-xl border p-4 transition-shadow ${display.accentBorder} ${
                    isRecommended ? "ring-1 ring-[#9a3412]/35 shadow-sm" : ""
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${display.accentBadge}`}
                        >
                          <Sliders className="h-2.5 w-2.5" />
                          {display.label}
                        </span>
                        <h3 className="mt-2 text-sm font-semibold text-[#1c1917]">
                          {option.title}
                        </h3>
                        <p className="text-[11px] font-medium text-[#57534e]">
                          {display.subtitle}
                        </p>
                      </div>
                      {isRecommended ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#9a3412] px-2 py-0.5 text-[10px] font-semibold text-white">
                          <Sparkles className="h-2.5 w-2.5" />
                          Best Fit
                        </span>
                      ) : null}
                    </div>

                    <p className="mt-2.5 text-xs leading-relaxed text-[#57534e]">
                      {option.summary}
                    </p>

                    {/* Key Metrics */}
                    <dl className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5 text-[11px]">
                      <div>
                        <dt className="text-[#57534e]">Weekly Hours</dt>
                        <dd className="mt-0.5 font-semibold text-[#1c1917]">
                          {option.hoursSavedWeekly > 0
                            ? `${formatHours(option.hoursSavedWeekly)} saved`
                            : `${formatHours(option.hoursReallocatedWeekly)} shifted`}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#57534e]">Margin Impact</dt>
                        <dd className="mt-0.5 font-semibold text-[#0f766e]">
                          {formatDelta(option.projectedCutoffMarginDelta)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#57534e]">Nodes Scope</dt>
                        <dd className="mt-0.5 font-semibold text-[#1c1917]">
                          {option.nodesFocusedCount} focused ·{" "}
                          {option.nodesDeferredCount} deferred
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#57534e]">Daily Budget</dt>
                        <dd className="mt-0.5 font-semibold text-[#1c1917]">
                          {option.newDailyMinutesWeekday}m wd ·{" "}
                          {option.newDailyMinutesWeekend}m we
                        </dd>
                      </div>
                    </dl>

                    <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-[#57534e]">
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="h-3 w-3 text-[#9a3412]" />
                        Target: {option.targetDate}
                      </span>
                      <span className="inline-flex items-center gap-1 font-medium text-[#1c1917]">
                        <Layers className="h-3 w-3 text-[#0f766e]" />
                        {option.preserveTargetDate
                          ? "Date kept"
                          : "Window shifted"}
                      </span>
                    </div>

                    {option.recommendedReason ? (
                      <p className="mt-2 rounded-md border border-[#e5dfd5]/80 bg-white/70 px-2.5 py-1.5 text-[11px] text-[#57534e]">
                        {option.recommendedReason}
                      </p>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleApplyPivot(option)}
                    className={`mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-60 ${display.buttonClass}`}
                  >
                    {isApplyingThis ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Applying Revision…
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Apply Revision
                      </>
                    )}
                  </button>
                </article>
              );
            })}
          </div>

          <div className="flex items-center justify-between border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              disabled={applyingStrategy !== null}
              onClick={() => setStep(1)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-3.5 py-2 text-xs font-medium text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917] disabled:opacity-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Fair Check-In
            </button>
            <button
              type="button"
              disabled={applyingStrategy !== null}
              onClick={onClose}
              className="rounded-lg border border-[#e5dfd5] bg-white px-3.5 py-2 text-xs font-medium text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917] disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
