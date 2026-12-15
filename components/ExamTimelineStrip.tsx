"use client";

import { useSyncExternalStore } from "react";
import { Calendar, CheckCircle2, Clock, Flag, ShieldCheck } from "lucide-react";

const emptySubscribe = () => () => {};
import type {
  GateRules,
  MilestoneBadgeType,
  StageKind,
  TimerMode,
  TrackMilestone,
} from "@/types/study-studio-v6";

export interface TimelineStageItem {
  id?: string;
  title: string;
  stage_kind: StageKind;
  stage_date: string | null;
  duration_minutes: number | null;
  timer_mode: TimerMode;
  gate_rules_json?: string;
  gate_rules?: GateRules;
}

export interface ExamTimelineStripProps {
  stages: TimelineStageItem[];
  milestones?: Array<
    Pick<
      TrackMilestone,
      "title" | "event_date" | "date_end" | "badge_type" | "is_completed"
    > & { id?: string }
  >;
  targetDate?: string | null;
  selectedStageId?: string | null;
  onSelectStage?: (stageKey: string) => void;
  compact?: boolean;
}

const STAGE_KIND_LABELS: Record<StageKind, string> = {
  objective: "Objective",
  subjective: "Subjective",
  hybrid: "Hybrid",
  adaptive: "Adaptive",
  language_multimodal: "Multimodal",
  oral_viva: "Oral / Viva",
  practical_training: "Practical",
};

const TIMER_MODE_LABELS: Record<TimerMode, string> = {
  combined: "Combined Timer",
  strict_sectional_lock: "Sectional Lock",
  per_module_adaptive: "Adaptive Modules",
  multi_day_periods: "Multi-Day",
  untimed_log: "Untimed Log",
};

const BADGE_CLASSES: Record<MilestoneBadgeType, string> = {
  official: "border-rose-200 bg-rose-50 text-rose-800",
  expected: "border-amber-200 bg-amber-50 text-[#9a3412]",
  milestone: "border-teal-200 bg-teal-50 text-[#0f766e]",
  deliverable: "border-sky-200 bg-sky-50 text-sky-800",
  personal: "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]",
};

function parseGateRules(stage: TimelineStageItem): GateRules {
  if (stage.gate_rules) return stage.gate_rules;
  if (!stage.gate_rules_json) return {};
  try {
    return JSON.parse(stage.gate_rules_json) as GateRules;
  } catch {
    return {};
  }
}

function getCountdownLabel(dateStr: string | null | undefined): {
  label: string;
  tone: "urgent" | "upcoming" | "past" | "tbd";
} {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    return { label: "Date TBD", tone: "tbd" };
  }
  const target = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  const now = new Date();
  const todayUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  const diffDays = Math.round((target.getTime() - todayUtc) / 86_400_000);
  if (diffDays === 0) return { label: "Today", tone: "urgent" };
  if (diffDays > 0 && diffDays <= 14) {
    return { label: `T-${diffDays}d`, tone: "urgent" };
  }
  if (diffDays > 14) return { label: `T-${diffDays}d`, tone: "upcoming" };
  return { label: `${Math.abs(diffDays)}d ago`, tone: "past" };
}

