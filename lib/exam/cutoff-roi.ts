import type Database from "better-sqlite3";
import { getDb, newId, nowIso } from "@/lib/db";
import type { MaturityLevel } from "@/types/study-studio-v6-5";
import type {
  CadenceBlock,
  CadenceBlockKind,
  CadenceBlockStatus,
  CadenceHorizon,
  CutoffRoiNodeRank,
  CutoffStageProjection,
  CutoffTrajectorySummary,
  EffortBucket,
} from "@/types/study-studio-v6-6";

export class CutoffRoiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "CUTOFF_ROI_ERROR") {
    super(message);
    this.name = "CutoffRoiError";
    this.status = status;
    this.code = code;
  }
}

interface GoalTrackRow {
  id: string;
  title: string;
  target_date: string | null;
  daily_minutes: number;
  config_json: string;
}

interface ExamStageRow {
  id: string;
  track_id: string;
  title: string;
  stage_kind: string;
  stage_date: string | null;
  duration_minutes: number | null;
  gate_rules_json: string;
  order_index: number;
}

interface ExamSectionRow {
  id: string;
  track_id: string;
  stage_id: string;
  subject_id: string | null;
  title: string;
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes: number | null;
  scoring_rules_json: string;
  is_optional: number;
  is_exempt: number;
  order_index: number;
}

interface ObjectiveRow {
  id: string;
  track_id: string;
  parent_objective_id: string | null;
  stage_id: string | null;
  historical_cutoff: number | null;
  safety_buffer: number;
  target_score: number | null;
  active_version_id: string | null;
  created_at: string;
}

interface ObjectiveVersionBandwidthRow {
  daily_minutes_weekday: number;
  daily_minutes_weekend: number;
}

interface SyllabusNodeRow {
  id: string;
  track_id: string;
  subject_id: string | null;
  parent_id: string | null;
  title: string;
  description: string | null;
  node_kind: string;
  weight: number;
  estimated_minutes: number;
  order_index: number;
  source_count: number;
  maturity_level: number;
  study_percent: number;
  drill_reps: number;
  accuracy_percent: number;
  avg_sec_per_q: number;
  updated_at: string;
}

interface StageNodeTargetRow {
  id: string;
  stage_id: string;
  syllabus_node_id: string;
  stage_maturity_level: number;
  stage_verified_percent: number;
  last_verified_at: string | null;
}

interface SyllabusEdgeRow {
  id: string;
  from_node_id: string;
  to_node_id: string;
  relation_type: string;
}

interface MockAttemptRow {
  id: string;
  stage_id: string | null;
  raw_score: number | null;
  scaled_score: number | null;
  max_score: number | null;
  qualified: number | null;
  created_at: string;
}

interface CadenceBlockRow {
  id: string;
  track_id: string;
  objective_id: string | null;
  horizon: string;
  block_kind: string;
  effort_bucket: string;
  scheduled_date: string;
  planned_minutes: number;
  actual_minutes: number;
  syllabus_node_ids_json: string;
  status: string;
  yield_delta_json: string;
  completed_at: string | null;
}

const VALID_HORIZONS = new Set<CadenceHorizon>([
  "daily",
  "weekly",
  "monthly",
  "quarterly",
  "final_weeks",
]);

const VALID_STATUSES = new Set<CadenceBlockStatus>([
  "pending",
  "in_progress",
  "completed",
  "rolled_over",
]);

const HORIZON_ORDER: Record<CadenceHorizon, number> = {
  daily: 0,
  weekly: 1,
  monthly: 2,
  quarterly: 3,
  final_weeks: 4,
};

const DAY_MS = 86_400_000;

function round2(val: number): number {
  const r = Math.round(val * 100) / 100;
  return Object.is(r, -0) || r === 0 ? 0 : r;
}

function round4(val: number): number {
  const r = Math.round(val * 10000) / 10000;
  return Object.is(r, -0) || r === 0 ? 0 : r;
}

function clampMaturity(val: unknown): MaturityLevel {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 4) return 4;
  return n as MaturityLevel;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function toUtcDayNumber(dateStr: string | null | undefined): number | null {
  if (!dateStr || typeof dateStr !== "string") return null;
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / DAY_MS);
}

function utcDayNumberToIso(dayNum: number): string {
  const dt = new Date(dayNum * DAY_MS);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function normalizeIsoDate(dateStr?: string | null): string {
  const dayNum = toUtcDayNumber(dateStr);
  if (dayNum !== null) return utcDayNumberToIso(dayNum);
  return nowIso().slice(0, 10);
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const dayNum = toUtcDayNumber(isoDate);
  const base = dayNum ?? Math.floor(Date.now() / DAY_MS);
  return utcDayNumberToIso(base + deltaDays);
}

function isWeekendIsoDate(isoDate: string): boolean {
  const dayNum = toUtcDayNumber(isoDate);
  if (dayNum === null) return false;
  const dow = new Date(dayNum * DAY_MS).getUTCDay();
  return dow === 0 || dow === 6;
}

function computeUrgencyFactor(daysRemaining: number | null): number {
  if (daysRemaining === null || !Number.isFinite(daysRemaining) || daysRemaining < 0) {
    return 1.0;
  }
  if (daysRemaining <= 14) return 1.6;
  if (daysRemaining <= 30) return 1.35;
  if (daysRemaining <= 60) return 1.15;
  return 1.0;
}

function parseCutoffBaselineScore(raw: unknown, maxScore: number): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return round2(raw);
  }
  if (typeof raw !== "string" || !raw.trim()) return null;
  const text = raw.trim();

  const rangeWithDenom = text.match(
    /(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/
  );
  if (rangeWithDenom) {
    const low = Number(rangeWithDenom[1]);
    const high = Number(rangeWithDenom[2]);
    const denom = Number(rangeWithDenom[3]);
    if (denom > 0) {
      return round2((((low + high) / 2) / denom) * maxScore);
    }
  }

  const singleWithDenom = text.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
  if (singleWithDenom) {
    const num = Number(singleWithDenom[1]);
    const denom = Number(singleWithDenom[2]);
    if (denom > 0) {
      return round2((num / denom) * maxScore);
    }
  }

  const pctMatch = text.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pctMatch) {
    return round2((Number(pctMatch[1]) / 100) * maxScore);
  }

  const numOnly = Number(text);
  if (Number.isFinite(numOnly) && numOnly >= 0) {
    return round2(numOnly);
  }
  return null;
}

