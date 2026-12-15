import fs from "node:fs";
import path from "node:path";
import { getDb, newId, nowIso, UPLOAD_DIR } from "@/lib/db";
import type {
  NotebookLink,
  NotebookSourceEntityType,
  NotebookSourceLink,
  NotebookSourceSyncStatus,
  NotebookSyncStatus,
  NotebookSyncSummary,
} from "@/types/study-studio-v5";

export const NOTEBOOK_API_BASE = "https://notebook.googleapis.com/v1";
export const NOTEBOOK_UPLOAD_BASE = "https://notebook.googleapis.com/upload/v1";
export const NOTEBOOK_OAUTH_SCOPE =
  "https://www.googleapis.com/auth/notebook https://www.googleapis.com/auth/userinfo.email";

// Official limits: 1 MB / 500,000 words inline text; 200 MiB binary upload.
// Keep a safety margin for inline text so UTF-8 headers & metadata never trip 1 MB.
export const HARD_NOTEBOOK_TEXT_BYTES = 1024 * 1024;
export const HARD_NOTEBOOK_TEXT_WORDS = 500_000;
export const MAX_NOTEBOOK_TEXT_BYTES = 900 * 1024;
export const MAX_NOTEBOOK_TEXT_WORDS = 480_000;
export const MAX_NOTEBOOK_BINARY_BYTES = 200 * 1024 * 1024;

// Official quotas: 20 uploads/min & 60 requests/min.
export const MAX_REQUESTS_PER_MINUTE = 60;
export const MAX_UPLOADS_PER_MINUTE = 20;
export const MIN_REQUEST_INTERVAL_MS = 150;
export const MIN_UPLOAD_INTERVAL_MS = 350;

export type NotebookApiErrorCode =
  | "WORKSPACE_ACCOUNT_REQUIRED"
  | "MISSING_PROJECT_ID"
  | "AUTH_EXPIRED"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "API_ERROR";

export class NotebookApiError extends Error {
  readonly code: NotebookApiErrorCode;
  readonly status: number;
  readonly details?: string;

  constructor(
    code: NotebookApiErrorCode,
    message: string,
    status = 500,
    details?: string
  ) {
    super(message);
    this.name = "NotebookApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function toNotebookHttpStatus(err: NotebookApiError): number {
  switch (err.code) {
    case "MISSING_PROJECT_ID":
      return 400;
    case "AUTH_EXPIRED":
      return 401;
    case "WORKSPACE_ACCOUNT_REQUIRED":
      return 403;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "RATE_LIMITED":
      return 429;
    default:
      return err.status >= 400 && err.status < 600 ? err.status : 502;
  }
}

interface GoogleErrorPayload {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: unknown[];
  };
}

function extractErrorDetailText(bodyText: string): {
  summary: string;
  rawSearchable: string;
} {
  const trimmed = (bodyText || "").trim();
  if (!trimmed) {
    return { summary: "", rawSearchable: "" };
  }
  try {
    const parsed = JSON.parse(trimmed) as GoogleErrorPayload;
    const msg = parsed?.error?.message?.trim() || "";
    const statusText = parsed?.error?.status?.trim() || "";
    const serializedDetails = parsed?.error?.details
      ? JSON.stringify(parsed.error.details)
      : "";
    const summary = [msg, statusText].filter(Boolean).join(" — ") || trimmed;
    const rawSearchable = `${summary} ${serializedDetails} ${trimmed}`;
    return { summary, rawSearchable };
  } catch {
    return { summary: trimmed, rawSearchable: trimmed };
  }
}

export function parseNotebookApiError(
  status: number,
  bodyText: string
): NotebookApiError {
  const { summary, rawSearchable } = extractErrorDetailText(bodyText);

  if (
    /WORKSPACE_ACCOUNT_NOT_SUPPORTED|Account not found|consumer\s+account|personal.*gmail|gmail\.com.*not\s+supported/i.test(
      rawSearchable
    )
  ) {
    return new NotebookApiError(
      "WORKSPACE_ACCOUNT_REQUIRED",
      "This Google account is not eligible for the Gemini Notebook API (WORKSPACE_ACCOUNT_NOT_SUPPORTED / Account not found). Personal @gmail.com accounts are rejected unless enrolled in an eligible Google Workspace or Cloud-enabled account. Local Study Studio remains 100% functional.",
      403,
      summary || undefined
    );
  }

  if (
    status === 401 ||
    /UNAUTHENTICATED|invalid[_\s-]?token|invalid credentials|auth/i.test(
      summary
    )
  ) {
    return new NotebookApiError(
      "AUTH_EXPIRED",
      "Your Google OAuth session expired or lacks the Notebook scope. Please sign in again with Google Workspace.",
      401,
      summary || undefined
    );
  }

  if (
    status === 429 ||
    /RESOURCE_EXHAUSTED|RATE_LIMIT_EXCEEDED|too many requests|quota exceeded/i.test(
      rawSearchable
    )
  ) {
    return new NotebookApiError(
      "RATE_LIMITED",
      "Gemini Notebook API rate limit reached (20 uploads/min or 60 requests/min). Please wait a moment and try again.",
      429,
      summary || undefined
    );
  }

  if (
    status === 413 ||
    /PAYLOAD_TOO_LARGE|exceeds.*limit|too large|500,?000\s*words|200\s*mib/i.test(
      rawSearchable
    )
  ) {
    return new NotebookApiError(
      "PAYLOAD_TOO_LARGE",
      "Source payload exceeds Gemini Notebook API limits (1 MB / 500,000 words for inline text, or 200 MiB for binary uploads).",
      413,
      summary || undefined
    );
  }

  if (
    /x-goog-user-project|CONSUMER_INVALID|project\s+(not\s+found|is\s+invalid|required)/i.test(
      rawSearchable
    )
  ) {
    return new NotebookApiError(
      "MISSING_PROJECT_ID",
      "Google Cloud Project ID is missing or invalid for x-goog-user-project. Update your Google Cloud Project ID in Settings.",
      400,
      summary || undefined
    );
  }

  if (status === 403) {
    if (/SERVICE_DISABLED|has not been used in project|is disabled/i.test(rawSearchable)) {
      return new NotebookApiError(
        "API_ERROR",
        "The Gemini Notebook API (notebook.googleapis.com) is not enabled on this Google Cloud project, or your account lacks access.",
        403,
        summary || undefined
      );
    }
    return new NotebookApiError(
      "API_ERROR",
      summary
        ? `Google Notebook API rejected the request (403): ${summary}. Ensure notebook.googleapis.com is enabled and you are signed in with a Google Workspace account.`
        : "Google Notebook API rejected the request (403). Ensure notebook.googleapis.com is enabled and you are signed in with a Google Workspace account.",
      403,
      summary || undefined
    );
  }

  return new NotebookApiError(
    "API_ERROR",
    summary
      ? `Gemini Notebook API error (${status}): ${summary}`
      : `Gemini Notebook API request failed with HTTP ${status}.`,
    status,
    summary || undefined
  );
}

