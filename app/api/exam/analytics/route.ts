import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { getDbClient } from "@/lib/db/client";
import { syncDueReviewStates } from "@/lib/exam/fsrs";
import { isQuestionRowIncorrect, resolveExamProfile } from "@/lib/exam/planner";
import type {
  ConfidenceLevel,
  ErrorCategory,
  FSRSNodeState,
  TimeActivityType,
  TimeEvent,
} from "@/lib/exam/types";

const VALID_ACTIVITIES: TimeActivityType[] = [
  "read",
  "test",
  "revise",
  "ai_assist",
  "voice",
];

type NonNullErrorCategory = Exclude<ErrorCategory, null>;

const VALID_ERROR_CATEGORIES: NonNullErrorCategory[] = [
  "concept_gap",
  "misread",
  "time_pressure",
  "careless",
  "guess",
];

interface AnalyticsNodeRow {
  id: string;
  section_key: string;
  title: string;
  kind: "knowledge" | "competency";
  exam_weightage: number;
  sort_order: number;
  state: FSRSNodeState | null;
  stability: number | null;
  difficulty: number | null;
  reps: number | null;
  lapses: number | null;
}

interface AnalyticsEdgeRow {
  id: string;
  from_node_id: string;
  to_node_id: string;
  relation_type: string;
}

interface EvaluationQuestionAnalyticsRow {
  id: string;
  question_type: string;
  ai_score: number | null;
  confidence_level: string | null;
  error_category: string | null;
  is_correct?: unknown;
}

interface MockAttemptRow {
  id: string;
  mode: string;
  raw_score: number | null;
  scaled_score: number | null;
  max_score: number | null;
  qualified: number | null;
  section_breakdown_json: string;
  responses_json: string;
  duration_used_sec: number | null;
  created_at: string;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeConfidence(raw: unknown): ConfidenceLevel | null {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "high" || lower === "medium" || lower === "low") {
    return lower;
  }
  return null;
}

function normalizeErrorCategory(raw: unknown): NonNullErrorCategory | null {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase() as NonNullErrorCategory;
  return VALID_ERROR_CATEGORIES.includes(lower) ? lower : null;
}

