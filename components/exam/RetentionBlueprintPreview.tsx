"use client";

import {
  Calendar,
  Clock,
  Flag,
  Flame,
  Layers,
  Repeat,
  ShieldCheck,
  Snowflake,
  TrendingUp,
} from "lucide-react";
import type {
  HorizonTier,
  RetentionBlueprintPlan,
} from "@/types/study-studio-v6-5";

export interface RetentionBlueprintPreviewProps {
  plan: RetentionBlueprintPlan;
  prioritizedTopics?: Array<{ title: string; weight: number }>;
}

const HORIZON_TIER_META: Record<
  HorizonTier,
  { label: string; subtitle: string; badgeClass: string }
> = {
  short_sprint: {
    label: "Short Sprint",
    subtitle: "≤ 30d rapid triage, past-paper drills & red-sheet recall",
    badgeClass: "border-rose-200 bg-rose-50 text-[#9a3412]",
  },
  medium_cycle: {
    label: "Medium Cycle",
    subtitle: "31–150d foundation, intensive drills, mocks & 14d peak recall",
    badgeClass: "border-amber-200 bg-amber-50 text-[#9a3412]",
  },
  academic_year: {
    label: "Academic Year",
    subtitle: "Progressive Term 1/2, Unit Test, Half-Yearly & Pre-Board loops",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  long_term_multistage: {
    label: "Long-Term Multi-Stage",
    subtitle: "> 150d integrated foundation, writing, T-90d stage sprints & viva",
    badgeClass: "border-teal-300 bg-teal-50 text-[#0f766e]",
  },
};

const PHASE_BAR_COLORS = [
  "bg-[#0f766e]",
  "bg-[#9a3412]",
  "bg-[#0d9488]",
  "bg-[#c2410c]",
  "bg-[#115e59]",
  "bg-[#7c2d12]",
];

function formatAnchorTimestamp(anchorIsoNow: string, timezone: string): string {
  const parsedMs = Date.parse(anchorIsoNow);
  if (!Number.isFinite(parsedMs)) {
    return anchorIsoNow;
  }
  const dt = new Date(parsedMs);
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(dt);
  } catch {
    return dt.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }
}

function formatHourInterval(hours: number): string {
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return `${days}d`;
}

function getInclusiveDaySpan(startDate: string, endDate: string): number {
  const s = Date.parse(`${startDate}T00:00:00Z`);
  const e = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 1;
  return Math.max(1, Math.round((e - s) / 86_400_000) + 1);
}

