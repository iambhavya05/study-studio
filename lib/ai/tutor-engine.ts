import path from "node:path";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  createSourceWithChunks,
  getChunk,
  getProviderKeySettingName,
  getSetting,
  getSubject,
  LOCAL_GUEST_USER_ID,
  newId,
  nowIso,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  AI_PROVIDERS,
  isValidAIProvider,
  normalizeDeprecatedGeminiModel,
  type AIProviderId,
} from "@/lib/ai/models";
import { AIProviderError, MissingApiKeyError } from "@/lib/ai/provider";
import { resolveGeminiApiKey } from "@/lib/ai/quota";
import { DOMAIN_MAP, LANGUAGE_MODE_MAP } from "@/lib/domains";
import { getMediaAsset, readMediaAssetBytes } from "@/lib/media/store";
import type { Chunk, DomainCategory, LanguageMode, Source } from "@/lib/types";
import type { LanguageMode as MaterialLanguageMode } from "@/types/study-studio-v4";
import type {
  DiagnosedMistake,
  KnowledgeGap,
  KnowledgeGapSignals,
  KnowledgeGapStatus,
  StudioArtifact,
  TutorMode,
  TutorSession,
  TutorTurn,
  WhiteboardStep,
} from "@/types/study-studio-v5";

export { AIProviderError, MissingApiKeyError };

export class TutorValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "TutorValidationError";
  }
}

export class TutorNotFoundError extends Error {
  readonly status = 404;
  constructor(message: string) {
    super(message);
    this.name = "TutorNotFoundError";
  }
}

const VALID_TUTOR_MODES = new Set<TutorMode>([
  "socratic_tutor",
  "visual_solver",
  "whiteboard",
  "live_lecture",
]);

const VALID_MISTAKE_SEVERITIES = new Set<DiagnosedMistake["severity"]>([
  "minor",
  "moderate",
  "critical",
]);

const DEFAULT_MODEL_BY_PROVIDER: Record<AIProviderId, string> = Object.fromEntries(
  AI_PROVIDERS.map((p) => [p.id, p.defaultModel])
) as Record<AIProviderId, string>;

const PROVIDER_LABELS: Record<AIProviderId, string> = {
  gemini: "Gemini",
  openai: "OpenAI",
  anthropic: "Anthropic Claude",
  openai_compatible: "Local / Custom",
};

export interface TutorAiMessage {
  role: "user" | "assistant";
  text: string;
  imageBase64?: string;
  imageMimeType?: string;
  audioBase64?: string;
  audioMimeType?: string;
}

export interface TutorAiCompletionInput {
  userId?: string | null;
  systemInstruction?: string;
  messages: TutorAiMessage[];
  temperature?: number;
  maxTokens?: number;
  thinkingLevel?: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";
  geminiSchema?: Record<string, unknown>;
  jsonDescription?: string;
  forceGemini?: boolean;
}

export interface ParsedSocraticTurnResponse {
  reply_markdown: string;
  hint_level: number;
  is_correct_attempt: boolean | null;
  diagnosed_mistake: Omit<DiagnosedMistake, "recorded_at"> | null;
  follow_up_check: string | null;
}

export interface ParsedVisualSolverResponse {
  title: string;
  steps: WhiteboardStep[];
  final_answer_markdown: string;
}

export interface ParsedLectureCaptureResponse {
  title: string;
  summary_markdown: string;
  chunks: {
    chapter_title: string;
    topic_title: string;
    content_markdown: string;
  }[];
  key_takeaways: string[];
  flashcards: {
    front: string;
    back: string;
    hint?: string;
  }[];
}

interface TutorSessionRow {
  id: string;
  user_id: string;
  subject_id: string;
  chunk_id: string | null;
  mode: TutorMode;
  title: string;
  problem_image_asset_id: string | null;
  turns_json: string;
  diagnosed_mistakes_json: string;
  whiteboard_steps_json: string;
  created_at: string;
  updated_at: string;
}

interface KnowledgeGapRow {
  id: string;
  user_id: string;
  subject_id: string;
  chunk_id: string | null;
  block_index: number | null;
  concept_label: string;
  gap_score: number;
  signals_json: string;
  status: KnowledgeGapStatus;
  updated_at: string;
}

interface StudioArtifactRow {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  artifact_type: StudioArtifact["artifact_type"];
  title: string;
  payload_json: string;
  order_index: number;
  is_pinned: number;
  created_at: string;
  updated_at: string;
}

export function normalizeTutorUserId(userId?: string | null): string {
  const trimmed = typeof userId === "string" ? userId.trim() : "";
  return trimmed || LOCAL_GUEST_USER_ID;
}

export function isValidTutorMode(val: unknown): val is TutorMode {
  return typeof val === "string" && VALID_TUTOR_MODES.has(val as TutorMode);
}

function parseJsonArraySafe<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function escapeControlCharsInJsonStrings(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        inString = false;
        out += ch;
      } else {
        const code = ch.charCodeAt(0);
        if (ch === "\n") out += "\\n";
        else if (ch === "\r") out += "\\r";
        else if (ch === "\t") out += "\\t";
        else if (code < 0x20) {
          out += `\\u${code.toString(16).padStart(4, "0")}`;
        } else {
          out += ch;
        }
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

function tryParseJsonCandidate<T>(candidate: string): T | null {
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    try {
      return JSON.parse(escapeControlCharsInJsonStrings(trimmed)) as T;
    } catch {
      return null;
    }
  }
}

export function parseJsonObjectSafe<T extends Record<string, unknown>>(
  raw: string
): T | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;

  const direct = tryParseJsonCandidate<T>(trimmed);
  if (direct && typeof direct === "object" && !Array.isArray(direct)) {
    return direct;
  }

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const fenced = tryParseJsonCandidate<T>(match[1]);
    if (fenced && typeof fenced === "object" && !Array.isArray(fenced)) {
      return fenced;
    }
  }

  for (let start = 0; start < trimmed.length; start++) {
    if (trimmed[start] !== "{") continue;
    const stack: string[] = ["}"];
    let inString = false;
    let escaped = false;
    for (let i = start + 1; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        stack.push("}");
      } else if (ch === "[") {
        stack.push("]");
      } else if (ch === "}" || ch === "]") {
        if (stack[stack.length - 1] === ch) {
          stack.pop();
          if (stack.length === 0) {
            const parsedSlice = tryParseJsonCandidate<T>(
              trimmed.slice(start, i + 1)
            );
            if (
              parsedSlice &&
              typeof parsedSlice === "object" &&
              !Array.isArray(parsedSlice)
            ) {
              return parsedSlice;
            }
            break;
          }
        } else {
          break;
        }
      }
    }
  }

  return null;
}