function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-\d+(\.\d+)?$/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildCsvExport(data: AnalyticsReport): string {
  const lines: string[] = [];
  const pushRow = (cells: Array<string | number | boolean | null | undefined>) =>
    lines.push(cells.map(csvCell).join(","));

  pushRow(["Section", "Metric / Entity", "Key", "Value", "Detail"]);

  // Knowledge Summary
  pushRow([
    "Knowledge",
    "Exam Profile",
    data.exam_profile_id,
    data.exam_name,
    `Nodes: ${data.knowledge.total_nodes}`,
  ]);
  pushRow([
    "Knowledge",
    "Coverage %",
    "coverage_pct",
    data.knowledge.coverage_pct,
    "Non-untested / Total",
  ]);
  pushRow([
    "Knowledge",
    "FSRS Mastery %",
    "mastery_pct",
    data.knowledge.mastery_pct,
    "Exam-Ready / Total",
  ]);
  pushRow([
    "Knowledge",
    "Weightage Readiness %",
    "weightage_readiness_pct",
    data.knowledge.weightage_readiness_pct,
    "Exam-weightage adjusted",
  ]);

  for (const [state, cnt] of Object.entries(data.knowledge.fsrs_counts)) {
    pushRow(["Knowledge", "FSRS State Count", state, cnt, ""]);
  }

  for (const sec of data.knowledge.section_rollups) {
    pushRow([
      "Section Rollup",
      sec.label,
      sec.section_key,
      sec.weightage_readiness_pct,
      `Coverage ${sec.coverage_pct}% | Mastery ${sec.mastery_pct}% | Ready ${sec.exam_ready}/${sec.total_nodes}`,
    ]);
  }

  for (const alert of data.knowledge.prerequisite_alerts) {
    pushRow([
      "Prerequisite Alert",
      alert.prerequisite_title,
      alert.severity,
      alert.prerequisite_state,
      `Blocks "${alert.child_title}" (${alert.child_state}, ${alert.child_weightage}% weightage)`,
    ]);
  }

  // Performance & Confidence Matrix
  const cm = data.performance.confidence_matrix;
  pushRow(["Confidence Matrix", "High + Correct", "high_correct", cm.high_correct, "Calibrated Mastery"]);
  pushRow(["Confidence Matrix", "High + Incorrect", "high_incorrect", cm.high_incorrect, "Dangerous Misconception"]);
  pushRow(["Confidence Matrix", "Medium + Correct", "medium_correct", cm.medium_correct, "Solid Recall"]);
  pushRow(["Confidence Matrix", "Medium + Incorrect", "medium_incorrect", cm.medium_incorrect, "Review Needed"]);
  pushRow(["Confidence Matrix", "Low + Correct", "low_correct", cm.low_correct, "Lucky / Uncertain"]);
  pushRow(["Confidence Matrix", "Low + Incorrect", "low_incorrect", cm.low_incorrect, "Known Gap"]);

  for (const [cat, cnt] of Object.entries(data.performance.error_taxonomy)) {
    pushRow(["Error Taxonomy", cat, cat, cnt, ""]);
  }

  for (const mock of data.performance.mock_trend) {
    pushRow([
      "Mock Trend",
      mock.mode,
      mock.attempt_id,
      mock.raw_score ?? "",
      `Max ${mock.max_score ?? ""} | Pct ${mock.score_pct ?? ""}% | ${mock.created_at}`,
    ]);
  }

  // Time Reports
  pushRow([
    "Time Summary",
    "Total Active Minutes",
    "total_active_minutes",
    data.time.total_active_minutes,
    `Today: ${data.time.today_active_minutes} min`,
  ]);
  for (const act of data.time.by_activity) {
    pushRow([
      "Time by Activity",
      act.activity_type,
      act.activity_type,
      act.active_minutes,
      `${act.active_seconds}s (${act.pct}%)`,
    ]);
  }
  for (const sec of data.time.by_section) {
    pushRow([
      "Time by Section",
      sec.label,
      sec.section_key,
      sec.active_minutes,
      `${sec.active_seconds}s`,
    ]);
  }
  for (const nodeTime of data.time.by_node) {
    pushRow([
      "Time by Node",
      nodeTime.node_title,
      nodeTime.node_id ?? "unassigned",
      nodeTime.active_minutes,
      `${nodeTime.active_seconds}s | Section: ${nodeTime.section_key}`,
    ]);
  }
  for (const sess of data.time.by_session) {
    pushRow([
      "Time by Session",
      sess.session_id,
      sess.session_id,
      sess.active_minutes,
      `Events: ${sess.event_count} | ${sess.started_at} -> ${sess.ended_at}`,
    ]);
  }

  return lines.join("\r\n");
}