function assertTrackRow(db: Database.Database, trackId: string): GoalTrackRow {
  const clean = (trackId || "").trim();
  if (!clean) {
    throw new CutoffRoiError("trackId is required.", 400, "MISSING_TRACK_ID");
  }
  const row = db
    .prepare("SELECT * FROM goal_tracks WHERE id = ? LIMIT 1")
    .get(clean) as GoalTrackRow | undefined;
  if (!row) {
    throw new CutoffRoiError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }
  return row;
}

function runInTx<T>(db: Database.Database, fn: () => T): T {
  if (db.inTransaction) return fn();
  return db.transaction(fn)();
}

function weightedAverage(
  items: Array<{ value: number; weight: number }>
): number {
  if (items.length === 0) return 0;
  let weightSum = 0;
  let weightedSum = 0;
  for (const item of items) {
    const w = Number.isFinite(item.weight) && item.weight > 0 ? item.weight : 0;
    weightSum += w;
    weightedSum += w * item.value;
  }
  if (weightSum > 0) {
    return weightedSum / weightSum;
  }
  return items.reduce((acc, item) => acc + item.value, 0) / items.length;
}

/**
 * Computes deterministic Cut-Off Trajectory Projections and ROI-ranked leaf nodes
 * with automatic prerequisite promotion.
 */