function mapTutorSessionRow(row: TutorSessionRow): TutorSession {
  return {
    id: row.id,
    user_id: row.user_id,
    subject_id: row.subject_id,
    chunk_id: row.chunk_id ?? null,
    mode: row.mode,
    title: row.title,
    problem_image_asset_id: row.problem_image_asset_id ?? null,
    turns: parseJsonArraySafe<TutorTurn>(row.turns_json),
    diagnosed_mistakes: parseJsonArraySafe<DiagnosedMistake>(
      row.diagnosed_mistakes_json
    ),
    whiteboard_steps: parseJsonArraySafe<WhiteboardStep>(
      row.whiteboard_steps_json
    ),
    turns_json: row.turns_json || "[]",
    diagnosed_mistakes_json: row.diagnosed_mistakes_json || "[]",
    whiteboard_steps_json: row.whiteboard_steps_json || "[]",
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapStudioArtifactRow(row: StudioArtifactRow): StudioArtifact {
  return {
    id: row.id,
    subject_id: row.subject_id,
    chunk_id: row.chunk_id ?? null,
    artifact_type: row.artifact_type,
    title: row.title,
    payload_json: row.payload_json,
    order_index: Number(row.order_index ?? 0),
    is_pinned: Boolean(row.is_pinned),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapKnowledgeGapRow(row: KnowledgeGapRow): KnowledgeGap {
  let signals: KnowledgeGapSignals | undefined;
  try {
    signals = JSON.parse(row.signals_json) as KnowledgeGapSignals;
  } catch {
    signals = undefined;
  }
  return {
    id: row.id,
    user_id: row.user_id,
    subject_id: row.subject_id,
    chunk_id: row.chunk_id ?? null,
    block_index: row.block_index ?? null,
    concept_label: row.concept_label,
    gap_score: Number(row.gap_score ?? 0),
    signals_json: row.signals_json,
    signals,
    status: row.status,
    updated_at: row.updated_at,
  };
}

// ---------------- CRUD ON tutor_sessions ----------------

export async function listTutorSessions(
  subjectId: string,
  userId?: string | null
): Promise<TutorSession[]> {
  const db = await getDbClient();
  const uid = normalizeTutorUserId(userId);
  const rows = await db.query<TutorSessionRow>(
    `SELECT * FROM tutor_sessions
       WHERE subject_id = ? AND user_id = ?
       ORDER BY updated_at DESC, created_at DESC`,
    [subjectId, uid]
  );
  return rows.map(mapTutorSessionRow);
}

export async function getTutorSession(
  sessionId: string,
  userId?: string | null
): Promise<TutorSession | null> {
  const db = await getDbClient();
  const uid = normalizeTutorUserId(userId);
  const row =
    (await db.queryOne<TutorSessionRow>(
      "SELECT * FROM tutor_sessions WHERE id = ? AND user_id = ?",
      [sessionId, uid]
    )) ?? undefined;
  return row ? mapTutorSessionRow(row) : null;
}

export async function createTutorSession(input: {
  subjectId: string;
  userId?: string | null;
  chunkId?: string | null;
  mode?: TutorMode;
  title?: string;
  problemImageAssetId?: string | null;
}): Promise<TutorSession> {
  const uid = normalizeTutorUserId(input.userId);
  const subject = await getSubject(input.subjectId, uid);
  if (!subject) {
    throw new TutorNotFoundError("Subject not found.");
  }

  const mode: TutorMode = input.mode ?? "socratic_tutor";
  if (!isValidTutorMode(mode)) {
    throw new TutorValidationError(`Invalid tutor mode: ${String(input.mode)}`);
  }

  const chunkId = input.chunkId?.trim() || null;
  let chunkTopic = "";
  if (chunkId) {
    const chunk = await getChunk(chunkId);
    if (!chunk || chunk.subject_id !== input.subjectId) {
      throw new TutorNotFoundError("Target chunk not found in this subject.");
    }
    chunkTopic = chunk.topic_title;
  }

  const problemImageAssetId = input.problemImageAssetId?.trim() || null;
  if (problemImageAssetId) {
    const asset = await getMediaAsset(problemImageAssetId);
    if (!asset || asset.subject_id !== input.subjectId) {
      throw new TutorNotFoundError(
        "Problem image asset not found in this subject."
      );
    }
  }

  const defaultTitle =
    mode === "visual_solver"
      ? chunkTopic
        ? `Visual Solver · ${chunkTopic}`
        : "Visual Step Solver"
      : mode === "live_lecture"
        ? "Live Lecture Capture"
        : chunkTopic
          ? `Tutor · ${chunkTopic}`
          : "Socratic Tutor Session";

  const title = (input.title?.trim() || defaultTitle).slice(0, 140);
  const id = newId();
  const ts = nowIso();
  const db = await getDbClient();

  await db.execute(
    `INSERT INTO tutor_sessions (
        id, user_id, subject_id, chunk_id, mode, title, problem_image_asset_id,
        turns_json, diagnosed_mistakes_json, whiteboard_steps_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', '[]', '[]', ?, ?)`,
    [
      id,
      uid,
      input.subjectId,
      chunkId,
      mode,
      title,
      problemImageAssetId,
      ts,
      ts,
    ]
  );

  return (await getTutorSession(id, uid))!;
}

export async function deleteTutorSession(
  sessionId: string,
  userId?: string | null
): Promise<boolean> {
  const db = await getDbClient();
  const uid = normalizeTutorUserId(userId);
  const res = await db.execute(
    "DELETE FROM tutor_sessions WHERE id = ? AND user_id = ?",
    [sessionId, uid]
  );
  return res.changes > 0;
}

// ---------------- BYOK AI COMPLETION HELPER ----------------

interface ResolvedUserAiConfig {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
}

async function resolveUserAiConfig(
  userId: string,
  options?: { requiresAudio?: boolean; forceGemini?: boolean }
): Promise<ResolvedUserAiConfig> {
  const rawProvider = (await getSetting("ai_provider", userId)) || "gemini";
  const activeProvider: AIProviderId = isValidAIProvider(rawProvider)
    ? rawProvider
    : "gemini";

  if (options?.forceGemini || (options?.requiresAudio && activeProvider !== "gemini")) {
    const geminiKey = (await resolveGeminiApiKey(userId))?.apiKey || "";
    if (!geminiKey) {
      throw new MissingApiKeyError(
        "Multimodal audio processing requires a Gemini API key (gemini_api_key) configured in Settings."
      );
    }
    const preferredModel =
      activeProvider === "gemini"
        ? normalizeDeprecatedGeminiModel(
            ((await getSetting("ai_model", userId)) || "gemini-helium").trim()
          )
        : "gemini-helium";
    return {
      provider: "gemini",
      apiKey: geminiKey,
      model: preferredModel,
      baseUrl: "",
    };
  }

  const keySetting = getProviderKeySettingName(activeProvider);
  const apiKey = ((await getSetting(keySetting, userId)) || "").trim();
  const rawModel = (
    (await getSetting("ai_model", userId)) ||
    DEFAULT_MODEL_BY_PROVIDER[activeProvider]
  ).trim();
  const model =
    activeProvider === "gemini"
      ? normalizeDeprecatedGeminiModel(rawModel || "gemini-helium")
      : rawModel || DEFAULT_MODEL_BY_PROVIDER[activeProvider];
  const baseUrl = (
    (await getSetting("local_base_url", userId)) || "http://localhost:11434/v1"
  ).trim();

  if (activeProvider === "openai_compatible") {
    if (!baseUrl) {
      throw new MissingApiKeyError(
        "No Local / Custom endpoint URL is configured. Open Settings to enter your Base URL."
      );
    }
  } else if (!apiKey) {
    const label = PROVIDER_LABELS[activeProvider];
    throw new MissingApiKeyError(
      `No ${label} API key is configured. Open Settings to add your ${label} key.`
    );
  }

  return { provider: activeProvider, apiKey, model, baseUrl };
}

function toGeminiThinkingLevel(
  level?: TutorAiCompletionInput["thinkingLevel"]
): ThinkingLevel | undefined {
  switch (level) {
    case "MINIMAL":
      return ThinkingLevel.MINIMAL;
    case "LOW":
      return ThinkingLevel.LOW;
    case "MEDIUM":
      return ThinkingLevel.MEDIUM;
    case "HIGH":
      return ThinkingLevel.HIGH;
    default:
      return undefined;
  }
}

const BLOCKED_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
]);

function extractGeminiVisibleText(
  res: Awaited<ReturnType<GoogleGenAI["models"]["generateContent"]>>
): string {
  const blockReason = res.promptFeedback?.blockReason;
  if (blockReason) {
    const detail = res.promptFeedback?.blockReasonMessage;
    throw new AIProviderError(
      `Gemini blocked the request (${blockReason})${detail ? `: ${detail}` : "."}`
    );
  }

  const candidate = res.candidates?.[0];
  const finishReason = candidate?.finishReason;
  if (finishReason && BLOCKED_FINISH_REASONS.has(finishReason)) {
    throw new AIProviderError(
      `Gemini blocked response generation (${finishReason}).`
    );
  }

  let visible = "";
  const parts = candidate?.content?.parts;
  if (Array.isArray(parts) && parts.length > 0) {
    visible = parts
      .filter(
        (p) =>
          p &&
          p.thought !== true &&
          typeof (p as { text?: unknown }).text === "string"
      )
      .map((p) => (p as { text: string }).text)
      .join("")
      .trim();
  }

  if (!visible) {
    try {
      visible = (res.text || "").trim();
    } catch {
      visible = "";
    }
  }

  if (!visible && finishReason === "MAX_TOKENS") {
    throw new AIProviderError(
      "Gemini exhausted its output token budget before returning a visible response (MAX_TOKENS). Please retry."
    );
  }
  return visible;
}

const ANTHROPIC_ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

export async function runTutorAiCompletion(
  input: TutorAiCompletionInput
): Promise<string> {
  const uid = normalizeTutorUserId(input.userId);
  const hasAudio = input.messages.some((m) => Boolean(m.audioBase64));
  const cfg = await resolveUserAiConfig(uid, {
    requiresAudio: hasAudio,
    forceGemini: input.forceGemini,
  });

  if (cfg.provider === "gemini") {
    const ai = new GoogleGenAI({ apiKey: cfg.apiKey });
    const contents = input.messages.map((m) => {
      const parts: Array<
        | { text: string }
        | { inlineData: { data: string; mimeType: string } }
      > = [];
      if (m.imageBase64 && m.imageMimeType) {
        parts.push({
          inlineData: { data: m.imageBase64, mimeType: m.imageMimeType },
        });
      }
      if (m.audioBase64 && m.audioMimeType) {
        parts.push({
          inlineData: { data: m.audioBase64, mimeType: m.audioMimeType },
        });
      }
      parts.push({ text: m.text });
      return {
        role: m.role === "assistant" ? ("model" as const) : ("user" as const),
        parts,
      };
    });

    const thinkingLevel = toGeminiThinkingLevel(input.thinkingLevel);
    const maxOutputTokens =
      typeof input.maxTokens === "number"
        ? Math.max(input.maxTokens, 1024)
        : undefined;

    const res = await ai.models.generateContent({
      model: normalizeDeprecatedGeminiModel(cfg.model),
      contents,
      config: {
        ...(input.systemInstruction
          ? { systemInstruction: input.systemInstruction }
          : {}),
        ...(typeof input.temperature === "number"
          ? { temperature: input.temperature }
          : {}),
        ...(typeof maxOutputTokens === "number" ? { maxOutputTokens } : {}),
        ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        ...(input.geminiSchema
          ? {
              responseMimeType: "application/json",
              responseSchema: input.geminiSchema,
            }
          : {}),
      },
    });
    return extractGeminiVisibleText(res);
  }

  if (cfg.provider === "anthropic") {
    const sysText = input.jsonDescription
      ? `${input.systemInstruction || ""}\n\nIMPORTANT: Return ONLY valid JSON matching this schema (no markdown code fences):\n${input.jsonDescription}`.trim()
      : input.systemInstruction;

    type AnthropicBlock =
      | {
          type: "image";
          source: {
            type: "base64";
            media_type: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
            data: string;
          };
        }
      | { type: "text"; text: string };

    const messages: { role: "user" | "assistant"; content: AnthropicBlock[] }[] =
      [];

    for (const m of input.messages) {
      const blocks: AnthropicBlock[] = [];
      if (m.imageBase64 && m.imageMimeType) {
        const normMime =
          m.imageMimeType.toLowerCase() === "image/jpg"
            ? "image/jpeg"
            : m.imageMimeType.toLowerCase();
        if (!ANTHROPIC_ALLOWED_IMAGE_TYPES.has(normMime)) {
          throw new AIProviderError(
            `Anthropic Vision does not support image type "${m.imageMimeType}". Use JPEG, PNG, GIF, or WebP.`
          );
        }
        blocks.push({
          type: "image",
          source: {
            type: "base64",
            media_type: normMime as
              | "image/jpeg"
              | "image/png"
              | "image/gif"
              | "image/webp",
            data: m.imageBase64,
          },
        });
      }
      blocks.push({ type: "text", text: m.text });
      const prev = messages[messages.length - 1];
      if (prev && prev.role === m.role) {
        prev.content.push(...blocks);
      } else {
        messages.push({ role: m.role, content: blocks });
      }
    }

    let res: Response;
    try {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": cfg.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: input.maxTokens ?? 4096,
          ...(sysText ? { system: sysText } : {}),
          ...(typeof input.temperature === "number"
            ? { temperature: input.temperature }
            : {}),
          messages,
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError")
      ) {
        throw new AIProviderError(
          "Anthropic request timed out after 60 seconds."
        );
      }
      throw err;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new AIProviderError(
        `Anthropic returned HTTP ${res.status}: ${errText.slice(0, 300)}`
      );
    }

    const data = (await res.json()) as {
      content?: { type: string; text?: string }[];
    };
    return (data.content || [])
      .filter((b) => b.type === "text" && b.text)
      .map((b) => b.text!)
      .join("\n")
      .trim();
  }

  // OpenAI or OpenAI-compatible
  const baseUrl =
    cfg.provider === "openai"
      ? "https://api.openai.com/v1"
      : cfg.baseUrl.replace(/\/+$/, "");

  const sysText = input.jsonDescription
    ? `${input.systemInstruction || ""}\n\nIMPORTANT: Respond with ONLY valid JSON matching this schema (no markdown fences or extra commentary):\n${input.jsonDescription}`.trim()
    : input.systemInstruction;

  const messages: Array<{
    role: "system" | "user" | "assistant";
    content:
      | string
      | Array<
          | { type: "text"; text: string }
          | { type: "image_url"; image_url: { url: string } }
        >;
  }> = [];

  if (sysText) {
    messages.push({ role: "system", content: sysText });
  }

  for (const m of input.messages) {
    if (m.imageBase64 && m.imageMimeType) {
      messages.push({
        role: m.role,
        content: [
          {
            type: "image_url",
            image_url: {
              url: `data:${m.imageMimeType};base64,${m.imageBase64}`,
            },
          },
          { type: "text", text: m.text },
        ],
      });
    } else {
      messages.push({ role: m.role, content: m.text });
    }
  }

  const isReasoningModel = /^o[134]/i.test(cfg.model);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const buildPayload = (withJsonFormat: boolean) => ({
    model: cfg.model,
    messages,
    ...(!isReasoningModel && typeof input.temperature === "number"
      ? { temperature: input.temperature }
      : {}),
    ...(typeof input.maxTokens === "number"
      ? isReasoningModel
        ? { max_completion_tokens: Math.max(input.maxTokens, 4096) }
        : { max_tokens: input.maxTokens }
      : {}),
    ...(withJsonFormat && input.jsonDescription
      ? { response_format: { type: "json_object" } }
      : {}),
  });

  const endpoint = `${baseUrl}/chat/completions`;
  const fetchWithTimeout = async (withJsonFormat: boolean) => {
    try {
      return await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(buildPayload(withJsonFormat)),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError")
      ) {
        throw new AIProviderError(
          "AI provider request timed out after 60 seconds."
        );
      }
      throw err;
    }
  };

  let res = await fetchWithTimeout(Boolean(input.jsonDescription));
  if (!res.ok && res.status === 400 && input.jsonDescription) {
    res = await fetchWithTimeout(false);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new AIProviderError(
      `Provider returned HTTP ${res.status}: ${errText.slice(0, 300)}`
    );
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null } }[];
  };
  return (data.choices?.[0]?.message?.content || "").trim();
}

