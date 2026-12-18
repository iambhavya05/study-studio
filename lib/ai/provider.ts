import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { GoogleGenAI, Modality, ThinkingLevel, Type } from "@google/genai";
import {
  AUDIO_DIR,
  getActiveUserScope,
  getProviderKeySettingName,
  getSetting,
  LOCAL_GUEST_USER_ID,
  VISUALS_DIR,
} from "@/lib/db";
import {
  consumeAiQuotaOrThrow,
  getManagedGeminiApiKey,
  isByokUser,
} from "./quota";
import {
  BLOOM_MAP,
  DOMAIN_MAP,
  LANGUAGE_MODE_MAP,
  SIMULATION_PERSONA_MAP,
} from "@/lib/domains";
import {
  AVAILABLE_GEMINI_MODELS,
  isValidAIProvider,
  normalizeDeprecatedGeminiModel,
  type AIProviderId,
} from "./models";
import type {
  VisualizeMode,
  VisualizePreset,
} from "@/types/study-studio-v4";
import type {
  BloomLevel,
  Chunk,
  DomainCategory,
  DoubtMessage,
  EvaluationDifficulty,
  EvaluationQuestion,
  LanguageMode,
  LiveSessionType,
  LiveTurn,
  QuestionType,
  SimulationRole,
  VisualMode,
  VisualStage,
} from "@/lib/types";

export { AVAILABLE_GEMINI_MODELS };

export class MissingApiKeyError extends Error {
  readonly code = "MISSING_API_KEY";
  constructor(
    message = "No AI API key or endpoint is configured. Open Settings to configure Gemini, OpenAI, Claude, or a Local Model."
  ) {
    super(message);
    this.name = "MissingApiKeyError";
  }
}

export class AIProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIProviderError";
  }
}

export interface ExplainSelectionInput {
  selectedText: string;
  surroundingChunkMarkdown: string;
  chapterTitle: string;
  topicTitle: string;
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
  languageMode: LanguageMode;
  customPrompt?: string;
}

export interface AnswerDoubtInput {
  question: string;
  history: Pick<DoubtMessage, "role" | "message_markdown">[];
  chunkMarkdown: string;
  chapterTitle: string;
  topicTitle: string;
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
}

export interface GenerateNotesInput {
  chunkMarkdown: string;
  chapterTitle: string;
  topicTitle: string;
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
}

export interface GenerateTopicMaterialInput {
  topicQuery: string;
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
}

export interface GenerateVisualsInput {
  subjectId: string;
  selectedText: string;
  surroundingChunkMarkdown: string;
  chapterTitle: string;
  topicTitle: string;
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
  languageMode: LanguageMode;
  mode: VisualMode;
  visualizeMode?: VisualizeMode;
  preset?: VisualizePreset;
  customPrompt?: string;
}

export interface GenerateBloomsTestInput {
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
  chunks: Pick<
    Chunk,
    "id" | "chapter_title" | "topic_title" | "content_markdown"
  >[];
  bloomLevels: BloomLevel[];
  difficulty: EvaluationDifficulty;
  questionCount: number;
  plannedDurationMin: number;
}

export interface GeneratedTestDraft {
  title: string;
  questions: {
    chunk_id: string;
    bloom_level: BloomLevel;
    question_type: QuestionType;
    prompt_markdown: string;
    options: string[] | null;
  }[];
}

export interface GradeEvaluationInput {
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
  difficulty: EvaluationDifficulty;
  plannedDurationSec: number;
  actualDurationSec: number;
  isOvertime: boolean;
  chunksById: Record<string, Chunk>;
  questions: EvaluationQuestion[];
}

export interface GradedEvaluationResult {
  mastery_score: number;
  time_value_score: number;
  overall_rating: number;
  ai_summary_markdown: string;
  questionGrades: {
    question_id: string;
    ai_score: number;
    ai_feedback_markdown: string;
    ideal_answer_markdown: string;
  }[];
}

export interface LiveSessionPromptInput {
  sessionType: LiveSessionType;
  simulationRole: SimulationRole | null;
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
  languageMode: LanguageMode;
  difficulty: EvaluationDifficulty;
  bloomLevels: BloomLevel[];
  chunks: Pick<
    Chunk,
    "id" | "chapter_title" | "topic_title" | "content_markdown"
  >[];
  plannedDurationSec: number;
}

export interface LiveTurnInput {
  systemPrompt: string;
  history: Pick<LiveTurn, "speaker" | "transcript_text">[];
  userText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  generateTtsReply?: boolean;
}

export interface LiveTurnResult {
  user_transcript: string;
  ai_reply_markdown: string;
  audioFileName: string | null;
}

export interface GradeLiveInterviewInput {
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
  sessionType: LiveSessionType;
  simulationRole: SimulationRole | null;
  difficulty: EvaluationDifficulty;
  bloomLevels: BloomLevel[];
  plannedDurationSec: number;
  actualDurationSec: number;
  chunks: Pick<
    Chunk,
    "id" | "chapter_title" | "topic_title" | "content_markdown"
  >[];
  turns: LiveTurn[];
}

export interface GradedLiveInterviewResult {
  mastery_score: number;
  clarity_score: number;
  time_value_score: number;
  overall_rating: number;
  ai_debrief_markdown: string;
  chunkScores: { chunk_id: string; score: number }[];
}

export interface TestConnectionParams {
  provider?: AIProviderId;
  apiKey?: string;
  model: string;
  baseUrl?: string;
}

export interface DraftObjectiveInput {
  subjectTitle: string;
  subjectObjective: string;
  domain: DomainCategory;
  materials: {
    id: string;
    title: string;
    source_type: string;
  }[];
  chunks: Pick<
    Chunk,
    "id" | "material_id" | "source_id" | "chapter_title" | "topic_title" | "media_start_sec" | "media_end_sec"
  >[];
}

export interface DraftObjectiveMilestone {
  title: string;
  description: string;
  target_bloom_level: BloomLevel;
  chunk_ids: string[];
  material_ids: string[];
}

export interface AIProvider {
  testConnection(
    params: TestConnectionParams
  ): Promise<{ ok: boolean; model: string; message: string }>;
  explainSelection(input: ExplainSelectionInput): Promise<string>;
  answerDoubt(input: AnswerDoubtInput): Promise<string>;
  generateChunkNotes(input: GenerateNotesInput): Promise<string>;
  ocrImageToMarkdown(params: {
    base64Data: string;
    mimeType: string;
    purpose: "source_page" | "handwritten_note" | "exam_answer";
    subjectTitle?: string;
    domain?: DomainCategory;
  }): Promise<string>;
  segmentTranscript(params: {
    rawTranscript: string;
    videoTitle: string;
    subjectTitle: string;
    domain: DomainCategory;
  }): Promise<string>;
  generateTopicMaterial(
    input: GenerateTopicMaterialInput
  ): Promise<{ title: string; markdown: string }>;
  generateProgressiveVisuals(
    input: GenerateVisualsInput
  ): Promise<VisualStage[]>;
  generateBloomsTest(
    input: GenerateBloomsTestInput
  ): Promise<GeneratedTestDraft>;
  gradeBloomsEvaluation(
    input: GradeEvaluationInput
  ): Promise<GradedEvaluationResult>;
  generateChunkTtsAudio(params: {
    chunkId: string;
    contentMarkdown: string;
    topicTitle: string;
  }): Promise<{ fileName: string; cached: boolean }>;
  buildLiveSessionSystemPrompt(input: LiveSessionPromptInput): string;
  getLiveSessionConnectionInfo(): Promise<{
    tokenOrKey: string;
    isEphemeral: boolean;
    liveModel: string;
  }>;
  answerLiveVoiceTurn(input: LiveTurnInput): Promise<LiveTurnResult>;
  gradeLiveInterview(
    input: GradeLiveInterviewInput
  ): Promise<GradedLiveInterviewResult>;
  draftSubjectObjectives(
    input: DraftObjectiveInput
  ): Promise<DraftObjectiveMilestone[]>;
}

interface ActiveAIConfig {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
  isByok?: boolean;
}

async function getActiveAIConfig(): Promise<ActiveAIConfig> {
  const rawProv = (await getSetting("ai_provider")) || "gemini";
  const provider: AIProviderId = isValidAIProvider(rawProv)
    ? rawProv
    : "gemini";
  const keySettingName = getProviderKeySettingName(provider);
  const [rawUserApiKey, rawModelSetting, rawBaseUrl] = await Promise.all([
    getSetting(keySettingName),
    getSetting("ai_model"),
    getSetting("local_base_url"),
  ]);
  const userApiKey = (rawUserApiKey || "").trim();
  const rawModel = (rawModelSetting || "gemini-helium").trim();
  const model =
    provider === "gemini"
      ? normalizeDeprecatedGeminiModel(rawModel)
      : rawModel;
  const baseUrl = (rawBaseUrl || "http://localhost:11434/v1").trim();

  if (provider === "openai_compatible") {
    if (!baseUrl) {
      throw new MissingApiKeyError(
        "No Local / Custom endpoint URL is configured. Open Settings to enter your Base URL (e.g., http://localhost:11434/v1)."
      );
    }
    return { provider, apiKey: userApiKey, model, baseUrl, isByok: true };
  }

  if (!userApiKey) {
    if (provider === "gemini") {
      const managedKey = getManagedGeminiApiKey();
      if (managedKey) {
        return { provider, apiKey: managedKey, model, baseUrl, isByok: false };
      }
    }
    const label =
      provider === "openai"
        ? "OpenAI"
        : provider === "anthropic"
          ? "Anthropic Claude"
          : "Gemini";
    throw new MissingApiKeyError(
      `No ${label} API key is configured. Open Settings to add your ${label} key.`
    );
  }

  return { provider, apiKey: userApiKey, model, baseUrl, isByok: true };
}

