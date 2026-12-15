"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Brain,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Filter,
  GitBranch,
  Loader2,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from "lucide-react";
import type {
  ConfidenceLevel,
  ErrorCategory,
  FSRSNodeState,
  QuestionOrigin,
} from "@/lib/exam/types";
import { PaperCraftAutopsyPanel } from "./PaperCraftAutopsyPanel";
import { CorrectiveActionsBoard } from "./CorrectiveActionsBoard";

export interface ExamAnalyticsDashboardProps {
  examProfileId: string;
  trackId?: string | null;
  examName?: string;
  initialTab?: "knowledge" | "performance" | "time";
}

type DashboardTab = "knowledge" | "performance" | "time";

interface SectionKnowledgeStat {
  section_key: string;
  label: string;
  total_nodes: number;
  exam_ready_count: number;
  shaky_count: number;
  untested_count: number;
  review_due_count: number;
  weightage_percent: number;
  readiness_pct: number;
}

interface PrerequisiteAlert {
  node_id: string;
  node_title: string;
  prerequisite_id: string;
  prerequisite_title: string;
  prerequisite_state: FSRSNodeState | string;
  message: string;
}

interface ConfidenceMatrixCounts {
  high_correct: number;
  high_incorrect: number;
  low_correct: number;
  low_incorrect: number;
  medium_correct: number;
  medium_incorrect: number;
}

interface MockTrendItem {
  id: string;
  title: string;
  mode: string;
  raw_score: number | null;
  max_score: number | null;
  percentage: number | null;
  created_at: string;
}

interface TimeByActivityItem {
  activity_type: string;
  active_seconds: number;
  active_minutes: number;
}

interface TimeBySectionItem {
  section_key: string;
  label: string;
  active_seconds: number;
  active_minutes: number;
}

interface TimeByNodeItem {
  node_id: string;
  node_title: string;
  section_key: string;
  active_seconds: number;
  active_minutes: number;
}

interface TimeSessionItem {
  session_id: string;
  active_seconds: number;
  active_minutes: number;
  started_at: string;
  ended_at: string;
}

interface NormalizedAnalytics {
  coverage_pct: number;
  mastery_pct: number;
  weightage_readiness_pct: number;
  total_nodes: number;
  fsrs_counts: Record<FSRSNodeState, number>;
  sections: SectionKnowledgeStat[];
  prerequisite_alerts: PrerequisiteAlert[];
  confidence_matrix: ConfidenceMatrixCounts;
  error_taxonomy: Record<string, number>;
  mock_trend: MockTrendItem[];
  total_active_minutes: number;
  time_by_activity: TimeByActivityItem[];
  time_by_section: TimeBySectionItem[];
  time_by_node: TimeByNodeItem[];
  recent_sessions: TimeSessionItem[];
}

interface MistakeItem {
  id: string;
  question_id?: string;
  question_text?: string;
  stem?: string;
  selected_option?: string | null;
  correct_option?: string | null;
  confidence_level: ConfidenceLevel | null;
  error_category: ErrorCategory;
  is_dangerous_misconception: boolean;
  question_origin?: QuestionOrigin | string;
  section_key?: string;
  node_titles?: string[];
  created_at: string;
}

const ERROR_CATEGORIES: Array<{
  value: Exclude<ErrorCategory, null>;
  label: string;
}> = [
  { value: "concept_gap", label: "Concept Gap" },
  { value: "misread", label: "Misread" },
  { value: "time_pressure", label: "Time Pressure" },
  { value: "careless", label: "Careless" },
  { value: "guess", label: "Guess" },
];