// ---------------- STRUCTURED RESPONSE PARSERS ----------------

export function parseSocraticTurnResponse(
  rawText: string,
  fallbackReply = "Let's look closely at your current step. Walk me through how you arrived at it and what principle or rule applies next."
): ParsedSocraticTurnResponse {
  const parsed = parseJsonObjectSafe<Record<string, unknown>>(rawText);
  if (!parsed) {
    const cleanText = (rawText || "").trim() || fallbackReply;
    return {
      reply_markdown: cleanText,
      hint_level: 1,
      is_correct_attempt: null,
      diagnosed_mistake: null,
      follow_up_check: null,
    };
  }

  const replyRaw =
    typeof parsed.reply_markdown === "string"
      ? parsed.reply_markdown.trim()
      : "";
  const followUpCheck =
    typeof parsed.follow_up_check === "string" && parsed.follow_up_check.trim()
      ? parsed.follow_up_check.trim()
      : null;

  let replyMarkdown = replyRaw || fallbackReply;
  if (
    followUpCheck &&
    !replyMarkdown.toLowerCase().includes(followUpCheck.toLowerCase().slice(0, 28))
  ) {
    replyMarkdown = `${replyMarkdown}\n\n**Check Yourself:** ${followUpCheck}`;
  }

  const rawHint = Number(parsed.hint_level);
  const hintLevel = Number.isFinite(rawHint)
    ? Math.min(4, Math.max(1, Math.round(rawHint)))
    : 1;

  const isCorrectAttempt =
    typeof parsed.is_correct_attempt === "boolean"
      ? parsed.is_correct_attempt
      : null;

  let diagnosedMistake: Omit<DiagnosedMistake, "recorded_at"> | null = null;
  if (
    parsed.diagnosed_mistake &&
    typeof parsed.diagnosed_mistake === "object" &&
    !Array.isArray(parsed.diagnosed_mistake)
  ) {
    const dm = parsed.diagnosed_mistake as Record<string, unknown>;
    const conceptLabel =
      typeof dm.concept_label === "string" ? dm.concept_label.trim() : "";
    const misconception =
      typeof dm.misconception === "string" ? dm.misconception.trim() : "";
    const stepReference =
      typeof dm.step_reference === "string" ? dm.step_reference.trim() : "";
    const rawSeverity =
      typeof dm.severity === "string" ? dm.severity.trim().toLowerCase() : "";
    const severity: DiagnosedMistake["severity"] = VALID_MISTAKE_SEVERITIES.has(
      rawSeverity as DiagnosedMistake["severity"]
    )
      ? (rawSeverity as DiagnosedMistake["severity"])
      : "moderate";

    if (conceptLabel && misconception) {
      diagnosedMistake = {
        concept_label: conceptLabel.slice(0, 120),
        misconception: misconception.slice(0, 500),
        step_reference: (stepReference || "Learner attempt").slice(0, 200),
        severity,
      };
    }
  }

  return {
    reply_markdown: replyMarkdown,
    hint_level: hintLevel,
    is_correct_attempt: isCorrectAttempt,
    diagnosed_mistake: diagnosedMistake,
    follow_up_check: followUpCheck,
  };
}

