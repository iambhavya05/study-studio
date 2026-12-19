import crypto from "node:crypto";
import { LOCAL_GUEST_USER_ID, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  redactSecrets,
  sanitizeRoute,
  sanitizeText,
} from "@/lib/feedback/store";
import {
  isErrorLogSource,
  isErrorLogStatus,
  type CreateErrorLogInput,
  type ErrorLogCounts,
  type ErrorLogFilters,
  type ErrorLogRecord,
  type ErrorLogSource,
  type UpdateErrorLogInput,
} from "@/lib/errors/types";

const MAX_MESSAGE_LEN = 1200;
const MAX_ENDPOINT_LEN = 260;
const MAX_FEATURE_LEN = 120;
const MAX_OWNER_NOTE_LEN = 2000;
const MAX_DETAIL_KEYS = 20;
const MAX_DETAIL_STR_LEN = 400;
const MAX_DETAIL_DEPTH = 4;
const MAX_DETAIL_JSON_BYTES = 8192;
const SENSITIVE_DETAIL_KEY_RE =
  /token|secret|password|passwd|auth|cookie|api[_-]?key|credential|session|jwt|bearer|email|phone|ssn|signature|private/i;

export class ErrorLogValidationError extends Error {
  readonly status = 400;
  readonly code = "VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "ErrorLogValidationError";
  }
}

export class ErrorLogNotFoundError extends Error {
  readonly status = 404;
  readonly code = "NOT_FOUND";

  constructor(message = "Error log entry not found.") {
    super(message);
    this.name = "ErrorLogNotFoundError";
  }
}

interface RawErrorLogRow {
  id: string;
  user_id: string;
  reporter_name: string | null;
  reporter_email: string | null;
  source: string;
  status_code: number | null;
  http_method: string | null;
  endpoint: string | null;
  route: string;
  feature: string | null;
  message: string;
  detail_json: string;
  fingerprint: string;
  occurrence_count: number;
  status: string;
  owner_note: string | null;
  first_seen_at: string;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

function sanitizeDetailValue(val: unknown, depth = 0): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "string") return sanitizeText(val, MAX_DETAIL_STR_LEN);
  if (depth >= MAX_DETAIL_DEPTH) {
    if (typeof val === "object") {
      try {
        return sanitizeText(JSON.stringify(val), MAX_DETAIL_STR_LEN);
      } catch {
        return null;
      }
    }
    return sanitizeText(String(val), MAX_DETAIL_STR_LEN);
  }

  if (Array.isArray(val)) {
    return val.slice(0, 12).map((item) => sanitizeDetailValue(item, depth + 1));
  }
  if (typeof val === "object") {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [rawKey, entryVal] of Object.entries(
      val as Record<string, unknown>
    )) {
      if (count >= MAX_DETAIL_KEYS) break;
      const key = sanitizeText(rawKey, 48);
      if (!key || SENSITIVE_DETAIL_KEY_RE.test(key)) continue;
      out[key] = sanitizeDetailValue(entryVal, depth + 1);
      count++;
    }
    return out;
  }
  return null;
}

export function sanitizeErrorDetail(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const sanitized = sanitizeDetailValue(raw, 0);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return {};
  }
  const detail = sanitized as Record<string, unknown>;
  if (Array.isArray(detail.recentEvents)) {
    // Keep newest breadcrumbs while capping total serialized telemetry payload size.
    let events = detail.recentEvents.filter(
      (ev) => ev !== null && ev !== undefined
    );
    detail.recentEvents = events;
    while (
      events.length > 0 &&
      JSON.stringify(detail).length > MAX_DETAIL_JSON_BYTES
    ) {
      events = events.slice(1);
      detail.recentEvents = events;
    }
  }
  return detail;
}

function normalizeMessageForFingerprint(message: string): string {
  return message
    .toLowerCase()
    .replace(/"[^"]{1,120}"/g, "\"<file>\"")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/g, "<uuid>")
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}[^\s]*/g, "<ts>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

export function computeErrorFingerprint(params: {
  source: ErrorLogSource;
  statusCode: number | null;
  httpMethod: string | null;
  endpoint: string | null;
  message: string;
}): string {
  const basis = [
    params.source,
    params.statusCode ?? "",
    params.httpMethod ?? "",
    params.endpoint ?? "",
    normalizeMessageForFingerprint(params.message),
  ].join("|");
  return crypto.createHash("sha256").update(basis).digest("hex").slice(0, 24);
}