const ACTIVITY_LABELS: Record<string, string> = {
  read: "Reading & Provenance",
  test: "Diagnostics & Mocks",
  revise: "Active Revision",
  ai_assist: "AI Copilot & Drills",
  voice: "Voice Teach-to-Master",
};

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeAnalyticsPayload(
  raw: Record<string, unknown>
): NormalizedAnalytics {
  const knowledge = (raw.knowledge ?? raw.knowledgeAndGaps ?? raw) as Record<
    string,
    unknown
  >;
  const perf = (raw.performance ??
    raw.performanceAndMistakes ??
    raw) as Record<string, unknown>;
  const time = (raw.time ?? raw.timeReports ?? raw) as Record<string, unknown>;

  const rawFsrs = (knowledge.fsrs_counts ??
    knowledge.counts ??
    knowledge.fsrsBreakdown ??
    {}) as Record<string, unknown>;

  const rawMatrix = (perf.confidence_matrix ??
    perf.confidenceMatrix ??
    {}) as Record<string, unknown>;

  const rawSections = (knowledge.sections ??
    knowledge.section_rollups ??
    knowledge.sectionRollups ??
    []) as Array<Record<string, unknown>>;

  const rawAlerts = (knowledge.prerequisite_alerts ??
    knowledge.blockage_alerts ??
    knowledge.prerequisiteBlockages ??
    []) as Array<Record<string, unknown>>;

  const rawTrend = (perf.mock_trend ??
    perf.mockTrend ??
    perf.attempts ??
    []) as Array<Record<string, unknown>>;

  const rawTax = (perf.error_taxonomy ??
    perf.errorTaxonomy ??
    perf.byCategory ??
    {}) as Record<string, unknown>;

  const rawAct = (time.by_activity ??
    time.byActivity ??
    []) as Array<Record<string, unknown>>;
  const rawTimeSec = (time.by_section ??
    time.bySection ??
    []) as Array<Record<string, unknown>>;
  const rawTimeNode = (time.by_node ??
    time.byNode ??
    []) as Array<Record<string, unknown>>;
  const rawSessions = (time.by_session ??
    time.recent_sessions ??
    time.sessions ??
    []) as Array<Record<string, unknown>>;

  return {
    coverage_pct: num(knowledge.coverage_pct ?? knowledge.coveragePct),
    mastery_pct: num(knowledge.mastery_pct ?? knowledge.masteryPct),
    weightage_readiness_pct: num(
      knowledge.weightage_readiness_pct ??
        knowledge.readiness_pct ??
        knowledge.weightageReadinessPct
    ),
    total_nodes: num(knowledge.total_nodes ?? knowledge.totalNodes),
    fsrs_counts: {
      untested: num(rawFsrs.untested),
      shaky: num(rawFsrs.shaky),
      exam_ready: num(rawFsrs.exam_ready),
      review_due: num(rawFsrs.review_due),
    },
    sections: rawSections.map((s) => ({
      section_key: String(s.section_key ?? s.sectionKey ?? "general"),
      label: String(s.label ?? s.section_key ?? "General"),
      total_nodes: num(s.total_nodes ?? s.totalNodes),
      exam_ready_count: num(
        s.exam_ready ?? s.exam_ready_count ?? s.examReadyCount
      ),
      shaky_count: num(s.shaky ?? s.shaky_count ?? s.shakyCount),
      untested_count: num(s.untested ?? s.untested_count ?? s.untestedCount),
      review_due_count: num(
        s.review_due ?? s.review_due_count ?? s.reviewDueCount
      ),
      weightage_percent: num(s.weightage_percent ?? s.weightagePercent),
      readiness_pct: num(
        s.weightage_readiness_pct ??
          s.readiness_pct ??
          s.readinessPct ??
          s.mastery_pct
      ),
    })),
    prerequisite_alerts: rawAlerts.map((a) => {
      const prereqTitle = String(
        a.prerequisite_title ?? a.prerequisiteTitle ?? "Prerequisite"
      );
      const childTitle = String(
        a.child_title ?? a.node_title ?? a.nodeTitle ?? "Downstream Node"
      );
      const prereqState = String(a.prerequisite_state ?? "untested");
      const childWt = a.child_weightage !== undefined ? ` (${a.child_weightage}% wt)` : "";
      return {
        node_id: String(a.child_id ?? a.node_id ?? a.nodeId ?? ""),
        node_title: childTitle,
        prerequisite_id: String(a.prerequisite_id ?? a.prerequisiteId ?? ""),
        prerequisite_title: prereqTitle,
        prerequisite_state: prereqState,
        message: String(
          a.message ??
            `Remediate "${prereqTitle}" (${prereqState}) before advancing "${childTitle}"${childWt}.`
        ),
      };
    }),
    confidence_matrix: {
      high_correct: num(rawMatrix.high_correct ?? rawMatrix.highCorrect),
      high_incorrect: num(
        rawMatrix.high_incorrect ??
          rawMatrix.highIncorrect ??
          rawMatrix.dangerous_misconceptions
      ),
      low_correct: num(rawMatrix.low_correct ?? rawMatrix.lowCorrect),
      low_incorrect: num(rawMatrix.low_incorrect ?? rawMatrix.lowIncorrect),
      medium_correct: num(rawMatrix.medium_correct ?? rawMatrix.mediumCorrect),
      medium_incorrect: num(
        rawMatrix.medium_incorrect ?? rawMatrix.mediumIncorrect
      ),
    },
    error_taxonomy: Object.fromEntries(
      Object.entries(rawTax).map(([k, v]) => [k, num(v)])
    ),
    mock_trend: rawTrend.map((m, i) => ({
      id: String(m.attempt_id ?? m.id ?? `mock-${i}`),
      title: String(m.title ?? m.mode ?? `Attempt ${i + 1}`),
      mode: String(m.mode ?? "part_a"),
      raw_score:
        m.raw_score !== undefined && m.raw_score !== null
          ? num(m.raw_score)
          : null,
      max_score:
        m.max_score !== undefined && m.max_score !== null
          ? num(m.max_score)
          : null,
      percentage:
        m.score_pct !== undefined && m.score_pct !== null
          ? num(m.score_pct)
          : m.percentage !== undefined && m.percentage !== null
            ? num(m.percentage)
            : null,
      created_at: String(m.created_at ?? ""),
    })),
    total_active_minutes: num(
      time.total_active_minutes ?? time.totalActiveMinutes
    ),
    time_by_activity: rawAct.map((a) => ({
      activity_type: String(a.activity_type ?? a.activityType ?? "read"),
      active_seconds: num(a.active_seconds ?? a.activeSeconds),
      active_minutes: num(
        a.active_minutes ??
          a.activeMinutes ??
          Math.round((num(a.active_seconds ?? a.activeSeconds) / 60) * 10) / 10
      ),
    })),
    time_by_section: rawTimeSec.map((s) => ({
      section_key: String(s.section_key ?? s.sectionKey ?? "general"),
      label: String(s.label ?? s.section_key ?? "General"),
      active_seconds: num(s.active_seconds ?? s.activeSeconds),
      active_minutes: num(
        s.active_minutes ??
          s.activeMinutes ??
          Math.round((num(s.active_seconds ?? s.activeSeconds) / 60) * 10) / 10
      ),
    })),
    time_by_node: rawTimeNode.map((n) => ({
      node_id: String(n.node_id ?? n.nodeId ?? ""),
      node_title: String(n.node_title ?? n.nodeTitle ?? "Node"),
      section_key: String(n.section_key ?? n.sectionKey ?? ""),
      active_seconds: num(n.active_seconds ?? n.activeSeconds),
      active_minutes: num(
        n.active_minutes ??
          n.activeMinutes ??
          Math.round((num(n.active_seconds ?? n.activeSeconds) / 60) * 10) / 10
      ),
    })),
    recent_sessions: rawSessions.map((s) => ({
      session_id: String(s.session_id ?? s.sessionId ?? ""),
      active_seconds: num(s.active_seconds ?? s.activeSeconds),
      active_minutes: num(
        s.active_minutes ??
          s.activeMinutes ??
          Math.round((num(s.active_seconds ?? s.activeSeconds) / 60) * 10) / 10
      ),
      started_at: String(s.started_at ?? s.startedAt ?? ""),
      ended_at: String(s.ended_at ?? s.endedAt ?? ""),
    })),
  };
}