export function ExamTimelineStrip({
  stages,
  milestones = [],
  targetDate,
  selectedStageId,
  onSelectStage,
  compact = false,
}: ExamTimelineStripProps) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const targetCountdown = mounted ? getCountdownLabel(targetDate) : { label: targetDate || "Scheduled", tone: "upcoming" as const };

  return (
    <div className="space-y-3 rounded-xl border border-[#e5dfd5] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flag className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#1c1917]">
            Stage Pipeline &amp; Gate Progression
          </h2>
        </div>
        {targetDate && (
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[#57534e]">Target:</span>
            <span className="font-medium text-[#1c1917]">{targetDate}</span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                targetCountdown.tone === "urgent"
                  ? "border-amber-300 bg-amber-50 text-[#9a3412]"
                  : targetCountdown.tone === "upcoming"
                    ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
              }`}
            >
              {targetCountdown.label}
            </span>
          </div>
        )}
      </div>

      {stages.length === 0 ? (
        <p className="text-xs text-[#57534e]">
          No assessment stages configured yet.
        </p>
      ) : (
        <div className="flex flex-col gap-2 md:flex-row md:items-stretch md:overflow-x-auto md:pb-1">
          {stages.map((stage, idx) => {
            const stageKey = stage.id ?? String(idx);
            const isSelected = selectedStageId
              ? selectedStageId === stageKey
              : idx === 0;
            const gate = parseGateRules(stage);
            const cd = mounted ? getCountdownLabel(stage.stage_date) : { label: stage.stage_date || "Scheduled", tone: "upcoming" as const };

            const content = (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                        isSelected
                          ? "bg-[#9a3412] text-white"
                          : "bg-[#f3efe9] text-[#1c1917]"
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <span className="text-xs font-semibold text-[#1c1917] line-clamp-1">
                      {stage.title}
                    </span>
                  </div>
                  <span className="shrink-0 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 text-[10px] font-medium text-[#57534e]">
                    {cd.label}
                  </span>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span className="rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 font-medium text-[#1c1917]">
                    {STAGE_KIND_LABELS[stage.stage_kind] || stage.stage_kind}
                  </span>
                  <span className="rounded border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[#57534e]">
                    {TIMER_MODE_LABELS[stage.timer_mode] || stage.timer_mode}
                  </span>
                  {stage.duration_minutes ? (
                    <span className="inline-flex items-center gap-0.5 text-[#57534e]">
                      <Clock className="h-2.5 w-2.5" aria-hidden="true" />
                      {stage.duration_minutes}m
                    </span>
                  ) : null}
                </div>

                {!compact && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#f3efe9] pt-2 text-[10px] text-[#57534e]">
                    <span className="inline-flex items-center gap-1">
                      <ShieldCheck
                        className="h-3 w-3 text-[#0f766e]"
                        aria-hidden="true"
                      />
                      {gate.counts_toward_merit === false
                        ? "Qualifying Gate"
                        : "Counts to Merit"}
                    </span>
                    {typeof gate.qualifying_min_percent === "number" && (
                      <span className="rounded bg-teal-50 px-1.5 py-0.5 font-medium text-[#0f766e]">
                        Min {gate.qualifying_min_percent}%
                      </span>
                    )}
                    {typeof gate.shortlist_ratio === "number" && (
                      <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-[#9a3412]">
                        {gate.shortlist_ratio > 0 && gate.shortlist_ratio < 1
                          ? `Top ${Math.round(gate.shortlist_ratio * 100)}% (1:${Math.max(1, Math.round(1 / gate.shortlist_ratio))} Shortlist)`
                          : `${gate.shortlist_ratio}x shortlist`}
                      </span>
                    )}
                    {typeof gate.exemption_threshold === "number" && (
                      <span className="rounded bg-sky-50 px-1.5 py-0.5 font-medium text-sky-800">
                        Exempt ≥{gate.exemption_threshold}
                      </span>
                    )}
                  </div>
                )}
              </>
            );

            return (
              <div
                key={stageKey}
                className="flex items-center gap-2 md:min-w-[220px] md:flex-1"
              >
                {onSelectStage ? (
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectStage(stageKey)}
                    className={`flex h-full w-full flex-col justify-between rounded-xl border p-3 text-left transition-colors ${
                      isSelected
                        ? "border-[#9a3412] bg-[#fff7ed]/60 ring-1 ring-[#9a3412]/30"
                        : "border-[#e5dfd5] bg-white hover:border-[#d6cbbd] hover:bg-[#faf8f5]"
                    }`}
                  >
                    {content}
                  </button>
                ) : (
                  <div
                    className={`flex h-full w-full flex-col justify-between rounded-xl border p-3 ${
                      isSelected
                        ? "border-[#9a3412] bg-[#fff7ed]/40"
                        : "border-[#e5dfd5] bg-white"
                    }`}
                  >
                    {content}
                  </div>
                )}
                {idx < stages.length - 1 && (
                  <span
                    aria-hidden="true"
                    className="hidden text-xs font-bold text-[#a8a29e] md:inline"
                  >
                    →
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {milestones.length > 0 && !compact && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[#f3efe9] pt-2.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#57534e]">
            <Calendar className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
            Milestones:
          </span>
          {milestones.slice(0, 6).map((m, idx) => (
            <span
              key={m.id ?? `${m.title}-${idx}`}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] ${
                m.is_completed
                  ? "border-teal-200 bg-teal-50/70 text-[#0f766e] line-through"
                  : BADGE_CLASSES[m.badge_type] || BADGE_CLASSES.milestone
              }`}
            >
              {m.is_completed && (
                <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span className="font-medium">{m.title}</span>
              <span className="opacity-75">{m.event_date}</span>
            </span>
          ))}
          {milestones.length > 6 && (
            <span className="text-[11px] text-[#78716c]">
              +{milestones.length - 6} more
            </span>
          )}
        </div>
      )}
    </div>
  );
}
