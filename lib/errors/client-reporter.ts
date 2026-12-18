import type { ErrorLogSource } from "@/lib/errors/types";

export interface ReportClientErrorPayload {
  source: ErrorLogSource;
  statusCode?: number | null;
  httpMethod?: string | null;
  endpoint?: string | null;
  route?: string | null;
  feature?: string | null;
  message: string;
  detail?: Record<string, unknown>;
}

const RECENT_ERROR_SIGNATURES = new Map<string, number>();
const DEDUPE_WINDOW_MS = 3000;

export function shouldSkipClientErrorDuplicate(sig: string): boolean {
  const now = Date.now();
  const prev = RECENT_ERROR_SIGNATURES.get(sig);
  if (prev && now - prev < DEDUPE_WINDOW_MS) {
    return true;
  }
  RECENT_ERROR_SIGNATURES.set(sig, now);
  if (RECENT_ERROR_SIGNATURES.size > 80) {
    const oldestKey = RECENT_ERROR_SIGNATURES.keys().next().value;
    if (oldestKey) RECENT_ERROR_SIGNATURES.delete(oldestKey);
  }
  return false;
}

export function reportClientError(payload: ReportClientErrorPayload): void {
  if (typeof window === "undefined") return;
  const trimmedMsg = (payload.message || "").trim();
  if (!trimmedMsg) return;

  const sig = `${payload.source}|${payload.statusCode ?? ""}|${
    payload.endpoint ?? ""
  }|${trimmedMsg.slice(0, 140)}`;
  if (shouldSkipClientErrorDuplicate(sig)) {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<ReportClientErrorPayload>("study-studio:report-error", {
      detail: payload,
    })
  );
}
