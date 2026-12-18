import { GoogleGenAI } from "@google/genai";
import { getSetting } from "@/lib/db";
import {
  QuotaExceededError,
  consumeAiQuotaOrThrow,
  getManagedGeminiApiKey,
  isByokUser,
} from "@/lib/ai/quota";
import {
  FeedbackValidationError,
  saveFeedbackPrompt,
  selectFeedbackItemsForPrompt,
} from "@/lib/feedback/store";
import {
  GLITCH_FEATURE_KEY,
  type FeedbackItemRecord,
  type FeedbackPromptRecord,
  type GenerateFeedbackPromptInput,
} from "@/lib/feedback/types";

export const HELIUM_FEEDBACK_MODEL = "gemini-helium";
const MAX_RAW_CONTEXT_CHARS = 24000;

export type HeliumGenerateFn = (params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  prompt: string;
}) => Promise<string>;

export class FeedbackAiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly rawContext: string;

  constructor(
    message: string,
    status: number,
    code: string,
    rawContext: string
  ) {
    super(message);
    this.name = "FeedbackAiError";
    this.status = status;
    this.code = code;
    this.rawContext = rawContext;
  }
}

export function buildFeedbackRawContext(
  items: FeedbackItemRecord[],
  focusNote?: string
): string {
  const lines: string[] = [];
  lines.push(`Total feedback items: ${items.length}`);

  const markCounts: Record<string, number> = {
    clear: 0,
    confusing: 0,
    missing_needed: 0,
    unwanted: 0,
  };
  for (const item of items) {
    markCounts[item.element_mark] = (markCounts[item.element_mark] ?? 0) + 1;
  }
  lines.push(
    `Marks: clear=${markCounts.clear}, confusing=${markCounts.confusing}, missing_needed=${markCounts.missing_needed}, unwanted=${markCounts.unwanted}`
  );

  if (focusNote && focusNote.trim()) {
    lines.push(`Owner focus note: ${focusNote.trim().slice(0, 800)}`);
  }

  lines.push("");

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const isGlitch = item.feature_key === GLITCH_FEATURE_KEY;
    const block: string[] = [
      `### [${i + 1}] id=${item.id} | mark=${item.element_mark} | kind=${isGlitch ? "glitch_combo_repro" : item.target_kind} | severity=${item.severity} | status=${item.status}`,
      `Route: ${item.route}`,
      `Reporter: ${item.author_name}`,
    ];
    if (isGlitch) {
      block.push("Type: GLITCH_COMBO_REPRO (interaction combination triggered unintended consequence)");
    }
    if (item.element_label) block.push(`Element label: ${item.element_label}`);
    if (item.element_tag) block.push(`Tag: ${item.element_tag}`);
    if (item.element_selector) block.push(`Selector: ${item.element_selector}`);
    if (item.feature_key) block.push(`Feature key: ${item.feature_key}`);
    if (item.bbox) {
      block.push(
        `BBox: x=${item.bbox.x}, y=${item.bbox.y}, w=${item.bbox.width}, h=${item.bbox.height}`
      );
    }
    if (item.point) {
      block.push(`Point: x=${item.point.x}, y=${item.point.y}`);
    }
    if (item.viewport) {
      block.push(`Viewport: ${item.viewport.width}x${item.viewport.height}`);
    }
    block.push(`Note: ${item.note || "(no note provided)"}`);
    if (item.owner_note) block.push(`Owner note: ${item.owner_note}`);

    const tailEvents = item.recent_events.slice(isGlitch ? -16 : -8);
    if (tailEvents.length > 0) {
      block.push(isGlitch ? "Recorded combination sequence:" : "Recent events:");
      for (const ev of tailEvents) {
        block.push(`  - [${ev.ts}] ${ev.type} @ ${ev.route}: ${ev.label}`);
      }
    }
    block.push("");

    const chunk = block.join("\n");
    if (lines.join("\n").length + chunk.length > MAX_RAW_CONTEXT_CHARS) {
      lines.push(`... (${items.length - i} additional items truncated for size limit)`);
      break;
    }
    lines.push(chunk);
  }

  return lines.join("\n").trim();
}

const SYSTEM_INSTRUCTION = [
  "You are an expert staff product engineer synthesizing beta tester UI/UX feedback for Study Studio (Next.js App Router, React 19, Tailwind CSS, SQLite/Supabase).",
  "Transform the raw beta tester pins and sanitized session trails into a crisp, copy-paste-ready Antigravity engineering prompt that an AI coding agent can execute immediately.",
  "Respect the four feedback marks:",
  "- `clear`: Keep/preserve what works well; do not regress these areas.",
  "- `confusing`: Improve clarity, copy, hierarchy, visual affordance, or UX flow.",
  "- `missing_needed`: Add missing controls/states/guidance requested (especially on empty_space pins).",
  "- `unwanted`: Remove, simplify, or hide clutter and distracting elements.",
  "- `GLITCH_COMBO_REPRO` (`feature_key=glitch_recording`): A tester recorded a specific interaction combination that triggered unintended consequences (e.g., modal clipping, state loss, focus/tab bugs, runtime/API failures). Diagnose the exact step sequence and fix the race condition, event handler, or layout bug.",
  "Return STRICT JSON with keys: `title` (short string), `summary` (2-3 sentence summary), and `prompt_markdown` (complete structured markdown engineering prompt with Context, Preserve List, Prioritized Fixes grouped by route/feature, Acceptance Criteria, and Verification Steps). Do not invent bugs not supported by the feedback.",
].join("\n");

