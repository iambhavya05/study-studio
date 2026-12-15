import {
  createEmptyCard,
  dateDiffInDays,
  fsrs,
  Rating,
  State,
  type Card,
  type Grade,
} from "ts-fsrs";
import { getDb } from "@/lib/db";
import type {
  ConfidenceLevel,
  FSRSNodeState,
  FSRSRecord,
} from "@/lib/exam/types";

const DAY_MS = 86_400_000;
const MIN_EXAM_READY_STABILITY_DAYS = 7;

const examFsrsScheduler = fsrs({
  enable_short_term: false,
  request_retention: 0.9,
  maximum_interval: 3650,
  enable_fuzz: false,
});

interface FsrsRow {
  node_id: string;
  state: FSRSNodeState;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  last_review_at: string | null;
  next_review_at: string | null;
  evidence_count: number;
}

export interface ProfileMasterySummary {
  exam_profile_id: string;
  total_nodes: number;
  counts: Record<FSRSNodeState, number>;
  coverage_pct: number;
  mastery_pct: number;
  weightage_readiness_pct: number;
  avg_stability: number;
  avg_difficulty: number;
  due_now_count: number;
  records: FSRSRecord[];
}

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeFsrsRow(row: FsrsRow): FSRSRecord {
  return {
    node_id: row.node_id,
    state: row.state,
    stability: Number(row.stability ?? 0),
    difficulty: Number(row.difficulty ?? 0),
    elapsed_days: Number(row.elapsed_days ?? 0),
    scheduled_days: Number(row.scheduled_days ?? 0),
    reps: Number(row.reps ?? 0),
    lapses: Number(row.lapses ?? 0),
    last_review_at: row.last_review_at ?? null,
    next_review_at: row.next_review_at ?? null,
    evidence_count: Number(row.evidence_count ?? 0),
  };
}

/**
 * Maps correctness + self-rated confidence to a FSRS Grade.
 * Incorrect + High confidence signals a Dangerous Misconception -> Rating.Again.
 */
export function confidenceToFsrsRating(
  isCorrect: boolean,
  confidence?: ConfidenceLevel | null
): Grade {
  if (!isCorrect) {
    return Rating.Again;
  }
  if (confidence === "low") {
    return Rating.Hard;
  }
  if (confidence === "high") {
    return Rating.Easy;
  }
  return Rating.Good;
}

function recordToCard(existing: FSRSRecord | null, now: Date): Card {
  if (
    !existing ||
    existing.reps <= 0 ||
    existing.stability <= 0 ||
    existing.difficulty < 1
  ) {
    return createEmptyCard(now);
  }

  const parsedDue = existing.next_review_at
    ? new Date(existing.next_review_at)
    : now;
  const due = Number.isFinite(parsedDue.getTime()) ? parsedDue : now;

  let lastReview: Date | undefined;
  if (existing.last_review_at) {
    const parsedLast = new Date(existing.last_review_at);
    if (Number.isFinite(parsedLast.getTime())) {
      // Guard against negative elapsed_days if caller supplies an earlier timestamp.
      lastReview =
        dateDiffInDays(parsedLast, now) < 0 ? now : parsedLast;
    }
  }

  return {
    due,
    stability: Math.max(0.1, existing.stability),
    difficulty: Math.min(10, Math.max(1, existing.difficulty)),
    elapsed_days: Math.max(0, existing.elapsed_days),
    scheduled_days: Math.max(0, existing.scheduled_days),
    learning_steps: 0,
    reps: Math.max(0, existing.reps),
    lapses: Math.max(0, existing.lapses),
    state: State.Review,
    last_review: lastReview,
  };
}

export function getFsrsRecord(nodeId: string): FSRSRecord | null {
  const row = getDb()
    .prepare(
      `SELECT node_id, state, stability, difficulty, elapsed_days, scheduled_days,
              reps, lapses, last_review_at, next_review_at, evidence_count
       FROM node_mastery_fsrs
       WHERE node_id = ?
       LIMIT 1`
    )
    .get(nodeId) as FsrsRow | undefined;

  return row ? normalizeFsrsRow(row) : null;
}

/**
 * Records a node assessment/review outcome into `node_mastery_fsrs` using `ts-fsrs`.
 */
