import { NextRequest, NextResponse } from "next/server";
import {
  createExplanation,
  getChunk,
  getSetting,
  getSubject,
} from "@/lib/db";
import {
  INACTIVE_MATERIAL_AI_ERROR,
  isChunkMaterialActive,
} from "@/lib/materials/store";
import { aiProvider } from "@/lib/ai/provider";
import { isValidLanguageMode } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";
import type { LanguageMode } from "@/lib/types";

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
    if (!isChunkMaterialActive(chunk)) {
      return NextResponse.json(
        { error: INACTIVE_MATERIAL_AI_ERROR },
        { status: 400 }
      );
    }
    const subject = getSubject(chunk.subject_id);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const body = (await req.json()) as {
      selected_text?: string;
      language_mode?: string;
    };

    const selectedText = (body.selected_text || "").trim();
    if (!selectedText) {
      return NextResponse.json(
        { error: "Select some text to explain." },
        { status: 400 }
      );
    }

    const fallbackLang = (getSetting("default_language") ||
      "english") as LanguageMode;
    const languageMode: LanguageMode = isValidLanguageMode(body.language_mode)
      ? body.language_mode
      : fallbackLang;

    const explanationMarkdown = await aiProvider.explainSelection({
      selectedText,
      surroundingChunkMarkdown: chunk.content_markdown,
      chapterTitle: chunk.chapter_title,
      topicTitle: chunk.topic_title,
      subjectTitle: subject.title,
      subjectObjective: subject.objective,
      domain: subject.domain_category,
      languageMode,
    });

    const explanation = createExplanation({
      chunk_id: chunk.id,
      selected_text: selectedText,
      language_mode: languageMode,
      explanation_markdown: explanationMarkdown,
    });

    return NextResponse.json({ explanation }, { status: 201 });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