export function computeCutoffRoiSummary(
  trackId: string,
  opts?: { focusStageId?: string | null; asOfDate?: string },
  dbOverride?: Database.Database
): CutoffTrajectorySummary {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, trackId);
  const asOfIso = normalizeIsoDate(opts?.asOfDate);
  const asOfDay = toUtcDayNumber(asOfIso)!;
  const focusStageId = opts?.focusStageId?.trim() || null;

  const stages = db
    .prepare(
      "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC"
    )
    .all(track.id) as ExamStageRow[];

  const sections = db
    .prepare(
      "SELECT * FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC"
    )
    .all(track.id) as ExamSectionRow[];

  const objectives = db
    .prepare(
      "SELECT * FROM objectives WHERE track_id = ? ORDER BY created_at ASC"
    )
    .all(track.id) as ObjectiveRow[];

  const allNodes = db
    .prepare(
      "SELECT * FROM syllabus_nodes WHERE track_id = ? ORDER BY order_index ASC, title ASC"
    )
    .all(track.id) as SyllabusNodeRow[];

  const stageNodeTargets = db
    .prepare(
      `SELECT snt.*
       FROM stage_node_targets snt
       JOIN syllabus_nodes sn ON sn.id = snt.syllabus_node_id
       WHERE sn.track_id = ?`
    )
    .all(track.id) as StageNodeTargetRow[];

  const prereqEdges = db
    .prepare(
      `SELECT id, from_node_id, to_node_id, relation_type
       FROM syllabus_node_edges
       WHERE track_id = ? AND relation_type = 'prerequisite'`
    )
    .all(track.id) as SyllabusEdgeRow[];

  const mockAttempts = db
    .prepare(
      `SELECT id, stage_id, raw_score, scaled_score, max_score, qualified, created_at
       FROM exam_mock_attempts
       WHERE track_id = ?
       ORDER BY created_at DESC`
    )
    .all(track.id) as MockAttemptRow[];

  const attemptWindows = db
    .prepare(
      `SELECT aw.stage_id, aw.exam_date
       FROM attempt_windows aw
       JOIN exam_stages es ON es.id = aw.stage_id
       WHERE es.track_id = ? AND aw.exam_date IS NOT NULL
       ORDER BY aw.order_index ASC`
    )
    .all(track.id) as Array<{ stage_id: string; exam_date: string }>;

  const earliestWindowDateByStage = new Map<string, string>();
  for (const w of attemptWindows) {
    const day = toUtcDayNumber(w.exam_date);
    if (day === null) continue;
    const prev = earliestWindowDateByStage.get(w.stage_id);
    if (!prev || (day >= asOfDay && (toUtcDayNumber(prev)! < asOfDay || day < toUtcDayNumber(prev)!))) {
      earliestWindowDateByStage.set(w.stage_id, w.exam_date);
    }
  }

  // Leaf nodes: nodes that have no children in syllabus_nodes
  const parentIds = new Set<string>();
  const nodeById = new Map<string, SyllabusNodeRow>();
  for (const n of allNodes) {
    nodeById.set(n.id, n);
    if (n.parent_id && n.parent_id !== n.id) {
      parentIds.add(n.parent_id);
    }
  }
  const leafNodes = allNodes.filter((n) => !parentIds.has(n.id));
  const leafIdSet = new Set(leafNodes.map((n) => n.id));

  // Stage day calculations & nearest upcoming stage urgency factor
  const stageDaysMap = new Map<string, number | null>();
  const upcomingStageDays: number[] = [];

  for (const st of stages) {
    const candidateDate =
      st.stage_date ||
      earliestWindowDateByStage.get(st.id) ||
      (stages.length === 1 ? track.target_date : null);
    const stDay = toUtcDayNumber(candidateDate);
    const daysRem = stDay !== null ? stDay - asOfDay : null;
    stageDaysMap.set(st.id, daysRem);
    if (daysRem !== null && daysRem >= 0) {
      upcomingStageDays.push(daysRem);
    }
  }

  if (upcomingStageDays.length === 0 && track.target_date) {
    const trackDay = toUtcDayNumber(track.target_date);
    if (trackDay !== null && trackDay - asOfDay >= 0) {
      upcomingStageDays.push(trackDay - asOfDay);
    }
  }

  const nearestUpcomingDays =
    upcomingStageDays.length > 0 ? Math.min(...upcomingStageDays) : null;
  const urgencyFactor = computeUrgencyFactor(nearestUpcomingDays);

  // Build stage projections
  const trackConfig = safeParseJson<Record<string, unknown>>(track.config_json, {});
  const configBaselines = Array.isArray(trackConfig.cutoff_baselines)
    ? (trackConfig.cutoff_baselines as Array<Record<string, unknown>>)
    : [];

  const rootObjective =
    objectives.find((o) => o.parent_objective_id === null) ?? null;

  const sectionsByStage = new Map<string, ExamSectionRow[]>();
  for (const sec of sections) {
    const list = sectionsByStage.get(sec.stage_id) ?? [];
    list.push(sec);
    sectionsByStage.set(sec.stage_id, list);
  }

  const targetsByStage = new Map<string, StageNodeTargetRow[]>();
  const targetByStageAndNode = new Map<string, StageNodeTargetRow>();
  for (const t of stageNodeTargets) {
    const list = targetsByStage.get(t.stage_id) ?? [];
    list.push(t);
    targetsByStage.set(t.stage_id, list);
    targetByStageAndNode.set(`${t.stage_id}::${t.syllabus_node_id}`, t);
  }

  interface InternalStageSummary extends CutoffStageProjection {
    countsTowardMerit: boolean;
  }

  const stageSummaries: InternalStageSummary[] = stages.map((st, idx) => {
    const stSections = sectionsByStage.get(st.id) ?? [];
    const activeSections = stSections.filter((s) => !s.is_exempt && !s.is_optional);
    const fallbackSections = stSections.filter((s) => !s.is_exempt);
    const baseSections = activeSections.length > 0 ? activeSections : fallbackSections;

    const meritSections = baseSections.filter((s) => {
      const sr = safeParseJson<Record<string, unknown>>(s.scoring_rules_json, {});
      return sr.is_qualifying_only !== true;
    });
    const scoringSections = meritSections.length > 0 ? meritSections : baseSections;

    let maxScore = 0;
    for (const sec of scoringSections) {
      if (typeof sec.marks_weight === "number" && Number.isFinite(sec.marks_weight) && sec.marks_weight > 0) {
        maxScore += sec.marks_weight;
      } else if (typeof sec.question_count === "number" && sec.question_count > 0) {
        const sr = safeParseJson<Record<string, unknown>>(sec.scoring_rules_json, {});
        const cm = typeof sr.correct_marks === "number" && sr.correct_marks > 0 ? sr.correct_marks : 1;
        maxScore += sec.question_count * cm;
      }
    }
    if (maxScore <= 0) {
      const cfgMax = Number(trackConfig.total_marks);
      maxScore = Number.isFinite(cfgMax) && cfgMax > 0 && stages.length === 1 ? cfgMax : 100;
    }
    maxScore = round2(maxScore);

    // Weighted leaf readiness ratio for this stage
    const stTargets = (targetsByStage.get(st.id) ?? []).filter((t) =>
      leafIdSet.has(t.syllabus_node_id)
    );
    let weightedReadinessRatio = 0;
    if (stTargets.length > 0) {
      weightedReadinessRatio = weightedAverage(
        stTargets.map((t) => ({
          value: clampMaturity(t.stage_maturity_level) / 4,
          weight: nodeById.get(t.syllabus_node_id)?.weight ?? 1,
        }))
      );
    } else {
      const stageSubjectIds = new Set(
        stSections.map((s) => s.subject_id).filter((sid): sid is string => Boolean(sid))
      );
      const subjectLeaves =
        stageSubjectIds.size > 0
          ? leafNodes.filter((l) => l.subject_id && stageSubjectIds.has(l.subject_id))
          : [];
      const relevantLeaves = subjectLeaves.length > 0 ? subjectLeaves : leafNodes;
      if (relevantLeaves.length > 0) {
        weightedReadinessRatio = weightedAverage(
          relevantLeaves.map((l) => ({
            value: clampMaturity(l.maturity_level) / 4,
            weight: l.weight,
          }))
        );
      }
    }

    // Recent exam_mock_attempts ratio for this stage
    const stageMocks = mockAttempts
      .filter(
        (m) =>
          m.stage_id === st.id ||
          (m.stage_id === null && stages.length === 1)
      )
      .slice(0, 3);
    const mockRatios: number[] = [];
    for (const m of stageMocks) {
      const score = m.scaled_score ?? m.raw_score;
      const denom = m.max_score && m.max_score > 0 ? m.max_score : maxScore;
      if (score !== null && Number.isFinite(score) && denom > 0) {
        mockRatios.push(Math.max(0, Math.min(1, score / denom)));
      }
    }
    let mockRatio: number | null = null;
    if (mockRatios.length > 0) {
      const weights = [0.5, 0.3, 0.2];
      let wSum = 0;
      let valSum = 0;
      mockRatios.forEach((r, i) => {
        const w = weights[i] ?? 0.2;
        wSum += w;
        valSum += r * w;
      });
      mockRatio = valSum / wSum;
    }

    const effectiveReadiness =
      mockRatio !== null && leafNodes.length > 0
        ? 0.45 * weightedReadinessRatio + 0.55 * mockRatio
        : mockRatio !== null
          ? mockRatio
          : weightedReadinessRatio;

    const currentProjectedScore = round2(effectiveReadiness * maxScore);

    // Cutoff, safety buffer & target score resolution
    const stageObj =
      objectives.find((o) => o.stage_id === st.id && o.parent_objective_id !== null) ??
      objectives.find((o) => o.stage_id === st.id) ??
      (stages.length === 1 ? rootObjective : null);

    const gateRules = safeParseJson<Record<string, unknown>>(st.gate_rules_json, {});
    const countsTowardMerit = gateRules.counts_toward_merit !== false;

    let historicalCutoff: number | null =
      stageObj?.historical_cutoff !== null &&
      stageObj?.historical_cutoff !== undefined &&
      Number.isFinite(Number(stageObj.historical_cutoff))
        ? round2(Number(stageObj.historical_cutoff))
        : null;

    if (historicalCutoff === null) {
      const stLower = st.title.toLowerCase();
      const matchingBaseline =
        configBaselines.find((b) => {
          const sk = typeof b.stage_key === "string" ? b.stage_key.toLowerCase() : "";
          const lbl = typeof b.label === "string" ? b.label.toLowerCase() : "";
          return (
            (sk && (stLower.includes(sk) || sk.includes(stLower))) ||
            (lbl && lbl.includes(stLower))
          );
        }) ?? (stages.length === 1 ? configBaselines[configBaselines.length - 1] : configBaselines[idx]);
      if (matchingBaseline) {
        historicalCutoff = parseCutoffBaselineScore(
          matchingBaseline.score_or_percent ?? matchingBaseline.score,
          maxScore
        );
      }
    }

    if (
      historicalCutoff === null &&
      typeof gateRules.qualifying_min_percent === "number" &&
      gateRules.qualifying_min_percent > 0
    ) {
      historicalCutoff = round2((gateRules.qualifying_min_percent / 100) * maxScore);
    }

    const safetyBuffer =
      stageObj && Number.isFinite(Number(stageObj.safety_buffer))
        ? round2(Number(stageObj.safety_buffer))
        : historicalCutoff !== null
          ? round2(Math.min(15, maxScore * 0.08))
          : 0;

    let targetScore: number | null =
      stageObj?.target_score !== null &&
      stageObj?.target_score !== undefined &&
      Number.isFinite(Number(stageObj.target_score))
        ? round2(Number(stageObj.target_score))
        : null;

    if (targetScore === null && historicalCutoff !== null) {
      targetScore = Math.min(maxScore, round2(historicalCutoff + safetyBuffer));
    }

    const marginVsTarget =
      targetScore !== null ? round2(currentProjectedScore - targetScore) : null;

    return {
      stageId: st.id,
      stageTitle: st.title,
      stageKind: st.stage_kind,
      maxScore,
      historicalCutoff,
      safetyBuffer,
      targetScore,
      currentProjectedScore,
      marginVsTarget,
      weightedReadinessRatio: round4(weightedReadinessRatio),
      daysRemaining: stageDaysMap.get(st.id) ?? null,
      countsTowardMerit,
    };
  });

  const publicStages: CutoffStageProjection[] = stageSummaries.map((s) => ({
    stageId: s.stageId,
    stageTitle: s.stageTitle,
    stageKind: s.stageKind,
    maxScore: s.maxScore,
    historicalCutoff: s.historicalCutoff,
    safetyBuffer: s.safetyBuffer,
    targetScore: s.targetScore,
    currentProjectedScore: s.currentProjectedScore,
    marginVsTarget: s.marginVsTarget,
    weightedReadinessRatio: s.weightedReadinessRatio,
    daysRemaining: s.daysRemaining,
  }));

  // Overall score & margin
  const meritStages = stageSummaries.filter((s) => s.countsTowardMerit);
  const overallStagePool = meritStages.length > 0 ? meritStages : stageSummaries;

  let overallProjectedScore = 0;
  let overallTargetScore: number | null = null;
  let relevantTotalMaxScore = 100;

  if (overallStagePool.length > 0) {
    overallProjectedScore = round2(
      overallStagePool.reduce((acc, s) => acc + s.currentProjectedScore, 0)
    );
    relevantTotalMaxScore = overallStagePool.reduce((acc, s) => acc + s.maxScore, 0);
    if (
      rootObjective?.target_score !== null &&
      rootObjective?.target_score !== undefined &&
      Number.isFinite(Number(rootObjective.target_score))
    ) {
      overallTargetScore = round2(Number(rootObjective.target_score));
    } else {
      const stagesWithTarget = overallStagePool.filter((s) => s.targetScore !== null);
      if (stagesWithTarget.length > 0) {
        overallTargetScore = round2(
          stagesWithTarget.reduce((acc, s) => acc + (s.targetScore ?? 0), 0)
        );
      } else if (
        rootObjective?.historical_cutoff !== null &&
        rootObjective?.historical_cutoff !== undefined
      ) {
        overallTargetScore = round2(
          Number(rootObjective.historical_cutoff) + Number(rootObjective.safety_buffer ?? 0)
        );
      }
    }
  } else {
    const overallLeafRatio =
      leafNodes.length > 0
        ? weightedAverage(
            leafNodes.map((l) => ({
              value: clampMaturity(l.maturity_level) / 4,
              weight: l.weight,
            }))
          )
        : 0;
    overallProjectedScore = round2(overallLeafRatio * 100);
    if (rootObjective?.target_score !== null && rootObjective?.target_score !== undefined) {
      overallTargetScore = round2(Number(rootObjective.target_score));
    } else if (
      rootObjective?.historical_cutoff !== null &&
      rootObjective?.historical_cutoff !== undefined
    ) {
      overallTargetScore = round2(
        Number(rootObjective.historical_cutoff) + Number(rootObjective.safety_buffer ?? 0)
      );
    }
  }

  const overallMargin =
    overallTargetScore !== null ? round2(overallProjectedScore - overallTargetScore) : null;

  // Leaf ROI scoring
  const totalLeafWeight = leafNodes.reduce(
    (acc, n) => acc + (Number.isFinite(n.weight) && n.weight > 0 ? n.weight : 0),
    0
  );
  const focusStageMaxScore = focusStageId
    ? stageSummaries.find((s) => s.stageId === focusStageId)?.maxScore ?? relevantTotalMaxScore
    : relevantTotalMaxScore;

  const baseRanked: CutoffRoiNodeRank[] = leafNodes.map((node) => {
    const estimatedHours = Math.max(0.5, (Number(node.estimated_minutes) || 60) / 60);
    const nodeMaturity = clampMaturity(node.maturity_level);
    let effectiveStageMaturity: number = nodeMaturity;
    if (focusStageId) {
      const target = targetByStageAndNode.get(`${focusStageId}::${node.id}`);
      if (target) {
        effectiveStageMaturity = clampMaturity(target.stage_maturity_level);
      }
    }
    const weight = Number.isFinite(node.weight) ? Number(node.weight) : 1;
    const rawRoi = (weight * (4 - effectiveStageMaturity) * urgencyFactor) / estimatedHours;
    const roiScore = round4(rawRoi);
    const upsideFraction = Math.max(0, 4 - effectiveStageMaturity) / 4;
    const expectedMarksGain =
      totalLeafWeight > 0 && focusStageMaxScore > 0
        ? round2((weight / totalLeafWeight) * focusStageMaxScore * upsideFraction)
        : round2(weight * upsideFraction);

    return {
      nodeId: node.id,
      title: node.title,
      parentTitle: node.parent_id ? nodeById.get(node.parent_id)?.title ?? null : null,
      subjectId: node.subject_id ?? null,
      nodeKind:
        node.node_kind === "skill_competency" ? "skill_competency" : "knowledge_topic",
      weight,
      maturityLevel: nodeMaturity,
      effectiveStageMaturity,
      urgencyFactor,
      estimatedHours: round2(estimatedHours),
      roiScore,
      expectedMarksGain,
      sourceCount: Number(node.source_count ?? 0),
      blockedByPrerequisiteIds: [],
      promotedForPrerequisiteOfNodeIds: [],
    };
  });

  // Sort base descending by ROI
  const orderIndexMap = new Map(leafNodes.map((n) => [n.id, n.order_index]));
  baseRanked.sort((a, b) => {
    if (b.roiScore !== a.roiScore) return b.roiScore - a.roiScore;
    if (b.weight !== a.weight) return b.weight - a.weight;
    const oa = orderIndexMap.get(a.nodeId) ?? 0;
    const ob = orderIndexMap.get(b.nodeId) ?? 0;
    if (oa !== ob) return oa - ob;
    return a.title.localeCompare(b.title);
  });

  const rankById = new Map(baseRanked.map((r) => [r.nodeId, r]));
  const baseIndex = new Map(baseRanked.map((r, i) => [r.nodeId, i]));

  // Annotate prerequisite blockers & promotions where upstream prerequisite maturity_level < 2
  for (const edge of prereqEdges) {
    if (edge.from_node_id === edge.to_node_id) continue;
    const upstreamRaw = nodeById.get(edge.from_node_id);
    const upstreamRank = rankById.get(edge.from_node_id);
    const downstreamRank = rankById.get(edge.to_node_id);
    if (!upstreamRaw || !downstreamRank) continue;

    if (clampMaturity(upstreamRaw.maturity_level) < 2) {
      if (!downstreamRank.blockedByPrerequisiteIds.includes(upstreamRaw.id)) {
        downstreamRank.blockedByPrerequisiteIds.push(upstreamRaw.id);
      }
      if (
        upstreamRank &&
        !upstreamRank.promotedForPrerequisiteOfNodeIds.includes(downstreamRank.nodeId)
      ) {
        upstreamRank.promotedForPrerequisiteOfNodeIds.push(downstreamRank.nodeId);
      }
    }
  }

  // Promote upstream prerequisites (maturity_level < 2) directly ahead of their downstream node
  const topRoiNodes: CutoffRoiNodeRank[] = [];
  const placed = new Set<string>();
  const visiting = new Set<string>();

  const placeWithPrereqs = (nodeId: string) => {
    if (placed.has(nodeId) || visiting.has(nodeId)) return;
    const item = rankById.get(nodeId);
    if (!item) return;

    visiting.add(nodeId);
    const unplacedPrereqs = item.blockedByPrerequisiteIds
      .filter((pid) => rankById.has(pid) && !placed.has(pid))
      .sort((a, b) => (baseIndex.get(a) ?? 0) - (baseIndex.get(b) ?? 0));

    for (const pid of unplacedPrereqs) {
      placeWithPrereqs(pid);
    }
    visiting.delete(nodeId);

    if (!placed.has(nodeId)) {
      placed.add(nodeId);
      topRoiNodes.push(item);
    }
  };

  for (const item of baseRanked) {
    placeWithPrereqs(item.nodeId);
  }

  return {
    trackId: track.id,
    overallProjectedScore,
    overallTargetScore,
    overallMargin,
    stages: publicStages,
    topRoiNodes,
  };
}

