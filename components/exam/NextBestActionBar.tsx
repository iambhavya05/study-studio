"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flame,
  GitBranch,
  Lock,
  PauseCircle,
  RefreshCw,
  Sparkles,
  Trophy,
  Zap,
} from "lucide-react";
import type {
  DeadlineMode,
  LeisureChallengeSuggestion,
  NextBestAction,
  NextBestActionItem,
} from "@/lib/exam/types";
import type {
  CriticalRiskItem,
  DeadlineMode as Phase66DeadlineMode,
  EffortBucket,
} from "@/types/study-studio-v6-6";
import type { LeisureChallengeOffer } from "@/types/study-studio-v6-7";
import { LeisureChallengeCard } from "./LeisureChallengeCard";

export interface Phase66NextActionContext {
  trackId: string;
  activePhaseTitle?: string | null;
  deadlineMode?: Phase66DeadlineMode;
  daysRemaining?: number | null;
  dailyTargetMinutes?: number;
  todayActiveMinutes?: number;
  topRoiBlock?: {
    blockId?: string;
    title: string;
    effortBucket: EffortBucket;
    plannedMinutes: number;
    nodeId?: string | null;
    expectedMarksGain?: number | null;
    roiScore?: number | null;
  } | null;
  highestRisk?: CriticalRiskItem | null;
  leisureOffer?: LeisureChallengeOffer | null;
  onLaunchLeisureOffer?: (offer: LeisureChallengeOffer) => void;
  onLaunchBlock?: (
    blockId: string | undefined,
    nodeId: string | null,
    effortBucket: EffortBucket
  ) => void;
}

export interface NextBestActionBarProps {
  plan?: NextBestAction | null;
  phase66Context?: Phase66NextActionContext | null;
  loading?: boolean;
  activeSessionSeconds?: number;
  isPaused?: boolean;
  pauseReason?: "hidden" | "idle" | null;
  onExecuteAction?: (item: NextBestActionItem) => void;
  onLaunchLeisureChallenge?: (
    challenge: NonNullable<NextBestAction["leisure_challenge"]>
  ) => void;
  onRefresh?: () => void;
  variant?: "bar" | "pill";
  drawerOpen?: boolean;
  onDrawerOpenChange?: (open: boolean) => void;
}

const DEADLINE_MODE_STYLES: Record<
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
    className: "border-orange-200 bg-orange-50 text-[#9a3412]",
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

function formatTimerClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function getActionCtaLabel(item: NextBestActionItem): string {
  switch (item.recommended_activity) {
    case "test_out":
      return "Test Out Now";
    case "quick_drill":
      return "Start Quick Drill";
    case "remediate_prerequisite":
      return "Fix Prerequisite";
    case "revise_source":
      return "Revise Source";
    default:
      return "Start Session";
  }
}