export function buildNotebookHeaders(
  accessToken: string,
  projectId: string,
  extra?: Record<string, string>
): Record<string, string> {
  const cleanToken = (accessToken || "").trim().replace(/^Bearer\s+/i, "");
  if (!cleanToken) {
    throw new NotebookApiError(
      "AUTH_EXPIRED",
      "Missing Google OAuth access token. Please sign in with Google Workspace first.",
      401
    );
  }

  const cleanProjectId = (projectId || "").trim();
  if (!cleanProjectId) {
    throw new NotebookApiError(
      "MISSING_PROJECT_ID",
      "Google Cloud Project ID is required (x-goog-user-project). Configure it in Settings first.",
      400
    );
  }

  return {
    Authorization: `Bearer ${cleanToken}`,
    "x-goog-user-project": cleanProjectId,
    ...(extra || {}),
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class NotebookRateLimiter {
  private requestTimestamps: number[] = [];
  private uploadTimestamps: number[] = [];
  private queue: Promise<void> = Promise.resolve();
  private readonly maxRequestsPerMinute: number;
  private readonly maxUploadsPerMinute: number;
  private readonly minRequestIntervalMs: number;
  private readonly minUploadIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts?: {
    maxRequestsPerMinute?: number;
    maxUploadsPerMinute?: number;
    minRequestIntervalMs?: number;
    minUploadIntervalMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.maxRequestsPerMinute =
      opts?.maxRequestsPerMinute ?? MAX_REQUESTS_PER_MINUTE;
    this.maxUploadsPerMinute =
      opts?.maxUploadsPerMinute ?? MAX_UPLOADS_PER_MINUTE;
    this.minRequestIntervalMs =
      opts?.minRequestIntervalMs ?? MIN_REQUEST_INTERVAL_MS;
    this.minUploadIntervalMs =
      opts?.minUploadIntervalMs ?? MIN_UPLOAD_INTERVAL_MS;
    this.now = opts?.now ?? (() => Date.now());
    this.sleep = opts?.sleep ?? defaultSleep;
  }

  async schedule<T>(isUpload: boolean, fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      await this.waitForSlot(isUpload);
      return fn();
    });
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async waitForSlot(isUpload: boolean): Promise<void> {
    while (true) {
      const now = this.now();
      const windowStart = now - 60_000;
      this.requestTimestamps = this.requestTimestamps.filter(
        (ts) => ts > windowStart
      );
      this.uploadTimestamps = this.uploadTimestamps.filter(
        (ts) => ts > windowStart
      );

      let waitMs = 0;

      const lastReq =
        this.requestTimestamps[this.requestTimestamps.length - 1];
      if (lastReq !== undefined) {
        waitMs = Math.max(waitMs, lastReq + this.minRequestIntervalMs - now);
      }
      if (this.requestTimestamps.length >= this.maxRequestsPerMinute) {
        waitMs = Math.max(
          waitMs,
          this.requestTimestamps[0] + 60_000 - now + 5
        );
      }

      if (isUpload) {
        const lastUpload =
          this.uploadTimestamps[this.uploadTimestamps.length - 1];
        if (lastUpload !== undefined) {
          waitMs = Math.max(
            waitMs,
            lastUpload + this.minUploadIntervalMs - now
          );
        }
        if (this.uploadTimestamps.length >= this.maxUploadsPerMinute) {
          waitMs = Math.max(
            waitMs,
            this.uploadTimestamps[0] + 60_000 - now + 5
          );
        }
      }

      if (waitMs <= 0) {
        const stamp = this.now();
        this.requestTimestamps.push(stamp);
        if (isUpload) {
          this.uploadTimestamps.push(stamp);
        }
        return;
      }

      await this.sleep(waitMs);
    }
  }
}

const sharedRateLimiter = new NotebookRateLimiter();

export interface NotebookClientOptions {
  accessToken: string;
  projectId: string;
  fetchImpl?: typeof fetch;
  rateLimiter?: NotebookRateLimiter;
  skipRateLimit?: boolean;
}

export interface RemoteNotebook {
  name: string;
  notebookId: string;
  title: string;
  createTime?: string;
  updateTime?: string;
}

export interface RemoteNotebookSource {
  name: string;
  sourceId: string;
  displayName?: string;
  title?: string;
  state?: string;
  status?: string;
  mimeType?: string;
  createTime?: string;
  error?: unknown;
}

export function extractResourceId(name: string, fallback = ""): string {
  const clean = (name || "").trim();
  if (!clean) return fallback;
  const segments = clean.split("/").filter(Boolean);
  return segments[segments.length - 1] || fallback;
}

export function normalizeNotebookName(notebookNameOrId: string): string {
  const clean = (notebookNameOrId || "").trim().replace(/^\/+|\/+$/g, "");
  if (!clean) {
    throw new NotebookApiError(
      "API_ERROR",
      "Notebook resource name or ID is required.",
      400
    );
  }
  if (clean.startsWith("notebooks/")) {
    const idPart = clean.slice("notebooks/".length);
    if (!idPart || idPart.includes("/")) {
      throw new NotebookApiError(
        "API_ERROR",
        `Invalid notebook resource name: ${clean}`,
        400
      );
    }
    return `notebooks/${encodeURIComponent(decodeURIComponent(idPart))}`;
  }
  return `notebooks/${encodeURIComponent(clean)}`;
}

export function normalizeSourceName(sourceName: string): string {
  const clean = (sourceName || "").trim().replace(/^\/+|\/+$/g, "");
  const parts = clean.split("/").filter(Boolean);
  if (
    parts.length !== 4 ||
    parts[0] !== "notebooks" ||
    parts[2] !== "sources"
  ) {
    throw new NotebookApiError(
      "API_ERROR",
      `Invalid source resource name: ${clean}`,
      400
    );
  }
  return `notebooks/${encodeURIComponent(decodeURIComponent(parts[1]))}/sources/${encodeURIComponent(decodeURIComponent(parts[3]))}`;
}

function normalizeRemoteNotebook(raw: Record<string, unknown>): RemoteNotebook {
  const name = typeof raw.name === "string" ? raw.name : "";
  const notebookId =
    typeof raw.notebookId === "string" && raw.notebookId
      ? raw.notebookId
      : extractResourceId(name);
  const title =
    typeof raw.title === "string" && raw.title.trim()
      ? raw.title.trim()
      : notebookId || "Untitled Notebook";
  return {
    name: name || (notebookId ? `notebooks/${notebookId}` : ""),
    notebookId,
    title,
    createTime: typeof raw.createTime === "string" ? raw.createTime : undefined,
    updateTime: typeof raw.updateTime === "string" ? raw.updateTime : undefined,
  };
}

function normalizeRemoteSource(
  raw: Record<string, unknown>
): RemoteNotebookSource {
  const name = typeof raw.name === "string" ? raw.name : "";
  const sourceId =
    typeof raw.sourceId === "string" && raw.sourceId
      ? raw.sourceId
      : extractResourceId(name);
  return {
    name: name || (sourceId ? `sources/${sourceId}` : ""),
    sourceId,
    displayName:
      typeof raw.displayName === "string" ? raw.displayName : undefined,
    title: typeof raw.title === "string" ? raw.title : undefined,
    state: typeof raw.state === "string" ? raw.state : undefined,
    status: typeof raw.status === "string" ? raw.status : undefined,
    mimeType: typeof raw.mimeType === "string" ? raw.mimeType : undefined,
    createTime: typeof raw.createTime === "string" ? raw.createTime : undefined,
    error: raw.error,
  };
}

export function mapRemoteSourceState(
  remote: Partial<RemoteNotebookSource>,
  defaultStatus: NotebookSourceSyncStatus = "processing"
): NotebookSourceSyncStatus {
  if (remote.error) return "failed";
  const rawState = `${remote.state || ""} ${remote.status || ""}`
    .trim()
    .toUpperCase();
  if (!rawState) return defaultStatus;
  if (/FAIL|ERROR|INVALID|REJECT/.test(rawState)) return "failed";
  if (/READY|ACTIVE|COMPLETE|SUCCEEDED|DONE|INGESTED/.test(rawState)) {
    return "ready";
  }
  if (/PROCESS|INDEX|RUN|PROGRESS/.test(rawState)) return "processing";
  if (/PEND|QUEUE|WAIT/.test(rawState)) return "pending";
  return defaultStatus;
}

async function executeNotebookFetch<T>(
  opts: NotebookClientOptions,
  url: string,
  init: RequestInit,
  isUpload = false
): Promise<T> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const doFetch = async () => {
    const res = await fetchFn(url, init);
    const text = await res.text();
    if (!res.ok) {
      throw parseNotebookApiError(res.status, text);
    }
    if (!text.trim()) {
      return {} as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new NotebookApiError(
        "API_ERROR",
        `Unexpected non-JSON response from Gemini Notebook API (${res.status}).`,
        502,
        text.slice(0, 300)
      );
    }
  };

  if (opts.skipRateLimit) {
    return doFetch();
  }
  const limiter = opts.rateLimiter ?? sharedRateLimiter;
  return limiter.schedule(isUpload, doFetch);
}

