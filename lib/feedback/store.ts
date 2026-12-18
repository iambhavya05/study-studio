import { LOCAL_GUEST_USER_ID, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { FeedbackForbiddenError } from "@/lib/auth/feedback-owner";
import {
  isFeedbackEventType,
  isFeedbackMark,
  isFeedbackSeverity,
  isFeedbackStatus,
  isFeedbackTargetKind,
  type CreateFeedbackItemInput,
  type FeedbackBBox,
  type FeedbackCounts,
  type FeedbackInteractionEvent,
  type FeedbackItemRecord,
  type FeedbackItemStatus,
  type FeedbackMark,
  type FeedbackPoint,
  type FeedbackPromptRecord,
  type FeedbackQueryFilters,
  type FeedbackSeverity,
  type FeedbackTargetKind,
  type FeedbackViewport,
  type UpdateFeedbackItemInput,
  type UpsertFeedbackSessionInput,
} from "@/lib/feedback/types";

export const MAX_SESSION_EVENTS = 50;
const MAX_ROUTE_LEN = 300;
const MAX_EVENT_LABEL_LEN = 160;
const MAX_EVENT_TS_LEN = 40;
const MAX_META_KEYS = 12;
const MAX_META_STR_LEN = 160;
const MAX_USER_AGENT_LEN = 240;
const MAX_ELEMENT_LABEL_LEN = 200;
const MAX_ELEMENT_SELECTOR_LEN = 400;
const MAX_ELEMENT_TAG_LEN = 40;
const MAX_FEATURE_KEY_LEN = 120;
const MAX_NOTE_LEN = 4000;
const MAX_OWNER_NOTE_LEN = 2000;
const MAX_SESSION_ID_REGEX = /^[A-Za-z0-9_-]{8,80}$/;

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "auth",
  "authorization",
  "bearer",
  "code",
  "key",
  "api_key",
  "apikey",
  "secret",
  "client_secret",
  "password",
  "passwd",
  "session",
  "session_id",
  "cookie",
  "jwt",
  "sig",
  "signature",
  "state",
  "nonce",
  "email",
]);

const SENSITIVE_KEY_PATTERN =
  /token|secret|password|passwd|auth|cookie|api[_-]?key|credential|session|jwt|bearer|email|phone|ssn|signature|private/i;

export class FeedbackValidationError extends Error {
  readonly status = 400;
  readonly code = "VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "FeedbackValidationError";
  }
}

export class FeedbackNotFoundError extends Error {
  readonly status = 404;
  readonly code = "NOT_FOUND";

  constructor(message = "Feedback item not found.") {
    super(message);
    this.name = "FeedbackNotFoundError";
  }
}

function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

export function redactSecrets(input: string): string {
  return input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "[redacted-key]")
    .replace(/\bsk-[0-9A-Za-z_-]{12,}\b/g, "[redacted-key]")
    .replace(/\bre_[0-9A-Za-z_-]{12,}\b/g, "[redacted-key]")
    .replace(
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      "[redacted-jwt]"
    )
    .replace(
      /([?&;\s])(token|access_token|refresh_token|id_token|api_key|apikey|secret|client_secret|password|passwd|auth|code|sig|signature|session|jwt)=([^&#\s]+)/gi,
      "$1$2=[redacted]"
    );
}

export function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = redactSecrets(stripControlChars(raw)).trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function sanitizeRoute(raw: unknown): string {
  if (typeof raw !== "string") return "/";
  const trimmed = stripControlChars(raw).trim();
  if (!trimmed) return "/";

  try {
    const parsed = new URL(trimmed, "http://localhost");
    const safeParams = new URLSearchParams();
    for (const [k, v] of parsed.searchParams.entries()) {
      const lowerKey = k.trim().toLowerCase();
      if (SENSITIVE_QUERY_KEYS.has(lowerKey) || SENSITIVE_KEY_PATTERN.test(lowerKey)) {
        continue;
      }
      safeParams.append(k, redactSecrets(v).slice(0, 80));
    }
    const safePath = redactSecrets(parsed.pathname || "/");
    const qs = safeParams.toString();
    const combined = qs ? `${safePath}?${qs}` : safePath;
    return combined.slice(0, MAX_ROUTE_LEN) || "/";
  } catch {
    const withoutHash = trimmed.split("#")[0] || "/";
    return redactSecrets(withoutHash).slice(0, MAX_ROUTE_LEN) || "/";
  }
}

function sanitizeEventMeta(
  raw: unknown
): Record<string, string | number | boolean | null> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  let count = 0;

  for (const [rawKey, rawVal] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_META_KEYS) break;
    const key = stripControlChars(rawKey).trim().slice(0, 48);
    if (!key || SENSITIVE_KEY_PATTERN.test(key)) continue;

    if (rawVal === null) {
      out[key] = null;
      count++;
    } else if (typeof rawVal === "boolean") {
      out[key] = rawVal;
      count++;
    } else if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
      out[key] = rawVal;
      count++;
    } else if (typeof rawVal === "string") {
      out[key] = sanitizeText(rawVal, MAX_META_STR_LEN);
      count++;
    }
  }

  return count > 0 ? out : undefined;
}