function SessionTimerBadge({
  activeSessionSeconds,
  isPaused,
  pauseReason,
}: {
  activeSessionSeconds: number;
  isPaused: boolean;
  pauseReason: "hidden" | "idle" | null;
}) {
  return (
    <div
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
        isPaused
          ? "border-amber-200 bg-amber-50 text-amber-900"
          : "border-[#e5dfd5] bg-white text-[#1c1917]"
      }`}
      title={
        isPaused
          ? pauseReason === "idle"
            ? "Paused due to 90s inactivity"
            : "Paused while tab is hidden"
          : "Active study time tracked automatically"
      }
    >
      {isPaused ? (
        <PauseCircle
          className="h-3.5 w-3.5 shrink-0 text-amber-700"
          aria-hidden="true"
        />
      ) : (
        <span
          className="h-2 w-2 shrink-0 rounded-full bg-[#0f766e]"
          aria-hidden="true"
        />
      )}
      <Clock className="h-3 w-3 shrink-0 text-[#57534e]" aria-hidden="true" />
      <span className="font-mono font-semibold tabular-nums">
        {formatTimerClock(activeSessionSeconds)}
      </span>
      {isPaused && (
        <span className="text-[10px] font-medium">
          {pauseReason === "idle"
            ? "Idle"
            : pauseReason === "hidden"
              ? "Hidden"
              : "Paused"}
        </span>
      )}
    </div>
  );
}

function DailyProgressCard({
  activeMinutes,
  targetMinutes,
  progressPct,
  dailyGoalMet,
}: {
  activeMinutes: number;
  targetMinutes: number;
  progressPct: number;
  dailyGoalMet: boolean;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1">
      <div className="text-right">
        <div className="flex items-center gap-1 text-[11px] font-medium text-[#1c1917]">
          {dailyGoalMet ? (
            <CheckCircle2
              className="h-3.5 w-3.5 shrink-0 text-[#0f766e]"
              aria-hidden="true"
            />
          ) : null}
          <span className="font-mono whitespace-nowrap tabular-nums">
            {Math.round(activeMinutes)} / {Math.round(targetMinutes)} min
          </span>
        </div>
        <div
          className="mt-0.5 h-1 w-24 overflow-hidden rounded-full bg-[#f3efe9]"
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Daily target study minutes"
        >
          <div
            className="h-full rounded-full bg-[#0f766e] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>
    </div>
  );
}

function PrimaryActionCard({
  loading,
  primary,
  topBlock,
  highestRisk,
  onExecuteAction,
  onLaunchBlock,
}: {
  loading: boolean;
  primary: NextBestActionItem | null;
  topBlock: Phase66NextActionContext["topRoiBlock"] | null;
  highestRisk: CriticalRiskItem | null;
  onExecuteAction?: (item: NextBestActionItem) => void;
  onLaunchBlock?: Phase66NextActionContext["onLaunchBlock"];
}) {
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-[#e5dfd5] bg-white px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      {loading ? (
        <span className="text-xs text-[#57534e]">
          Calculating highest-ROI study step...
        </span>
      ) : primary ? (
        <>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
                Next Best Action
              </span>
              <span className="min-w-0 font-serif text-sm font-semibold text-[#1c1917] sm:text-[15px]">
                {primary.headline}
              </span>
              <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-[#57534e]">
                ~{primary.estimated_minutes}m ·{" "}
                {Math.round(primary.node.exam_weightage)}% wt
              </span>
            </div>

            {primary.rationale && (
              <p
                className="line-clamp-1 text-xs text-[#57534e]"
                title={primary.rationale}
              >
                {primary.rationale}
              </p>
            )}

            {(primary.prerequisite_node ||
              primary.priority_reason === "prerequisite_gap" ||
              (primary.dangerous_misconception_count ?? 0) > 0) && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {(primary.prerequisite_node ||
                  primary.priority_reason === "prerequisite_gap") && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-[#9a3412]">
                    <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>
                      Prereq First:{" "}
                      {primary.prerequisite_node?.title ?? primary.node.title}
                    </span>
                  </span>
                )}

                {(primary.dangerous_misconception_count ?? 0) > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-800">
                    <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>
                      {primary.dangerous_misconception_count} High-Conf Error
                      {(primary.dangerous_misconception_count ?? 0) > 1
                        ? "s"
                        : ""}
                    </span>
                  </span>
                )}
              </div>
            )}
          </div>

          {onExecuteAction && (
            <button
              type="button"
              onClick={() => onExecuteAction(primary)}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#9a3412] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
            >
              <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{getActionCtaLabel(primary)}</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </button>
          )}
        </>
      ) : topBlock ? (
        <>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
                Top Cut-Off ROI Action
              </span>
              <span className="min-w-0 font-serif text-sm font-semibold text-[#1c1917] sm:text-[15px]">
                {topBlock.title}
              </span>
              <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-[#57534e]">
                ~{topBlock.plannedMinutes}m · {topBlock.effortBucket}
                {typeof topBlock.expectedMarksGain === "number" &&
                topBlock.expectedMarksGain > 0
                  ? ` · +${topBlock.expectedMarksGain.toFixed(1)} est. marks`
                  : ""}
              </span>
            </div>

            {highestRisk && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span
                  title={highestRisk.title}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    highestRisk.severity === "critical"
                      ? "border-rose-200 bg-rose-50 text-rose-900"
                      : "border-amber-200 bg-amber-50 text-[#9a3412]"
                  }`}
                >
                  <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{highestRisk.title}</span>
                </span>
              </div>
            )}
          </div>

          {onLaunchBlock && (
            <button
              type="button"
              onClick={() =>
                onLaunchBlock(
                  topBlock.blockId,
                  topBlock.nodeId ?? null,
                  topBlock.effortBucket
                )
              }
              className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#9a3412] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
            >
              <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Launch Focus Block</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </button>
          )}
        </>
      ) : (
        <span className="text-xs text-[#57534e]">
          All scheduled competencies are up to date — pick any topic or run a mock.
        </span>
      )}
    </div>
  );
}

