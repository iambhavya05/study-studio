import { getDbClient, type DbClient } from "@/lib/db/client";
import { newId, nowIso } from "@/lib/db";
import { recomputeTrackSupplyCountsAndRollups } from "@/lib/exam/syllabus-graph";
import type { MaturityLevel } from "@/types/study-studio-v6-5";
import {
  ERROR_BUCKET_META,
  type CorrectiveAction,
  type CorrectiveActionRemediationPlan,
  type CorrectiveActionStatus,
  type ErrorBucket,
} from "@/types/study-studio-v6-7";

export const DEFAULT_VERIFICATION_ACCURACY_THRESHOLD = 80;
export const DEFAULT_ORAL_DEFENSE_ACCURACY_THRESHOLD = 70;

export class CorrectiveActionError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    status = 400,
    code = "CORRECTIVE_ACTION_ERROR",
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "CorrectiveActionError";
    this.status = status;
    this.code = code;
    if (details) {
      this.details = details;
    }
  }
}

export interface OpenCorrectiveActionInput {
  trackId: string;
  stageId?: string | null;
  syllabusNodeId?: string | null;
  sourceAttemptId?: string | null;
  errorBucket: ErrorBucket;
  rootCauseNote: string;
  remediationPlan?: Partial<CorrectiveActionRemediationPlan>;
  deadlineDate?: string | null;
}

export interface VerifyCorrectiveActionParams {
  actionId: string;
  verificationEvidenceId: string;
  evidenceType: "verification_drill" | "timed_mock" | "oral_defense";
  accuracyPercent: number;
  totalQuestions?: number;
  stageId?: string | null;
  promotedMaturityLevel?: MaturityLevel;
  notes?: string;
}

export interface VerifyCorrectiveActionResult {
  action: CorrectiveAction;
  promotedNodeId: string | null;
  updatedStageTargetId: string | null;
  stageMaturityLevel: MaturityLevel | null;
}

interface RawCorrectiveActionRow {
  id: string;
  track_id: string;
  stage_id: string | null;
  syllabus_node_id: string | null;
  source_attempt_id: string | null;
  error_bucket: string;
  root_cause_note: string;
  remediation_plan_json: string;
  deadline_date: string | null;
  status: string;
  verification_evidence_id: string | null;
  created_at: string;
  closed_at: string | null;
  node_title?: string | null;
  stage_title?: string | null;
}

interface RawSyllabusNodeRow {
  id: string;
  track_id: string;
  title: string;
  maturity_level: number;
  study_percent: number;
  drill_reps: number;
  accuracy_percent: number;
}

interface RawStageTargetRow {
  id: string;
  stage_id: string;
  syllabus_node_id: string;
  required_modality: string;
  target_bloom_level: string;
  stage_maturity_level: number;
  stage_verified_percent: number;
  last_verified_at: string | null;
}

const VALID_ERROR_BUCKETS = new Set<ErrorBucket>([
  "supply_gap",
  "concept_decay",
  "silly_misread",
  "strategy_time_trap",
]);

const VALID_ACTION_STATUSES = new Set<CorrectiveActionStatus>([
  "open",
  "in_progress",
  "awaiting_verification",
  "verified_closed",
]);

const VALID_EVIDENCE_TYPES = new Set<
  VerifyCorrectiveActionParams["evidenceType"]
>(["verification_drill", "timed_mock", "oral_defense"]);

const VALID_SUGGESTED_ACTIVITIES = new Set<
  NonNullable<CorrectiveActionRemediationPlan["suggestedActivity"]>
>(["revise_source", "verification_drill", "oral_defense", "timed_mock"]);

function isDbClient(val: unknown): val is DbClient {
  return Boolean(
    val &&
      typeof val === "object" &&
      "query" in val &&
      typeof (val as DbClient).query === "function" &&
      "execute" in val &&
      typeof (val as DbClient).execute === "function" &&
      "transaction" in val &&
      typeof (val as DbClient).transaction === "function"
  );
}

function runInTx<T>(db: DbClient, fn: (tx: DbClient) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}

