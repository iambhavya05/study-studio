import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  createVisualExplanation,
  getChunk,
  getSetting,
  getSubject,
  listVisualExplanationsByChunk,
} from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import { isValidLanguageMode } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";
import type { LanguageMode, VisualMode } from "@/lib/types";
import type { VisualizeMode, VisualizePreset } from "@/types/study-studio-v4";

const VALID_PRESETS = new Set<VisualizePreset>([
  "auto_best_fit",
  "storyboard_frames",
  "step_flowchart",
  "mind_map",
  "comparison_table",
  "timeline",
  "real_world_analogy",
]);

function isValidPreset(value: unknown): value is VisualizePreset {
  return typeof value === "string" && VALID_PRESETS.has(value as VisualizePreset);
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const { id } = await context.params;
  const chunk = getChunk(id);
  if (!chunk) {
    return NextResponse.json({ error: "Chunk not found." }, { status: 404 });
  }
  return NextResponse.json({ visuals: listVisualExplanationsByChunk(id) });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const chunk = getChunk(id);
    if (!chunk) {
      return NextResponse.json({ error: "Chunk not found." }, { status: 404 });
    }
    const subject = getSubject(chunk.subject_id);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      mode?: VisualizeMode | VisualMode | string;
      preset?: VisualizePreset | string;
      customPrompt?: string;
      selectedText?: string;
      selected_text?: string;
      languageMode?: string;
      language_mode?: string;
      chunkId?: string;
    };

    const selectedText =
      (body.selectedText ?? body.selected_text ?? "").trim() ||
      chunk.content_markdown.slice(0, 1200).trim();

    const customPrompt =
      typeof body.customPrompt === "string" ? body.customPrompt.trim() : "";

    let preset: VisualizePreset | undefined = isValidPreset(body.preset)
      ? body.preset
      : undefined;
    if (!preset && body.mode === "storyboard_frames") {
      preset = "storyboard_frames";
    }

    let visualizeMode: VisualizeMode;
    if (
      body.mode === "auto" ||
      body.mode === "preset" ||
      body.mode === "custom"
    ) {
      visualizeMode = body.mode;
    } else if (customPrompt) {
      visualizeMode = "custom";
    } else if (
      body.mode === "storyboard_frames" ||
      (preset && preset !== "auto_best_fit")
    ) {
      visualizeMode = "preset";
    } else {
      visualizeMode = "auto";
    }

    if (visualizeMode === "custom" && !customPrompt) {
      return NextResponse.json(
        { error: "Please provide a custom visualization prompt." },
        { status: 400 }
      );
    }

    if (!preset && visualizeMode !== "custom") {
      preset = "auto_best_fit";
    }

    const dbMode: VisualMode =
      preset === "storyboard_frames" || body.mode === "storyboard_frames"
        ? "storyboard_frames"
        : "staged_diagram";

    const fallbackLang = (getSetting("default_language") ||
      "english") as LanguageMode;
    const requestedLang = body.languageMode ?? body.language_mode;
    const languageMode: LanguageMode = isValidLanguageMode(requestedLang)
      ? requestedLang
      : fallbackLang;

    const stages = await aiProvider.generateProgressiveVisuals({
      subjectId: subject.id,
      selectedText,
      surroundingChunkMarkdown: chunk.content_markdown,
      chapterTitle: chunk.chapter_title,
      topicTitle: chunk.topic_title,
      subjectTitle: subject.title,
      subjectObjective: subject.objective,
      domain: subject.domain_category,
      languageMode,
      mode: dbMode,
      visualizeMode,
      preset,
      customPrompt: customPrompt || undefined,
    });

    const visual = createVisualExplanation({
      chunk_id: chunk.id,
      selected_text: selectedText,
      mode: dbMode,
      language_mode: languageMode,
      stages,
    });

    return NextResponse.json(
      { visual, visualizeMode, preset: preset ?? null },
      { status: 201 }
    );
  } catch (err) {
    return errorResponse(err, 400);
  }
}
