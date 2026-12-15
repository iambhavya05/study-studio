"use client";

import { useId, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Compass,
  ExternalLink,
  GraduationCap,
  Layers,
  Mic,
  Scale,
  ShieldAlert,
  Target,
} from "lucide-react";
import { BLOOM_MAP, SIMULATION_PERSONA_MAP } from "@/lib/domains";
import { KnowledgeGapsPanel } from "./KnowledgeGapsPanel";
import type {
  BloomLevel,
  SubjectDashboardData,
  SyllabusBlueprint,
  SyllabusQuestionFormat,
} from "@/lib/types";
import type { KnowledgeGap, ObjectiveWithMetrics } from "@/types/study-studio-v5";

interface SubjectDashboardProps {
  subjectId?: string;
  subjectTitle: string;
  syllabusMetaJson?: string | null;
  dashboard: SubjectDashboardData;
  objectives?: ObjectiveWithMetrics[];
  gapRefreshNonce?: number;
  onJumpToChunk: (chunkId: string, seekSec?: number) => void;
  onOpenAnomalies: () => void;
  onOpenEvaluation: (evalId: string | null) => void;
  onOpenSimulation: (sessionId: string | null) => void;
  onOpenJourney?: () => void;
  onTestObjective?: (
    chunkIds: string[],
    bloomLevel: BloomLevel,
    title: string
  ) => void;
  onExplainGap?: (gap: KnowledgeGap) => void;
  onLaunchTutor?: (gap: KnowledgeGap) => void;
  onLaunchMiniQuiz?: (gap: KnowledgeGap) => void;
}

type HistoryFilter = "all" | "written" | "interviews";

function getSafeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const FORMAT_TAG: Record<SyllabusQuestionFormat, string> = {
  mcq: "MCQ",
  subjective_short: "Short Subjective",
  essay: "Essay",
  mixed: "Mixed Subjective",
  practical: "Practical",
};

function parseBlueprintSafe(raw?: string | null): SyllabusBlueprint | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as SyllabusBlueprint;
    return parsed && Array.isArray(parsed.parts) ? parsed : null;
  } catch {
    return null;
  }
}

