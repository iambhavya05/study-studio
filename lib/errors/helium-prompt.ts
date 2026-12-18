import { GoogleGenAI } from "@google/genai";
import { getSetting } from "@/lib/db";
import {
  QuotaExceededError,
  consumeAiQuotaOrThrow,
  getManagedGeminiApiKey,
  isByokUser,
} from "@/lib/ai/quota";
import {
  FeedbackAiError,
  HELIUM_FEEDBACK_MODEL,
  type HeliumGenerateFn,
} from "@/lib/feedback/helium-prompt";
import { saveFeedbackPrompt } from "@/lib/feedback/store";
import type { FeedbackPromptRecord } from "@/lib/feedback/types";
import {
  ErrorLogValidationError,
  selectErrorLogsForPrompt,
  updateErrorLog,
} from "@/lib/errors/store";
import type { ErrorLogRecord } from "@/lib/errors/types";

const MAX_ERROR_CONTEXT_CHARS = 24000;

export function buildErrorLogRawContext(
  items: ErrorLogRecord[],
  focusNote?: string
): string {
  const lines: string[] = [];
  lines.push(`Total unique error logs: ${items.length}`);
  const totalOccurrences = items.reduce((sum, i) => sum + i.occurrence_count, 0);
  lines.push(`Total occurrences: ${totalOccurrences}`);

  if (focusNote && focusNote.trim()) {
    lines.push(`Owner focus note: ${focusNote.trim().slice(0, 800)}`);
  }
  lines.push("");

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const block: string[] = [
      `### [${i + 1}] id=${item.id} | source=${item.source} | statusCode=${item.status_code ?? "n/a"} | count=x${item.occurrence_count} | status=${item.status}`,
      `Route: ${item.route}`,
      `Reporter: ${item.reporter_name}`,
    ];
    if (item.endpoint) {
      block.push(
        `Endpoint: ${item.http_method ? `${item.http_method} ` : ""}${item.endpoint}`
      );
    }
    if (item.feature) block.push(`Feature: ${item.feature}`);
    block.push(`Message: ${item.message}`);
    if (Object.keys(item.detail).length > 0) {
      block.push(`Detail: ${JSON.stringify(item.detail)}`);
    }
    if (item.owner_note) block.push(`Owner note: ${item.owner_note}`);
    block.push(`First seen: ${item.first_seen_at} | Last seen: ${item.last_seen_at}`);
    block.push("");

    const chunk = block.join("\n");
    if (lines.join("\n").length + chunk.length > MAX_ERROR_CONTEXT_CHARS) {
      lines.push(`... (${items.length - i} more logs truncated for context cap)`);
      break;
    }
    lines.push(chunk);
  }

  return lines.join("\n").trim();
}

const ERROR_SYSTEM_INSTRUCTION = [
  "You are an expert staff software engineer analyzing production error logs for Study Studio (Next.js App Router, React 19, Tailwind CSS, SQLite/Supabase, Vercel Serverless).",
  "Convert the captured API errors, AI provider fallback errors (429/503), and client runtime/UI errors into a concise, actionable Antigravity engineering fix prompt.",
  "Group related errors by endpoint/module, diagnose root causes cleanly (e.g., payload limits 413, Gemini 503 transient failover, missing guards), and list verification checks.",
  "Return STRICT JSON with keys: `title` (short string), `summary` (2-3 sentence summary), and `prompt_markdown` (structured markdown engineering prompt).",
].join("\n");

function parseHeliumErrorPromptOutput(
  rawText: string,
  count: number
): { title: string; summary: string; promptMarkdown: string } {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  if (candidate.startsWith("{")) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const promptMarkdown =
        typeof parsed.prompt_markdown === "string" && parsed.prompt_markdown.trim()
          ? parsed.prompt_markdown.trim()
          : typeof parsed.promptMarkdown === "string" && parsed.promptMarkdown.trim()
            ? parsed.promptMarkdown.trim()
            : "";
      if (promptMarkdown) {
        return {
          title:
            typeof parsed.title === "string" && parsed.title.trim()
              ? parsed.title.trim().slice(0, 180)
              : `Error Inbox Fix Prompt (${count} log${count === 1 ? "" : "s"})`,
          summary:
            typeof parsed.summary === "string" && parsed.summary.trim()
              ? parsed.summary.trim().slice(0, 400)
              : `Synthesized ${count} captured production error${count === 1 ? "" : "s"}.`,
          promptMarkdown,
        };
      }
    } catch {
      // Fallback to raw markdown
    }
  }

  return {
    title: `Error Inbox Fix Prompt (${count} log${count === 1 ? "" : "s"})`,
    summary: `Synthesized ${count} captured production error${count === 1 ? "" : "s"}.`,
    promptMarkdown: trimmed,
  };
}

