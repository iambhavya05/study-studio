import type Database from "better-sqlite3";
import { getDb, newId, nowIso } from "@/lib/db";
import {
  createObjectiveRevision,
  listTrackObjectiveHierarchy,
  seedTrackObjectiveHierarchy,
} from "@/lib/accountability/objectives";
import type {
  CadenceBlock,
  CadenceBlockStatus,
  CadenceHorizon,
  CriticalRiskItem,
  FairReviewFactors,
  ObjectiveRecord,
  ObjectiveRevision,
  ObjectiveVersion,
  PivotProposalBundle,
  PivotProposalOption,
  PivotStrategy,
} from "@/types/study-studio-v6-6";

export class DynamicPivotError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "DYNAMIC_PIVOT_ERROR") {
    super(message);
    this.name = "DynamicPivotError";
    this.status = status;
    this.code = code;
  }
}

const VALID_STRATEGIES = new Set<PivotStrategy>([
  "compress",
  "reallocate",
  "re_sequence",
]);

interface GoalTrackRow {
  id: string;
  user_id: string;
  track_type: string;
  title: string;
  objective_statement: string;
  target_date: string | null;
  daily_minutes: number;
  config_json: string;
  status: string;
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
  stage_id: string;
  subject_id: string | null;
  marks_weight: number | null;
  scoring_rules_json: string;
  is_exempt: number;
}

interface SyllabusNodeRow {
  id: string;
  track_id: string;
  subject_id: string | null;
  parent_id: string | null;
  title: string;
  node_kind: "knowledge_topic" | "skill_competency";
  weight: number;
  estimated_minutes: number;
  order_index: number;
  source_count: number;
  maturity_level: number;
}

interface StageNodeTargetRow {
  stage_id: string;
  syllabus_node_id: string;
  stage_maturity_level: number;
}

interface MockAttemptRow {
  id: string;
  stage_id: string | null;
  raw_score: number | null;
  scaled_score: number | null;
  max_score: number | null;
  created_at: string;
}

interface RawCadenceBlockRow {
  id: string;
  track_id: string;
  objective_id: string | null;
  horizon: CadenceHorizon;
  block_kind: CadenceBlock["block_kind"];
  effort_bucket: CadenceBlock["effort_bucket"];
  scheduled_date: string;
  planned_minutes: number;
  actual_minutes: number;
  syllabus_node_ids_json: string;
  status: CadenceBlockStatus;
  yield_delta_json: string;
  completed_at: string | null;
}

interface ScoredLeafNode extends SyllabusNodeRow {
  estimatedHours: number;
  roiScore: number;
  hasOpenRisk: boolean;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function clampMinutes(val: number, minVal: number, maxVal: number): number {
  if (!Number.isFinite(val)) return minVal;
  return Math.min(maxVal, Math.max(minVal, Math.round(val)));
}

function resolveAsOfDate(asOfDate?: string): string {
  if (typeof asOfDate === "string") {
    const m = asOfDate.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
  }
  return nowIso().slice(0, 10);
}

function addDaysIso(isoDate: string, days: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
  }
  const dt = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  );
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
  } catch {
    return [];
  }
}

function safeParseJsonObject(
  raw: string | null | undefined
): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function loadTrackOrThrow(db: Database.Database, trackId: string): GoalTrackRow {
  const trimmed = typeof trackId === "string" ? trackId.trim() : "";
  if (!trimmed) {
    throw new DynamicPivotError("trackId is required.", 400, "MISSING_TRACK_ID");
  }
  const row = db
    .prepare("SELECT * FROM goal_tracks WHERE id = ?")
    .get(trimmed) as GoalTrackRow | undefined;
  if (!row) {
    throw new DynamicPivotError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }
  return row;
}

function hydrateCadenceBlocks(
  db: Database.Database,
  rows: RawCadenceBlockRow[],
  nodeTitleById?: Map<string, string>
): CadenceBlock[] {
  if (rows.length === 0) return [];
  let titlesMap = nodeTitleById;
  if (!titlesMap) {
    const trackId = rows[0].track_id;
    const nodeRows = db
      .prepare("SELECT id, title FROM syllabus_nodes WHERE track_id = ?")
      .all(trackId) as Array<{ id: string; title: string }>;
    titlesMap = new Map(nodeRows.map((n) => [n.id, n.title]));
  }

  return rows.map((row) => {
    const nodeIds = safeParseStringArray(row.syllabus_node_ids_json);
    const nodeTitles = nodeIds
      .map((id) => titlesMap!.get(id))
      .filter((t): t is string => Boolean(t));
    return {
      ...row,
      syllabus_node_ids: nodeIds,
      node_titles: nodeTitles,
    };
  });
}

function getLeafSyllabusNodes(
  db: Database.Database,
  trackId: string,
  openRiskNodeIds: Set<string>
): { allNodes: SyllabusNodeRow[]; leaves: ScoredLeafNode[] } {
  const allNodes = db
    .prepare(
      `SELECT id, track_id, subject_id, parent_id, title, node_kind,
              weight, estimated_minutes, order_index, source_count, maturity_level
       FROM syllabus_nodes
       WHERE track_id = ?
       ORDER BY order_index ASC, title ASC`
    )
    .all(trackId) as SyllabusNodeRow[];

  const parentIds = new Set<string>();
  for (const node of allNodes) {
    if (node.parent_id) parentIds.add(node.parent_id);
  }

  const rawLeaves = allNodes.filter((n) => !parentIds.has(n.id));
  const leaves: ScoredLeafNode[] = rawLeaves.map((node) => {
    const weight = Number.isFinite(node.weight) && node.weight > 0 ? node.weight : 1;
    const estimatedHours = Math.max(0.5, (node.estimated_minutes || 60) / 60);
    const hasOpenRisk = openRiskNodeIds.has(node.id);
    const riskMultiplier = hasOpenRisk ? 1.5 : 1.0;
    const roiScore = round2(
      (weight * Math.max(0.25, 4 - node.maturity_level) * riskMultiplier) /
        estimatedHours
    );
    return {
      ...node,
      weight,
      estimatedHours,
      roiScore,
      hasOpenRisk,
    };
  });

  return { allNodes, leaves };
}