export function sanitizeInteractionEvents(
  raw: unknown
): FeedbackInteractionEvent[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: FeedbackInteractionEvent[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    if (!isFeedbackEventType(obj.type)) continue;

    const label = sanitizeText(obj.label, MAX_EVENT_LABEL_LEN);
    const route = sanitizeRoute(obj.route);
    const rawTs = typeof obj.ts === "string" ? stripControlChars(obj.ts).trim() : "";
    const ts =
      rawTs && rawTs.length <= MAX_EVENT_TS_LEN && !Number.isNaN(Date.parse(rawTs))
        ? rawTs
        : nowIso();
    const meta = sanitizeEventMeta(obj.meta);

    cleaned.push({
      type: obj.type,
      label,
      route,
      ts,
      ...(meta ? { meta } : {}),
    });
  }

  return cleaned.slice(-MAX_SESSION_EVENTS);
}

function mergeInteractionEvents(
  existing: FeedbackInteractionEvent[],
  incoming: FeedbackInteractionEvent[]
): FeedbackInteractionEvent[] {
  const seen = new Set<string>();
  const merged: FeedbackInteractionEvent[] = [];

  for (const ev of [...existing, ...incoming]) {
    const sig = `${ev.ts}|${ev.type}|${ev.route}|${ev.label}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    merged.push(ev);
  }

  merged.sort((a, b) => a.ts.localeCompare(b.ts));
  return merged.slice(-MAX_SESSION_EVENTS);
}

function parseNumericJsonObject<T extends object>(
  raw: unknown,
  allowedKeys: readonly string[]
): T | null {
  let obj: unknown = raw;
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;

  const out: Record<string, number> = {};
  const record = obj as Record<string, unknown>;
  for (const key of allowedKeys) {
    const val = record[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = Math.round(val * 100) / 100;
    }
  }
  return Object.keys(out).length > 0 ? (out as T) : null;
}

function serializeNumericJson(
  raw: unknown,
  allowedKeys: readonly string[]
): string | null {
  const parsed = parseNumericJsonObject<Record<string, number>>(raw, allowedKeys);
  if (!parsed) return null;
  return JSON.stringify(parsed);
}

function safeParseEventsJson(raw: string | null): FeedbackInteractionEvent[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return sanitizeInteractionEvents(parsed);
  } catch {
    return [];
  }
}

function safeParseStringArrayJson(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  } catch {
    return [];
  }
}

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

interface RawFeedbackItemRow {
  id: string;
  user_id: string;
  author_name: string | null;
  author_email: string | null;
  session_id: string | null;
  route: string;
  element_mark: string;
  target_kind: string;
  element_label: string | null;
  element_selector: string | null;
  element_tag: string | null;
  feature_key: string | null;
  bbox_json: string | null;
  point_json: string | null;
  note: string;
  severity: string;
  viewport_json: string | null;
  recent_events_json: string;
  status: string;
  owner_note: string | null;
  created_at: string;
  updated_at: string;
}

interface RawFeedbackPromptRow {
  id: string;
  owner_user_id: string;
  title: string;
  model_used: string;
  feedback_item_ids_json: string;
  prompt_markdown: string;
  summary: string;
  created_at: string;
}

function mapFeedbackItemRow(row: RawFeedbackItemRow): FeedbackItemRecord {
  const isLocal = row.user_id === LOCAL_GUEST_USER_ID;
  const authorName =
    row.author_name && row.author_name.trim()
      ? row.author_name.trim()
      : isLocal
        ? "Local Learner"
        : "Beta Tester";
  const authorEmail =
    row.author_email && row.author_email.trim()
      ? row.author_email.trim()
      : isLocal
        ? "local@localhost"
        : "";

  return {
    id: row.id,
    user_id: row.user_id,
    author_name: authorName,
    author_email: authorEmail,
    session_id: row.session_id ?? null,
    route: row.route,
    element_mark: isFeedbackMark(row.element_mark) ? row.element_mark : "confusing",
    target_kind: isFeedbackTargetKind(row.target_kind) ? row.target_kind : "element",
    element_label: row.element_label ?? null,
    element_selector: row.element_selector ?? null,
    element_tag: row.element_tag ?? null,
    feature_key: row.feature_key ?? null,
    bbox_json: row.bbox_json ?? null,
    point_json: row.point_json ?? null,
    note: row.note || "",
    severity: isFeedbackSeverity(row.severity) ? row.severity : "medium",
    viewport_json: row.viewport_json ?? null,
    recent_events_json: row.recent_events_json || "[]",
    status: isFeedbackStatus(row.status) ? row.status : "open",
    owner_note: row.owner_note ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    bbox: parseNumericJsonObject<FeedbackBBox>(row.bbox_json, [
      "x",
      "y",
      "width",
      "height",
    ]),
    point: parseNumericJsonObject<FeedbackPoint>(row.point_json, ["x", "y"]),
    viewport: parseNumericJsonObject<FeedbackViewport>(row.viewport_json, [
      "width",
      "height",
      "dpr",
    ]),
    recent_events: safeParseEventsJson(row.recent_events_json),
  };
}

function mapFeedbackPromptRow(row: RawFeedbackPromptRow): FeedbackPromptRecord {
  const feedbackItemIds = safeParseStringArrayJson(row.feedback_item_ids_json);
  return {
    id: row.id,
    owner_user_id: row.owner_user_id,
    title: row.title,
    model_used: row.model_used,
    feedback_item_ids: feedbackItemIds,
    feedback_item_ids_json: row.feedback_item_ids_json || "[]",
    prompt_markdown: row.prompt_markdown,
    summary: row.summary || "",
    created_at: row.created_at,
  };
}

const ITEM_SELECT_SQL = `
  SELECT
    fi.id,
    fi.user_id,
    u.display_name AS author_name,
    u.email AS author_email,
    fi.session_id,
    fi.route,
    fi.element_mark,
    fi.target_kind,
    fi.element_label,
    fi.element_selector,
    fi.element_tag,
    fi.feature_key,
    fi.bbox_json,
    fi.point_json,
    fi.note,
    fi.severity,
    fi.viewport_json,
    fi.recent_events_json,
    fi.status,
    fi.owner_note,
    fi.created_at,
    fi.updated_at
  FROM feedback_items fi
  LEFT JOIN users u ON u.id = fi.user_id
`;

export async function upsertFeedbackSession(
  userId: string,
  input: UpsertFeedbackSessionInput
): Promise<{ sessionId: string; eventCount: number }> {
  const db = await getDbClient();
  const ts = nowIso();
  const currentRoute = sanitizeRoute(input.currentRoute);
  const userAgent = input.userAgent
    ? sanitizeText(input.userAgent, MAX_USER_AGENT_LEN) || null
    : null;
  const viewportJson = serializeNumericJson(input.viewportJson, [
    "width",
    "height",
    "dpr",
  ]);
  const incomingEvents = sanitizeInteractionEvents(input.events);

  const requestedId =
    typeof input.id === "string" && MAX_SESSION_ID_REGEX.test(input.id.trim())
      ? input.id.trim()
      : null;

  if (requestedId) {
    const existing = await db.queryOne<{
      id: string;
      user_id: string;
      user_agent: string | null;
      viewport_json: string | null;
      events_json: string;
    }>(
      "SELECT id, user_id, user_agent, viewport_json, events_json FROM feedback_sessions WHERE id = ? LIMIT 1",
      [requestedId]
    );

    if (existing) {
      if (existing.user_id !== userId) {
        throw new FeedbackForbiddenError("Cannot update another user's feedback session.");
      }
      const mergedEvents = mergeInteractionEvents(
        safeParseEventsJson(existing.events_json),
        incomingEvents
      );
      await db.execute(
        `UPDATE feedback_sessions
         SET last_seen_at = ?,
             current_route = ?,
             user_agent = ?,
             viewport_json = ?,
             events_json = ?
         WHERE id = ? AND user_id = ?`,
        [
          ts,
          currentRoute,
          userAgent ?? existing.user_agent,
          viewportJson ?? existing.viewport_json,
          JSON.stringify(mergedEvents),
          existing.id,
          userId,
        ]
      );
      return { sessionId: existing.id, eventCount: mergedEvents.length };
    }
  }

  const sessionId = requestedId ?? newId();
  await db.execute(
    `INSERT INTO feedback_sessions (
       id, user_id, started_at, last_seen_at, current_route, user_agent, viewport_json, events_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      sessionId,
      userId,
      ts,
      ts,
      currentRoute,
      userAgent,
      viewportJson,
      JSON.stringify(incomingEvents),
    ]
  );

  return { sessionId, eventCount: incomingEvents.length };
}