function LegacyLeisureGateCard({
  leisure,
  leisureUnlocked,
  remainingMinutes,
  targetMinutes,
  onLaunchLeisureChallenge,
}: {
  leisure: LeisureChallengeSuggestion;
  leisureUnlocked: boolean;
  remainingMinutes: number;
  targetMinutes: number;
  onLaunchLeisureChallenge?: (challenge: LeisureChallengeSuggestion) => void;
}) {
  return (
    <div
      className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${
        leisureUnlocked
          ? "border-teal-200 bg-teal-50/70 text-[#0f766e]"
          : "border-[#e5dfd5] bg-[#f3efe9]/70 text-[#57534e]"
      }`}
    >
      {leisureUnlocked ? (
        <>
          <Trophy className="h-3.5 w-3.5 shrink-0 text-[#0f766e]" aria-hidden="true" />
          <div className="min-w-0">
            <span className="font-semibold">
              Leisure Stretch Unlocked: {leisure.title}
            </span>
            <span className="ml-1.5 hidden text-[11px] opacity-85 sm:inline">
              — {leisure.description}
            </span>
          </div>
          {onLaunchLeisureChallenge && (
            <button
              type="button"
              onClick={() => onLaunchLeisureChallenge(leisure)}
              className="ml-1 shrink-0 whitespace-nowrap rounded-md bg-[#0f766e] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0d5f59]"
            >
              Launch Challenge
            </button>
          )}
        </>
      ) : (
        <>
          <Lock className="h-3.5 w-3.5 shrink-0 text-[#57534e]" aria-hidden="true" />
          <span>
            <strong className="font-medium text-[#1c1917]">
              Leisure Stretch Challenge Locked:
            </strong>{" "}
            {remainingMinutes > 0
              ? `${remainingMinutes}m left to hit today's ${targetMinutes}m goal`
              : leisure.description}
          </span>
        </>
      )}
    </div>
  );
}

function QueueItemsGrid({
  items,
  onExecuteAction,
}: {
  items: NextBestActionItem[];
  onExecuteAction?: (item: NextBestActionItem) => void;
}) {
  return (
    <div className="grid gap-2 pt-0.5 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <div
          key={`${item.rank}-${item.node.id}`}
          className="flex items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-white px-3 py-2"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#57534e]">
              <span>#{item.rank}</span>
              <span className="truncate text-[#1c1917]">{item.node.title}</span>
            </div>
            <p className="truncate text-[11px] text-[#57534e]">
              {item.headline} · ~{item.estimated_minutes}m
            </p>
          </div>
          <button
            type="button"
            onClick={() => onExecuteAction?.(item)}
            className="shrink-0 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#9a3412] hover:border-[#9a3412]/40 hover:bg-[#fff7ed]"
          >
            Go
          </button>
        </div>
      ))}
    </div>
  );
}