async function getGeminiKeyWithSource(): Promise<{
  apiKey: string;
  isByok: boolean;
} | null> {
  const userKey = ((await getSetting("gemini_api_key")) || "").trim();
  if (userKey) return { apiKey: userKey, isByok: true };
  const managedKey = getManagedGeminiApiKey();
  if (managedKey) return { apiKey: managedKey, isByok: false };
  return null;
}

async function getGeminiKeyOptional(): Promise<string | null> {
  return (await getGeminiKeyWithSource())?.apiKey ?? null;
}

function buildDomainSystemFrame(
  domain: DomainCategory,
  subjectTitle: string,
  subjectObjective: string
): string {
  const d = DOMAIN_MAP[domain] || DOMAIN_MAP.other;
  return [
    `You are an elite, intellectually rigorous study tutor inside Study Studio.`,
    `Subject: "${subjectTitle}"`,
    `Study Objective: "${subjectObjective}"`,
    `Domain (${d.group} — ${d.label}): ${d.subtitle}`,
    `Domain Instruction: ${d.aiFraming}`,
    `Always stay faithful to the learner's source text while surfacing true edge cases, underlying mechanisms, and crystal-clear mental models.`,
  ].join("\n");
}

function normalizeOpenAiBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

interface CompletionRequest {
  systemInstruction?: string;
  messages: {
    role: "user" | "assistant";
    text: string;
    imageBase64?: string;
    imageMimeType?: string;
    audioBase64?: string;
    audioMimeType?: string;
  }[];
  temperature?: number;
  maxTokens?: number;
  thinkingLevel?: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";
  geminiSchema?: Record<string, unknown>;
  jsonDescription?: string;
  forceConfig?: ActiveAIConfig;
  quotaContext?: { userId?: string | null; isByok?: boolean };
  skipQuota?: boolean;
}

function toGeminiThinkingLevel(
  level?: CompletionRequest["thinkingLevel"]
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

  if (!visible) {
    if (finishReason === "MAX_TOKENS") {
      throw new AIProviderError(
        "Gemini exhausted its output token budget before returning a visible response (MAX_TOKENS). Please retry."
      );
    }
    if (
      finishReason &&
      finishReason !== "STOP" &&
      finishReason !== "FINISH_REASON_UNSPECIFIED"
    ) {
      throw new AIProviderError(
        `Gemini stopped early without visible output (${finishReason}).`
      );
    }
  }

  return visible;
}

async function runModelCompletion(req: CompletionRequest): Promise<string> {
  const cfg = req.forceConfig ?? (await getActiveAIConfig());
  const hasAudio = req.messages.some((m) => Boolean(m.audioBase64));
  const rawScope =
    req.quotaContext?.userId !== undefined
      ? req.quotaContext.userId
      : getActiveUserScope();
  const effectiveUserId =
    typeof rawScope === "string" && rawScope.trim()
      ? rawScope.trim()
      : LOCAL_GUEST_USER_ID;

  // Audio clip inputs route through Gemini multimodal if available
  if (hasAudio && cfg.provider !== "gemini") {
    const geminiSource = await getGeminiKeyWithSource();
    if (!geminiSource) {
      throw new AIProviderError(
        "Voice clip transcription requires a Gemini API key in Settings, or type your message in Push-to-Talk."
      );
    }
    if (!req.skipQuota) {
      await consumeAiQuotaOrThrow({
        userId: effectiveUserId,
        isByok: req.quotaContext?.isByok ?? geminiSource.isByok,
      });
    }
    return runGeminiCompletion(
      {
        ...cfg,
        provider: "gemini",
        apiKey: geminiSource.apiKey,
        model: "gemini-helium",
        isByok: geminiSource.isByok,
      },
      req
    );
  }

  if (!req.skipQuota) {
    const effectiveIsByok =
      req.quotaContext?.isByok ??
      cfg.isByok ??
      (await isByokUser(effectiveUserId, cfg.provider));
    await consumeAiQuotaOrThrow({
      userId: effectiveUserId,
      isByok: effectiveIsByok,
    });
  }

  switch (cfg.provider) {
    case "gemini":
      return runGeminiCompletion(cfg, req);
    case "openai":
      return runOpenAICompatibleCompletion(
        "https://api.openai.com/v1",
        cfg.apiKey,
        cfg.model,
        req
      );
    case "openai_compatible":
      return runOpenAICompatibleCompletion(
        normalizeOpenAiBaseUrl(cfg.baseUrl),
        cfg.apiKey,
        cfg.model,
        req
      );
    case "anthropic":
      return runAnthropicCompletion(cfg.apiKey, cfg.model, req);
  }
}