function computeOverallMarginEstimate(
  db: Database.Database,
  trackId: string,
  stages: ExamStageRow[],
  sections: ExamSectionRow[],
  leaves: ScoredLeafNode[],
  hierarchy: ReturnType<typeof listTrackObjectiveHierarchy>
): number | null {
  const rootObjective =
    hierarchy.find((o) => o.parent_objective_id === null) ?? hierarchy[0] ?? null;

  const flatObjectives = [...hierarchy];
  for (const root of hierarchy) {
    flatObjectives.push(...root.children);
  }

  const stageObjByStageId = new Map<string, (typeof flatObjectives)[number]>();
  for (const obj of flatObjectives) {
    if (obj.stage_id) stageObjByStageId.set(obj.stage_id, obj);
  }

  const stageTargetRows = db
    .prepare(
      `SELECT snt.stage_id, snt.syllabus_node_id, snt.stage_maturity_level
       FROM stage_node_targets snt
       JOIN syllabus_nodes sn ON sn.id = snt.syllabus_node_id
       WHERE sn.track_id = ?`
    )
    .all(trackId) as StageNodeTargetRow[];

  const stageMaturityLookup = new Map<string, number>();
  for (const row of stageTargetRows) {
    stageMaturityLookup.set(
      `${row.stage_id}::${row.syllabus_node_id}`,
      row.stage_maturity_level
    );
  }

  const attempts = db
    .prepare(
      `SELECT id, stage_id, raw_score, scaled_score, max_score, created_at
       FROM exam_mock_attempts
       WHERE track_id = ?
       ORDER BY created_at DESC`
    )
    .all(trackId) as MockAttemptRow[];

  const totalLeafWeight = leaves.reduce((acc, n) => acc + n.weight, 0);

  if (stages.length > 0) {
    let totalProjected = 0;
    let totalTarget = 0;
    let hasTarget = false;

    for (const stage of stages) {
      const stageObj = stageObjByStageId.get(stage.id);
      const gateRules = safeParseJsonObject(stage.gate_rules_json);
      const countsTowardMerit = gateRules.counts_toward_merit !== false;

      const stageSections = sections.filter(
        (s) => s.stage_id === stage.id && s.is_exempt === 0
      );
      const sectionMarksSum = stageSections.reduce(
        (acc, s) =>
          acc + (typeof s.marks_weight === "number" && s.marks_weight > 0 ? s.marks_weight : 0),
        0
      );
      const rulesObj = safeParseJsonObject(
        stageObj?.active_version?.measurement_rules_json
      );
      const maxScoreFromRules =
        typeof rulesObj.maxScore === "number" && rulesObj.maxScore > 0
          ? rulesObj.maxScore
          : null;
      const stageMaxScore =
        sectionMarksSum > 0 ? sectionMarksSum : (maxScoreFromRules ?? 100);

      let stageTarget: number | null =
        stageObj?.target_score !== null && stageObj?.target_score !== undefined
          ? stageObj.target_score
          : stageObj?.historical_cutoff !== null &&
              stageObj?.historical_cutoff !== undefined
            ? stageObj.historical_cutoff + (stageObj.safety_buffer ?? 0)
            : null;

      if (
        stageTarget === null &&
        typeof gateRules.qualifying_min_percent === "number" &&
        gateRules.qualifying_min_percent > 0
      ) {
        stageTarget = (gateRules.qualifying_min_percent / 100) * stageMaxScore;
      }

      let syllabusProjected = 0;
      if (leaves.length > 0 && totalLeafWeight > 0) {
        const weightedReadiness =
          leaves.reduce((acc, node) => {
            const effMaturity =
              stageMaturityLookup.get(`${stage.id}::${node.id}`) ??
              node.maturity_level;
            return acc + node.weight * (effMaturity / 4);
          }, 0) / totalLeafWeight;
        syllabusProjected = weightedReadiness * stageMaxScore;
      }

      const stageAttempt =
        attempts.find((a) => a.stage_id === stage.id) ??
        (stages.length === 1 ? attempts[0] : undefined);
      let attemptScore: number | null = null;
      if (stageAttempt) {
        const rawOrScaled = stageAttempt.scaled_score ?? stageAttempt.raw_score;
        if (typeof rawOrScaled === "number" && Number.isFinite(rawOrScaled)) {
          if (
            typeof stageAttempt.max_score === "number" &&
            stageAttempt.max_score > 0 &&
            Math.abs(stageAttempt.max_score - stageMaxScore) > 0.01
          ) {
            attemptScore = (rawOrScaled / stageAttempt.max_score) * stageMaxScore;
          } else {
            attemptScore = rawOrScaled;
          }
        }
      }

      const explicitObjScore = stageObj?.current_projected_score ?? 0;
      let stageProjected = 0;
      if (leaves.length > 0 && attemptScore !== null) {
        stageProjected = 0.6 * syllabusProjected + 0.4 * attemptScore;
      } else if (attemptScore !== null) {
        stageProjected = attemptScore;
      } else if (syllabusProjected > 0) {
        stageProjected = syllabusProjected;
      } else if (explicitObjScore > 0) {
        stageProjected = explicitObjScore;
      }

      if (countsTowardMerit || stages.length === 1) {
        totalProjected += stageProjected;
        if (stageTarget !== null) {
          totalTarget += stageTarget;
          hasTarget = true;
        }
      }
    }

    if (
      !hasTarget &&
      rootObjective?.target_score !== null &&
      rootObjective?.target_score !== undefined
    ) {
      totalTarget = rootObjective.target_score;
      hasTarget = true;
    }

    if (
      totalProjected === 0 &&
      rootObjective &&
      rootObjective.current_projected_score > 0
    ) {
      totalProjected = rootObjective.current_projected_score;
    }

    if (!hasTarget) return null;
    return round1(totalProjected - totalTarget);
  }

  // Track has 0 stages: fallback to root objective + leaf readiness / attempts
  if (
    rootObjective &&
    (rootObjective.target_score !== null ||
      rootObjective.historical_cutoff !== null)
  ) {
    const target =
      rootObjective.target_score ??
      (rootObjective.historical_cutoff ?? 0) + rootObjective.safety_buffer;
    const rulesObj = safeParseJsonObject(
      rootObjective.active_version?.measurement_rules_json
    );
    const maxScore =
      typeof rulesObj.maxScore === "number" && rulesObj.maxScore > 0
        ? rulesObj.maxScore
        : Math.max(100, target);

    let projected = rootObjective.current_projected_score;
    if (leaves.length > 0 && totalLeafWeight > 0) {
      const readiness =
        leaves.reduce((acc, n) => acc + n.weight * (n.maturity_level / 4), 0) /
        totalLeafWeight;
      const sylProj = readiness * maxScore;
      if (sylProj > 0) projected = sylProj;
    }
    if (attempts.length > 0) {
      const latest = attempts[0];
      const rawOrScaled = latest.scaled_score ?? latest.raw_score;
      if (typeof rawOrScaled === "number" && Number.isFinite(rawOrScaled)) {
        projected =
          projected > 0 ? 0.6 * projected + 0.4 * rawOrScaled : rawOrScaled;
      }
    }
    return round1(projected - target);
  }

  return null;
}