export function parseVisualSolverResponse(
  rawText: string
): ParsedVisualSolverResponse {
  const parsed = parseJsonObjectSafe<Record<string, unknown>>(rawText);
  if (!parsed) {
    throw new AIProviderError(
      "AI visual solver returned an invalid or non-JSON response."
    );
  }

  const title =
    typeof parsed.title === "string" && parsed.title.trim()
      ? parsed.title.trim().slice(0, 140)
      : "Step-by-Step Solution";

  const rawSteps = Array.isArray(parsed.steps)
    ? (parsed.steps as Array<Record<string, unknown>>)
    : [];

  const steps: WhiteboardStep[] = rawSteps
    .map((s, idx): WhiteboardStep | null => {
      if (!s || typeof s !== "object") return null;
      const stepNum = Number(s.step_number);
      const stepTitle =
        typeof s.title === "string" && s.title.trim()
          ? s.title.trim()
          : `Step ${idx + 1}`;
      const expr =
        typeof s.expression_or_diagram === "string"
          ? s.expression_or_diagram.trim()
          : "";
      const explanation =
        typeof s.explanation === "string" ? s.explanation.trim() : "";
      if (!expr && !explanation) return null;
      return {
        step_number:
          Number.isFinite(stepNum) && stepNum > 0 ? Math.round(stepNum) : idx + 1,
        title: stepTitle,
        expression_or_diagram: expr || stepTitle,
        explanation: explanation || stepTitle,
      };
    })
    .filter((s): s is WhiteboardStep => s !== null);

  if (steps.length === 0) {
    throw new AIProviderError("AI visual solver returned no whiteboard steps.");
  }

  const finalAnswerMarkdown =
    typeof parsed.final_answer_markdown === "string" &&
    parsed.final_answer_markdown.trim()
      ? parsed.final_answer_markdown.trim()
      : steps[steps.length - 1].explanation;

  return {
    title,
    steps,
    final_answer_markdown: finalAnswerMarkdown,
  };
}

export function parseLectureCaptureResponse(
  rawText: string,
  fallbackTitle = "Recorded Lecture"
): ParsedLectureCaptureResponse {
  const parsed = parseJsonObjectSafe<Record<string, unknown>>(rawText);
  if (!parsed) {
    throw new AIProviderError(
      "Gemini audio transcription returned invalid JSON."
    );
  }

  const title =
    typeof parsed.title === "string" && parsed.title.trim()
      ? parsed.title.trim().slice(0, 140)
      : fallbackTitle;
  const summaryMarkdown =
    typeof parsed.summary_markdown === "string" &&
    parsed.summary_markdown.trim()
      ? parsed.summary_markdown.trim()
      : `## ${title}\n\nLecture audio captured and structured into study sections.`;

  const rawChunks = Array.isArray(parsed.chunks)
    ? (parsed.chunks as Array<Record<string, unknown>>)
    : [];

  const chunks = rawChunks
    .map((c, idx) => {
      if (!c || typeof c !== "object") return null;
      const chapterTitle =
        typeof c.chapter_title === "string" && c.chapter_title.trim()
          ? c.chapter_title.trim()
          : title;
      const topicTitle =
        typeof c.topic_title === "string" && c.topic_title.trim()
          ? c.topic_title.trim()
          : `Section ${idx + 1}`;
      const contentMarkdown =
        typeof c.content_markdown === "string"
          ? c.content_markdown.trim()
          : "";
      if (!contentMarkdown) return null;
      return {
        chapter_title: chapterTitle,
        topic_title: topicTitle,
        content_markdown: contentMarkdown,
      };
    })
    .filter(
      (
        c
      ): c is {
        chapter_title: string;
        topic_title: string;
        content_markdown: string;
      } => c !== null
    );

  if (chunks.length === 0) {
    chunks.push({
      chapter_title: title,
      topic_title: "Lecture Summary & Notes",
      content_markdown: summaryMarkdown,
    });
  }

  const keyTakeaways = Array.isArray(parsed.key_takeaways)
    ? (parsed.key_takeaways as unknown[])
        .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
        .map((k) => k.trim())
    : [];

  const flashcards = Array.isArray(parsed.flashcards)
    ? (parsed.flashcards as Array<Record<string, unknown>>)
        .map((fc) => {
          if (!fc || typeof fc !== "object") return null;
          const front =
            typeof fc.front === "string" ? fc.front.trim() : "";
          const back = typeof fc.back === "string" ? fc.back.trim() : "";
          const hint =
            typeof fc.hint === "string" && fc.hint.trim()
              ? fc.hint.trim()
              : undefined;
          if (!front || !back) return null;
          return { front, back, ...(hint ? { hint } : {}) };
        })
        .filter(
          (fc): fc is { front: string; back: string; hint?: string } =>
            fc !== null
        )
    : [];

  return {
    title,
    summary_markdown: summaryMarkdown,
    chunks,
    key_takeaways: keyTakeaways,
    flashcards,
  };
}

// ---------------- KNOWLEDGE GAP LOGGING ----------------

const SEVERITY_BASE_SCORE: Record<DiagnosedMistake["severity"], number> = {
  minor: 40,
  moderate: 65,
  critical: 85,
};

const SEVERITY_INCREMENT: Record<DiagnosedMistake["severity"], number> = {
  minor: 12,
  moderate: 18,
  critical: 25,
};