function buildMarkdownExport(data: AnalyticsReport): string {
  const cm = data.performance.confidence_matrix;
  const lines: string[] = [
    `# ${data.exam_name} — Exam Intelligence Analytics`,
    ``,
    `Generated at: ${data.generated_at}`,
    ``,
    `## 1. Knowledge & Gaps`,
    `- **Total Nodes**: ${data.knowledge.total_nodes}`,
    `- **Coverage**: ${data.knowledge.coverage_pct}% (non-untested / total)`,
    `- **FSRS Mastery**: ${data.knowledge.mastery_pct}% (exam-ready / total)`,
    `- **Weightage-Adjusted Exam Readiness**: ${data.knowledge.weightage_readiness_pct}%`,
    `- **FSRS Breakdown**: Untested: ${data.knowledge.fsrs_counts.untested} | Shaky: ${data.knowledge.fsrs_counts.shaky} | Exam-Ready: ${data.knowledge.fsrs_counts.exam_ready} | Review Due: ${data.knowledge.fsrs_counts.review_due}`,
    ``,
    `### Section Rollups`,
    `| Section | Nodes | Untested | Shaky | Exam-Ready | Review Due | Coverage % | Mastery % | Readiness % |`,
    `|---|---:|---:|---:|---:|---:|---:|---:|---:|`,
    ...data.knowledge.section_rollups.map(
      (s) =>
        `| ${s.label} | ${s.total_nodes} | ${s.untested} | ${s.shaky} | ${s.exam_ready} | ${s.review_due} | ${s.coverage_pct}% | ${s.mastery_pct}% | ${s.weightage_readiness_pct}% |`
    ),
    ``,
    `### Prerequisite Blockage Alerts`,
    ...(data.knowledge.prerequisite_alerts.length > 0
      ? data.knowledge.prerequisite_alerts.map(
          (a) =>
            `- **[${a.severity.toUpperCase()}]** \`${a.prerequisite_title}\` (${a.prerequisite_state}) blocks \`${a.child_title}\` (${a.child_state}, ${a.child_weightage}% weightage)`
        )
      : [`- No active prerequisite blockages.`]),
    ``,
    `## 2. Performance & Mistakes`,
    `- **Evaluated Attempts**: ${cm.total_attempts} (Accuracy: ${cm.accuracy_pct}%)`,
    `- **Dangerous Misconceptions (High Confidence + Incorrect)**: ${cm.dangerous_misconceptions}`,
    `- **Lucky / Uncertain (Low Confidence + Correct)**: ${cm.lucky_uncertain}`,
    ``,
    `### 2x2 Confidence Matrix (+ Medium)`,
    `| Confidence | Correct | Incorrect |`,
    `|---|---:|---:|`,
    `| High | ${cm.high_correct} | ${cm.high_incorrect} (Dangerous Misconception) |`,
    `| Medium | ${cm.medium_correct} | ${cm.medium_incorrect} |`,
    `| Low | ${cm.low_correct} (Lucky/Uncertain) | ${cm.low_incorrect} |`,
    ``,
    `### Error Taxonomy`,
    `- Concept Gap: ${data.performance.error_taxonomy.concept_gap}`,
    `- Misread: ${data.performance.error_taxonomy.misread}`,
    `- Time Pressure: ${data.performance.error_taxonomy.time_pressure}`,
    `- Careless: ${data.performance.error_taxonomy.careless}`,
    `- Guess: ${data.performance.error_taxonomy.guess}`,
    `- Uncategorized: ${data.performance.error_taxonomy.uncategorized}`,
    ``,
    `### Mock Score Trend`,
    ...(data.performance.mock_trend.length > 0
      ? [
          `| Date | Mode | Raw Score | Max Score | Score % | Duration (min) |`,
          `|---|---|---:|---:|---:|---:|`,
          ...data.performance.mock_trend.map(
            (m) =>
              `| ${m.created_at} | ${m.mode} | ${m.raw_score ?? "-"} | ${m.max_score ?? "-"} | ${m.score_pct ?? "-"}% | ${m.duration_used_sec !== null ? round1(m.duration_used_sec / 60) : "-"} |`
          ),
        ]
      : [`- No mock attempts recorded yet.`]),
    ``,
    `## 3. Time Reports`,
    `- **Total Active Time**: ${data.time.total_active_minutes} min (${data.time.total_active_seconds}s)`,
    `- **Today Active Time**: ${data.time.today_active_minutes} min`,
    ``,
    `### By Activity Type`,
    `| Activity | Minutes | Seconds | Share |`,
    `|---|---:|---:|---:|`,
    ...data.time.by_activity.map(
      (a) => `| ${a.activity_type} | ${a.active_minutes} | ${a.active_seconds} | ${a.pct}% |`
    ),
    ``,
    `### By Section`,
    ...(data.time.by_section.length > 0
      ? [
          `| Section | Minutes | Seconds |`,
          `|---|---:|---:|`,
          ...data.time.by_section.map(
            (s) => `| ${s.label} | ${s.active_minutes} | ${s.active_seconds} |`
          ),
        ]
      : [`- No section time logged yet.`]),
    ``,
    `### By Node`,
    ...(data.time.by_node.length > 0
      ? [
          `| Node | Section | Minutes |`,
          `|---|---|---:|`,
          ...data.time.by_node.map(
            (n) => `| ${n.node_title} | ${n.section_key} | ${n.active_minutes} |`
          ),
        ]
      : [`- No node time logged yet.`]),
  ];

  return lines.join("\n");
}