function hydrateCadenceBlockRows(
  db: Database.Database,
  rows: CadenceBlockRow[]
): CadenceBlock[] {
  const nodeIds = new Set<string>();
  const parsedIdsPerRow = rows.map((r) => {
    const arr = safeParseJson<unknown[]>(r.syllabus_node_ids_json, []);
    const ids = arr.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
    for (const nid of ids) nodeIds.add(nid);
    return ids;
  });

  const titleById = new Map<string, string>();
  if (nodeIds.size > 0) {
    const ids = Array.from(nodeIds);
    const ph = ids.map(() => "?").join(",");
    const nodeRows = db
      .prepare(`SELECT id, title FROM syllabus_nodes WHERE id IN (${ph})`)
      .all(...ids) as Array<{ id: string; title: string }>;
    for (const nr of nodeRows) {
      titleById.set(nr.id, nr.title);
    }
  }

  return rows.map((r, i) => {
    const ids = parsedIdsPerRow[i];
    return {
      id: r.id,
      track_id: r.track_id,
      objective_id: r.objective_id ?? null,
      horizon: (VALID_HORIZONS.has(r.horizon as CadenceHorizon)
        ? r.horizon
        : "daily") as CadenceHorizon,
      block_kind: r.block_kind as CadenceBlockKind,
      effort_bucket: r.effort_bucket as EffortBucket,
      scheduled_date: r.scheduled_date,
      planned_minutes: Number(r.planned_minutes ?? 0),
      actual_minutes: Number(r.actual_minutes ?? 0),
      syllabus_node_ids_json: r.syllabus_node_ids_json,
      status: (VALID_STATUSES.has(r.status as CadenceBlockStatus)
        ? r.status
        : "pending") as CadenceBlockStatus,
      yield_delta_json: r.yield_delta_json,
      completed_at: r.completed_at ?? null,
      syllabus_node_ids: ids,
      node_titles: ids.map((id) => titleById.get(id) ?? id),
    };
  });
}

