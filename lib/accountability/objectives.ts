import { newId, nowIso } from "@/lib/db";
import { getDbClient, type DbClient } from "@/lib/db/client";
import type { ExamCatalogEntry } from "@/types/study-studio-v6-5";
import type {
  FairReviewFactorKey,
  FairReviewFactors,
  FairReviewFactorValue,
  ObjectiveLifecycleState,
  ObjectiveRecord,
  ObjectiveRevision,
  ObjectiveRevisionImpactSummary,
  ObjectiveRevisionPivotStrategy,
  ObjectiveRevisionType,
  ObjectiveVersion,
  ObjectiveWithHierarchy,
} from "@/types/study-studio-v6-6";

export class ObjectiveAccountabilityError extends Error {
  status: number;
  code: string;

  constructor(
    message: string,
    status = 400,
    code = "OBJECTIVE_ACCOUNTABILITY_ERROR"
  ) {
    super(message);
    this.name = "ObjectiveAccountabilityError";
    this.status = status;
    this.code = code;
  }
}

export const VALID_LIFECYCLE_STATES: readonly ObjectiveLifecycleState[] = [
  "draft",
  "defined",
  "awaiting_agreement",
  "active",
  "under_review",
  "revision_proposed",
  "closed",
] as const;

export const VALID_LIFECYCLE_TRANSITIONS: Record<
  ObjectiveLifecycleState,
  readonly ObjectiveLifecycleState[]
> = {
  draft: ["defined"],
  defined: ["awaiting_agreement", "active"],
  awaiting_agreement: ["active"],
  active: ["under_review", "closed"],
  under_review: ["revision_proposed", "active", "closed"],
  revision_proposed: ["under_review", "active", "closed"],
  closed: [],
};

const VALID_REVISION_TYPES = new Set<ObjectiveRevisionType>([
  "scope",
  "timeline",
  "measurement",
  "ownership",
  "strategic",
]);

const VALID_PIVOT_STRATEGIES = new Set<ObjectiveRevisionPivotStrategy>([
  "compress",
  "reallocate",
  "re_sequence",
  "manual",
]);

const FAIR_REVIEW_KEYS: readonly FairReviewFactorKey[] = [
  "effort",
  "capability",
  "resources",
  "externalDependencies",
  "objectiveClarity",
  "changedCircumstances",
] as const;

export interface SeedTrackObjectiveStageInput {
  id: string;
  title: string;
  stage_kind: string;
  stage_date?: string | null;
  duration_minutes?: number | null;
  gate_rules_json?: string;
  order_index: number;
}

export interface SeedTrackObjectiveSectionInput {
  id: string;
  stage_id: string;
  marks_weight?: number | null;
  scoring_rules_json?: string;
}

export interface SeedTrackObjectiveHierarchyParams {
  trackId: string;
  trackTitle: string;
  objectiveStatement?: string | null;
  targetDate?: string | null;
  dailyMinutes?: number;
  stages: SeedTrackObjectiveStageInput[];
  sections?: SeedTrackObjectiveSectionInput[];
  catalogEntry?: ExamCatalogEntry | null;
}

export interface CreateChildObjectiveInput {
  trackId: string;
  parentObjectiveId?: string | null;
  stageId?: string | null;
  syllabusNodeId?: string | null;
  title: string;
  intent?: string | null;
  ownerRole?: string;
  historicalCutoff?: number | null;
  safetyBuffer?: number;
  targetScore?: number | null;
  dailyMinutesWeekday?: number;
  dailyMinutesWeekend?: number;
  startDate?: string;
  targetDate?: string;
  lifecycleState?: ObjectiveLifecycleState;
}

export interface CreateObjectiveRevisionInput {
  objectiveId: string;
  revisionType: ObjectiveRevisionType;
  pivotStrategy?: ObjectiveRevisionPivotStrategy;
  triggerReason: string;
  startDate?: string;
  targetDate?: string;
  dailyMinutesWeekday?: number;
  dailyMinutesWeekend?: number;
  scopePatch?: Record<string, unknown>;
  measurementRulesPatch?: Record<string, unknown>;
  fairReviewFactors?: Partial<FairReviewFactors>;
  impactSummary?: Partial<ObjectiveRevisionImpactSummary>;
  cascadeToChildren?: boolean;
  nextLifecycleState?: ObjectiveLifecycleState;
  historicalCutoff?: number | null;
  safetyBuffer?: number;
  targetScore?: number | null;
}

export interface CreateObjectiveRevisionResult {
  objective: ObjectiveRecord;
  version: ObjectiveVersion;
  revision: ObjectiveRevision;
  impactedChildren: ObjectiveRecord[];
}

function roundScore(val: number): number {
  return Math.round(val * 100) / 100;
}

function clampMinutes(val: number | undefined, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.min(1440, Math.max(5, Math.round(val)));
}

function todayIsoDate(): string {
  return nowIso().slice(0, 10);
}