/**
 * Daily micro-calibration: smoothly rolls overdue/incomplete `daily` cadence_blocks
 * (`pending` or `in_progress`) from prior dates into `'rolled_over'` and appends
 * condensed buffer blocks into the current week while preserving user momentum.
 */
export function runDailyMicroCalibration(
  trackId: string,
  asOfDate?: string
): { rolledOverCount: number; adjustedBlocks: CadenceBlock[] } {
  const db = getDb();
  loadTrackOrThrow(db, trackId);
  const today = resolveAsOfDate(asOfDate);

  const overdueRows = db
    .prepare(
      `SELECT *
       FROM cadence_blocks
       WHERE track_id = ?
         AND horizon = 'daily'
         AND status IN ('pending', 'in_progress')
         AND scheduled_date < ?
       ORDER BY scheduled_date ASC, planned_minutes DESC`
    )
    .all(trackId, today) as RawCadenceBlockRow[];

  if (overdueRows.length === 0) {
    return { rolledOverCount: 0, adjustedBlocks: [] };
  }

  const nodeRows = db
    .prepare("SELECT id, title FROM syllabus_nodes WHERE track_id = ?")
    .all(trackId) as Array<{ id: string; title: string }>;
  const nodeTitleById = new Map(nodeRows.map((n) => [n.id, n.title]));

  const tx = db.transaction((): {
    rolledOverCount: number;
    adjustedBlocks: CadenceBlock[];
  } => {
    const markRolledOver = db.prepare(
      `UPDATE cadence_blocks
       SET status = 'rolled_over', yield_delta_json = ?
       WHERE id = ? AND status IN ('pending', 'in_progress')`
    );

    const insertBuffer = db.prepare(
      `INSERT INTO cadence_blocks (
        id, track_id, objective_id, horizon, block_kind, effort_bucket,
        scheduled_date, planned_minutes, actual_minutes, syllabus_node_ids_json,
        status, yield_delta_json, completed_at
      ) VALUES (?, ?, ?, 'daily', ?, ?, ?, ?, 0, ?, 'pending', ?, NULL)`
    );

    let rolledOverCount = 0;
    const groupedByKey = new Map<
      string,
      {
        objectiveId: string | null;
        blockKind: CadenceBlock["block_kind"];
        effortBucket: CadenceBlock["effort_bucket"];
        nodeIds: string[];
        remainingMinutes: number;
        sourceBlockIds: string[];
      }
    >();

    for (const row of overdueRows) {
      const prevYield = safeParseJsonObject(row.yield_delta_json);
      const nextYield = {
        ...prevYield,
        rolledOverOn: today,
        originalScheduledDate: row.scheduled_date,
      };
      const upd = markRolledOver.run(JSON.stringify(nextYield), row.id);
      if (upd.changes === 0) continue;
      rolledOverCount += 1;

      const remaining = Math.max(15, row.planned_minutes - row.actual_minutes);
      const key = `${row.block_kind}::${row.effort_bucket}::${row.objective_id ?? ""}`;
      const existing = groupedByKey.get(key);
      const nodeIds = safeParseStringArray(row.syllabus_node_ids_json);

      if (existing) {
        for (const nid of nodeIds) {
          if (!existing.nodeIds.includes(nid)) {
            existing.nodeIds.push(nid);
          }
        }
        existing.remainingMinutes += remaining;
        existing.sourceBlockIds.push(row.id);
      } else {
        groupedByKey.set(key, {
          objectiveId: row.objective_id,
          blockKind: row.block_kind,
          effortBucket: row.effort_bucket,
          nodeIds: [...nodeIds],
          remainingMinutes: remaining,
          sourceBlockIds: [row.id],
        });
      }
    }

    const createdBufferRows: RawCadenceBlockRow[] = [];
    const groups = Array.from(groupedByKey.values());
    groups.forEach((group, idx) => {
      // Condense backlog by 30% (keeping 70% momentum workload) and cap each buffer block safely
      const condensedMinutes = clampMinutes(
        Math.round(group.remainingMinutes * 0.7),
        15,
        90
      );
      const slotOffset = idx % 6; // Spread smoothly across today .. today+5 inside current week
      const scheduledDate = addDaysIso(today, slotOffset);
      const bufferId = newId();
      const nodeIdsJson = JSON.stringify(group.nodeIds);
      const yieldJson = JSON.stringify({
        isMicroBuffer: true,
        calibratedAt: today,
        rolledFromBlockIds: group.sourceBlockIds,
        originalRemainingMinutes: group.remainingMinutes,
        condensedMinutes,
      });

      insertBuffer.run(
        bufferId,
        trackId,
        group.objectiveId,
        group.blockKind,
        group.effortBucket,
        scheduledDate,
        condensedMinutes,
        nodeIdsJson,
        yieldJson
      );

      createdBufferRows.push({
        id: bufferId,
        track_id: trackId,
        objective_id: group.objectiveId,
        horizon: "daily",
        block_kind: group.blockKind,
        effort_bucket: group.effortBucket,
        scheduled_date: scheduledDate,
        planned_minutes: condensedMinutes,
        actual_minutes: 0,
        syllabus_node_ids_json: nodeIdsJson,
        status: "pending",
        yield_delta_json: yieldJson,
        completed_at: null,
      });
    });

    return {
      rolledOverCount,
      adjustedBlocks: hydrateCadenceBlocks(db, createdBufferRows, nodeTitleById),
    };
  });

  return tx();
}