function parseDetailJson(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function hydrateErrorLogRow(row: RawErrorLogRow): ErrorLogRecord {
  const safeUserId = row.user_id || LOCAL_GUEST_USER_ID;
  return {
    id: row.id,
    user_id: safeUserId,
    reporter_name:
      row.reporter_name ||
      (safeUserId === LOCAL_GUEST_USER_ID ? "Local User" : "Beta Tester"),
    reporter_email: row.reporter_email || "",
    source: isErrorLogSource(row.source) ? row.source : "api_error",
    status_code:
      typeof row.status_code === "number" && Number.isFinite(row.status_code)
        ? row.status_code
        : null,
    http_method: row.http_method || null,
    endpoint: row.endpoint || null,
    route: row.route || "/",
    feature: row.feature || null,
    message: row.message || "",
    detail_json: row.detail_json || "{}",
    detail: parseDetailJson(row.detail_json),
    fingerprint: row.fingerprint,
    occurrence_count: Math.max(1, Number(row.occurrence_count) || 1),
    status: isErrorLogStatus(row.status) ? row.status : "open",
    owner_note: row.owner_note ?? null,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function recordErrorLog(
  userId: string,
  input: CreateErrorLogInput
): Promise<ErrorLogRecord> {
  if (!isErrorLogSource(input.source)) {
    throw new ErrorLogValidationError(
      "source must be one of: api_error, ai_fallback, runtime_error, unhandled_rejection, ui_error."
    );
  }

  const message = sanitizeText(input.message, MAX_MESSAGE_LEN);
  if (!message) {
    throw new ErrorLogValidationError("Error message is required.");
  }

  const statusCode =
    typeof input.statusCode === "number" &&
    Number.isInteger(input.statusCode) &&
    input.statusCode >= 100 &&
    input.statusCode <= 599
      ? input.statusCode
      : null;

  const httpMethod = input.httpMethod
    ? sanitizeText(input.httpMethod, 12).toUpperCase() || null
    : null;
  const endpoint = input.endpoint
    ? sanitizeRoute(input.endpoint).slice(0, MAX_ENDPOINT_LEN)
    : null;
  const route = sanitizeRoute(input.route || "/");
  const feature = input.feature
    ? sanitizeText(input.feature, MAX_FEATURE_LEN) || null
    : null;
  const detailObj = sanitizeErrorDetail(input.detail);
  const detailJson = redactSecrets(JSON.stringify(detailObj));

  const fingerprint = computeErrorFingerprint({
    source: input.source,
    statusCode,
    httpMethod,
    endpoint,
    message,
  });

  const ts = nowIso();
  const db = await getDbClient();

  const existing = await db.queryOne<{ id: string }>(
    `SELECT id
     FROM error_logs
     WHERE fingerprint = ? AND user_id = ? AND status = 'open'
     ORDER BY last_seen_at DESC
     LIMIT 1`,
    [fingerprint, userId]
  );

  let targetId: string;
  if (existing) {
    targetId = existing.id;
    await db.execute(
      `UPDATE error_logs
       SET occurrence_count = occurrence_count + 1,
           message = ?,
           detail_json = ?,
           route = ?,
           feature = COALESCE(?, feature),
           last_seen_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [message, detailJson, route, feature, ts, ts, targetId]
    );
  } else {
    targetId = newId();
    await db.execute(
      `INSERT INTO error_logs (
         id, user_id, source, status_code, http_method, endpoint, route,
         feature, message, detail_json, fingerprint, occurrence_count,
         status, owner_note, first_seen_at, last_seen_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'open', NULL, ?, ?, ?, ?)`,
      [
        targetId,
        userId,
        input.source,
        statusCode,
        httpMethod,
        endpoint,
        route,
        feature,
        message,
        detailJson,
        fingerprint,
        ts,
        ts,
        ts,
        ts,
      ]
    );
  }

  const created = await getErrorLogById(targetId);
  if (!created) {
    throw new Error("Failed to read persisted error log.");
  }
  return created;
}

export async function getErrorLogById(
  id: string
): Promise<ErrorLogRecord | null> {
  const db = await getDbClient();
  const row = await db.queryOne<RawErrorLogRow>(
    `SELECT e.*,
            u.display_name AS reporter_name,
            u.email AS reporter_email
     FROM error_logs e
     LEFT JOIN users u ON u.id = e.user_id
     WHERE e.id = ?`,
    [id]
  );
  return row ? hydrateErrorLogRow(row) : null;
}

export async function getErrorLogCounts(): Promise<ErrorLogCounts> {
  const db = await getDbClient();
  const rows = await db.query<{
    source: string;
    status: string;
    occurrence_count: number;
  }>(`SELECT source, status, occurrence_count FROM error_logs`);

  const counts: ErrorLogCounts = {
    total: 0,
    open: 0,
    totalOccurrences: 0,
    apiError: 0,
    aiFallback: 0,
    runtimeError: 0,
    uiError: 0,
  };

  for (const r of rows) {
    counts.total += 1;
    counts.totalOccurrences += Math.max(1, Number(r.occurrence_count) || 1);
    if (r.status === "open") counts.open += 1;
    if (r.source === "api_error") counts.apiError += 1;
    else if (r.source === "ai_fallback") counts.aiFallback += 1;
    else if (
      r.source === "runtime_error" ||
      r.source === "unhandled_rejection"
    ) {
      counts.runtimeError += 1;
    } else if (r.source === "ui_error") {
      counts.uiError += 1;
    }
  }
  return counts;
}

export async function listErrorLogs(
  filters: ErrorLogFilters = {}
): Promise<{ items: ErrorLogRecord[]; counts: ErrorLogCounts }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.source) {
    conditions.push("e.source = ?");
    params.push(filters.source);
  }
  if (filters.status) {
    conditions.push("e.status = ?");
    params.push(filters.status);
  }
  if (filters.route && filters.route.trim()) {
    conditions.push("e.route = ?");
    params.push(sanitizeRoute(filters.route));
  }
  if (filters.q && filters.q.trim()) {
    const q = `%${filters.q.trim().toLowerCase()}%`;
    conditions.push(
      `(LOWER(COALESCE(e.message, '')) LIKE ? OR LOWER(COALESCE(e.endpoint, '')) LIKE ? OR LOWER(COALESCE(e.feature, '')) LIKE ? OR LOWER(COALESCE(e.route, '')) LIKE ?)`
    );
    params.push(q, q, q, q);
  }

  const whereSql =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const db = await getDbClient();
  const [rows, counts] = await Promise.all([
    db.query<RawErrorLogRow>(
      `SELECT e.*,
              u.display_name AS reporter_name,
              u.email AS reporter_email
       FROM error_logs e
       LEFT JOIN users u ON u.id = e.user_id
       ${whereSql}
       ORDER BY e.last_seen_at DESC
       LIMIT 300`,
      params
    ),
    getErrorLogCounts(),
  ]);

  return {
    items: rows.map(hydrateErrorLogRow),
    counts,
  };
}

export async function updateErrorLog(
  id: string,
  patch: UpdateErrorLogInput
): Promise<ErrorLogRecord> {
  const existing = await getErrorLogById(id);
  if (!existing) {
    throw new ErrorLogNotFoundError();
  }

  const sets: string[] = [];
  const params: unknown[] = [];

  if (patch.status !== undefined) {
    if (!isErrorLogStatus(patch.status)) {
      throw new ErrorLogValidationError(
        "status must be open, acknowledged, resolved, or ignored."
      );
    }
    sets.push("status = ?");
    params.push(patch.status);
  }
  if (patch.ownerNote !== undefined) {
    sets.push("owner_note = ?");
    params.push(
      patch.ownerNote === null
        ? null
        : sanitizeText(patch.ownerNote, MAX_OWNER_NOTE_LEN)
    );
  }
  if (sets.length === 0) {
    return existing;
  }

  sets.push("updated_at = ?");
  params.push(nowIso());
  params.push(id);

  const db = await getDbClient();
  await db.execute(
    `UPDATE error_logs SET ${sets.join(", ")} WHERE id = ?`,
    params
  );

  const updated = await getErrorLogById(id);
  if (!updated) throw new ErrorLogNotFoundError();
  return updated;
}

export async function deleteErrorLog(id: string): Promise<void> {
  const existing = await getErrorLogById(id);
  if (!existing) {
    throw new ErrorLogNotFoundError();
  }
  const db = await getDbClient();
  await db.execute("DELETE FROM error_logs WHERE id = ?", [id]);
}

export async function selectErrorLogsForPrompt(params: {
  itemIds?: string[];
  statusFilter?: string;
}): Promise<ErrorLogRecord[]> {
  const db = await getDbClient();

  if (params.itemIds && params.itemIds.length > 0) {
    const cleanIds = params.itemIds
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .slice(0, 60);
    if (cleanIds.length === 0) return [];
    const placeholders = cleanIds.map(() => "?").join(", ");
    const rows = await db.query<RawErrorLogRow>(
      `SELECT e.*,
              u.display_name AS reporter_name,
              u.email AS reporter_email
       FROM error_logs e
       LEFT JOIN users u ON u.id = e.user_id
       WHERE e.id IN (${placeholders})
       ORDER BY e.last_seen_at DESC`,
      cleanIds
    );
    return rows.map(hydrateErrorLogRow);
  }

  const filterStatus = isErrorLogStatus(params.statusFilter)
    ? params.statusFilter
    : "open";
  const rows = await db.query<RawErrorLogRow>(
    `SELECT e.*,
            u.display_name AS reporter_name,
            u.email AS reporter_email
     FROM error_logs e
     LEFT JOIN users u ON u.id = e.user_id
     WHERE e.status = ?
     ORDER BY e.last_seen_at DESC
     LIMIT 60`,
    [filterStatus]
  );
  return rows.map(hydrateErrorLogRow);
}
