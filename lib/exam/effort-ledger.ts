import type Database from "better-sqlite3";
import { getDb, newId, nowIso } from "@/lib/db";
import { computeCutoffRoiSummary } from "@/lib/exam/cutoff-roi";
import type {
  CriticalRiskItem,
  CriticalRiskKind,
  CriticalRiskSeverity,
  CriticalRiskStatus,
  EffortBucket,
  EffortBucketBreakdown,
  EffortLedgerEvent,
  EffortToYieldReport,
} from "@/types/study-studio-v6-6";

export class EffortLedgerError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "EFFORT_LEDGER_ERROR") {
    super(message);
    this.name = "EffortLedgerError";
    this.status = status;
    this.code = code;
  }
}

const VALID_BUCKETS = new Set<EffortBucket>([
  "acquire",
  "consolidate",
  "verify",
  "sharpen",
]);

const BUCKET_ORDER: EffortBucket[] = [
  "acquire",
  "consolidate",
  "verify",
  "sharpen",
];

const BUCKET_LABELS: Record<EffortBucket, string> = {
  acquire: "Acquire",
  consolidate: "Consolidate",
  verify: "Verify",
  sharpen: "Sharpen",
};

const SEVERITY_ORDER: Record<CriticalRiskSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
};

const DAY_MS = 86_400_000;

interface RawLedgerRow {
  id: string;
  track_id: string;
  syllabus_node_id: string | null;
  cadence_block_id: string | null;
  effort_bucket: string;
  active_seconds: number;
  questions_attempted: number;
  avg_sec_per_q: number | null;
  exam_benchmark_sec_per_q: number | null;
  recorded_at: string;
}

interface RawCriticalRiskRow {
  id: string;
  track_id: string;
  stage_id: string | null;
  syllabus_node_id: string | null;
  risk_kind: string;
  severity: string;
  title: string;
  metric_snapshot_json: string;
  status: string;
  detected_at: string;
  resolved_at: string | null;
  stage_title?: string | null;
  node_title?: string | null;
}

interface GoalTrackRow {
  id: string;
  title: string;
  config_json: string;
  created_at: string;
}

function round2(val: number): number {
  const r = Math.round(val * 100) / 100;
  return Object.is(r, -0) || r === 0 ? 0 : r;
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
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / DAY_MS);
}