export async function listNotebooks(
  opts: NotebookClientOptions & { pageSize?: number; pageToken?: string }
): Promise<{ notebooks: RemoteNotebook[]; nextPageToken?: string }> {
  const headers = buildNotebookHeaders(opts.accessToken, opts.projectId);
  const url = new URL(`${NOTEBOOK_API_BASE}/notebooks`);
  if (opts.pageSize && opts.pageSize > 0) {
    url.searchParams.set("pageSize", String(Math.floor(opts.pageSize)));
  }
  if (opts.pageToken) {
    url.searchParams.set("pageToken", opts.pageToken);
  }
  const data = await executeNotebookFetch<{
    notebooks?: Record<string, unknown>[];
    nextPageToken?: string;
  }>(opts, url.toString(), { method: "GET", headers });

  return {
    notebooks: Array.isArray(data.notebooks)
      ? data.notebooks.map(normalizeRemoteNotebook)
      : [],
    nextPageToken: data.nextPageToken,
  };
}

export async function createNotebook(
  opts: NotebookClientOptions & { title: string }
): Promise<RemoteNotebook> {
  const title = (opts.title || "").trim() || "Study Studio Notebook";
  const headers = buildNotebookHeaders(opts.accessToken, opts.projectId, {
    "Content-Type": "application/json",
  });
  const data = await executeNotebookFetch<Record<string, unknown>>(
    opts,
    `${NOTEBOOK_API_BASE}/notebooks`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ title }),
    }
  );
  return normalizeRemoteNotebook(data);
}

export async function getNotebook(
  opts: NotebookClientOptions & { notebookName: string }
): Promise<RemoteNotebook> {
  const headers = buildNotebookHeaders(opts.accessToken, opts.projectId);
  const normalized = normalizeNotebookName(opts.notebookName);
  const data = await executeNotebookFetch<Record<string, unknown>>(
    opts,
    `${NOTEBOOK_API_BASE}/${normalized}`,
    {
      method: "GET",
      headers,
    }
  );
  return normalizeRemoteNotebook(data);
}

export async function createUrlSource(
  opts: NotebookClientOptions & {
    notebookName: string;
    displayName: string;
    url: string;
  }
): Promise<RemoteNotebookSource> {
  const headers = buildNotebookHeaders(opts.accessToken, opts.projectId, {
    "Content-Type": "application/json",
  });
  const normalized = normalizeNotebookName(opts.notebookName);
  const data = await executeNotebookFetch<Record<string, unknown>>(
    opts,
    `${NOTEBOOK_API_BASE}/${normalized}/sources`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        displayName: (opts.displayName || "Web Source").trim().slice(0, 200),
        webContent: { url: opts.url.trim() },
      }),
    },
    true
  );
  return normalizeRemoteSource(data);
}