export function recordNodeFsrsReview(input: {
  nodeId: string;
  isCorrect: boolean;
  confidenceLevel?: ConfidenceLevel | null;
  forceExamReady?: boolean;
  nowDate?: Date;
}): FSRSRecord {
  const db = getDb();
  const nodeExists = db
    .prepare("SELECT id FROM learning_nodes WHERE id = ? LIMIT 1")
    .get(input.nodeId) as { id: string } | undefined;

  if (!nodeExists) {
    throw new Error(`Learning node "${input.nodeId}" not found.`);
  }

  const now = input.nowDate ?? new Date();
  const rating = confidenceToFsrsRating(input.isCorrect, input.confidenceLevel);
  const existing = getFsrsRecord(input.nodeId);
  const card = recordToCard(existing, now);
  const { card: scheduled } = examFsrsScheduler.next(card, now, rating);

  let derivedState: FSRSNodeState;
  if (rating === Rating.Again) {
    derivedState = "shaky";
  } else if (
    input.forceExamReady ||
    input.confidenceLevel === "high" ||
    input.confidenceLevel === "medium" ||
    input.confidenceLevel == null
  ) {
    derivedState = "exam_ready";
  } else {
    derivedState = "shaky";
  }

  let stability = scheduled.stability;
  let scheduledDays = scheduled.scheduled_days;
  let nextReviewDate = scheduled.due;

  if (input.forceExamReady && rating !== Rating.Again) {
    stability = Math.max(stability, MIN_EXAM_READY_STABILITY_DAYS);
    scheduledDays = Math.max(scheduledDays, MIN_EXAM_READY_STABILITY_DAYS);
    const minDueMs = now.getTime() + scheduledDays * DAY_MS;
    if (nextReviewDate.getTime() < minDueMs) {
      nextReviewDate = new Date(minDueMs);
    }
  }

  const nextRecord: FSRSRecord = {
    node_id: input.nodeId,
    state: derivedState,
    stability: roundTo2(stability),
    difficulty: roundTo2(scheduled.difficulty),
    elapsed_days: roundTo2(scheduled.elapsed_days),
    scheduled_days: roundTo2(scheduledDays),
    reps: scheduled.reps,
    lapses: scheduled.lapses,
    last_review_at: now.toISOString(),
    next_review_at: nextReviewDate.toISOString(),
    evidence_count: (existing?.evidence_count ?? 0) + 1,
  };

  db.prepare(
    `INSERT INTO node_mastery_fsrs (
       node_id, state, stability, difficulty, elapsed_days, scheduled_days,
       reps, lapses, last_review_at, next_review_at, evidence_count
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(node_id) DO UPDATE SET
       state = excluded.state,
       stability = excluded.stability,
       difficulty = excluded.difficulty,
       elapsed_days = excluded.elapsed_days,
       scheduled_days = excluded.scheduled_days,
       reps = excluded.reps,
       lapses = excluded.lapses,
       last_review_at = excluded.last_review_at,
       next_review_at = excluded.next_review_at,
       evidence_count = excluded.evidence_count`
  ).run(
    nextRecord.node_id,
    nextRecord.state,
    nextRecord.stability,
    nextRecord.difficulty,
    nextRecord.elapsed_days,
    nextRecord.scheduled_days,
    nextRecord.reps,
    nextRecord.lapses,
    nextRecord.last_review_at,
    nextRecord.next_review_at,
    nextRecord.evidence_count
  );

  return nextRecord;
}

/**
 * Flags any `exam_ready` or `shaky` node whose `next_review_at <= now` as `review_due`.
 */