export function SubjectDashboard({
  subjectId,
  subjectTitle,
  syllabusMetaJson,
  dashboard,
  objectives = [],
  gapRefreshNonce,
  onJumpToChunk,
  onOpenAnomalies,
  onOpenEvaluation,
  onOpenSimulation,
  onOpenJourney,
  onTestObjective,
  onExplainGap,
  onLaunchTutor,
  onLaunchMiniQuiz,
}: SubjectDashboardProps) {
  const tableCaptionId = useId();
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
  const {
    counts,
    bloomProfile,
    evaluations,
    liveSessions,
    needsReviewChunks,
    openAnomaliesCount,
  } = dashboard;

  const total = Math.max(1, counts.total);
  const pctVerified = Math.round((counts.verified / total) * 100);
  const pctConsumed = Math.round((counts.supposedly_consumed / total) * 100);
  const pctNeedsReview = Math.round((counts.needs_review / total) * 100);
  const pctInProgress = Math.round((counts.in_progress / total) * 100);
  const pctUnopened = Math.max(
    0,
    100 - pctVerified - pctConsumed - pctNeedsReview - pctInProgress
  );

  const interviewSessions = useMemo(
    () => liveSessions.filter((s) => s.session_type !== "study_live_chat"),
    [liveSessions]
  );

  const mergedHistory = useMemo(() => {
    const writtenItems = evaluations.map((ev) => ({
      kind: "written" as const,
      id: ev.id,
      title: ev.title,
      modeLabel: `Written (${ev.difficulty})`,
      startedAt: ev.started_at,
      blooms: ev.bloom_levels,
      mastery: ev.mastery_score,
      timeValue: ev.time_value_score,
      overall: ev.overall_rating,
      inProgress: ev.status === "in_progress",
      driveLink: null as string | null,
    }));

    const simItems = interviewSessions.map((s) => {
      const persona =
        (s.simulation_role && SIMULATION_PERSONA_MAP[s.simulation_role]) ||
        SIMULATION_PERSONA_MAP.general_interviewer;
      return {
        kind: "interview" as const,
        id: s.id,
        title: persona.label,
        modeLabel: `${persona.modeTitle} (${s.difficulty})`,
        startedAt: s.started_at,
        blooms: s.bloom_levels,
        mastery: s.mastery_score,
        timeValue: s.time_value_score,
        overall: s.overall_rating,
        inProgress: !s.completed_at,
        driveLink: getSafeHttpsUrl(s.drive_web_view_link),
      };
    });

    const combined =
      historyFilter === "written"
        ? writtenItems
        : historyFilter === "interviews"
          ? simItems
          : [...writtenItems, ...simItems];

    return combined.sort(
      (a, b) =>
        new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    );
  }, [evaluations, interviewSessions, historyFilter]);

  const ratedItems = mergedHistory.filter((i) => i.overall !== null);
  const avgOverall =
    ratedItems.length > 0
      ? Math.round(
          ratedItems.reduce((s, i) => s + (i.overall || 0), 0) /
            ratedItems.length
        )
      : null;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
            Mastery &amp; Honesty Dashboard
          </p>
          <h2 className="font-serif text-2xl font-medium text-[#1c1917]">
            {subjectTitle}
          </h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onOpenSimulation(null)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3.5 py-2 text-xs font-semibold text-[#1c1917] hover:bg-[#faf8f5]"
          >
            <Mic className="h-4 w-4 text-[#9a3412]" />
            Interview / Simulator
          </button>
          <button
            type="button"
            onClick={() => onOpenEvaluation(null)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#292524]"
          >
            <GraduationCap className="h-4 w-4" />
            New Bloom&apos;s Test
          </button>
        </div>
      </div>

      {/* 1. Reality-Check Progress Bar */}
      <section className="rounded-xl border border-[#e5dfd5] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#1c1917]">
              Reality-Check Progress
            </h3>
            <p className="text-xs text-[#57534e]">
              &ldquo;Supposedly Consumed&rdquo; means you read it once;{" "}
              &ldquo;Verified&rdquo; means you scored &ge;75% under timed
              testing or simulation.
            </p>
          </div>
          <div className="text-right">
            <span className="text-lg font-bold text-[#0f766e]">
              {counts.total > 0 ? pctVerified : 0}%
            </span>
            <span className="ml-1 text-xs text-[#57534e]">verified</span>
          </div>
        </div>

        <div
          role="img"
          aria-label={`Chunk breakdown: ${counts.verified} verified, ${counts.supposedly_consumed} supposedly consumed, ${counts.needs_review} needs review, ${counts.in_progress} in progress, ${counts.unopened} unopened`}
          className="mt-4 flex h-3.5 w-full overflow-hidden rounded-full bg-[#f3efe9]"
        >
          {counts.verified > 0 && (
            <div
              style={{ width: `${pctVerified}%` }}
              className="bg-[#0f766e]"
              title={`Verified: ${counts.verified}`}
            />
          )}
          {counts.supposedly_consumed > 0 && (
            <div
              style={{ width: `${pctConsumed}%` }}
              className="bg-amber-500"
              title={`Supposedly Consumed: ${counts.supposedly_consumed}`}
            />
          )}
          {counts.needs_review > 0 && (
            <div
              style={{ width: `${pctNeedsReview}%` }}
              className="bg-rose-500"
              title={`Needs Review: ${counts.needs_review}`}
            />
          )}
          {counts.in_progress > 0 && (
            <div
              style={{ width: `${pctInProgress}%` }}
              className="bg-sky-500"
              title={`In Progress: ${counts.in_progress}`}
            />
          )}
          {counts.unopened > 0 && (
            <div
              style={{ width: `${pctUnopened}%` }}
              className="bg-stone-300"
              title={`Unopened: ${counts.unopened}`}
            />
          )}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {[
            { label: "Verified", count: counts.verified, dot: "bg-[#0f766e]" },
            {
              label: "Supposedly Consumed",
              count: counts.supposedly_consumed,
              dot: "bg-amber-500",
            },
            {
              label: "Needs Review",
              count: counts.needs_review,
              dot: "bg-rose-500",
            },
            {
              label: "In Progress",
              count: counts.in_progress,
              dot: "bg-sky-500",
            },
            {
              label: "Unopened",
              count: counts.unopened,
              dot: "bg-stone-300",
            },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-lg border border-[#f3efe9] bg-[#faf8f5] px-3 py-2"
            >
              <div className="flex items-center gap-1.5 text-[11px] text-[#57534e]">
                <span className={`h-2 w-2 rounded-full ${item.dot}`} />
                <span className="truncate">{item.label}</span>
              </div>
              <div className="mt-0.5 text-base font-bold text-[#1c1917]">
                {item.count}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 1B. Mastery by Objective */}
      <section className="rounded-xl border border-[#e5dfd5] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#1c1917]">
              <Target className="h-4 w-4 text-[#9a3412]" />
              Mastery by Objective ({objectives.length})
            </h3>
            <p className="text-xs text-[#57534e]">
              Study completion vs. verified mastery tracked per planned learning objective.
            </p>
          </div>
          {onOpenJourney && (
            <button
              type="button"
              onClick={onOpenJourney}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              <Compass className="h-3.5 w-3.5 text-[#9a3412]" />
              Plan Journey
            </button>
          )}
        </div>

        {syllabusMetaJson &&
          (() => {
            const bp = parseBlueprintSafe(syllabusMetaJson);
            if (!bp || bp.parts.length === 0) return null;
            return (
              <div className="mt-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#1c1917]">
                    <Layers className="h-3.5 w-3.5 text-[#9a3412]" />
                    {bp.examName || subjectTitle} Syllabus Structure
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {bp.durationMinutes && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#d6cbbd] bg-white px-2 py-0.5 font-medium text-[#57534e]">
                        <Clock className="h-2.5 w-2.5 text-[#9a3412]" />
                        {bp.durationMinutes} min
                      </span>
                    )}
                    {bp.totalMarks && (
                      <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 font-semibold text-[#0f766e]">
                        {bp.totalMarks} Marks Total
                      </span>
                    )}
                  </div>
                </div>
                {bp.tieBreakerRule && (
                  <p className="mt-1.5 flex items-start gap-1.5 text-[11px] text-[#57534e]">
                    <Scale className="mt-0.5 h-3 w-3 shrink-0 text-[#9a3412]" />
                    <span>{bp.tieBreakerRule}</span>
                  </p>
                )}
              </div>
            );
          })()}

        {objectives.length === 0 ? (
          <div className="mt-3 rounded-lg border border-dashed border-[#d6cbbd] bg-[#faf8f5] p-4 text-xs text-[#57534e]">
            No structured objectives yet. Open the{" "}
            <strong>Journey</strong> tab to break this subject into milestones
            and link chunks or videos.
          </div>
        ) : (() => {
            const byId = new Map(objectives.map((o) => [o.id, o]));
            const childrenByParent = new Map<string, ObjectiveWithMetrics[]>();
            for (const o of objectives) {
              if (o.parent_id && byId.has(o.parent_id)) {
                const list = childrenByParent.get(o.parent_id) ?? [];
                list.push(o);
                childrenByParent.set(o.parent_id, list);
              }
            }
            const hasHierarchy = childrenByParent.size > 0;
            const topLevel = hasHierarchy
              ? objectives.filter((o) => !o.parent_id || !byId.has(o.parent_id))
              : objectives;

            const renderObjectiveCard = (
              obj: ObjectiveWithMetrics,
              compact = false
            ) => {
              const linkedChunkIds = Array.from(
                new Set(
                  obj.items
                    .map((i) => i.chunk_id)
                    .filter((cid): cid is string => Boolean(cid))
                )
              );
              const fmtLabel = obj.question_format
                ? FORMAT_TAG[obj.question_format]
                : null;
              return (
                <div
                  key={obj.id}
                  className={`rounded-lg border p-3.5 ${
                    compact
                      ? "border-[#e5dfd5] bg-white"
                      : "border-[#e5dfd5] bg-[#faf8f5]/70"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[#1c1917]">
                        {obj.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span
                          className={`rounded-full border px-2 py-0.2 font-medium capitalize ${
                            BLOOM_MAP[obj.target_bloom_level]?.badgeClass || ""
                          }`}
                        >
                          {obj.target_bloom_level}
                        </span>
                        {obj.weight_marks !== null &&
                          obj.weight_marks !== undefined && (
                            <span className="rounded border border-[#d6cbbd] bg-[#faf8f5] px-1.5 py-0.2 font-medium text-[#1c1917]">
                              {obj.weight_marks} Marks
                            </span>
                          )}
                        {fmtLabel && (
                          <span className="rounded border border-[#e5dfd5] bg-white px-1.5 py-0.2 text-[#57534e]">
                            {fmtLabel}
                          </span>
                        )}
                        <span className="text-[#57534e]">
                          {obj.verifiedChunkCount}/{obj.linkedChunkCount} chunks verified
                        </span>
                        {obj.avgEvaluationScore !== null && (
                          <span className="font-semibold text-[#0f766e]">
                            Avg {obj.avgEvaluationScore}%
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 text-xs font-bold tabular-nums text-[#0f766e]">
                      {obj.verifiedPercent}%
                    </span>
                  </div>

                  <div className="mt-2.5 space-y-1">
                    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]">
                      {obj.verifiedPercent > 0 && (
                        <div
                          className="h-full bg-[#0f766e]"
                          style={{ width: `${obj.verifiedPercent}%` }}
                        />
                      )}
                      {obj.studyPercent > obj.verifiedPercent && (
                        <div
                          className="h-full bg-amber-500"
                          style={{
                            width: `${obj.studyPercent - obj.verifiedPercent}%`,
                          }}
                        />
                      )}
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-[#78716c]">
                      <span>Study {obj.studyPercent}%</span>
                      <div className="flex items-center gap-2">
                        {obj.nextChunkId && (
                          <button
                            type="button"
                            onClick={() =>
                              onJumpToChunk(
                                obj.nextChunkId!,
                                obj.nextVideoTimestampSec ?? undefined
                              )
                            }
                            className="font-semibold text-[#9a3412] hover:underline"
                          >
                            Study →
                          </button>
                        )}
                        {onTestObjective && linkedChunkIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              onTestObjective(
                                linkedChunkIds,
                                obj.target_bloom_level,
                                obj.title
                              )
                            }
                            className="font-semibold text-[#0f766e] hover:underline"
                          >
                            Test
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            };

            if (!hasHierarchy) {
              return (
                <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                  {topLevel.map((obj) => renderObjectiveCard(obj))}
                </div>
              );
            }

            return (
              <div className="mt-4 space-y-4">
                {topLevel.map((parent) => {
                  const childTopics = childrenByParent.get(parent.id) ?? [];
                  if (childTopics.length === 0) {
                    return renderObjectiveCard(parent);
                  }
                  const fmtLabel = parent.question_format
                    ? FORMAT_TAG[parent.question_format]
                    : null;
                  return (
                    <div
                      key={parent.id}
                      className="rounded-xl border border-[#d6cbbd] bg-[#faf8f5]/80 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-bold text-[#1c1917]">
                              {parent.title}
                            </span>
                            {parent.weight_marks !== null &&
                              parent.weight_marks !== undefined && (
                                <span className="rounded-full border border-[#d6cbbd] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#1c1917]">
                                  {parent.weight_marks} Marks
                                </span>
                              )}
                            {fmtLabel && (
                              <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] text-[#57534e]">
                                {fmtLabel}
                              </span>
                            )}
                            <span className="text-[11px] text-[#57534e]">
                              {parent.completedChildCount ?? 0}/
                              {childTopics.length} topics mastered
                            </span>
                          </div>
                          {parent.description && (
                            <p className="mt-1 text-[11px] text-[#57534e]">
                              {parent.description}
                            </p>
                          )}
                        </div>
                        <div className="text-right">
                          <div className="text-xs font-bold tabular-nums text-[#0f766e]">
                            {parent.verifiedPercent}% Verified
                          </div>
                          <div className="text-[10px] tabular-nums text-[#9a3412]">
                            {parent.studyPercent}% Studied
                          </div>
                        </div>
                      </div>

                      <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-[#e5dfd5]">
                        {parent.verifiedPercent > 0 && (
                          <div
                            className="h-full bg-[#0f766e]"
                            style={{ width: `${parent.verifiedPercent}%` }}
                          />
                        )}
                        {parent.studyPercent > parent.verifiedPercent && (
                          <div
                            className="h-full bg-amber-500"
                            style={{
                              width: `${parent.studyPercent - parent.verifiedPercent}%`,
                            }}
                          />
                        )}
                      </div>

                      <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-[#e5dfd5] pt-3 md:grid-cols-2">
                        {childTopics.map((topic) =>
                          renderObjectiveCard(topic, true)
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
      </section>

      {/* 2. Bloom's Taxonomy Profile & Weak-Spot Queue */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-[#e5dfd5] bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#1c1917]">
              <BarChart3 className="h-4 w-4 text-[#9a3412]" />
              Bloom&apos;s Taxonomy Profile
            </h3>
            {avgOverall !== null && (
              <span className="text-xs font-medium text-[#57534e]">
                Avg Rating: <strong>{avgOverall}/100</strong>
              </span>
            )}
          </div>

          <div className="mt-4 space-y-3">
            {bloomProfile.map((b) => {
              const score = b.average_score;
              const isWeak = score !== null && score < 60;
              return (
                <div key={b.level} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 font-medium text-[#1c1917]">
                      <span>{b.label}</span>
                      <span className="text-[10px] text-[#78716c]">
                        ({b.question_count} Qs)
                      </span>
                    </span>
                    <span
                      className={`font-semibold ${
                        score === null
                          ? "text-[#a8a29e]"
                          : isWeak
                            ? "text-rose-700"
                            : "text-[#0f766e]"
                      }`}
                    >
                      {score === null ? "Untested" : `${score}%`}
                    </span>
                  </div>
                  <progress
                    aria-label={`${b.label} accuracy`}
                    max={100}
                    value={score ?? 0}
                    className="h-2 w-full accent-[#0f766e]"
                  />
                </div>
              );
            })}
          </div>
        </section>

        {/* Actionable Weak-Spot Queue */}
        <section className="flex flex-col justify-between rounded-xl border border-[#e5dfd5] bg-white p-5">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#1c1917]">
              <ShieldAlert className="h-4 w-4 text-rose-700" />
              Actionable Weak-Spot Queue
            </h3>
            <p className="mt-0.5 text-xs text-[#57534e]">
              Chunks scoring &lt;55% in evaluations/interviews plus open passage
              anomalies.
            </p>

            <div className="mt-4 space-y-2">
              {needsReviewChunks.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#d6cbbd] bg-[#faf8f5] p-4 text-xs text-[#57534e]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#0f766e]">
                    <CheckCircle2 className="h-4 w-4" />
                    No chunks currently flagged &ldquo;Needs Review&rdquo;.
                  </span>
                </div>
              ) : (
                needsReviewChunks.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onJumpToChunk(c.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50/60 px-3 py-2 text-left text-xs transition-colors hover:bg-rose-50"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-rose-950">
                        {c.topic_title}
                      </div>
                      <div className="truncate text-[11px] text-rose-800">
                        {c.chapter_title}
                      </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 font-medium text-rose-900">
                      Review <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-950">
              <AlertTriangle className="h-4 w-4 text-amber-700" />
              {openAnomaliesCount} Open Passage{" "}
              {openAnomaliesCount === 1 ? "Anomaly" : "Anomalies"}
            </span>
            <button
              type="button"
              onClick={onOpenAnomalies}
              className="font-semibold text-[#9a3412] hover:underline"
            >
              Inspect Log →
            </button>
          </div>
        </section>
      </div>

      {/* 3. Merged Evaluation & Simulation History Table */}
      <section className="rounded-xl border border-[#e5dfd5] bg-white p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3
            id={tableCaptionId}
            className="text-sm font-semibold text-[#1c1917]"
          >
            Evaluation &amp; Simulation History ({mergedHistory.length})
          </h3>

          <div className="flex gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: "All" },
                { id: "written", label: "Written Tests" },
                { id: "interviews", label: "Interviews & Simulations" },
              ] as { id: HistoryFilter; label: string }[]
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setHistoryFilter(f.id)}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  historyFilter === f.id
                    ? "bg-[#1c1917] text-white"
                    : "text-[#57534e]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {mergedHistory.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#d6cbbd] bg-[#faf8f5] p-6 text-center text-xs text-[#57534e]">
            No evaluations or simulations recorded for this filter yet.
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
            className="eval-table-wrapper"
          >
            <table className="eval-table text-xs">
              <thead>
                <tr className="border-b border-[#e5dfd5] text-left text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                  <th className="py-2.5 pr-3">Session</th>
                  <th className="py-2.5 px-3">Mode</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Bloom&apos;s</th>
                  <th className="py-2.5 px-3">Time Value</th>
                  <th className="py-2.5 px-3">Overall</th>
                  <th className="py-2.5 pl-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f3efe9]">
                {mergedHistory.map((item) => (
                  <tr
                    key={`${item.kind}-${item.id}`}
                    className="hover:bg-[#faf8f5]/70"
                  >
                    <th className="py-2.5 pr-3 font-medium text-[#1c1917]">
                      {item.title}
                    </th>
                    <td data-label="Mode" className="py-2.5 px-3 text-[#57534e]">
                      {item.modeLabel}
                    </td>
                    <td data-label="Date" className="py-2.5 px-3 text-[#57534e]">
                      {String(item.startedAt || "").slice(0, 10)}
                    </td>
                    <td data-label="Bloom's" className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1">
                        {item.blooms.map((b) => (
                          <span
                            key={b}
                            className={`rounded-full border px-1.5 py-0.2 text-[10px] capitalize ${
                              BLOOM_MAP[b]?.badgeClass || ""
                            }`}
                          >
                            {b}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td
                      data-label="Time Value"
                      className="py-2.5 px-3 font-medium text-amber-800"
                    >
                      {item.timeValue !== null ? `${item.timeValue}%` : "—"}
                    </td>
                    <td
                      data-label="Overall"
                      className="py-2.5 px-3 font-bold text-[#1c1917]"
                    >
                      {item.overall !== null
                        ? `${item.overall}/100`
                        : item.inProgress
                          ? "In Progress"
                          : "—"}
                    </td>
                    <td data-label="Action" className="py-2.5 pl-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        {item.driveLink && (
                          <a
                            href={item.driveLink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800 hover:bg-teal-100"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Watch Video on Drive
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            item.kind === "written"
                              ? onOpenEvaluation(item.id)
                              : onOpenSimulation(item.id)
                          }
                          className="font-semibold text-[#9a3412] hover:underline"
                        >
                          {item.inProgress ? "Resume →" : "Review →"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {subjectId && (
        <section className="rounded-xl border border-[#e5dfd5] bg-white p-5">
          <KnowledgeGapsPanel
            subjectId={subjectId}
            refreshNonce={gapRefreshNonce}
            onExplainGap={onExplainGap}
            onLaunchTutor={onLaunchTutor}
            onLaunchMiniQuiz={onLaunchMiniQuiz}
            onJumpToChunk={(cid) => onJumpToChunk(cid)}
          />
        </section>
      )}
    </div>
  );
}