export function countWords(text: string): number {
  const trimmed = (text || "").trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function clampMarkdownForNotebook(
  markdown: string,
  maxBytes = MAX_NOTEBOOK_TEXT_BYTES,
  maxWords = MAX_NOTEBOOK_TEXT_WORDS
): {
  content: string;
  truncated: boolean;
  byteLength: number;
  wordCount: number;
} {
  let content = (markdown || "").replace(/\r\n/g, "\n").trim();
  if (!content) {
    return { content: "", truncated: false, byteLength: 0, wordCount: 0 };
  }

  let truncated = false;
  const suffix = "\n\n[Truncated to fit Gemini Notebook API 1 MB / 500k word source limit]";
  const suffixBytes = Buffer.byteLength(suffix, "utf8");

  const words = content.split(/\s+/);
  if (words.length > maxWords) {
    const keepWords = Math.max(1, maxWords - 20);
    content = `${words.slice(0, keepWords).join(" ")}${suffix}`;
    truncated = true;
  }

  if (Buffer.byteLength(content, "utf8") > maxBytes) {
    const targetBodyBytes = Math.max(256, maxBytes - suffixBytes);
    let low = 0;
    let high = content.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const slice = content.slice(0, mid);
      if (Buffer.byteLength(slice, "utf8") <= targetBodyBytes) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    // Avoid splitting a UTF-16 surrogate pair
    if (low > 0 && low < content.length) {
      const prevCode = content.charCodeAt(low - 1);
      if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
        low -= 1;
      }
    }
    content = `${content.slice(0, low).trimEnd()}${suffix}`;
    truncated = true;
  }

  return {
    content,
    truncated,
    byteLength: Buffer.byteLength(content, "utf8"),
    wordCount: countWords(content),
  };
}

export async function createTextSource(
  opts: NotebookClientOptions & {
    notebookName: string;
    displayName: string;
    content: string;
    mimeType?: string;
  }
): Promise<RemoteNotebookSource> {
  const content = (opts.content || "").trim();
  if (!content) {
    throw new NotebookApiError(
      "API_ERROR",
      "Cannot create a Notebook text source with empty content.",
      400
    );
  }
  const byteLength = Buffer.byteLength(content, "utf8");
  const words = countWords(content);
  if (
    byteLength > HARD_NOTEBOOK_TEXT_BYTES ||
    words > HARD_NOTEBOOK_TEXT_WORDS
  ) {
    throw new NotebookApiError(
      "PAYLOAD_TOO_LARGE",
      "Inline Markdown exceeds the 1 MB / 500,000 word Gemini Notebook limit.",
      413
    );
  }

  const headers = buildNotebookHeaders(opts.accessToken, opts.projectId, {
    "Content-Type": "application/json",
  });
  const normalized = normalizeNotebookName(opts.notebookName);
  const data = await executeNotebookFetch<Record<string, unknown>>(
    opts,
    `${NOTEBOOK_API_BASE}/${normalized}/sources`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        displayName: (opts.displayName || "Study Source").trim().slice(0, 200),
        mimeType: opts.mimeType || "text/markdown",
        textContent: { content },
      }),
    },
    true
  );
  return normalizeRemoteSource(data);
}