export function syncDueReviewStates(
  examProfileId?: string,
  nowDate?: Date
): number {
  const db = getDb();
  const nowMs = (nowDate ?? new Date()).getTime();

  const rows = (
    examProfileId
      ? db
          .prepare(
            `SELECT m.node_id, m.next_review_at
             FROM node_mastery_fsrs m
             JOIN learning_nodes n ON n.id = m.node_id
             WHERE n.exam_profile_id = ?
               AND m.state IN ('exam_ready', 'shaky')
               AND m.reps > 0
               AND m.next_review_at IS NOT NULL`
          )
          .all(examProfileId)
      : db
          .prepare(
            `SELECT node_id, next_review_at
             FROM node_mastery_fsrs
             WHERE state IN ('exam_ready', 'shaky')
               AND reps > 0
               AND next_review_at IS NOT NULL`
          )
          .all()
  ) as Array<{ node_id: string; next_review_at: string }>;

  const dueIds: string[] = [];
  for (const row of rows) {
    const dueMs = Date.parse(row.next_review_at);
    if (Number.isFinite(dueMs) && dueMs <= nowMs) {
      dueIds.push(row.node_id);
    }
  }

  if (dueIds.length === 0) {
    return 0;
  }

  const updateStmt = db.prepare(
    "UPDATE node_mastery_fsrs SET state = 'review_due' WHERE node_id = ? AND state IN ('exam_ready', 'shaky')"
  );

  const tx = db.transaction((ids: string[]) => {
    let updated = 0;
    for (const id of ids) {
      const res = updateStmt.run(id);
      updated += res.changes;
    }
    return updated;
  });

  return tx(dueIds);
}

export function getProfileMasterySummary(
  examProfileId: string
): ProfileMasterySummary {
  syncDueReviewStates(examProfileId);
  const db = getDb();

  const rows = db
    .prepare(
      `SELECT n.id AS node_id,
              n.exam_weightage AS exam_weightage,
              COALESCE(m.state, 'untested') AS state,
              COALESCE(m.stability, 0) AS stability,
              COALESCE(m.difficulty, 0) AS difficulty,
              COALESCE(m.elapsed_days, 0) AS elapsed_days,
              COALESCE(m.scheduled_days, 0) AS scheduled_days,
              COALESCE(m.reps, 0) AS reps,
              COALESCE(m.lapses, 0) AS lapses,
              m.last_review_at AS last_review_at,
              m.next_review_at AS next_review_at,
              COALESCE(m.evidence_count, 0) AS evidence_count
       FROM learning_nodes n
       LEFT JOIN node_mastery_fsrs m ON m.node_id = n.id
       WHERE n.exam_profile_id = ?
       ORDER BY n.sort_order ASC`
    )
    .all(examProfileId) as Array<FsrsRow & { exam_weightage: number }>;

  const counts: Record<FSRSNodeState, number> = {
    untested: 0,
    shaky: 0,
    exam_ready: 0,
    review_due: 0,
  };

  let stabilitySum = 0;
  let difficultySum = 0;
  let reviewedCount = 0;

  const totalDeclaredWeight = rows.reduce(
    (acc, r) => acc + Math.max(0, Number(r.exam_weightage ?? 0)),
    0
  );
  const useExplicitWeights = totalDeclaredWeight > 0;
  let weightDenominator = 0;
  let weightedReadinessSum = 0;

  const records: FSRSRecord[] = [];

  for (const row of rows) {
    const record = normalizeFsrsRow(row);
    records.push(record);
    counts[record.state] += 1;

    if (record.reps > 0) {
      stabilitySum += record.stability;
      difficultySum += record.difficulty;
      reviewedCount += 1;
    }

    const weight = useExplicitWeights
      ? Math.max(0, Number(row.exam_weightage ?? 0))
      : 1;
    weightDenominator += weight;

    const readinessFactor =
      record.state === "exam_ready"
        ? 1
        : record.state === "review_due"
          ? 0.65
          : record.state === "shaky"
            ? 0.25
            : 0;
    weightedReadinessSum += weight * readinessFactor;
  }

  const totalNodes = rows.length;
  const testedNodes = totalNodes - counts.untested;

  return {
    exam_profile_id: examProfileId,
    total_nodes: totalNodes,
    counts,
    coverage_pct:
      totalNodes > 0 ? roundTo2((testedNodes / totalNodes) * 100) : 0,
    mastery_pct:
      totalNodes > 0 ? roundTo2((counts.exam_ready / totalNodes) * 100) : 0,
    weightage_readiness_pct:
      weightDenominator > 0
        ? roundTo2((weightedReadinessSum / weightDenominator) * 100)
        : 0,
    avg_stability:
      reviewedCount > 0 ? roundTo2(stabilitySum / reviewedCount) : 0,
    avg_difficulty:
      reviewedCount > 0 ? roundTo2(difficultySum / reviewedCount) : 0,
    due_now_count: counts.review_due,
    records,
  };
}
