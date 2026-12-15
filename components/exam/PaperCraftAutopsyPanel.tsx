"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Compass,
  Gauge,
  Loader2,
  Sparkles,
  Target,
  TrendingUp,
} from "lucide-react";
import type {
  CoachingSkillOutput,
  ConfidenceAccuracyMatrix,
  PaperCraftTelemetry,
  QuestionOriginBadge,
} from "@/types/study-studio-v6-7";

export interface PaperCraftAutopsyPanelProps {
  trackId?: string;
  session?: PaperCraftTelemetry | null;
  sessions?: PaperCraftTelemetry[];
  compact?: boolean;
  onStrategyGenerated?: (output: CoachingSkillOutput) => void;
}

interface TrackPaperCraftSummaryState {
  totalSessions: number;
  avgEvDeltaFiftyFifty: number;
  totalDangerousMisconceptions: number;
  totalBlankPenaltyLost: number;
  totalNegativeMarksLost: number;
  avgSecPerQ: number;
  examBenchmarkSecPerQ: number;
}

interface FetchedPaperCraftState {
  loadedTrackId: string | null;
  sessions: PaperCraftTelemetry[];
  summary: TrackPaperCraftSummaryState | null;
}

const ORIGIN_META: Array<{
  key: QuestionOriginBadge;
  label: string;
  className: string;
}> = [
  {
    key: "official_sample",
    label: "Official Sample",
    className: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  {
    key: "past_paper",
    label: "Past Paper",
    className: "border-sky-200 bg-sky-50 text-sky-800",
  },
  {
    key: "third_party",
    label: "Third-Party",
    className: "border-amber-200 bg-amber-50 text-amber-900",
  },
  {
    key: "ai_generated",
    label: "AI-Generated",
    className: "border-violet-200 bg-violet-50 text-violet-800",
  },
];

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}h ${remMins}m`;
  }
  if (mins > 0) {
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  }
  return `${s}s`;
}

function formatSignedMarks(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 0.005) return "0.00";
  const abs = Math.abs(val).toFixed(2);
  return val > 0 ? `+${abs}` : `-${abs}`;
}

function formatMarks(val: number): string {
  if (!Number.isFinite(val)) return "0.00";
  return Math.abs(val) < 0.005 ? "0.00" : val.toFixed(2);
}

function computeSafePassSplit(s: PaperCraftTelemetry): {
  pass1: number;
  pass2: number;
  pass3: number;
} {
  if (s.pass_split_pct) return s.pass_split_pct;
  const total = s.pass1_seconds + s.pass2_seconds + s.pass3_seconds;
  if (total <= 0) return { pass1: 0, pass2: 0, pass3: 0 };
  return {
    pass1: Math.round((s.pass1_seconds / total) * 10000) / 100,
    pass2: Math.round((s.pass2_seconds / total) * 10000) / 100,
    pass3: Math.round((s.pass3_seconds / total) * 10000) / 100,
  };
}

function computeSafeMatrix(s: PaperCraftTelemetry): ConfidenceAccuracyMatrix {
  if (s.matrix) return s.matrix;
  const buildTier = (total: number, correct: number) => {
    const t = Math.max(0, total);
    const c = Math.min(t, Math.max(0, correct));
    return {
      total: t,
      correct: c,
      incorrect: t - c,
      accuracyPct: t > 0 ? Math.round((c / t) * 10000) / 100 : 0,
    };
  };
  const sureShot = buildTier(s.sure_shot_count, s.sure_shot_correct);
  const fiftyFifty = buildTier(s.fifty_fifty_count, s.fifty_fifty_correct);
  const wildGuess = buildTier(s.wild_guess_count, s.wild_guess_correct);
  return {
    sureShot,
    fiftyFifty,
    wildGuess,
    blankCount: Math.max(0, s.blank_count),
    dangerousMisconceptionsCount: Math.max(
      s.dangerous_misconceptions_count,
      sureShot.incorrect
    ),
    evDeltaFiftyFifty: s.ev_delta_fifty_fifty,
    evDeltaWildGuess: 0,
    blankPenaltyMarksLost: s.blank_penalty_marks_lost,
    negativeMarksLost: s.negative_marks_lost,
    recoverableBlankMarks:
      s.blank_penalty_marks_lost > 0 ? s.blank_penalty_marks_lost : 0,
  };
}

function safeOriginBreakdown(
  s: PaperCraftTelemetry
): Record<QuestionOriginBadge, number> {
  return {
    official_sample: s.origin_breakdown?.official_sample ?? 0,
    past_paper: s.origin_breakdown?.past_paper ?? 0,
    third_party: s.origin_breakdown?.third_party ?? 0,
    ai_generated: s.origin_breakdown?.ai_generated ?? 0,
  };
}

async function extractError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    return data?.error || `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