export function RetentionBlueprintPreview({
  plan,
  prioritizedTopics = [],
}: RetentionBlueprintPreviewProps) {
  const tierMeta =
    HORIZON_TIER_META[plan.horizonTier] ?? HORIZON_TIER_META.medium_cycle;
  const formattedAnchor = formatAnchorTimestamp(
    plan.anchorIsoNow,
    plan.timezone
  );

  return (
    <section
      aria-label="Horizon-Adaptive Retention Blueprint Preview"
      className="space-y-4 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917] shadow-xs"
    >
      {/* Header strip */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
              <Flame className="h-3.5 w-3.5" aria-hidden="true" />
              Horizon-Adaptive Retention Engine
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${tierMeta.badgeClass}`}
            >
              {tierMeta.label}
              <span className="font-mono text-[10px] opacity-75">
                ({plan.horizonTier})
              </span>
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#d6cfc4] bg-white px-2.5 py-0.5 font-mono text-[11px] font-medium text-[#1c1917]">
              <Clock className="h-3 w-3 text-[#0f766e]" aria-hidden="true" />
              {plan.daysToNextMilestone}d to next milestone
            </span>
          </div>
          <p className="text-xs text-[#57534e]">{tierMeta.subtitle}</p>
        </div>

        <div className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-right text-[11px]">
          <div className="font-medium text-[#57534e]">
            Anchored ({plan.timezone})
          </div>
          <div className="font-mono font-semibold text-[#1c1917]">
            {formattedAnchor}
          </div>
          <div className="font-mono text-[10px] text-[#78716c]">
            {plan.anchorIsoNow}
          </div>
        </div>
      </div>

      {/* Key Retention Telemetry Cards */}
      <div className="grid gap-2.5 sm:grid-cols-3">
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <Snowflake className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            New-Syllabus Freeze Date
          </div>
          <p className="mt-1 font-mono text-sm font-semibold text-[#1c1917]">
            {plan.freezeDate}
          </p>
          <p className="mt-0.5 text-[11px] text-[#57534e]">
            Lock new topics here; pure recall &amp; mocks onward.
          </p>
        </div>

        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <Repeat className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Spaced Intervals
          </div>
          <p className="mt-1 font-mono text-sm font-semibold text-[#9a3412]">
            {plan.spacedIntervalsLabel}
          </p>
          {plan.spacedIntervalHours.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {plan.spacedIntervalHours.map((hrs, idx) => (
                <span
                  key={`${hrs}-${idx}`}
                  className="rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 font-mono text-[10px] text-[#57534e]"
                >
                  {formatHourInterval(hrs)} ({hrs}h)
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            Evaluation Cadence
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[#1c1917]">
            {plan.evaluationCadence}
          </p>
        </div>
      </div>

      {/* Contiguous Phased Roadmap Bars */}
      <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <Layers className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Contiguous Phased Roadmap ({plan.phases.length} phases)
          </div>
          {plan.phases.length > 0 && (
            <span className="font-mono text-[11px] text-[#57534e]">
              {plan.phases[0].startDate} →{" "}
              {plan.phases[plan.phases.length - 1].endDate}
            </span>
          )}
        </div>

        {/* Stacked proportional overview bar */}
        {plan.phases.length > 0 && (
          <div
            aria-label="Proportional phase split"
            className="mt-2.5 flex h-3 w-full overflow-hidden rounded-full bg-[#f0eae0]"
          >
            {plan.phases.map((phase, idx) => (
              <div
                key={`${phase.kind}-${idx}`}
                title={`${phase.title} (${phase.sharePercent}%)`}
                style={{ width: `${Math.max(4, phase.sharePercent)}%` }}
                className={`${
                  PHASE_BAR_COLORS[idx % PHASE_BAR_COLORS.length]
                } border-r border-white/60 last:border-r-0`}
              />
            ))}
          </div>
        )}

        <div className="mt-3 space-y-2">
          {plan.phases.map((phase, idx) => {
            const spanDays = getInclusiveDaySpan(phase.startDate, phase.endDate);
            const barColor = PHASE_BAR_COLORS[idx % PHASE_BAR_COLORS.length];
            return (
              <div
                key={`${phase.kind}-${phase.startDate}-${idx}`}
                className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1c1917] font-mono text-[10px] font-semibold text-white">
                      {idx + 1}
                    </span>
                    <span className="text-xs font-semibold text-[#1c1917]">
                      {phase.title}
                    </span>
                    <span className="rounded-full border border-[#d6cfc4] bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-[#9a3412]">
                      {phase.sharePercent}%
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px] text-[#57534e]">
                    <Calendar className="h-3 w-3 text-[#0f766e]" aria-hidden="true" />
                    <span>
                      {phase.startDate} → {phase.endDate}
                    </span>
                    <span className="text-[10px] text-[#78716c]">
                      ({spanDays}d)
                    </span>
                  </div>
                </div>

                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]">
                  <div
                    style={{ width: `${Math.min(100, Math.max(4, phase.sharePercent))}%` }}
                    className={`h-full rounded-full ${barColor}`}
                  />
                </div>

                <p className="mt-1.5 text-[11px] text-[#57534e]">
                  {phase.focusNote}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Milestone Readiness Targets */}
      {plan.milestoneReadinessTargets.length > 0 && (
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <Flag className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            Milestone Readiness Targets
          </div>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {plan.milestoneReadinessTargets.map((target, idx) => (
              <div
                key={`${target.milestoneTitle}-${target.date}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-md border border-[#f0eae0] bg-[#faf8f5] px-2.5 py-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-semibold text-[#1c1917]">
                    {target.milestoneTitle}
                  </p>
                  <p className="font-mono text-[11px] text-[#57534e]">
                    {target.date}
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#0f766e]">
                  {target.nodeCount} units
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Optional Past-Paper Prioritized Topics */}
      {prioritizedTopics.length > 0 && (
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <TrendingUp className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Prioritized High-Yield Topics (PYQ Weighted)
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {prioritizedTopics.slice(0, 10).map((topic, idx) => (
              <span
                key={`${topic.title}-${idx}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-xs text-[#1c1917]"
              >
                <span className="font-medium">{topic.title}</span>
                <span className="rounded-full bg-[#9a3412]/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#9a3412]">
                  w:{topic.weight}
                </span>
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