export async function recordDiagnosedMistakeKnowledgeGap(input: {
  userId?: string | null;
  subjectId: string;
  chunkId?: string | null;
  mistake: DiagnosedMistake;
}): Promise<KnowledgeGap> {
  const db = await getDbClient();
  const uid = normalizeTutorUserId(input.userId);
  const chunkId = input.chunkId?.trim() || null;
  const conceptLabel = input.mistake.concept_label.trim();
  const ts = nowIso();
  const reasonText = `Tutor mistake (${input.mistake.severity}, ${input.mistake.step_reference}): ${input.mistake.misconception}`;

  const existing =
    (await db.queryOne<KnowledgeGapRow>(
      `SELECT * FROM knowledge_gaps
       WHERE user_id = ? AND subject_id = ?
         AND LOWER(concept_label) = LOWER(?)
         AND ${chunkId ? "chunk_id = ?" : "chunk_id IS NULL"}
       ORDER BY updated_at DESC
       LIMIT 1`,
      chunkId
        ? [uid, input.subjectId, conceptLabel, chunkId]
        : [uid, input.subjectId, conceptLabel]
    )) ?? undefined;

  if (existing) {
    let prevSignals: KnowledgeGapSignals;
    try {
      const parsed = JSON.parse(existing.signals_json) as Partial<KnowledgeGapSignals>;
      prevSignals = {
        dwell_ms: Number(parsed.dwell_ms ?? 0),
        word_count: Number(parsed.word_count ?? 0),
        dwell_z_score: Number(parsed.dwell_z_score ?? 0),
        revisit_count: Number(parsed.revisit_count ?? 0),
        doubt_count: Number(parsed.doubt_count ?? 0),
        red_orange_highlight_count: Number(parsed.red_orange_highlight_count ?? 0),
        evaluation_miss_count: Number(parsed.evaluation_miss_count ?? 0),
        tutor_mistake_count: Number(parsed.tutor_mistake_count ?? 0),
        reasons: Array.isArray(parsed.reasons)
          ? parsed.reasons.filter((r): r is string => typeof r === "string")
          : [],
      };
    } catch {
      prevSignals = {
        dwell_ms: 0,
        word_count: 0,
        dwell_z_score: 0,
        revisit_count: 0,
        doubt_count: 0,
        red_orange_highlight_count: 0,
        evaluation_miss_count: 0,
        tutor_mistake_count: 0,
        reasons: [],
      };
    }

    const nextSignals: KnowledgeGapSignals = {
      ...prevSignals,
      tutor_mistake_count: prevSignals.tutor_mistake_count + 1,
      reasons: [...prevSignals.reasons.slice(-9), reasonText],
    };

    const nextScore = Math.min(
      100,
      Math.max(
        SEVERITY_BASE_SCORE[input.mistake.severity],
        Number(existing.gap_score ?? 0) +
          SEVERITY_INCREMENT[input.mistake.severity]
      )
    );
    const nextStatus: KnowledgeGapStatus =
      existing.status === "practicing" ? "practicing" : "open";

    await db.execute(
      `UPDATE knowledge_gaps
       SET gap_score = ?, signals_json = ?, status = ?, updated_at = ?
       WHERE id = ?`,
      [nextScore, JSON.stringify(nextSignals), nextStatus, ts, existing.id]
    );

    const updated = (await db.queryOne<KnowledgeGapRow>(
      "SELECT * FROM knowledge_gaps WHERE id = ?",
      [existing.id]
    ))!;
    return mapKnowledgeGapRow(updated);
  }

  const gapId = newId();
  const initialSignals: KnowledgeGapSignals = {
    dwell_ms: 0,
    word_count: 0,
    dwell_z_score: 0,
    revisit_count: 0,
    doubt_count: 0,
    red_orange_highlight_count: 0,
    evaluation_miss_count: 0,
    tutor_mistake_count: 1,
    reasons: [reasonText],
  };
  const initialScore = SEVERITY_BASE_SCORE[input.mistake.severity];

  await db.execute(
    `INSERT INTO knowledge_gaps (
      id, user_id, subject_id, chunk_id, block_index,
      concept_label, gap_score, signals_json, status, updated_at
    ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'open', ?)`,
    [
      gapId,
      uid,
      input.subjectId,
      chunkId,
      conceptLabel,
      initialScore,
      JSON.stringify(initialSignals),
      ts,
    ]
  );

  const inserted = (await db.queryOne<KnowledgeGapRow>(
    "SELECT * FROM knowledge_gaps WHERE id = ?",
    [gapId]
  ))!;
  return mapKnowledgeGapRow(inserted);
}

// ---------------- CONTEXT & IMAGE HELPERS ----------------

async function loadSubjectAndChunkContext(
  subjectId: string,
  userId: string,
  chunkId: string | null
): Promise<{
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
  languageMode: LanguageMode;
  chunkContextText: string;
}> {
  const subject = await getSubject(subjectId, userId);
  if (!subject) {
    throw new TutorNotFoundError("Subject not found.");
  }

  const rawLang = (await getSetting("default_language", userId)) || "english";
  const languageMode: LanguageMode =
    rawLang in LANGUAGE_MODE_MAP ? (rawLang as LanguageMode) : "english";

  let chunkContextText = "";
  if (chunkId) {
    const chunk = await getChunk(chunkId);
    if (chunk && chunk.subject_id === subjectId) {
      chunkContextText = [
        `Active Topic: ${chunk.chapter_title} — ${chunk.topic_title}`,
        `Source Material Excerpt:\n${chunk.content_markdown.slice(0, 7000)}`,
      ].join("\n\n");
    }
  }

  return {
    subjectTitle: subject.title,
    subjectObjective: subject.objective,
    domain: subject.domain_category,
    languageMode,
    chunkContextText,
  };
}

async function loadAssetImageAttachment(
  subjectId: string,
  assetId: string | null,
  requireExist: boolean
): Promise<{ base64: string; mimeType: string } | null> {
  if (!assetId) return null;
  const asset = await getMediaAsset(assetId);
  if (!asset || asset.subject_id !== subjectId) {
    if (requireExist) {
      throw new TutorNotFoundError(
        "Attached problem image asset not found in this subject."
      );
    }
    return null;
  }
  const bytes = readMediaAssetBytes(asset);
  if (!bytes) {
    if (requireExist) {
      throw new TutorValidationError(
        "Attached problem image file could not be read from disk."
      );
    }
    return null;
  }
  return {
    base64: bytes.buffer.toString("base64"),
    mimeType: bytes.mimeType,
  };
}

async function persistSessionUpdates(
  sessionId: string,
  userId: string,
  updates: {
    mode?: TutorMode;
    title?: string;
    problemImageAssetId?: string | null;
    turns?: TutorTurn[];
    diagnosedMistakes?: DiagnosedMistake[];
    whiteboardSteps?: WhiteboardStep[];
  }
): Promise<TutorSession> {
  const db = await getDbClient();
  const setClauses: string[] = ["updated_at = ?"];
  const params: unknown[] = [nowIso()];

  if (updates.mode !== undefined) {
    setClauses.push("mode = ?");
    params.push(updates.mode);
  }
  if (updates.title !== undefined) {
    setClauses.push("title = ?");
    params.push(updates.title);
  }
  if (updates.problemImageAssetId !== undefined) {
    setClauses.push("problem_image_asset_id = ?");
    params.push(updates.problemImageAssetId);
  }
  if (updates.turns !== undefined) {
    setClauses.push("turns_json = ?");
    params.push(JSON.stringify(updates.turns));
  }
  if (updates.diagnosedMistakes !== undefined) {
    setClauses.push("diagnosed_mistakes_json = ?");
    params.push(JSON.stringify(updates.diagnosedMistakes));
  }
  if (updates.whiteboardSteps !== undefined) {
    setClauses.push("whiteboard_steps_json = ?");
    params.push(JSON.stringify(updates.whiteboardSteps));
  }

  params.push(sessionId, userId);
  await db.execute(
    `UPDATE tutor_sessions SET ${setClauses.join(", ")} WHERE id = ? AND user_id = ?`,
    params
  );

  return (await getTutorSession(sessionId, userId))!;
}

// ---------------- MODE 1: SOCRATIC GUIDED TUTOR ----------------

