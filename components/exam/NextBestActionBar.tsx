"use client";

import { useState } from "react";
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
  NextBestAction,
  NextBestActionItem,
} from "@/lib/exam/types";

export interface NextBestActionBarProps {
  plan: NextBestAction | null;
  loading?: boolean;
  activeSessionSeconds?: number;
  isPaused?: boolean;
  pauseReason?: "hidden" | "idle" | null;
  onExecuteAction: (item: NextBestActionItem) => void;
  onLaunchLeisureChallenge?: (
    challenge: NonNullable<NextBestAction["leisure_challenge"]>
  ) => void;
  onRefresh?: () => void;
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

export function NextBestActionBar({
  plan,
  loading = false,
  activeSessionSeconds = 0,
  isPaused = false,
  pauseReason = null,
  onExecuteAction,
  onLaunchLeisureChallenge,
  onRefresh,
}: NextBestActionBarProps) {
  const [queueExpanded, setQueueExpanded] = useState(false);

  const deadlineMeta = plan
    ? DEADLINE_MODE_STYLES[plan.deadline_mode]
    : DEADLINE_MODE_STYLES.normal;

  const targetMinutes = plan?.daily_target_minutes ?? 90;
  const activeMinutes = plan?.today_active_minutes ?? 0;
  const progressPct =
    targetMinutes > 0
      ? Math.min(100, Math.round((activeMinutes / targetMinutes) * 100))
      : 0;
  const remainingMinutes = Math.max(0, Math.round(targetMinutes - activeMinutes));

  const primary = plan?.primary_action ?? null;
  const leisure = plan?.leisure_challenge ?? null;
  const leisureUnlocked = Boolean(plan?.daily_goal_met && leisure?.unlocked);

  return (
    <section
      aria-label="Next Best Action and daily study pace"
      className="border-b border-[#e5dfd5] bg-[#faf8f5] px-4 py-2.5 text-[#1c1917]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Left: Primary Next Best Action + Badges */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${deadlineMeta.className}`}
          >
            <Flame className="h-3 w-3" aria-hidden="true" />
            {deadlineMeta.label}
            {plan?.days_remaining !== null &&
              plan?.days_remaining !== undefined && (
                <span className="font-mono opacity-80">
                  · {plan.days_remaining}d
                </span>
              )}
          </span>

          {loading ? (
            <span className="text-xs text-[#57534e]">
              Calculating highest-ROI study step...
            </span>
          ) : primary ? (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
                    Next Best Action
                  </span>
                  <span className="truncate font-serif text-sm font-semibold text-[#1c1917]">
                    {primary.headline}
                  </span>
                  <span className="font-mono text-[11px] text-[#57534e]">
                    ~{primary.estimated_minutes}m · {Math.round(primary.node.exam_weightage)}% wt
                  </span>
                </div>
                <p className="truncate text-xs text-[#57534e]">
                  {primary.rationale}
                </p>
              </div>

              {(primary.prerequisite_node ||
                primary.priority_reason === "prerequisite_gap") && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-[#9a3412]">
                  <GitBranch className="h-3 w-3" aria-hidden="true" />
                  Prereq First:{" "}
                  {primary.prerequisite_node?.title ??
                    primary.node.title}
                </span>
              )}

              {(primary.dangerous_misconception_count ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-800">
                  <AlertCircle className="h-3 w-3" aria-hidden="true" />
                  {primary.dangerous_misconception_count} High-Conf Error
                  {(primary.dangerous_misconception_count ?? 0) > 1 ? "s" : ""}
                </span>
              )}

              <button
                type="button"
                onClick={() => onExecuteAction(primary)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
              >
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                {getActionCtaLabel(primary)}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <span className="text-xs text-[#57534e]">
              All scheduled competencies are up to date — pick any topic or run a mock.
            </span>
          )}
        </div>

        {/* Right: Active Timer, Daily Target Progress & Queue Toggle */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Live Active Time Tracker Indicator */}
          <div
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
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
              <PauseCircle className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
            ) : (
              <span className="h-2 w-2 rounded-full bg-[#0f766e]" aria-hidden="true" />
            )}
            <Clock className="h-3 w-3 text-[#57534e]" aria-hidden="true" />
            <span className="font-mono font-semibold">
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

          {/* Calm Daily Target Progress */}
          <div className="flex items-center gap-2 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1">
            <div className="text-right">
              <div className="flex items-center gap-1 text-[11px] font-medium text-[#1c1917]">
                {plan?.daily_goal_met ? (
                  <CheckCircle2
                    className="h-3.5 w-3.5 text-[#0f766e]"
                    aria-hidden="true"
                  />
                ) : null}
                <span className="font-mono">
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

          {plan && plan.queue.length > 0 && (
            <button
              type="button"
              onClick={() => setQueueExpanded((v) => !v)}
              aria-expanded={queueExpanded}
              className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] hover:text-[#1c1917]"
            >
              <span>Queue ({plan.queue.length})</span>
              {queueExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              aria-label="Refresh study plan"
              title="Refresh Next Best Action"
              className="rounded-lg border border-[#e5dfd5] bg-white p-1.5 text-[#57534e] hover:text-[#1c1917]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
          )}
        </div>
      </div>

      {/* Calm Anti-Backlog Rebalance Notice & Leisure Challenge Gate */}
      {(plan?.rebalanced_notice || leisure) && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#e5dfd5]/70 pt-2">
          {plan?.rebalanced_notice ? (
            <div className="flex items-center gap-1.5 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs text-[#57534e]">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#0f766e]" aria-hidden="true" />
              <span>{plan.rebalanced_notice}</span>
            </div>
          ) : (
            <div />
          )}

          {leisure && (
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
                      className="ml-1 shrink-0 rounded-md bg-[#0f766e] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0d5f59]"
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
          )}
        </div>
      )}

      {/* Expandable Queue Drawer */}
      {queueExpanded && plan && plan.queue.length > 0 && (
        <div className="mt-2.5 grid gap-2 border-t border-[#e5dfd5] pt-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {plan.queue.map((item) => (
            <div
              key={`${item.rank}-${item.node.id}`}
              className="flex items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-white px-3 py-2"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#57534e]">
                  <span>#{item.rank}</span>
                  <span className="truncate text-[#1c1917]">
                    {item.node.title}
                  </span>
                </div>
                <p className="truncate text-[11px] text-[#57534e]">
                  {item.headline} · ~{item.estimated_minutes}m
                </p>
              </div>
              <button
                type="button"
                onClick={() => onExecuteAction(item)}
                className="shrink-0 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#9a3412] hover:border-[#9a3412]/40 hover:bg-[#fff7ed]"
              >
                Go
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
