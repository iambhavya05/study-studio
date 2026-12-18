import { LOCAL_GUEST_USER_ID, newId, nowIso } from "@/lib/db";
import { getDbClient, type DbClient } from "@/lib/db/client";
import {
  CA_BLOCK_TYPES,
  type CaBlockType,
  type CaBoundingBox,
  type CaClipping,
  type CaGateOptions,
  type CaJobStageTimings,
  type CaJobStatus,
  type CaIngestionJob,
  type CaPageGateEntry,
} from "@/lib/current-affairs/epaper-types";
import type { CaStorageRef } from "@/lib/storage/types";

const DEFAULT_BATCH_SIZE = 3;
const DEFAULT_LEASE_DURATION_MS = 30_000;
const VALID_BLOCK_TYPES = new Set<string>(CA_BLOCK_TYPES);

export class CaJobStoreError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "CA_JOB_ERROR") {
    super(message);
    this.name = "CaJobStoreError";
    this.status = status;
    this.code = code;
  }
}

interface RawJobRow {
  id: string;
  user_id: string;
  subject_id: string | null;
  file_name: string | null;
  source_file_path: string | null;
  storage_ref_json?: string | null;
  status: CaJobStatus;
  current_stage: string;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  page_map_json: string;
  options_json: string;
  stage_timings_json: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

interface RawClippingRow {
  id: string;
  user_id: string;
  job_id: string;
  pdf_page: number;
  printed_page: string | null;
  order_on_page: number;
  block_type: CaBlockType;
  bbox_json: string;
  headline: string | null;
  raw_text: string | null;
  text_source: string | null;
  repair_log_json: string;
  needs_review: number;
  importance_tier: string | null;
  importance_score: number | null;
  importance_source: "ai" | "user" | null;
  importance_reason: string | null;
  user_importance_override: string | null;
  created_at: string;
  updated_at: string;
}

interface InternalStageTimings extends CaJobStageTimings {
  _lease_token?: string | null;
  _processed_pages?: number;
}

export interface UpsertCaClippingInput {
  id?: string;
  pdf_page: number;
  printed_page?: string | number | null;
  order_on_page: number;
  block_type?: CaBlockType | string;
  bbox?: Partial<CaBoundingBox> | Record<string, unknown> | null;
  bbox_json?: string;
  headline?: string | null;
  raw_text?: string | null;
  text_source?: string | null;
  repair_log?: unknown[];
  repair_log_json?: string;
  needs_review?: boolean | number;
  importance_tier?: string | null;
  importance_score?: number | null;
  importance_source?: "ai" | "user" | null;
  importance_reason?: string | null;
  user_importance_override?: string | null;
}

export interface CreateCaIngestionJobInput {
  userId?: string | null;
  subjectId?: string | null;
  fileName?: string | null;
  sourceFilePath?: string | null;
  storageRef?: CaStorageRef | null;
  pageMap: CaPageGateEntry[];
  options?: CaGateOptions;
  gateMs?: number;
  status?: CaJobStatus;
  currentStage?: string;
  batchSize?: number;
  stageTimings?: Partial<CaJobStageTimings>;
}

export interface CaJobProcessedBatch {
  batchIndex: number;
  totalBatches: number;
  pages: CaPageGateEntry[];
  pdfPages: number[];
  upsertedClippings: number;
  completed: boolean;
}

export interface StepCaIngestionJobInput {
  jobId: string;
  userId?: string | null;
  batchSize?: number;
  leaseDurationMs?: number;
  nowMs?: number;
  resume?: boolean;
  forceResume?: boolean;
  leaseToken?: string | null;
  clippings?: UpsertCaClippingInput[];
}

export interface StepCaIngestionJobResult {
  job: CaIngestionJob;
  clippings: CaClipping[];
  leaseToken: string | null;
  processedBatch: CaJobProcessedBatch;
}

function normalizeUserId(userId?: string | null): string {
  const trimmed = typeof userId === "string" ? userId.trim() : "";
  return trimmed || LOCAL_GUEST_USER_ID;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function stripInternalTimings(raw: InternalStageTimings): CaJobStageTimings {
  const { _lease_token, _processed_pages, ...publicTimings } = raw;
  void _lease_token;
  void _processed_pages;
  return publicTimings;
}

function mapJobRow(row: RawJobRow): CaIngestionJob {
  const pageMap = safeJsonParse<CaPageGateEntry[]>(row.page_map_json, []);
  const options = safeJsonParse<CaGateOptions>(row.options_json, {});
  const internalTimings = safeJsonParse<InternalStageTimings>(
    row.stage_timings_json,
    {}
  );
  const storageRef = safeJsonParse<CaStorageRef | null>(
    row.storage_ref_json ?? null,
    null
  );

  return {
    id: row.id,
    user_id: row.user_id,
    subject_id: row.subject_id ?? null,
    file_name: row.file_name ?? null,
    source_file_path: row.source_file_path ?? null,
    storage_ref:
      storageRef && typeof storageRef === "object" && storageRef.storageFileId
        ? storageRef
        : null,
    status: row.status,
    current_stage: row.current_stage,
    lease_expires_at: row.lease_expires_at ?? null,
    heartbeat_at: row.heartbeat_at ?? null,
    page_map: Array.isArray(pageMap) ? pageMap : [],
    options: options && typeof options === "object" ? options : {},
    stage_timings: stripInternalTimings(
      internalTimings && typeof internalTimings === "object" ? internalTimings : {}
    ),
    error_message: row.error_message ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapClippingRow(row: RawClippingRow): CaClipping {
  const rawBbox = safeJsonParse<Record<string, unknown> | null>(
    row.bbox_json,
    null
  );
  const hasBboxCoords =
    rawBbox !== null &&
    typeof rawBbox === "object" &&
    ("ymin" in rawBbox ||
      "xmin" in rawBbox ||
      "ymax" in rawBbox ||
      "xmax" in rawBbox);
  const bbox: CaBoundingBox | null = hasBboxCoords
    ? {
        ymin: Number(rawBbox.ymin ?? 0),
        xmin: Number(rawBbox.xmin ?? 0),
        ymax: Number(rawBbox.ymax ?? 0),
        xmax: Number(rawBbox.xmax ?? 0),
      }
    : null;
  const repairLog = safeJsonParse<unknown[]>(row.repair_log_json, []);

  return {
    id: row.id,
    user_id: row.user_id,
    job_id: row.job_id,
    pdf_page: Number(row.pdf_page),
    printed_page: row.printed_page ?? null,
    order_on_page: Number(row.order_on_page),
    block_type: row.block_type,
    bbox,
    headline: row.headline ?? null,
    raw_text: row.raw_text ?? null,
    text_source: row.text_source ?? null,
    repair_log: Array.isArray(repairLog) ? repairLog : [],
    needs_review: Boolean(row.needs_review),
    importance_tier: row.importance_tier ?? null,
    importance_score:
      row.importance_score === null || row.importance_score === undefined
        ? null
        : Number(row.importance_score),
    importance_source: row.importance_source ?? null,
    importance_reason: row.importance_reason ?? null,
    user_importance_override: row.user_importance_override ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseIsoTimestampMs(iso: string | null | undefined): number {
  if (!iso) return NaN;
  return Date.parse(iso);
}

function normalizeNowIso(nowIsoStr?: string): { iso: string; ms: number } {
  if (typeof nowIsoStr === "string" && nowIsoStr.trim()) {
    const parsed = Date.parse(nowIsoStr);
    if (!Number.isNaN(parsed)) {
      return { iso: new Date(parsed).toISOString(), ms: parsed };
    }
  }
  const ms = Date.now();
  return { iso: new Date(ms).toISOString(), ms };
}

function getProcessablePages(pageMap: CaPageGateEntry[]): CaPageGateEntry[] {
  return pageMap.filter(
    (entry) =>
      entry.gate_status === "eligible" || entry.gate_status === "needs_layout"
  );
}

async function reconcileRowToPaused(
  db: DbClient,
  row: { id: string; lease_expires_at: string | null; stage_timings_json: string },
  nowIsoValue: string,
  nowMsValue: number
): Promise<boolean> {
  const expiresMs = parseIsoTimestampMs(row.lease_expires_at);
  if (!Number.isNaN(expiresMs) && expiresMs > nowMsValue) {
    return false;
  }

  const timings = safeJsonParse<InternalStageTimings>(
    row.stage_timings_json,
    {}
  );
  const nextTimings: InternalStageTimings = {
    ...timings,
    _lease_token: null,
  };

  const res = await db.execute(
    `UPDATE ca_ingestion_jobs
       SET status = 'paused',
           lease_expires_at = NULL,
           stage_timings_json = ?,
           updated_at = ?
       WHERE id = ?
         AND status = 'running'
         AND lease_expires_at = ?`,
    [JSON.stringify(nextTimings), nowIsoValue, row.id, row.lease_expires_at]
  );

  return res.changes > 0;
}

export async function reconcileExpiredJobLeases(
  nowIsoStr?: string
): Promise<number> {
  const db = await getDbClient();
  const { iso, ms } = normalizeNowIso(nowIsoStr);
  return db.transaction(async (tx) => {
    const rows = await tx.query<{
      id: string;
      lease_expires_at: string | null;
      stage_timings_json: string;
    }>(
      `SELECT id, lease_expires_at, stage_timings_json
         FROM ca_ingestion_jobs
         WHERE status = 'running' AND lease_expires_at IS NOT NULL`
    );

    let count = 0;
    for (const row of rows) {
      if (await reconcileRowToPaused(tx, row, iso, ms)) {
        count += 1;
      }
    }
    return count;
  });
}

export async function reconcileExpiredJobLease(
  jobId: string,
  nowIsoStr?: string
): Promise<boolean> {
  const db = await getDbClient();
  const { iso, ms } = normalizeNowIso(nowIsoStr);
  return db.transaction(async (tx) => {
    const row =
      (await tx.queryOne<{
        id: string;
        lease_expires_at: string | null;
        stage_timings_json: string;
      }>(
        `SELECT id, lease_expires_at, stage_timings_json
         FROM ca_ingestion_jobs
         WHERE id = ? AND status = 'running' AND lease_expires_at IS NOT NULL`,
        [jobId]
      )) ?? undefined;

    if (!row) return false;
    return reconcileRowToPaused(tx, row, iso, ms);
  });
}

export async function createCaIngestionJob(
  input: CreateCaIngestionJobInput
): Promise<CaIngestionJob> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  const userId = normalizeUserId(input.userId);
  const subjectId =
    typeof input.subjectId === "string" && input.subjectId.trim()
      ? input.subjectId.trim()
      : null;
  const pageMap = Array.isArray(input.pageMap) ? input.pageMap : [];
  const options: CaGateOptions =
    input.options && typeof input.options === "object" ? input.options : {};

  const processableCount = getProcessablePages(pageMap).length;
  const batchSize = Math.max(
    1,
    Math.floor(input.batchSize ?? DEFAULT_BATCH_SIZE)
  );
  const defaultTotalBatches =
    processableCount > 0 ? Math.ceil(processableCount / batchSize) : 0;

  const stageTimings: InternalStageTimings = {
    gate_ms: input.gateMs ?? input.stageTimings?.gate_ms ?? 0,
    total_elapsed_ms: input.stageTimings?.total_elapsed_ms ?? 0,
    started_at: input.stageTimings?.started_at ?? null,
    completed_at: input.stageTimings?.completed_at ?? null,
    batch_index: input.stageTimings?.batch_index ?? 0,
    total_batches: input.stageTimings?.total_batches ?? defaultTotalBatches,
    last_batch_ms: input.stageTimings?.last_batch_ms ?? 0,
    _lease_token: null,
    _processed_pages: 0,
  };

  const status: CaJobStatus = input.status ?? "queued";
  const currentStage =
    typeof input.currentStage === "string" && input.currentStage.trim()
      ? input.currentStage.trim()
      : "gate";

  const storageRefJson =
    input.storageRef && typeof input.storageRef === "object"
      ? JSON.stringify(input.storageRef)
      : null;

  await db.execute(
    `INSERT INTO ca_ingestion_jobs (
      id, user_id, subject_id, file_name, source_file_path, storage_ref_json,
      status, current_stage, lease_expires_at, heartbeat_at,
      page_map_json, options_json, stage_timings_json,
      error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, ?)`,
    [
      id,
      userId,
      subjectId,
      input.fileName ?? null,
      input.sourceFilePath ?? null,
      storageRefJson,
      status,
      currentStage,
      JSON.stringify(pageMap),
      JSON.stringify(options),
      JSON.stringify(stageTimings),
      ts,
      ts,
    ]
  );

  const created = await getCaIngestionJob(id, userId);
  if (!created) {
    throw new CaJobStoreError(
      "Failed to create E-Paper ingestion job.",
      500,
      "CREATE_FAILED"
    );
  }
  return created;
}

export async function getCaIngestionJob(
  jobId: string,
  userId?: string | null
): Promise<CaIngestionJob | null> {
  const db = await getDbClient();
  const effectiveUserId = normalizeUserId(userId);
  const row =
    (await db.queryOne<RawJobRow>(
      `SELECT * FROM ca_ingestion_jobs
       WHERE id = ? AND user_id = ?
       LIMIT 1`,
      [jobId, effectiveUserId]
    )) ?? undefined;
  return row ? mapJobRow(row) : null;
}

export async function listCaIngestionJobs(
  userId?: string | null,
  subjectId?: string | null
): Promise<CaIngestionJob[]> {
  const db = await getDbClient();
  const effectiveUserId = normalizeUserId(userId);
  const cleanSubjectId =
    typeof subjectId === "string" && subjectId.trim() ? subjectId.trim() : null;

  const rows = cleanSubjectId
    ? await db.query<RawJobRow>(
        `SELECT * FROM ca_ingestion_jobs
             WHERE user_id = ? AND subject_id = ?
             ORDER BY created_at DESC`,
        [effectiveUserId, cleanSubjectId]
      )
    : await db.query<RawJobRow>(
        `SELECT * FROM ca_ingestion_jobs
             WHERE user_id = ?
             ORDER BY created_at DESC`,
        [effectiveUserId]
      );

  return rows.map(mapJobRow);
}

export async function listCaClippings(
  jobId: string,
  userId?: string | null
): Promise<CaClipping[]> {
  const db = await getDbClient();
  const effectiveUserId = normalizeUserId(userId);
  const rows = await db.query<RawClippingRow>(
    `SELECT * FROM ca_clippings
       WHERE job_id = ? AND user_id = ?
       ORDER BY pdf_page ASC, order_on_page ASC`,
    [jobId, effectiveUserId]
  );
  return rows.map(mapClippingRow);
}

async function upsertClippingsInTx(
  db: DbClient,
  params: {
    jobId: string;
    userId: string;
    clippings: UpsertCaClippingInput[];
    ts: string;
  }
): Promise<number> {
  const upsertSql = `INSERT INTO ca_clippings (
      id, user_id, job_id, pdf_page, printed_page, order_on_page,
      block_type, bbox_json, headline, raw_text, text_source,
      repair_log_json, needs_review,
      importance_tier, importance_score, importance_source,
      importance_reason, user_importance_override,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id, pdf_page, order_on_page) DO UPDATE SET
      printed_page = excluded.printed_page,
      block_type = excluded.block_type,
      bbox_json = excluded.bbox_json,
      headline = excluded.headline,
      raw_text = excluded.raw_text,
      text_source = excluded.text_source,
      repair_log_json = excluded.repair_log_json,
      needs_review = excluded.needs_review,
      importance_tier = excluded.importance_tier,
      importance_score = excluded.importance_score,
      importance_source = excluded.importance_source,
      importance_reason = excluded.importance_reason,
      user_importance_override = excluded.user_importance_override,
      updated_at = excluded.updated_at`;

  let count = 0;
  for (const item of params.clippings) {
    const pdfPage = Number(item.pdf_page);
    const orderOnPage = Number(item.order_on_page);
    if (!Number.isInteger(pdfPage) || pdfPage < 1) {
      throw new CaJobStoreError(
        "Clipping pdf_page must be a positive integer.",
        400,
        "INVALID_CLIPPING"
      );
    }
    if (!Number.isInteger(orderOnPage) || orderOnPage < 0) {
      throw new CaJobStoreError(
        "Clipping order_on_page must be a non-negative integer.",
        400,
        "INVALID_CLIPPING"
      );
    }

    const rawBlockType = item.block_type ?? "unknown";
    if (typeof rawBlockType !== "string" || !VALID_BLOCK_TYPES.has(rawBlockType)) {
      throw new CaJobStoreError(
        `Invalid clipping block_type: ${String(rawBlockType)}`,
        400,
        "INVALID_BLOCK_TYPE"
      );
    }

    const importanceSource = item.importance_source ?? null;
    if (
      importanceSource !== null &&
      importanceSource !== "ai" &&
      importanceSource !== "user"
    ) {
      throw new CaJobStoreError(
        "Invalid importance_source. Expected 'ai', 'user', or null.",
        400,
        "INVALID_CLIPPING"
      );
    }

    const bboxJson =
      typeof item.bbox_json === "string"
        ? item.bbox_json
        : JSON.stringify(item.bbox ?? {});
    const repairLogJson =
      typeof item.repair_log_json === "string"
        ? item.repair_log_json
        : JSON.stringify(Array.isArray(item.repair_log) ? item.repair_log : []);
    const printedPage =
      item.printed_page !== undefined && item.printed_page !== null
        ? String(item.printed_page)
        : null;
    const needsReviewInt = item.needs_review ? 1 : 0;
    const importanceScore =
      typeof item.importance_score === "number" &&
      Number.isFinite(item.importance_score)
        ? item.importance_score
        : null;

    await db.execute(upsertSql, [
      item.id && item.id.trim() ? item.id.trim() : newId(),
      params.userId,
      params.jobId,
      pdfPage,
      printedPage,
      orderOnPage,
      rawBlockType,
      bboxJson,
      item.headline ?? null,
      item.raw_text ?? null,
      item.text_source ?? null,
      repairLogJson,
      needsReviewInt,
      item.importance_tier ?? null,
      importanceScore,
      importanceSource,
      item.importance_reason ?? null,
      item.user_importance_override ?? null,
      params.ts,
      params.ts,
    ]);
    count += 1;
  }
  return count;
}

export async function upsertCaClippings(params: {
  jobId: string;
  userId?: string | null;
  clippings: UpsertCaClippingInput[];
}): Promise<CaClipping[]> {
  const db = await getDbClient();
  const effectiveUserId = normalizeUserId(params.userId);
  const ts = nowIso();

  await db.transaction(async (tx) => {
    const jobRow =
      (await tx.queryOne<{ id: string }>(
        "SELECT id FROM ca_ingestion_jobs WHERE id = ? AND user_id = ? LIMIT 1",
        [params.jobId, effectiveUserId]
      )) ?? undefined;

    if (!jobRow) {
      throw new CaJobStoreError(
        "E-Paper ingestion job not found.",
        404,
        "NOT_FOUND"
      );
    }

    if (Array.isArray(params.clippings) && params.clippings.length > 0) {
      await upsertClippingsInTx(tx, {
        jobId: params.jobId,
        userId: effectiveUserId,
        clippings: params.clippings,
        ts,
      });
    }
  });

  return listCaClippings(params.jobId, effectiveUserId);
}

export async function stepCaIngestionJob(
  input: StepCaIngestionJobInput
): Promise<StepCaIngestionJobResult> {
  const db = await getDbClient();
  const wallStartMs = Date.now();
  const effectiveNowMs =
    typeof input.nowMs === "number" && Number.isFinite(input.nowMs)
      ? input.nowMs
      : wallStartMs;
  const nowIsoStr = new Date(effectiveNowMs).toISOString();
  const effectiveUserId = normalizeUserId(input.userId);

  const safeBatchSize = Math.max(
    1,
    Math.min(50, Math.floor(input.batchSize ?? DEFAULT_BATCH_SIZE))
  );
  const safeLeaseDurationMs = Math.max(
    1,
    Math.floor(input.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS)
  );

  // Reconcile expired lease first using the effective clock
  await reconcileExpiredJobLease(input.jobId, nowIsoStr);

  return db.transaction(async (tx) => {
    const row =
      (await tx.queryOne<RawJobRow>(
        `SELECT * FROM ca_ingestion_jobs
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
        [input.jobId, effectiveUserId]
      )) ?? undefined;

    if (!row) {
      throw new CaJobStoreError(
        "E-Paper ingestion job not found.",
        404,
        "NOT_FOUND"
      );
    }

    if (row.status === "cancelled") {
      throw new CaJobStoreError(
        "Cannot step a cancelled job.",
        409,
        "JOB_CANCELLED"
      );
    }
    if (row.status === "completed") {
      throw new CaJobStoreError(
        "Cannot step a completed job.",
        409,
        "JOB_COMPLETED"
      );
    }
    if (row.status === "failed") {
      throw new CaJobStoreError(
        "Cannot step a failed job.",
        409,
        "JOB_FAILED"
      );
    }

    const internalTimings = safeJsonParse<InternalStageTimings>(
      row.stage_timings_json,
      {}
    );
    const storedLeaseToken = internalTimings._lease_token ?? null;
    const wantsResume = Boolean(input.resume || input.forceResume);
    const tokenMatches = Boolean(
      input.leaseToken &&
        storedLeaseToken &&
        input.leaseToken === storedLeaseToken
    );

    if (row.status === "running") {
      const leaseExpMs = parseIsoTimestampMs(row.lease_expires_at);
      const leaseActive = !Number.isNaN(leaseExpMs) && leaseExpMs > effectiveNowMs;
      if (leaseActive && !wantsResume && !tokenMatches) {
        throw new CaJobStoreError(
          "Job already has an active lease. Pass leaseToken or resume: true to take over.",
          409,
          "LEASE_ACTIVE"
        );
      }
    }

    const pageMap = safeJsonParse<CaPageGateEntry[]>(row.page_map_json, []);
    const processablePages = getProcessablePages(
      Array.isArray(pageMap) ? pageMap : []
    );

    const prevBatchIndex = Math.max(
      0,
      Math.floor(Number(internalTimings.batch_index ?? 0))
    );
    const prevOffset =
      typeof internalTimings._processed_pages === "number" &&
      Number.isFinite(internalTimings._processed_pages)
        ? Math.max(0, Math.floor(internalTimings._processed_pages))
        : prevBatchIndex * safeBatchSize;

    const batchPages = processablePages.slice(
      prevOffset,
      prevOffset + safeBatchSize
    );
    const nextOffset = prevOffset + batchPages.length;
    const remaining = Math.max(0, processablePages.length - nextOffset);
    const completed = remaining === 0;
    const nextBatchIndex =
      processablePages.length === 0 ? 0 : prevBatchIndex + 1;
    const nextTotalBatches =
      processablePages.length === 0
        ? 0
        : nextBatchIndex + Math.ceil(remaining / safeBatchSize);

    let upsertedClippings = 0;
    if (Array.isArray(input.clippings) && input.clippings.length > 0) {
      upsertedClippings = await upsertClippingsInTx(tx, {
        jobId: input.jobId,
        userId: effectiveUserId,
        clippings: input.clippings,
        ts: nowIsoStr,
      });
    }

    const wallBatchMs = Math.max(0, Date.now() - wallStartMs);
    const prevElapsedMs = Math.max(
      0,
      Number(internalTimings.total_elapsed_ms ?? 0)
    );
    let stepDeltaMs = wallBatchMs;
    if (row.status === "running" && row.heartbeat_at) {
      const prevHbMs = parseIsoTimestampMs(row.heartbeat_at);
      if (!Number.isNaN(prevHbMs)) {
        stepDeltaMs = Math.max(0, effectiveNowMs - prevHbMs);
      }
    }

    const activeLeaseToken =
      row.status === "running" && tokenMatches && !wantsResume
        ? storedLeaseToken!
        : newId();

    const nextStatus: CaJobStatus = completed ? "completed" : "running";
    const nextLeaseExpiresAt = completed
      ? null
      : new Date(effectiveNowMs + safeLeaseDurationMs).toISOString();
    const returnedLeaseToken = completed ? null : activeLeaseToken;

    const nextTimings: InternalStageTimings = {
      gate_ms: internalTimings.gate_ms ?? 0,
      total_elapsed_ms: prevElapsedMs + stepDeltaMs,
      started_at: internalTimings.started_at ?? nowIsoStr,
      completed_at: completed ? nowIsoStr : null,
      batch_index: nextBatchIndex,
      total_batches: nextTotalBatches,
      last_batch_ms: stepDeltaMs,
      _lease_token: returnedLeaseToken,
      _processed_pages: nextOffset,
    };

    await tx.execute(
      `UPDATE ca_ingestion_jobs
       SET status = ?,
           lease_expires_at = ?,
           heartbeat_at = ?,
           stage_timings_json = ?,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
      [
        nextStatus,
        nextLeaseExpiresAt,
        nowIsoStr,
        JSON.stringify(nextTimings),
        nowIsoStr,
        input.jobId,
        effectiveUserId,
      ]
    );

    const updatedRow = (await tx.queryOne<RawJobRow>(
      `SELECT * FROM ca_ingestion_jobs
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
      [input.jobId, effectiveUserId]
    ))!;

    const clippings = await listCaClippings(input.jobId, effectiveUserId);

    return {
      job: mapJobRow(updatedRow),
      clippings,
      leaseToken: returnedLeaseToken,
      processedBatch: {
        batchIndex: nextBatchIndex,
        totalBatches: nextTotalBatches,
        pages: batchPages,
        pdfPages: batchPages.map((p) => p.pdf_page),
        upsertedClippings,
        completed,
      },
    };
  });
}

export async function pauseCaIngestionJob(
  jobId: string,
  userId?: string | null,
  nowMs?: number
): Promise<CaIngestionJob> {
  const db = await getDbClient();
  const effectiveNowMs =
    typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const nowIsoStr = new Date(effectiveNowMs).toISOString();
  const effectiveUserId = normalizeUserId(userId);

  await reconcileExpiredJobLease(jobId, nowIsoStr);

  return db.transaction(async (tx) => {
    const row =
      (await tx.queryOne<RawJobRow>(
        `SELECT * FROM ca_ingestion_jobs
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
        [jobId, effectiveUserId]
      )) ?? undefined;

    if (!row) {
      throw new CaJobStoreError(
        "E-Paper ingestion job not found.",
        404,
        "NOT_FOUND"
      );
    }

    if (row.status === "completed" || row.status === "cancelled" || row.status === "failed") {
      throw new CaJobStoreError(
        `Cannot pause a ${row.status} job.`,
        409,
        "JOB_TERMINAL"
      );
    }

    if (row.status === "paused" && row.lease_expires_at === null) {
      return mapJobRow(row);
    }

    const internalTimings = safeJsonParse<InternalStageTimings>(
      row.stage_timings_json,
      {}
    );
    const prevElapsedMs = Math.max(
      0,
      Number(internalTimings.total_elapsed_ms ?? 0)
    );
    let deltaMs = 0;
    if (row.status === "running" && row.heartbeat_at) {
      const prevHbMs = parseIsoTimestampMs(row.heartbeat_at);
      if (!Number.isNaN(prevHbMs)) {
        deltaMs = Math.max(0, effectiveNowMs - prevHbMs);
      }
    }

    const nextTimings: InternalStageTimings = {
      ...internalTimings,
      total_elapsed_ms: prevElapsedMs + deltaMs,
      _lease_token: null,
    };

    await tx.execute(
      `UPDATE ca_ingestion_jobs
       SET status = 'paused',
           lease_expires_at = NULL,
           stage_timings_json = ?,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
      [JSON.stringify(nextTimings), nowIsoStr, jobId, effectiveUserId]
    );

    const updated = (await tx.queryOne<RawJobRow>(
      `SELECT * FROM ca_ingestion_jobs
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
      [jobId, effectiveUserId]
    ))!;

    return mapJobRow(updated);
  });
}

export async function cancelCaIngestionJob(
  jobId: string,
  userId?: string | null,
  nowMs?: number
): Promise<CaIngestionJob> {
  const db = await getDbClient();
  const effectiveNowMs =
    typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const nowIsoStr = new Date(effectiveNowMs).toISOString();
  const effectiveUserId = normalizeUserId(userId);

  await reconcileExpiredJobLease(jobId, nowIsoStr);

  return db.transaction(async (tx) => {
    const row =
      (await tx.queryOne<RawJobRow>(
        `SELECT * FROM ca_ingestion_jobs
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
        [jobId, effectiveUserId]
      )) ?? undefined;

    if (!row) {
      throw new CaJobStoreError(
        "E-Paper ingestion job not found.",
        404,
        "NOT_FOUND"
      );
    }

    if (row.status === "completed") {
      throw new CaJobStoreError(
        "Cannot cancel a completed job.",
        409,
        "JOB_COMPLETED"
      );
    }

    if (row.status === "cancelled" && row.lease_expires_at === null) {
      return mapJobRow(row);
    }

    const internalTimings = safeJsonParse<InternalStageTimings>(
      row.stage_timings_json,
      {}
    );
    const prevElapsedMs = Math.max(
      0,
      Number(internalTimings.total_elapsed_ms ?? 0)
    );
    let deltaMs = 0;
    if (row.status === "running" && row.heartbeat_at) {
      const prevHbMs = parseIsoTimestampMs(row.heartbeat_at);
      if (!Number.isNaN(prevHbMs)) {
        deltaMs = Math.max(0, effectiveNowMs - prevHbMs);
      }
    }

    const nextTimings: InternalStageTimings = {
      ...internalTimings,
      total_elapsed_ms: prevElapsedMs + deltaMs,
      completed_at: nowIsoStr,
      _lease_token: null,
    };

    await tx.execute(
      `UPDATE ca_ingestion_jobs
       SET status = 'cancelled',
           lease_expires_at = NULL,
           stage_timings_json = ?,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
      [JSON.stringify(nextTimings), nowIsoStr, jobId, effectiveUserId]
    );

    const updated = (await tx.queryOne<RawJobRow>(
      `SELECT * FROM ca_ingestion_jobs
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
      [jobId, effectiveUserId]
    ))!;

    return mapJobRow(updated);
  });
}