export async function createFeedbackItem(
  userId: string,
  input: CreateFeedbackItemInput
): Promise<FeedbackItemRecord> {
  if (!isFeedbackMark(input.elementMark)) {
    throw new FeedbackValidationError(
      "elementMark must be one of: clear, confusing, missing_needed, unwanted."
    );
  }

  const targetKind: FeedbackTargetKind =
    input.targetKind === undefined
      ? "element"
      : isFeedbackTargetKind(input.targetKind)
        ? input.targetKind
        : (() => {
            throw new FeedbackValidationError(
              "targetKind must be one of: element, empty_space, session."
            );
          })();

  const severity: FeedbackSeverity =
    input.severity === undefined
      ? "medium"
      : isFeedbackSeverity(input.severity)
        ? input.severity
        : (() => {
            throw new FeedbackValidationError(
              "severity must be one of: low, medium, high."
            );
          })();

  const db = await getDbClient();
  const route = sanitizeRoute(input.route);
  const elementLabel = sanitizeText(input.elementLabel, MAX_ELEMENT_LABEL_LEN) || null;
  const elementSelector =
    sanitizeText(input.elementSelector, MAX_ELEMENT_SELECTOR_LEN) || null;
  const elementTag = sanitizeText(input.elementTag, MAX_ELEMENT_TAG_LEN) || null;
  const featureKey = sanitizeText(input.featureKey, MAX_FEATURE_KEY_LEN) || null;
  const bboxJson = serializeNumericJson(input.bboxJson, ["x", "y", "width", "height"]);
  const pointJson = serializeNumericJson(input.pointJson, ["x", "y"]);
  const viewportJson = serializeNumericJson(input.viewportJson, [
    "width",
    "height",
    "dpr",
  ]);
  const note = sanitizeText(input.note, MAX_NOTE_LEN);

  let verifiedSessionId: string | null = null;
  let sessionEventsFallback: FeedbackInteractionEvent[] = [];

  if (typeof input.sessionId === "string" && input.sessionId.trim()) {
    const row = await db.queryOne<{ id: string; events_json: string }>(
      "SELECT id, events_json FROM feedback_sessions WHERE id = ? AND user_id = ? LIMIT 1",
      [input.sessionId.trim(), userId]
    );
    if (row) {
      verifiedSessionId = row.id;
      sessionEventsFallback = safeParseEventsJson(row.events_json);
    }
  }

  const recentEvents =
    Array.isArray(input.recentEvents) && input.recentEvents.length > 0
      ? sanitizeInteractionEvents(input.recentEvents)
      : sessionEventsFallback;

  const id = newId();
  const ts = nowIso();

  await db.execute(
    `INSERT INTO feedback_items (
       id, user_id, session_id, route, element_mark, target_kind,
       element_label, element_selector, element_tag, feature_key,
       bbox_json, point_json, note, severity, viewport_json,
       recent_events_json, status, owner_note, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?)`,
    [
      id,
      userId,
      verifiedSessionId,
      route,
      input.elementMark,
      targetKind,
      elementLabel,
      elementSelector,
      elementTag,
      featureKey,
      bboxJson,
      pointJson,
      note,
      severity,
      viewportJson,
      JSON.stringify(recentEvents),
      ts,
      ts,
    ]
  );

  const created = await getFeedbackItemById(id);
  if (!created) {
    throw new Error("Failed to read newly created feedback item.");
  }
  return created;
}