function addDaysIsoDate(isoDate: string, days: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }
  const dt = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  );
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function normalizeIsoDateString(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function safeParseJsonObject(raw: string | null | undefined): Record<string, unknown> {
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

function isValidLifecycleState(val: unknown): val is ObjectiveLifecycleState {
  return (
    typeof val === "string" &&
    (VALID_LIFECYCLE_STATES as readonly string[]).includes(val)
  );
}

function normalizeFairReviewFactorValue(
  val: unknown
): FairReviewFactorValue {
  if (typeof val === "boolean") return val;
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>;
    const detail: { selected: boolean; score?: number; note?: string } = {
      selected: Boolean(rec.selected),
    };
    if (typeof rec.score === "number" && Number.isFinite(rec.score)) {
      detail.score = rec.score;
    }
    if (typeof rec.note === "string" && rec.note.trim()) {
      detail.note = rec.note.trim();
    }
    return detail;
  }
  return false;
}

function normalizeFairReviewFactors(
  input?: Partial<FairReviewFactors>
): FairReviewFactors {
  const out: FairReviewFactors = {
    effort: false,
    capability: false,
    resources: false,
    externalDependencies: false,
    objectiveClarity: false,
    changedCircumstances: false,
  };
  if (input) {
    for (const key of FAIR_REVIEW_KEYS) {
      if (input[key] !== undefined) {
        out[key] = normalizeFairReviewFactorValue(input[key]);
      }
    }
    if (typeof input.summary === "string" && input.summary.trim()) {
      out.summary = input.summary.trim();
    }
  }
  return out;
}

/**
 * Deterministically parses cut-off strings such as "52%", "112/200",
 * "~80-92 / 150 combined", "~87.98 / 200 (2024)", or plain numeric scores
 * into a numeric cut-off estimate.
 */
export function parseCutoffScoreValue(
  input: unknown,
  maxScore?: number | null
): number | null {
  const validMax =
    typeof maxScore === "number" && Number.isFinite(maxScore) && maxScore > 0
      ? maxScore
      : null;

  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) return null;
    return roundScore(input);
  }

  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!text) return null;

  // 1. Explicit fraction / range-over-denominator: e.g. "112/200" or "~80-92 / 150"
  const fractionMatch = text.match(
    /(?:~|>=|<=|>|<)?\s*(\d+(?:\.\d+)?)\s*(?:-\s*~?\s*(\d+(?:\.\d+)?))?\s*\+?\s*\/\s*(\d+(?:\.\d+)?)/
  );
  if (fractionMatch) {
    const low = Number(fractionMatch[1]);
    const high = fractionMatch[2] ? Number(fractionMatch[2]) : low;
    const denom = Number(fractionMatch[3]);
    if (
      Number.isFinite(low) &&
      Number.isFinite(high) &&
      Number.isFinite(denom) &&
      denom > 0
    ) {
      const value = (low + high) / 2;
      if (validMax && Math.abs(validMax - denom) > 0.001) {
        return roundScore((value / denom) * validMax);
      }
      return roundScore(value);
    }
  }

  // 2. Explicit percentage or percentile: e.g. "52%", "~30-35%", "93.1-93.3 percentile"
  const percentMatch = text.match(
    /(?:~|>=|<=|>|<)?\s*(\d+(?:\.\d+)?)\s*(?:-\s*~?\s*(\d+(?:\.\d+)?))?\s*\+?\s*(%|percentile|%ile)/i
  );
  if (percentMatch) {
    const low = Number(percentMatch[1]);
    const high = percentMatch[2] ? Number(percentMatch[2]) : low;
    if (Number.isFinite(low) && Number.isFinite(high)) {
      const pct = Math.min(100, Math.max(0, (low + high) / 2));
      if (validMax) {
        return roundScore((pct / 100) * validMax);
      }
      return roundScore(pct);
    }
  }

  // 3. Plain number or numeric range string: e.g. "52" or "80-90"
  const plainMatch = text.match(
    /^\s*(?:~|>=|<=|>|<)?\s*(\d+(?:\.\d+)?)(?:\s*-\s*~?\s*(\d+(?:\.\d+)?))?\s*\+?\s*$/
  );
  if (plainMatch) {
    const low = Number(plainMatch[1]);
    const high = plainMatch[2] ? Number(plainMatch[2]) : low;
    if (Number.isFinite(low) && Number.isFinite(high)) {
      return roundScore((low + high) / 2);
    }
  }

  // 4. Fallback: first reasonable standalone number in prose
  const fallbackMatch = text.match(
    /(?:~|>=|<=|>|<)\s*(\d+(?:\.\d+)?)|\b(\d+(?:\.\d+)?)\b/
  );
  if (fallbackMatch) {
    const rawNum = Number(fallbackMatch[1] ?? fallbackMatch[2]);
    if (Number.isFinite(rawNum) && rawNum >= 0) {
      return roundScore(rawNum);
    }
  }

  return null;
}

function estimateStageMaxScore(
  stage: SeedTrackObjectiveStageInput,
  sections: SeedTrackObjectiveSectionInput[],
  catalogStage?: ExamCatalogEntry["stages"][number]
): number {
  const stageSections = sections.filter((s) => s.stage_id === stage.id);
  let sum = 0;
  for (const sec of stageSections) {
    if (typeof sec.marks_weight === "number" && sec.marks_weight > 0) {
      sum += sec.marks_weight;
    }
  }
  if (sum > 0) return roundScore(sum);

  if (catalogStage && Array.isArray(catalogStage.sections)) {
    let catSum = 0;
    for (const sec of catalogStage.sections) {
      if (sec.is_exempt) continue;
      if (typeof sec.marks_weight === "number" && sec.marks_weight > 0) {
        catSum += sec.marks_weight;
      } else if (
        typeof sec.question_count === "number" &&
        sec.question_count > 0 &&
        sec.scoring_rules?.correct_marks > 0
      ) {
        catSum += sec.question_count * sec.scoring_rules.correct_marks;
      }
    }
    if (catSum > 0) return roundScore(catSum);
  }

  return 100;
}

function estimateStageCutoffAndBuffer(
  stage: SeedTrackObjectiveStageInput,
  stageMaxScore: number,
  catalogEntry?: ExamCatalogEntry | null,
  catalogStage?: ExamCatalogEntry["stages"][number]
): {
  historicalCutoff: number;
  safetyBuffer: number;
  targetScore: number;
  gateRules: Record<string, unknown>;
} {
  const gateRules = safeParseJsonObject(stage.gate_rules_json);
  let historicalCutoff: number | null = null;

  const baselines = catalogEntry?.cutoff_baselines ?? [];
  if (baselines.length > 0) {
    const matchedBaselines = catalogStage
      ? baselines.filter((b) => b.stage_key === catalogStage.stage_key)
      : [];
    const pool =
      matchedBaselines.length > 0
        ? matchedBaselines
        : (catalogEntry?.stages?.length ?? 0) <= 1
          ? baselines
          : [];

    if (pool.length > 0) {
      // Prefer baseline whose denominator matches stageMaxScore or the final/merit baseline
      let chosen = pool[pool.length - 1];
      for (const b of pool) {
        const denomMatch = b.score_or_percent.match(/\/\s*(\d+(?:\.\d+)?)/);
        if (denomMatch) {
          const denom = Number(denomMatch[1]);
          if (Math.abs(denom - stageMaxScore) < 0.01) {
            chosen = b;
            break;
          }
        }
      }
      historicalCutoff = parseCutoffScoreValue(
        chosen.score_or_percent,
        stageMaxScore
      );
    }
  }

  if (historicalCutoff === null) {
    const minPct =
      typeof gateRules.qualifying_min_percent === "number" &&
      Number.isFinite(gateRules.qualifying_min_percent) &&
      gateRules.qualifying_min_percent > 0
        ? gateRules.qualifying_min_percent
        : typeof gateRules.exemption_threshold === "number" &&
            Number.isFinite(gateRules.exemption_threshold) &&
            gateRules.exemption_threshold > 0
          ? gateRules.exemption_threshold
          : null;
    if (minPct !== null) {
      historicalCutoff = roundScore((minPct / 100) * stageMaxScore);
    }
  }

  if (historicalCutoff === null) {
    historicalCutoff = roundScore(stageMaxScore * 0.55);
  }

  if (historicalCutoff > stageMaxScore) {
    historicalCutoff = roundScore(stageMaxScore * 0.85);
  }

  const rawBuffer =
    stageMaxScore >= 100
      ? Math.max(8, Math.round(stageMaxScore * 0.1))
      : Math.max(1, Math.round(stageMaxScore * 0.08));
  const maxHeadroom = Math.max(0, stageMaxScore - historicalCutoff);
  const safetyBuffer = roundScore(
    Math.min(rawBuffer, maxHeadroom > 0 ? maxHeadroom : 0)
  );
  const targetScore = roundScore(historicalCutoff + safetyBuffer);

  return {
    historicalCutoff,
    safetyBuffer,
    targetScore,
    gateRules,
  };
}