function sanitizeUploadFileNameHeader(name: string): string {
  const base = path.basename((name || "").trim() || "source.bin");
  const ascii = base
    .replace(/[\r\n"]/g, "")
    .replace(/[^\x20-\x7E]/g, "_")
    .trim();
  return (ascii || "source.bin").slice(0, 180);
}

export async function uploadBinarySource(
  opts: NotebookClientOptions & {
    notebookName: string;
    fileName: string;
    contentType: string;
    bytes: Uint8Array | Buffer;
  }
): Promise<RemoteNotebookSource> {
  if (!opts.bytes || opts.bytes.byteLength <= 0) {
    throw new NotebookApiError(
      "API_ERROR",
      "Cannot upload an empty binary source.",
      400
    );
  }
  if (opts.bytes.byteLength > MAX_NOTEBOOK_BINARY_BYTES) {
    throw new NotebookApiError(
      "PAYLOAD_TOO_LARGE",
      `Binary file (${Math.round(opts.bytes.byteLength / (1024 * 1024))} MiB) exceeds the 200 MiB Gemini Notebook upload limit.`,
      413
    );
  }

  const headers = buildNotebookHeaders(opts.accessToken, opts.projectId, {
    "Content-Type": opts.contentType || "application/octet-stream",
    "X-Goog-Upload-File-Name": sanitizeUploadFileNameHeader(opts.fileName),
    "X-Goog-Upload-Protocol": "raw",
  });
  const normalized = normalizeNotebookName(opts.notebookName);
  const bodyBuffer = Uint8Array.from(opts.bytes).buffer;

  const data = await executeNotebookFetch<Record<string, unknown>>(
    opts,
    `${NOTEBOOK_UPLOAD_BASE}/${normalized}/sources:upload`,
    {
      method: "POST",
      headers,
      body: bodyBuffer,
    },
    true
  );
  return normalizeRemoteSource(data);
}

export async function listSources(
  opts: NotebookClientOptions & {
    notebookName: string;
    pageSize?: number;
    pageToken?: string;
  }
): Promise<{ sources: RemoteNotebookSource[]; nextPageToken?: string }> {
  const headers = buildNotebookHeaders(opts.accessToken, opts.projectId);
  const normalized = normalizeNotebookName(opts.notebookName);
  const url = new URL(`${NOTEBOOK_API_BASE}/${normalized}/sources`);
  if (opts.pageSize && opts.pageSize > 0) {
    url.searchParams.set("pageSize", String(Math.floor(opts.pageSize)));
  }
  if (opts.pageToken) {
    url.searchParams.set("pageToken", opts.pageToken);
  }

  const data = await executeNotebookFetch<{
    sources?: Record<string, unknown>[];
    nextPageToken?: string;
  }>(opts, url.toString(), { method: "GET", headers });

  return {
    sources: Array.isArray(data.sources)
      ? data.sources.map(normalizeRemoteSource)
      : [],
    nextPageToken: data.nextPageToken,
  };
}

export async function getSource(
  opts: NotebookClientOptions & { sourceName: string }
): Promise<RemoteNotebookSource> {
  const headers = buildNotebookHeaders(opts.accessToken, opts.projectId);
  const normalized = normalizeSourceName(opts.sourceName);
  const data = await executeNotebookFetch<Record<string, unknown>>(
    opts,
    `${NOTEBOOK_API_BASE}/${normalized}`,
    {
      method: "GET",
      headers,
    }
  );
  return normalizeRemoteSource(data);
}

// ---------------- SQLITE LINK & SOURCE SYNC HELPERS ----------------

export function getNotebookLink(subjectId: string): NotebookLink | null {
  const row = getDb()
    .prepare("SELECT * FROM notebook_links WHERE subject_id = ?")
    .get(subjectId) as NotebookLink | undefined;
  return row ?? null;
}

export function getNotebookSyncSummary(subjectId: string): NotebookSyncSummary {
  const link = getNotebookLink(subjectId);
  if (!link) {
    return {
      link: null,
      sources: [],
      counts: { total: 0, ready: 0, processing: 0, pending: 0, failed: 0 },
    };
  }

  const sources = getDb()
    .prepare(
      `SELECT * FROM notebook_source_links
       WHERE notebook_link_id = ?
       ORDER BY last_synced_at DESC, entity_type ASC`
    )
    .all(link.id) as NotebookSourceLink[];

  const counts = {
    total: sources.length,
    ready: 0,
    processing: 0,
    pending: 0,
    failed: 0,
  };
  for (const s of sources) {
    if (s.sync_status === "ready") counts.ready += 1;
    else if (s.sync_status === "processing") counts.processing += 1;
    else if (s.sync_status === "failed") counts.failed += 1;
    else counts.pending += 1;
  }

  return { link, sources, counts };
}

export function saveNotebookLink(input: {
  subjectId: string;
  notebookName: string;
  notebookId?: string;
  notebookTitle: string;
  googleProjectId: string;
  syncStatus?: NotebookSyncStatus;
  lastError?: string | null;
  lastSyncedAt?: string | null;
}): NotebookLink {
  const db = getDb();
  const ts = nowIso();
  const notebookName = normalizeNotebookName(input.notebookName);
  const cleanName = decodeURIComponent(notebookName);
  const notebookId =
    (input.notebookId || "").trim() || extractResourceId(cleanName);
  const notebookTitle =
    (input.notebookTitle || "").trim() || notebookId || "Study Notebook";
  const syncStatus: NotebookSyncStatus = input.syncStatus ?? "linked";

  const tx = db.transaction(() => {
    const existing = getNotebookLink(input.subjectId);
    if (existing) {
      const switchedNotebook = existing.notebook_name !== cleanName;
      if (switchedNotebook) {
        db.prepare(
          "DELETE FROM notebook_source_links WHERE notebook_link_id = ?"
        ).run(existing.id);
      }
      db.prepare(
        `UPDATE notebook_links
         SET notebook_name = ?,
             notebook_id = ?,
             notebook_title = ?,
             google_project_id = ?,
             last_synced_at = ?,
             sync_status = ?,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        cleanName,
        notebookId,
        notebookTitle,
        input.googleProjectId.trim(),
        switchedNotebook
          ? input.lastSyncedAt ?? null
          : input.lastSyncedAt !== undefined
            ? input.lastSyncedAt
            : existing.last_synced_at,
        syncStatus,
        input.lastError ?? null,
        ts,
        existing.id
      );
      return existing.id;
    }

    const id = newId();
    db.prepare(
      `INSERT INTO notebook_links (
         id, subject_id, notebook_name, notebook_id, notebook_title,
         google_project_id, last_synced_at, sync_status, last_error,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.subjectId,
      cleanName,
      notebookId,
      notebookTitle,
      input.googleProjectId.trim(),
      input.lastSyncedAt ?? null,
      syncStatus,
      input.lastError ?? null,
      ts,
      ts
    );
    return id;
  });

  tx();
  return getNotebookLink(input.subjectId)!;
}

export function updateNotebookLinkStatus(
  subjectId: string,
  patch: {
    syncStatus?: NotebookSyncStatus;
    lastError?: string | null;
    lastSyncedAt?: string | null;
    notebookTitle?: string;
    googleProjectId?: string;
  }
): NotebookLink | null {
  const existing = getNotebookLink(subjectId);
  if (!existing) return null;

  getDb()
    .prepare(
      `UPDATE notebook_links
       SET sync_status = ?,
           last_error = ?,
           last_synced_at = ?,
           notebook_title = ?,
           google_project_id = ?,
           updated_at = ?
       WHERE id = ?`
    )
    .run(
      patch.syncStatus ?? existing.sync_status,
      patch.lastError !== undefined ? patch.lastError : existing.last_error,
      patch.lastSyncedAt !== undefined
        ? patch.lastSyncedAt
        : existing.last_synced_at,
      patch.notebookTitle !== undefined
        ? patch.notebookTitle
        : existing.notebook_title,
      patch.googleProjectId !== undefined
        ? patch.googleProjectId
        : existing.google_project_id,
      nowIso(),
      existing.id
    );

  return getNotebookLink(subjectId);
}

export function unlinkNotebook(subjectId: string): boolean {
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM notebook_source_links WHERE subject_id = ?").run(
      subjectId
    );
    const res = db
      .prepare("DELETE FROM notebook_links WHERE subject_id = ?")
      .run(subjectId);
    return res.changes > 0;
  });
  return tx();
}

function upsertNotebookSourceLink(input: {
  subjectId: string;
  notebookLinkId: string;
  entityType: NotebookSourceEntityType;
  entityId: string;
  sourceName: string;
  sourceId: string;
  sourceTitle: string;
  syncStatus: NotebookSourceSyncStatus;
  lastError: string | null;
  lastSyncedAt: string;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO notebook_source_links (
       id, subject_id, notebook_link_id, entity_type, entity_id,
       source_name, source_id, source_title, sync_status, last_error, last_synced_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(notebook_link_id, entity_type, entity_id) DO UPDATE SET
       source_name = excluded.source_name,
       source_id = excluded.source_id,
       source_title = excluded.source_title,
       sync_status = excluded.sync_status,
       last_error = excluded.last_error,
       last_synced_at = excluded.last_synced_at`
  ).run(
    newId(),
    input.subjectId,
    input.notebookLinkId,
    input.entityType,
    input.entityId,
    input.sourceName,
    input.sourceId,
    input.sourceTitle,
    input.syncStatus,
    input.lastError,
    input.lastSyncedAt
  );
}

// ---------------- SUBJECT ITEM COLLECTION & SYNC ----------------

interface MaterialRow {
  id: string;
  title: string;
  source_type: string;
  file_name: string | null;
  original_ref: string | null;
  raw_text: string | null;
}

interface ChunkTextRow {
  chapter_title: string;
  topic_title: string;
  content_markdown: string;
}

interface NoteRow {
  id: string;
  title: string | null;
  note_type: string;
  content_markdown: string;
  image_path: string | null;
  topic_title: string | null;
  chapter_title: string | null;
}

interface StudioArtifactRow {
  id: string;
  artifact_type: string;
  title: string;
  payload_json: string;
}

function isValidHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function resolveMimeTypeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".pdf":
      return "application/pdf";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".txt":
      return "text/plain";
    case ".md":
    case ".markdown":
      return "text/markdown";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    default:
      return "application/octet-stream";
  }
}

function resolveLocalUploadPath(
  ...candidates: (string | null | undefined)[]
): { absolutePath: string; fileName: string; size: number; mimeType: string } | null {
  const uploadRoot = path.resolve(UPLOAD_DIR);
  for (const raw of candidates) {
    const trimmed = (raw || "").trim();
    if (!trimmed || /^https?:\/\//i.test(trimmed)) continue;
    const abs = path.resolve(uploadRoot, trimmed);
    if (!abs.startsWith(uploadRoot + path.sep)) continue;
    try {
      const stat = fs.statSync(abs);
      if (stat.isFile() && stat.size > 0) {
        return {
          absolutePath: abs,
          fileName: path.basename(abs),
          size: stat.size,
          mimeType: resolveMimeTypeFromPath(abs),
        };
      }
    } catch {
      // ignore missing file
    }
  }
  return null;
}

function compileMaterialMarkdown(
  subjectId: string,
  material: MaterialRow
): string {
  const db = getDb();
  const chunks = db
    .prepare(
      `SELECT chapter_title, topic_title, content_markdown
       FROM chunks
       WHERE subject_id = ? AND (material_id = ? OR source_id = ?)
       ORDER BY order_index ASC`
    )
    .all(subjectId, material.id, material.id) as ChunkTextRow[];

  if (chunks.length > 0) {
    const sections = chunks
      .map((c) => {
        const heading = [c.chapter_title, c.topic_title]
          .filter(Boolean)
          .join(" — ");
        return heading
          ? `## ${heading}\n\n${c.content_markdown}`
          : c.content_markdown;
      })
      .filter((s) => s.trim().length > 0);
    if (sections.length > 0) {
      return `# ${material.title}\n\n${sections.join("\n\n")}`;
    }
  }

  const raw = (material.raw_text || "").trim();
  return raw ? `# ${material.title}\n\n${raw}` : "";
}