function allocateIntegerMinutes(
  totalMinutes: number,
  ratios: number[],
  minEach = 5
): number[] {
  const safeTotal = Math.max(ratios.length, Math.round(totalMinutes));
  const raw = ratios.map((r) => r * safeTotal);
  const base = raw.map((v) => Math.floor(v));
  let remainder = safeTotal - base.reduce((a, b) => a + b, 0);
  const remainders = raw
    .map((v, idx) => ({ idx, frac: v - base[idx] }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < remainders.length && remainder > 0; i += 1) {
    base[remainders[i].idx] += 1;
    remainder -= 1;
  }
  if (safeTotal >= ratios.length * minEach) {
    // Ensure every block has at least minEach minutes while preserving sum
    for (let i = 0; i < base.length; i += 1) {
      if (base[i] < minEach) {
        let deficit = minEach - base[i];
        base[i] = minEach;
        while (deficit > 0) {
          const donorIdx = base.findIndex((m, j) => j !== i && m > minEach);
          if (donorIdx === -1) break;
          base[donorIdx] -= 1;
          deficit -= 1;
        }
      }
    }
  }
  return base;
}

function isGrowingSyllabusNode(
  node: CutoffRoiNodeRank,
  caSubjectIds: Set<string>
): boolean {
  if (node.subjectId && caSubjectIds.has(node.subjectId)) return true;
  const text = `${node.title} ${node.parentTitle ?? ""}`.toLowerCase();
  return /\b(current\s+affairs|case\s+law|general\s+knowledge|gk|recent\s+judg(?:e)?ments?|legislation|amendments?|policy\s+updates?|gazette)\b/i.test(
    text
  );
}

/**
 * Deterministically generates and persists proportional cadence blocks across
 * daily, weekly, monthly, quarterly, and final_weeks horizons based on
 * weekday/weekend bandwidth and Cut-Off ROI ranking.
 */
export function generateCadenceBlocks(
  params: {
    trackId: string;
    horizon?: CadenceHorizon | "all";
    baseDate?: string;
    replacePending?: boolean;
  },
  dbOverride?: Database.Database
): CadenceBlock[] {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, params.trackId);
  const baseDate = normalizeIsoDate(params.baseDate);
  const requestedHorizon = params.horizon ?? "all";
  if (requestedHorizon !== "all" && !VALID_HORIZONS.has(requestedHorizon)) {
    throw new CutoffRoiError(
      `Invalid cadence horizon: ${String(requestedHorizon)}`,
      400,
      "INVALID_HORIZON"
    );
  }
  const replacePending = params.replacePending !== false;

  // Read weekday/weekend budget from root objective_versions, fallback goal_tracks.daily_minutes
  const rootObj = db
    .prepare(
      `SELECT id, active_version_id
       FROM objectives
       WHERE track_id = ? AND parent_objective_id IS NULL
       ORDER BY created_at ASC
       LIMIT 1`
    )
    .get(track.id) as { id: string; active_version_id: string | null } | undefined;

  let bandwidthRow: ObjectiveVersionBandwidthRow | undefined;
  if (rootObj?.active_version_id) {
    bandwidthRow = db
      .prepare(
        `SELECT daily_minutes_weekday, daily_minutes_weekend
         FROM objective_versions
         WHERE id = ? LIMIT 1`
      )
      .get(rootObj.active_version_id) as ObjectiveVersionBandwidthRow | undefined;
  }
  if (!bandwidthRow && rootObj?.id) {
    bandwidthRow = db
      .prepare(
        `SELECT daily_minutes_weekday, daily_minutes_weekend
         FROM objective_versions
         WHERE objective_id = ?
         ORDER BY version_number DESC
         LIMIT 1`
      )
      .get(rootObj.id) as ObjectiveVersionBandwidthRow | undefined;
  }

  const fallbackDaily = Math.max(15, Number(track.daily_minutes) || 120);
  const dailyWeekday = Math.max(
    15,
    Number(bandwidthRow?.daily_minutes_weekday ?? fallbackDaily)
  );
  const dailyWeekend = Math.max(
    15,
    Number(bandwidthRow?.daily_minutes_weekend ?? fallbackDaily)
  );

  const isWeekend = isWeekendIsoDate(baseDate);
  const dayBudget = isWeekend ? dailyWeekend : dailyWeekday;
  const weeklyBudget = dailyWeekday * 5 + dailyWeekend * 2;
  const avgDailyBudget = weeklyBudget / 7;

  // Determine current_affairs subjects attached to this track
  const caSubjRows = db
    .prepare(
      `SELECT DISTINCT s.id
       FROM subjects s
       WHERE s.subject_mode = 'current_affairs'
         AND (
           s.id IN (SELECT subject_id FROM track_subjects WHERE track_id = ?)
           OR s.id IN (SELECT subject_id FROM exam_sections WHERE track_id = ? AND subject_id IS NOT NULL)
           OR s.id IN (SELECT subject_id FROM syllabus_nodes WHERE track_id = ? AND subject_id IS NOT NULL)
         )`
    )
    .all(track.id, track.id, track.id) as Array<{ id: string }>;
  const caSubjectIds = new Set(caSubjRows.map((r) => r.id));

  const roiSummary = computeCutoffRoiSummary(track.id, { asOfDate: baseDate }, db);
  const ranked = roiSummary.topRoiNodes;

  const growingNodes = ranked.filter((n) => isGrowingSyllabusNode(n, caSubjectIds));
  const staticNodes = ranked.filter((n) => !isGrowingSyllabusNode(n, caSubjectIds));

  const activeStatic =
    staticNodes.filter((n) => n.effectiveStageMaturity < 4).length > 0
      ? staticNodes.filter((n) => n.effectiveStageMaturity < 4)
      : staticNodes;
  const activeGrowing =
    growingNodes.filter((n) => n.effectiveStageMaturity < 4).length > 0
      ? growingNodes.filter((n) => n.effectiveStageMaturity < 4)
      : growingNodes;

  const staticIds = (activeStatic.length > 0 ? activeStatic : ranked)
    .slice(0, 3)
    .map((n) => n.nodeId);
  const growingIds = activeGrowing.slice(0, 3).map((n) => n.nodeId);

  const revisionPool = ranked.filter((n) => n.maturityLevel >= 1);
  const revisionIds = (revisionPool.length > 0 ? revisionPool : ranked)
    .slice(0, 3)
    .map((n) => n.nodeId);

  const dppIds = (revisionPool.length > 0 ? revisionPool : ranked)
    .slice(0, 3)
    .map((n) => n.nodeId);

  const mockIds = ranked.slice(0, 5).map((n) => n.nodeId);

  // Red-sheet / sharpen pool: nodes with existing practice/accuracy metrics or lowest maturity
  const nodeMetaRows = db
    .prepare(
      `SELECT id, accuracy_percent, avg_sec_per_q, maturity_level
       FROM syllabus_nodes WHERE track_id = ?`
    )
    .all(track.id) as Array<{
    id: string;
    accuracy_percent: number;
    avg_sec_per_q: number;
    maturity_level: number;
  }>;
  const metaMap = new Map(nodeMetaRows.map((r) => [r.id, r]));
  const sharpenCandidates = [...ranked].sort((a, b) => {
    const ma = metaMap.get(a.nodeId);
    const mb = metaMap.get(b.nodeId);
    const accA = ma && ma.accuracy_percent > 0 ? ma.accuracy_percent : 101;
    const accB = mb && mb.accuracy_percent > 0 ? mb.accuracy_percent : 101;
    if (accA !== accB) return accA - accB;
    return b.roiScore - a.roiScore;
  });
  const sharpenIds = sharpenCandidates.slice(0, 3).map((n) => n.nodeId);

  // Determine Final Weeks date based on nearest stage or +14d
  const upcomingStageDays = roiSummary.stages
    .map((s) => s.daysRemaining)
    .filter((d): d is number => d !== null && d > 0);
  const nearestDays =
    upcomingStageDays.length > 0 ? Math.min(...upcomingStageDays) : null;
  const finalWeeksDate =
    nearestDays !== null
      ? addDaysIso(baseDate, Math.max(1, nearestDays - 14))
      : addDaysIso(baseDate, 14);

  interface BlockBlueprint {
    horizon: CadenceHorizon;
    blockKind: CadenceBlockKind;
    effortBucket: EffortBucket;
    scheduledDate: string;
    plannedMinutes: number;
    nodeIds: string[];
    label: string;
  }

  const blueprints: BlockBlueprint[] = [];

  const targetHorizons: CadenceHorizon[] =
    requestedHorizon === "all"
      ? ["daily", "weekly", "monthly", "quarterly", "final_weeks"]
      : [requestedHorizon];

  if (targetHorizons.includes("daily")) {
    const hasGrowing = growingIds.length > 0 || caSubjectIds.size > 0;
    const ratios = hasGrowing
      ? [0.45, 0.15, 0.2, 0.2]
      : [0.5, 0.1, 0.2, 0.2];
    const [mStatic, mGrowing, mRev, mDpp] = allocateIntegerMinutes(dayBudget, ratios);

    blueprints.push(
      {
        horizon: "daily",
        blockKind: "static_study",
        effortBucket: "acquire",
        scheduledDate: baseDate,
        plannedMinutes: mStatic,
        nodeIds: staticIds,
        label: "Core Static Acquisition",
      },
      {
        horizon: "daily",
        blockKind: "growing_syllabus",
        effortBucket: "acquire",
        scheduledDate: baseDate,
        plannedMinutes: mGrowing,
        nodeIds: growingIds,
        label: "Growing Syllabus & Current Affairs",
      },
      {
        horizon: "daily",
        blockKind: "spaced_revision",
        effortBucket: "consolidate",
        scheduledDate: baseDate,
        plannedMinutes: mRev,
        nodeIds: revisionIds,
        label: "Daily Spaced Recall",
      },
      {
        horizon: "daily",
        blockKind: "dpp",
        effortBucket: "verify",
        scheduledDate: baseDate,
        plannedMinutes: mDpp,
        nodeIds: dppIds,
        label: "Daily Practice Problems (DPP)",
      }
    );
  }

  if (targetHorizons.includes("weekly")) {
    const weeklyDate = addDaysIso(baseDate, 6);
    const weeklyAllocTotal = Math.max(45, Math.round(weeklyBudget * 0.34));
    const [mSweep, mSectional, mRed] = allocateIntegerMinutes(
      weeklyAllocTotal,
      [0.42, 0.36, 0.22],
      10
    );
    blueprints.push(
      {
        horizon: "weekly",
        blockKind: "spaced_revision",
        effortBucket: "consolidate",
        scheduledDate: weeklyDate,
        plannedMinutes: mSweep,
        nodeIds: revisionIds,
        label: "7-Day Spaced Revision Sweep",
      },
      {
        horizon: "weekly",
        blockKind: "weekly_sectional",
        effortBucket: "verify",
        scheduledDate: weeklyDate,
        plannedMinutes: mSectional,
        nodeIds: mockIds,
        label: "Weekly Timed Sectional",
      },
      {
        horizon: "weekly",
        blockKind: "red_sheet_review",
        effortBucket: "sharpen",
        scheduledDate: weeklyDate,
        plannedMinutes: mRed,
        nodeIds: sharpenIds,
        label: "Weekly Red-Sheet Error Review",
      }
    );
  }

  if (targetHorizons.includes("monthly")) {
    const monthlyDate = addDaysIso(baseDate, 28);
    const monthlyAllocTotal = Math.max(60, Math.round(avgDailyBudget * 4.2));
    const [mRev, mGrowing, mCum] = allocateIntegerMinutes(
      monthlyAllocTotal,
      [0.35, 0.25, 0.4],
      15
    );
    blueprints.push(
      {
        horizon: "monthly",
        blockKind: "spaced_revision",
        effortBucket: "consolidate",
        scheduledDate: monthlyDate,
        plannedMinutes: mRev,
        nodeIds: revisionIds,
        label: "Monthly Consolidation Pass",
      },
      {
        horizon: "monthly",
        blockKind: "growing_syllabus",
        effortBucket: "consolidate",
        scheduledDate: monthlyDate,
        plannedMinutes: mGrowing,
        nodeIds: growingIds,
        label: "Monthly Growing Syllabus Digest",
      },
      {
        horizon: "monthly",
        blockKind: "monthly_cumulative",
        effortBucket: "verify",
        scheduledDate: monthlyDate,
        plannedMinutes: mCum,
        nodeIds: mockIds,
        label: "Monthly Cumulative Exam Test",
      }
    );
  }

  if (targetHorizons.includes("quarterly")) {
    const quarterlyDate = addDaysIso(baseDate, 84);
    const quarterlyAllocTotal = Math.max(60, Math.round(avgDailyBudget * 2.8));
    const [mMock, mRed] = allocateIntegerMinutes(
      quarterlyAllocTotal,
      [0.65, 0.35],
      15
    );
    blueprints.push(
      {
        horizon: "quarterly",
        blockKind: "exam_slot_mock",
        effortBucket: "verify",
        scheduledDate: quarterlyDate,
        plannedMinutes: mMock,
        nodeIds: mockIds,
        label: "Full Dress-Rehearsal Exam-Slot Mock",
      },
      {
        horizon: "quarterly",
        blockKind: "red_sheet_review",
        effortBucket: "consolidate",
        scheduledDate: quarterlyDate,
        plannedMinutes: mRed,
        nodeIds: sharpenIds,
        label: "Quarterly Red-Sheet Debrief",
      }
    );
  }

  if (targetHorizons.includes("final_weeks")) {
    const finalAllocTotal = Math.max(60, Math.round(avgDailyBudget * 3.5));
    const [mRapid, mMock, mSharpen] = allocateIntegerMinutes(
      finalAllocTotal,
      [0.36, 0.42, 0.22],
      15
    );
    blueprints.push(
      {
        horizon: "final_weeks",
        blockKind: "spaced_revision",
        effortBucket: "consolidate",
        scheduledDate: finalWeeksDate,
        plannedMinutes: mRapid,
        nodeIds: revisionIds,
        label: "Final Rapid Passes #2/#3/#4",
      },
      {
        horizon: "final_weeks",
        blockKind: "exam_slot_mock",
        effortBucket: "verify",
        scheduledDate: finalWeeksDate,
        plannedMinutes: mMock,
        nodeIds: mockIds,
        label: "Final Exam-Slot Calibration Mock",
      },
      {
        horizon: "final_weeks",
        blockKind: "red_sheet_review",
        effortBucket: "sharpen",
        scheduledDate: finalWeeksDate,
        plannedMinutes: mSharpen,
        nodeIds: sharpenIds,
        label: "Final Red-Sheet Precision Sweep",
      }
    );
  }

  const insertedIds: string[] = [];
  runInTx(db, () => {
    if (replacePending) {
      if (requestedHorizon === "all") {
        db.prepare(
          "DELETE FROM cadence_blocks WHERE track_id = ? AND status = 'pending'"
        ).run(track.id);
      } else {
        db.prepare(
          "DELETE FROM cadence_blocks WHERE track_id = ? AND horizon = ? AND status = 'pending'"
        ).run(track.id, requestedHorizon);
      }
    }

    const insertStmt = db.prepare(
      `INSERT INTO cadence_blocks (
        id, track_id, objective_id, horizon, block_kind, effort_bucket,
        scheduled_date, planned_minutes, actual_minutes,
        syllabus_node_ids_json, status, yield_delta_json, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'pending', ?, NULL)`
    );

    for (const bp of blueprints) {
      const id = newId();
      insertedIds.push(id);
      const yieldMeta = {
        label: bp.label,
        isWeekend,
        dayBudget,
        dailyWeekday,
        dailyWeekend,
      };
      insertStmt.run(
        id,
        track.id,
        rootObj?.id ?? null,
        bp.horizon,
        bp.blockKind,
        bp.effortBucket,
        bp.scheduledDate,
        bp.plannedMinutes,
        JSON.stringify(bp.nodeIds),
        JSON.stringify(yieldMeta)
      );
    }
  });

  return listTrackCadenceBlocks(
    track.id,
    { horizon: requestedHorizon, autoGenerateIfEmpty: false },
    db
  );
}