async function runGeminiCompletion(
  cfg: ActiveAIConfig,
  req: CompletionRequest
): Promise<string> {
  const ai = new GoogleGenAI({ apiKey: cfg.apiKey });
  const contents = req.messages.map((m) => {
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

  const thinkingLevel = toGeminiThinkingLevel(req.thinkingLevel);
  const effectiveMaxOutputTokens =
    typeof req.maxTokens === "number"
      ? Math.max(req.maxTokens, 1024)
      : undefined;

  const res = await ai.models.generateContent({
    model: normalizeDeprecatedGeminiModel(cfg.model),
    contents,
    config: {
      ...(req.systemInstruction
        ? { systemInstruction: req.systemInstruction }
        : {}),
      ...(typeof req.temperature === "number"
        ? { temperature: req.temperature }
        : {}),
      ...(typeof effectiveMaxOutputTokens === "number"
        ? { maxOutputTokens: effectiveMaxOutputTokens }
        : {}),
      ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
      ...(req.geminiSchema
        ? {
            responseMimeType: "application/json",
            responseSchema: req.geminiSchema,
          }
        : {}),
    },
  });

  return extractGeminiVisibleText(res);
}

async function runOpenAICompatibleCompletion(
  baseUrl: string,
  apiKey: string,
  model: string,
  req: CompletionRequest
): Promise<string> {
  const sysText = req.jsonDescription
    ? `${req.systemInstruction || ""}\n\nIMPORTANT: Respond with ONLY valid JSON matching this schema (no markdown fences or extra commentary):\n${req.jsonDescription}`.trim()
    : req.systemInstruction;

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

  for (const m of req.messages) {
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

  const isReasoningModel = /^o[134]/i.test(model);
  const reasoningEffort =
    req.thinkingLevel === "MINIMAL" || req.thinkingLevel === "LOW"
      ? "low"
      : req.thinkingLevel === "MEDIUM"
        ? "medium"
        : req.thinkingLevel === "HIGH"
          ? "high"
          : undefined;
  const effectiveReasoningMaxTokens = isReasoningModel
    ? Math.max(
        req.maxTokens ?? 4096,
        req.thinkingLevel === "HIGH"
          ? 16384
          : req.thinkingLevel === "MEDIUM"
            ? 8192
            : 4096
      )
    : req.maxTokens;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const buildPayload = (withJsonFormat: boolean) => ({
    model,
    messages,
    ...(!isReasoningModel && typeof req.temperature === "number"
      ? { temperature: req.temperature }
      : {}),
    ...(isReasoningModel && reasoningEffort
      ? { reasoning_effort: reasoningEffort }
      : {}),
    ...(typeof effectiveReasoningMaxTokens === "number"
      ? isReasoningModel
        ? { max_completion_tokens: effectiveReasoningMaxTokens }
        : { max_tokens: effectiveReasoningMaxTokens }
      : {}),
    ...(withJsonFormat && req.jsonDescription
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

  let res = await fetchWithTimeout(Boolean(req.jsonDescription));

  // Some local OpenAI-compatible servers reject response_format: json_object
  if (!res.ok && res.status === 400 && req.jsonDescription) {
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

const ANTHROPIC_ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

type AnthropicContentBlock =
  | {
      type: "image";
      source: {
        type: "base64";
        media_type: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
        data: string;
      };
    }
  | { type: "text"; text: string };

async function runAnthropicCompletion(
  apiKey: string,
  model: string,
  req: CompletionRequest
): Promise<string> {
  const sysText = req.jsonDescription
    ? `${req.systemInstruction || ""}\n\nIMPORTANT: Return ONLY valid JSON matching this schema (no markdown code fences):\n${req.jsonDescription}`.trim()
    : req.systemInstruction;

  const messages: { role: "user" | "assistant"; content: AnthropicContentBlock[] }[] = [];

  for (const m of req.messages) {
    const blocks: AnthropicContentBlock[] = [];
    if (m.imageBase64 && m.imageMimeType) {
      const normalizedMime =
        m.imageMimeType.toLowerCase() === "image/jpg"
          ? "image/jpeg"
          : m.imageMimeType.toLowerCase();
      if (!ANTHROPIC_ALLOWED_IMAGE_TYPES.has(normalizedMime)) {
        throw new AIProviderError(
          `Anthropic Vision does not support image type "${m.imageMimeType}". Use JPEG, PNG, GIF, or WebP.`
        );
      }
      blocks.push({
        type: "image",
        source: {
          type: "base64",
          media_type: normalizedMime as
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
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: req.maxTokens ?? 4096,
        ...(sysText ? { system: sysText } : {}),
        ...(typeof req.temperature === "number"
          ? { temperature: req.temperature }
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
  const textParts = (data.content || [])
    .filter((b) => b.type === "text" && b.text)
    .map((b) => b.text!);
  return textParts.join("\n").trim();
}

class UnifiedAIProvider implements AIProvider {
  async testConnection(
    params: TestConnectionParams
  ): Promise<{ ok: boolean; model: string; message: string }> {
    const storedProvider = await getSetting("ai_provider");
    const provider: AIProviderId =
      params.provider && isValidAIProvider(params.provider)
        ? params.provider
        : isValidAIProvider(storedProvider)
          ? (storedProvider as AIProviderId)
          : "gemini";

    const keyName = getProviderKeySettingName(provider);
    const [storedKey, storedBaseUrl] = await Promise.all([
      getSetting(keyName),
      getSetting("local_base_url"),
    ]);
    const apiKey = (params.apiKey?.trim() || storedKey || "").trim();
    const rawModel = params.model.trim() || "gemini-helium";
    const model =
      provider === "gemini"
        ? normalizeDeprecatedGeminiModel(rawModel)
        : rawModel;
    const baseUrl = (
      params.baseUrl?.trim() ||
      storedBaseUrl ||
      "http://localhost:11434/v1"
    ).trim();

    if (provider !== "openai_compatible" && !apiKey) {
      return {
        ok: false,
        model,
        message: `Please enter an API key for ${provider}.`,
      };
    }

    try {
      const text = await runModelCompletion({
        forceConfig: {
          provider,
          apiKey,
          model,
          baseUrl,
          isByok:
            provider === "openai_compatible" ||
            Boolean(params.apiKey?.trim()) ||
            (storedKey || "").trim().length > 0,
        },
        messages: [{ role: "user", text: "Reply with exactly: OK" }],
        temperature: 0,
        maxTokens: 1024,
        thinkingLevel: "LOW",
      });

      if (!text) {
        return {
          ok: false,
          model,
          message: `Connected to ${model}, but the model returned an empty visible response.`,
        };
      }
      const snippet = text.replace(/\s+/g, " ").slice(0, 80);
      return {
        ok: true,
        model,
        message: `Connected to ${model} (${provider}) — Reply: "${snippet}"`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[AI Test Connection Failed] (${provider}/${model}):`, err);
      return { ok: false, model, message: `Connection failed: ${msg}` };
    }
  }

  async explainSelection(input: ExplainSelectionInput): Promise<string> {
    const lang = LANGUAGE_MODE_MAP[input.languageMode] || LANGUAGE_MODE_MAP.english;
    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `Language Requirement (${lang.label}): ${lang.instruction}`,
      `Format your response in clean Markdown with short scannable sections: a direct plain-language intuition, key mechanism/logic, and one concrete takeaway or example.`,
    ].join("\n\n");

    const customNote = (input.customPrompt || "").trim();
    const prompt = [
      `Chapter: ${input.chapterTitle}`,
      `Topic: ${input.topicTitle}`,
      ``,
      `Highlighted Excerpt to Explain:`,
      `> ${input.selectedText}`,
      ...(customNote ? [``, `Specific Learner Question / Instruction:`, customNote] : []),
      ``,
      `Surrounding Chunk Context:`,
      input.surroundingChunkMarkdown,
    ].join("\n");

    const out = await runModelCompletion({
      systemInstruction,
      messages: [{ role: "user", text: prompt }],
      temperature: 0.35,
      thinkingLevel: "LOW",
      maxTokens: 2048,
    });
    if (!out) {
      throw new AIProviderError("AI returned an empty explanation.");
    }
    return out;
  }

  async answerDoubt(input: AnswerDoubtInput): Promise<string> {
    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `The learner is actively cross-questioning and testing their understanding of a single bite-sized study chunk.`,
      `Encourage critical inquiry: if the source text has an ambiguity, edge case, or unstated assumption, point it out honestly instead of blindly agreeing.`,
      `Current Chunk (${input.chapterTitle} — ${input.topicTitle}):\n${input.chunkMarkdown}`,
    ].join("\n\n");

    const messages = [
      ...input.history.map((msg) => ({
        role: msg.role,
        text: msg.message_markdown,
      })),
      { role: "user" as const, text: input.question },
    ];

    const out = await runModelCompletion({
      systemInstruction,
      messages,
      temperature: 0.4,
      thinkingLevel: "LOW",
      maxTokens: 4096,
    });
    if (!out) {
      throw new AIProviderError("AI returned an empty reply.");
    }
    return out;
  }

  async generateChunkNotes(input: GenerateNotesInput): Promise<string> {
    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `Create crisp, high-signal study notes in Markdown for the chunk below.`,
      `Structure with: ### Key Takeaways (bullet points), ### Core Terms & Rules (if applicable), and ### Active Recall Prompt (1–2 quick self-test questions with concise answers hidden or below).`,
    ].join("\n\n");

    const out = await runModelCompletion({
      systemInstruction,
      messages: [
        {
          role: "user",
          text: `Chapter: ${input.chapterTitle}\nTopic: ${input.topicTitle}\n\n${input.chunkMarkdown}`,
        },
      ],
      temperature: 0.25,
      thinkingLevel: "LOW",
      maxTokens: 4096,
    });
    if (!out) {
      throw new AIProviderError("AI returned empty notes.");
    }
    return out;
  }

  async ocrImageToMarkdown(params: {
    base64Data: string;
    mimeType: string;
    purpose: "source_page" | "handwritten_note" | "exam_answer";
    subjectTitle?: string;
    domain?: DomainCategory;
  }): Promise<string> {
    const instruction =
      params.purpose === "exam_answer"
        ? "Transcribe the student's handwritten exam answer faithfully into clean Markdown, preserving equations, step-by-step derivations, diagrams (described concisely), and bullet points. Do not add answers or corrections."
        : params.purpose === "handwritten_note"
          ? "Transcribe all handwritten notes, diagrams (as concise text/bullet descriptions), equations, and annotations from this image into clean, faithful Markdown. Do not invent content not visible in the image."
          : "Extract all readable text, headings, lists, and tables from this book page or slide image into clean, structured Markdown. Preserve headings with # and ##. Do not add commentary.";

    const out = await runModelCompletion({
      messages: [
        {
          role: "user",
          text: instruction,
          imageBase64: params.base64Data,
          imageMimeType: params.mimeType,
        },
      ],
      temperature: 0.1,
      thinkingLevel: "LOW",
      maxTokens: 4096,
    });

    if (!out) {
      throw new AIProviderError("OCR could not extract text from the image.");
    }
    return out;
  }

  async segmentTranscript(params: {
    rawTranscript: string;
    videoTitle: string;
    subjectTitle: string;
    domain: DomainCategory;
  }): Promise<string> {
    const systemInstruction = `Clean and structure this YouTube video transcript into readable Markdown organized into chapters (# Chapter Title) and bite-sized topics (## Topic Title, ~350-500 words each). Fix punctuation and transcription typos while keeping all substantive facts intact. CRITICAL: Preserve the inline timestamp markers like **[m:ss]** or **[h:mm:ss]** at the start of sections and paragraphs so the learner can jump directly to that moment in the video. Do not summarize away important details.`;

    const out = await runModelCompletion({
      systemInstruction,
      messages: [
        {
          role: "user",
          text: `Subject: ${params.subjectTitle}\nVideo Title: ${params.videoTitle}\n\nRaw Transcript:\n${params.rawTranscript.slice(0, 60000)}`,
        },
      ],
      temperature: 0.2,
      thinkingLevel: "LOW",
      maxTokens: 8192,
    });
    return out || params.rawTranscript;
  }

  async generateTopicMaterial(
    input: GenerateTopicMaterialInput
  ): Promise<{ title: string; markdown: string }> {
    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `Generate comprehensive, well-structured reference study material in Markdown on the requested topic.`,
      `Organize it into logical chapters (# Chapter) and sections (## Topic), each rich enough for deep study (~400–550 words per section), with accurate mechanisms, definitions, and concrete examples.`,
    ].join("\n\n");

    const markdown = await runModelCompletion({
      systemInstruction,
      messages: [
        {
          role: "user",
          text: `Generate structured study reference material for: "${input.topicQuery}"`,
        },
      ],
      temperature: 0.3,
      thinkingLevel: "MEDIUM",
      maxTokens: 8192,
    });

    if (!markdown) {
      throw new AIProviderError("AI returned empty reference material.");
    }
    return { title: input.topicQuery, markdown };
  }

  async generateProgressiveVisuals(
    input: GenerateVisualsInput
  ): Promise<VisualStage[]> {
    const lang = LANGUAGE_MODE_MAP[input.languageMode] || LANGUAGE_MODE_MAP.english;
    const customDirective = (input.customPrompt || "").trim();
    const resolvedPreset: VisualizePreset =
      input.preset ||
      (input.mode === "storyboard_frames"
        ? "storyboard_frames"
        : "auto_best_fit");
    const isStoryboard =
      input.mode === "storyboard_frames" ||
      resolvedPreset === "storyboard_frames";

    const presetDirectives: Record<VisualizePreset, string> = {
      auto_best_fit: [
        `Preset Style: Auto (Best Fit).`,
        `Analyze the passage structure (process, hierarchy, comparison, chronology, or mechanism) and pick the clearest visual representation across 3 to 5 progressive stages ("Words -> Sentences -> Paragraph").`,
        `Prefer Mermaid flowchart ("flowchart LR" or "flowchart TD") for causal chains/processes, or clean inline SVG (<svg viewBox="0 0 640 360">) for structural models, comparisons, timelines, or analogies.`,
      ].join(" "),
      storyboard_frames: [
        `Preset Style: Storyboard Frames.`,
        `Illustrate the passage unfolding scene-by-scene across 3 to 5 sequential visual storyboard frames.`,
      ].join(" "),
      step_flowchart: [
        `Preset Style: Step-by-Step Flowchart.`,
        `Represent the passage as a progressive step-by-step process or decision flowchart across 3 to 5 stages, building from initial trigger/inputs to decision branches and final outcome.`,
        `Use diagram_kind "mermaid" with "flowchart TD" or "flowchart LR" and plain-text node labels (NO HTML tags like <br/> or <b> inside node text), OR a crisp inline SVG flowchart with numbered step boxes and directional arrows.`,
      ].join(" "),
      mind_map: [
        `Preset Style: Mind Map.`,
        `Represent the passage as a radial or hierarchical Mind Map across 3 to 5 progressive stages: Stage 1 establishes the central core concept; Stage 2 adds primary branches; Stages 3+ expand sub-branches, key terms, and cross-links.`,
        `Use clean inline SVG (<svg viewBox="0 0 640 360">) with a central node and radiating branches (or Mermaid "flowchart TD" tree with plain-text labels — do NOT use Mermaid "mindmap" syntax because htmlLabels is disabled).`,
      ].join(" "),
      comparison_table: [
        `Preset Style: Comparison Table.`,
        `Represent the passage as a structured side-by-side Comparison Matrix/Table across 3 to 5 progressive stages, contrasting entities, attributes, pros/cons, rules, or before/after states row by row.`,
        `Use clean inline SVG (<svg viewBox="0 0 640 360">) with aligned column headers, row dividers, badges, and high-contrast <text> cells.`,
      ].join(" "),
      timeline: [
        `Preset Style: Timeline.`,
        `Represent the passage as a chronological or ordered Timeline across 3 to 5 progressive stages, plotting milestones, phases, or historical/sequential events along a clear horizontal or vertical track.`,
        `Use clean inline SVG (<svg viewBox="0 0 640 360">) with a spine/axis, milestone markers, and concise labels (or Mermaid "flowchart LR" milestone chain with plain-text labels — do NOT use Mermaid "timeline" syntax).`,
      ].join(" "),
      real_world_analogy: [
        `Preset Style: Real-World Analogy.`,
        `Teach the passage through a concrete, memorable Real-World Analogy across 3 to 5 progressive stages: map each abstract term/mechanism on one side to an everyday physical object or scenario on the other.`,
        `Use clean inline SVG (<svg viewBox="0 0 640 360">) split into "Concept" and "Everyday Analogy" panels connected by explicit mapping arrows.`,
      ].join(" "),
    };

    const mermaidSafetyRules = [
      `Rendering compatibility rules (CRITICAL):`,
      `- Mermaid runs with securityLevel: "strict" and flowchart: { htmlLabels: false }. Therefore, ONLY use "flowchart TD" or "flowchart LR" for Mermaid diagrams, wrap labels in quotes if they contain punctuation, and NEVER use HTML tags (<br>, <b>, <i>, <span>) inside Mermaid labels.`,
      `- For inline SVG (<svg viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg">...</svg>), use explicit SVG attributes (fill, stroke, font-size, font-family, text-anchor) instead of CSS style="..." attributes, and NEVER include <script> or <foreignObject> tags.`,
    ].join("\n");

    const customSection = customDirective
      ? `USER VISUALIZATION DIRECTIVE (HIGHEST PRIORITY — follow this user instruction faithfully while returning valid VisualStage[] JSON):\n"""\n${customDirective}\n"""`
      : null;

    if (!isStoryboard) {
      const systemInstruction = [
        buildDomainSystemFrame(
          input.domain,
          input.subjectTitle,
          input.subjectObjective
        ),
        `You are building a "Words -> Sentences -> Paragraphs" Progressive Visual Concept Builder.`,
        presetDirectives[resolvedPreset],
        customSection,
        `Break the selected passage into 3 to 5 cumulative visual stages:`,
        `- Stage 1 (Core Words/Terms): Map the 2–4 foundational terms/entities.`,
        `- Stage 2 (Sentence Connection): Connect those terms to show the first sentence's causal or structural relationship.`,
        `- Stages 3+ (Full Paragraph Synthesis): Layer each subsequent sentence/mechanism into the complete mental model.`,
        `Caption Language Requirement (${lang.label}): ${lang.instruction}`,
        `For each stage, output valid clean inline SVG (<svg viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg">...</svg>) OR clean Mermaid flowchart code (e.g. "flowchart LR ...").`,
        mermaidSafetyRules,
      ]
        .filter(Boolean)
        .join("\n\n");

      const geminiSchema = {
        type: Type.OBJECT,
        properties: {
          stages: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                step_index: { type: Type.INTEGER },
                stage_label: { type: Type.STRING },
                text_segment: { type: Type.STRING },
                caption: { type: Type.STRING },
                diagram_kind: { type: Type.STRING, enum: ["svg", "mermaid"] },
                svg_or_mermaid_code: { type: Type.STRING },
              },
              required: [
                "step_index",
                "stage_label",
                "text_segment",
                "caption",
                "diagram_kind",
                "svg_or_mermaid_code",
              ],
            },
          },
        },
        required: ["stages"],
      };

      const raw = await runModelCompletion({
        systemInstruction,
        messages: [
          {
            role: "user",
            text: [
              `Chapter: ${input.chapterTitle}`,
              `Topic: ${input.topicTitle}`,
              `Visualization Mode: ${input.visualizeMode || "auto"} | Preset: ${resolvedPreset}`,
              customDirective
                ? `User Custom Visualization Prompt: ${customDirective}`
                : null,
              `Target Passage to Visualize:\n"""\n${input.selectedText}\n"""`,
              `Surrounding Chunk Context:\n${input.surroundingChunkMarkdown.slice(0, 4000)}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
          },
        ],
        temperature: 0.3,
        thinkingLevel: "LOW",
        maxTokens: 8192,
        geminiSchema,
        jsonDescription: `{ "stages": [{ "step_index": 0, "stage_label": "string", "text_segment": "string", "caption": "string", "diagram_kind": "svg" | "mermaid", "svg_or_mermaid_code": "string" }] }`,
      });

      const parsed = parseJsonSafe<{
        stages?: {
          step_index?: number;
          stage_label?: string;
          text_segment?: string;
          caption?: string;
          diagram_kind?: "svg" | "mermaid";
          svg_or_mermaid_code?: string;
        }[];
      }>(raw);

      const rawStages = parsed?.stages || [];
      if (rawStages.length === 0) {
        throw new AIProviderError(
          "Model returned an invalid progressive diagram structure."
        );
      }

      return rawStages.map((s, idx) => {
        const code = sanitizeVisualCode(s.svg_or_mermaid_code || "");
        const kind: "svg" | "mermaid" =
          s.diagram_kind === "mermaid" && !code.trim().startsWith("<svg")
            ? "mermaid"
            : "svg";
        return {
          step_index: idx,
          stage_label: s.stage_label || `Stage ${idx + 1}`,
          text_segment: s.text_segment || input.selectedText,
          caption: s.caption || "",
          diagram_kind: kind,
          svg_or_mermaid_code:
            code ||
            buildFallbackSvg(
              s.stage_label || `Stage ${idx + 1}`,
              s.text_segment || input.selectedText,
              s.caption || "",
              idx + 1,
              rawStages.length
            ),
          image_path: null,
        };
      });
    }

    // Mode 2: Storyboard Frames
    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `Create a 3 to 5 frame educational storyboard showing the target passage unfolding step by step ("Words -> Sentences -> Paragraph").`,
      presetDirectives.storyboard_frames,
      customSection,
      `Caption Language Requirement (${lang.label}): ${lang.instruction}`,
      `For each frame return stage_label, text_segment, caption, image_prompt, and fallback_svg (valid inline <svg viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg">...</svg> with explicit SVG attributes and no <script>, <foreignObject>, or style="..." attributes).`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const storyboardSchema = {
      type: Type.OBJECT,
      properties: {
        frames: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              step_index: { type: Type.INTEGER },
              stage_label: { type: Type.STRING },
              text_segment: { type: Type.STRING },
              caption: { type: Type.STRING },
              image_prompt: { type: Type.STRING },
              fallback_svg: { type: Type.STRING },
            },
            required: [
              "step_index",
              "stage_label",
              "text_segment",
              "caption",
              "image_prompt",
              "fallback_svg",
            ],
          },
        },
      },
      required: ["frames"],
    };

    const planRaw = await runModelCompletion({
      systemInstruction,
      messages: [
        {
          role: "user",
          text: [
            `Chapter: ${input.chapterTitle}`,
            `Topic: ${input.topicTitle}`,
            customDirective
              ? `User Custom Visualization Prompt: ${customDirective}`
              : null,
            `Target Passage:\n"""\n${input.selectedText}\n"""`,
            `Context:\n${input.surroundingChunkMarkdown.slice(0, 3500)}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
      temperature: 0.35,
      thinkingLevel: "LOW",
      maxTokens: 8192,
      geminiSchema: storyboardSchema,
      jsonDescription: `{ "frames": [{ "step_index": 0, "stage_label": "string", "text_segment": "string", "caption": "string", "image_prompt": "string", "fallback_svg": "<svg ...></svg>" }] }`,
    });

    const parsedPlan = parseJsonSafe<{
      frames?: {
        step_index?: number;
        stage_label?: string;
        text_segment?: string;
        caption?: string;
        image_prompt?: string;
        fallback_svg?: string;
      }[];
    }>(planRaw);

    const frames = parsedPlan?.frames || [];
    if (frames.length === 0) {
      throw new AIProviderError("Model returned empty storyboard frames.");
    }

    const visualBatchId = crypto.randomUUID();
    const subjectVisualDir = path.join(VISUALS_DIR, input.subjectId);
    if (!fs.existsSync(subjectVisualDir)) {
      fs.mkdirSync(subjectVisualDir, { recursive: true });
    }

    const geminiKey = await getGeminiKeyOptional();
    let imageGenAvailable = Boolean(geminiKey);
    const geminiAi = geminiKey ? new GoogleGenAI({ apiKey: geminiKey }) : null;
    const storyboardImageModels = [
      "gemini-3.1-flash-image",
      "gemini-nano-banana-2.1",
    ];
    const stages: VisualStage[] = [];

    for (let idx = 0; idx < frames.length; idx++) {
      const f = frames[idx];
      let savedImageRel: string | null = null;

      if (imageGenAvailable && geminiAi && f.image_prompt) {
        let generated = false;
        for (const imgModel of storyboardImageModels) {
          try {
            const imgRes = await geminiAi.models.generateContent({
              model: imgModel,
              contents: f.image_prompt,
              config: {
                responseModalities: [Modality.IMAGE],
              },
            });
            const parts = imgRes.candidates?.[0]?.content?.parts || [];
            const imagePart = parts.find(
              (p) => (p as { inlineData?: { data?: string } }).inlineData?.data
            ) as { inlineData?: { data?: string; mimeType?: string } } | undefined;
            const b64 = imagePart?.inlineData?.data;
            if (b64) {
              const ext = imagePart?.inlineData?.mimeType?.includes("jpeg")
                ? "jpg"
                : "png";
              const fileName = `${visualBatchId}-frame-${idx + 1}.${ext}`;
              const absPath = path.join(subjectVisualDir, fileName);
              fs.writeFileSync(absPath, Buffer.from(b64, "base64"));
              savedImageRel = `${input.subjectId}/${fileName}`;
              generated = true;
              break;
            }
          } catch {
            // Try next storyboard image model or fall back to clean vector SVG
          }
        }
        if (!generated && idx === 0) {
          imageGenAvailable = false;
        }
      }

      const cleanSvg = sanitizeVisualCode(f.fallback_svg || "");
      stages.push({
        step_index: idx,
        stage_label: f.stage_label || `Frame ${idx + 1}`,
        text_segment: f.text_segment || input.selectedText,
        caption: f.caption || "",
        diagram_kind: "svg",
        svg_or_mermaid_code: cleanSvg.startsWith("<svg")
          ? cleanSvg
          : buildFallbackSvg(
              f.stage_label || `Frame ${idx + 1}`,
              f.text_segment || input.selectedText,
              f.caption || "",
              idx + 1,
              frames.length
            ),
        image_path: savedImageRel,
      });
    }

    return stages;
  }

  async generateBloomsTest(
    input: GenerateBloomsTestInput
  ): Promise<GeneratedTestDraft> {
    const bloomDefs = input.bloomLevels
      .map((b) => `- ${b}: ${BLOOM_MAP[b]?.description || b}`)
      .join("\n");

    const chunksPayload = input.chunks
      .map(
        (c) =>
          `[CHUNK_ID: ${c.id}] (${c.chapter_title} — ${c.topic_title})\n${c.content_markdown}`
      )
      .join("\n\n---\n\n")
      .slice(0, 50000);

    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `You are designing a rigorous, timed Bloom's Taxonomy evaluation strictly grounded in the provided study chunks.`,
      `Selected Bloom's Taxonomy Levels:\n${bloomDefs}`,
      `Difficulty: ${input.difficulty.toUpperCase()}. Planned duration: ${input.plannedDurationMin} minutes.`,
      `Generate exactly ${input.questionCount} questions distributed evenly across the selected Bloom's levels and chunks.`,
      `Rules: Every chunk_id MUST be one of the supplied CHUNK_IDs. Every bloom_level MUST be one of: ${input.bloomLevels.join(", ")}. For 'mcq' include 4 options; for 'short_answer'/'long_case' set options to null.`,
    ].join("\n\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              chunk_id: { type: Type.STRING },
              bloom_level: { type: Type.STRING, enum: input.bloomLevels },
              question_type: {
                type: Type.STRING,
                enum: ["mcq", "short_answer", "long_case"],
              },
              prompt_markdown: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                nullable: true,
              },
            },
            required: [
              "chunk_id",
              "bloom_level",
              "question_type",
              "prompt_markdown",
            ],
          },
        },
      },
      required: ["title", "questions"],
    };

    const raw = await runModelCompletion({
      systemInstruction,
      messages: [
        {
          role: "user",
          text: `Generate ${input.questionCount} questions from these syllabus chunks:\n\n${chunksPayload}`,
        },
      ],
      temperature: 0.35,
      thinkingLevel: "MEDIUM",
      maxTokens: 8192,
      geminiSchema: schema,
      jsonDescription: `{ "title": "string", "questions": [{ "chunk_id": "string", "bloom_level": "${input.bloomLevels.join('" | "')}", "question_type": "mcq" | "short_answer" | "long_case", "prompt_markdown": "string", "options": ["A", "B", "C", "D"] | null }] }`,
    });

    const parsed = parseJsonSafe<{
      title?: string;
      questions?: {
        chunk_id?: string;
        bloom_level?: BloomLevel;
        question_type?: QuestionType;
        prompt_markdown?: string;
        options?: string[] | null;
      }[];
    }>(raw);

    const rawQuestions = parsed?.questions || [];
    if (rawQuestions.length === 0) {
      throw new AIProviderError(
        "Model failed to generate valid Bloom's evaluation questions."
      );
    }

    const validChunkIds = new Set(input.chunks.map((c) => c.id));
    const validBlooms = new Set(input.bloomLevels);

    const normalizedQuestions = rawQuestions
      .slice(0, input.questionCount)
      .map((q, idx) => {
        const fallbackChunk = input.chunks[idx % input.chunks.length].id;
        const chunk_id =
          q.chunk_id && validChunkIds.has(q.chunk_id)
            ? q.chunk_id
            : fallbackChunk;
        const bloom_level: BloomLevel =
          q.bloom_level && validBlooms.has(q.bloom_level)
            ? q.bloom_level
            : input.bloomLevels[idx % input.bloomLevels.length];
        let question_type: QuestionType =
          q.question_type === "mcq" ||
          q.question_type === "short_answer" ||
          q.question_type === "long_case"
            ? q.question_type
            : "short_answer";
        const options: string[] | null =
          question_type === "mcq" &&
          Array.isArray(q.options) &&
          q.options.length >= 2
            ? q.options.slice(0, 6).map(String)
            : null;
        if (question_type === "mcq" && !options) {
          question_type = "short_answer";
        }
        return {
          chunk_id,
          bloom_level,
          question_type,
          prompt_markdown:
            (q.prompt_markdown || "").trim() ||
            `Explain the core concept from this section (${bloom_level}).`,
          options,
        };
      });

    return {
      title:
        (parsed?.title || "").trim() ||
        `${input.subjectTitle} — ${input.difficulty} Evaluation`,
      questions: normalizedQuestions,
    };
  }

  async gradeBloomsEvaluation(
    input: GradeEvaluationInput
  ): Promise<GradedEvaluationResult> {
    const qaPayload = input.questions.map((q) => {
      const src = input.chunksById[q.chunk_id];
      return {
        question_id: q.id,
        bloom_level: q.bloom_level,
        question_type: q.question_type,
        time_spent_sec: q.time_spent_sec,
        prompt_markdown: q.prompt_markdown,
        options: q.options,
        user_answer: q.user_answer_text || "(No answer provided)",
        source_chunk_title: src
          ? `${src.chapter_title} — ${src.topic_title}`
          : "Unknown",
        source_chunk_excerpt: src ? src.content_markdown.slice(0, 2200) : "",
      };
    });

    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `You are an objective, strict academic grader evaluating a timed Bloom's Taxonomy assessment.`,
      `Score each question 0–100 strictly against the source chunk and target Bloom's cognitive level. Unanswered = 0.`,
      `Also provide time_value_adjustment (-10 to +10) and ai_summary_markdown.`,
    ].join("\n\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        ai_summary_markdown: { type: Type.STRING },
        time_value_adjustment: { type: Type.NUMBER },
        questionGrades: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              question_id: { type: Type.STRING },
              ai_score: { type: Type.NUMBER },
              ai_feedback_markdown: { type: Type.STRING },
              ideal_answer_markdown: { type: Type.STRING },
            },
            required: [
              "question_id",
              "ai_score",
              "ai_feedback_markdown",
              "ideal_answer_markdown",
            ],
          },
        },
      },
      required: ["ai_summary_markdown", "questionGrades"],
    };

    const raw = await runModelCompletion({
      systemInstruction,
      messages: [
        {
          role: "user",
          text: JSON.stringify({
            difficulty: input.difficulty,
            planned_duration_sec: input.plannedDurationSec,
            actual_duration_sec: input.actualDurationSec,
            is_overtime: input.isOvertime,
            items: qaPayload,
          }),
        },
      ],
      temperature: 0.15,
      thinkingLevel: "MEDIUM",
      maxTokens: 8192,
      geminiSchema: schema,
      jsonDescription: `{ "ai_summary_markdown": "string", "time_value_adjustment": number, "questionGrades": [{ "question_id": "string", "ai_score": number, "ai_feedback_markdown": "string", "ideal_answer_markdown": "string" }] }`,
    });

    if (!raw || !raw.trim()) {
      throw new AIProviderError(
        "AI grader returned an empty response. Your answers are preserved—please retry submission."
      );
    }

    const parsed = parseJsonSafe<{
      ai_summary_markdown?: string;
      time_value_adjustment?: number;
      questionGrades?: {
        question_id?: string;
        ai_score?: number;
        ai_feedback_markdown?: string;
        ideal_answer_markdown?: string;
      }[];
    }>(raw);

    if (
      !parsed ||
      !Array.isArray(parsed.questionGrades) ||
      (input.questions.length > 0 && parsed.questionGrades.length === 0)
    ) {
      throw new AIProviderError(
        "AI grader returned an invalid or truncated grading payload. Your answers are preserved—please retry submission."
      );
    }

    const gradeMap = new Map(
      parsed.questionGrades.map((g) => [g.question_id || "", g])
    );

    const questionGrades = input.questions.map((q, idx) => {
      const positional =
        parsed.questionGrades!.length === input.questions.length
          ? parsed.questionGrades![idx]
          : undefined;
      const g = gradeMap.get(q.id) ?? positional;
      const hasAnswer = q.user_answer_text.trim().length > 0;
      const hasValidScore =
        g && typeof g.ai_score === "number" && Number.isFinite(g.ai_score);

      if (hasAnswer && !hasValidScore) {
        throw new AIProviderError(
          "AI grader omitted scores for one or more answered questions. Your answers are preserved—please retry submission."
        );
      }

      const rawScore = hasValidScore ? g!.ai_score! : 0;
      return {
        question_id: q.id,
        ai_score: Math.min(100, Math.max(0, Math.round(rawScore))),
        ai_feedback_markdown:
          g?.ai_feedback_markdown ||
          (hasAnswer
            ? "Evaluated against source text."
            : "No answer was submitted for this question."),
        ideal_answer_markdown:
          g?.ideal_answer_markdown || "Refer to the linked source chunk.",
      };
    });

    let weightedSum = 0;
    let totalWeight = 0;
    input.questions.forEach((q, idx) => {
      const weight =
        q.question_type === "long_case"
          ? 1.5
          : q.question_type === "short_answer"
            ? 1.2
            : 1.0;
      weightedSum += questionGrades[idx].ai_score * weight;
      totalWeight += weight;
    });
    const mastery_score =
      totalWeight > 0 ? Math.round(weightedSum / totalWeight) : 0;

    const answeredCount = input.questions.filter(
      (q) => q.user_answer_text.trim().length > 0
    ).length;
    const completionRatio =
      input.questions.length > 0 ? answeredCount / input.questions.length : 0;

    let timeValue = Math.round(45 * completionRatio + 0.55 * mastery_score);
    if (
      input.plannedDurationSec > 0 &&
      input.actualDurationSec > input.plannedDurationSec
    ) {
      const overtimeRatio =
        (input.actualDurationSec - input.plannedDurationSec) /
        input.plannedDurationSec;
      timeValue -= Math.min(35, Math.round(overtimeRatio * 40 + 5));
    }
    const rushedWrong = input.questions.filter(
      (q, idx) =>
        q.user_answer_text.trim().length > 0 &&
        q.time_spent_sec > 0 &&
        q.time_spent_sec < 10 &&
        questionGrades[idx].ai_score < 50
    ).length;
    timeValue -= rushedWrong * 7;

    const aiAdj = Math.min(
      8,
      Math.max(-8, Math.round(Number(parsed?.time_value_adjustment || 0)))
    );
    timeValue += aiAdj;

    const time_value_score = Math.min(100, Math.max(0, Math.round(timeValue)));
    const overall_rating = Math.min(
      100,
      Math.max(0, Math.round(0.75 * mastery_score + 0.25 * time_value_score))
    );

    return {
      mastery_score,
      time_value_score,
      overall_rating,
      ai_summary_markdown:
        (parsed?.ai_summary_markdown || "").trim() ||
        `Completed with ${mastery_score}% mastery and ${time_value_score}% time value.`,
      questionGrades,
    };
  }

  async generateChunkTtsAudio(params: {
    chunkId: string;
    contentMarkdown: string;
    topicTitle: string;
  }): Promise<{ fileName: string; cached: boolean }> {
    const cleanText = stripMarkdownForSpeech(
      `${params.topicTitle}.\n\n${params.contentMarkdown}`
    );
    const hash = crypto
      .createHash("sha256")
      .update(cleanText)
      .digest("hex")
      .slice(0, 12);
    const fileName = `${params.chunkId}-${hash}.wav`;
    const absPath = path.join(AUDIO_DIR, fileName);

    if (fs.existsSync(absPath)) {
      return { fileName, cached: true };
    }

    const geminiKey = await getGeminiKeyOptional();
    if (!geminiKey) {
      throw new MissingApiKeyError(
        "Gemini API key required for Gemini Natural TTS. Using browser speech fallback."
      );
    }

    const wavBytes = await synthesizeSpeechToWav(geminiKey, cleanText);
    if (!fs.existsSync(AUDIO_DIR)) {
      fs.mkdirSync(AUDIO_DIR, { recursive: true });
    }
    fs.writeFileSync(absPath, wavBytes);
    return { fileName, cached: false };
  }

  buildLiveSessionSystemPrompt(input: LiveSessionPromptInput): string {
    const lang =
      LANGUAGE_MODE_MAP[input.languageMode] || LANGUAGE_MODE_MAP.english;
    const chunksText = input.chunks
      .map(
        (c) =>
          `[${c.chapter_title} — ${c.topic_title}]\n${c.content_markdown}`
      )
      .join("\n\n---\n\n")
      .slice(0, 32000);

    if (input.sessionType === "study_live_chat") {
      return [
        buildDomainSystemFrame(
          input.domain,
          input.subjectTitle,
          input.subjectObjective
        ),
        `You are in a live, real-time bilingual/multilingual voice conversation ("Talk to Your Material").`,
        `Language & Translator Mode (${lang.label}): ${lang.instruction} Users may speak naturally in English, Hindi, or Hinglish—seamlessly understand them, translate or clarify passages on demand, give crisp spoken analogies, and encourage active questioning.`,
        `Keep spoken responses conversational, natural, and concise (2–4 sentences per turn unless asked to elaborate).`,
        `Grounded Study Material:\n${chunksText}`,
      ].join("\n\n");
    }

    const persona =
      (input.simulationRole && SIMULATION_PERSONA_MAP[input.simulationRole]) ||
      SIMULATION_PERSONA_MAP.general_interviewer;
    const bloomList = input.bloomLevels
      .map((b) => `${b} (${BLOOM_MAP[b]?.description || b})`)
      .join("; ");

    return [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `Simulation Role: ${persona.label}`,
      persona.promptStyle,
      `Difficulty: ${input.difficulty.toUpperCase()}. Planned Duration: ${Math.round(input.plannedDurationSec / 60)} minutes.`,
      `Target Bloom's Taxonomy Focus: ${bloomList}`,
      `Language Preference (${lang.label}): ${lang.instruction}`,
      `Rules: Keep each spoken turn sharp, realistic, and concise (2–4 sentences). Ask one probing question or raise one pointed objection at a time based strictly on the syllabus material below.`,
      `Syllabus Grounding:\n${chunksText}`,
    ].join("\n\n");
  }

  async getLiveSessionConnectionInfo(): Promise<{
    tokenOrKey: string;
    isEphemeral: boolean;
    liveModel: string;
  }> {
    const geminiKey = await getGeminiKeyOptional();
    if (!geminiKey) {
      throw new MissingApiKeyError(
        "Gemini Live WebSocket requires a Gemini API key in Settings. Use Push-to-Talk / text turns with your active provider."
      );
    }

    const liveModel = "gemini-4-live";
    try {
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: { apiVersion: "v1alpha" },
      });
      const token = await ai.authTokens.create({
        config: {
          uses: 3,
          expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        },
      });
      if (token?.name) {
        return { tokenOrKey: token.name, isEphemeral: true, liveModel };
      }
    } catch (err) {
      console.warn(
        "[Live Session] Failed to mint ephemeral auth token; falling back to local API key:",
        err instanceof Error ? err.message : err
      );
    }
    return { tokenOrKey: geminiKey, isEphemeral: false, liveModel };
  }

  async answerLiveVoiceTurn(input: LiveTurnInput): Promise<LiveTurnResult> {
    const historyText = input.history
      .slice(-14)
      .map(
        (t) =>
          `${t.speaker === "user" ? "User" : "Assistant"}: ${t.transcript_text}`
      )
      .join("\n");

    const promptText =
      input.audioBase64 && input.audioMimeType
        ? `Prior dialogue:\n${historyText || "(Start of session)"}\n\nTranscribe the user's spoken audio accurately into user_transcript, then respond naturally in character as ai_reply_markdown.`
        : `Prior dialogue:\n${historyText || "(Start of session)"}\n\nUser says: "${input.userText || ""}"\n\nRespond naturally in character as ai_reply_markdown, echoing userText as user_transcript.`;

    const schema = {
      type: Type.OBJECT,
      properties: {
        user_transcript: { type: Type.STRING },
        ai_reply_markdown: { type: Type.STRING },
      },
      required: ["user_transcript", "ai_reply_markdown"],
    };

    const raw = await runModelCompletion({
      systemInstruction: input.systemPrompt,
      messages: [
        {
          role: "user",
          text: promptText,
          audioBase64: input.audioBase64,
          audioMimeType: input.audioMimeType,
        },
      ],
      temperature: 0.4,
      thinkingLevel: "LOW",
      maxTokens: 2048,
      geminiSchema: schema,
      jsonDescription: `{ "user_transcript": "string", "ai_reply_markdown": "string" }`,
    });

    const parsed = parseJsonSafe<{
      user_transcript?: string;
      ai_reply_markdown?: string;
    }>(raw);

    const userTranscript =
      (parsed?.user_transcript || input.userText || "").trim() ||
      "(Spoken input)";
    const aiReply =
      (parsed?.ai_reply_markdown || "").trim() ||
      "Could you clarify that point against the source material?";

    let audioFileName: string | null = null;
    const geminiKey = await getGeminiKeyOptional();
    if (input.generateTtsReply && geminiKey) {
      try {
        const speechText = stripMarkdownForSpeech(aiReply).slice(0, 1800);
        const wavBytes = await synthesizeSpeechToWav(geminiKey, speechText);
        audioFileName = `turn-${crypto.randomUUID()}.wav`;
        if (!fs.existsSync(AUDIO_DIR)) {
          fs.mkdirSync(AUDIO_DIR, { recursive: true });
        }
        fs.writeFileSync(
          path.join(/*turbopackIgnore: true*/ AUDIO_DIR, audioFileName),
          wavBytes
        );
      } catch {
        audioFileName = null;
      }
    }

    return {
      user_transcript: userTranscript,
      ai_reply_markdown: aiReply,
      audioFileName,
    };
  }

  async gradeLiveInterview(
    input: GradeLiveInterviewInput
  ): Promise<GradedLiveInterviewResult> {
    const persona =
      (input.simulationRole && SIMULATION_PERSONA_MAP[input.simulationRole]) ||
      SIMULATION_PERSONA_MAP.general_interviewer;

    const transcriptText = input.turns
      .map((t) => {
        const mins = Math.floor(t.timestamp_sec / 60);
        const secs = String(t.timestamp_sec % 60).padStart(2, "0");
        return `[${String(mins).padStart(2, "0")}:${secs}] ${
          t.speaker === "user" ? "CANDIDATE" : persona.label.toUpperCase()
        }: ${t.transcript_text}`;
      })
      .join("\n");

    const chunksPayload = input.chunks
      .map(
        (c) =>
          `[CHUNK_ID: ${c.id}] (${c.chapter_title} — ${c.topic_title})\n${c.content_markdown.slice(0, 2200)}`
      )
      .join("\n\n---\n\n")
      .slice(0, 36000);

    const isLegal =
      input.simulationRole === "legal_judge" ||
      input.simulationRole === "legal_opposing_counsel" ||
      input.domain === "legal";

    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `Evaluate this completed ${persona.modeTitle} (${persona.label}, difficulty: ${input.difficulty}).`,
      `Bloom's Target Focus: ${input.bloomLevels.join(", ")}.`,
      `Score strictly on mastery_score (0-100), clarity_score (0-100, Delivery & Representation${
        isLegal
          ? " including courtroom/statutory precision and handling objections"
          : ""
      }), time_value_adjustment (-10 to +10), ai_debrief_markdown (with Timestamped Highlights using MM:SS), and chunkScores per CHUNK_ID.`,
    ].join("\n\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        mastery_score: { type: Type.NUMBER },
        clarity_score: { type: Type.NUMBER },
        time_value_adjustment: { type: Type.NUMBER },
        ai_debrief_markdown: { type: Type.STRING },
        chunkScores: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              chunk_id: { type: Type.STRING },
              score: { type: Type.NUMBER },
            },
            required: ["chunk_id", "score"],
          },
        },
      },
      required: [
        "mastery_score",
        "clarity_score",
        "ai_debrief_markdown",
        "chunkScores",
      ],
    };

    const raw = await runModelCompletion({
      systemInstruction,
      messages: [
        {
          role: "user",
          text: `Planned Duration: ${input.plannedDurationSec}s | Actual Duration: ${input.actualDurationSec}s\n\nTranscript:\n${transcriptText || "(No dialogue recorded)"}\n\nSource Chunks:\n${chunksPayload}`,
        },
      ],
      temperature: 0.2,
      thinkingLevel: "MEDIUM",
      maxTokens: 8192,
      geminiSchema: schema,
      jsonDescription: `{ "mastery_score": number, "clarity_score": number, "time_value_adjustment": number, "ai_debrief_markdown": "string", "chunkScores": [{ "chunk_id": "string", "score": number }] }`,
    });

    if (!raw || !raw.trim()) {
      throw new AIProviderError(
        "AI interviewer returned an empty debrief response. Please retry completing the evaluation."
      );
    }

    const parsed = parseJsonSafe<{
      mastery_score?: number;
      clarity_score?: number;
      time_value_adjustment?: number;
      ai_debrief_markdown?: string;
      chunkScores?: { chunk_id?: string; score?: number }[];
    }>(raw);

    if (
      !parsed ||
      typeof parsed.mastery_score !== "number" ||
      !Number.isFinite(parsed.mastery_score) ||
      typeof parsed.clarity_score !== "number" ||
      !Number.isFinite(parsed.clarity_score)
    ) {
      throw new AIProviderError(
        "AI interviewer returned invalid or incomplete scoring JSON. Please retry completing the evaluation."
      );
    }

    const userTurnsCount = input.turns.filter((t) => t.speaker === "user").length;
    const mastery_score = Math.min(
      100,
      Math.max(0, Math.round(parsed.mastery_score))
    );
    const clarity_score = Math.min(
      100,
      Math.max(0, Math.round(parsed.clarity_score))
    );

    let timeValue =
      userTurnsCount === 0
        ? 0
        : Math.round(0.55 * mastery_score + 0.45 * clarity_score);

    if (
      input.plannedDurationSec > 0 &&
      input.actualDurationSec > input.plannedDurationSec
    ) {
      const overtimeRatio =
        (input.actualDurationSec - input.plannedDurationSec) /
        input.plannedDurationSec;
      timeValue -= Math.min(35, Math.round(overtimeRatio * 35 + 5));
    }
    const adj = Math.min(
      10,
      Math.max(-10, Math.round(Number(parsed?.time_value_adjustment || 0)))
    );
    timeValue += adj;
    const time_value_score = Math.min(100, Math.max(0, Math.round(timeValue)));

    const overall_rating = Math.min(
      100,
      Math.max(
        0,
        Math.round(
          0.5 * mastery_score + 0.25 * clarity_score + 0.25 * time_value_score
        )
      )
    );

    const validIds = new Set(input.chunks.map((c) => c.id));
    const chunkScores = (parsed.chunkScores || [])
      .filter(
        (cs) =>
          cs.chunk_id &&
          validIds.has(cs.chunk_id) &&
          typeof cs.score === "number" &&
          Number.isFinite(cs.score)
      )
      .map((cs) => ({
        chunk_id: cs.chunk_id!,
        score: Math.min(100, Math.max(0, Math.round(cs.score!))),
      }));

    return {
      mastery_score,
      clarity_score,
      time_value_score,
      overall_rating,
      ai_debrief_markdown:
        (parsed?.ai_debrief_markdown || "").trim() ||
        `Evaluated ${userTurnsCount} spoken turns with ${mastery_score}% mastery, ${clarity_score}% delivery, and ${time_value_score}% time value.`,
      chunkScores,
    };
  }

  async draftSubjectObjectives(
    input: DraftObjectiveInput
  ): Promise<DraftObjectiveMilestone[]> {
    const systemInstruction = [
      buildDomainSystemFrame(
        input.domain,
        input.subjectTitle,
        input.subjectObjective
      ),
      `Design a clear, progressive Knowledge Journey of 3 to 7 ordered learning milestones/objectives tailored to the learner's overall Subject Objective and available study materials/chunks.`,
      `Sequence milestones logically from foundational understanding toward higher-order application/evaluation/creation, mapping exact existing chunk_ids (and material_ids when appropriate) to each milestone.`,
    ].join("\n\n");

    const catalogPayload = JSON.stringify({
      materials: input.materials.slice(0, 30),
      chunks: input.chunks.slice(0, 80).map((c) => ({
        id: c.id,
        material_id: c.material_id || c.source_id,
        chapter_title: c.chapter_title,
        topic_title: c.topic_title,
        media_start_sec: c.media_start_sec ?? null,
        media_end_sec: c.media_end_sec ?? null,
      })),
    });

    const schema = {
      type: Type.OBJECT,
      properties: {
        milestones: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              description: { type: Type.STRING },
              target_bloom_level: {
                type: Type.STRING,
                enum: [
                  "remember",
                  "understand",
                  "apply",
                  "analyze",
                  "evaluate",
                  "create",
                ],
              },
              chunk_ids: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              material_ids: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              "title",
              "description",
              "target_bloom_level",
              "chunk_ids",
              "material_ids",
            ],
          },
        },
      },
      required: ["milestones"],
    };

    const raw = await runModelCompletion({
      systemInstruction,
      messages: [
        {
          role: "user",
          text: `Propose an ordered sequence of learning objectives for this study catalog:\n\n${catalogPayload}`,
        },
      ],
      temperature: 0.25,
      thinkingLevel: "LOW",
      maxTokens: 4096,
      geminiSchema: schema,
      jsonDescription: `{ "milestones": [{ "title": "string", "description": "string", "target_bloom_level": "remember"|"understand"|"apply"|"analyze"|"evaluate"|"create", "chunk_ids": ["string"], "material_ids": ["string"] }] }`,
    });

    const parsed = parseJsonSafe<{
      milestones?: Partial<DraftObjectiveMilestone>[];
    }>(raw);

    const validChunkIds = new Set(input.chunks.map((c) => c.id));
    const validMaterialIds = new Set(input.materials.map((m) => m.id));
    const validBlooms = new Set<BloomLevel>([
      "remember",
      "understand",
      "apply",
      "analyze",
      "evaluate",
      "create",
    ]);

    const items = (parsed?.milestones || [])
      .filter((m) => typeof m.title === "string" && m.title.trim().length > 0)
      .slice(0, 10)
      .map((m, idx) => ({
        title: m.title!.trim(),
        description: (m.description || "").trim(),
        target_bloom_level:
          m.target_bloom_level && validBlooms.has(m.target_bloom_level)
            ? m.target_bloom_level
            : idx === 0
              ? "understand"
              : "apply",
        chunk_ids: Array.isArray(m.chunk_ids)
          ? m.chunk_ids.filter((id) => validChunkIds.has(id))
          : [],
        material_ids: Array.isArray(m.material_ids)
          ? m.material_ids.filter((id) => validMaterialIds.has(id))
          : [],
      }));

    if (items.length === 0) {
      throw new AIProviderError(
        "Model failed to draft valid learning objectives."
      );
    }
    return items;
  }
}