function formatStudioArtifactMarkdown(row: StudioArtifactRow): string {
  const typeLabel = row.artifact_type.replace(/_/g, " ");
  const header = `# ${row.title || "Studio Artifact"} (${typeLabel})`;
  const rawJson = (row.payload_json || "").trim();
  if (!rawJson) return "";

  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (typeof parsed === "string") {
      return parsed.trim() ? `${header}\n\n${parsed.trim()}` : "";
    }
    if (Array.isArray(parsed)) {
      const items = parsed
        .map((item, idx) =>
          typeof item === "string"
            ? `- ${item}`
            : `### Item ${idx + 1}\n\n${JSON.stringify(item, null, 2)}`
        )
        .join("\n\n");
      return items ? `${header}\n\n${items}` : "";
    }
    if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      for (const key of [
        "markdown",
        "content",
        "content_markdown",
        "summary",
        "overview",
        "script",
        "notes",
      ]) {
        const val = obj[key];
        if (typeof val === "string" && val.trim()) {
          return `${header}\n\n${val.trim()}`;
        }
      }
      if (Array.isArray(obj.cards)) {
        const cardsMd = obj.cards
          .map((c, idx) => {
            if (c && typeof c === "object") {
              const card = c as Record<string, unknown>;
              const q = card.front || card.question || card.term || "";
              const a = card.back || card.answer || card.definition || "";
              if (q || a) return `### Card ${idx + 1}\n**Prompt:** ${q}\n\n**Answer:** ${a}`;
            }
            return `### Card ${idx + 1}\n${JSON.stringify(c)}`;
          })
          .join("\n\n");
        if (cardsMd.trim()) return `${header}\n\n${cardsMd}`;
      }
      if (Array.isArray(obj.slides)) {
        const slidesMd = obj.slides
          .map((s, idx) => {
            if (s && typeof s === "object") {
              const slide = s as Record<string, unknown>;
              const title = slide.title || `Slide ${idx + 1}`;
              const bullets = Array.isArray(slide.bullets)
                ? slide.bullets.map((b) => `- ${String(b)}`).join("\n")
                : typeof slide.content === "string"
                  ? slide.content
                  : JSON.stringify(s);
              return `## ${String(title)}\n\n${bullets}`;
            }
            return `## Slide ${idx + 1}\n\n${String(s)}`;
          })
          .join("\n\n");
        if (slidesMd.trim()) return `${header}\n\n${slidesMd}`;
      }
      return `${header}\n\n\`\`\`json\n${JSON.stringify(obj, null, 2)}\n\`\`\``;
    }
  } catch {
    return `${header}\n\n${rawJson}`;
  }
  return "";
}

function collectSubjectSyncMaterials(subjectId: string): MaterialRow[] {
  const db = getDb();
  const activeMaterials = db
    .prepare(
      `SELECT
         sm.id AS id,
         sm.title AS title,
         sm.source_type AS source_type,
         sm.file_name AS file_name,
         s.original_ref AS original_ref,
         s.raw_text AS raw_text
       FROM study_materials sm
       LEFT JOIN sources s ON s.id = sm.id
       WHERE sm.subject_id = ? AND sm.is_active = 1
       ORDER BY sm.created_at ASC`
    )
    .all(subjectId) as MaterialRow[];

  const orphanSources = db
    .prepare(
      `SELECT
         s.id AS id,
         s.title AS title,
         s.source_type AS source_type,
         NULL AS file_name,
         s.original_ref AS original_ref,
         s.raw_text AS raw_text
       FROM sources s
       WHERE s.subject_id = ?
         AND NOT EXISTS (SELECT 1 FROM study_materials sm WHERE sm.id = s.id)
       ORDER BY s.created_at ASC`
    )
    .all(subjectId) as MaterialRow[];

  return [...activeMaterials, ...orphanSources];
}

export function countSyncableSubjectItems(subjectId: string): number {
  const db = getDb();
  const materials = collectSubjectSyncMaterials(subjectId);
  const notesCount = (
    db
      .prepare("SELECT COUNT(*) AS cnt FROM notes WHERE subject_id = ?")
      .get(subjectId) as { cnt: number }
  ).cnt;
  const artifactsCount = (
    db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM studio_artifacts WHERE subject_id = ?"
      )
      .get(subjectId) as { cnt: number }
  ).cnt;
  return materials.length + notesCount + artifactsCount;
}