/**
 * Lists cadence blocks for a track, optionally auto-generating them if empty.
 */
export function listTrackCadenceBlocks(
  trackId: string,
  opts?: { horizon?: CadenceHorizon | "all"; autoGenerateIfEmpty?: boolean },
  dbOverride?: Database.Database
): CadenceBlock[] {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, trackId);
  const horizon = opts?.horizon ?? "all";
  if (horizon !== "all" && !VALID_HORIZONS.has(horizon)) {
    throw new CutoffRoiError(
      `Invalid cadence horizon: ${String(horizon)}`,
      400,
      "INVALID_HORIZON"
    );
  }

  let rows = (
    horizon === "all"
      ? db
          .prepare(
            "SELECT * FROM cadence_blocks WHERE track_id = ? ORDER BY scheduled_date ASC"
          )
          .all(track.id)
      : db
          .prepare(
            "SELECT * FROM cadence_blocks WHERE track_id = ? AND horizon = ? ORDER BY scheduled_date ASC"
          )
          .all(track.id, horizon)
  ) as CadenceBlockRow[];

  if (rows.length === 0 && opts?.autoGenerateIfEmpty) {
    generateCadenceBlocks(
      { trackId: track.id, horizon, replacePending: false },
      db
    );
    rows = (
      horizon === "all"
        ? db
            .prepare(
              "SELECT * FROM cadence_blocks WHERE track_id = ? ORDER BY scheduled_date ASC"
            )
            .all(track.id)
        : db
            .prepare(
              "SELECT * FROM cadence_blocks WHERE track_id = ? AND horizon = ? ORDER BY scheduled_date ASC"
            )
            .all(track.id, horizon)
    ) as CadenceBlockRow[];
  }

  const hydrated = hydrateCadenceBlockRows(db, rows);
  hydrated.sort((a, b) => {
    if (a.scheduled_date !== b.scheduled_date) {
      return a.scheduled_date.localeCompare(b.scheduled_date);
    }
    const ha = HORIZON_ORDER[a.horizon] ?? 99;
    const hb = HORIZON_ORDER[b.horizon] ?? 99;
    if (ha !== hb) return ha - hb;
    return b.planned_minutes - a.planned_minutes;
  });
  return hydrated;
}