export async function runSocraticTutorTurn(input: {
  sessionId: string;
  userId?: string | null;
  message?: string;
  problemImageAssetId?: string | null;
  revealSolution?: boolean;
}): Promise<{
  session: TutorSession;
  turn: TutorTurn;
  diagnosedMistake: DiagnosedMistake | null;
  loggedGap: KnowledgeGap | null;
}> {
  const uid = normalizeTutorUserId(input.userId);
  const session = await getTutorSession(input.sessionId, uid);
  if (!session) {
    throw new TutorNotFoundError("Tutor session not found.");
  }

  const revealSolution = input.revealSolution === true;
  const rawMessage = typeof input.message === "string" ? input.message.trim() : "";
  const explicitAssetId = input.problemImageAssetId?.trim() || null;
  const activeAssetId = explicitAssetId ?? session.problem_image_asset_id;

  const userText =
    rawMessage ||
    (revealSolution
      ? "I'm stuck — please reveal the complete step-by-step solution now."
      : explicitAssetId
        ? "Please examine the attached problem image and guide me step by step."
        : "");

  if (!userText) {
    throw new TutorValidationError(
      "Provide a learner attempt/question or attach a problem image."
    );
  }

  const attachedImage = await loadAssetImageAttachment(
    session.subject_id,
    activeAssetId,
    Boolean(explicitAssetId)
  );

  const ctx = await loadSubjectAndChunkContext(
    session.subject_id,
    uid,
    session.chunk_id
  );
  const domainInfo = DOMAIN_MAP[ctx.domain] || DOMAIN_MAP.other;
  const langInfo = LANGUAGE_MODE_MAP[ctx.languageMode] || LANGUAGE_MODE_MAP.english;

  const systemInstruction = [
    `You are an expert Socratic Guided Tutor in Study Studio.`,
    `Subject: "${ctx.subjectTitle}" (Objective: "${ctx.subjectObjective}")`,
    `Domain (${domainInfo.label}): ${domainInfo.aiFraming}`,
    `Language (${langInfo.label}): ${langInfo.instruction}`,
    `Pedagogical Loop (STRICT): attempt -> step-level error diagnosis -> targeted hint -> follow-up check on the same skill.`,
    revealSolution
      ? `REVEAL MODE ACTIVE: The learner explicitly clicked "I'm Stuck · Reveal Answer". Provide the clear, complete worked final solution now, explicitly explain where any earlier step went wrong, and conclude with one quick check question to confirm understanding.`
      : `SOCRATIC GUARDRAIL (CRITICAL): NEVER dump or give away the final numeric, symbolic, or concluding answer on this turn! Diagnose the exact step where the learner's attempt succeeded or slipped, give ONE targeted Socratic hint (escalating gently with hint_level 1..3), and ask a concrete follow-up check on that exact step/skill so the learner actively solves it.`,
    `If the learner made a conceptual, procedural, or calculation error in their attempt, populate diagnosed_mistake with a concise concept_label (2–5 words), specific misconception, step_reference, and severity ('minor' | 'moderate' | 'critical'). If their attempt is valid or they haven't made a mistake yet, set diagnosed_mistake to null.`,
    ctx.chunkContextText ? `\n${ctx.chunkContextText}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const recentTurns = session.turns.slice(-12);
  const messages: TutorAiMessage[] = recentTurns.map((t) => ({
    role: t.role === "user" ? "user" : "assistant",
    text: t.content_markdown,
  }));

  messages.push({
    role: "user",
    text: userText,
    ...(attachedImage
      ? {
          imageBase64: attachedImage.base64,
          imageMimeType: attachedImage.mimeType,
        }
      : {}),
  });

  const geminiSchema = {
    type: Type.OBJECT,
    properties: {
      reply_markdown: { type: Type.STRING },
      hint_level: { type: Type.INTEGER },
      is_correct_attempt: { type: Type.BOOLEAN, nullable: true },
      diagnosed_mistake: {
        type: Type.OBJECT,
        nullable: true,
        properties: {
          concept_label: { type: Type.STRING },
          misconception: { type: Type.STRING },
          step_reference: { type: Type.STRING },
          severity: {
            type: Type.STRING,
            enum: ["minor", "moderate", "critical"],
          },
        },
        required: [
          "concept_label",
          "misconception",
          "step_reference",
          "severity",
        ],
      },
      follow_up_check: { type: Type.STRING, nullable: true },
    },
    required: ["reply_markdown", "hint_level"],
  };

  const jsonDescription = `{
  "reply_markdown": "string (Markdown response)",
  "hint_level": 1 | 2 | 3 | 4,
  "is_correct_attempt": true | false | null,
  "diagnosed_mistake": {
    "concept_label": "string",
    "misconception": "string",
    "step_reference": "string",
    "severity": "minor" | "moderate" | "critical"
  } | null,
  "follow_up_check": "string | null"
}`;

  const rawReply = await runTutorAiCompletion({
    userId: uid,
    systemInstruction,
    messages,
    temperature: 0.35,
    maxTokens: 2048,
    thinkingLevel: "LOW",
    geminiSchema,
    jsonDescription,
  });

  const parsed = parseSocraticTurnResponse(rawReply);
  const ts = nowIso();

  const userTurn: TutorTurn = {
    id: newId(),
    role: "user",
    content_markdown: userText,
    created_at: ts,
  };

  const tutorTurn: TutorTurn = {
    id: newId(),
    role: "tutor",
    content_markdown: parsed.reply_markdown,
    hint_level: revealSolution ? 4 : parsed.hint_level,
    is_correct_attempt: parsed.is_correct_attempt,
    created_at: nowIso(),
  };

  const nextTurns = [...session.turns, userTurn, tutorTurn];
  let recordedMistake: DiagnosedMistake | null = null;
  let loggedGap: KnowledgeGap | null = null;
  let nextMistakes = session.diagnosed_mistakes;

  if (parsed.diagnosed_mistake) {
    recordedMistake = {
      ...parsed.diagnosed_mistake,
      recorded_at: tutorTurn.created_at,
    };
    nextMistakes = [...session.diagnosed_mistakes, recordedMistake];
    loggedGap = await recordDiagnosedMistakeKnowledgeGap({
      userId: uid,
      subjectId: session.subject_id,
      chunkId: session.chunk_id,
      mistake: recordedMistake,
    });
  }

  const nextTitle =
    session.turns.length === 0 &&
    (session.title === "Socratic Tutor Session" ||
      session.title.startsWith("Tutor · ")) &&
    rawMessage.length >= 6
      ? rawMessage.slice(0, 80)
      : undefined;

  const updatedSession = await persistSessionUpdates(session.id, uid, {
    ...(explicitAssetId ? { problemImageAssetId: explicitAssetId } : {}),
    ...(nextTitle ? { title: nextTitle } : {}),
    turns: nextTurns,
    diagnosedMistakes: nextMistakes,
  });

  return {
    session: updatedSession,
    turn: tutorTurn,
    diagnosedMistake: recordedMistake,
    loggedGap,
  };
}

// ---------------- MODE 2: VISUAL STEP-BY-STEP SOLVER ----------------

export async function runVisualSolverTurn(input: {
  sessionId: string;
  userId?: string | null;
  problemText?: string;
  problemImageAssetId?: string | null;
}): Promise<{
  session: TutorSession;
  steps: WhiteboardStep[];
  finalAnswerMarkdown: string;
}> {
  const uid = normalizeTutorUserId(input.userId);
  const session = await getTutorSession(input.sessionId, uid);
  if (!session) {
    throw new TutorNotFoundError("Tutor session not found.");
  }

  const rawProblem =
    typeof input.problemText === "string" ? input.problemText.trim() : "";
  const explicitAssetId = input.problemImageAssetId?.trim() || null;
  const activeAssetId = explicitAssetId ?? session.problem_image_asset_id;

  const problemPrompt =
    rawProblem ||
    (activeAssetId
      ? "Solve the problem shown in the attached image step by step for the whiteboard."
      : "");

  if (!problemPrompt) {
    throw new TutorValidationError(
      "Provide a problem statement or attach a problem image for Visual Step Solver."
    );
  }

  const attachedImage = await loadAssetImageAttachment(
    session.subject_id,
    activeAssetId,
    Boolean(explicitAssetId)
  );

  const ctx = await loadSubjectAndChunkContext(
    session.subject_id,
    uid,
    session.chunk_id
  );
  const domainInfo = DOMAIN_MAP[ctx.domain] || DOMAIN_MAP.other;
  const langInfo = LANGUAGE_MODE_MAP[ctx.languageMode] || LANGUAGE_MODE_MAP.english;

  const systemInstruction = [
    `You are an expert Visual Step-by-Step Solver building a crisp instructional Whiteboard in Study Studio.`,
    `Subject: "${ctx.subjectTitle}" (Objective: "${ctx.subjectObjective}")`,
    `Domain (${domainInfo.label}): ${domainInfo.aiFraming}`,
    `Language (${langInfo.label}): ${langInfo.instruction}`,
    `Decompose the problem into 3 to 7 ordered whiteboard steps. Each step has:`,
    `- step_number (1, 2, ...)`,
    `- title (concise step heading)`,
    `- expression_or_diagram (symbolic equation, derivation line, code/circuit block, or clean ASCII/text diagram suitable for a dark whiteboard code block)`,
    `- explanation (clear explanation of why this transformation/rule holds)`,
    `Conclude with final_answer_markdown summarizing the verified final result.`,
    ctx.chunkContextText ? `\n${ctx.chunkContextText}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const geminiSchema = {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      steps: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            step_number: { type: Type.INTEGER },
            title: { type: Type.STRING },
            expression_or_diagram: { type: Type.STRING },
            explanation: { type: Type.STRING },
          },
          required: [
            "step_number",
            "title",
            "expression_or_diagram",
            "explanation",
          ],
        },
      },
      final_answer_markdown: { type: Type.STRING },
    },
    required: ["title", "steps", "final_answer_markdown"],
  };

  const jsonDescription = `{
  "title": "string",
  "steps": [
    {
      "step_number": 1,
      "title": "string",
      "expression_or_diagram": "string",
      "explanation": "string"
    }
  ],
  "final_answer_markdown": "string"
}`;

  const rawReply = await runTutorAiCompletion({
    userId: uid,
    systemInstruction,
    messages: [
      {
        role: "user",
        text: problemPrompt,
        ...(attachedImage
          ? {
              imageBase64: attachedImage.base64,
              imageMimeType: attachedImage.mimeType,
            }
          : {}),
      },
    ],
    temperature: 0.25,
    maxTokens: 3072,
    thinkingLevel: "LOW",
    geminiSchema,
    jsonDescription,
  });

  const parsed = parseVisualSolverResponse(rawReply);

  const summaryMarkdown = [
    `### ${parsed.title}`,
    ...parsed.steps.map(
      (s) =>
        `**Step ${s.step_number}: ${s.title}**\n\`\`\`\n${s.expression_or_diagram}\n\`\`\`\n${s.explanation}`
    ),
    `**Final Answer:**\n\n${parsed.final_answer_markdown}`,
  ].join("\n\n");

  const userTurn: TutorTurn = {
    id: newId(),
    role: "user",
    content_markdown: `[Visual Solve] ${problemPrompt}`,
    created_at: nowIso(),
  };

  const tutorTurn: TutorTurn = {
    id: newId(),
    role: "tutor",
    content_markdown: summaryMarkdown,
    hint_level: 4,
    is_correct_attempt: null,
    created_at: nowIso(),
  };

  const updatedSession = await persistSessionUpdates(session.id, uid, {
    ...(explicitAssetId ? { problemImageAssetId: explicitAssetId } : {}),
    title: parsed.title,
    whiteboardSteps: parsed.steps,
    turns: [...session.turns, userTurn, tutorTurn],
  });

  return {
    session: updatedSession,
    steps: parsed.steps,
    finalAnswerMarkdown: parsed.final_answer_markdown,
  };
}