export interface SyncSourcesResult extends NotebookSyncSummary {
  syncReport: {
    synced: number;
    skipped: number;
    failed: number;
  };
}

export async function syncSubjectSourcesToNotebook(
  opts: NotebookClientOptions & {
    subjectId: string;
    forceResync?: boolean;
  }
): Promise<SyncSourcesResult> {
  const db = getDb();
  const link = getNotebookLink(opts.subjectId);
  if (!link) {
    throw new NotebookApiError(
      "API_ERROR",
      "No Google Notebook is linked to this subject. Create or link a notebook first.",
      400
    );
  }

  // Validate headers up front before touching DB state
  buildNotebookHeaders(opts.accessToken, opts.projectId);

  updateNotebookLinkStatus(opts.subjectId, {
    syncStatus: "syncing",
    lastError: null,
    googleProjectId: opts.projectId.trim(),
  });

  const existingRows = db
    .prepare(
      `SELECT entity_type, entity_id, sync_status
       FROM notebook_source_links
       WHERE notebook_link_id = ?`
    )
    .all(link.id) as {
    entity_type: NotebookSourceEntityType;
    entity_id: string;
    sync_status: NotebookSourceSyncStatus;
  }[];

  const existingStatusMap = new Map<string, NotebookSourceSyncStatus>();
  for (const row of existingRows) {
    existingStatusMap.set(`${row.entity_type}:${row.entity_id}`, row.sync_status);
  }

  const shouldSkip = (entityType: NotebookSourceEntityType, id: string) => {
    if (opts.forceResync) return false;
    const status = existingStatusMap.get(`${entityType}:${id}`);
    return Boolean(status && status !== "failed");
  };

  type PendingUpload = {
    entityType: NotebookSourceEntityType;
    entityId: string;
    title: string;
    run: () => Promise<RemoteNotebookSource>;
  };

  const tasks: PendingUpload[] = [];
  let skipped = 0;

  // 1. Active study_materials (+ sources fallback)
  for (const mat of collectSubjectSyncMaterials(opts.subjectId)) {
    if (shouldSkip("material", mat.id)) {
      skipped += 1;
      continue;
    }

    const isUrlSource =
      (mat.source_type === "website" ||
        mat.source_type === "youtube" ||
        mat.source_type === "web_import") &&
      isValidHttpUrl(mat.original_ref);

    if (isUrlSource && mat.original_ref) {
      const targetUrl = mat.original_ref.trim();
      tasks.push({
        entityType: "material",
        entityId: mat.id,
        title: mat.title,
        run: () =>
          createUrlSource({
            ...opts,
            notebookName: link.notebook_name,
            displayName: mat.title,
            url: targetUrl,
          }),
      });
      continue;
    }

    const localFile = resolveLocalUploadPath(mat.original_ref, mat.file_name);
    if (
      localFile &&
      localFile.size <= MAX_NOTEBOOK_BINARY_BYTES &&
      (mat.source_type === "pdf" ||
        mat.source_type === "doc" ||
        mat.source_type === "image")
    ) {
      tasks.push({
        entityType: "material",
        entityId: mat.id,
        title: mat.title,
        run: () => {
          const bytes = fs.readFileSync(localFile.absolutePath);
          return uploadBinarySource({
            ...opts,
            notebookName: link.notebook_name,
            fileName: mat.file_name || localFile.fileName,
            contentType: localFile.mimeType,
            bytes,
          });
        },
      });
      continue;
    }

    const compiled = compileMaterialMarkdown(opts.subjectId, mat);
    if (!compiled.trim()) {
      skipped += 1;
      continue;
    }
    const clamped = clampMarkdownForNotebook(compiled);
    tasks.push({
      entityType: "material",
      entityId: mat.id,
      title: mat.title,
      run: () =>
        createTextSource({
          ...opts,
          notebookName: link.notebook_name,
          displayName: mat.title,
          content: clamped.content,
        }),
    });
  }

  // 2. Notes
  const notes = db
    .prepare(
      `SELECT n.id, n.title, n.note_type, n.content_markdown, n.image_path,
              c.topic_title, c.chapter_title
       FROM notes n
       LEFT JOIN chunks c ON c.id = n.chunk_id
       WHERE n.subject_id = ?
       ORDER BY n.is_pinned DESC, n.order_index ASC, n.updated_at DESC`
    )
    .all(opts.subjectId) as NoteRow[];

  for (const note of notes) {
    if (shouldSkip("note", note.id)) {
      skipped += 1;
      continue;
    }
    const displayName =
      note.title?.trim() ||
      (note.topic_title
        ? `Note: ${note.topic_title}`
        : `Study Note (${note.note_type})`);

    const bodyMd = (note.content_markdown || "").trim();
    if (bodyMd) {
      const clamped = clampMarkdownForNotebook(`# ${displayName}\n\n${bodyMd}`);
      tasks.push({
        entityType: "note",
        entityId: note.id,
        title: displayName,
        run: () =>
          createTextSource({
            ...opts,
            notebookName: link.notebook_name,
            displayName,
            content: clamped.content,
          }),
      });
      continue;
    }

    const noteImg = resolveLocalUploadPath(note.image_path);
    if (noteImg && noteImg.size <= MAX_NOTEBOOK_BINARY_BYTES) {
      tasks.push({
        entityType: "note",
        entityId: note.id,
        title: displayName,
        run: () => {
          const bytes = fs.readFileSync(noteImg.absolutePath);
          return uploadBinarySource({
            ...opts,
            notebookName: link.notebook_name,
            fileName: noteImg.fileName,
            contentType: noteImg.mimeType,
            bytes,
          });
        },
      });
      continue;
    }

    skipped += 1;
  }

  // 3. Studio artifacts
  const artifacts = db
    .prepare(
      `SELECT id, artifact_type, title, payload_json
       FROM studio_artifacts
       WHERE subject_id = ?
       ORDER BY is_pinned DESC, order_index ASC, created_at DESC`
    )
    .all(opts.subjectId) as StudioArtifactRow[];

  for (const art of artifacts) {
    if (shouldSkip("studio_artifact", art.id)) {
      skipped += 1;
      continue;
    }
    const md = formatStudioArtifactMarkdown(art);
    if (!md.trim()) {
      skipped += 1;
      continue;
    }
    const displayName = art.title?.trim() || `Studio: ${art.artifact_type}`;
    const clamped = clampMarkdownForNotebook(md);
    tasks.push({
      entityType: "studio_artifact",
      entityId: art.id,
      title: displayName,
      run: () =>
        createTextSource({
          ...opts,
          notebookName: link.notebook_name,
          displayName,
          content: clamped.content,
        }),
    });
  }

  let synced = 0;
  let failed = 0;

  for (const task of tasks) {
    const syncTs = nowIso();
    try {
      const remote = await task.run();
      upsertNotebookSourceLink({
        subjectId: opts.subjectId,
        notebookLinkId: link.id,
        entityType: task.entityType,
        entityId: task.entityId,
        sourceName: remote.name,
        sourceId: remote.sourceId,
        sourceTitle: remote.displayName || remote.title || task.title,
        syncStatus: mapRemoteSourceState(remote, "processing"),
        lastError: null,
        lastSyncedAt: syncTs,
      });
      synced += 1;
    } catch (err) {
      if (
        err instanceof NotebookApiError &&
        (err.code === "WORKSPACE_ACCOUNT_REQUIRED" ||
          err.code === "AUTH_EXPIRED" ||
          err.code === "MISSING_PROJECT_ID")
      ) {
        updateNotebookLinkStatus(opts.subjectId, {
          syncStatus: "error",
          lastError: err.message,
        });
        throw err;
      }

      const msg =
        err instanceof Error ? err.message : "Failed to sync source.";
      upsertNotebookSourceLink({
        subjectId: opts.subjectId,
        notebookLinkId: link.id,
        entityType: task.entityType,
        entityId: task.entityId,
        sourceName: "",
        sourceId: "",
        sourceTitle: task.title,
        syncStatus: "failed",
        lastError: msg,
        lastSyncedAt: syncTs,
      });
      failed += 1;
    }
  }

  const finishedTs = nowIso();
  updateNotebookLinkStatus(opts.subjectId, {
    syncStatus: failed > 0 && synced === 0 ? "error" : "linked",
    lastError:
      failed > 0 ? `${failed} source(s) failed during sync.` : null,
    lastSyncedAt: finishedTs,
  });

  return {
    ...getNotebookSyncSummary(opts.subjectId),
    syncReport: { synced, skipped, failed },
  };
}