/**
 * Updates a cadence block's execution status and actual minutes logged.
 */
export function updateCadenceBlockStatus(
  trackId: string,
  blockId: string,
  status: CadenceBlockStatus,
  actualMinutes?: number,
  dbOverride?: Database.Database
): CadenceBlock {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, trackId);
  const cleanBlockId = (blockId || "").trim();
  if (!cleanBlockId) {
    throw new CutoffRoiError("blockId is required.", 400, "MISSING_BLOCK_ID");
  }
  if (!VALID_STATUSES.has(status)) {
    throw new CutoffRoiError(
      `Invalid cadence block status: ${String(status)}`,
      400,
      "INVALID_BLOCK_STATUS"
    );
  }

  const existing = db
    .prepare("SELECT * FROM cadence_blocks WHERE id = ? AND track_id = ? LIMIT 1")
    .get(cleanBlockId, track.id) as CadenceBlockRow | undefined;
  if (!existing) {
    throw new CutoffRoiError(
      "Cadence block not found for this track.",
      404,
      "BLOCK_NOT_FOUND"
    );
  }

  let nextActual = Number(existing.actual_minutes ?? 0);
  if (actualMinutes !== undefined) {
    const parsed = Number(actualMinutes);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new CutoffRoiError(
        "actualMinutes must be a non-negative number.",
        400,
        "INVALID_ACTUAL_MINUTES"
      );
    }
    nextActual = Math.round(parsed);
  } else if (status === "completed" && nextActual === 0) {
    nextActual = Number(existing.planned_minutes ?? 0);
  }

  const completedAt =
    status === "completed" ? existing.completed_at ?? nowIso() : null;

  db.prepare(
    `UPDATE cadence_blocks
     SET status = ?, actual_minutes = ?, completed_at = ?
     WHERE id = ? AND track_id = ?`
  ).run(status, nextActual, completedAt, cleanBlockId, track.id);

  const updated = db
    .prepare("SELECT * FROM cadence_blocks WHERE id = ? LIMIT 1")
    .get(cleanBlockId) as CadenceBlockRow;
  return hydrateCadenceBlockRows(db, [updated])[0];
}