export function ExamAnalyticsDashboard({
  examProfileId,
  trackId = null,
  examName,
  initialTab = "knowledge",
}: ExamAnalyticsDashboardProps) {
  const [activeTab, setActiveTab] = useState<DashboardTab>(initialTab);
  const [analytics, setAnalytics] = useState<NormalizedAnalytics | null>(null);
  const [mistakes, setMistakes] = useState<MistakeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Mistake notebook filters
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [confidenceFilter, setConfidenceFilter] = useState<string>("all");
  const [onlyDangerous, setOnlyDangerous] = useState(false);
  const [retaggingId, setRetaggingId] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<"csv" | "md" | null>(
    null
  );

  const fetchDashboardData = useCallback(
    async (signal?: AbortSignal) => {
      const qId = encodeURIComponent(examProfileId);
      const [analyticsRes, mistakesRes] = await Promise.all([
        fetch(`/api/exam/analytics?examProfileId=${qId}`, { signal }),
        fetch(`/api/exam/mistakes?examProfileId=${qId}`, { signal }),
      ]);

      if (!analyticsRes.ok) {
        throw new Error(`Analytics request failed (${analyticsRes.status})`);
      }
      const analyticsJson = (await analyticsRes.json()) as Record<
        string,
        unknown
      >;
      const normalizedAnalytics = normalizeAnalyticsPayload(analyticsJson);

      let loadedMistakes: MistakeItem[] | null = null;
      if (mistakesRes.ok) {
        const mistakesJson = (await mistakesRes.json()) as {
          items?: Array<Record<string, unknown>>;
        };
        loadedMistakes = (mistakesJson.items ?? []).map((m, i) => {
          const conf = (m.confidence_level ?? null) as ConfidenceLevel | null;
          const isDangerous =
            Boolean(m.is_dangerous_misconception) || conf === "high";
          return {
            id: String(m.id ?? `mistake-${i}`),
            question_id: m.question_id ? String(m.question_id) : undefined,
            question_text: m.question_text
              ? String(m.question_text)
              : undefined,
            stem: m.stem ? String(m.stem) : undefined,
            selected_option:
              m.selected_option !== undefined && m.selected_option !== null
                ? String(m.selected_option)
                : null,
            correct_option:
              m.correct_option !== undefined && m.correct_option !== null
                ? String(m.correct_option)
                : null,
            confidence_level: conf,
            error_category: (m.error_category ?? null) as ErrorCategory,
            is_dangerous_misconception: isDangerous,
            question_origin: m.question_origin
              ? String(m.question_origin)
              : undefined,
            section_key: m.section_key ? String(m.section_key) : undefined,
            node_titles: Array.isArray(m.node_titles)
              ? m.node_titles.map(String)
              : undefined,
            created_at: String(m.created_at ?? ""),
          };
        });
      }

      return { normalizedAnalytics, loadedMistakes };
    },
    [examProfileId]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const { normalizedAnalytics, loadedMistakes } =
        await fetchDashboardData();
      setAnalytics(normalizedAnalytics);
      if (loadedMistakes !== null) {
        setMistakes(loadedMistakes);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to load exam analytics."
      );
    } finally {
      setLoading(false);
    }
  }, [fetchDashboardData]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    fetchDashboardData(controller.signal)
      .then(({ normalizedAnalytics, loadedMistakes }) => {
        if (!active) return;
        setAnalytics(normalizedAnalytics);
        if (loadedMistakes !== null) {
          setMistakes(loadedMistakes);
        }
        setErrorMsg(null);
      })
      .catch((err) => {
        if (!active || (err instanceof Error && err.name === "AbortError")) {
          return;
        }
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to load exam analytics."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [fetchDashboardData]);

  const filteredMistakes = useMemo(() => {
    return mistakes.filter((m) => {
      if (onlyDangerous && !m.is_dangerous_misconception) return false;
      if (
        confidenceFilter !== "all" &&
        (m.confidence_level ?? "none") !== confidenceFilter
      ) {
        return false;
      }
      if (categoryFilter === "untagged") {
        if (m.error_category !== null) return false;
      } else if (
        categoryFilter !== "all" &&
        m.error_category !== categoryFilter
      ) {
        return false;
      }
      return true;
    });
  }, [mistakes, onlyDangerous, confidenceFilter, categoryFilter]);

  async function handleRetagMistake(
    item: MistakeItem,
    nextCategory: Exclude<ErrorCategory, null>
  ) {
    setRetaggingId(item.id);
    try {
      const res = await fetch("/api/exam/mistakes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: item.id,
          questionId: item.question_id ?? item.id,
          examProfileId,
          errorCategory: nextCategory,
        }),
      });
      if (!res.ok) {
        throw new Error(`Failed to update tag (${res.status})`);
      }
      setMistakes((prev) =>
        prev.map((m) =>
          m.id === item.id ? { ...m, error_category: nextCategory } : m
        )
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not update error category."
      );
    } finally {
      setRetaggingId(null);
    }
  }

  async function handleDownloadExport(format: "csv" | "md") {
    setExportingFormat(format);
    setErrorMsg(null);
    try {
      const url = `/api/exam/analytics?examProfileId=${encodeURIComponent(
        examProfileId
      )}&format=${format}`;
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = `${(examName || "exam").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-time-report.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not export time report."
      );
    } finally {
      setExportingFormat(null);
    }
  }

  return (
    <div className="space-y-5 bg-[#faf8f5] p-4 sm:p-6 text-[#1c1917]">
      {/* Header + Tabs */}
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-white px-5 py-4">
        <div>
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
            Objective-First Exam Intelligence
          </span>
          <h1 className="mt-0.5 font-serif text-xl font-semibold text-[#1c1917]">
            {examName ? `${examName} — Analytics & Mistake Notebook` : "Exam Analytics & Mistake Notebook"}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Analytics report tabs"
            className="flex rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5"
          >
            {(
              [
                { id: "knowledge", label: "Knowledge & Gaps", icon: Brain },
                {
                  id: "performance",
                  label: "Performance & Mistakes",
                  icon: TrendingUp,
                },
                { id: "time", label: "Time Reports", icon: Clock },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    selected
                      ? "bg-white text-[#1c1917] shadow-2xs"
                      : "text-[#57534e] hover:text-[#1c1917]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            aria-label="Refresh analytics"
            className="rounded-lg border border-[#e5dfd5] bg-white p-2 text-[#57534e] hover:text-[#1c1917]"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </header>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-700" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && !analytics ? (
        <div className="flex items-center justify-center rounded-xl border border-[#e5dfd5] bg-white py-16 text-xs text-[#57534e]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#9a3412]" />
          Loading exam readiness, mistake taxonomy, and time logs...
        </div>
      ) : analytics ? (
        <>
          {/* TAB 1: KNOWLEDGE & GAPS */}
          {activeTab === "knowledge" && (
            <div className="space-y-5" role="tabpanel">
              {/* Coverage vs Mastery vs Readiness Cards */}
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                    Syllabus Coverage
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-[#1c1917]">
                    {Math.round(analytics.coverage_pct)}%
                  </div>
                  <p className="mt-1 text-xs text-[#57534e]">
                    Nodes touched beyond Untested ({analytics.total_nodes} total)
                  </p>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#f3efe9]">
                    <div
                      className="h-full rounded-full bg-stone-600"
                      style={{
                        width: `${Math.min(100, Math.round(analytics.coverage_pct))}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0f766e]">
                    FSRS Mastery
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-[#0f766e]">
                    {Math.round(analytics.mastery_pct)}%
                  </div>
                  <p className="mt-1 text-xs text-[#57534e]">
                    Nodes verified at Exam-Ready stability
                  </p>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#f3efe9]">
                    <div
                      className="h-full rounded-full bg-[#0f766e]"
                      style={{
                        width: `${Math.min(100, Math.round(analytics.mastery_pct))}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="rounded-xl border border-amber-200 bg-[#fff7ed] p-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
                    Weightage-Adjusted Readiness
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-[#9a3412]">
                    {Math.round(analytics.weightage_readiness_pct)}%
                  </div>
                  <p className="mt-1 text-xs text-[#57534e]">
                    Weighted by official exam marks distribution
                  </p>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-amber-200/60">
                    <div
                      className="h-full rounded-full bg-[#9a3412]"
                      style={{
                        width: `${Math.min(100, Math.round(analytics.weightage_readiness_pct))}%`,
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* FSRS State Pills */}
              <div className="flex flex-wrap gap-2.5 rounded-xl border border-[#e5dfd5] bg-white p-4">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-[#0f766e]">
                  <span className="h-2 w-2 rounded-full bg-[#0f766e]" />
                  Exam-Ready: {analytics.fsrs_counts.exam_ready}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-800">
                  <span className="h-2 w-2 rounded-full bg-amber-500 ring-2 ring-indigo-400" />
                  Review Due: {analytics.fsrs_counts.review_due}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-800">
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  Shaky: {analytics.fsrs_counts.shaky}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-100 px-3 py-1 text-xs font-semibold text-stone-700">
                  <span className="h-2 w-2 rounded-full bg-stone-400" />
                  Untested: {analytics.fsrs_counts.untested}
                </span>
              </div>

              {/* Section Breakdown + Prerequisite Blockage Alerts */}
              <div className="grid gap-5 lg:grid-cols-2">
                <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3">
                  <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    <BarChart3 className="h-4 w-4 text-[#0f766e]" />
                    Section Readiness Breakdown
                  </h2>
                  {analytics.sections.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      No section breakdown available yet.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {analytics.sections.map((sec) => (
                        <div key={sec.section_key} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-[#1c1917]">
                              {sec.label}
                            </span>
                            <span className="font-mono text-[#0f766e]">
                              {Math.round(sec.readiness_pct)}% ready ·{" "}
                              {sec.exam_ready_count}/{sec.total_nodes} nodes
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-[#f3efe9]">
                            <div
                              className="h-full rounded-full bg-[#0f766e]"
                              style={{
                                width: `${Math.min(100, Math.round(sec.readiness_pct))}%`,
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3">
                  <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
                    <GitBranch className="h-4 w-4" />
                    Prerequisite Blockage Alerts
                  </h2>
                  {analytics.prerequisite_alerts.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50/50 p-3 text-xs text-[#0f766e]">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        No prerequisite blockages detected across active competencies.
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {analytics.prerequisite_alerts.map((al, i) => (
                        <div
                          key={`${al.node_id}-${al.prerequisite_id}-${i}`}
                          className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs"
                        >
                          <div className="font-semibold text-[#9a3412]">
                            {al.prerequisite_title} ({al.prerequisite_state}) →{" "}
                            {al.node_title}
                          </div>
                          <p className="mt-0.5 text-[#57534e]">{al.message}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}

          {/* TAB 2: PERFORMANCE & MISTAKES */}
          {activeTab === "performance" && (
            <div className="space-y-5" role="tabpanel">
              <div className="grid gap-5 lg:grid-cols-2">
                {/* 2x2 Confidence Matrix */}
                <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3">
                  <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    <ShieldAlert className="h-4 w-4 text-[#9a3412]" />
                    2×2 Confidence vs. Accuracy Matrix
                  </h2>
                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3">
                      <div className="text-[11px] font-semibold text-[#0f766e]">
                        High Confidence + Correct
                      </div>
                      <div className="mt-1 font-mono text-2xl font-bold text-[#0f766e]">
                        {analytics.confidence_matrix.high_correct}
                      </div>
                      <div className="text-[11px] text-[#57534e]">
                        Calibrated mastery
                      </div>
                    </div>

                    <div className="rounded-xl border-2 border-rose-400 bg-rose-50 p-3">
                      <div className="flex items-center gap-1 text-[11px] font-bold text-rose-900">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        High Confidence + Incorrect
                      </div>
                      <div className="mt-1 font-mono text-2xl font-bold text-rose-800">
                        {analytics.confidence_matrix.high_incorrect}
                      </div>
                      <div className="text-[11px] font-semibold text-rose-800">
                        Dangerous Misconception
                      </div>
                    </div>

                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div className="text-[11px] font-semibold text-[#9a3412]">
                        Low Confidence + Correct
                      </div>
                      <div className="mt-1 font-mono text-2xl font-bold text-[#9a3412]">
                        {analytics.confidence_matrix.low_correct}
                      </div>
                      <div className="text-[11px] text-[#57534e]">
                        Lucky / fragile recall
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3">
                      <div className="text-[11px] font-semibold text-[#57534e]">
                        Low Confidence + Incorrect
                      </div>
                      <div className="mt-1 font-mono text-2xl font-bold text-[#1c1917]">
                        {analytics.confidence_matrix.low_incorrect}
                      </div>
                      <div className="text-[11px] text-[#57534e]">
                        Recognized knowledge gap
                      </div>
                    </div>
                  </div>
                  {(analytics.confidence_matrix.medium_correct > 0 ||
                    analytics.confidence_matrix.medium_incorrect > 0) && (
                    <p className="text-[11px] text-[#57534e]">
                      Medium Confidence:{" "}
                      <strong>{analytics.confidence_matrix.medium_correct}</strong>{" "}
                      correct /{" "}
                      <strong>
                        {analytics.confidence_matrix.medium_incorrect}
                      </strong>{" "}
                      incorrect.
                    </p>
                  )}
                </section>

                {/* Part A / B Mock Score Trend */}
                <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3">
                  <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    <TrendingUp className="h-4 w-4 text-[#0f766e]" />
                    Part A / B Score Trend
                  </h2>
                  {analytics.mock_trend.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      Complete a diagnostic or mock exam to track score trends.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {analytics.mock_trend.slice(0, 8).map((m) => (
                        <div
                          key={m.id}
                          className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs"
                        >
                          <div>
                            <div className="font-semibold text-[#1c1917]">
                              {m.title}
                            </div>
                            <div className="font-mono text-[10px] text-[#57534e]">
                              {m.created_at ? m.created_at.slice(0, 10) : "—"} ·{" "}
                              {m.mode}
                            </div>
                          </div>
                          <div className="text-right font-mono">
                            <span className="font-bold text-[#0f766e]">
                              {m.raw_score !== null
                                ? `${m.raw_score.toFixed(2)}${
                                    m.max_score ? ` / ${m.max_score}` : ""
                                  }`
                                : "—"}
                            </span>
                            {m.percentage !== null && (
                              <div className="text-[10px] text-[#57534e]">
                                {Math.round(m.percentage)}%
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              {/* Filterable Mistake Notebook */}
              <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-1.5 font-serif text-base font-semibold text-[#1c1917]">
                      <Filter className="h-4 w-4 text-[#9a3412]" />
                      Mistake Notebook ({filteredMistakes.length})
                    </h2>
                    <p className="text-xs text-[#57534e]">
                      Filter by error taxonomy, confidence level, or Dangerous
                      Misconceptions and re-tag directly.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Filter by error category"
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917]"
                    >
                      <option value="all">All Error Types</option>
                      <option value="untagged">Untagged</option>
                      {ERROR_CATEGORIES.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="Filter by confidence level"
                      value={confidenceFilter}
                      onChange={(e) => setConfidenceFilter(e.target.value)}
                      className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917]"
                    >
                      <option value="all">All Confidence</option>
                      <option value="high">High Confidence</option>
                      <option value="medium">Medium Confidence</option>
                      <option value="low">Low Confidence</option>
                    </select>

                    <button
                      type="button"
                      aria-pressed={onlyDangerous}
                      onClick={() => setOnlyDangerous((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                        onlyDangerous
                          ? "border-rose-700 bg-rose-700 text-white"
                          : "border-rose-200 bg-rose-50 text-rose-800"
                      }`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Dangerous Only
                    </button>
                  </div>
                </div>

                {filteredMistakes.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5] p-6 text-center text-xs text-[#57534e]">
                    No mistakes match the selected filters.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredMistakes.map((m) => (
                      <div
                        key={m.id}
                        className={`rounded-xl border p-3.5 space-y-2 ${
                          m.is_dangerous_misconception
                            ? "border-rose-300 bg-rose-50/40"
                            : "border-[#e5dfd5] bg-[#faf8f5]"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {m.is_dangerous_misconception && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-rose-700 px-2 py-0.5 text-[10px] font-semibold text-white">
                                <AlertTriangle className="h-3 w-3" />
                                Dangerous Misconception
                              </span>
                            )}
                            {m.confidence_level && (
                              <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                                Confidence: {m.confidence_level}
                              </span>
                            )}
                            {m.section_key && (
                              <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] text-[#57534e]">
                                {m.section_key}
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[10px] text-[#57534e]">
                            {m.created_at ? m.created_at.slice(0, 10) : "—"}
                          </span>
                        </div>

                        <p className="text-xs font-medium text-[#1c1917]">
                          {m.question_text || m.stem || "Question attempt"}
                        </p>

                        {(m.selected_option || m.correct_option) && (
                          <div className="flex flex-wrap gap-3 text-[11px] text-[#57534e]">
                            <span>
                              Picked:{" "}
                              <strong className="text-rose-800">
                                {m.selected_option || "Blank"}
                              </strong>
                            </span>
                            {m.correct_option && (
                              <span>
                                Correct:{" "}
                                <strong className="text-[#0f766e]">
                                  {m.correct_option}
                                </strong>
                              </span>
                            )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-[11px] font-medium text-[#57534e]">
                            Re-tag reason:
                          </span>
                          {ERROR_CATEGORIES.map((cat) => (
                            <button
                              key={cat.value}
                              type="button"
                              disabled={retaggingId === m.id}
                              onClick={() => handleRetagMistake(m, cat.value)}
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                                m.error_category === cat.value
                                  ? "border-[#9a3412] bg-[#9a3412] text-white"
                                  : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                              }`}
                            >
                              {cat.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {trackId && (
                <div className="space-y-5">
                  <PaperCraftAutopsyPanel trackId={trackId} compact />
                  <CorrectiveActionsBoard trackId={trackId} />
                </div>
              )}
            </div>
          )}

          {/* TAB 3: TIME REPORTS */}
          {activeTab === "time" && (
            <div className="space-y-5" role="tabpanel">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-white p-4">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                    Total Active Study Time (Idle-Paused)
                  </div>
                  <div className="mt-0.5 font-mono text-2xl font-bold text-[#0f766e]">
                    {Math.round(analytics.total_active_minutes)} min
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={exportingFormat !== null}
                    onClick={() => handleDownloadExport("csv")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs font-semibold text-[#1c1917] hover:border-[#9a3412]/40 disabled:opacity-50"
                  >
                    {exportingFormat === "csv" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileSpreadsheet className="h-3.5 w-3.5 text-[#0f766e]" />
                    )}
                    <span>Download CSV</span>
                  </button>

                  <button
                    type="button"
                    disabled={exportingFormat !== null}
                    onClick={() => handleDownloadExport("md")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-2 text-xs font-semibold text-white hover:bg-[#44403c] disabled:opacity-50"
                  >
                    {exportingFormat === "md" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>Download Markdown</span>
                  </button>
                </div>
              </div>

              <div className="grid gap-5 lg:grid-cols-2">
                {/* By Activity */}
                <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    Time by Activity
                  </h2>
                  {analytics.time_by_activity.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      No active study events recorded yet.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {analytics.time_by_activity.map((act) => {
                        const pct =
                          analytics.total_active_minutes > 0
                            ? Math.min(
                                100,
                                Math.round(
                                  (act.active_minutes /
                                    analytics.total_active_minutes) *
                                    100
                                )
                              )
                            : 0;
                        return (
                          <div key={act.activity_type} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-[#1c1917]">
                                {ACTIVITY_LABELS[act.activity_type] ||
                                  act.activity_type}
                              </span>
                              <span className="font-mono text-[#0f766e]">
                                {act.active_minutes.toFixed(1)}m ({pct}%)
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f3efe9]">
                              <div
                                className="h-full rounded-full bg-[#9a3412]"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* By Section */}
                <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    Time by Exam Section
                  </h2>
                  {analytics.time_by_section.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      No section time logs yet.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {analytics.time_by_section.map((sec) => (
                        <div
                          key={sec.section_key}
                          className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs"
                        >
                          <span className="font-medium text-[#1c1917]">
                            {sec.label}
                          </span>
                          <span className="font-mono font-semibold text-[#0f766e]">
                            {sec.active_minutes.toFixed(1)} min
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              <div className="grid gap-5 lg:grid-cols-2">
                {/* By Node */}
                <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    Time by Competency / Node
                  </h2>
                  {analytics.time_by_node.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      Select any node while studying to log per-node active time.
                    </p>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {analytics.time_by_node.map((n) => (
                        <div
                          key={n.node_id}
                          className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs"
                        >
                          <div className="min-w-0 pr-2">
                            <div className="truncate font-medium text-[#1c1917]">
                              {n.node_title}
                            </div>
                            <div className="text-[10px] text-[#57534e]">
                              {n.section_key}
                            </div>
                          </div>
                          <span className="shrink-0 font-mono font-semibold text-[#0f766e]">
                            {n.active_minutes.toFixed(1)}m
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* By Session */}
                <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    Recent Active Sessions
                  </h2>
                  {analytics.recent_sessions.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      No sessions logged yet.
                    </p>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {analytics.recent_sessions.map((s) => (
                        <div
                          key={s.session_id}
                          className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs"
                        >
                          <div>
                            <div className="font-mono text-[11px] font-medium text-[#1c1917]">
                              {s.session_id.slice(0, 12)}
                            </div>
                            <div className="font-mono text-[10px] text-[#57534e]">
                              {s.started_at ? s.started_at.slice(0, 16).replace("T", " ") : "—"}
                            </div>
                          </div>
                          <span className="font-mono font-semibold text-[#9a3412]">
                            {s.active_minutes.toFixed(1)}m
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