function escapeControlCharsInJsonStrings(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else {
        const code = ch.charCodeAt(0);
        if (code < 0x20) {
          if (ch === "\n") out += "\\n";
          else if (ch === "\r") out += "\\r";
          else if (ch === "\t") out += "\\t";
          else out += `\\u${code.toString(16).padStart(4, "0")}`;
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

function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const direct = tryParseJsonCandidate<T>(trimmed);
  if (direct !== null) return direct;

  // Check fenced JSON blocks anywhere in the response
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const parsedFence = tryParseJsonCandidate<T>(match[1]);
    if (parsedFence !== null) return parsedFence;
  }

  // Balanced {...} / [...] scan ignoring braces inside strings
  for (let start = 0; start < trimmed.length; start++) {
    const open = trimmed[start];
    if (open !== "{" && open !== "[") continue;
    const stack: string[] = [open === "{" ? "}" : "]"];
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
            if (parsedSlice !== null) return parsedSlice;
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

function sanitizeVisualCode(code: string): string {
  return code
    .trim()
    .replace(/^```(?:svg|mermaid|xml|html)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<foreignObject\b[^>]*\/?>/gi, "")
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<iframe\b[^>]*\/?>/gi, "")
    .replace(/<object[\s\S]*?>[\s\S]*?<\/object>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+)/gi, "")
    .replace(
      /\s(?:xlink:)?(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
      (full, dq, sq, uq) => {
        const val = String(dq ?? sq ?? uq ?? "");
        const normalized = val.replace(/[\u0000-\u001f\u007f\s]+/g, "").toLowerCase();
        if (
          normalized.startsWith("javascript:") ||
          normalized.startsWith("vbscript:") ||
          normalized.startsWith("data:")
        ) {
          return "";
        }
        return full;
      }
    )
    .replace(/(?:javascript|vbscript)\s*:/gi, "")
    .replace(/data\s*:\s*(?:text\/html|image\/svg\+xml)/gi, "")
    .trim();
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildFallbackSvg(
  label: string,
  textSegment: string,
  caption: string,
  stepNum: number,
  totalSteps: number
): string {
  const safeLabel = escapeXml(label.slice(0, 48));
  const rawSeg = textSegment.slice(0, 104);
  const safeSegLine1 = escapeXml(rawSeg.slice(0, 52));
  const safeSegLine2 = escapeXml(rawSeg.slice(52, 104));
  const safeCap = escapeXml(caption.slice(0, 62));
  return `<svg viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg">
  <rect width="640" height="360" rx="14" fill="#FAF8F5" stroke="#E5DFD5" stroke-width="2"/>
  <rect x="28" y="24" width="120" height="28" rx="14" fill="#FFEDD5" stroke="#9A3412" stroke-width="1"/>
  <text x="88" y="42" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#9A3412">Stage ${stepNum} of ${totalSteps}</text>
  <text x="28" y="82" font-family="system-ui, sans-serif" font-size="20" font-weight="700" fill="#1C1917">${safeLabel}</text>
  <rect x="28" y="106" width="584" height="96" rx="10" fill="#FFFFFF" stroke="#D6CBBD" stroke-width="1.5"/>
  <text x="48" y="140" font-family="Georgia, serif" font-size="15" fill="#1C1917">${safeSegLine1}</text>
  <text x="48" y="166" font-family="Georgia, serif" font-size="15" fill="#57534E">${safeSegLine2}</text>
  <path d="M320 202 L320 232" stroke="#0F766E" stroke-width="2.5" stroke-dasharray="4 3"/>
  <polygon points="314,228 326,228 320,238" fill="#0F766E"/>
  <rect x="28" y="242" width="584" height="86" rx="10" fill="#F0FDFA" stroke="#99F6E4" stroke-width="1.5"/>
  <text x="48" y="274" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="#0F766E">Mental Model</text>
  <text x="48" y="298" font-family="system-ui, sans-serif" font-size="13" fill="#134E4A">${safeCap}</text>
</svg>`;
}

function stripMarkdownForSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " Code block omitted. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\n{2,}/g, "\n\n")
    .trim();
}

function pcmToWavBuffer(
  pcmData: Buffer,
  sampleRate = 24000,
  numChannels = 1,
  bitsPerSample = 16
): Buffer {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmData.length, 40);
  return Buffer.concat([header, pcmData]);
}

function splitTextForTts(text: string, maxChunkLen = 5500): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [""];
  if (cleaned.length <= maxChunkLen) return [cleaned];

  const chunks: string[] = [];
  const paragraphs = cleaned.split(/\n{2,}/);
  let current = "";

  const pushPiece = (piece: string) => {
    const p = piece.trim();
    if (!p) return;
    if (!current) {
      current = p;
    } else if (current.length + 2 + p.length <= maxChunkLen) {
      current += `\n\n${p}`;
    } else {
      chunks.push(current);
      current = p;
    }
  };

  for (const para of paragraphs) {
    const p = para.trim();
    if (!p) continue;
    if (p.length <= maxChunkLen) {
      pushPiece(p);
      continue;
    }

    // Split oversized paragraphs on sentence boundaries
    const sentences = p.split(/(?<=[.!?।])\s+/);
    let sentBuf = "";
    for (const sent of sentences) {
      if (sent.length > maxChunkLen) {
        if (sentBuf) {
          pushPiece(sentBuf);
          sentBuf = "";
        }
        // Fallback word-level split
        const words = sent.split(/\s+/);
        let wordBuf = "";
        for (const w of words) {
          if (w.length > maxChunkLen) {
            if (wordBuf) {
              pushPiece(wordBuf);
              wordBuf = "";
            }
            for (let i = 0; i < w.length; i += maxChunkLen) {
              pushPiece(w.slice(i, i + maxChunkLen));
            }
          } else if (!wordBuf) {
            wordBuf = w;
          } else if (wordBuf.length + 1 + w.length <= maxChunkLen) {
            wordBuf += ` ${w}`;
          } else {
            pushPiece(wordBuf);
            wordBuf = w;
          }
        }
        if (wordBuf) pushPiece(wordBuf);
      } else if (!sentBuf) {
        sentBuf = sent;
      } else if (sentBuf.length + 1 + sent.length <= maxChunkLen) {
        sentBuf += ` ${sent}`;
      } else {
        pushPiece(sentBuf);
        sentBuf = sent;
      }
    }
    if (sentBuf) pushPiece(sentBuf);
  }

  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [cleaned.slice(0, maxChunkLen)];
}

function extractPcmFromWavOrRaw(
  raw: Buffer,
  mime: string
): { pcm: Buffer; sampleRate: number; numChannels: number; bitsPerSample: number } {
  const isWav =
    mime.includes("wav") ||
    (raw.length >= 44 && raw.subarray(0, 4).toString("ascii") === "RIFF");
  if (!isWav) {
    return { pcm: raw, sampleRate: 24000, numChannels: 1, bitsPerSample: 16 };
  }

  let sampleRate = 24000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let offset = 12;
  while (offset + 8 <= raw.length) {
    const chunkId = raw.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = raw.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const bodyEnd = Math.min(raw.length, bodyStart + chunkSize);
    if (chunkId === "fmt " && bodyEnd - bodyStart >= 16) {
      numChannels = raw.readUInt16LE(bodyStart + 2);
      sampleRate = raw.readUInt32LE(bodyStart + 4);
      bitsPerSample = raw.readUInt16LE(bodyStart + 14);
    } else if (chunkId === "data") {
      return {
        pcm: raw.subarray(bodyStart, bodyEnd),
        sampleRate,
        numChannels,
        bitsPerSample,
      };
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }
  return {
    pcm: raw.subarray(44),
    sampleRate,
    numChannels,
    bitsPerSample,
  };
}

async function synthesizeTtsChunkPcm(
  ai: GoogleGenAI,
  chunkText: string
): Promise<{
  pcm: Buffer;
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
}> {
  const ttsModels = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"];
  let lastErr: unknown = null;

  for (const ttsModel of ttsModels) {
    try {
      const res = await ai.models.generateContent({
        model: ttsModel,
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `Read the following study passage aloud clearly, naturally, and expressively:\n\n${chunkText}`,
              },
            ],
          },
        ],
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: "Kore" },
            },
          },
        },
      });

      const parts = res.candidates?.[0]?.content?.parts || [];
      for (const p of parts) {
        const inline = (
          p as { inlineData?: { data?: string; mimeType?: string } }
        ).inlineData;
        if (inline?.data) {
          const raw = Buffer.from(inline.data, "base64");
          const mime = (inline.mimeType || "").toLowerCase();
          return extractPcmFromWavOrRaw(raw, mime);
        }
      }
    } catch (err) {
      lastErr = err;
    }
  }

  throw new AIProviderError(
    lastErr instanceof Error
      ? `TTS generation unavailable: ${lastErr.message}`
      : "TTS audio generation failed."
  );
}

async function synthesizeSpeechToWav(
  apiKey: string,
  text: string
): Promise<Buffer> {
  const ai = new GoogleGenAI({ apiKey });
  const textChunks =
    text.length > 6000 ? splitTextForTts(text, 5500) : [text];

  const pcmBuffers: Buffer[] = [];
  let sampleRate = 24000;
  let numChannels = 1;
  let bitsPerSample = 16;

  for (let i = 0; i < textChunks.length; i++) {
    const res = await synthesizeTtsChunkPcm(ai, textChunks[i]);
    if (i === 0) {
      sampleRate = res.sampleRate;
      numChannels = res.numChannels;
      bitsPerSample = res.bitsPerSample;
    }
    pcmBuffers.push(res.pcm);
  }

  return pcmToWavBuffer(
    Buffer.concat(pcmBuffers),
    sampleRate,
    numChannels,
    bitsPerSample
  );
}

export const aiProvider: AIProvider = new UnifiedAIProvider();

export async function hasConfiguredApiKey(): Promise<boolean> {
  const rawProv = (await getSetting("ai_provider")) || "gemini";
  const provider: AIProviderId = isValidAIProvider(rawProv)
    ? rawProv
    : "gemini";
  if (provider === "openai_compatible") {
    return (
      ((await getSetting("local_base_url")) || "http://localhost:11434/v1").trim()
        .length > 0
    );
  }
  const keyName = getProviderKeySettingName(provider);
  if (((await getSetting(keyName)) || "").trim().length > 0) return true;
  if (provider === "gemini") return Boolean(getManagedGeminiApiKey());
  return false;
}

export async function completeStructuredJson(opts: {
  systemInstruction: string;
  prompt: string;
  jsonDescription: string;
  temperature?: number;
}): Promise<string> {
  return runModelCompletion({
    systemInstruction: opts.systemInstruction,
    messages: [{ role: "user", text: opts.prompt }],
    temperature: opts.temperature ?? 0.2,
    thinkingLevel: "LOW",
    maxTokens: 4096,
    jsonDescription: opts.jsonDescription,
  });
}