async function defaultHeliumErrorGenerate(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  prompt: string;
}): Promise<string> {
  const ai = new GoogleGenAI({ apiKey: params.apiKey });
  const res = await ai.models.generateContent({
    model: params.model,
    contents: [{ role: "user", parts: [{ text: params.prompt }] }],
    config: {
      systemInstruction: params.systemInstruction,
      temperature: 0.2,
      responseMimeType: "application/json",
    },
  });

  const parts = res.candidates?.[0]?.content?.parts;
  const visible = Array.isArray(parts)
    ? parts
        .filter(
          (p) =>
            p &&
            typeof p.text === "string" &&
            !(p as { thought?: boolean }).thought
        )
        .map((p) => p.text ?? "")
        .join("")
        .trim()
    : "";
  const text = visible || (typeof res.text === "string" ? res.text.trim() : "");
  if (!text) {
    throw new Error("Gemini Helium returned an empty response.");
  }
  return text;
}

export async function generateErrorFixPrompt(
  ownerId: string,
  input: {
    itemIds?: string[];
    statusFilter?: string;
    focusNote?: string;
    markAsAcknowledged?: boolean;
  },
  options?: { generateFn?: HeliumGenerateFn }
): Promise<{ prompt: FeedbackPromptRecord; updatedCount: number }> {
  const items = await selectErrorLogsForPrompt({
    itemIds: input.itemIds,
    statusFilter: input.statusFilter,
  });
  if (items.length === 0) {
    throw new ErrorLogValidationError(
      "No error log entries matched the selection."
    );
  }

  const rawContext = buildErrorLogRawContext(items, input.focusNote);

  const byokKey = ((await getSetting("gemini_api_key", ownerId)) || "").trim();
  const hasByok = (await isByokUser(ownerId, "gemini")) && byokKey.length > 0;
  const apiKey = hasByok ? byokKey : getManagedGeminiApiKey();

  if (!apiKey) {
    throw new FeedbackAiError(
      "Gemini API key is not configured. Add your Gemini API key in Settings or set GEMINI_API_KEY in the server environment to generate a Helium prompt. Raw error context is attached.",
      503,
      "AI_KEY_MISSING",
      rawContext
    );
  }

  try {
    await consumeAiQuotaOrThrow({ userId: ownerId, isByok: hasByok });
  } catch (err) {
    if (err instanceof QuotaExceededError) {
      throw new FeedbackAiError(err.message, 429, err.code, rawContext);
    }
    throw err;
  }

  const generateFn = options?.generateFn ?? defaultHeliumErrorGenerate;
  let generatedText: string;
  try {
    generatedText = await generateFn({
      apiKey,
      model: HELIUM_FEEDBACK_MODEL,
      systemInstruction: ERROR_SYSTEM_INSTRUCTION,
      prompt: [
        "Analyze these auto-captured error logs and write an Antigravity engineering fix prompt.",
        "",
        rawContext,
      ].join("\n"),
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Gemini Helium error analysis failed.";
    if (err instanceof QuotaExceededError) {
      throw new FeedbackAiError(msg, 429, err.code, rawContext);
    }
    const is429 = /\b429\b|RESOURCE_EXHAUSTED|rate.?limit/i.test(msg);
    throw new FeedbackAiError(
      msg,
      is429 ? 429 : 502,
      is429 ? "AI_RATE_LIMITED" : "AI_PROVIDER_ERROR",
      rawContext
    );
  }

  const parsed = parseHeliumErrorPromptOutput(generatedText, items.length);
  const { prompt } = await saveFeedbackPrompt({
    ownerUserId: ownerId,
    title: parsed.title,
    modelUsed: HELIUM_FEEDBACK_MODEL,
    feedbackItemIds: [],
    promptMarkdown: parsed.promptMarkdown,
    summary: parsed.summary,
    markAsPrompted: false,
  });

  let updatedCount = 0;
  if (input.markAsAcknowledged) {
    for (const item of items) {
      if (item.status === "open") {
        await updateErrorLog(item.id, { status: "acknowledged" });
        updatedCount += 1;
      }
    }
  }

  return { prompt, updatedCount };
}