function cleanNullable(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function round2(val: number): number {
  const rounded = Math.round(val * 100) / 100;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

function clampMaturity(val: unknown, fallback: MaturityLevel = 0): MaturityLevel {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  if (n <= 0) return 0;
  if (n >= 4) return 4;
  return n as MaturityLevel;
}

async function assertTrackExists(db: DbClient, trackId: string): Promise<void> {
  const cleanId = (trackId || "").trim();
  if (!cleanId) {
    throw new CorrectiveActionError(
      "trackId is required.",
      400,
      "MISSING_TRACK_ID"
    );
  }
  const row = await db.queryOne<{ id: string }>(
    "SELECT id FROM goal_tracks WHERE id = ? LIMIT 1",
    [cleanId]
  );
  if (!row) {
    throw new CorrectiveActionError(
      "Goal track not found.",
      404,
      "TRACK_NOT_FOUND"
    );
  }
}

function validateErrorBucket(bucket: unknown): ErrorBucket {
  if (
    typeof bucket === "string" &&
    VALID_ERROR_BUCKETS.has(bucket as ErrorBucket)
  ) {
    return bucket as ErrorBucket;
  }
  throw new CorrectiveActionError(
    "errorBucket must be one of 'supply_gap', 'concept_decay', 'silly_misread', or 'strategy_time_trap'.",
    400,
    "INVALID_ERROR_BUCKET"
  );
}

function buildDefaultRemediationPlan(
  errorBucket: ErrorBucket,
  nodeTitle: string | null
): CorrectiveActionRemediationPlan {
  const topic = nodeTitle || "this topic";
  switch (errorBucket) {
    case "supply_gap":
      return {
        targetChunkHint: `Attach authoritative notes or bare-text provenance for ${topic}`,
        drillQuestionCount: 5,
        passAccuracyThreshold: DEFAULT_VERIFICATION_ACCURACY_THRESHOLD,
        suggestedActivity: "revise_source",
        steps: [
          `Link or upload authoritative source material covering ${topic}.`,
          "Extract key rules and exceptions into structured recall notes.",
          "Pass the 5-question verification drill with at least 80% accuracy.",
        ],
      };
    case "concept_decay":
      return {
        targetChunkHint: `Re-consolidate core principle & exceptions for ${topic}`,
        drillQuestionCount: 5,
        passAccuracyThreshold: DEFAULT_VERIFICATION_ACCURACY_THRESHOLD,
        suggestedActivity: "verification_drill",
        steps: [
          `Review the underlying principle and boundary exceptions in ${topic}.`,
          "Explain the rule vs. counter-exception in your own words without notes.",
          "Complete a 5-question verification drill (>= 80%) to prove retention.",
        ],
      };
    case "silly_misread":
      return {
        targetChunkHint: `Stem qualifiers, NOT/EXCEPT traps, and unit checks in ${topic}`,
        drillQuestionCount: 5,
        passAccuracyThreshold: DEFAULT_VERIFICATION_ACCURACY_THRESHOLD,
        suggestedActivity: "verification_drill",
        steps: [
          "Highlight negation words (NOT, EXCEPT, ONLY, INCORRECT) before reading options.",
          "Verify the exact question ask against each distractor before locking an option.",
          "Pass a 5-question qualifier-trap verification drill (>= 80%).",
        ],
      };
    case "strategy_time_trap":
      return {
        targetChunkHint: `Pass 1/2/3 triage & 50-50 EV discipline for ${topic}`,
        drillQuestionCount: 5,
        passAccuracyThreshold: DEFAULT_VERIFICATION_ACCURACY_THRESHOLD,
        suggestedActivity: "timed_mock",
        steps: [
          "Enforce a 60-second skip trigger on multi-step traps during Pass 1.",
          "Apply positive-EV 50-50 elimination discipline aligned to the stage marking rule.",
          "Pass a timed 5-question pacing verification check (>= 80%).",
        ],
      };
  }
}

function parseRemediationPlan(
  rawJson: string | null | undefined,
  errorBucket: ErrorBucket,
  nodeTitle: string | null
): CorrectiveActionRemediationPlan {
  const defaults = buildDefaultRemediationPlan(errorBucket, nodeTitle);
  if (!rawJson || typeof rawJson !== "string") {
    return defaults;
  }
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return defaults;
    }

    const steps = Array.isArray(parsed.steps)
      ? parsed.steps
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s) => s.trim())
      : [];

    const passAccuracyThreshold =
      typeof parsed.passAccuracyThreshold === "number" &&
      Number.isFinite(parsed.passAccuracyThreshold) &&
      parsed.passAccuracyThreshold > 0 &&
      parsed.passAccuracyThreshold <= 100
        ? Math.round(parsed.passAccuracyThreshold * 100) / 100
        : defaults.passAccuracyThreshold;

    const drillQuestionCount =
      typeof parsed.drillQuestionCount === "number" &&
      Number.isFinite(parsed.drillQuestionCount) &&
      parsed.drillQuestionCount >= 1
        ? Math.round(parsed.drillQuestionCount)
        : defaults.drillQuestionCount;

    const suggestedActivity =
      typeof parsed.suggestedActivity === "string" &&
      VALID_SUGGESTED_ACTIVITIES.has(
        parsed.suggestedActivity as NonNullable<
          CorrectiveActionRemediationPlan["suggestedActivity"]
        >
      )
        ? (parsed.suggestedActivity as CorrectiveActionRemediationPlan["suggestedActivity"])
        : defaults.suggestedActivity;

    const targetChunkHint =
      typeof parsed.targetChunkHint === "string" && parsed.targetChunkHint.trim()
        ? parsed.targetChunkHint.trim()
        : defaults.targetChunkHint;

    return {
      ...(targetChunkHint ? { targetChunkHint } : {}),
      ...(drillQuestionCount !== undefined ? { drillQuestionCount } : {}),
      ...(passAccuracyThreshold !== undefined ? { passAccuracyThreshold } : {}),
      ...(suggestedActivity ? { suggestedActivity } : {}),
      steps: steps.length > 0 ? steps : defaults.steps,
    };
  } catch {
    return defaults;
  }
}