interface AnalyticsReport {
  exam_profile_id: string;
  exam_name: string;
  generated_at: string;
  knowledge: {
    total_nodes: number;
    coverage_pct: number;
    mastery_pct: number;
    weightage_readiness_pct: number;
    fsrs_counts: Record<FSRSNodeState, number>;
    section_rollups: Array<{
      section_key: string;
      label: string;
      total_nodes: number;
      untested: number;
      shaky: number;
      exam_ready: number;
      review_due: number;
      coverage_pct: number;
      mastery_pct: number;
      weightage_readiness_pct: number;
      weightage_percent: number;
      total_weightage: number;
    }>;
    prerequisite_alerts: Array<{
      edge_id: string;
      node_id: string;
      child_id: string;
      child_node_id: string;
      child_title: string;
      child_state: FSRSNodeState;
      child_weightage: number;
      prerequisite_id: string;
      prerequisite_node_id: string;
      prerequisite_title: string;
      prerequisite_state: FSRSNodeState;
      severity: "high" | "medium";
    }>;
  };
  performance: {
    confidence_matrix: {
      high_correct: number;
      high_incorrect: number;
      medium_correct: number;
      medium_incorrect: number;
      low_correct: number;
      low_incorrect: number;
      unrated_correct: number;
      unrated_incorrect: number;
      dangerous_misconceptions: number;
      lucky_uncertain: number;
      total_attempts: number;
      total_correct: number;
      total_incorrect: number;
      accuracy_pct: number;
    };
    error_taxonomy: Record<NonNullErrorCategory | "uncategorized", number>;
    mock_trend: Array<{
      attempt_id: string;
      mode: string;
      raw_score: number | null;
      scaled_score: number | null;
      max_score: number | null;
      score_pct: number | null;
      qualified: boolean | null;
      duration_used_sec: number | null;
      created_at: string;
      section_breakdown: Record<string, unknown>;
    }>;
  };
  time: {
    total_active_seconds: number;
    total_active_minutes: number;
    today_active_seconds: number;
    today_active_minutes: number;
    by_activity: Array<{
      activity_type: TimeActivityType;
      active_seconds: number;
      active_minutes: number;
      pct: number;
    }>;
    by_section: Array<{
      section_key: string;
      label: string;
      active_seconds: number;
      active_minutes: number;
    }>;
    by_node: Array<{
      node_id: string | null;
      node_title: string;
      section_key: string;
      active_seconds: number;
      active_minutes: number;
    }>;
    by_session: Array<{
      session_id: string;
      active_seconds: number;
      active_minutes: number;
      event_count: number;
      started_at: string;
      ended_at: string;
      activities: Record<TimeActivityType, number>;
    }>;
  };
}

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async () => {

      const requestedProfileId =
        req.nextUrl.searchParams.get("examProfileId")?.trim() || null;
      const format = (
        req.nextUrl.searchParams.get("format")?.trim() || "json"
      ).toLowerCase();

      if (format !== "json" && format !== "csv" && format !== "md") {
        return NextResponse.json(
          { error: "format must be one of: json, csv, md." },
          { status: 400 }
        );
      }

      const profile = await resolveExamProfile(requestedProfileId);
      if (!profile) {
        return NextResponse.json(
          {
            error: requestedProfileId
              ? `Exam profile "${requestedProfileId}" not found.`
              : "No active exam profile found.",
          },
          { status: 404 }
        );
      }

      const now = new Date();
      await syncDueReviewStates(profile.id, now);
      const db = await getDbClient();

      // 1. Knowledge & Gaps
      const nodeRows = await db.query<AnalyticsNodeRow>(
        `SELECT n.id, n.section_key, n.title, n.kind, n.exam_weightage, n.sort_order,
                COALESCE(m.state, 'untested') AS state,
                m.stability, m.difficulty, m.reps, m.lapses
         FROM learning_nodes n
         LEFT JOIN node_mastery_fsrs m ON m.node_id = n.id
         WHERE n.exam_profile_id = ?
         ORDER BY n.sort_order ASC`,
        [profile.id]
      );

      const sectionLabelMap = new Map<string, string>();
      const sectionWeightageMap = new Map<string, number>();
      for (const sec of profile.config.sections ?? []) {
        if (sec.section_key && sec.label) {
          sectionLabelMap.set(sec.section_key, sec.label);
        }
        if (sec.section_key && typeof sec.weightage_percent === "number") {
          sectionWeightageMap.set(sec.section_key, sec.weightage_percent);
        }
      }

      const fsrsCounts: Record<FSRSNodeState, number> = {
        untested: 0,
        shaky: 0,
        exam_ready: 0,
        review_due: 0,
      };

      const totalDeclaredWeight = nodeRows.reduce(
        (sum, n) => sum + Math.max(0, Number(n.exam_weightage ?? 0)),
        0
      );
      const useExplicitWeights = totalDeclaredWeight > 0;

      let globalWeightSum = 0;
      let globalReadinessSum = 0;

      const sectionBuckets = new Map<
        string,
        {
          nodes: AnalyticsNodeRow[];
          counts: Record<FSRSNodeState, number>;
          weightSum: number;
          readinessSum: number;
          equalReadinessSum: number;
        }
      >();

      const nodeLookup = new Map<
        string,
        AnalyticsNodeRow & { effectiveState: FSRSNodeState }
      >();

      for (const node of nodeRows) {
        const state: FSRSNodeState = node.state ?? "untested";
        fsrsCounts[state] += 1;
        nodeLookup.set(node.id, { ...node, effectiveState: state });

        const nodeWeight = useExplicitWeights
          ? Math.max(0, Number(node.exam_weightage ?? 0))
          : 1;
        const readinessFactor =
          state === "exam_ready"
            ? 1
            : state === "review_due"
              ? 0.65
              : state === "shaky"
                ? 0.25
                : 0;

        globalWeightSum += nodeWeight;
        globalReadinessSum += nodeWeight * readinessFactor;

        const secKey = node.section_key || "general";
        let bucket = sectionBuckets.get(secKey);
        if (!bucket) {
          bucket = {
            nodes: [],
            counts: { untested: 0, shaky: 0, exam_ready: 0, review_due: 0 },
            weightSum: 0,
            readinessSum: 0,
            equalReadinessSum: 0,
          };
          sectionBuckets.set(secKey, bucket);
        }
        bucket.nodes.push(node);
        bucket.counts[state] += 1;
        bucket.weightSum += Math.max(0, Number(node.exam_weightage ?? 0));
        bucket.readinessSum += nodeWeight * readinessFactor;
        bucket.equalReadinessSum += readinessFactor;
      }

      const totalNodes = nodeRows.length;
      const coveragePct =
        totalNodes > 0
          ? round2(((totalNodes - fsrsCounts.untested) / totalNodes) * 100)
          : 0;
      const masteryPct =
        totalNodes > 0 ? round2((fsrsCounts.exam_ready / totalNodes) * 100) : 0;
      const weightageReadinessPct =
        globalWeightSum > 0
          ? round2((globalReadinessSum / globalWeightSum) * 100)
          : 0;

      const sectionRollups = Array.from(sectionBuckets.entries()).map(
        ([sectionKey, bucket]) => {
          const count = bucket.nodes.length;
          const secUseExplicit = bucket.weightSum > 0;
          const secDenom = secUseExplicit ? bucket.weightSum : count;
          const secNum = secUseExplicit
            ? bucket.readinessSum
            : bucket.equalReadinessSum;
          return {
            section_key: sectionKey,
            label: sectionLabelMap.get(sectionKey) ?? sectionKey,
            total_nodes: count,
            untested: bucket.counts.untested,
            shaky: bucket.counts.shaky,
            exam_ready: bucket.counts.exam_ready,
            review_due: bucket.counts.review_due,
            coverage_pct:
              count > 0
                ? round2(((count - bucket.counts.untested) / count) * 100)
                : 0,
            mastery_pct:
              count > 0 ? round2((bucket.counts.exam_ready / count) * 100) : 0,
            weightage_readiness_pct:
              secDenom > 0 ? round2((secNum / secDenom) * 100) : 0,
            weightage_percent:
              sectionWeightageMap.get(sectionKey) ?? round2(bucket.weightSum),
            total_weightage: round2(bucket.weightSum),
          };
        }
      );

      const edgeRows = await db.query<AnalyticsEdgeRow>(
        `SELECT e.id, e.from_node_id, e.to_node_id, e.relation_type
         FROM node_edges e
         JOIN learning_nodes fn ON fn.id = e.from_node_id
         JOIN learning_nodes tn ON tn.id = e.to_node_id
         WHERE fn.exam_profile_id = ?
           AND tn.exam_profile_id = ?
           AND e.relation_type = 'prerequisite'`,
        [profile.id, profile.id]
      );

      const prerequisiteAlerts = edgeRows
        .flatMap((edge) => {
          const prereq = nodeLookup.get(edge.from_node_id);
          const child = nodeLookup.get(edge.to_node_id);
          if (!prereq || !child) return [];
          const prereqWeak =
            prereq.effectiveState === "shaky" ||
            prereq.effectiveState === "untested";
          const childNeeded = child.effectiveState !== "exam_ready";
          if (!prereqWeak || !childNeeded) return [];

          const severity: "high" | "medium" =
            child.effectiveState === "shaky" ||
            child.effectiveState === "review_due"
              ? "high"
              : "medium";

          return [
            {
              edge_id: edge.id,
              node_id: child.id,
              child_id: child.id,
              child_node_id: child.id,
              child_title: child.title,
              child_state: child.effectiveState,
              child_weightage: Number(child.exam_weightage ?? 0),
              prerequisite_id: prereq.id,
              prerequisite_node_id: prereq.id,
              prerequisite_title: prereq.title,
              prerequisite_state: prereq.effectiveState,
              severity,
            },
          ];
        })
        .sort((a, b) => {
          if (a.severity !== b.severity) {
            return a.severity === "high" ? -1 : 1;
          }
          return b.child_weightage - a.child_weightage;
        });

      // 2. Performance & Mistakes
      const hasIsCorrect =
        db.dialect === "sqlite"
          ? (
              await db.query<{ name: string }>(
                "PRAGMA table_info(evaluation_questions)"
              )
            ).some((c) => c.name === "is_correct")
          : (
              await db.query<{ column_name: string }>(
                "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'evaluation_questions' AND column_name = 'is_correct'"
              )
            ).length > 0;

      const qRows = await db.query<EvaluationQuestionAnalyticsRow>(
        `SELECT eq.id, eq.question_type, eq.ai_score, eq.confidence_level, eq.error_category
                ${hasIsCorrect ? ", eq.is_correct" : ""}
         FROM evaluation_questions eq
         LEFT JOIN evaluations e ON e.id = eq.evaluation_id
         WHERE COALESCE(eq.exam_profile_id, e.exam_profile_id) = ?`,
        [profile.id]
      );

      const mockRows = await db.query<MockAttemptRow>(
        `SELECT id, mode, raw_score, scaled_score, max_score, qualified,
                section_breakdown_json, responses_json, duration_used_sec, created_at
         FROM exam_mock_attempts
         WHERE exam_profile_id = ?
         ORDER BY created_at ASC`,
        [profile.id]
      );

      const matrix = {
        high_correct: 0,
        high_incorrect: 0,
        medium_correct: 0,
        medium_incorrect: 0,
        low_correct: 0,
        low_incorrect: 0,
        unrated_correct: 0,
        unrated_incorrect: 0,
      };

      const errorTaxonomy: Record<
        NonNullErrorCategory | "uncategorized",
        number
      > = {
        concept_gap: 0,
        misread: 0,
        time_pressure: 0,
        careless: 0,
        guess: 0,
        uncategorized: 0,
      };

      const seenQuestionIds = new Set<string>();
      const tallyAttempt = (
        isCorrect: boolean,
        confidence: ConfidenceLevel | null,
        errorCategory: NonNullErrorCategory | null
      ) => {
        if (confidence === "high") {
          if (isCorrect) matrix.high_correct += 1;
          else matrix.high_incorrect += 1;
        } else if (confidence === "medium") {
          if (isCorrect) matrix.medium_correct += 1;
          else matrix.medium_incorrect += 1;
        } else if (confidence === "low") {
          if (isCorrect) matrix.low_correct += 1;
          else matrix.low_incorrect += 1;
        } else {
          if (isCorrect) matrix.unrated_correct += 1;
          else matrix.unrated_incorrect += 1;
        }

        if (!isCorrect) {
          if (errorCategory) {
            errorTaxonomy[errorCategory] += 1;
          } else {
            errorTaxonomy.uncategorized += 1;
          }
        }
      };

      for (const q of qRows) {
        seenQuestionIds.add(q.id);
        const incorrect = isQuestionRowIncorrect(q);
        if (incorrect === null) continue;
        tallyAttempt(
          !incorrect,
          normalizeConfidence(q.confidence_level),
          normalizeErrorCategory(q.error_category)
        );
      }

      const mockTrend = mockRows.map((row) => {
        let sectionBreakdown: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(row.section_breakdown_json || "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            sectionBreakdown = parsed as Record<string, unknown>;
          }
        } catch {
          sectionBreakdown = {};
        }

        // Include any attempt items stored only in responses_json (avoid double counting).
        try {
          const responses = JSON.parse(row.responses_json || "[]");
          if (Array.isArray(responses)) {
            for (const item of responses) {
              if (!item || typeof item !== "object") continue;
              const rec = item as Record<string, unknown>;
              const qid =
                typeof rec.question_id === "string"
                  ? rec.question_id
                  : typeof rec.id === "string"
                    ? rec.id
                    : "";
              if (qid && seenQuestionIds.has(qid)) continue;
              if (qid) seenQuestionIds.add(qid);
              if (typeof rec.is_correct !== "boolean") continue;
              tallyAttempt(
                rec.is_correct,
                normalizeConfidence(rec.confidence_level),
                normalizeErrorCategory(rec.error_category)
              );
            }
          }
        } catch {
          // Ignore malformed responses_json
        }

        const rawScore =
          row.raw_score !== null && row.raw_score !== undefined
            ? Number(row.raw_score)
            : null;
        const maxScore =
          row.max_score !== null && row.max_score !== undefined
            ? Number(row.max_score)
            : null;
        const scorePct =
          rawScore !== null && maxScore !== null && maxScore > 0
            ? round2((rawScore / maxScore) * 100)
            : null;

        return {
          attempt_id: row.id,
          mode: row.mode,
          raw_score: rawScore,
          scaled_score:
            row.scaled_score !== null && row.scaled_score !== undefined
              ? Number(row.scaled_score)
              : null,
          max_score: maxScore,
          score_pct: scorePct,
          qualified:
            row.qualified !== null && row.qualified !== undefined
              ? Boolean(row.qualified)
              : null,
          duration_used_sec:
            row.duration_used_sec !== null && row.duration_used_sec !== undefined
              ? Number(row.duration_used_sec)
              : null,
          created_at: row.created_at,
          section_breakdown: sectionBreakdown,
        };
      });

      const totalCorrect =
        matrix.high_correct +
        matrix.medium_correct +
        matrix.low_correct +
        matrix.unrated_correct;
      const totalIncorrect =
        matrix.high_incorrect +
        matrix.medium_incorrect +
        matrix.low_incorrect +
        matrix.unrated_incorrect;
      const totalAttempts = totalCorrect + totalIncorrect;

      // 3. Time Reports
      const todayUtcStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
      ).toISOString();

      const timeEvents = await db.query<TimeEvent>(
        `SELECT id, session_id, exam_profile_id, node_id, activity_type,
                active_seconds, started_at, ended_at
         FROM time_events
         WHERE exam_profile_id = ?
         ORDER BY started_at DESC`,
        [profile.id]
      );

      let totalActiveSeconds = 0;
      let todayActiveSeconds = 0;

      const activityTotals: Record<TimeActivityType, number> = {
        read: 0,
        test: 0,
        revise: 0,
        ai_assist: 0,
        voice: 0,
      };

      const nodeSecondsMap = new Map<string, number>();
      const sectionSecondsMap = new Map<string, number>();
      const sessionMap = new Map<
        string,
        {
          session_id: string;
          active_seconds: number;
          event_count: number;
          started_at: string;
          ended_at: string;
          activities: Record<TimeActivityType, number>;
        }
      >();

      for (const evt of timeEvents) {
        const sec = Math.max(0, Number(evt.active_seconds ?? 0));
        totalActiveSeconds += sec;
        if (evt.started_at >= todayUtcStart) {
          todayActiveSeconds += sec;
        }

        if (VALID_ACTIVITIES.includes(evt.activity_type)) {
          activityTotals[evt.activity_type] += sec;
        }

        const nodeKey = evt.node_id ?? "__unassigned__";
        nodeSecondsMap.set(nodeKey, (nodeSecondsMap.get(nodeKey) ?? 0) + sec);

        const matchedNode = evt.node_id ? nodeLookup.get(evt.node_id) : undefined;
        const secKey = matchedNode?.section_key || "general";
        sectionSecondsMap.set(secKey, (sectionSecondsMap.get(secKey) ?? 0) + sec);

        let sess = sessionMap.get(evt.session_id);
        if (!sess) {
          sess = {
            session_id: evt.session_id,
            active_seconds: 0,
            event_count: 0,
            started_at: evt.started_at,
            ended_at: evt.ended_at,
            activities: {
              read: 0,
              test: 0,
              revise: 0,
              ai_assist: 0,
              voice: 0,
            },
          };
          sessionMap.set(evt.session_id, sess);
        }
        sess.active_seconds += sec;
        sess.event_count += 1;
        if (evt.started_at < sess.started_at) sess.started_at = evt.started_at;
        if (evt.ended_at > sess.ended_at) sess.ended_at = evt.ended_at;
        if (VALID_ACTIVITIES.includes(evt.activity_type)) {
          sess.activities[evt.activity_type] += sec;
        }
      }

      const byActivity = VALID_ACTIVITIES.map((act) => {
        const sec = activityTotals[act];
        return {
          activity_type: act,
          active_seconds: sec,
          active_minutes: round1(sec / 60),
          pct:
            totalActiveSeconds > 0
              ? round1((sec / totalActiveSeconds) * 100)
              : 0,
        };
      });

      const bySection = Array.from(sectionSecondsMap.entries())
        .map(([sectionKey, sec]) => ({
          section_key: sectionKey,
          label: sectionLabelMap.get(sectionKey) ?? sectionKey,
          active_seconds: sec,
          active_minutes: round1(sec / 60),
        }))
        .sort((a, b) => b.active_seconds - a.active_seconds);

      const byNode = Array.from(nodeSecondsMap.entries())
        .map(([key, sec]) => {
          const nid = key === "__unassigned__" ? null : key;
          const matched = nid ? nodeLookup.get(nid) : undefined;
          return {
            node_id: nid,
            node_title: matched?.title ?? "General Study",
            section_key: matched?.section_key ?? "general",
            active_seconds: sec,
            active_minutes: round1(sec / 60),
          };
        })
        .sort((a, b) => b.active_seconds - a.active_seconds);

      const bySession = Array.from(sessionMap.values())
        .map((s) => ({
          ...s,
          active_minutes: round1(s.active_seconds / 60),
        }))
        .sort((a, b) => b.started_at.localeCompare(a.started_at));

      const report: AnalyticsReport = {
        exam_profile_id: profile.id,
        exam_name: profile.name,
        generated_at: now.toISOString(),
        knowledge: {
          total_nodes: totalNodes,
          coverage_pct: coveragePct,
          mastery_pct: masteryPct,
          weightage_readiness_pct: weightageReadinessPct,
          fsrs_counts: fsrsCounts,
          section_rollups: sectionRollups,
          prerequisite_alerts: prerequisiteAlerts,
        },
        performance: {
          confidence_matrix: {
            ...matrix,
            dangerous_misconceptions: matrix.high_incorrect,
            lucky_uncertain: matrix.low_correct,
            total_attempts: totalAttempts,
            total_correct: totalCorrect,
            total_incorrect: totalIncorrect,
            accuracy_pct:
              totalAttempts > 0
                ? round2((totalCorrect / totalAttempts) * 100)
                : 0,
          },
          error_taxonomy: errorTaxonomy,
          mock_trend: mockTrend,
        },
        time: {
          total_active_seconds: totalActiveSeconds,
          total_active_minutes: round1(totalActiveSeconds / 60),
          today_active_seconds: todayActiveSeconds,
          today_active_minutes: round1(todayActiveSeconds / 60),
          by_activity: byActivity,
          by_section: bySection,
          by_node: byNode,
          by_session: bySession,
        },
      };

      const safeSlug = profile.slug.replace(/[^a-z0-9-_]+/gi, "-") || "exam";

      if (format === "csv") {
        return new NextResponse(buildCsvExport(report), {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${safeSlug}-analytics.csv"`,
          },
        });
      }

      if (format === "md") {
        return new NextResponse(buildMarkdownExport(report), {
          status: 200,
          headers: {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": `attachment; filename="${safeSlug}-analytics.md"`,
          },
        });
      }

      return NextResponse.json(report);
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