export async function refreshNotebookSourceStatuses(
  opts: NotebookClientOptions & { subjectId: string }
): Promise<NotebookSyncSummary> {
  const link = getNotebookLink(opts.subjectId);
  if (!link) {
    throw new NotebookApiError(
      "API_ERROR",
      "No Google Notebook is linked to this subject.",
      400
    );
  }

  buildNotebookHeaders(opts.accessToken, opts.projectId);

  const remoteByName = new Map<string, RemoteNotebookSource>();
  const remoteById = new Map<string, RemoteNotebookSource>();

  let pageToken: string | undefined;
  let pages = 0;
  do {
    const page = await listSources({
      ...opts,
      notebookName: link.notebook_name,
      pageSize: 100,
      pageToken,
    });
    for (const src of page.sources) {
      if (src.name) remoteByName.set(src.name, src);
      if (src.sourceId) remoteById.set(src.sourceId, src);
    }
    pageToken = page.nextPageToken;
    pages += 1;
  } while (pageToken && pages < 5);

  const db = getDb();
  const tracked = db
    .prepare(
      `SELECT * FROM notebook_source_links
       WHERE notebook_link_id = ?`
    )
    .all(link.id) as NotebookSourceLink[];

  const ts = nowIso();
  let getSourceLookups = 0;

  for (const row of tracked) {
    if (!row.source_name && !row.source_id) continue;
    let remote =
      (row.source_name ? remoteByName.get(row.source_name) : undefined) ||
      (row.source_id ? remoteById.get(row.source_id) : undefined);

    if (
      !remote &&
      row.source_name &&
      row.sync_status !== "ready" &&
      getSourceLookups < 15
    ) {
      try {
        getSourceLookups += 1;
        remote = await getSource({
          ...opts,
          sourceName: row.source_name,
        });
      } catch (err) {
        if (
          err instanceof NotebookApiError &&
          (err.code === "WORKSPACE_ACCOUNT_REQUIRED" ||
            err.code === "AUTH_EXPIRED" ||
            err.code === "MISSING_PROJECT_ID")
        ) {
          throw err;
        }
      }
    }

    if (remote) {
      const nextStatus = mapRemoteSourceState(remote, "ready");
      db.prepare(
        `UPDATE notebook_source_links
         SET sync_status = ?,
             last_error = ?,
             source_title = COALESCE(NULLIF(?, ''), source_title),
             last_synced_at = ?
         WHERE id = ?`
      ).run(
        nextStatus,
        nextStatus === "failed" ? "Source processing failed in Notebook." : null,
        remote.displayName || remote.title || "",
        ts,
        row.id
      );
    }
  }

  updateNotebookLinkStatus(opts.subjectId, {
    syncStatus: "linked",
    lastError: null,
    lastSyncedAt: ts,
  });

  return getNotebookSyncSummary(opts.subjectId);
}

// ---------------- FORWARD-COMPATIBLE ADAPTER INTERFACE ----------------

export interface NotebookStudioCapabilities {
  queryNotebook: boolean;
  deleteSource: boolean;
  generateStudioArtifact: boolean;
}

export interface NotebookStudioAdapter {
  readonly capabilities: NotebookStudioCapabilities;
  queryNotebook?(params: {
    accessToken: string;
    projectId: string;
    notebookName: string;
    query: string;
  }): Promise<unknown>;
  deleteSource?(params: {
    accessToken: string;
    projectId: string;
    sourceName: string;
  }): Promise<void>;
  generateStudioArtifact?(params: {
    accessToken: string;
    projectId: string;
    notebookName: string;
    artifactType: string;
    prompt?: string;
  }): Promise<unknown>;
}

/**
 * Forward-compatible adapter for Gemini Notebook capabilities beyond source ingestion.
 * All capabilities remain false until notebook.googleapis.com/v1 exposes public
 * endpoints for Q&A, remote source deletion, and remote studio artifact generation.
 */
export const DEFAULT_NOTEBOOK_ADAPTER: NotebookStudioAdapter = {
  capabilities: {
    queryNotebook: false,
    deleteSource: false,
    generateStudioArtifact: false,
  },
};