function mergeRemediationPlan(
  base: CorrectiveActionRemediationPlan,
  patch?: Partial<CorrectiveActionRemediationPlan>
): CorrectiveActionRemediationPlan {
  if (!patch) return base;

  const nextSteps = Array.isArray(patch.steps)
    ? patch.steps
        .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        .map((s) => s.trim())
    : [];

  const nextThreshold =
    patch.passAccuracyThreshold !== undefined &&
    Number.isFinite(Number(patch.passAccuracyThreshold)) &&
    Number(patch.passAccuracyThreshold) > 0 &&
    Number(patch.passAccuracyThreshold) <= 100
      ? Math.round(Number(patch.passAccuracyThreshold) * 100) / 100
      : base.passAccuracyThreshold;

  const nextDrillCount =
    patch.drillQuestionCount !== undefined &&
    Number.isFinite(Number(patch.drillQuestionCount)) &&
    Number(patch.drillQuestionCount) >= 1
      ? Math.round(Number(patch.drillQuestionCount))
      : base.drillQuestionCount;

  const nextActivity =
    typeof patch.suggestedActivity === "string" &&
    VALID_SUGGESTED_ACTIVITIES.has(
      patch.suggestedActivity as NonNullable<
        CorrectiveActionRemediationPlan["suggestedActivity"]
      >
    )
      ? patch.suggestedActivity
      : base.suggestedActivity;

  const nextHint =
    typeof patch.targetChunkHint === "string" && patch.targetChunkHint.trim()
      ? patch.targetChunkHint.trim()
      : base.targetChunkHint;

  return {
    ...(nextHint ? { targetChunkHint: nextHint } : {}),
    ...(nextDrillCount !== undefined ? { drillQuestionCount: nextDrillCount } : {}),
    ...(nextThreshold !== undefined ? { passAccuracyThreshold: nextThreshold } : {}),
    ...(nextActivity ? { suggestedActivity: nextActivity } : {}),
    steps: nextSteps.length > 0 ? nextSteps : base.steps,
  };
}

