export const ERROR_SOURCES = [
  "api_error",
  "ai_fallback",
  "runtime_error",
  "unhandled_rejection",
  "ui_error",
] as const;
export type ErrorLogSource = (typeof ERROR_SOURCES)[number];

export const ERROR_STATUSES = [
  "open",
  "acknowledged",
  "resolved",
  "ignored",
] as const;
export type ErrorLogStatus = (typeof ERROR_STATUSES)[number];

export interface ErrorLogRecord {
  id: string;
  user_id: string;
  reporter_name: string;
  reporter_email: string;
  source: ErrorLogSource;
  status_code: number | null;
  http_method: string | null;
  endpoint: string | null;
  route: string;
  feature: string | null;
  message: string;
  detail_json: string;
  detail: Record<string, unknown>;
  fingerprint: string;
  occurrence_count: number;
  status: ErrorLogStatus;
  owner_note: string | null;
  first_seen_at: string;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

export interface ErrorLogCounts {
  total: number;
  open: number;
  totalOccurrences: number;
  apiError: number;
  aiFallback: number;
  runtimeError: number;
  uiError: number;
}

export interface CreateErrorLogInput {
  source: ErrorLogSource;
  statusCode?: number | null;
  httpMethod?: string | null;
  endpoint?: string | null;
  route?: string | null;
  feature?: string | null;
  message: string;
  detail?: unknown;
}

export interface UpdateErrorLogInput {
  status?: ErrorLogStatus;
  ownerNote?: string | null;
}

export interface ErrorLogFilters {
  source?: ErrorLogSource | null;
  status?: ErrorLogStatus | null;
  route?: string | null;
  q?: string | null;
}

export function isErrorLogSource(value: unknown): value is ErrorLogSource {
  return (
    typeof value === "string" &&
    (ERROR_SOURCES as readonly string[]).includes(value)
  );
}

export function isErrorLogStatus(value: unknown): value is ErrorLogStatus {
  return (
    typeof value === "string" &&
    (ERROR_STATUSES as readonly string[]).includes(value)
  );
}