export async function getFeedbackItemById(
  id: string
): Promise<FeedbackItemRecord | null> {
  const db = await getDbClient();
  const row = await db.queryOne<RawFeedbackItemRow>(
    `${ITEM_SELECT_SQL} WHERE fi.id = ? LIMIT 1`,
    [id]
  );
  return row ? mapFeedbackItemRow(row) : null;
}

export async function listFeedbackItems(filters: FeedbackQueryFilters): Promise<{
  items: FeedbackItemRecord[];
  counts: FeedbackCounts;
}> {
  const db = await getDbClient();

  const scopeClauses: string[] = [];
  const scopeParams: unknown[] = [];

  if (filters.userId) {
    scopeClauses.push("fi.user_id = ?");
    scopeParams.push(filters.userId);
  }

  const scopeWhere =
    scopeClauses.length > 0 ? `WHERE ${scopeClauses.join(" AND ")}` : "";

  const countRow = await db.queryOne<{
    total: number;
    clear_cnt: number | null;
    confusing_cnt: number | null;
    missing_needed_cnt: number | null;
    unwanted_cnt: number | null;
    open_cnt: number | null;
  }>(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN fi.element_mark = 'clear' THEN 1 ELSE 0 END) AS clear_cnt,
       SUM(CASE WHEN fi.element_mark = 'confusing' THEN 1 ELSE 0 END) AS confusing_cnt,
       SUM(CASE WHEN fi.element_mark = 'missing_needed' THEN 1 ELSE 0 END) AS missing_needed_cnt,
       SUM(CASE WHEN fi.element_mark = 'unwanted' THEN 1 ELSE 0 END) AS unwanted_cnt,
       SUM(CASE WHEN fi.status = 'open' THEN 1 ELSE 0 END) AS open_cnt
     FROM feedback_items fi
     ${scopeWhere}`,
    scopeParams
  );

  const counts: FeedbackCounts = {
    total: Number(countRow?.total ?? 0),
    clear: Number(countRow?.clear_cnt ?? 0),
    confusing: Number(countRow?.confusing_cnt ?? 0),
    missing_needed: Number(countRow?.missing_needed_cnt ?? 0),
    unwanted: Number(countRow?.unwanted_cnt ?? 0),
    open: Number(countRow?.open_cnt ?? 0),
  };

  const clauses = [...scopeClauses];
  const params = [...scopeParams];

  if (filters.mark) {
    clauses.push("fi.element_mark = ?");
    params.push(filters.mark);
  }
  if (filters.status) {
    clauses.push("fi.status = ?");
    params.push(filters.status);
  }
  if (filters.route && filters.route.trim()) {
    const cleanRoute = sanitizeRoute(filters.route);
    const escaped = escapeLike(cleanRoute);
    clauses.push("(fi.route = ? OR fi.route LIKE ? ESCAPE '\\')");
    params.push(cleanRoute, `${escaped}%`);
  }
  if (filters.q && filters.q.trim()) {
    const escaped = `%${escapeLike(filters.q.trim().slice(0, 120))}%`;
    clauses.push(
      `(LOWER(fi.note) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(COALESCE(fi.element_label, '')) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(COALESCE(fi.element_selector, '')) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(COALESCE(fi.feature_key, '')) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(fi.route) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(COALESCE(fi.owner_note, '')) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(COALESCE(u.display_name, '')) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(COALESCE(u.email, '')) LIKE LOWER(?) ESCAPE '\\')`
    );
    params.push(
      escaped,
      escaped,
      escaped,
      escaped,
      escaped,
      escaped,
      escaped,
      escaped
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = await db.query<RawFeedbackItemRow>(
    `${ITEM_SELECT_SQL} ${whereSql} ORDER BY fi.created_at DESC`,
    params
  );

  return {
    items: rows.map(mapFeedbackItemRow),
    counts,
  };
}

export async function updateFeedbackItem(
  id: string,
  patch: UpdateFeedbackItemInput,
  access: { isOwner: boolean; isAuthor: boolean }
): Promise<FeedbackItemRecord> {
  const existing = await getFeedbackItemById(id);
  if (!existing) {
    throw new FeedbackNotFoundError();
  }

  const wantsOwnerFields =
    patch.status !== undefined || patch.ownerNote !== undefined;
  const wantsAuthorFields =
    patch.elementMark !== undefined ||
    patch.note !== undefined ||
    patch.severity !== undefined;

  if (wantsOwnerFields && !access.isOwner) {
    throw new FeedbackForbiddenError("Only the workspace owner can triage feedback status or owner notes.");
  }
  if (wantsAuthorFields && !access.isAuthor) {
    throw new FeedbackForbiddenError("Only the feedback author can edit mark, note, or severity.");
  }
  if (!access.isOwner && !access.isAuthor) {
    throw new FeedbackForbiddenError();
  }

  const setClauses: string[] = [];
  const params: unknown[] = [];

  if (patch.status !== undefined) {
    if (!isFeedbackStatus(patch.status)) {
      throw new FeedbackValidationError(
        "status must be one of: open, triaged, prompted, resolved, dismissed."
      );
    }
    setClauses.push("status = ?");
    params.push(patch.status);
  }

  if (patch.ownerNote !== undefined) {
    const cleanOwnerNote =
      patch.ownerNote === null
        ? null
        : sanitizeText(patch.ownerNote, MAX_OWNER_NOTE_LEN) || null;
    setClauses.push("owner_note = ?");
    params.push(cleanOwnerNote);
  }

  if (patch.elementMark !== undefined) {
    if (!isFeedbackMark(patch.elementMark)) {
      throw new FeedbackValidationError(
        "elementMark must be one of: clear, confusing, missing_needed, unwanted."
      );
    }
    setClauses.push("element_mark = ?");
    params.push(patch.elementMark);
  }

  if (patch.note !== undefined) {
    setClauses.push("note = ?");
    params.push(sanitizeText(patch.note, MAX_NOTE_LEN));
  }

  if (patch.severity !== undefined) {
    if (!isFeedbackSeverity(patch.severity)) {
      throw new FeedbackValidationError(
        "severity must be one of: low, medium, high."
      );
    }
    setClauses.push("severity = ?");
    params.push(patch.severity);
  }

  if (setClauses.length === 0) {
    return existing;
  }

  setClauses.push("updated_at = ?");
  params.push(nowIso());
  params.push(id);

  const db = await getDbClient();
  await db.execute(
    `UPDATE feedback_items SET ${setClauses.join(", ")} WHERE id = ?`,
    params
  );

  const updated = await getFeedbackItemById(id);
  if (!updated) {
    throw new FeedbackNotFoundError();
  }
  return updated;
}

export async function deleteFeedbackItem(id: string): Promise<boolean> {
  const db = await getDbClient();
  const res = await db.execute("DELETE FROM feedback_items WHERE id = ?", [id]);
  return res.changes > 0;
}

export async function getFeedbackItemsByIds(
  ids: string[]
): Promise<FeedbackItemRecord[]> {
  const cleanIds = ids
    .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    .map((id) => id.trim());
  if (cleanIds.length === 0) return [];
  const placeholders = cleanIds.map(() => "?").join(", ");
  const db = await getDbClient();
  const rows = await db.query<RawFeedbackItemRow>(
    `${ITEM_SELECT_SQL} WHERE fi.id IN (${placeholders}) ORDER BY fi.created_at DESC`,
    cleanIds
  );
  return rows.map(mapFeedbackItemRow);
}

export async function listFeedbackPrompts(): Promise<FeedbackPromptRecord[]> {
  const db = await getDbClient();
  const rows = await db.query<RawFeedbackPromptRow>(
    `SELECT id, owner_user_id, title, model_used, feedback_item_ids_json,
            prompt_markdown, summary, created_at
     FROM feedback_prompts
     ORDER BY created_at DESC`
  );
  return rows.map(mapFeedbackPromptRow);
}

export async function saveFeedbackPrompt(input: {
  ownerUserId: string;
  title: string;
  modelUsed: string;
  feedbackItemIds: string[];
  promptMarkdown: string;
  summary: string;
  markAsPrompted?: boolean;
}): Promise<{ prompt: FeedbackPromptRecord; updatedCount: number }> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  const cleanIds = [...new Set(input.feedbackItemIds.filter(Boolean))];
  const idsJson = JSON.stringify(cleanIds);

  return db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO feedback_prompts (
         id, owner_user_id, title, model_used, feedback_item_ids_json,
         prompt_markdown, summary, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.ownerUserId,
        sanitizeText(input.title, 200) || "Beta Feedback Remediation Prompt",
        sanitizeText(input.modelUsed, 80) || "gemini-helium",
        idsJson,
        input.promptMarkdown.trim(),
        sanitizeText(input.summary, 600),
        ts,
      ]
    );

    let updatedCount = 0;
    if (input.markAsPrompted && cleanIds.length > 0) {
      const placeholders = cleanIds.map(() => "?").join(", ");
      const res = await tx.execute(
        `UPDATE feedback_items
         SET status = 'prompted', updated_at = ?
         WHERE id IN (${placeholders}) AND status IN ('open', 'triaged')`,
        [ts, ...cleanIds]
      );
      updatedCount = Number(res.changes ?? 0);
    }

    const row = await tx.queryOne<RawFeedbackPromptRow>(
      `SELECT id, owner_user_id, title, model_used, feedback_item_ids_json,
              prompt_markdown, summary, created_at
       FROM feedback_prompts
       WHERE id = ?
       LIMIT 1`,
      [id]
    );
    if (!row) {
      throw new Error("Failed to read newly saved feedback prompt.");
    }

    return { prompt: mapFeedbackPromptRow(row), updatedCount };
  });
}

export async function selectFeedbackItemsForPrompt(options: {
  itemIds?: string[];
  statusFilter?: string;
}): Promise<FeedbackItemRecord[]> {
  if (Array.isArray(options.itemIds) && options.itemIds.length > 0) {
    return getFeedbackItemsByIds(options.itemIds);
  }

  const rawStatus = (options.statusFilter || "").trim().toLowerCase();
  if (rawStatus === "all") {
    return (await listFeedbackItems({})).items;
  }

  if (isFeedbackStatus(rawStatus)) {
    return (await listFeedbackItems({ status: rawStatus as FeedbackItemStatus }))
      .items;
  }

  // Default: include actionable items ('open' and 'triaged')
  const db = await getDbClient();
  const rows = await db.query<RawFeedbackItemRow>(
    `${ITEM_SELECT_SQL} WHERE fi.status IN ('open', 'triaged') ORDER BY fi.created_at DESC`
  );
  return rows.map(mapFeedbackItemRow);
}

export type { FeedbackMark, FeedbackItemStatus };