function resolveCatalogStageMatch(
  stage: SeedTrackObjectiveStageInput,
  index: number,
  catalogEntry?: ExamCatalogEntry | null
): ExamCatalogEntry["stages"][number] | undefined {
  if (!catalogEntry || !Array.isArray(catalogEntry.stages)) return undefined;
  const normTitle = stage.title.trim().toLowerCase();
  const byTitle = catalogEntry.stages.find(
    (cs) => cs.title.trim().toLowerCase() === normTitle
  );
  if (byTitle) return byTitle;
  return catalogEntry.stages[index];
}

interface RawObjectiveRow extends ObjectiveRecord {
  stage_title: string | null;
  stage_order_index: number | null;
  revisions_count: number;
}

function isDbClient(value: unknown): value is DbClient {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as DbClient).query === "function" &&
    typeof (value as DbClient).execute === "function"
  );
}

async function hydrateObjectivesForTrack(
  db: DbClient,
  trackId: string
): Promise<ObjectiveWithHierarchy[]> {
  const rows = await db.query<RawObjectiveRow>(
    `SELECT
       o.*,
       es.title AS stage_title,
       es.order_index AS stage_order_index,
       (SELECT COUNT(*) FROM objective_revisions r WHERE r.objective_id = o.id) AS revisions_count
     FROM objectives o
     LEFT JOIN exam_stages es ON es.id = o.stage_id
     WHERE o.track_id = ?
     ORDER BY
       CASE WHEN o.parent_objective_id IS NULL THEN 0 ELSE 1 END ASC,
       COALESCE(es.order_index, 999999) ASC,
       o.created_at ASC`,
    [trackId]
  );

  if (rows.length === 0) return [];

  const versions = await db.query<ObjectiveVersion>(
    `SELECT ov.*
     FROM objective_versions ov
     JOIN objectives o ON o.id = ov.objective_id
     WHERE o.track_id = ?
     ORDER BY ov.version_number DESC`,
    [trackId]
  );

  const versionById = new Map<string, ObjectiveVersion>();
  const latestVersionByObjectiveId = new Map<string, ObjectiveVersion>();
  for (const v of versions) {
    versionById.set(v.id, v);
    if (!latestVersionByObjectiveId.has(v.objective_id)) {
      latestVersionByObjectiveId.set(v.objective_id, v);
    }
  }

  const nodeById = new Map<string, ObjectiveWithHierarchy>();
  const orderIndexById = new Map<string, number>();

  for (const row of rows) {
    const activeVersion =
      (row.active_version_id
        ? versionById.get(row.active_version_id)
        : undefined) ??
      latestVersionByObjectiveId.get(row.id) ??
      null;

    const record: ObjectiveWithHierarchy = {
      id: row.id,
      track_id: row.track_id,
      parent_objective_id: row.parent_objective_id,
      stage_id: row.stage_id,
      syllabus_node_id: row.syllabus_node_id,
      title: row.title,
      intent: row.intent,
      owner_role: row.owner_role,
      lifecycle_state: row.lifecycle_state,
      historical_cutoff: row.historical_cutoff,
      safety_buffer: row.safety_buffer,
      target_score: row.target_score,
      current_projected_score: row.current_projected_score,
      active_version_id: row.active_version_id,
      created_at: row.created_at,
      updated_at: row.updated_at,
      active_version: activeVersion,
      revisions_count: Number(row.revisions_count ?? 0),
      stage_title: row.stage_title ?? null,
      children: [],
    };
    nodeById.set(record.id, record);
    orderIndexById.set(record.id, row.stage_order_index ?? 999999);
  }

  const roots: ObjectiveWithHierarchy[] = [];
  for (const node of nodeById.values()) {
    if (node.parent_objective_id && nodeById.has(node.parent_objective_id)) {
      nodeById.get(node.parent_objective_id)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortChildren = (list: ObjectiveWithHierarchy[]) => {
    list.sort((a, b) => {
      const aRoot = a.parent_objective_id === null ? 0 : 1;
      const bRoot = b.parent_objective_id === null ? 0 : 1;
      if (aRoot !== bRoot) return aRoot - bRoot;
      const aOrd = orderIndexById.get(a.id) ?? 999999;
      const bOrd = orderIndexById.get(b.id) ?? 999999;
      if (aOrd !== bOrd) return aOrd - bOrd;
      return a.created_at.localeCompare(b.created_at);
    });
    for (const item of list) {
      if (item.children.length > 0) {
        sortChildren(item.children);
      }
    }
  };

  sortChildren(roots);
  return roots;
}

export async function listTrackObjectiveHierarchy(
  trackId: string,
  dbOverride?: DbClient
): Promise<ObjectiveWithHierarchy[]> {
  const db = dbOverride ?? (await getDbClient());
  return hydrateObjectivesForTrack(db, trackId);
}

export function seedTrackObjectiveHierarchy(
  params: SeedTrackObjectiveHierarchyParams,
  dbOverride?: DbClient
): Promise<ObjectiveWithHierarchy[]>;
export function seedTrackObjectiveHierarchy(
  dbOverride: DbClient,
  params: SeedTrackObjectiveHierarchyParams
): Promise<ObjectiveWithHierarchy[]>;
export async function seedTrackObjectiveHierarchy(
  arg1: SeedTrackObjectiveHierarchyParams | DbClient,
  arg2?: DbClient | SeedTrackObjectiveHierarchyParams
): Promise<ObjectiveWithHierarchy[]> {
  const firstIsDb = isDbClient(arg1);
  const db: DbClient = firstIsDb
    ? arg1
    : ((arg2 as DbClient | undefined) ?? (await getDbClient()));
  const params: SeedTrackObjectiveHierarchyParams = firstIsDb
    ? (arg2 as SeedTrackObjectiveHierarchyParams)
    : (arg1 as SeedTrackObjectiveHierarchyParams);

  const existingCount = await db.queryOne<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM objectives WHERE track_id = ?",
    [params.trackId]
  );

  if (Number(existingCount?.cnt ?? 0) > 0) {
    return hydrateObjectivesForTrack(db, params.trackId);
  }

  const trackRow =
    (await db.queryOne<{ id: string }>(
      "SELECT id FROM goal_tracks WHERE id = ?",
      [params.trackId]
    )) ?? undefined;
  if (!trackRow) {
    throw new ObjectiveAccountabilityError(
      "Goal track not found.",
      404,
      "TRACK_NOT_FOUND"
    );
  }

  const sortedStages = [...(params.stages ?? [])].sort(
    (a, b) => a.order_index - b.order_index
  );
  const sections = params.sections ?? [];
  const startDate = todayIsoDate();

  const stageDates = sortedStages
    .map((s) => normalizeIsoDateString(s.stage_date))
    .filter((d): d is string => Boolean(d))
    .sort();
  const rootTargetDate =
    normalizeIsoDateString(params.targetDate) ??
    (stageDates.length > 0 ? stageDates[stageDates.length - 1] : null) ??
    addDaysIsoDate(startDate, 180);

  const weekdayMinutes = clampMinutes(
    params.dailyMinutes ?? params.catalogEntry?.default_daily_minutes,
    120
  );
  const weekendMinutes = Math.min(
    480,
    Math.max(weekdayMinutes, Math.round(weekdayMinutes * 1.5))
  );

  const rootIntent =
    params.objectiveStatement?.trim() ||
    params.catalogEntry?.objective_statement?.trim() ||
    `Achieve verified cut-off margin and stage readiness for ${params.trackTitle}.`;

  const stagePlans = sortedStages.map((stage, idx) => {
    const catalogStage = resolveCatalogStageMatch(
      stage,
      idx,
      params.catalogEntry
    );
    const maxScore = estimateStageMaxScore(stage, sections, catalogStage);
    const { historicalCutoff, safetyBuffer, targetScore, gateRules } =
      estimateStageCutoffAndBuffer(
        stage,
        maxScore,
        params.catalogEntry,
        catalogStage
      );
    const stageTargetDate =
      normalizeIsoDateString(stage.stage_date) ?? rootTargetDate;
    const stageSectionIds = sections
      .filter((sec) => sec.stage_id === stage.id)
      .map((sec) => sec.id);

    return {
      stage,
      maxScore,
      historicalCutoff,
      safetyBuffer,
      targetScore,
      gateRules,
      stageTargetDate,
      stageSectionIds,
    };
  });

  const meritPlans = stagePlans.filter(
    (p) => p.gateRules.counts_toward_merit !== false
  );
  const aggregatePool = meritPlans.length > 0 ? meritPlans : stagePlans;

  const rootMaxScore =
    aggregatePool.length > 0
      ? roundScore(aggregatePool.reduce((acc, p) => acc + p.maxScore, 0))
      : 100;
  const rootHistoricalCutoff =
    aggregatePool.length > 0
      ? roundScore(
          aggregatePool.reduce((acc, p) => acc + p.historicalCutoff, 0)
        )
      : 60;
  const rootSafetyBuffer =
    aggregatePool.length > 0
      ? roundScore(aggregatePool.reduce((acc, p) => acc + p.safetyBuffer, 0))
      : 15;
  const rootTargetScore = roundScore(rootHistoricalCutoff + rootSafetyBuffer);

  const ts = nowIso();
  await db.transaction(async (tx) => {
    const recheck = await tx.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM objectives WHERE track_id = ?",
      [params.trackId]
    );
    if (Number(recheck?.cnt ?? 0) > 0) return;

    const insertObjectiveSql = `INSERT INTO objectives (
        id, track_id, parent_objective_id, stage_id, syllabus_node_id,
        title, intent, owner_role, lifecycle_state,
        historical_cutoff, safety_buffer, target_score, current_projected_score,
        active_version_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    const insertVersionSql = `INSERT INTO objective_versions (
        id, objective_id, version_number, scope_json,
        start_date, target_date, daily_minutes_weekday, daily_minutes_weekend,
        measurement_rules_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    const updateActiveVersionSql =
      "UPDATE objectives SET active_version_id = ? WHERE id = ?";

    const rootId = newId();
    const rootVersionId = newId();
    const rootTitle = params.trackTitle.trim() || "Primary Exam Goal";

    await tx.execute(insertObjectiveSql, [
      rootId,
      params.trackId,
      null,
      null,
      null,
      rootTitle,
      rootIntent,
      "aspirant",
      "active",
      rootHistoricalCutoff,
      rootSafetyBuffer,
      rootTargetScore,
      0,
      null,
      ts,
      ts,
    ]);

    await tx.execute(insertVersionSql, [
      rootVersionId,
      rootId,
      1,
      JSON.stringify({
        level: "goal_root",
        trackId: params.trackId,
        stageIds: sortedStages.map((s) => s.id),
        catalogSlug: params.catalogEntry?.slug ?? null,
      }),
      startDate,
      rootTargetDate,
      weekdayMinutes,
      weekendMinutes,
      JSON.stringify({
        metric: "projected_score",
        maxScore: rootMaxScore,
        stageCount: sortedStages.length,
      }),
      ts,
    ]);

    await tx.execute(updateActiveVersionSql, [rootVersionId, rootId]);

    for (const plan of stagePlans) {
      const childId = newId();
      const childVersionId = newId();
      const stageIntent = `Clear ${plan.stage.title} (${plan.stage.stage_kind}) at target ${plan.targetScore}/${plan.maxScore} — ${rootIntent}`;

      await tx.execute(insertObjectiveSql, [
        childId,
        params.trackId,
        rootId,
        plan.stage.id,
        null,
        plan.stage.title,
        stageIntent,
        "aspirant",
        "active",
        plan.historicalCutoff,
        plan.safetyBuffer,
        plan.targetScore,
        0,
        null,
        ts,
        ts,
      ]);

      await tx.execute(insertVersionSql, [
        childVersionId,
        childId,
        1,
        JSON.stringify({
          level: "stage_objective",
          trackId: params.trackId,
          stageId: plan.stage.id,
          stageTitle: plan.stage.title,
          sectionIds: plan.stageSectionIds,
        }),
        startDate,
        plan.stageTargetDate,
        weekdayMinutes,
        weekendMinutes,
        JSON.stringify({
          metric: "projected_score",
          maxScore: plan.maxScore,
          stageKind: plan.stage.stage_kind,
          durationMinutes: plan.stage.duration_minutes ?? null,
          gateRules: plan.gateRules,
        }),
        ts,
      ]);

      await tx.execute(updateActiveVersionSql, [childVersionId, childId]);
    }
  });

  return hydrateObjectivesForTrack(db, params.trackId);
}

export async function createChildObjective(
  input: CreateChildObjectiveInput,
  dbOverride?: DbClient
): Promise<ObjectiveWithHierarchy> {
  const db = dbOverride ?? (await getDbClient());
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    throw new ObjectiveAccountabilityError(
      "Objective title is required.",
      400,
      "INVALID_TITLE"
    );
  }

  const track =
    (await db.queryOne<{
      id: string;
      title: string;
      target_date: string | null;
      daily_minutes: number;
    }>(
      "SELECT id, title, target_date, daily_minutes FROM goal_tracks WHERE id = ?",
      [input.trackId]
    )) ?? undefined;
  if (!track) {
    throw new ObjectiveAccountabilityError(
      "Goal track not found.",
      404,
      "TRACK_NOT_FOUND"
    );
  }

  let resolvedParentId: string | null = null;
  if (input.parentObjectiveId === undefined) {
    const defaultRoot =
      (await db.queryOne<{ id: string }>(
        "SELECT id FROM objectives WHERE track_id = ? AND parent_objective_id IS NULL ORDER BY created_at ASC LIMIT 1",
        [input.trackId]
      )) ?? undefined;
    resolvedParentId = defaultRoot?.id ?? null;
  } else if (input.parentObjectiveId !== null) {
    const parentRow =
      (await db.queryOne<{ id: string; track_id: string }>(
        "SELECT id, track_id FROM objectives WHERE id = ?",
        [input.parentObjectiveId]
      )) ?? undefined;
    if (!parentRow || parentRow.track_id !== input.trackId) {
      throw new ObjectiveAccountabilityError(
        "Parent objective not found for this track.",
        400,
        "INVALID_PARENT_OBJECTIVE"
      );
    }
    resolvedParentId = parentRow.id;
  }

  let stageTitle: string | null = null;
  let stageDate: string | null = null;
  if (input.stageId) {
    const stageRow =
      (await db.queryOne<{
        id: string;
        track_id: string;
        title: string;
        stage_date: string | null;
      }>("SELECT id, track_id, title, stage_date FROM exam_stages WHERE id = ?", [
        input.stageId,
      ])) ?? undefined;
    if (!stageRow || stageRow.track_id !== input.trackId) {
      throw new ObjectiveAccountabilityError(
        "Stage not found for this track.",
        400,
        "INVALID_STAGE"
      );
    }
    stageTitle = stageRow.title;
    stageDate = normalizeIsoDateString(stageRow.stage_date);
  }

  if (input.syllabusNodeId) {
    const nodeRow =
      (await db.queryOne<{ id: string; track_id: string }>(
        "SELECT id, track_id FROM syllabus_nodes WHERE id = ?",
        [input.syllabusNodeId]
      )) ?? undefined;
    if (!nodeRow || nodeRow.track_id !== input.trackId) {
      throw new ObjectiveAccountabilityError(
        "Syllabus node not found for this track.",
        400,
        "INVALID_SYLLABUS_NODE"
      );
    }
  }

  const lifecycleState: ObjectiveLifecycleState =
    input.lifecycleState !== undefined
      ? (() => {
          if (!isValidLifecycleState(input.lifecycleState)) {
            throw new ObjectiveAccountabilityError(
              `Invalid lifecycle state '${String(input.lifecycleState)}'.`,
              400,
              "INVALID_LIFECYCLE_STATE"
            );
          }
          return input.lifecycleState;
        })()
      : "active";

  const parentVersion = resolvedParentId
    ? ((await db.queryOne<ObjectiveVersion>(
        `SELECT ov.*
         FROM objective_versions ov
         JOIN objectives o ON o.active_version_id = ov.id
         WHERE o.id = ?`,
        [resolvedParentId]
      )) ?? undefined)
    : undefined;

  const historicalCutoff =
    typeof input.historicalCutoff === "number" &&
    Number.isFinite(input.historicalCutoff)
      ? roundScore(input.historicalCutoff)
      : null;
  const safetyBuffer =
    typeof input.safetyBuffer === "number" &&
    Number.isFinite(input.safetyBuffer)
      ? roundScore(input.safetyBuffer)
      : 15;
  const targetScore =
    typeof input.targetScore === "number" && Number.isFinite(input.targetScore)
      ? roundScore(input.targetScore)
      : historicalCutoff !== null
        ? roundScore(historicalCutoff + safetyBuffer)
        : null;

  const startDate =
    normalizeIsoDateString(input.startDate) ??
    parentVersion?.start_date ??
    todayIsoDate();
  const targetDate =
    normalizeIsoDateString(input.targetDate) ??
    stageDate ??
    parentVersion?.target_date ??
    normalizeIsoDateString(track.target_date) ??
    addDaysIsoDate(startDate, 90);

  const weekdayMinutes = clampMinutes(
    input.dailyMinutesWeekday,
    parentVersion?.daily_minutes_weekday ??
      clampMinutes(track.daily_minutes, 120)
  );
  const weekendMinutes = clampMinutes(
    input.dailyMinutesWeekend,
    parentVersion?.daily_minutes_weekend ??
      Math.min(480, Math.max(weekdayMinutes, Math.round(weekdayMinutes * 1.5)))
  );

  const ownerRole =
    typeof input.ownerRole === "string" && input.ownerRole.trim()
      ? input.ownerRole.trim()
      : "aspirant";
  const intent =
    typeof input.intent === "string" && input.intent.trim()
      ? input.intent.trim()
      : null;

  const objectiveId = newId();
  const versionId = newId();
  const ts = nowIso();

  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO objectives (
        id, track_id, parent_objective_id, stage_id, syllabus_node_id,
        title, intent, owner_role, lifecycle_state,
        historical_cutoff, safety_buffer, target_score, current_projected_score,
        active_version_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        objectiveId,
        input.trackId,
        resolvedParentId,
        input.stageId ?? null,
        input.syllabusNodeId ?? null,
        title,
        intent,
        ownerRole,
        lifecycleState,
        historicalCutoff,
        safetyBuffer,
        targetScore,
        0,
        null,
        ts,
        ts,
      ]
    );

    await tx.execute(
      `INSERT INTO objective_versions (
        id, objective_id, version_number, scope_json,
        start_date, target_date, daily_minutes_weekday, daily_minutes_weekend,
        measurement_rules_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        versionId,
        objectiveId,
        1,
        JSON.stringify({
          level: resolvedParentId ? "sub_objective" : "goal_root",
          trackId: input.trackId,
          stageId: input.stageId ?? null,
          syllabusNodeId: input.syllabusNodeId ?? null,
        }),
        startDate,
        targetDate,
        weekdayMinutes,
        weekendMinutes,
        JSON.stringify({
          metric: targetScore !== null ? "projected_score" : "completion",
        }),
        ts,
      ]
    );

    await tx.execute("UPDATE objectives SET active_version_id = ? WHERE id = ?", [
      versionId,
      objectiveId,
    ]);
  });

  const objective = (await db.queryOne<ObjectiveRecord>(
    "SELECT * FROM objectives WHERE id = ?",
    [objectiveId]
  ))!;
  const activeVersion = (await db.queryOne<ObjectiveVersion>(
    "SELECT * FROM objective_versions WHERE id = ?",
    [versionId]
  ))!;

  return {
    ...objective,
    active_version: activeVersion,
    revisions_count: 0,
    stage_title: stageTitle,
    children: [],
  };
}

export async function transitionObjectiveState(
  objectiveId: string,
  nextState: ObjectiveLifecycleState,
  dbOverride?: DbClient
): Promise<ObjectiveRecord> {
  const db = dbOverride ?? (await getDbClient());
  if (!isValidLifecycleState(nextState)) {
    throw new ObjectiveAccountabilityError(
      `Invalid objective lifecycle state '${String(nextState)}'.`,
      400,
      "INVALID_LIFECYCLE_STATE"
    );
  }

  const existing =
    (await db.queryOne<ObjectiveRecord>(
      "SELECT * FROM objectives WHERE id = ?",
      [objectiveId]
    )) ?? undefined;
  if (!existing) {
    throw new ObjectiveAccountabilityError(
      "Objective not found.",
      404,
      "OBJECTIVE_NOT_FOUND"
    );
  }

  const allowed = VALID_LIFECYCLE_TRANSITIONS[existing.lifecycle_state] ?? [];
  if (!allowed.includes(nextState)) {
    throw new ObjectiveAccountabilityError(
      `Cannot transition objective from '${existing.lifecycle_state}' to '${nextState}'.`,
      400,
      "INVALID_LIFECYCLE_TRANSITION"
    );
  }

  const ts = nowIso();
  await db.execute(
    "UPDATE objectives SET lifecycle_state = ?, updated_at = ? WHERE id = ?",
    [nextState, ts, objectiveId]
  );

  return (await db.queryOne<ObjectiveRecord>(
    "SELECT * FROM objectives WHERE id = ?",
    [objectiveId]
  ))!;
}

export async function listObjectiveRevisions(
  objectiveId: string,
  dbOverride?: DbClient
): Promise<{
  objective: ObjectiveRecord;
  versions: ObjectiveVersion[];
  revisions: ObjectiveRevision[];
}> {
  const db = dbOverride ?? (await getDbClient());
  const objective =
    (await db.queryOne<ObjectiveRecord>(
      "SELECT * FROM objectives WHERE id = ?",
      [objectiveId]
    )) ?? undefined;
  if (!objective) {
    throw new ObjectiveAccountabilityError(
      "Objective not found.",
      404,
      "OBJECTIVE_NOT_FOUND"
    );
  }

  const versions = await db.query<ObjectiveVersion>(
    `SELECT * FROM objective_versions
     WHERE objective_id = ?
     ORDER BY version_number ASC`,
    [objectiveId]
  );

  const revisions = await db.query<ObjectiveRevision>(
    `SELECT
       r.*,
       fv.version_number AS from_version_number,
       tv.version_number AS to_version_number
     FROM objective_revisions r
     LEFT JOIN objective_versions fv ON fv.id = r.from_version_id
     JOIN objective_versions tv ON tv.id = r.to_version_id
     WHERE r.objective_id = ?
     ORDER BY tv.version_number ASC, r.approved_at ASC`,
    [objectiveId]
  );

  return {
    objective,
    versions,
    revisions,
  };
}

async function collectDescendantObjectives(
  db: DbClient,
  rootObjectiveId: string
): Promise<ObjectiveRecord[]> {
  const allTrackObjectives = await db.query<ObjectiveRecord>(
    `SELECT * FROM objectives
     WHERE track_id = (SELECT track_id FROM objectives WHERE id = ?)
     ORDER BY created_at ASC`,
    [rootObjectiveId]
  );

  const byParent = new Map<string, ObjectiveRecord[]>();
  for (const obj of allTrackObjectives) {
    if (!obj.parent_objective_id) continue;
    const list = byParent.get(obj.parent_objective_id) ?? [];
    list.push(obj);
    byParent.set(obj.parent_objective_id, list);
  }

  const result: ObjectiveRecord[] = [];
  const queue: string[] = [rootObjectiveId];
  const visited = new Set<string>([rootObjectiveId]);

  while (queue.length > 0) {
    const currId = queue.shift()!;
    const children = byParent.get(currId) ?? [];
    for (const child of children) {
      if (!visited.has(child.id)) {
        visited.add(child.id);
        result.push(child);
        queue.push(child.id);
      }
    }
  }
  return result;
}

export async function createObjectiveRevision(
  input: CreateObjectiveRevisionInput,
  dbOverride?: DbClient
): Promise<CreateObjectiveRevisionResult> {
  const db = dbOverride ?? (await getDbClient());

  if (!VALID_REVISION_TYPES.has(input.revisionType)) {
    throw new ObjectiveAccountabilityError(
      `Invalid revisionType '${String(input.revisionType)}'.`,
      400,
      "INVALID_REVISION_TYPE"
    );
  }

  const pivotStrategy: ObjectiveRevisionPivotStrategy =
    input.pivotStrategy ?? "manual";
  if (!VALID_PIVOT_STRATEGIES.has(pivotStrategy)) {
    throw new ObjectiveAccountabilityError(
      `Invalid pivotStrategy '${String(pivotStrategy)}'.`,
      400,
      "INVALID_PIVOT_STRATEGY"
    );
  }

  const triggerReason =
    typeof input.triggerReason === "string" ? input.triggerReason.trim() : "";
  if (!triggerReason) {
    throw new ObjectiveAccountabilityError(
      "triggerReason is required to create an objective revision.",
      400,
      "MISSING_TRIGGER_REASON"
    );
  }

  if (
    input.nextLifecycleState !== undefined &&
    !isValidLifecycleState(input.nextLifecycleState)
  ) {
    throw new ObjectiveAccountabilityError(
      `Invalid nextLifecycleState '${String(input.nextLifecycleState)}'.`,
      400,
      "INVALID_LIFECYCLE_STATE"
    );
  }

  return db.transaction(async (tx): Promise<CreateObjectiveRevisionResult> => {
    const objective =
      (await tx.queryOne<ObjectiveRecord>(
        "SELECT * FROM objectives WHERE id = ?",
        [input.objectiveId]
      )) ?? undefined;
    if (!objective) {
      throw new ObjectiveAccountabilityError(
        "Objective not found.",
        404,
        "OBJECTIVE_NOT_FOUND"
      );
    }

    if (objective.lifecycle_state === "closed") {
      throw new ObjectiveAccountabilityError(
        "Cannot create a revision for a closed objective.",
        400,
        "OBJECTIVE_CLOSED"
      );
    }

    const currentVersion =
      (objective.active_version_id
        ? ((await tx.queryOne<ObjectiveVersion>(
            "SELECT * FROM objective_versions WHERE id = ?",
            [objective.active_version_id]
          )) ?? undefined)
        : undefined) ??
      ((await tx.queryOne<ObjectiveVersion>(
        `SELECT * FROM objective_versions
         WHERE objective_id = ?
         ORDER BY version_number DESC
         LIMIT 1`,
        [objective.id]
      )) ?? undefined);

    const maxRow = await tx.queryOne<{ max_v: number }>(
      "SELECT COALESCE(MAX(version_number), 0) AS max_v FROM objective_versions WHERE objective_id = ?",
      [objective.id]
    );

    const nextVersionNumber = Number(maxRow?.max_v ?? 0) + 1;
    const prevVersionId = currentVersion?.id ?? null;

    const prevScope = safeParseJsonObject(currentVersion?.scope_json);
    const nextScope = {
      ...prevScope,
      ...(input.scopePatch ?? {}),
    };

    const prevRules = safeParseJsonObject(
      currentVersion?.measurement_rules_json
    );
    const nextRules = {
      ...prevRules,
      ...(input.measurementRulesPatch ?? {}),
    };

    const today = todayIsoDate();
    const nextStartDate =
      normalizeIsoDateString(input.startDate) ??
      currentVersion?.start_date ??
      today;
    const nextTargetDate =
      normalizeIsoDateString(input.targetDate) ??
      currentVersion?.target_date ??
      addDaysIsoDate(nextStartDate, 90);

    const prevWeekday = currentVersion?.daily_minutes_weekday ?? 120;
    const prevWeekend = currentVersion?.daily_minutes_weekend ?? 240;
    const nextWeekday = clampMinutes(input.dailyMinutesWeekday, prevWeekday);
    const nextWeekend = clampMinutes(input.dailyMinutesWeekend, prevWeekend);

    const nextHistoricalCutoff =
      input.historicalCutoff !== undefined
        ? input.historicalCutoff === null
          ? null
          : roundScore(input.historicalCutoff)
        : objective.historical_cutoff;
    const nextSafetyBuffer =
      typeof input.safetyBuffer === "number" &&
      Number.isFinite(input.safetyBuffer)
        ? roundScore(input.safetyBuffer)
        : objective.safety_buffer;
    const nextTargetScore =
      input.targetScore !== undefined
        ? input.targetScore === null
          ? null
          : roundScore(input.targetScore)
        : input.historicalCutoff !== undefined ||
            input.safetyBuffer !== undefined
          ? nextHistoricalCutoff !== null
            ? roundScore(nextHistoricalCutoff + nextSafetyBuffer)
            : objective.target_score
          : objective.target_score;

    const nextLifecycleState: ObjectiveLifecycleState =
      input.nextLifecycleState ??
      (objective.lifecycle_state === "draft" ? "draft" : "active");

    const ts = nowIso();
    const newVersionId = newId();
    const revisionId = newId();

    const fairReviewFactors = normalizeFairReviewFactors(
      input.fairReviewFactors
    );
    const fairReviewJson = JSON.stringify(fairReviewFactors);

    // Insert new immutable objective version (never mutate or delete prior versions)
    await tx.execute(
      `INSERT INTO objective_versions (
        id, objective_id, version_number, scope_json,
        start_date, target_date, daily_minutes_weekday, daily_minutes_weekend,
        measurement_rules_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newVersionId,
        objective.id,
        nextVersionNumber,
        JSON.stringify(nextScope),
        nextStartDate,
        nextTargetDate,
        nextWeekday,
        nextWeekend,
        JSON.stringify(nextRules),
        ts,
      ]
    );

    await tx.execute(
      `UPDATE objectives
       SET active_version_id = ?,
           lifecycle_state = ?,
           historical_cutoff = ?,
           safety_buffer = ?,
           target_score = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        newVersionId,
        nextLifecycleState,
        nextHistoricalCutoff,
        nextSafetyBuffer,
        nextTargetScore,
        ts,
        objective.id,
      ]
    );

    // Determine child cascade behavior
    const hasBandwidthOrTimelineChange =
      input.dailyMinutesWeekday !== undefined ||
      input.dailyMinutesWeekend !== undefined ||
      input.targetDate !== undefined ||
      input.startDate !== undefined;
    const shouldCascade =
      input.cascadeToChildren === true ||
      (input.cascadeToChildren !== false && hasBandwidthOrTimelineChange);

    const impactedChildren: ObjectiveRecord[] = [];
    if (shouldCascade) {
      const descendants = await collectDescendantObjectives(tx, objective.id);
      const weekdayRatio = prevWeekday > 0 ? nextWeekday / prevWeekday : 1;
      const weekendRatio = prevWeekend > 0 ? nextWeekend / prevWeekend : 1;

      for (const child of descendants) {
        if (child.lifecycle_state === "closed") continue;

        const childCurrentVersion =
          (child.active_version_id
            ? ((await tx.queryOne<ObjectiveVersion>(
                "SELECT * FROM objective_versions WHERE id = ?",
                [child.active_version_id]
              )) ?? undefined)
            : undefined) ??
          ((await tx.queryOne<ObjectiveVersion>(
            `SELECT * FROM objective_versions
             WHERE objective_id = ?
             ORDER BY version_number DESC
             LIMIT 1`,
            [child.id]
          )) ?? undefined);

        const childMaxRow = await tx.queryOne<{ max_v: number }>(
          "SELECT COALESCE(MAX(version_number), 0) AS max_v FROM objective_versions WHERE objective_id = ?",
          [child.id]
        );

        const childPrevWeekday =
          childCurrentVersion?.daily_minutes_weekday ?? prevWeekday;
        const childPrevWeekend =
          childCurrentVersion?.daily_minutes_weekend ?? prevWeekend;

        const childNextWeekday =
          input.dailyMinutesWeekday !== undefined
            ? childPrevWeekday === prevWeekday
              ? nextWeekday
              : clampMinutes(Math.round(childPrevWeekday * weekdayRatio), nextWeekday)
            : childPrevWeekday;

        const childNextWeekend =
          input.dailyMinutesWeekend !== undefined
            ? childPrevWeekend === prevWeekend
              ? nextWeekend
              : clampMinutes(Math.round(childPrevWeekend * weekendRatio), nextWeekend)
            : childPrevWeekend;

        const childPrevStart = childCurrentVersion?.start_date ?? nextStartDate;
        const childPrevTarget =
          childCurrentVersion?.target_date ?? nextTargetDate;
        let childNextTarget = childPrevTarget;
        if (input.targetDate !== undefined) {
          if (
            childPrevTarget === currentVersion?.target_date ||
            childPrevTarget > nextTargetDate
          ) {
            childNextTarget = nextTargetDate;
          }
        }

        const childNextVersionId = newId();
        const childNextVersionNumber = Number(childMaxRow?.max_v ?? 0) + 1;
        const childPrevScope = safeParseJsonObject(
          childCurrentVersion?.scope_json
        );
        const childNextScope = {
          ...childPrevScope,
          cascadedFromObjectiveId: objective.id,
          cascadedFromRevisionId: revisionId,
          cascadeStrategy: pivotStrategy,
        };

        await tx.execute(
          `INSERT INTO objective_versions (
            id, objective_id, version_number, scope_json,
            start_date, target_date, daily_minutes_weekday, daily_minutes_weekend,
            measurement_rules_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            childNextVersionId,
            child.id,
            childNextVersionNumber,
            JSON.stringify(childNextScope),
            childPrevStart,
            childNextTarget,
            childNextWeekday,
            childNextWeekend,
            childCurrentVersion?.measurement_rules_json ?? "{}",
            ts,
          ]
        );

        await tx.execute(
          `UPDATE objectives
           SET active_version_id = ?, updated_at = ?
           WHERE id = ?`,
          [childNextVersionId, ts, child.id]
        );

        const childImpactSummary: ObjectiveRevisionImpactSummary = {
          affectedChildObjectiveIds: [],
          cascadeCount: 0,
          previousTargetDate: childPrevTarget,
          nextTargetDate: childNextTarget,
          previousDailyMinutesWeekday: childPrevWeekday,
          nextDailyMinutesWeekday: childNextWeekday,
          previousDailyMinutesWeekend: childPrevWeekend,
          nextDailyMinutesWeekend: childNextWeekend,
          notes: `Cascaded from parent objective '${objective.title}' (${pivotStrategy}).`,
        };

        await tx.execute(
          `INSERT INTO objective_revisions (
            id, objective_id, from_version_id, to_version_id,
            revision_type, pivot_strategy, trigger_reason,
            impact_summary_json, fair_review_factors_json, approved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newId(),
            child.id,
            childCurrentVersion?.id ?? null,
            childNextVersionId,
            input.revisionType,
            pivotStrategy,
            `Cascaded from parent revision: ${triggerReason}`,
            JSON.stringify(childImpactSummary),
            fairReviewJson,
            ts,
          ]
        );

        const updatedChild = (await tx.queryOne<ObjectiveRecord>(
          "SELECT * FROM objectives WHERE id = ?",
          [child.id]
        ))!;
        impactedChildren.push(updatedChild);
      }
    }

    const extraChildIds = Array.isArray(
      input.impactSummary?.affectedChildObjectiveIds
    )
      ? input.impactSummary.affectedChildObjectiveIds.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0
        )
      : [];
    const affectedChildObjectiveIds = Array.from(
      new Set([...impactedChildren.map((c) => c.id), ...extraChildIds])
    );

    const impactSummary: ObjectiveRevisionImpactSummary = {
      ...input.impactSummary,
      affectedChildObjectiveIds,
      cascadeCount: affectedChildObjectiveIds.length,
      previousTargetDate:
        input.impactSummary?.previousTargetDate ??
        currentVersion?.target_date ??
        null,
      nextTargetDate: input.impactSummary?.nextTargetDate ?? nextTargetDate,
      previousDailyMinutesWeekday:
        input.impactSummary?.previousDailyMinutesWeekday ?? prevWeekday,
      nextDailyMinutesWeekday:
        input.impactSummary?.nextDailyMinutesWeekday ?? nextWeekday,
      previousDailyMinutesWeekend:
        input.impactSummary?.previousDailyMinutesWeekend ?? prevWeekend,
      nextDailyMinutesWeekend:
        input.impactSummary?.nextDailyMinutesWeekend ?? nextWeekend,
    };

    await tx.execute(
      `INSERT INTO objective_revisions (
        id, objective_id, from_version_id, to_version_id,
        revision_type, pivot_strategy, trigger_reason,
        impact_summary_json, fair_review_factors_json, approved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        revisionId,
        objective.id,
        prevVersionId,
        newVersionId,
        input.revisionType,
        pivotStrategy,
        triggerReason,
        JSON.stringify(impactSummary),
        fairReviewJson,
        ts,
      ]
    );

    const updatedObjective = (await tx.queryOne<ObjectiveRecord>(
      "SELECT * FROM objectives WHERE id = ?",
      [objective.id]
    ))!;
    const createdVersion = (await tx.queryOne<ObjectiveVersion>(
      "SELECT * FROM objective_versions WHERE id = ?",
      [newVersionId]
    ))!;
    const createdRevision = (await tx.queryOne<ObjectiveRevision>(
      `SELECT
         r.*,
         fv.version_number AS from_version_number,
         tv.version_number AS to_version_number
       FROM objective_revisions r
       LEFT JOIN objective_versions fv ON fv.id = r.from_version_id
       JOIN objective_versions tv ON tv.id = r.to_version_id
       WHERE r.id = ?`,
      [revisionId]
    ))!;

    return {
      objective: updatedObjective,
      version: createdVersion,
      revision: createdRevision,
      impactedChildren,
    };
  });
}