function hydrateCorrectiveAction(row: RawCorrectiveActionRow): CorrectiveAction {
  const errorBucket = VALID_ERROR_BUCKETS.has(row.error_bucket as ErrorBucket)
    ? (row.error_bucket as ErrorBucket)
    : "concept_decay";
  const status = VALID_ACTION_STATUSES.has(row.status as CorrectiveActionStatus)
    ? (row.status as CorrectiveActionStatus)
    : "open";
  const nodeTitle = row.node_title ?? null;
  const stageTitle = row.stage_title ?? null;
  const plan = parseRemediationPlan(row.remediation_plan_json, errorBucket, nodeTitle);

  return {
    id: row.id,
    track_id: row.track_id,
    stage_id: row.stage_id ?? null,
    syllabus_node_id: row.syllabus_node_id ?? null,
    source_attempt_id: row.source_attempt_id ?? null,
    error_bucket: errorBucket,
    root_cause_note: row.root_cause_note,
    remediation_plan_json: row.remediation_plan_json,
    deadline_date: row.deadline_date ?? null,
    status,
    verification_evidence_id: row.verification_evidence_id ?? null,
    created_at: row.created_at,
    closed_at: row.closed_at ?? null,
    node_title: nodeTitle,
    stage_title: stageTitle,
    remediation_plan: plan,
  };
}

async function fetchHydratedActionRow(
  db: DbClient,
  actionId: string
): Promise<CorrectiveAction | null> {
  const row = await db.queryOne<RawCorrectiveActionRow>(
    `SELECT ca.*, sn.title AS node_title, es.title AS stage_title
     FROM corrective_actions ca
     LEFT JOIN syllabus_nodes sn ON sn.id = ca.syllabus_node_id
     LEFT JOIN exam_stages es ON es.id = ca.stage_id
     WHERE ca.id = ?
     LIMIT 1`,
    [actionId]
  );
  return row ? hydrateCorrectiveAction(row) : null;
}

/**
 * Opens a corrective action from an error autopsy or deduplicates against an existing
 * active (`open`, `in_progress`, or `awaiting_verification`) item for the same
 * `(track_id, syllabus_node_id, error_bucket)`.
 */