function buildPivotAnalysis(
  db: Database.Database,
  trackId: string,
  opts?: { triggerReason?: string; asOfDate?: string }
): {
  track: GoalTrackRow;
  today: string;
  bundle: PivotProposalBundle;
  top70NodeIds: string[];
  top70RoiOrder: string[];
  lowerTailNodeIds: string[];
  topRoiNodeIds: string[];
  donorNodeIds: string[];
  recipientNodeIds: string[];
  priorityRecipientNodeIds: string[];
  reSequenceBlockIds: string[];
  lowerWeightNodeIds: string[];
  nodeWeightById: Map<string, number>;
  nodeTitleById: Map<string, string>;
  currentWeekdayMin: number;
  currentWeekendMin: number;
  currentTargetDate: string;
} {
  const track = loadTrackOrThrow(db, trackId);
  const today = resolveAsOfDate(opts?.asOfDate);

  const hierarchy = listTrackObjectiveHierarchy(trackId, db);
  const rootObjective =
    hierarchy.find((o) => o.parent_objective_id === null) ?? hierarchy[0] ?? null;

  const currentWeekdayMin =
    rootObjective?.active_version?.daily_minutes_weekday ??
    clampMinutes(track.daily_minutes, 30, 480);
  const currentWeekendMin =
    rootObjective?.active_version?.daily_minutes_weekend ??
    clampMinutes(Math.round(currentWeekdayMin * 1.5), currentWeekdayMin, 480);
  const baseWeeklyHours = round2(
    (currentWeekdayMin * 5 + currentWeekendMin * 2) / 60
  );
  const currentTargetDate =
    rootObjective?.active_version?.target_date ??
    track.target_date ??
    addDaysIso(today, 180);

  const stages = db
    .prepare("SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC")
    .all(trackId) as ExamStageRow[];
  const sections = db
    .prepare("SELECT * FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC")
    .all(trackId) as ExamSectionRow[];

  const openRisks = db
    .prepare(
      "SELECT * FROM critical_risks WHERE track_id = ? AND status = 'open' ORDER BY detected_at DESC"
    )
    .all(trackId) as CriticalRiskItem[];
  const openRiskNodeIds = new Set(
    openRisks
      .map((r) => r.syllabus_node_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  );
  const openRiskStageIds = new Set(
    openRisks
      .map((r) => r.stage_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  );

  const { allNodes, leaves } = getLeafSyllabusNodes(
    db,
    trackId,
    openRiskNodeIds
  );
  const nodeWeightById = new Map(allNodes.map((n) => [n.id, n.weight]));
  const nodeTitleById = new Map(allNodes.map((n) => [n.id, n.title]));

  // Weekly block completion telemetry (7-day window ending asOfDate, excluding double-counted micro-buffers)
  const weekStart = addDaysIso(today, -6);
  const recentBlocks = db
    .prepare(
      `SELECT *
       FROM cadence_blocks
       WHERE track_id = ?
         AND horizon IN ('daily', 'weekly')
         AND scheduled_date >= ?
         AND scheduled_date <= ?`
    )
    .all(trackId, weekStart, today) as RawCadenceBlockRow[];

  const adherenceBlocks = recentBlocks.filter((b) => {
    const meta = safeParseJsonObject(b.yield_delta_json);
    return meta.isMicroBuffer !== true;
  });

  let weeklyCompletionRate = 1;
  if (adherenceBlocks.length > 0) {
    const completedCount = adherenceBlocks.filter(
      (b) => b.status === "completed"
    ).length;
    weeklyCompletionRate =
      Math.round((completedCount / adherenceBlocks.length) * 10000) / 10000;
  } else {
    const pastBlocks = db
      .prepare(
        `SELECT status, yield_delta_json
         FROM cadence_blocks
         WHERE track_id = ? AND scheduled_date <= ?`
      )
      .all(trackId, today) as Array<{
      status: CadenceBlockStatus;
      yield_delta_json: string;
    }>;
    const pastFiltered = pastBlocks.filter(
      (b) => safeParseJsonObject(b.yield_delta_json).isMicroBuffer !== true
    );
    if (pastFiltered.length > 0) {
      const done = pastFiltered.filter((b) => b.status === "completed").length;
      weeklyCompletionRate =
        Math.round((done / pastFiltered.length) * 10000) / 10000;
    }
  }

  const rolledOverRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM cadence_blocks WHERE track_id = ? AND status = 'rolled_over'"
    )
    .get(trackId) as { cnt: number };
  const rolledOverCount = Number(rolledOverRow.cnt ?? 0);

  const noticeDiffRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM official_notice_diffs WHERE track_id = ? AND status = 'pending'"
    )
    .get(trackId) as { cnt: number };
  const pendingNoticeDiffCount = Number(noticeDiffRow.cnt ?? 0);

  const overallMargin = computeOverallMarginEstimate(
    db,
    trackId,
    stages,
    sections,
    leaves,
    hierarchy
  );

  const triggerReasons: string[] = [];
  let shouldSuggestPivot = false;

  if (weeklyCompletionRate < 0.8) {
    shouldSuggestPivot = true;
    triggerReasons.push(
      `Weekly completion rate is ${Math.round(weeklyCompletionRate * 100)}% (below 80% threshold).`
    );
  }
  if (openRisks.length > 0) {
    shouldSuggestPivot = true;
    triggerReasons.push(
      `${openRisks.length} open critical risk${openRisks.length === 1 ? "" : "s"} detected.`
    );
  }
  if (overallMargin !== null && overallMargin < 0) {
    shouldSuggestPivot = true;
    triggerReasons.push(
      `Projected cut-off margin is ${overallMargin.toFixed(1)} pts below target.`
    );
  }
  if (pendingNoticeDiffCount > 0) {
    shouldSuggestPivot = true;
    triggerReasons.push(
      `${pendingNoticeDiffCount} pending official notice change${pendingNoticeDiffCount === 1 ? "" : "s"} awaiting calibration.`
    );
  }
  if (rolledOverCount > 0) {
    triggerReasons.push(
      `${rolledOverCount} overdue daily block${rolledOverCount === 1 ? "" : "s"} rolled over.`
    );
  }
  if (opts?.triggerReason?.trim()) {
    const customReason = opts.triggerReason.trim();
    if (!triggerReasons.includes(customReason)) {
      triggerReasons.unshift(customReason);
    }
  }

  // --- Rank syllabus nodes for Compress (top 70% weightage) ---
  const byWeightAndRoi = [...leaves].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    if (b.roiScore !== a.roiScore) return b.roiScore - a.roiScore;
    return a.order_index - b.order_index;
  });
  const totalWeight = byWeightAndRoi.reduce((acc, n) => acc + n.weight, 0);
  const top70Set = new Set<string>();
  let cumulativeWeight = 0;

  for (const node of byWeightAndRoi) {
    if (top70Set.size === 0 || cumulativeWeight < totalWeight * 0.7) {
      top70Set.add(node.id);
      cumulativeWeight += node.weight;
    } else if (node.hasOpenRisk) {
      top70Set.add(node.id);
    }
  }
  // Ensure at least one lower-tail node exists when there are >= 2 leaves with equal weights
  if (byWeightAndRoi.length >= 2 && top70Set.size === byWeightAndRoi.length) {
    const last = byWeightAndRoi[byWeightAndRoi.length - 1];
    if (!last.hasOpenRisk) {
      top70Set.delete(last.id);
    }
  }

  const top70Nodes = byWeightAndRoi.filter((n) => top70Set.has(n.id));
  const lowerTailNodes = byWeightAndRoi.filter((n) => !top70Set.has(n.id));
  const top70NodeIds = top70Nodes.map((n) => n.id);
  const top70RoiOrder = [...top70Nodes]
    .sort((a, b) => b.roiScore - a.roiScore || b.weight - a.weight)
    .map((n) => n.id);
  const lowerTailNodeIds = lowerTailNodes.map((n) => n.id);

  const topRoiNodes = [...leaves]
    .sort((a, b) => b.roiScore - a.roiScore || b.weight - a.weight)
    .slice(0, Math.max(1, Math.min(5, leaves.length)));
  const topRoiNodeIds = topRoiNodes.map((n) => n.id);

  // --- Rank nodes/subjects for Reallocate (maturity >= 3 donors -> deficit/risk recipients) ---
  const donorNodes = leaves.filter(
    (n) => n.maturity_level >= 3 && !n.hasOpenRisk
  );
  const donorNodeIds = donorNodes.map((n) => n.id);
  const donorSubjectIds = Array.from(
    new Set(
      donorNodes
        .map((n) => n.subject_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  // Identify qualifying stage nodes if a stage has an open risk
  const qualifyingStageNodeIds = new Set<string>();
  if (openRiskStageIds.size > 0) {
    const placeholders = Array.from(openRiskStageIds).map(() => "?").join(", ");
    const rows = db
      .prepare(
        `SELECT DISTINCT syllabus_node_id
         FROM stage_node_targets
         WHERE stage_id IN (${placeholders})`
      )
      .all(...Array.from(openRiskStageIds)) as Array<{
      syllabus_node_id: string;
    }>;
    for (const r of rows) qualifyingStageNodeIds.add(r.syllabus_node_id);
  }

  const recipientCandidates = leaves
    .filter(
      (n) =>
        n.hasOpenRisk ||
        qualifyingStageNodeIds.has(n.id) ||
        n.maturity_level < 3
    )
    .sort((a, b) => {
      const aRisk = a.hasOpenRisk || qualifyingStageNodeIds.has(a.id) ? 1 : 0;
      const bRisk = b.hasOpenRisk || qualifyingStageNodeIds.has(b.id) ? 1 : 0;
      if (bRisk !== aRisk) return bRisk - aRisk;
      if (b.roiScore !== a.roiScore) return b.roiScore - a.roiScore;
      return a.maturity_level - b.maturity_level;
    });
  const recipientNodes =
    recipientCandidates.length > 0
      ? recipientCandidates.slice(0, Math.max(1, Math.min(5, recipientCandidates.length)))
      : topRoiNodes;
  const recipientNodeIds = recipientNodes.map((n) => n.id);
  const priorityRecipients = recipientNodes.filter(
    (n) => n.hasOpenRisk || qualifyingStageNodeIds.has(n.id) || top70Set.has(n.id)
  );
  const priorityRecipientNodeIds = (
    priorityRecipients.length > 0 ? priorityRecipients : recipientNodes
  ).map((n) => n.id);
  const recipientSubjectIds = Array.from(
    new Set(
      recipientNodes
        .map((n) => n.subject_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  // --- Rank pending daily/weekly blocks & lower-weight nodes for Re-Sequence ---
  const pendingDailyWeekly = db
    .prepare(
      `SELECT *
       FROM cadence_blocks
       WHERE track_id = ?
         AND status IN ('pending', 'in_progress')
         AND horizon IN ('daily', 'weekly')
       ORDER BY scheduled_date ASC, planned_minutes DESC`
    )
    .all(trackId) as RawCadenceBlockRow[];

  const weightsAsc = [...leaves]
    .map((n) => n.weight)
    .sort((a, b) => a - b);
  const medianWeight =
    weightsAsc.length > 0
      ? weightsAsc[Math.floor(weightsAsc.length / 2)]
      : 1;

  const lowerWeightLeaves = leaves.filter((n) =>
    weightsAsc.length <= 1
      ? true
      : n.weight < medianWeight || (!top70Set.has(n.id) && !n.hasOpenRisk)
  );
  const lowerWeightNodeIds = (
    lowerWeightLeaves.length > 0 ? lowerWeightLeaves : lowerTailNodes
  ).map((n) => n.id);
  const lowerWeightSet = new Set(lowerWeightNodeIds);

  const scoredPendingBlocks = pendingDailyWeekly.map((b) => {
    const nIds = safeParseStringArray(b.syllabus_node_ids_json);
    const maxWeight =
      nIds.length > 0
        ? Math.max(...nIds.map((id) => nodeWeightById.get(id) ?? 1))
        : 0;
    const touchesLowerOnly =
      nIds.length > 0 && nIds.every((id) => lowerWeightSet.has(id));
    return {
      block: b,
      maxWeight,
      touchesLowerOnly,
    };
  });

  let reSequenceCandidates = scoredPendingBlocks
    .filter((item) => item.touchesLowerOnly || item.maxWeight < medianWeight)
    .map((item) => item.block.id);

  if (reSequenceCandidates.length === 0 && scoredPendingBlocks.length > 0) {
    const sortedAsc = [...scoredPendingBlocks].sort(
      (a, b) =>
        a.maxWeight - b.maxWeight ||
        b.block.scheduled_date.localeCompare(a.block.scheduled_date)
    );
    const takeCount =
      sortedAsc.length === 1
        ? 1
        : Math.max(1, Math.floor(sortedAsc.length * 0.4));
    reSequenceCandidates = sortedAsc.slice(0, takeCount).map((i) => i.block.id);
  }

  // --- Build Option 1: Compress ---
  const compressWeekdayMin = clampMinutes(
    Math.round(currentWeekdayMin * 0.85),
    45,
    360
  );
  const compressWeekendMin = clampMinutes(
    Math.round(currentWeekendMin * 0.85),
    60,
    480
  );
  const compressSavedWeekly = round2(
    Math.max(
      1,
      ((currentWeekdayMin - compressWeekdayMin) * 5 +
        (currentWeekendMin - compressWeekendMin) * 2) /
        60
    )
  );
  const compressHoursFocused = round2(
    Math.max(
      1.5,
      (compressWeekdayMin * 5 + compressWeekendMin * 2) / 60 - compressSavedWeekly
    )
  );
  const deficitSeverity =
    overallMargin !== null && overallMargin < 0
      ? Math.min(1, Math.abs(overallMargin) / 40)
      : 0.2;
  const compressMarginDelta = round1(
    Math.min(18, Math.max(2.5, top70Nodes.length * 1.3 + deficitSeverity * 4.5))
  );

  const compressAffectedNodes = Array.from(
    new Set([...top70NodeIds, ...lowerTailNodeIds])
  );
  const compressAffectedSubjects = Array.from(
    new Set(
      [...top70Nodes, ...lowerTailNodes]
        .map((n) => n.subject_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  const compressOption: PivotProposalOption = {
    strategy: "compress",
    title: "Compress to Top-70% ROI Core",
    summary: `Concentrate weekday (${compressWeekdayMin}m) and weekend (${compressWeekendMin}m) capacity on ${top70Nodes.length} high-weight syllabus nodes while keeping ${currentTargetDate} intact.`,
    hoursSavedWeekly: compressSavedWeekly,
    hoursReallocatedWeekly: round2(Math.max(1, compressHoursFocused * 0.35)),
    nodesFocusedCount: top70Nodes.length,
    nodesDeferredCount: lowerTailNodes.length,
    projectedCutoffMarginDelta: compressMarginDelta,
    newDailyMinutesWeekday: compressWeekdayMin,
    newDailyMinutesWeekend: compressWeekendMin,
    targetDate: currentTargetDate,
    preserveTargetDate: true,
    affectedNodeIds: compressAffectedNodes,
    affectedSubjectIds: compressAffectedSubjects,
    proposedScopeChanges: {
      strategy: "compress",
      weightCoverageThreshold: 0.7,
      focusedNodeIds: top70NodeIds,
      topRoiGapNodeIds: topRoiNodeIds,
      deferredLowerTailNodeIds: lowerTailNodeIds,
      lowerTailTargetPolicy: "maintenance_only",
    },
    recommendedReason:
      weeklyCompletionRate < 0.8
        ? "Best when weekly completion drops below 80%: cuts long-tail overload while protecting 70%+ of total exam marks."
        : "Trims lower-tail syllabus sprawl and channels effort into highest-ROI score gaps.",
  };

  // --- Build Option 2: Reallocate ---
  const donorHoursAvailable = donorNodes.reduce(
    (acc, n) => acc + Math.min(2, n.estimatedHours * 0.35),
    0
  );
  const reallocateHoursWeekly = round2(
    Math.max(
      1.5,
      Math.min(
        baseWeeklyHours * 0.55,
        donorHoursAvailable > 0 ? donorHoursAvailable : baseWeeklyHours * 0.25
      )
    )
  );
  const reallocateMarginDelta = round1(
    Math.min(
      20,
      Math.max(
        3.0,
        openRisks.length * 3.5 + recipientNodes.length * 1.4 + deficitSeverity * 4.0
      )
    )
  );
  const reallocateAffectedNodes = Array.from(
    new Set([...recipientNodeIds, ...donorNodeIds])
  );
  const reallocateAffectedSubjects = Array.from(
    new Set([...recipientSubjectIds, ...donorSubjectIds])
  );

  const reallocateOption: PivotProposalOption = {
    strategy: "reallocate",
    title: "Reallocate Maturity Surplus to Risks",
    summary: `Preserve your ${currentTargetDate} target and ${currentWeekdayMin}m/${currentWeekendMin}m schedule while shifting ${reallocateHoursWeekly}h/wk from ${donorNodes.length} M3+ mastered nodes into ${recipientNodes.length} deficit & critical-risk nodes.`,
    hoursSavedWeekly: 0,
    hoursReallocatedWeekly: reallocateHoursWeekly,
    nodesFocusedCount: recipientNodes.length,
    nodesDeferredCount: donorNodes.length,
    projectedCutoffMarginDelta: reallocateMarginDelta,
    newDailyMinutesWeekday: currentWeekdayMin,
    newDailyMinutesWeekend: currentWeekendMin,
    targetDate: currentTargetDate,
    preserveTargetDate: true,
    affectedNodeIds: reallocateAffectedNodes,
    affectedSubjectIds: reallocateAffectedSubjects,
    proposedScopeChanges: {
      strategy: "reallocate",
      donorHighMaturityNodeIds: donorNodeIds,
      donorSubjectIds,
      recipientDeficitNodeIds: recipientNodeIds,
      recipientSubjectIds,
      openRiskIds: openRisks.map((r) => r.id),
      hoursShiftedWeekly: reallocateHoursWeekly,
    },
    recommendedReason:
      openRisks.length > 0 || (overallMargin !== null && overallMargin < 0)
        ? "Ideal for clearing open qualifying/critical risks and closing negative cut-off margins without reducing weekly hours."
        : "Maintains total weekly output while transferring surplus review time to weaker subjects.",
  };

  // --- Build Option 3: Re-Sequence ---
  const reSeqWeekdayMin = clampMinutes(
    Math.round(currentWeekdayMin * 0.8),
    40,
    360
  );
  const reSeqWeekendMin = clampMinutes(
    Math.round(currentWeekendMin * 0.8),
    55,
    480
  );
  const reSeqSavedWeekly = round2(
    Math.max(
      1.5,
      ((currentWeekdayMin - reSeqWeekdayMin) * 5 +
        (currentWeekendMin - reSeqWeekendMin) * 2) /
        60
    )
  );
  const reSeqTargetDate = addDaysIso(currentTargetDate, 14);
  const reSeqDeferredNodeCount = Math.max(
    lowerWeightNodeIds.length,
    reSequenceCandidates.length > 0 ? 1 : 0
  );
  const reSeqFocusedCount = Math.max(
    0,
    leaves.length - lowerWeightNodeIds.length
  );
  const reSeqMarginDelta = round1(
    Math.min(12, Math.max(1.5, 2.0 + reSeqDeferredNodeCount * 0.5))
  );

  const reSeqAffectedNodes = Array.from(
    new Set([...lowerWeightNodeIds, ...top70NodeIds])
  );
  const reSeqAffectedSubjects = Array.from(
    new Set(
      leaves
        .map((n) => n.subject_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  const reSequenceOption: PivotProposalOption = {
    strategy: "re_sequence",
    title: "Re-Sequence Lower-Weight Backlog",
    summary: `Move ${reSequenceCandidates.length || lowerWeightNodeIds.length} lower-weight pending daily/weekly blocks +14 to +28 days into next month's window, trimming daily load to ${reSeqWeekdayMin}m without penalty.`,
    hoursSavedWeekly: reSeqSavedWeekly,
    hoursReallocatedWeekly: reSeqSavedWeekly,
    nodesFocusedCount: reSeqFocusedCount,
    nodesDeferredCount: reSeqDeferredNodeCount,
    projectedCutoffMarginDelta: reSeqMarginDelta,
    newDailyMinutesWeekday: reSeqWeekdayMin,
    newDailyMinutesWeekend: reSeqWeekendMin,
    targetDate: reSeqTargetDate,
    preserveTargetDate: false,
    affectedNodeIds: reSeqAffectedNodes,
    affectedSubjectIds: reSeqAffectedSubjects,
    proposedScopeChanges: {
      strategy: "re_sequence",
      targetHorizon: "monthly",
      deferDaysMin: 14,
      deferDaysMax: 28,
      deferredBlockIds: reSequenceCandidates,
      deferredLowerWeightNodeIds: lowerWeightNodeIds,
      penaltyFreeRollover: true,
    },
    recommendedReason:
      rolledOverCount > 0 || pendingNoticeDiffCount > 0
        ? "Decompresses schedule spikes or changed circumstances by deferring lower-weight blocks cleanly to next month."
        : "Prevents burnout when external schedules shift while preserving momentum on core syllabus topics.",
  };

  return {
    track,
    today,
    bundle: {
      trackId,
      rootObjectiveId: rootObjective?.id ?? null,
      shouldSuggestPivot,
      triggerReasons,
      telemetrySnapshot: {
        weeklyCompletionRate,
        openCriticalRiskCount: openRisks.length,
        overallMargin,
        pendingNoticeDiffCount,
        rolledOverCount,
      },
      options: [compressOption, reallocateOption, reSequenceOption],
    },
    top70NodeIds,
    top70RoiOrder,
    lowerTailNodeIds,
    topRoiNodeIds,
    donorNodeIds,
    recipientNodeIds,
    priorityRecipientNodeIds,
    reSequenceBlockIds: reSequenceCandidates,
    lowerWeightNodeIds,
    nodeWeightById,
    nodeTitleById,
    currentWeekdayMin,
    currentWeekendMin,
    currentTargetDate,
  };
}

/**
 * Inspects track telemetry (weekly completion rate, open critical risks,
 * projected cut-off margin, pending notice diffs, and rolled-over count)
 * and deterministically proposes all 3 bounded pivot options.
 */
export function proposeDynamicPivots(
  trackId: string,
  opts?: { triggerReason?: string; asOfDate?: string }
): PivotProposalBundle {
  const db = getDb();
  return buildPivotAnalysis(db, trackId, opts).bundle;
}

/**
 * Atomically applies a chosen bounded pivot strategy:
 * - Ensures an objective hierarchy exists for the track
 * - Logs an immutable objective_version (vN -> vN+1) + objective_revision with 6-Factor JSON
 * - Updates pending/future cadence_blocks in SQLite without touching completed/historical records
 */
export function applyDynamicPivot(params: {
  trackId: string;
  strategy: PivotStrategy;
  objectiveId?: string;
  fairReviewFactors?: Partial<FairReviewFactors>;
  triggerReason?: string;
  customDailyMinutesWeekday?: number;
  customDailyMinutesWeekend?: number;
  customTargetDate?: string;
}): {
  objective: ObjectiveRecord;
  version: ObjectiveVersion;
  revision: ObjectiveRevision;
  impactedChildren: ObjectiveRecord[];
  updatedBlocks: CadenceBlock[];
} {
  if (!VALID_STRATEGIES.has(params.strategy)) {
    throw new DynamicPivotError(
      `Invalid pivot strategy '${String(params.strategy)}'.`,
      400,
      "INVALID_PIVOT_STRATEGY"
    );
  }

  const db = getDb();

  const tx = db.transaction(() => {
    const track = loadTrackOrThrow(db, params.trackId);
    let hierarchy = listTrackObjectiveHierarchy(track.id, db);

    if (hierarchy.length === 0) {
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

      hierarchy = seedTrackObjectiveHierarchy(
        {
          trackId: track.id,
          trackTitle: track.title,
          objectiveStatement: track.objective_statement,
          targetDate: track.target_date,
          dailyMinutes: track.daily_minutes,
          stages,
          sections,
        },
        db
      );
    }

    let targetObjectiveId = params.objectiveId?.trim();
    if (targetObjectiveId) {
      const objRow = db
        .prepare("SELECT id, track_id FROM objectives WHERE id = ?")
        .get(targetObjectiveId) as
        | { id: string; track_id: string }
        | undefined;
      if (!objRow || objRow.track_id !== track.id) {
        throw new DynamicPivotError(
          "Objective not found for this goal track.",
          404,
          "OBJECTIVE_NOT_FOUND"
        );
      }
    } else {
      const root =
        hierarchy.find((o) => o.parent_objective_id === null) ?? hierarchy[0];
      if (!root) {
        throw new DynamicPivotError(
          "Could not resolve objective for goal track.",
          400,
          "OBJECTIVE_MISSING"
        );
      }
      targetObjectiveId = root.id;
    }

    const analysis = buildPivotAnalysis(db, track.id, {
      triggerReason: params.triggerReason,
    });
    const chosenOption =
      analysis.bundle.options.find((o) => o.strategy === params.strategy) ??
      analysis.bundle.options[0];

    const nextWeekdayMin =
      typeof params.customDailyMinutesWeekday === "number" &&
      Number.isFinite(params.customDailyMinutesWeekday)
        ? clampMinutes(params.customDailyMinutesWeekday, 15, 720)
        : chosenOption.newDailyMinutesWeekday;

    const nextWeekendMin =
      typeof params.customDailyMinutesWeekend === "number" &&
      Number.isFinite(params.customDailyMinutesWeekend)
        ? clampMinutes(params.customDailyMinutesWeekend, 15, 720)
        : chosenOption.newDailyMinutesWeekend;

    const customTargetMatch =
      typeof params.customTargetDate === "string"
        ? params.customTargetDate.trim().match(/^(\d{4}-\d{2}-\d{2})$/)
        : null;
    const nextTargetDate = customTargetMatch
      ? customTargetMatch[1]
      : chosenOption.targetDate;

    const revisionType =
      params.strategy === "re_sequence" ? "timeline" : "scope";

    const triggerReason =
      params.triggerReason?.trim() ||
      params.fairReviewFactors?.summary?.trim() ||
      analysis.bundle.triggerReasons[0] ||
      `Applied ${params.strategy} meso-pivot calibration`;

    const revisionResult = createObjectiveRevision(
      {
        objectiveId: targetObjectiveId,
        revisionType,
        pivotStrategy: params.strategy,
        triggerReason,
        targetDate: nextTargetDate,
        dailyMinutesWeekday: nextWeekdayMin,
        dailyMinutesWeekend: nextWeekendMin,
        scopePatch: {
          lastPivotStrategy: params.strategy,
          ...chosenOption.proposedScopeChanges,
        },
        fairReviewFactors: params.fairReviewFactors,
        impactSummary: {
          hoursReallocated:
            chosenOption.hoursReallocatedWeekly > 0
              ? chosenOption.hoursReallocatedWeekly
              : chosenOption.hoursSavedWeekly,
          nodesMovedCount:
            chosenOption.nodesDeferredCount + chosenOption.nodesFocusedCount,
          projectedMarginDelta: chosenOption.projectedCutoffMarginDelta,
          notes: chosenOption.summary,
        },
        cascadeToChildren: true,
        nextLifecycleState: "active",
      },
      db
    );

    const ts = nowIso();
    if (revisionResult.objective.parent_objective_id === null) {
      db.prepare(
        `UPDATE goal_tracks
         SET daily_minutes = ?,
             target_date = COALESCE(?, target_date),
             updated_at = ?
         WHERE id = ?`
      ).run(
        nextWeekdayMin,
        params.strategy === "re_sequence" || customTargetMatch
          ? nextTargetDate
          : null,
        ts,
        track.id
      );
    }

    // Update pending/future cadence blocks cleanly according to chosen strategy
    const pendingRows = db
      .prepare(
        `SELECT *
         FROM cadence_blocks
         WHERE track_id = ?
           AND status IN ('pending', 'in_progress')
         ORDER BY scheduled_date ASC, planned_minutes DESC`
      )
      .all(track.id) as RawCadenceBlockRow[];

    const updateBlockStmt = db.prepare(
      `UPDATE cadence_blocks
       SET horizon = ?,
           scheduled_date = ?,
           planned_minutes = ?,
           syllabus_node_ids_json = ?,
           yield_delta_json = ?
       WHERE id = ? AND status IN ('pending', 'in_progress')`
    );

    const updatedRows: RawCadenceBlockRow[] = [];
    const top70Set = new Set(analysis.top70NodeIds);
    const donorSet = new Set(analysis.donorNodeIds);
    const reSeqSet = new Set(analysis.reSequenceBlockIds);

    const ratio =
      analysis.currentWeekdayMin > 0
        ? nextWeekdayMin / analysis.currentWeekdayMin
        : 1;

    let deferCounter = 0;

    pendingRows.forEach((row, idx) => {
      const nodeIds = safeParseStringArray(row.syllabus_node_ids_json);
      const prevYield = safeParseJsonObject(row.yield_delta_json);

      let nextHorizon: CadenceHorizon = row.horizon;
      let nextScheduledDate = row.scheduled_date;
      let nextPlannedMinutes = row.planned_minutes;
      let nextNodeIds = [...nodeIds];
      const nextYield: Record<string, unknown> = {
        ...prevYield,
        pivotStrategy: params.strategy,
        pivotRevisionId: revisionResult.revision.id,
        recalibratedAt: ts,
      };

      if (params.strategy === "compress") {
        const hasFocusedNode = nodeIds.some((id) => top70Set.has(id));
        if (!hasFocusedNode && analysis.top70RoiOrder.length > 0) {
          const replacementId =
            analysis.top70RoiOrder[idx % analysis.top70RoiOrder.length];
          nextNodeIds = [replacementId];
          nextYield.compressedFromLowerTail = true;
        }
        nextYield.prioritizedTop70 = true;
        nextPlannedMinutes = clampMinutes(
          Math.round(row.planned_minutes * Math.min(1, ratio)),
          15,
          180
        );
      } else if (params.strategy === "reallocate") {
        const isDonorOnly =
          nodeIds.length > 0 && nodeIds.every((id) => donorSet.has(id));
        if (isDonorOnly && analysis.priorityRecipientNodeIds.length > 0) {
          const targetId =
            analysis.priorityRecipientNodeIds[
              idx % analysis.priorityRecipientNodeIds.length
            ];
          nextNodeIds = [targetId];
          nextYield.reallocatedFromDonor = true;
          nextYield.prioritizedDeficit = true;
        } else if (
          analysis.priorityRecipientNodeIds.length > 0 &&
          (nodeIds.length === 0 ||
            nodeIds.some((id) => analysis.priorityRecipientNodeIds.includes(id)))
        ) {
          if (nodeIds.length === 0) {
            nextNodeIds = [
              analysis.priorityRecipientNodeIds[
                idx % analysis.priorityRecipientNodeIds.length
              ],
            ];
          }
          nextYield.prioritizedDeficit = true;
          nextPlannedMinutes = clampMinutes(
            Math.round(row.planned_minutes * 1.15),
            15,
            180
          );
        }
      } else if (params.strategy === "re_sequence") {
        const shouldDefer =
          (row.horizon === "daily" || row.horizon === "weekly") &&
          reSeqSet.has(row.id);

        if (shouldDefer) {
          const deferDays = 14 + ((deferCounter * 7) % 15); // +14..28 days
          deferCounter += 1;
          nextHorizon = "monthly";
          nextScheduledDate = addDaysIso(row.scheduled_date, deferDays);
          nextPlannedMinutes = clampMinutes(
            Math.round(row.planned_minutes * 0.85),
            15,
            180
          );
          nextYield.deferredFromDate = row.scheduled_date;
          nextYield.deferredFromHorizon = row.horizon;
          nextYield.deferredDays = deferDays;
        } else {
          nextYield.retainedPriority = true;
          nextPlannedMinutes = clampMinutes(
            Math.round(row.planned_minutes * Math.min(1, ratio)),
            15,
            180
          );
        }
      }

      const nextNodeIdsJson = JSON.stringify(nextNodeIds);
      const nextYieldJson = JSON.stringify(nextYield);

      updateBlockStmt.run(
        nextHorizon,
        nextScheduledDate,
        nextPlannedMinutes,
        nextNodeIdsJson,
        nextYieldJson,
        row.id
      );

      updatedRows.push({
        ...row,
        horizon: nextHorizon,
        scheduled_date: nextScheduledDate,
        planned_minutes: nextPlannedMinutes,
        syllabus_node_ids_json: nextNodeIdsJson,
        yield_delta_json: nextYieldJson,
      });
    });

    return {
      objective: revisionResult.objective,
      version: revisionResult.version,
      revision: revisionResult.revision,
      impactedChildren: revisionResult.impactedChildren,
      updatedBlocks: hydrateCadenceBlocks(
        db,
        updatedRows,
        analysis.nodeTitleById
      ),
    };
  });

  return tx();
}