/**
 * Rolls overdue incomplete daily blocks (`scheduled_date < asOfDate`) to `'rolled_over'`
 * and schedules condensed catch-up pending blocks on `asOfDate`.
 */
export function rolloverIncompleteDailyBlocks(
  trackId: string,
  asOfDate?: string,
  dbOverride?: Database.Database
): { rolledOverCount: number; blocks: CadenceBlock[] } {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, trackId);
  const todayIso = normalizeIsoDate(asOfDate);

  const overdueRows = db
    .prepare(
      `SELECT * FROM cadence_blocks
       WHERE track_id = ?
         AND horizon = 'daily'
         AND status IN ('pending', 'in_progress')
         AND scheduled_date < ?
       ORDER BY scheduled_date ASC`
    )
    .all(track.id, todayIso) as CadenceBlockRow[];

  if (overdueRows.length > 0) {
    runInTx(db, () => {
      const markRolled = db.prepare(
        "UPDATE cadence_blocks SET status = 'rolled_over' WHERE id = ?"
      );
      const insertCatchup = db.prepare(
        `INSERT INTO cadence_blocks (
          id, track_id, objective_id, horizon, block_kind, effort_bucket,
          scheduled_date, planned_minutes, actual_minutes,
          syllabus_node_ids_json, status, yield_delta_json, completed_at
        ) VALUES (?, ?, ?, 'daily', ?, ?, ?, ?, 0, ?, 'pending', ?, NULL)`
      );

      for (const row of overdueRows) {
        markRolled.run(row.id);
        const remainingMinutes = Math.max(
          10,
          Math.round(
            Math.max(0, Number(row.planned_minutes) - Number(row.actual_minutes)) * 0.85
          )
        );
        const meta = safeParseJson<Record<string, unknown>>(row.yield_delta_json, {});
        insertCatchup.run(
          newId(),
          track.id,
          row.objective_id ?? null,
          row.block_kind,
          row.effort_bucket,
          todayIso,
          remainingMinutes,
          row.syllabus_node_ids_json,
          JSON.stringify({
            ...meta,
            rolledOverFromBlockId: row.id,
            rolledOverFromDate: row.scheduled_date,
          })
        );
      }
    });
  }

  return {
    rolledOverCount: overdueRows.length,
    blocks: listTrackCadenceBlocks(track.id, {}, db),
  };
}
