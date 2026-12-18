export const FEEDBACK_MARKS = [
  "clear",
  "confusing",
  "missing_needed",
  "unwanted",
] as const;
export type FeedbackMark = (typeof FEEDBACK_MARKS)[number];

export const FEEDBACK_TARGET_KINDS = [
  "element",
  "empty_space",
  "session",
] as const;
export type FeedbackTargetKind = (typeof FEEDBACK_TARGET_KINDS)[number];

export const FEEDBACK_SEVERITIES = ["low", "medium", "high"] as const;
export type FeedbackSeverity = (typeof FEEDBACK_SEVERITIES)[number];

export const FEEDBACK_STATUSES = [
  "open",
  "triaged",
  "prompted",
  "resolved",
  "dismissed",
] as const;
export type FeedbackItemStatus = (typeof FEEDBACK_STATUSES)[number];

export const GLITCH_FEATURE_KEY = "glitch_recording";

export const FEEDBACK_EVENT_TYPES = [
  "route",
  "click",
  "error",
  "api_error",
  "mark",
  "glitch",
  "state",
] as const;
export type FeedbackInteractionEventType = (typeof FEEDBACK_EVENT_TYPES)[number];

export interface FeedbackInteractionEvent {
  type: FeedbackInteractionEventType;
  label: string;
  route: string;
  ts: string;
  meta?: Record<string, string | number | boolean | null>;
}

export interface FeedbackBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FeedbackPoint {
  x: number;
  y: number;
}

export interface FeedbackViewport {
  width: number;
  height: number;
  dpr?: number;
}

export interface FeedbackItemRecord {
  id: string;
  user_id: string;
  author_name: string;
  author_email: string;
  session_id: string | null;
  route: string;
  element_mark: FeedbackMark;
  target_kind: FeedbackTargetKind;
  element_label: string | null;
  element_selector: string | null;
  element_tag: string | null;
  feature_key: string | null;
  bbox_json: string | null;
  point_json: string | null;
  note: string;
  severity: FeedbackSeverity;
  viewport_json: string | null;
  recent_events_json: string;
  status: FeedbackItemStatus;
  owner_note: string | null;
  created_at: string;
  updated_at: string;
  bbox: FeedbackBBox | null;
  point: FeedbackPoint | null;
  viewport: FeedbackViewport | null;
  recent_events: FeedbackInteractionEvent[];
}

export interface FeedbackPromptRecord {
  id: string;
  owner_user_id: string;
  title: string;
  model_used: string;
  feedback_item_ids: string[];
  feedback_item_ids_json: string;
  prompt_markdown: string;
  summary: string;
  created_at: string;
}

export interface FeedbackCounts {
  total: number;
  clear: number;
  confusing: number;
  missing_needed: number;
  unwanted: number;
  open: number;
}

export interface CreateFeedbackItemInput {
  route: string;
  elementMark: FeedbackMark;
  targetKind?: FeedbackTargetKind;
  elementLabel?: string | null;
  elementSelector?: string | null;
  elementTag?: string | null;
  featureKey?: string | null;
  bboxJson?: string | FeedbackBBox | null;
  pointJson?: string | FeedbackPoint | null;
  note?: string;
  severity?: FeedbackSeverity;
  viewportJson?: string | FeedbackViewport | null;
  sessionId?: string | null;
  recentEvents?: FeedbackInteractionEvent[];
}

export interface UpdateFeedbackItemInput {
  status?: FeedbackItemStatus;
  ownerNote?: string | null;
  elementMark?: FeedbackMark;
  note?: string;
  severity?: FeedbackSeverity;
}

export interface UpsertFeedbackSessionInput {
  id?: string | null;
  currentRoute: string;
  userAgent?: string | null;
  viewportJson?: string | FeedbackViewport | null;
  events: unknown[];
}

export interface FeedbackQueryFilters {
  userId?: string | null;
  mark?: FeedbackMark | null;
  status?: FeedbackItemStatus | null;
  route?: string | null;
  q?: string | null;
}

export interface GenerateFeedbackPromptInput {
  itemIds?: string[];
  statusFilter?: string;
  focusNote?: string;
  markAsPrompted?: boolean;
}

export function isFeedbackMark(value: unknown): value is FeedbackMark {
  return (
    typeof value === "string" &&
    (FEEDBACK_MARKS as readonly string[]).includes(value)
  );
}

export function isFeedbackTargetKind(
  value: unknown
): value is FeedbackTargetKind {
  return (
    typeof value === "string" &&
    (FEEDBACK_TARGET_KINDS as readonly string[]).includes(value)
  );
}

export function isFeedbackSeverity(value: unknown): value is FeedbackSeverity {
  return (
    typeof value === "string" &&
    (FEEDBACK_SEVERITIES as readonly string[]).includes(value)
  );
}

export function isFeedbackStatus(value: unknown): value is FeedbackItemStatus {
  return (
    typeof value === "string" &&
    (FEEDBACK_STATUSES as readonly string[]).includes(value)
  );
}

export function isFeedbackEventType(
  value: unknown
): value is FeedbackInteractionEventType {
  return (
    typeof value === "string" &&
    (FEEDBACK_EVENT_TYPES as readonly string[]).includes(value)
  );
}