function parseHeliumOutput(
  rawText: string,
  itemCount: number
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
        const title =
          typeof parsed.title === "string" && parsed.title.trim()
            ? parsed.title.trim()
            : `Beta Feedback Prompt (${itemCount} item${itemCount === 1 ? "" : "s"})`;
        const summary =
          typeof parsed.summary === "string" && parsed.summary.trim()
            ? parsed.summary.trim()
            : `Synthesized ${itemCount} beta tester feedback item${itemCount === 1 ? "" : "s"} into an actionable Antigravity prompt.`;
        return { title, summary, promptMarkdown };
      }
    } catch {
      // Fall through to plain markdown extraction when model/mock returns markdown.
    }
  }

  const headingMatch = trimmed.match(/^#\s+(.+)$/m);
  const title = headingMatch
    ? headingMatch[1].trim().slice(0, 180)
    : `Beta Feedback Prompt (${itemCount} item${itemCount === 1 ? "" : "s"})`;
  const firstParagraph = trimmed
    .split(/\r?\n\r?\n/)
    .map((p) => p.trim())
    .find((p) => p && !p.startsWith("#"));
  const summary = firstParagraph
    ? firstParagraph.replace(/\s+/g, " ").slice(0, 320)
    : `Synthesized ${itemCount} beta tester feedback item${itemCount === 1 ? "" : "s"}.`;

  return { title, summary, promptMarkdown: trimmed };
}

function isUpstreamRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return /429|RESOURCE_EXHAUSTED|rate.?limit/i.test(String(err));
  }
  const obj = err as { status?: unknown; code?: unknown; message?: unknown };
  if (obj.status === 429 || obj.code === 429 || obj.code === "RESOURCE_EXHAUSTED") {
    return true;
  }
  const msg = typeof obj.message === "string" ? obj.message : String(err);
  return /\b429\b|RESOURCE_EXHAUSTED|rate.?limit|quota.?exceeded/i.test(msg);
}

async function defaultHeliumGenerate(params: {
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

  const blockReason = res.promptFeedback?.blockReason;
  if (blockReason) {
    throw new Error(`Gemini blocked prompt generation (${blockReason}).`);
  }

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

  const fallbackText =
    typeof res.text === "string" ? res.text.trim() : "";
  const text = visible || fallbackText;
  if (!text) {
    throw new Error("Gemini Helium returned an empty response.");
  }
  return text;
}

export async function generateFeedbackPrompt(
  ownerId: string,
  input: GenerateFeedbackPromptInput,
  options?: { generateFn?: HeliumGenerateFn }
): Promise<{ prompt: FeedbackPromptRecord; updatedCount: number }> {
  const items = await selectFeedbackItemsForPrompt({
    itemIds: input.itemIds,
    statusFilter: input.statusFilter,
  });

  if (items.length === 0) {
    throw new FeedbackValidationError(
      "No feedback items matched the selection for prompt generation."
    );
  }

  const rawContext = buildFeedbackRawContext(items, input.focusNote);

  const byokKey = ((await getSetting("gemini_api_key", ownerId)) || "").trim();
  const hasByok = (await isByokUser(ownerId, "gemini")) && byokKey.length > 0;
  const managedKey = getManagedGeminiApiKey();
  const apiKey = hasByok ? byokKey : managedKey;

  // Never silently fall back to heuristic prompt generation.
  if (!apiKey) {
    throw new FeedbackAiError(
      "Gemini API key is not configured. Add your Gemini API key in Settings or set GEMINI_API_KEY in the server environment to generate a Helium prompt. Raw feedback context is attached so you can copy it manually.",
      503,
      "AI_KEY_MISSING",
      rawContext
    );
  }

  try {
    await consumeAiQuotaOrThrow({
      userId: ownerId,
      isByok: hasByok,
    });
  } catch (err) {
    if (err instanceof QuotaExceededError) {
      throw new FeedbackAiError(err.message, 429, err.code, rawContext);
    }
    throw err;
  }

  const userPrompt = [
    "Synthesize the following sanitized beta tester feedback into a crisp Antigravity implementation prompt.",
    "Cite specific item IDs, routes, element labels/selectors, and keep `clear` items protected from regression.",
    "",
    rawContext,
  ].join("\n");

  const generateFn = options?.generateFn ?? defaultHeliumGenerate;
  let generatedText: string;

  try {
    generatedText = await generateFn({
      apiKey,
      model: HELIUM_FEEDBACK_MODEL,
      systemInstruction: SYSTEM_INSTRUCTION,
      prompt: userPrompt,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Gemini Helium generation failed.";
    if (err instanceof QuotaExceededError) {
      throw new FeedbackAiError(message, 429, err.code, rawContext);
    }
    if (isUpstreamRateLimitError(err)) {
      throw new FeedbackAiError(message, 429, "AI_RATE_LIMITED", rawContext);
    }
    throw new FeedbackAiError(message, 502, "AI_PROVIDER_ERROR", rawContext);
  }

  if (!generatedText || !generatedText.trim()) {
    throw new FeedbackAiError(
      "Gemini Helium returned an empty response.",
      502,
      "AI_EMPTY_RESPONSE",
      rawContext
    );
  }

  const parsed = parseHeliumOutput(generatedText, items.length);

  return await saveFeedbackPrompt({
    ownerUserId: ownerId,
    title: parsed.title,
    modelUsed: HELIUM_FEEDBACK_MODEL,
    feedbackItemIds: items.map((i) => i.id),
    promptMarkdown: parsed.promptMarkdown,
    summary: parsed.summary,
    markAsPrompted: Boolean(input.markAsPrompted),
  });
}