function normalizeIsoDate(dateStr?: string | null): string {
  const day = toUtcDayNumber(dateStr);
  if (day !== null) {
    const dt = new Date(day * DAY_MS);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dt.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return nowIso().slice(0, 10);
}

function assertTrackRow(db: Database.Database, trackId: string): GoalTrackRow {
  const clean = (trackId || "").trim();
  if (!clean) {
    throw new EffortLedgerError("trackId is required.", 400, "MISSING_TRACK_ID");
  }
  const row = db
    .prepare("SELECT id, title, config_json, created_at FROM goal_tracks WHERE id = ? LIMIT 1")
    .get(clean) as GoalTrackRow | undefined;
  if (!row) {
    throw new EffortLedgerError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }
  return row;
}

function runInTx<T>(db: Database.Database, fn: () => T): T {
  if (db.inTransaction) return fn();
  return db.transaction(fn)();
}

function resolveTrackBenchmarkSecPerQ(
  db: Database.Database,
  track: GoalTrackRow,
  events: RawLedgerRow[]
): number | null {
  // 1. From effort_ledger_events
  let wSum = 0;
  let valSum = 0;
  for (const e of events) {
    if (e.exam_benchmark_sec_per_q !== null && Number(e.exam_benchmark_sec_per_q) > 0) {
      const w = e.questions_attempted > 0 ? e.questions_attempted : 1;
      wSum += w;
      valSum += Number(e.exam_benchmark_sec_per_q) * w;
    }
  }
  if (wSum > 0) {
    return round2(valSum / wSum);
  }

  // 2. From goal_tracks.config_json
  const cfg = safeParseJson<Record<string, unknown>>(track.config_json, {});
  const cfgBench = Number(cfg.exam_benchmark_sec_per_q);
  if (Number.isFinite(cfgBench) && cfgBench > 0) {
    return round2(cfgBench);
  }

  // 3. From objective exam_sections / exam_stages duration vs question count
  const stageRows = db
    .prepare(
      "SELECT id, duration_minutes FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC"
    )
    .all(track.id) as Array<{ id: string; duration_minutes: number | null }>;
  const secRows = db
    .prepare(
      `SELECT stage_id, question_count, section_duration_minutes, is_exempt, is_optional
       FROM exam_sections WHERE track_id = ? AND is_exempt = 0`
    )
    .all(track.id) as Array<{
    stage_id: string;
    question_count: number | null;
    section_duration_minutes: number | null;
    is_exempt: number;
    is_optional: number;
  }>;

  let totalSec = 0;
  let totalQ = 0;
  for (const sec of secRows) {
    if (sec.is_optional) continue;
    if (
      sec.section_duration_minutes &&
      sec.section_duration_minutes > 0 &&
      sec.question_count &&
      sec.question_count > 0
    ) {
      totalSec += sec.section_duration_minutes * 60;
      totalQ += sec.question_count;
    }
  }
  if (totalSec > 0 && totalQ > 0) {
    return round2(totalSec / totalQ);
  }

  for (const st of stageRows) {
    if (!st.duration_minutes || st.duration_minutes <= 0) continue;
    const stQ = secRows
      .filter((s) => s.stage_id === st.id && !s.is_optional)
      .reduce((acc, s) => acc + (s.question_count && s.question_count > 0 ? s.question_count : 0), 0);
    if (stQ > 0) {
      return round2((st.duration_minutes * 60) / stQ);
    }
  }

  return null;
}

function computeAggregateSpeedFromEvents(events: RawLedgerRow[]): {
  avgSecPerQ: number | null;
  totalQuestions: number;
} {
  let totalQ = 0;
  let weightedSecSum = 0;
  let weightedQCount = 0;
  let fallbackSum = 0;
  let fallbackCount = 0;

  for (const e of events) {
    const q = Math.max(0, Number(e.questions_attempted ?? 0));
    totalQ += q;
    const explicitAvg =
      e.avg_sec_per_q !== null && e.avg_sec_per_q !== undefined
        ? Number(e.avg_sec_per_q)
        : null;
    if (explicitAvg !== null && Number.isFinite(explicitAvg) && explicitAvg > 0) {
      if (q > 0) {
        weightedSecSum += explicitAvg * q;
        weightedQCount += q;
      } else {
        fallbackSum += explicitAvg;
        fallbackCount += 1;
      }
    } else if (q > 0 && e.active_seconds > 0) {
      weightedSecSum += Number(e.active_seconds);
      weightedQCount += q;
    }
  }

  if (weightedQCount > 0) {
    return {
      avgSecPerQ: round2(weightedSecSum / weightedQCount),
      totalQuestions: totalQ,
    };
  }
  if (fallbackCount > 0) {
    return {
      avgSecPerQ: round2(fallbackSum / fallbackCount),
      totalQuestions: totalQ,
    };
  }
  return { avgSecPerQ: null, totalQuestions: totalQ };
}

function normalizeLedgerRow(row: RawLedgerRow): EffortLedgerEvent {
  return {
    id: row.id,
    track_id: row.track_id,
    syllabus_node_id: row.syllabus_node_id ?? null,
    cadence_block_id: row.cadence_block_id ?? null,
    effort_bucket: row.effort_bucket as EffortBucket,
    active_seconds: Number(row.active_seconds ?? 0),
    questions_attempted: Number(row.questions_attempted ?? 0),
    avg_sec_per_q:
      row.avg_sec_per_q !== null && row.avg_sec_per_q !== undefined
        ? Number(row.avg_sec_per_q)
        : null,
    exam_benchmark_sec_per_q:
      row.exam_benchmark_sec_per_q !== null &&
      row.exam_benchmark_sec_per_q !== undefined
        ? Number(row.exam_benchmark_sec_per_q)
        : null,
    recorded_at: row.recorded_at,
  };
}

/**
 * Records a verified 4-bucket effort ledger event into SQLite.
 */
export function recordEffortLedgerEvent(
  input: {
    trackId: string;
    syllabusNodeId?: string | null;
    cadenceBlockId?: string | null;
    effortBucket: EffortBucket;
    activeSeconds: number;
    questionsAttempted?: number;
    avgSecPerQ?: number | null;
    examBenchmarkSecPerQ?: number | null;
    recordedAt?: string;
  },
  dbOverride?: Database.Database
): EffortLedgerEvent {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, input.trackId);

  if (!VALID_BUCKETS.has(input.effortBucket)) {
    throw new EffortLedgerError(
      "effortBucket must be 'acquire', 'consolidate', 'verify', or 'sharpen'.",
      400,
      "INVALID_EFFORT_BUCKET"
    );
  }

  const activeSeconds = Number(input.activeSeconds);
  if (!Number.isFinite(activeSeconds) || activeSeconds < 0) {
    throw new EffortLedgerError(
      "activeSeconds must be a non-negative finite number.",
      400,
      "INVALID_ACTIVE_SECONDS"
    );
  }
  const roundedActiveSeconds = Math.round(activeSeconds);

  const questionsAttempted =
    input.questionsAttempted !== undefined ? Number(input.questionsAttempted) : 0;
  if (!Number.isFinite(questionsAttempted) || questionsAttempted < 0) {
    throw new EffortLedgerError(
      "questionsAttempted must be a non-negative finite number.",
      400,
      "INVALID_QUESTIONS_ATTEMPTED"
    );
  }
  const roundedQuestions = Math.round(questionsAttempted);

  const syllabusNodeId = input.syllabusNodeId?.trim() || null;
  if (syllabusNodeId) {
    const nodeExists = db
      .prepare(
        "SELECT id FROM syllabus_nodes WHERE id = ? AND track_id = ? LIMIT 1"
      )
      .get(syllabusNodeId, track.id) as { id: string } | undefined;
    if (!nodeExists) {
      throw new EffortLedgerError(
        "Referenced syllabusNodeId does not belong to this track.",
        404,
        "NODE_NOT_FOUND"
      );
    }
  }

  const cadenceBlockId = input.cadenceBlockId?.trim() || null;
  if (cadenceBlockId) {
    const blockExists = db
      .prepare(
        "SELECT id FROM cadence_blocks WHERE id = ? AND track_id = ? LIMIT 1"
      )
      .get(cadenceBlockId, track.id) as { id: string } | undefined;
    if (!blockExists) {
      throw new EffortLedgerError(
        "Referenced cadenceBlockId does not belong to this track.",
        404,
        "BLOCK_NOT_FOUND"
      );
    }
  }

  let avgSecPerQ: number | null = null;
  if (input.avgSecPerQ !== undefined) {
    if (input.avgSecPerQ !== null) {
      const n = Number(input.avgSecPerQ);
      if (!Number.isFinite(n) || n < 0) {
        throw new EffortLedgerError(
          "avgSecPerQ must be a non-negative number.",
          400,
          "INVALID_AVG_SEC"
        );
      }
      avgSecPerQ = round2(n);
    }
  } else if (roundedQuestions > 0 && roundedActiveSeconds > 0) {
    avgSecPerQ = round2(roundedActiveSeconds / roundedQuestions);
  }

  let examBenchmarkSecPerQ: number | null = null;
  if (
    input.examBenchmarkSecPerQ !== undefined &&
    input.examBenchmarkSecPerQ !== null
  ) {
    const n = Number(input.examBenchmarkSecPerQ);
    if (!Number.isFinite(n) || n < 0) {
      throw new EffortLedgerError(
        "examBenchmarkSecPerQ must be a non-negative number.",
        400,
        "INVALID_BENCHMARK_SEC"
      );
    }
    examBenchmarkSecPerQ = n > 0 ? round2(n) : null;
  }

  const id = newId();
  const recordedAt = input.recordedAt?.trim() || nowIso();

  db.prepare(
    `INSERT INTO effort_ledger_events (
      id, track_id, syllabus_node_id, cadence_block_id, effort_bucket,
      active_seconds, questions_attempted, avg_sec_per_q,
      exam_benchmark_sec_per_q, recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    track.id,
    syllabusNodeId,
    cadenceBlockId,
    input.effortBucket,
    roundedActiveSeconds,
    roundedQuestions,
    avgSecPerQ,
    examBenchmarkSecPerQ,
    recordedAt
  );

  const row = db
    .prepare("SELECT * FROM effort_ledger_events WHERE id = ? LIMIT 1")
    .get(id) as RawLedgerRow;
  return normalizeLedgerRow(row);
}

export function listEffortLedgerEvents(
  trackId: string,
  limit = 50,
  dbOverride?: Database.Database
): EffortLedgerEvent[] {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, trackId);
  const safeLimit = Math.min(200, Math.max(1, Math.round(limit)));
  const rows = db
    .prepare(
      `SELECT * FROM effort_ledger_events
       WHERE track_id = ?
       ORDER BY recorded_at DESC
       LIMIT ?`
    )
    .all(track.id, safeLimit) as RawLedgerRow[];
  return rows.map(normalizeLedgerRow);
}

/**
 * Aggregates 4-bucket effort split, active hours, speed vs benchmark ratio,
 * verified maturity points, and yield per hour for a track.
 */
export function getEffortToYieldReport(
  trackId: string,
  dbOverride?: Database.Database
): EffortToYieldReport {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, trackId);

  const events = db
    .prepare(
      `SELECT * FROM effort_ledger_events
       WHERE track_id = ?
       ORDER BY recorded_at DESC`
    )
    .all(track.id) as RawLedgerRow[];

  const totalActiveSeconds = events.reduce(
    (acc, e) => acc + Math.max(0, Number(e.active_seconds ?? 0)),
    0
  );
  const totalActiveHours = round2(totalActiveSeconds / 3600);
  const trackBenchmark = resolveTrackBenchmarkSecPerQ(db, track, events);
  const overallSpeed = computeAggregateSpeedFromEvents(events);

  const buckets: EffortBucketBreakdown[] = BUCKET_ORDER.map((bucket) => {
    const bucketEvents = events.filter((e) => e.effort_bucket === bucket);
    const activeSeconds = bucketEvents.reduce(
      (acc, e) => acc + Math.max(0, Number(e.active_seconds ?? 0)),
      0
    );
    const activeMinutes = round2(activeSeconds / 60);
    const sharePercent =
      totalActiveSeconds > 0 ? round2((activeSeconds / totalActiveSeconds) * 100) : 0;
    const speed = computeAggregateSpeedFromEvents(bucketEvents);

    let bucketBench: number | null = null;
    let bWSum = 0;
    let bValSum = 0;
    for (const e of bucketEvents) {
      if (e.exam_benchmark_sec_per_q !== null && Number(e.exam_benchmark_sec_per_q) > 0) {
        const w = e.questions_attempted > 0 ? e.questions_attempted : 1;
        bWSum += w;
        bValSum += Number(e.exam_benchmark_sec_per_q) * w;
      }
    }
    if (bWSum > 0) {
      bucketBench = round2(bValSum / bWSum);
    } else {
      bucketBench = trackBenchmark;
    }

    const speedRatio =
      speed.avgSecPerQ !== null && bucketBench !== null && bucketBench > 0
        ? round2(speed.avgSecPerQ / bucketBench)
        : null;

    return {
      bucket,
      label: BUCKET_LABELS[bucket],
      activeSeconds,
      activeMinutes,
      sharePercent,
      questionsAttempted: speed.totalQuestions,
      avgSecPerQ: speed.avgSecPerQ,
      benchmarkSecPerQ: bucketBench,
      speedRatio,
    };
  });

  // Leaf maturity points
  const nodes = db
    .prepare(
      "SELECT id, parent_id, maturity_level FROM syllabus_nodes WHERE track_id = ?"
    )
    .all(track.id) as Array<{
    id: string;
    parent_id: string | null;
    maturity_level: number;
  }>;
  const parentIds = new Set(
    nodes
      .map((n) => n.parent_id)
      .filter((pid): pid is string => Boolean(pid))
  );
  const leafNodes = nodes.filter((n) => !parentIds.has(n.id));
  const verifiedMaturityPoints = round2(
    leafNodes.reduce((acc, n) => acc + Math.max(0, Number(n.maturity_level ?? 0)), 0)
  );
  const maturityGainPerHour =
    totalActiveHours > 0 ? round2(verifiedMaturityPoints / totalActiveHours) : 0;

  // Projected margin delta from recent mocks (or completed block yields)
  const mockRows = db
    .prepare(
      `SELECT raw_score, scaled_score, max_score
       FROM exam_mock_attempts
       WHERE track_id = ?
       ORDER BY created_at DESC
       LIMIT 2`
    )
    .all(track.id) as Array<{
    raw_score: number | null;
    scaled_score: number | null;
    max_score: number | null;
  }>;
  let projectedCutoffMarginDelta = 0;
  if (mockRows.length >= 2) {
    const sLatest = mockRows[0].scaled_score ?? mockRows[0].raw_score;
    const sPrev = mockRows[1].scaled_score ?? mockRows[1].raw_score;
    if (
      sLatest !== null &&
      sPrev !== null &&
      Number.isFinite(sLatest) &&
      Number.isFinite(sPrev)
    ) {
      projectedCutoffMarginDelta = round2(sLatest - sPrev);
    }
  } else {
    const completedBlocks = db
      .prepare(
        `SELECT yield_delta_json FROM cadence_blocks
         WHERE track_id = ? AND status = 'completed'`
      )
      .all(track.id) as Array<{ yield_delta_json: string }>;
    for (const cb of completedBlocks) {
      const yd = safeParseJson<Record<string, unknown>>(cb.yield_delta_json, {});
      const md = Number(yd.marginDelta);
      if (Number.isFinite(md)) {
        projectedCutoffMarginDelta = round2(projectedCutoffMarginDelta + md);
      }
    }
  }

  return {
    trackId: track.id,
    totalActiveSeconds,
    totalActiveHours,
    totalQuestionsAttempted: overallSpeed.totalQuestions,
    avgSecPerQ: overallSpeed.avgSecPerQ,
    examBenchmarkSecPerQ: trackBenchmark,
    verifiedMaturityPoints,
    maturityGainPerHour,
    projectedCutoffMarginDelta,
    buckets,
  };
}

interface CandidateRisk {
  key: string;
  stageId: string | null;
  syllabusNodeId: string | null;
  riskKind: CriticalRiskKind;
  severity: CriticalRiskSeverity;
  title: string;
  metricSnapshot: Record<string, unknown>;
}

/**
 * Deterministically evaluates all 5 critical risk detectors (`qualifying_gate_floor`,
 * `supply_gap_high_weight`, `retention_decay`, `ca_backlog`, `speed_deficit`),
 * upserting open risks and automatically resolving cleared risks in `critical_risks`.
 */
export function evaluateCriticalRisks(
  trackId: string,
  opts?: { asOfDate?: string; includeResolved?: boolean },
  dbOverride?: Database.Database
): CriticalRiskItem[] {
  const db = dbOverride ?? getDb();
  const track = assertTrackRow(db, trackId);
  const asOfIso = normalizeIsoDate(opts?.asOfDate);
  const asOfDay = toUtcDayNumber(asOfIso)!;

  const roiSummary = computeCutoffRoiSummary(track.id, { asOfDate: asOfIso }, db);
  const stageProjectionById = new Map(
    roiSummary.stages.map((s) => [s.stageId, s])
  );

  const stages = db
    .prepare(
      "SELECT id, title, stage_kind, gate_rules_json, order_index FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC"
    )
    .all(track.id) as Array<{
    id: string;
    title: string;
    stage_kind: string;
    gate_rules_json: string;
    order_index: number;
  }>;

  const sections = db
    .prepare(
      `SELECT id, stage_id, subject_id, title, marks_weight, question_count,
              section_duration_minutes, scoring_rules_json, is_optional, is_exempt
       FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC`
    )
    .all(track.id) as Array<{
    id: string;
    stage_id: string;
    subject_id: string | null;
    title: string;
    marks_weight: number | null;
    question_count: number | null;
    section_duration_minutes: number | null;
    scoring_rules_json: string;
    is_optional: number;
    is_exempt: number;
  }>;

  const mockAttempts = db
    .prepare(
      `SELECT id, stage_id, raw_score, scaled_score, max_score, qualified, section_breakdown_json, created_at
       FROM exam_mock_attempts WHERE track_id = ? ORDER BY created_at DESC`
    )
    .all(track.id) as Array<{
    id: string;
    stage_id: string | null;
    raw_score: number | null;
    scaled_score: number | null;
    max_score: number | null;
    qualified: number | null;
    section_breakdown_json: string;
    created_at: string;
  }>;

  const allNodes = db
    .prepare(
      `SELECT id, subject_id, parent_id, title, weight, source_count,
              maturity_level, avg_sec_per_q, updated_at
       FROM syllabus_nodes WHERE track_id = ? ORDER BY order_index ASC, title ASC`
    )
    .all(track.id) as Array<{
    id: string;
    subject_id: string | null;
    parent_id: string | null;
    title: string;
    weight: number;
    source_count: number;
    maturity_level: number;
    avg_sec_per_q: number;
    updated_at: string;
  }>;

  const parentIds = new Set(
    allNodes
      .map((n) => n.parent_id)
      .filter((pid): pid is string => Boolean(pid))
  );
  const leafNodes = allNodes.filter((n) => !parentIds.has(n.id));

  const ledgerEvents = db
    .prepare(
      "SELECT * FROM effort_ledger_events WHERE track_id = ? ORDER BY recorded_at DESC"
    )
    .all(track.id) as RawLedgerRow[];

  const candidates: CandidateRisk[] = [];

  // 1. qualifying_gate_floor
  for (const st of stages) {
    const gateRules = safeParseJson<Record<string, unknown>>(st.gate_rules_json, {});
    const stSections = sections.filter((s) => s.stage_id === st.id && !s.is_exempt);

    let thresholdPct: number | null = null;
    if (
      gateRules.qualifying_min_percent !== null &&
      gateRules.qualifying_min_percent !== undefined &&
      Number.isFinite(Number(gateRules.qualifying_min_percent)) &&
      Number(gateRules.qualifying_min_percent) > 0
    ) {
      thresholdPct = Number(gateRules.qualifying_min_percent);
    }

    const qualifyingSections = stSections.filter((s) => {
      const sr = safeParseJson<Record<string, unknown>>(s.scoring_rules_json, {});
      return (
        sr.is_qualifying_only === true ||
        (typeof sr.qualifying_min_percent === "number" &&
          sr.qualifying_min_percent > 0)
      );
    });

    if (thresholdPct === null && qualifyingSections.length > 0) {
      for (const qs of qualifyingSections) {
        const sr = safeParseJson<Record<string, unknown>>(qs.scoring_rules_json, {});
        if (typeof sr.qualifying_min_percent === "number" && sr.qualifying_min_percent > 0) {
          thresholdPct = Math.max(thresholdPct ?? 0, sr.qualifying_min_percent);
        } else if (
          typeof sr.sectional_cutoff === "number" &&
          sr.sectional_cutoff > 0 &&
          qs.marks_weight &&
          qs.marks_weight > 0
        ) {
          thresholdPct = Math.max(
            thresholdPct ?? 0,
            round2((sr.sectional_cutoff / qs.marks_weight) * 100)
          );
        }
      }
      if (thresholdPct === null) {
        thresholdPct = 33;
      }
    }

    if (thresholdPct === null && gateRules.is_qualifying_only === true) {
      thresholdPct = 33;
    }

    if (thresholdPct !== null) {
      const proj = stageProjectionById.get(st.id);
      const maxScore = proj && proj.maxScore > 0 ? proj.maxScore : 100;

      // Also check qualifying-section-specific readiness if qualifying section has linked subject nodes
      let qualifyingSectionReadinessPct: number | null = null;
      if (qualifyingSections.length > 0 && qualifyingSections.length < stSections.length) {
        const qSubjIds = new Set(
          qualifyingSections
            .map((qs) => qs.subject_id)
            .filter((sid): sid is string => Boolean(sid))
        );
        const qLeaves = leafNodes.filter(
          (l) => l.subject_id && qSubjIds.has(l.subject_id)
        );
        if (qLeaves.length > 0) {
          const wSum = qLeaves.reduce((a, l) => a + Math.max(0, l.weight), 0);
          const ratio =
            wSum > 0
              ? qLeaves.reduce(
                  (a, l) => a + Math.max(0, l.weight) * (l.maturity_level / 4),
                  0
                ) / wSum
              : qLeaves.reduce((a, l) => a + l.maturity_level / 4, 0) / qLeaves.length;
          qualifyingSectionReadinessPct = round2(ratio * 100);
        }
      }

      const stageProjectedPct =
        proj && proj.maxScore > 0
          ? round2((proj.currentProjectedScore / proj.maxScore) * 100)
          : 0;
      const effectiveProjectedPct =
        qualifyingSectionReadinessPct !== null
          ? Math.min(stageProjectedPct, qualifyingSectionReadinessPct)
          : stageProjectedPct;

      const stageSafetyPct =
        proj && proj.safetyBuffer > 0 && maxScore > 0
          ? Math.min(10, Math.max(3, round2((proj.safetyBuffer / maxScore) * 100)))
          : 5;
      const requiredWithMarginPct = round2(thresholdPct + stageSafetyPct);

      const latestMock = mockAttempts.find(
        (m) =>
          m.stage_id === st.id ||
          (m.stage_id === null && stages.length === 1)
      );
      let latestMockPct: number | null = null;
      if (latestMock) {
        const sc = latestMock.scaled_score ?? latestMock.raw_score;
        const denom =
          latestMock.max_score && latestMock.max_score > 0
            ? latestMock.max_score
            : maxScore;
        if (sc !== null && Number.isFinite(sc) && denom > 0) {
          latestMockPct = round2((sc / denom) * 100);
        }
        const breakdown = safeParseJson<{
          sectionResults?: Array<{
            sectionId?: string;
            isQualifyingOnly?: boolean;
            percentage?: number;
          }>;
        }>(latestMock.section_breakdown_json, {});
        if (Array.isArray(breakdown.sectionResults)) {
          const qualifyingIds = new Set(qualifyingSections.map((q) => q.id));
          for (const sr of breakdown.sectionResults) {
            if (
              (sr.isQualifyingOnly || (sr.sectionId && qualifyingIds.has(sr.sectionId))) &&
              typeof sr.percentage === "number" &&
              Number.isFinite(sr.percentage)
            ) {
              latestMockPct =
                latestMockPct !== null
                  ? Math.min(latestMockPct, round2(sr.percentage))
                  : round2(sr.percentage);
            }
          }
        }
      }

      const belowProjected = effectiveProjectedPct < requiredWithMarginPct;
      const belowMock =
        latestMockPct !== null && latestMockPct < requiredWithMarginPct;
      const failedMockGate = latestMock?.qualified === 0;

      if (belowProjected || belowMock || failedMockGate) {
        const belowHardFloor =
          effectiveProjectedPct < thresholdPct ||
          (latestMockPct !== null && latestMockPct < thresholdPct) ||
          failedMockGate;
        candidates.push({
          key: `qualifying_gate_floor::${st.id}`,
          stageId: st.id,
          syllabusNodeId: null,
          riskKind: "qualifying_gate_floor",
          severity: belowHardFloor ? "critical" : "high",
          title: `Qualifying gate risk on ${st.title} (${effectiveProjectedPct}% proj vs ${thresholdPct}%+${stageSafetyPct}% buffer)`,
          metricSnapshot: {
            stageTitle: st.title,
            thresholdPercent: thresholdPct,
            safetyMarginPercent: stageSafetyPct,
            requiredWithMarginPercent: requiredWithMarginPct,
            projectedPercent: effectiveProjectedPct,
            latestMockPercent: latestMockPct,
          },
        });
      }
    }
  }

  // 2. supply_gap_high_weight
  const sortedWeights = [...leafNodes]
    .map((n) => Number(n.weight ?? 0))
    .sort((a, b) => a - b);
  const medianWeight =
    sortedWeights.length === 0
      ? 0
      : sortedWeights.length % 2 === 1
        ? sortedWeights[(sortedWeights.length - 1) / 2]
        : (sortedWeights[sortedWeights.length / 2 - 1] +
            sortedWeights[sortedWeights.length / 2]) /
          2;

  for (const leaf of leafNodes) {
    const w = Number(leaf.weight ?? 0);
    const isHighOrAboveMedian =
      w >= 1.5 || (leafNodes.length > 1 && w > medianWeight);
    if (Number(leaf.source_count ?? 0) === 0 && isHighOrAboveMedian) {
      const severity: CriticalRiskSeverity =
        w >= 25 || (medianWeight > 0 && w >= medianWeight * 2 && w >= 10)
          ? "critical"
          : w >= 3
            ? "high"
            : "medium";
      candidates.push({
        key: `supply_gap_high_weight::${leaf.id}`,
        stageId: null,
        syllabusNodeId: leaf.id,
        riskKind: "supply_gap_high_weight",
        severity,
        title: `0-source supply gap on high-weight topic "${leaf.title}" (wt ${round2(w)})`,
        metricSnapshot: {
          nodeTitle: leaf.title,
          weight: round2(w),
          medianWeight: round2(medianWeight),
          sourceCount: 0,
        },
      });
    }
  }

  // 3. retention_decay
  const stageTargets = db
    .prepare(
      `SELECT snt.syllabus_node_id, snt.stage_maturity_level, snt.last_verified_at
       FROM stage_node_targets snt
       JOIN syllabus_nodes sn ON sn.id = snt.syllabus_node_id
       WHERE sn.track_id = ?`
    )
    .all(track.id) as Array<{
    syllabus_node_id: string;
    stage_maturity_level: number;
    last_verified_at: string | null;
  }>;
  const targetsByNode = new Map<
    string,
    Array<{ stage_maturity_level: number; last_verified_at: string | null }>
  >();
  for (const t of stageTargets) {
    const arr = targetsByNode.get(t.syllabus_node_id) ?? [];
    arr.push(t);
    targetsByNode.set(t.syllabus_node_id, arr);
  }

  const recentLedgerDayByNode = new Map<string, number>();
  for (const e of ledgerEvents) {
    if (!e.syllabus_node_id) continue;
    if (
      e.effort_bucket !== "consolidate" &&
      e.effort_bucket !== "verify" &&
      e.effort_bucket !== "sharpen"
    ) {
      continue;
    }
    const day = toUtcDayNumber(e.recorded_at);
    if (day === null) continue;
    const prev = recentLedgerDayByNode.get(e.syllabus_node_id);
    if (prev === undefined || day > prev) {
      recentLedgerDayByNode.set(e.syllabus_node_id, day);
    }
  }

  const trackCfg = safeParseJson<Record<string, unknown>>(track.config_json, {});
  const fsrsDueTitles = new Set<string>();
  const linkedProfileId =
    typeof trackCfg.examProfileId === "string"
      ? trackCfg.examProfileId.trim()
      : "";
  if (linkedProfileId) {
    const dueRows = db
      .prepare(
        `SELECT ln.title
         FROM node_mastery_fsrs nmf
         JOIN learning_nodes ln ON ln.id = nmf.node_id
         WHERE ln.exam_profile_id = ? AND nmf.state = 'review_due'`
      )
      .all(linkedProfileId) as Array<{ title: string }>;
    for (const dr of dueRows) {
      fsrsDueTitles.add(dr.title.trim().toLowerCase());
    }
  }

  for (const leaf of leafNodes) {
    const ledgerDay = recentLedgerDayByNode.get(leaf.id);
    const hadRecentLedgerReview =
      ledgerDay !== undefined && asOfDay - ledgerDay <= 14;
    const nodeUpdatedDay = toUtcDayNumber(leaf.updated_at);
    const nodeStaleDays =
      nodeUpdatedDay !== null ? asOfDay - nodeUpdatedDay : null;

    const nodeTargets = targetsByNode.get(leaf.id) ?? [];
    const verifiedTargets = nodeTargets.filter(
      (t) => Number(t.stage_maturity_level) >= 3 && t.last_verified_at
    );
    let maxTargetStaleDays: number | null = null;
    for (const vt of verifiedTargets) {
      const d = toUtcDayNumber(vt.last_verified_at);
      if (d !== null) {
        const diff = asOfDay - d;
        if (maxTargetStaleDays === null || diff > maxTargetStaleDays) {
          maxTargetStaleDays = diff;
        }
      }
    }

    const fsrsReviewDue =
      fsrsDueTitles.has(leaf.title.trim().toLowerCase()) &&
      !hadRecentLedgerReview;

    const nodeDecayed =
      Number(leaf.maturity_level) >= 3 &&
      nodeStaleDays !== null &&
      nodeStaleDays > 14 &&
      !hadRecentLedgerReview;

    const stageTargetDecayed =
      maxTargetStaleDays !== null &&
      maxTargetStaleDays > 14 &&
      !hadRecentLedgerReview;

    if (nodeDecayed || stageTargetDecayed || fsrsReviewDue) {
      const daysWithoutReview = Math.max(
        nodeStaleDays ?? 0,
        maxTargetStaleDays ?? 0,
        fsrsReviewDue ? 15 : 0
      );
      candidates.push({
        key: `retention_decay::${leaf.id}`,
        stageId: null,
        syllabusNodeId: leaf.id,
        riskKind: "retention_decay",
        severity: daysWithoutReview > 28 ? "critical" : "high",
        title: `Retention decay on "${leaf.title}" (${daysWithoutReview}d since review)`,
        metricSnapshot: {
          nodeTitle: leaf.title,
          maturityLevel: leaf.maturity_level,
          daysWithoutReview,
          fsrsReviewDue,
        },
      });
    }
  }

  // 4. ca_backlog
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

  if (caSubjRows.length > 0) {
    const caSubjectIds = caSubjRows.map((r) => r.id);
    const ph = caSubjectIds.map(() => "?").join(",");

    const latestEntryDates = db
      .prepare(
        `SELECT MAX(event_date) AS max_event_date, MAX(last_tested_at) AS max_tested_at
         FROM ca_entries WHERE subject_id IN (${ph})`
      )
      .get(...caSubjectIds) as
      | { max_event_date: string | null; max_tested_at: string | null }
      | undefined;

    const latestSourceDate = db
      .prepare(
        `SELECT MAX(edition_date) AS max_edition_date
         FROM ca_sources WHERE subject_id IN (${ph})`
      )
      .get(...caSubjectIds) as { max_edition_date: string | null } | undefined;

    const latestCadenceGrowing = db
      .prepare(
        `SELECT MAX(COALESCE(completed_at, scheduled_date)) AS max_cadence_date
         FROM cadence_blocks
         WHERE track_id = ?
           AND block_kind = 'growing_syllabus'
           AND status IN ('completed', 'in_progress')`
      )
      .get(track.id) as { max_cadence_date: string | null } | undefined;

    const caNodeIds = new Set(
      allNodes
        .filter((n) => n.subject_id && caSubjectIds.includes(n.subject_id))
        .map((n) => n.id)
    );
    const growingBlockIds = new Set(
      (
        db
          .prepare(
            "SELECT id FROM cadence_blocks WHERE track_id = ? AND block_kind = 'growing_syllabus'"
          )
          .all(track.id) as Array<{ id: string }>
      ).map((r) => r.id)
    );

    const candidateDays: number[] = [];
    for (const dt of [
      latestEntryDates?.max_event_date,
      latestEntryDates?.max_tested_at,
      latestSourceDate?.max_edition_date,
      latestCadenceGrowing?.max_cadence_date,
    ]) {
      const d = toUtcDayNumber(dt);
      if (d !== null && d <= asOfDay) {
        candidateDays.push(d);
      }
    }
    for (const ev of ledgerEvents) {
      const isCaEvent =
        (ev.syllabus_node_id && caNodeIds.has(ev.syllabus_node_id)) ||
        (ev.cadence_block_id && growingBlockIds.has(ev.cadence_block_id));
      if (isCaEvent) {
        const d = toUtcDayNumber(ev.recorded_at);
        if (d !== null && d <= asOfDay) {
          candidateDays.push(d);
        }
      }
    }

    const latestCaDay =
      candidateDays.length > 0 ? Math.max(...candidateDays) : null;
    const daysSinceCa = latestCaDay !== null ? asOfDay - latestCaDay : null;

    if (daysSinceCa === null || daysSinceCa > 7) {
      candidates.push({
        key: "ca_backlog",
        stageId: null,
        syllabusNodeId: null,
        riskKind: "ca_backlog",
        severity: daysSinceCa === null || daysSinceCa > 14 ? "high" : "medium",
        title:
          daysSinceCa === null
            ? "Current Affairs backlog: no CA entries or growing-syllabus cadence logged"
            : `Current Affairs backlog: ${daysSinceCa}d since last CA / growing-syllabus activity`,
        metricSnapshot: {
          caSubjectCount: caSubjectIds.length,
          daysSinceLastActivity: daysSinceCa,
          thresholdDays: 7,
        },
      });
    }
  }

  // 5. speed_deficit
  const benchmark = resolveTrackBenchmarkSecPerQ(db, track, ledgerEvents);
  const ledgerSpeed = computeAggregateSpeedFromEvents(ledgerEvents);
  const nodesWithSpeed = leafNodes.filter((n) => Number(n.avg_sec_per_q ?? 0) > 0);
  const nodesAvgSecPerQ =
    nodesWithSpeed.length > 0
      ? round2(
          nodesWithSpeed.reduce((acc, n) => acc + Number(n.avg_sec_per_q), 0) /
            nodesWithSpeed.length
        )
      : null;

  const effectiveAvgSecPerQ = ledgerSpeed.avgSecPerQ ?? nodesAvgSecPerQ;
  if (
    benchmark !== null &&
    benchmark > 0 &&
    effectiveAvgSecPerQ !== null &&
    effectiveAvgSecPerQ > 1.25 * benchmark
  ) {
    const ratio = round2(effectiveAvgSecPerQ / benchmark);
    candidates.push({
      key: "speed_deficit",
      stageId: null,
      syllabusNodeId: null,
      riskKind: "speed_deficit",
      severity: ratio > 1.6 ? "critical" : "high",
      title: `Speed deficit: ${effectiveAvgSecPerQ}s/q vs ${benchmark}s/q benchmark (${ratio}x)`,
      metricSnapshot: {
        avgSecPerQ: effectiveAvgSecPerQ,
        examBenchmarkSecPerQ: benchmark,
        speedRatio: ratio,
        thresholdRatio: 1.25,
      },
    });
  }

  // Reconcile detected candidates with critical_risks table inside a transaction
  const riskKeyForRow = (r: {
    risk_kind: string;
    stage_id: string | null;
    syllabus_node_id: string | null;
  }): string => {
    if (r.risk_kind === "qualifying_gate_floor" && r.stage_id) {
      return `qualifying_gate_floor::${r.stage_id}`;
    }
    if (
      (r.risk_kind === "supply_gap_high_weight" ||
        r.risk_kind === "retention_decay") &&
      r.syllabus_node_id
    ) {
      return `${r.risk_kind}::${r.syllabus_node_id}`;
    }
    return r.risk_kind;
  };

  runInTx(db, () => {
    const existingRows = db
      .prepare("SELECT * FROM critical_risks WHERE track_id = ?")
      .all(track.id) as RawCriticalRiskRow[];

    const openByKey = new Map<string, RawCriticalRiskRow>();
    for (const row of existingRows) {
      if (row.status !== "resolved") {
        const key = riskKeyForRow(row);
        if (!openByKey.has(key)) {
          openByKey.set(key, row);
        }
      }
    }

    const activeKeys = new Set<string>();
    const ts = nowIso();

    const updateOpen = db.prepare(
      `UPDATE critical_risks
       SET severity = ?, title = ?, metric_snapshot_json = ?, status = 'open', resolved_at = NULL
       WHERE id = ?`
    );
    const insertOpen = db.prepare(
      `INSERT INTO critical_risks (
        id, track_id, stage_id, syllabus_node_id, risk_kind, severity,
        title, metric_snapshot_json, status, detected_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, NULL)`
    );
    const resolveRisk = db.prepare(
      `UPDATE critical_risks
       SET status = 'resolved', resolved_at = ?
       WHERE id = ?`
    );

    for (const cand of candidates) {
      activeKeys.add(cand.key);
      const existingOpen = openByKey.get(cand.key);
      const snapshotJson = JSON.stringify(cand.metricSnapshot);
      if (existingOpen) {
        updateOpen.run(cand.severity, cand.title, snapshotJson, existingOpen.id);
      } else {
        insertOpen.run(
          newId(),
          track.id,
          cand.stageId,
          cand.syllabusNodeId,
          cand.riskKind,
          cand.severity,
          cand.title,
          snapshotJson,
          ts
        );
      }
    }

    for (const row of existingRows) {
      if (row.status !== "resolved") {
        const key = riskKeyForRow(row);
        if (!activeKeys.has(key)) {
          resolveRisk.run(ts, row.id);
        }
      }
    }
  });

  const whereStatus = opts?.includeResolved
    ? ""
    : "AND cr.status != 'resolved'";
  const finalRows = db
    .prepare(
      `SELECT cr.*, es.title AS stage_title, sn.title AS node_title
       FROM critical_risks cr
       LEFT JOIN exam_stages es ON es.id = cr.stage_id
       LEFT JOIN syllabus_nodes sn ON sn.id = cr.syllabus_node_id
       WHERE cr.track_id = ? ${whereStatus}
       ORDER BY cr.detected_at DESC`
    )
    .all(track.id) as RawCriticalRiskRow[];

  const mapped: CriticalRiskItem[] = finalRows.map((r) => ({
    id: r.id,
    track_id: r.track_id,
    stage_id: r.stage_id ?? null,
    syllabus_node_id: r.syllabus_node_id ?? null,
    risk_kind: r.risk_kind as CriticalRiskKind,
    severity: r.severity as CriticalRiskSeverity,
    title: r.title,
    metric_snapshot_json: r.metric_snapshot_json,
    status: r.status as CriticalRiskStatus,
    detected_at: r.detected_at,
    resolved_at: r.resolved_at ?? null,
    stage_title: r.stage_title ?? null,
    node_title: r.node_title ?? null,
  }));

  mapped.sort((a, b) => {
    const sa = SEVERITY_ORDER[a.severity] ?? 9;
    const sb = SEVERITY_ORDER[b.severity] ?? 9;
    if (sa !== sb) return sa - sb;
    return b.detected_at.localeCompare(a.detected_at);
  });

  return mapped;
}