export async function openCorrectiveActionFromAutopsy(
  input: OpenCorrectiveActionInput,
  dbOverride?: DbClient
): Promise<CorrectiveAction>;
export async function openCorrectiveActionFromAutopsy(
  db: DbClient,
  input: OpenCorrectiveActionInput
): Promise<CorrectiveAction>;
export async function openCorrectiveActionFromAutopsy(
  arg1: OpenCorrectiveActionInput | DbClient,
  arg2?: DbClient | OpenCorrectiveActionInput
): Promise<CorrectiveAction> {
  const dbFirst = isDbClient(arg1);
  const db = dbFirst
    ? arg1
    : isDbClient(arg2)
      ? arg2
      : await getDbClient();
  const input = (dbFirst ? arg2 : arg1) as OpenCorrectiveActionInput | undefined;

  if (!input || typeof input !== "object") {
    throw new CorrectiveActionError(
      "Corrective action payload is required.",
      400,
      "MISSING_INPUT"
    );
  }

  const trackId = (input.trackId || "").trim();
  await assertTrackExists(db, trackId);

  const errorBucket = validateErrorBucket(input.errorBucket);
  const rootCauseNote =
    typeof input.rootCauseNote === "string" ? input.rootCauseNote.trim() : "";
  if (!rootCauseNote) {
    throw new CorrectiveActionError(
      "rootCauseNote is required.",
      400,
      "MISSING_ROOT_CAUSE"
    );
  }

  const stageId = cleanNullable(input.stageId);
  const syllabusNodeId = cleanNullable(input.syllabusNodeId);
  const sourceAttemptId = cleanNullable(input.sourceAttemptId);
  const deadlineDate = cleanNullable(input.deadlineDate);

  const actionId = await runInTx(db, async (tx) => {
    let nodeTitle: string | null = null;
    if (syllabusNodeId) {
      const nodeRow = await tx.queryOne<{ id: string; title: string }>(
        "SELECT id, title FROM syllabus_nodes WHERE id = ? AND track_id = ? LIMIT 1",
        [syllabusNodeId, trackId]
      );
      if (!nodeRow) {
        throw new CorrectiveActionError(
          "Referenced syllabusNodeId does not belong to this track.",
          404,
          "SYLLABUS_NODE_NOT_FOUND"
        );
      }
      nodeTitle = nodeRow.title;
    }

    if (stageId) {
      const stageRow = await tx.queryOne<{ id: string }>(
        "SELECT id FROM exam_stages WHERE id = ? AND track_id = ? LIMIT 1",
        [stageId, trackId]
      );
      if (!stageRow) {
        throw new CorrectiveActionError(
          "Referenced stageId does not belong to this track.",
          404,
          "STAGE_NOT_FOUND"
        );
      }
    }

    const existing =
      syllabusNodeId === null
        ? await tx.queryOne<RawCorrectiveActionRow>(
            `SELECT *
             FROM corrective_actions
             WHERE track_id = ?
               AND syllabus_node_id IS NULL
               AND error_bucket = ?
               AND status IN ('open', 'in_progress', 'awaiting_verification')
             ORDER BY created_at DESC
             LIMIT 1`,
            [trackId, errorBucket]
          )
        : await tx.queryOne<RawCorrectiveActionRow>(
            `SELECT *
             FROM corrective_actions
             WHERE track_id = ?
               AND syllabus_node_id = ?
               AND error_bucket = ?
               AND status IN ('open', 'in_progress', 'awaiting_verification')
             ORDER BY created_at DESC
             LIMIT 1`,
            [trackId, syllabusNodeId, errorBucket]
          );

    if (existing) {
      const existingPlan = parseRemediationPlan(
        existing.remediation_plan_json,
        errorBucket,
        nodeTitle
      );
      const mergedPlan = mergeRemediationPlan(existingPlan, input.remediationPlan);
      const nextPlanJson = JSON.stringify(mergedPlan);
      const nextAttemptId =
        input.sourceAttemptId !== undefined
          ? sourceAttemptId
          : existing.source_attempt_id;
      const nextStageId =
        input.stageId !== undefined ? stageId : existing.stage_id;
      const nextDeadline =
        input.deadlineDate !== undefined ? deadlineDate : existing.deadline_date;

      await tx.execute(
        `UPDATE corrective_actions
         SET root_cause_note = ?,
             remediation_plan_json = ?,
             source_attempt_id = ?,
             stage_id = ?,
             deadline_date = ?
         WHERE id = ?`,
        [
          rootCauseNote,
          nextPlanJson,
          nextAttemptId,
          nextStageId,
          nextDeadline,
          existing.id,
        ]
      );

      return existing.id;
    }

    const defaultPlan = buildDefaultRemediationPlan(errorBucket, nodeTitle);
    const finalPlan = mergeRemediationPlan(defaultPlan, input.remediationPlan);
    const id = newId();
    const ts = nowIso();

    await tx.execute(
      `INSERT INTO corrective_actions (
        id, track_id, stage_id, syllabus_node_id, source_attempt_id,
        error_bucket, root_cause_note, remediation_plan_json,
        deadline_date, status, verification_evidence_id, created_at, closed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, NULL)`,
      [
        id,
        trackId,
        stageId,
        syllabusNodeId,
        sourceAttemptId,
        errorBucket,
        rootCauseNote,
        JSON.stringify(finalPlan),
        deadlineDate,
        ts,
      ]
    );

    return id;
  });

  const created = await fetchHydratedActionRow(db, actionId);
  if (!created) {
    throw new CorrectiveActionError(
      "Failed to load persisted corrective action.",
      500,
      "PERSISTENCE_ERROR"
    );
  }
  return created;
}

/**
 * Lists corrective actions for a track, joined with `syllabus_nodes.title` and `exam_stages.title`.
 */
export async function listTrackCorrectiveActions(
  trackId: string,
  opts?: {
    status?: CorrectiveActionStatus | "all";
    errorBucket?: ErrorBucket | "all";
  },
  dbOverride?: DbClient
): Promise<CorrectiveAction[]> {
  const db = dbOverride ?? (await getDbClient());
  const cleanTrackId = (trackId || "").trim();
  await assertTrackExists(db, cleanTrackId);

  const clauses = ["ca.track_id = ?"];
  const params: unknown[] = [cleanTrackId];

  if (opts?.status && opts.status !== "all") {
    if (!VALID_ACTION_STATUSES.has(opts.status)) {
      throw new CorrectiveActionError(
        `Invalid corrective action status filter: ${String(opts.status)}`,
        400,
        "INVALID_STATUS"
      );
    }
    clauses.push("ca.status = ?");
    params.push(opts.status);
  }

  if (opts?.errorBucket && opts.errorBucket !== "all") {
    const bucket = validateErrorBucket(opts.errorBucket);
    clauses.push("ca.error_bucket = ?");
    params.push(bucket);
  }

  const rows = await db.query<RawCorrectiveActionRow>(
    `SELECT ca.*, sn.title AS node_title, es.title AS stage_title
     FROM corrective_actions ca
     LEFT JOIN syllabus_nodes sn ON sn.id = ca.syllabus_node_id
     LEFT JOIN exam_stages es ON es.id = ca.stage_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY
       CASE ca.status
         WHEN 'open' THEN 0
         WHEN 'in_progress' THEN 1
         WHEN 'awaiting_verification' THEN 2
         ELSE 3
       END ASC,
       ca.created_at DESC`,
    params
  );

  return rows.map(hydrateCorrectiveAction);
}