export function PaperCraftAutopsyPanel({
  trackId,
  session,
  sessions,
  compact = false,
  onStrategyGenerated,
}: PaperCraftAutopsyPanelProps) {
  const shouldFetch =
    Boolean(trackId) && session === undefined && sessions === undefined;

  const [fetched, setFetched] = useState<FetchedPaperCraftState>({
    loadedTrackId: null,
    sessions: [],
    summary: null,
  });
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    null
  );

  const [strategyLoading, setStrategyLoading] = useState(false);
  const [strategyError, setStrategyError] = useState<string | null>(null);
  const [strategyOutput, setStrategyOutput] =
    useState<CoachingSkillOutput | null>(null);

  useEffect(() => {
    if (!shouldFetch || !trackId) return;
    const controller = new AbortController();

    fetch(`/api/tracks/${encodeURIComponent(trackId)}/paper-craft`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(
            await extractError(res, "Failed to load paper-craft telemetry")
          );
        }
        return res.json() as Promise<{
          sessions?: PaperCraftTelemetry[];
          summary?: TrackPaperCraftSummaryState;
        }>;
      })
      .then((payload) => {
        if (controller.signal.aborted) return;
        setFetched({
          loadedTrackId: trackId,
          sessions: payload.sessions ?? [],
          summary: payload.summary ?? null,
        });
        setFetchError(null);
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        if (controller.signal.aborted) return;
        setFetchError(
          err instanceof Error
            ? err.message
            : "Could not load Paper-Craft telemetry."
        );
      });

    return () => controller.abort();
  }, [shouldFetch, trackId]);

  const resolvedSessions = useMemo(() => {
    if (sessions !== undefined) {
      if (sessions.length > 0) return sessions;
      return session ? [session] : [];
    }
    if (session !== undefined) {
      return session ? [session] : [];
    }
    return fetched.sessions;
  }, [sessions, session, fetched.sessions]);

  const activeSession = useMemo(() => {
    if (resolvedSessions.length === 0) return null;
    if (selectedSessionId) {
      const found = resolvedSessions.find((s) => s.id === selectedSessionId);
      if (found) return found;
    }
    return resolvedSessions[0];
  }, [resolvedSessions, selectedSessionId]);

  const isLoading =
    shouldFetch && fetched.loadedTrackId !== trackId && !fetchError;

  async function handleGenerateStrategy() {
    if (!trackId) return;
    setStrategyLoading(true);
    setStrategyError(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/skills/paper-craft-strategist/run`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            triggerEvent: "paper_craft_autopsy",
            contextOverrides: activeSession
              ? { paperCraftSessionId: activeSession.id }
              : undefined,
          }),
        }
      );
      if (!res.ok) {
        throw new Error(
          await extractError(res, "Failed to generate next-mock strategy")
        );
      }
      const payload = (await res.json()) as {
        output?: CoachingSkillOutput;
        run?: { output?: CoachingSkillOutput };
      };
      const out = payload.output ?? payload.run?.output ?? null;
      if (!out) {
        throw new Error("Coaching skill returned no strategy output.");
      }
      setStrategyOutput(out);
      onStrategyGenerated?.(out);
    } catch (err) {
      setStrategyError(
        err instanceof Error
          ? err.message
          : "Could not generate next-mock strategy."
      );
    } finally {
      setStrategyLoading(false);
    }
  }

  if (isLoading) {
    return (
      <section
        aria-label="Paper-Craft Execution Autopsy"
        className="rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] p-5 text-[#1c1917]"
      >
        <div className="flex items-center gap-2 text-sm text-[#57534e]">
          <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
          Loading Paper-Craft execution telemetry...
        </div>
      </section>
    );
  }

  if (fetchError && !activeSession) {
    return (
      <section
        aria-label="Paper-Craft Execution Autopsy"
        className="rounded-2xl border border-rose-200 bg-[#faf8f5] p-5 text-[#1c1917]"
      >
        <div className="flex items-start gap-2.5 text-sm text-rose-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
          <div>
            <p className="font-semibold">Paper-Craft telemetry unavailable</p>
            <p className="mt-0.5 text-xs text-rose-800">{fetchError}</p>
          </div>
        </div>
      </section>
    );
  }

  if (!activeSession) {
    return (
      <section
        aria-label="Paper-Craft Execution Autopsy"
        className="rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] p-5 text-[#1c1917]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              Paper-Craft Autopsy
            </span>
            <h3 className="mt-1 font-serif text-base font-semibold text-[#1c1917]">
              No mock execution telemetry recorded yet
            </h3>
            <p className="mt-1 text-xs text-[#57534e]">
              Complete a timed mock or log a Pass 1/2/3 session to inspect your
              50-50 EV ROI, Dangerous Misconceptions, and pacing splits.
            </p>
          </div>
          {trackId && (
            <button
              type="button"
              disabled={strategyLoading}
              onClick={() => void handleGenerateStrategy()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#9a3412] px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {strategyLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Generate Next-Mock Strategy
            </button>
          )}
        </div>
        {strategyError && (
          <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {strategyError}
          </p>
        )}
        {strategyOutput && (
          <StrategyOutputCard output={strategyOutput} compact={compact} />
        )}
      </section>
    );
  }

  const matrix = computeSafeMatrix(activeSession);
  const passSplit = computeSafePassSplit(activeSession);
  const origins = safeOriginBreakdown(activeSession);
  const totalPassSeconds =
    activeSession.pass1_seconds +
    activeSession.pass2_seconds +
    activeSession.pass3_seconds;
  const totalOriginItems =
    origins.official_sample +
    origins.past_paper +
    origins.third_party +
    origins.ai_generated;

  const totalWrong =
    matrix.sureShot.incorrect +
    matrix.fiftyFifty.incorrect +
    matrix.wildGuess.incorrect;

  const isOnPace =
    activeSession.avg_sec_per_q > 0 &&
    activeSession.avg_sec_per_q <= activeSession.exam_benchmark_sec_per_q;
  const isSlowLag =
    activeSession.avg_sec_per_q >
    activeSession.exam_benchmark_sec_per_q * 1.15;

  const paceBadgeClass =
    activeSession.avg_sec_per_q <= 0
      ? "border-stone-200 bg-white text-[#57534e]"
      : isOnPace
        ? "border-teal-200 bg-teal-50 text-[#0f766e]"
        : isSlowLag
          ? "border-rose-300 bg-rose-50 text-rose-900"
          : "border-amber-200 bg-amber-50 text-amber-900";

  const evBadgeClass =
    matrix.evDeltaFiftyFifty > 0
      ? "border-teal-200 bg-teal-50 text-[#0f766e]"
      : matrix.evDeltaFiftyFifty < 0
        ? "border-rose-300 bg-rose-50 text-[#9a3412]"
        : "border-[#e5dfd5] bg-white text-[#1c1917]";

  const advisories = activeSession.advisories ?? [];

  return (
    <section
      aria-label="Paper-Craft Execution Autopsy"
      className={`rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917] ${
        compact ? "p-3.5 space-y-3" : "p-5 space-y-4"
      }`}
    >
      {/* Header & Strategy CTA */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              Paper-Craft Autopsy
            </span>
            {activeSession.stage_title && (
              <span className="rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#57534e]">
                {activeSession.stage_title}
              </span>
            )}
            {fetched.summary && fetched.summary.totalSessions > 1 && (
              <span className="rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#57534e]">
                {fetched.summary.totalSessions} sessions logged
              </span>
            )}
          </div>
          <h3
            className={`mt-1 font-serif font-semibold text-[#1c1917] ${
              compact ? "text-base" : "text-lg"
            }`}
          >
            Attempt Calibration &amp; Expected Value Ledger
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {resolvedSessions.length > 1 && (
            <select
              aria-label="Select paper-craft session"
              value={activeSession.id}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              className="rounded-xl border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            >
              {resolvedSessions.map((s, idx) => (
                <option key={s.id} value={s.id}>
                  Session #{resolvedSessions.length - idx} ·{" "}
                  {s.created_at.slice(0, 10)} (
                  {formatSignedMarks(s.ev_delta_fifty_fifty)} 50-50)
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            disabled={!trackId || strategyLoading}
            onClick={() => void handleGenerateStrategy()}
            title={
              trackId
                ? "Run Paper-Craft Strategist skill"
                : "Track context required to generate strategy"
            }
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#9a3412] px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#7c2d12] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {strategyLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Generate Next-Mock Strategy
          </button>
        </div>
      </div>

      {/* Pass 1 / Pass 2 / Pass 3 Pacing Split Bar & Pace Badge */}
      <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
            <Clock className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Pass 1 / Pass 2 / Pass 3 Pacing Split
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${paceBadgeClass}`}
          >
            <Gauge className="h-3 w-3" aria-hidden="true" />
            {activeSession.avg_sec_per_q > 0
              ? `${activeSession.avg_sec_per_q}s/Q vs ${activeSession.exam_benchmark_sec_per_q}s/Q benchmark`
              : `Benchmark ${activeSession.exam_benchmark_sec_per_q}s/Q`}
          </span>
        </div>

        <div
          className="flex h-3 w-full overflow-hidden rounded-full bg-[#f3efe8]"
          role="img"
          aria-label={`Pass split: Pass 1 ${passSplit.pass1}%, Pass 2 ${passSplit.pass2}%, Pass 3 ${passSplit.pass3}%`}
        >
          {totalPassSeconds > 0 ? (
            <>
              <div
                style={{ width: `${Math.max(0, passSplit.pass1)}%` }}
                className="bg-[#0f766e] transition-all"
                title={`Pass 1 (Sure-Shots): ${passSplit.pass1}%`}
              />
              <div
                style={{ width: `${Math.max(0, passSplit.pass2)}%` }}
                className="bg-amber-600 transition-all"
                title={`Pass 2 (50-50): ${passSplit.pass2}%`}
              />
              <div
                style={{ width: `${Math.max(0, passSplit.pass3)}%` }}
                className="bg-[#9a3412] transition-all"
                title={`Pass 3 (Sweeps): ${passSplit.pass3}%`}
              />
            </>
          ) : (
            <div className="h-full w-full bg-stone-200" />
          )}
        </div>

        <div className="grid grid-cols-3 gap-2 text-[11px]">
          <div className="flex items-center gap-1.5 text-[#1c1917]">
            <span className="h-2.5 w-2.5 rounded-full bg-[#0f766e]" />
            <span className="font-semibold">Pass 1:</span>
            <span className="text-[#57534e]">
              {passSplit.pass1}% ({formatDuration(activeSession.pass1_seconds)})
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[#1c1917]">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-600" />
            <span className="font-semibold">Pass 2:</span>
            <span className="text-[#57534e]">
              {passSplit.pass2}% ({formatDuration(activeSession.pass2_seconds)})
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[#1c1917]">
            <span className="h-2.5 w-2.5 rounded-full bg-[#9a3412]" />
            <span className="font-semibold">Pass 3:</span>
            <span className="text-[#57534e]">
              {passSplit.pass3}% ({formatDuration(activeSession.pass3_seconds)})
            </span>
          </div>
        </div>
      </div>

      {/* EV Impact & Penalty Ledger */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className={`rounded-xl border p-3 ${evBadgeClass}`}>
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-semibold uppercase tracking-wide">
              50-50 EV Net Impact
            </span>
            <TrendingUp className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
          </div>
          <p className="mt-1 font-serif text-xl font-bold">
            {formatSignedMarks(matrix.evDeltaFiftyFifty)}
          </p>
          <p className="mt-0.5 text-[11px] opacity-85">
            {matrix.fiftyFifty.total > 0
              ? `${matrix.fiftyFifty.correct}/${matrix.fiftyFifty.total} hit (${matrix.fiftyFifty.accuracyPct}%) · Wild EV ${formatSignedMarks(matrix.evDeltaWildGuess)}`
              : "No 50-50 attempts logged"}
          </p>
        </div>

        <div
          className={`rounded-xl border p-3 ${
            matrix.blankPenaltyMarksLost > 0
              ? "border-orange-300 bg-[#fff7ed] text-[#9a3412]"
              : "border-[#e5dfd5] bg-white text-[#1c1917]"
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-semibold uppercase tracking-wide">
              Blank Penalty Lost
            </span>
            <AlertTriangle
              className="h-3.5 w-3.5 opacity-80"
              aria-hidden="true"
            />
          </div>
          <p className="mt-1 font-serif text-xl font-bold">
            {matrix.blankPenaltyMarksLost > 0
              ? `-${formatMarks(matrix.blankPenaltyMarksLost)}`
              : "0.00"}
          </p>
          <p className="mt-0.5 text-[11px] opacity-85">
            {matrix.blankCount} blank{matrix.blankCount === 1 ? "" : "s"}
            {matrix.recoverableBlankMarks > 0
              ? ` · +${formatMarks(matrix.recoverableBlankMarks)} recoverable`
              : " · Zero blank penalty"}
          </p>
        </div>

        <div
          className={`rounded-xl border p-3 ${
            matrix.negativeMarksLost > 0
              ? "border-rose-200 bg-rose-50/70 text-rose-900"
              : "border-[#e5dfd5] bg-white text-[#1c1917]"
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-semibold uppercase tracking-wide">
              Negative Marks Lost
            </span>
            <AlertOctagon
              className="h-3.5 w-3.5 opacity-80"
              aria-hidden="true"
            />
          </div>
          <p className="mt-1 font-serif text-xl font-bold">
            {matrix.negativeMarksLost > 0
              ? `-${formatMarks(matrix.negativeMarksLost)}`
              : "0.00"}
          </p>
          <p className="mt-0.5 text-[11px] opacity-85">
            {totalWrong} incorrect attempt{totalWrong === 1 ? "" : "s"} across
            all tiers
          </p>
        </div>
      </div>

      {/* 2x2 Confidence vs. Accuracy Grid */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
            <Target className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            2×2 Confidence vs. Accuracy Matrix
          </h4>
          {matrix.dangerousMisconceptionsCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-100 px-2.5 py-0.5 text-[11px] font-semibold text-rose-900">
              <AlertOctagon className="h-3 w-3 text-[#9a3412]" />
              {matrix.dangerousMisconceptionsCount} Dangerous Misconception
              {matrix.dangerousMisconceptionsCount === 1 ? "" : "s"}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-[#0f766e]">
              <CheckCircle2 className="h-3 w-3" />0 Dangerous Misconceptions
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {/* Quadrant 1: Sure-Shot (highlights Dangerous Misconceptions) */}
          <div
            className={`rounded-xl border p-3 ${
              matrix.dangerousMisconceptionsCount > 0
                ? "border-rose-300 bg-rose-50/80"
                : "border-teal-200 bg-white"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#1c1917]">
                Sure-Shot (High Confidence)
              </span>
              <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                {matrix.sureShot.accuracyPct}% acc
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-teal-200 bg-teal-50/70 px-2.5 py-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wide text-[#0f766e]">
                  Correct Banked
                </p>
                <p className="font-semibold text-[#0f766e]">
                  {matrix.sureShot.correct}
                </p>
              </div>
              <div
                className={`rounded-lg border px-2.5 py-1.5 ${
                  matrix.dangerousMisconceptionsCount > 0
                    ? "border-rose-400 bg-rose-100 text-[#9a3412]"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                }`}
              >
                <p className="text-[10px] font-semibold uppercase tracking-wide">
                  Dangerous Misconceptions
                </p>
                <p className="font-bold">
                  {matrix.dangerousMisconceptionsCount}
                </p>
              </div>
            </div>
          </div>

          {/* Quadrant 2: 50-50 */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#1c1917]">
                50-50 Elimination
              </span>
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                {matrix.fiftyFifty.accuracyPct}% acc
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wide text-[#57534e]">
                  Correct
                </p>
                <p className="font-semibold text-[#0f766e]">
                  {matrix.fiftyFifty.correct}
                </p>
              </div>
              <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wide text-[#57534e]">
                  Incorrect
                </p>
                <p className="font-semibold text-[#9a3412]">
                  {matrix.fiftyFifty.incorrect}
                </p>
              </div>
            </div>
          </div>

          {/* Quadrant 3: Wild Guess */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#1c1917]">
                Wild Guess (Low Confidence)
              </span>
              <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-semibold text-[#57534e]">
                EV {formatSignedMarks(matrix.evDeltaWildGuess)}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wide text-[#57534e]">
                  Correct
                </p>
                <p className="font-semibold text-[#0f766e]">
                  {matrix.wildGuess.correct}
                </p>
              </div>
              <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wide text-[#57534e]">
                  Incorrect
                </p>
                <p className="font-semibold text-[#9a3412]">
                  {matrix.wildGuess.incorrect}
                </p>
              </div>
            </div>
          </div>

          {/* Quadrant 4: Blanks */}
          <div
            className={`rounded-xl border p-3 ${
              matrix.blankPenaltyMarksLost > 0
                ? "border-orange-300 bg-[#fff7ed]"
                : "border-[#e5dfd5] bg-white"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#1c1917]">
                Blanks (Unanswered)
              </span>
              <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#57534e]">
                {matrix.blankCount} items
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wide text-[#57534e]">
                  Penalty Lost
                </p>
                <p className="font-semibold text-[#9a3412]">
                  {matrix.blankPenaltyMarksLost > 0
                    ? `-${formatMarks(matrix.blankPenaltyMarksLost)}`
                    : "0.00"}
                </p>
              </div>
              <div className="rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wide text-[#57534e]">
                  Recoverable
                </p>
                <p className="font-semibold text-[#0f766e]">
                  +{formatMarks(matrix.recoverableBlankMarks)}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Question Origin Breakdown */}
      <div className="rounded-xl border border-[#e5dfd5] bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#1c1917]">
            Question Origin Breakdown
          </span>
          <span className="text-[11px] text-[#57534e]">
            {totalOriginItems > 0
              ? `${totalOriginItems} tagged questions`
              : "Origin tags aggregated from response items"}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {ORIGIN_META.map((item) => {
            const count = origins[item.key];
            return (
              <span
                key={item.key}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${item.className}`}
              >
                <span>{item.label}</span>
                <span className="rounded-full bg-white/80 px-1.5 py-0.2 font-semibold">
                  {count}
                </span>
              </span>
            );
          })}
        </div>
      </div>

      {/* Deterministic Advisories */}
      {!compact && advisories.length > 0 && (
        <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
            Calibration Advisories
          </p>
          <ul className="space-y-1 text-xs text-[#1c1917]">
            {advisories.map((tip, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <ArrowRight className="mt-0.5 h-3 w-3 shrink-0 text-[#9a3412]" />
                <span>{tip}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {strategyError && (
        <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {strategyError}
        </p>
      )}

      {strategyOutput && (
        <StrategyOutputCard output={strategyOutput} compact={compact} />
      )}
    </section>
  );
}

function StrategyOutputCard({
  output,
  compact,
}: {
  output: CoachingSkillOutput;
  compact: boolean;
}) {
  return (
    <div className="rounded-xl border border-[#0f766e]/30 bg-white p-3.5 space-y-2.5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#0f766e]">
          <Sparkles className="h-3.5 w-3.5" />
          {output.skillName || "Paper-Craft Strategist"}
        </span>
        <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
          {output.mode === "ai_enriched"
            ? `AI (${output.modelUsed})`
            : "Deterministic"}
        </span>
      </div>

      <div>
        <h4 className="font-serif text-sm font-semibold text-[#1c1917]">
          {output.headline}
        </h4>
        <p className="mt-1 text-xs leading-relaxed text-[#57534e]">
          {output.summary}
        </p>
      </div>

      {output.recommendations.length > 0 && (
        <div className="space-y-1.5">
          {(compact
            ? output.recommendations.slice(0, 2)
            : output.recommendations
          ).map((rec, idx) => (
            <div
              key={`${rec.title}-${idx}`}
              className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-semibold text-[#1c1917]">
                  {rec.title}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                    rec.priority === "high"
                      ? "bg-[#9a3412]/10 text-[#9a3412]"
                      : rec.priority === "medium"
                        ? "bg-amber-100 text-amber-900"
                        : "bg-stone-200 text-[#57534e]"
                  }`}
                >
                  {rec.priority}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-[#57534e]">{rec.rationale}</p>
            </div>
          ))}
        </div>
      )}

      {!compact && output.nextSteps.length > 0 && (
        <ul className="space-y-1 border-t border-[#e5dfd5] pt-2 text-[11px] text-[#1c1917]">
          {output.nextSteps.map((step, i) => (
            <li key={i} className="flex items-start gap-1.5">
              <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-[#0f766e]" />
              <span>{step}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