export function NextBestActionBar({
  plan = null,
  phase66Context = null,
  loading = false,
  activeSessionSeconds = 0,
  isPaused = false,
  pauseReason = null,
  onExecuteAction,
  onLaunchLeisureChallenge,
  onRefresh,
  variant = "bar",
  drawerOpen,
  onDrawerOpenChange,
}: NextBestActionBarProps) {
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [internalDrawerOpen, setInternalDrawerOpen] = useState(false);

  const drawerId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const trayRef = useRef<HTMLElement | null>(null);

  const isControlled = drawerOpen !== undefined;
  const isOpen = isControlled ? drawerOpen : internalDrawerOpen;

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setInternalDrawerOpen(nextOpen);
      }
      onDrawerOpenChange?.(nextOpen);
    },
    [isControlled, onDrawerOpenChange]
  );

  useEffect(() => {
    if (variant !== "pill" || !isOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        containerRef.current &&
        target instanceof Node &&
        !containerRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [variant, isOpen, setOpen]);

  // Position the anchored dropdown tray within viewport margins without setState-in-effect.
  const setTrayRef = useCallback((node: HTMLElement | null) => {
    trayRef.current = node;
    if (!node || typeof window === "undefined") return;

    const updatePosition = () => {
      const containerEl = containerRef.current;
      if (!containerEl) return;

      const viewportWidth = window.innerWidth;
      const margin = 16;
      const containerRect = containerEl.getBoundingClientRect();
      const trayWidth = Math.min(viewportWidth - margin * 2, 860);
      const triggerCenter = containerRect.left + containerRect.width / 2;
      const alignRight = triggerCenter > viewportWidth / 2;

      const preferredLeft = alignRight
        ? containerRect.right - trayWidth
        : containerRect.left;
      const maxViewportLeft = Math.max(
        margin,
        viewportWidth - trayWidth - margin
      );
      const clampedViewportLeft = Math.min(
        Math.max(margin, preferredLeft),
        maxViewportLeft
      );

      const relativeLeft = Math.round(clampedViewportLeft - containerRect.left);
      node.style.left = `${relativeLeft}px`;
      node.style.right = "auto";
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("resize", updatePosition);
    };
  }, []);

  const effectiveMode: DeadlineMode =
    plan?.deadline_mode ?? phase66Context?.deadlineMode ?? "normal";
  const deadlineMeta =
    DEADLINE_MODE_STYLES[effectiveMode] ?? DEADLINE_MODE_STYLES.normal;
  const effectiveDaysRemaining =
    plan?.days_remaining !== undefined
      ? plan.days_remaining
      : phase66Context?.daysRemaining ?? null;

  const targetMinutes =
    plan?.daily_target_minutes ?? phase66Context?.dailyTargetMinutes ?? 120;
  const activeMinutes =
    plan?.today_active_minutes ?? phase66Context?.todayActiveMinutes ?? 0;
  const progressPct =
    targetMinutes > 0
      ? Math.min(100, Math.round((activeMinutes / targetMinutes) * 100))
      : 0;
  const remainingMinutes = Math.max(0, Math.round(targetMinutes - activeMinutes));

  const primary = plan?.primary_action ?? null;
  const topBlock = phase66Context?.topRoiBlock ?? null;
  const highestRisk = phase66Context?.highestRisk ?? null;
  const phase67LeisureOffer = phase66Context?.leisureOffer ?? null;
  const leisure = plan?.leisure_challenge ?? null;
  const leisureUnlocked = Boolean(plan?.daily_goal_met && leisure?.unlocked);

  const handleExecuteAction = useCallback(
    (item: NextBestActionItem) => {
      onExecuteAction?.(item);
      if (variant === "pill") {
        setOpen(false);
      }
    },
    [onExecuteAction, variant, setOpen]
  );

  const handleLaunchLeisureChallenge = useCallback(
    (challenge: NonNullable<NextBestAction["leisure_challenge"]>) => {
      onLaunchLeisureChallenge?.(challenge);
      if (variant === "pill") {
        setOpen(false);
      }
    },
    [onLaunchLeisureChallenge, variant, setOpen]
  );

  const handleLaunchBlock = useCallback(
    (
      blockId: string | undefined,
      nodeId: string | null,
      effortBucket: EffortBucket
    ) => {
      phase66Context?.onLaunchBlock?.(blockId, nodeId, effortBucket);
      if (variant === "pill") {
        setOpen(false);
      }
    },
    [phase66Context, variant, setOpen]
  );

  const handleLaunchLeisureOffer = useCallback(
    (offer: LeisureChallengeOffer) => {
      phase66Context?.onLaunchLeisureOffer?.(offer);
      if (variant === "pill") {
        setOpen(false);
      }
    },
    [phase66Context, variant, setOpen]
  );

  if (variant === "pill") {
    const pillSegments: string[] = [deadlineMeta.label];
    if (effectiveDaysRemaining !== null && effectiveDaysRemaining !== undefined) {
      pillSegments.push(`${effectiveDaysRemaining}d`);
    }
    pillSegments.push(
      `${Math.round(activeMinutes)}/${Math.round(targetMinutes)}m`
    );
    if (plan && plan.queue.length > 0) {
      pillSegments.push(`Queue (${plan.queue.length})`);
    }
    const pillLabel = pillSegments.join(" · ");

    const hasReadyHighlight = Boolean(
      primary || topBlock || leisureUnlocked || phase67LeisureOffer?.unlocked
    );
    const calmRoiSummary =
      plan?.rebalanced_notice ||
      (plan?.daily_goal_met
        ? "Daily target met — optional stretch unlocked without backlog pressure."
        : remainingMinutes > 0
          ? `${remainingMinutes}m left to reach today's ${Math.round(targetMinutes)}m goal.`
          : "Daily study pace is balanced and on track.");

    return (
      <div ref={containerRef} className="relative inline-flex shrink-0">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen(!isOpen)}
          aria-expanded={isOpen}
          aria-controls={drawerId}
          title="Toggle Study Pulse drawer"
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] ${
            isOpen
              ? "border-[#9a3412] bg-[#fff7ed] text-[#1c1917]"
              : "border-[#d6cbbd] bg-[#faf8f5] text-[#1c1917] hover:border-[#9a3412]/50 hover:bg-[#f3efe9]"
          }`}
        >
          {hasReadyHighlight && (
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                leisureUnlocked || phase67LeisureOffer?.unlocked
                  ? "bg-[#0f766e]"
                  : "bg-[#9a3412]"
              } ${loading ? "animate-pulse" : ""}`}
              aria-hidden="true"
            />
          )}
          <span>
            <span className="sr-only">Study Pulse: </span>
            {pillLabel}
          </span>
          {isOpen ? (
            <ChevronUp
              className="h-3.5 w-3.5 shrink-0 text-[#57534e]"
              aria-hidden="true"
            />
          ) : (
            <ChevronDown
              className="h-3.5 w-3.5 shrink-0 text-[#57534e]"
              aria-hidden="true"
            />
          )}
        </button>

        {isOpen && (
          <section
            ref={setTrayRef}
            id={drawerId}
            aria-label="Study Pulse details"
            className="absolute top-full right-0 z-40 mt-2 w-[min(calc(100vw-2rem),860px)] max-h-[calc(100vh-110px)] overflow-y-auto rounded-2xl border border-[#d6cbbd] bg-[#faf8f5] p-3.5 text-[#1c1917] shadow-xl transition-[opacity,transform] duration-150 ease-out starting:opacity-0 starting:-translate-y-1 motion-reduce:transition-none sm:p-4"
          >
            <div className="space-y-3">
              {/* Header row: Mode, Phase, Session Timer, Daily Progress, Refresh */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${deadlineMeta.className}`}
                  >
                    <Flame className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>{deadlineMeta.label}</span>
                    {effectiveDaysRemaining !== null &&
                      effectiveDaysRemaining !== undefined && (
                        <span className="font-mono opacity-80">
                          · {effectiveDaysRemaining}d
                        </span>
                      )}
                  </span>

                  {phase66Context?.activePhaseTitle && (
                    <span className="inline-flex min-w-0 max-w-full items-center rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#57534e]">
                      <span className="truncate">
                        Phase: {phase66Context.activePhaseTitle}
                      </span>
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <SessionTimerBadge
                    activeSessionSeconds={activeSessionSeconds}
                    isPaused={isPaused}
                    pauseReason={pauseReason}
                  />

                  <DailyProgressCard
                    activeMinutes={activeMinutes}
                    targetMinutes={targetMinutes}
                    progressPct={progressPct}
                    dailyGoalMet={Boolean(plan?.daily_goal_met)}
                  />

                  {onRefresh && (
                    <button
                      type="button"
                      onClick={onRefresh}
                      aria-label="Refresh study plan"
                      title="Refresh Next Best Action"
                      className="shrink-0 rounded-lg border border-[#e5dfd5] bg-white p-1.5 text-[#57534e] transition-colors hover:border-[#d6cbbd] hover:text-[#1c1917]"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                      />
                    </button>
                  )}
                </div>
              </div>

              {/* NEXT BEST ACTION Card */}
              <PrimaryActionCard
                loading={loading}
                primary={primary}
                topBlock={topBlock}
                highestRisk={highestRisk}
                onExecuteAction={onExecuteAction ? handleExecuteAction : undefined}
                onLaunchBlock={
                  phase66Context?.onLaunchBlock ? handleLaunchBlock : undefined
                }
              />

              {/* Calm ROI + Leisure Stretch Challenge */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs text-[#57534e]">
                  <Sparkles
                    className="h-3.5 w-3.5 shrink-0 text-[#0f766e]"
                    aria-hidden="true"
                  />
                  <span>
                    <strong className="font-medium text-[#1c1917]">
                      Calm ROI:
                    </strong>{" "}
                    {calmRoiSummary}
                  </span>
                </div>

                {leisure && (
                  <LegacyLeisureGateCard
                    leisure={leisure}
                    leisureUnlocked={leisureUnlocked}
                    remainingMinutes={remainingMinutes}
                    targetMinutes={targetMinutes}
                    onLaunchLeisureChallenge={
                      onLaunchLeisureChallenge
                        ? handleLaunchLeisureChallenge
                        : undefined
                    }
                  />
                )}
              </div>

              {phase67LeisureOffer && (
                <LeisureChallengeCard
                  offer={phase67LeisureOffer}
                  onLaunchChallenge={
                    phase66Context?.onLaunchLeisureOffer
                      ? handleLaunchLeisureOffer
                      : undefined
                  }
                />
              )}

              {/* Queue (N) Section */}
              {plan && plan.queue.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#57534e]">
                    <span>Queue ({plan.queue.length})</span>
                  </div>
                  <QueueItemsGrid
                    items={plan.queue}
                    onExecuteAction={handleExecuteAction}
                  />
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    );
  }

  return (
    <section
      aria-label="Next Best Action and daily study pace"
      className="border-b border-[#e5dfd5] bg-[#faf8f5] px-4 py-2.5 text-[#1c1917] sm:px-5"
    >
      <div className="mx-auto max-w-[1600px] space-y-2">
        {/* Row 1 (Meta Bar): Phase & DeadlineMode pills + Active Timer, Daily Progress, Queue, Refresh */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${deadlineMeta.className}`}
            >
              <Flame className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{deadlineMeta.label}</span>
              {effectiveDaysRemaining !== null &&
                effectiveDaysRemaining !== undefined && (
                  <span className="font-mono opacity-80">
                    · {effectiveDaysRemaining}d
                  </span>
                )}
            </span>

            {phase66Context?.activePhaseTitle && (
              <span className="inline-flex min-w-0 max-w-full items-center rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#57534e]">
                <span className="truncate">
                  Phase: {phase66Context.activePhaseTitle}
                </span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {/* Live Active Time Tracker Indicator */}
            <SessionTimerBadge
              activeSessionSeconds={activeSessionSeconds}
              isPaused={isPaused}
              pauseReason={pauseReason}
            />

            {/* Calm Daily Target Progress */}
            <DailyProgressCard
              activeMinutes={activeMinutes}
              targetMinutes={targetMinutes}
              progressPct={progressPct}
              dailyGoalMet={Boolean(plan?.daily_goal_met)}
            />

            {plan && plan.queue.length > 0 && (
              <button
                type="button"
                onClick={() => setQueueExpanded((v) => !v)}
                aria-expanded={queueExpanded}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] transition-colors hover:border-[#d6cbbd] hover:text-[#1c1917]"
              >
                <span>Queue ({plan.queue.length})</span>
                {queueExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                )}
              </button>
            )}

            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                aria-label="Refresh study plan"
                title="Refresh Next Best Action"
                className="shrink-0 rounded-lg border border-[#e5dfd5] bg-white p-1.5 text-[#57534e] transition-colors hover:border-[#d6cbbd] hover:text-[#1c1917]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                />
              </button>
            )}
          </div>
        </div>

        {/* Row 2 (Primary Action Bar): Full-width action title + compact inline metadata + crisp single CTA */}
        <PrimaryActionCard
          loading={loading}
          primary={primary}
          topBlock={topBlock}
          highestRisk={highestRisk}
          onExecuteAction={onExecuteAction}
          onLaunchBlock={phase66Context?.onLaunchBlock}
        />

        {/* Calm Anti-Backlog Rebalance Notice & Legacy Leisure Challenge Gate */}
        {(plan?.rebalanced_notice || leisure) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {plan?.rebalanced_notice ? (
              <div className="flex items-center gap-1.5 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs text-[#57534e]">
                <Sparkles
                  className="h-3.5 w-3.5 shrink-0 text-[#0f766e]"
                  aria-hidden="true"
                />
                <span>{plan.rebalanced_notice}</span>
              </div>
            ) : (
              <div />
            )}

            {leisure && (
              <LegacyLeisureGateCard
                leisure={leisure}
                leisureUnlocked={leisureUnlocked}
                remainingMinutes={remainingMinutes}
                targetMinutes={targetMinutes}
                onLaunchLeisureChallenge={onLaunchLeisureChallenge}
              />
            )}
          </div>
        )}

        {/* Expandable Queue Drawer */}
        {queueExpanded && plan && plan.queue.length > 0 && (
          <QueueItemsGrid
            items={plan.queue}
            onExecuteAction={onExecuteAction}
          />
        )}

        {/* Phase 6.7 Leisure-Time Difficulty Gate Card (track-scoped) */}
        {phase67LeisureOffer && (
          <LeisureChallengeCard
            offer={phase67LeisureOffer}
            onLaunchChallenge={phase66Context?.onLaunchLeisureOffer}
          />
        )}
      </div>
    </section>
  );
}