/**
 * Fetches a single corrective action by ID, joined with node and stage titles.
 */
export async function getCorrectiveActionById(
  actionId: string,
  dbOverride?: DbClient
): Promise<CorrectiveAction | null> {
  const cleanId = (actionId || "").trim();
  if (!cleanId) return null;
  const db = dbOverride ?? (await getDbClient());
  return fetchHydratedActionRow(db, cleanId);
}

/**
 * Updates corrective action workflow status (`open`, `in_progress`, `awaiting_verification`).
 * Blocks direct transitions to `verified_closed` without independent verification evidence.
 */
export async function updateCorrectiveActionStatus(
  actionId: string,
  status: Exclude<CorrectiveActionStatus, "verified_closed">,
  dbOverride?: DbClient
): Promise<CorrectiveAction> {
  const db = dbOverride ?? (await getDbClient());
  const cleanId = (actionId || "").trim();
  if (!cleanId) {
    throw new CorrectiveActionError(
      "actionId is required.",
      400,
      "MISSING_ACTION_ID"
    );
  }

  if ((status as string) === "verified_closed") {
    throw new CorrectiveActionError(
      "Direct transition to 'verified_closed' is forbidden; submit independent verification evidence via verifyAndCloseCorrectiveAction().",
      400,
      "DIRECT_CLOSURE_FORBIDDEN"
    );
  }

  if (
    status !== "open" &&
    status !== "in_progress" &&
    status !== "awaiting_verification"
  ) {
    throw new CorrectiveActionError(
      `Invalid status "${String(status)}". Expected 'open', 'in_progress', or 'awaiting_verification'.`,
      400,
      "INVALID_STATUS"
    );
  }

  const existing = await fetchHydratedActionRow(db, cleanId);
  if (!existing) {
    throw new CorrectiveActionError(
      "Corrective action not found.",
      404,
      "ACTION_NOT_FOUND"
    );
  }

  if (existing.status === "verified_closed") {
    throw new CorrectiveActionError(
      "Cannot change status of a verified_closed corrective action.",
      409,
      "ALREADY_VERIFIED_CLOSED"
    );
  }

  await db.execute("UPDATE corrective_actions SET status = ? WHERE id = ?", [
    status,
    cleanId,
  ]);

  const updated = await fetchHydratedActionRow(db, cleanId);
  if (!updated) {
    throw new CorrectiveActionError(
      "Corrective action not found after update.",
      404,
      "ACTION_NOT_FOUND"
    );
  }
  return updated;
}

/**
 * Evidence-gated corrective action closure.
 * Requires non-empty `verificationEvidenceId` and accuracy meeting the pass threshold
 * (`remediation_plan.passAccuracyThreshold ?? 80`, or `70` for `oral_defense`).
 * Below threshold: moves status to `awaiting_verification` and throws 422 `CorrectiveActionError`.
 * On pass: closes action (`verified_closed`), promotes ONLY `action.stage_id`'s `stage_node_targets`
 * row (`>= 3`, or `4` if `accuracyPercent >= 90` and `evidenceType !== 'verification_drill'`),
 * and updates `syllabus_nodes` maturity and accuracy inside a transaction.
 */