// ---------------- FOLLOW-UP PRACTICE PROBLEM ----------------

export async function generateFollowUpProblem(input: {
  sessionId: string;
  userId?: string | null;
}): Promise<{
  session: TutorSession;
  turn: TutorTurn;
  targetMistake: DiagnosedMistake | null;
}> {
  const uid = normalizeTutorUserId(input.userId);
  const session = await getTutorSession(input.sessionId, uid);
  if (!session) {
    throw new TutorNotFoundError("Tutor session not found.");
  }

  const targetMistake =
    session.diagnosed_mistakes.length > 0
      ? session.diagnosed_mistakes[session.diagnosed_mistakes.length - 1]
      : null;

  const ctx = await loadSubjectAndChunkContext(
    session.subject_id,
    uid,
    session.chunk_id
  );
  const domainInfo = DOMAIN_MAP[ctx.domain] || DOMAIN_MAP.other;
  const langInfo = LANGUAGE_MODE_MAP[ctx.languageMode] || LANGUAGE_MODE_MAP.english;

  const focusDirective = targetMistake
    ? [
        `Target Skill / Diagnosed Mistake:`,
        `- Concept: ${targetMistake.concept_label}`,
        `- Misconception observed: ${targetMistake.misconception}`,
        `- Step where it happened: ${targetMistake.step_reference}`,
        `Generate ONE fresh, slightly different practice problem that isolates and tests this exact sub-skill.`,
      ].join("\n")
    : `Generate ONE targeted follow-up practice problem anchored in the current topic and recent session conversation.`;

  const systemInstruction = [
    `You are a Socratic Tutor creating a 1-click follow-up practice problem.`,
    `Subject: "${ctx.subjectTitle}" (Objective: "${ctx.subjectObjective}")`,
    `Domain (${domainInfo.label}): ${domainInfo.aiFraming}`,
    `Language (${langInfo.label}): ${langInfo.instruction}`,
    focusDirective,
    `CRITICAL: State the practice problem clearly and invite the learner to write out their first step. Do NOT include the solution or final answer.`,
    ctx.chunkContextText ? `\n${ctx.chunkContextText}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const recentTurns = session.turns.slice(-6);
  const messages: TutorAiMessage[] = [
    ...recentTurns.map((t) => ({
      role: (t.role === "user" ? "user" : "assistant") as "user" | "assistant",
      text: t.content_markdown,
    })),
    {
      role: "user",
      text: targetMistake
        ? `Give me a new follow-up practice problem targeting my mistake on "${targetMistake.concept_label}".`
        : "Give me a targeted follow-up practice problem to test my understanding.",
    },
  ];

  const problemMarkdown = await runTutorAiCompletion({
    userId: uid,
    systemInstruction,
    messages,
    temperature: 0.45,
    maxTokens: 1024,
    thinkingLevel: "LOW",
  });

  const cleanContent =
    problemMarkdown.trim() ||
    `### Practice Check${targetMistake ? `: ${targetMistake.concept_label}` : ""}\n\nTry working through a fresh example on this concept step by step and share your first step.`;

  const tutorTurn: TutorTurn = {
    id: newId(),
    role: "tutor",
    content_markdown: cleanContent,
    hint_level: 1,
    is_correct_attempt: null,
    created_at: nowIso(),
  };

  const updatedSession = await persistSessionUpdates(session.id, uid, {
    turns: [...session.turns, tutorTurn],
  });

  return {
    session: updatedSession,
    turn: tutorTurn,
    targetMistake,
  };
}

// ---------------- SAVE WHITEBOARD TO AI STUDIO ----------------

export async function saveWhiteboardToStudio(input: {
  sessionId: string;
  userId?: string | null;
  title?: string;
}): Promise<{ session: TutorSession; artifact: StudioArtifact }> {
  const uid = normalizeTutorUserId(input.userId);
  const session = await getTutorSession(input.sessionId, uid);
  if (!session) {
    throw new TutorNotFoundError("Tutor session not found.");
  }

  if (session.whiteboard_steps.length === 0) {
    throw new TutorValidationError(
      "No whiteboard steps to save yet. Solve a problem in Visual Step Solver first."
    );
  }

  const db = await getDbClient();
  const title = (
    input.title?.trim() ||
    session.title ||
    "Whiteboard Walkthrough"
  ).slice(0, 140);

  // Include both `steps` (WhiteboardStep[]) and `blocks` so 5E's StudioContentManager renders immediately.
  const payload = {
    title,
    sessionId: session.id,
    steps: session.whiteboard_steps,
    blocks: session.whiteboard_steps.map((s) => ({
      step: s.step_number,
      title: s.title,
      formulaOrDiagram: s.expression_or_diagram,
      explanation: s.explanation,
    })),
  };

  const maxRow = await db.queryOne<{ max_idx: number | string }>(
    "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM studio_artifacts WHERE subject_id = ?",
    [session.subject_id]
  );

  const artifactId = newId();
  const ts = nowIso();

  await db.execute(
    `INSERT INTO studio_artifacts (
      id, subject_id, chunk_id, artifact_type, title, payload_json,
      order_index, is_pinned, created_at, updated_at
    ) VALUES (?, ?, ?, 'whiteboard', ?, ?, ?, 0, ?, ?)`,
    [
      artifactId,
      session.subject_id,
      session.chunk_id,
      title,
      JSON.stringify(payload),
      Number(maxRow?.max_idx ?? -1) + 1,
      ts,
      ts,
    ]
  );

  const row = (await db.queryOne<StudioArtifactRow>(
    "SELECT * FROM studio_artifacts WHERE id = ?",
    [artifactId]
  ))!;

  return {
    session,
    artifact: mapStudioArtifactRow(row),
  };
}

// ---------------- LIVE LECTURE CAPTURE ENGINE ----------------

function normalizeLectureAudioMime(rawMime: string, fileName: string): string {
  const clean = (rawMime || "").split(";")[0].trim().toLowerCase();
  if (clean === "video/webm") return "audio/webm";
  if (clean === "audio/x-wav" || clean === "audio/wave") return "audio/wav";
  if (clean === "audio/mp3") return "audio/mpeg";
  if (clean && clean !== "application/octet-stream") return clean;

  const ext = path.extname(fileName || "").toLowerCase();
  switch (ext) {
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".mp4":
    case ".m4a":
      return "audio/mp4";
    case ".ogg":
      return "audio/ogg";
    case ".aac":
      return "audio/aac";
    case ".flac":
      return "audio/flac";
    default:
      return "audio/webm";
  }
}

function toMaterialLanguageMode(raw?: string | null): MaterialLanguageMode {
  const val = (raw || "").trim().toLowerCase();
  if (val === "english" || val === "english_only") return "english_only";
  if (val === "hindi_devanagari" || val === "hindi_only") return "hindi_only";
  return "bilingual";
}

export async function captureLiveLecture(input: {
  userId?: string | null;
  subjectId: string;
  audioBuffer: Buffer;
  mimeType: string;
  fileName: string;
  title?: string;
  languageMode?: string;
}): Promise<{
  session: TutorSession;
  source: Source;
  chunks: Chunk[];
  artifacts: StudioArtifact[];
}> {
  const uid = normalizeTutorUserId(input.userId);
  const subject = await getSubject(input.subjectId, uid);
  if (!subject) {
    throw new TutorNotFoundError("Subject not found.");
  }

  if (!input.audioBuffer || input.audioBuffer.length === 0) {
    throw new TutorValidationError("Uploaded audio recording is empty.");
  }
  if (input.audioBuffer.length > 25 * 1024 * 1024) {
    throw new TutorValidationError("Audio clip exceeds the 25 MB upload limit.");
  }

  const normalizedMime = normalizeLectureAudioMime(
    input.mimeType,
    input.fileName
  );
  const requestedTitle = input.title?.trim() || "";
  const rawLang =
    input.languageMode?.trim() ||
    (await getSetting("default_language", uid)) ||
    "english";
  const langInfo =
    LANGUAGE_MODE_MAP[rawLang as LanguageMode] || LANGUAGE_MODE_MAP.english;
  const domainInfo = DOMAIN_MAP[subject.domain_category] || DOMAIN_MAP.other;

  const systemInstruction = [
    `You are an elite Academic Lecture Capture & Structuring Engine in Study Studio.`,
    `Subject: "${subject.title}" (Objective: "${subject.objective}")`,
    `Domain (${domainInfo.label}): ${domainInfo.aiFraming}`,
    `Language (${langInfo.label}): ${langInfo.instruction}`,
    `Listen carefully to the entire lecture audio recording and produce a structured, faithful academic breakdown:`,
    `1. title: Clear lecture title${requestedTitle ? ` (incorporate user title "${requestedTitle}")` : ""}`,
    `2. summary_markdown: Clean executive summary + structured lecture notes in Markdown`,
    `3. chunks: 1 to 6 logical study chunks with { chapter_title, topic_title, content_markdown } capturing definitions, derivations, examples, and nuances verbatim/accurately without hallucinating facts not in the audio`,
    `4. key_takeaways: 4 to 8 crisp bullet takeaways`,
    `5. flashcards: 4 to 10 high-yield active-recall flashcards { front, back, hint }`,
  ].join("\n\n");

  const geminiSchema = {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      summary_markdown: { type: Type.STRING },
      chunks: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            chapter_title: { type: Type.STRING },
            topic_title: { type: Type.STRING },
            content_markdown: { type: Type.STRING },
          },
          required: ["chapter_title", "topic_title", "content_markdown"],
        },
      },
      key_takeaways: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      flashcards: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            front: { type: Type.STRING },
            back: { type: Type.STRING },
            hint: { type: Type.STRING },
          },
          required: ["front", "back"],
        },
      },
    },
    required: [
      "title",
      "summary_markdown",
      "chunks",
      "key_takeaways",
      "flashcards",
    ],
  };

  const rawJson = await runTutorAiCompletion({
    userId: uid,
    forceGemini: true,
    systemInstruction,
    messages: [
      {
        role: "user",
        text: requestedTitle
          ? `Transcribe and structure this lecture titled "${requestedTitle}" into clean study chunks, key takeaways, and flashcards.`
          : "Transcribe and structure this lecture recording into clean study chunks, key takeaways, and flashcards.",
        audioBase64: input.audioBuffer.toString("base64"),
        audioMimeType: normalizedMime,
      },
    ],
    temperature: 0.2,
    maxTokens: 4096,
    thinkingLevel: "LOW",
    geminiSchema,
  });

  const parsed = parseLectureCaptureResponse(
    rawJson,
    requestedTitle || `Lecture · ${input.fileName}`
  );
  const finalTitle = requestedTitle || parsed.title;
  const safeFileName = path.basename(input.fileName || "lecture.webm").slice(0, 100);
  const rawText = [
    parsed.summary_markdown,
    ...parsed.chunks.map(
      (c) => `## ${c.chapter_title} — ${c.topic_title}\n\n${c.content_markdown}`
    ),
  ].join("\n\n");

  const { source, chunks } = await createSourceWithChunks({
    subject_id: input.subjectId,
    title: finalTitle,
    source_type: "manual",
    original_ref: `lecture-capture://${safeFileName}`,
    raw_text: rawText,
    file_name: safeFileName,
    language_mode: toMaterialLanguageMode(rawLang),
    encoding_status: "clean",
    is_active: true,
    chunks: parsed.chunks,
  });

  const db = await getDbClient();
  const maxRow = await db.queryOne<{ max_idx: number | string }>(
    "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM studio_artifacts WHERE subject_id = ?",
    [input.subjectId]
  );
  let nextOrder = Number(maxRow?.max_idx ?? -1) + 1;
  const primaryChunkId = chunks[0]?.id ?? null;

  const takeawaysSection =
    parsed.key_takeaways.length > 0
      ? `\n\n### Key Takeaways\n${parsed.key_takeaways.map((k) => `- ${k}`).join("\n")}`
      : "";
  const lectureNotesMarkdown = `${parsed.summary_markdown}${takeawaysSection}`;

  const artifacts: StudioArtifact[] = [];
  const ts = nowIso();

  const notesArtifactId = newId();
  await db.execute(
    `INSERT INTO studio_artifacts (
      id, subject_id, chunk_id, artifact_type, title, payload_json,
      order_index, is_pinned, created_at, updated_at
    ) VALUES (?, ?, ?, 'lecture_notes', ?, ?, ?, 0, ?, ?)`,
    [
      notesArtifactId,
      input.subjectId,
      primaryChunkId,
      `${finalTitle} — Lecture Notes`,
      JSON.stringify({
        title: finalTitle,
        markdown: lectureNotesMarkdown,
        summary_markdown: parsed.summary_markdown,
        key_takeaways: parsed.key_takeaways,
        sourceId: source.id,
      }),
      nextOrder++,
      ts,
      ts,
    ]
  );
  const notesRow = (await db.queryOne<StudioArtifactRow>(
    "SELECT * FROM studio_artifacts WHERE id = ?",
    [notesArtifactId]
  ))!;
  artifacts.push(mapStudioArtifactRow(notesRow));

  if (parsed.flashcards.length > 0) {
    const cardsArtifactId = newId();
    await db.execute(
      `INSERT INTO studio_artifacts (
        id, subject_id, chunk_id, artifact_type, title, payload_json,
        order_index, is_pinned, created_at, updated_at
      ) VALUES (?, ?, ?, 'flashcards', ?, ?, ?, 0, ?, ?)`,
      [
        cardsArtifactId,
        input.subjectId,
        primaryChunkId,
        `${finalTitle} — Flashcards`,
        JSON.stringify({
          title: `${finalTitle} — Flashcards`,
          cards: parsed.flashcards,
          sourceId: source.id,
        }),
        nextOrder++,
        ts,
        ts,
      ]
    );
    const cardsRow = (await db.queryOne<StudioArtifactRow>(
      "SELECT * FROM studio_artifacts WHERE id = ?",
      [cardsArtifactId]
    ))!;
    artifacts.push(mapStudioArtifactRow(cardsRow));
  }

  // Create live_lecture audit row in tutor_sessions
  const sessionId = newId();
  const auditTurns: TutorTurn[] = [
    {
      id: newId(),
      role: "user",
      content_markdown: `Captured live lecture audio: **${safeFileName}** (${Math.max(1, Math.round(input.audioBuffer.length / 1024))} KB)`,
      created_at: ts,
    },
    {
      id: newId(),
      role: "tutor",
      content_markdown: lectureNotesMarkdown,
      created_at: nowIso(),
    },
  ];
  const sessionTs = nowIso();
  await db.execute(
    `INSERT INTO tutor_sessions (
      id, user_id, subject_id, chunk_id, mode, title, problem_image_asset_id,
      turns_json, diagnosed_mistakes_json, whiteboard_steps_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'live_lecture', ?, NULL, ?, '[]', '[]', ?, ?)`,
    [
      sessionId,
      uid,
      input.subjectId,
      primaryChunkId,
      finalTitle.slice(0, 140),
      JSON.stringify(auditTurns),
      sessionTs,
      sessionTs,
    ]
  );

  const session = (await getTutorSession(sessionId, uid))!;

  return {
    session,
    source,
    chunks,
    artifacts,
  };
}