export async function verifyAndCloseCorrectiveAction(
  params: VerifyCorrectiveActionParams,
  dbOverride?: DbClient
): Promise<VerifyCorrectiveActionResult> {
  const db = dbOverride ?? (await getDbClient());
  const actionId = (params.actionId || "").trim();
  if (!actionId) {
    throw new CorrectiveActionError(
      "actionId is required.",
      400,
      "MISSING_ACTION_ID"
    );
  }

  const existing = await fetchHydratedActionRow(db, actionId);
  if (!existing) {
    throw new CorrectiveActionError(
      "Corrective action not found.",
      404,
      "ACTION_NOT_FOUND"
    );
  }

  const evidenceId =
    typeof params.verificationEvidenceId === "string"
      ? params.verificationEvidenceId.trim()
      : "";
  if (!evidenceId) {
    throw new CorrectiveActionError(
      "Independent verificationEvidenceId is required to close a corrective action.",
      422,
      "MISSING_VERIFICATION_EVIDENCE",
      {
        action: existing,
        requiredThreshold:
          params.evidenceType === "oral_defense"
            ? DEFAULT_ORAL_DEFENSE_ACCURACY_THRESHOLD
            : existing.remediation_plan?.passAccuracyThreshold ??
              DEFAULT_VERIFICATION_ACCURACY_THRESHOLD,
        achievedAccuracy: Number.isFinite(Number(params.accuracyPercent))
          ? Number(params.accuracyPercent)
          : 0,
      }
    );
  }

  if (!VALID_EVIDENCE_TYPES.has(params.evidenceType)) {
    throw new CorrectiveActionError(
      "evidenceType must be 'verification_drill', 'timed_mock', or 'oral_defense'.",
      400,
      "INVALID_EVIDENCE_TYPE"
    );
  }

  const rawAccuracy = Number(params.accuracyPercent);
  if (!Number.isFinite(rawAccuracy) || rawAccuracy < 0 || rawAccuracy > 100) {
    throw new CorrectiveActionError(
      "accuracyPercent must be a finite number between 0 and 100.",
      400,
      "INVALID_ACCURACY_PERCENT"
    );
  }
  const accuracyPercent = round2(rawAccuracy);

  if (existing.status === "verified_closed") {
    throw new CorrectiveActionError(
      "Corrective action is already verified and closed.",
      409,
      "ALREADY_VERIFIED_CLOSED",
      { action: existing }
    );
  }

  const planThreshold =
    typeof existing.remediation_plan?.passAccuracyThreshold === "number" &&
    Number.isFinite(existing.remediation_plan.passAccuracyThreshold)
      ? existing.remediation_plan.passAccuracyThreshold
      : DEFAULT_VERIFICATION_ACCURACY_THRESHOLD;

  const threshold =
    params.evidenceType === "oral_defense"
      ? Math.min(planThreshold, DEFAULT_ORAL_DEFENSE_ACCURACY_THRESHOLD)
      : planThreshold;

  if (accuracyPercent < threshold) {
    await db.execute(
      "UPDATE corrective_actions SET status = 'awaiting_verification' WHERE id = ?",
      [actionId]
    );
    const updatedAction = (await fetchHydratedActionRow(db, actionId)) ?? {
      ...existing,
      status: "awaiting_verification" as const,
    };
    const bucketLabel = ERROR_BUCKET_META[existing.error_bucket]?.label ?? existing.error_bucket;
    throw new CorrectiveActionError(
      `Verification accuracy ${accuracyPercent}% is below the required ${threshold}% threshold for ${bucketLabel}. Action moved to 'awaiting_verification'.`,
      422,
      "VERIFICATION_THRESHOLD_NOT_MET",
      {
        action: updatedAction,
        requiredThreshold: threshold,
        achievedAccuracy: accuracyPercent,
      }
    );
  }

  const requestedStageId = cleanNullable(params.stageId);
  const targetStageId = existing.stage_id ?? requestedStageId;

  const computedLevel: MaturityLevel =
    params.promotedMaturityLevel !== undefined
      ? (Math.max(3, clampMaturity(params.promotedMaturityLevel, 3)) as MaturityLevel)
      : accuracyPercent >= 90 && params.evidenceType !== "verification_drill"
        ? 4
        : 3;

  const outcome = await runInTx(db, async (tx) => {
    const ts = nowIso();

    if (targetStageId) {
      const validStage = await tx.queryOne<{ id: string }>(
        "SELECT id FROM exam_stages WHERE id = ? AND track_id = ? LIMIT 1",
        [targetStageId, existing.track_id]
      );
      if (!validStage) {
        throw new CorrectiveActionError(
          "Referenced stageId does not belong to this track.",
          404,
          "STAGE_NOT_FOUND"
        );
      }
    }

    await tx.execute(
      `UPDATE corrective_actions
       SET status = 'verified_closed',
           verification_evidence_id = ?,
           closed_at = ?
       WHERE id = ?`,
      [evidenceId, ts, actionId]
    );

    let promotedNodeId: string | null = null;
    let updatedStageTargetId: string | null = null;
    let stageMaturityLevel: MaturityLevel | null = null;

    if (existing.syllabus_node_id) {
      const nodeRow = await tx.queryOne<RawSyllabusNodeRow>(
        `SELECT id, track_id, title, maturity_level, study_percent, drill_reps, accuracy_percent
         FROM syllabus_nodes
         WHERE id = ? AND track_id = ?
         LIMIT 1`,
        [existing.syllabus_node_id, existing.track_id]
      );

      if (nodeRow) {
        promotedNodeId = nodeRow.id;
        const nextNodeMaturity = Math.max(
          clampMaturity(nodeRow.maturity_level, 0),
          computedLevel
        ) as MaturityLevel;
        const nextStudyPercent = Math.max(
          Number(nodeRow.study_percent ?? 0),
          nextNodeMaturity >= 4 ? 100 : 85
        );

        await tx.execute(
          `UPDATE syllabus_nodes
           SET maturity_level = ?,
               accuracy_percent = ?,
               study_percent = ?,
               drill_reps = drill_reps + 1,
               updated_at = ?
           WHERE id = ?`,
          [
            nextNodeMaturity,
            accuracyPercent,
            nextStudyPercent,
            ts,
            nodeRow.id,
          ]
        );

        // Strictly stage-isolated promotion: ONLY update `action.stage_id` (never other stages)
        if (targetStageId) {
          const existingTarget = await tx.queryOne<RawStageTargetRow>(
            `SELECT * FROM stage_node_targets
             WHERE stage_id = ? AND syllabus_node_id = ?
             LIMIT 1`,
            [targetStageId, nodeRow.id]
          );

          if (existingTarget) {
            const nextStageMaturity = Math.max(
              clampMaturity(existingTarget.stage_maturity_level, 0),
              computedLevel
            ) as MaturityLevel;
            const nextVerifiedPercent = Math.max(
              Number(existingTarget.stage_verified_percent ?? 0),
              accuracyPercent
            );

            await tx.execute(
              `UPDATE stage_node_targets
               SET stage_maturity_level = ?,
                   stage_verified_percent = ?,
                   last_verified_at = ?
               WHERE id = ?`,
              [
                nextStageMaturity,
                nextVerifiedPercent,
                ts,
                existingTarget.id,
              ]
            );

            updatedStageTargetId = existingTarget.id;
            stageMaturityLevel = nextStageMaturity;
          } else {
            const newTargetId = newId();
            const modality =
              params.evidenceType === "oral_defense"
                ? "oral_interview_viva"
                : "mcq_single";
            const bloom = computedLevel >= 4 ? "evaluate" : "apply";

            await tx.execute(
              `INSERT INTO stage_node_targets (
                id, stage_id, syllabus_node_id, required_modality, target_bloom_level,
                stage_maturity_level, stage_verified_percent, last_verified_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                newTargetId,
                targetStageId,
                nodeRow.id,
                modality,
                bloom,
                computedLevel,
                accuracyPercent,
                ts,
              ]
            );

            updatedStageTargetId = newTargetId;
            stageMaturityLevel = computedLevel;
          }
        }

        await recomputeTrackSupplyCountsAndRollups(existing.track_id, tx);
      }
    }

    const closedAction = await fetchHydratedActionRow(tx, actionId);
    if (!closedAction) {
      throw new CorrectiveActionError(
        "Failed to read verified corrective action.",
        500,
        "PERSISTENCE_ERROR"
      );
    }

    return {
      action: closedAction,
      promotedNodeId,
      updatedStageTargetId,
      stageMaturityLevel,
    };
  });

  return outcome;
}
