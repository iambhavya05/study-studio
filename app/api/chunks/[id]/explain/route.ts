import { NextRequest, NextResponse } from "next/server";
import { createExplanation, getSetting, getSubject } from "@/lib/db";
import {
  INACTIVE_MATERIAL_AI_ERROR,
  isChunkMaterialActive,
} from "@/lib/materials/store";
import { aiProvider } from "@/lib/ai/provider";
import { isValidLanguageMode } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";
import { assertChunkOwnership, withUserScope } from "@/lib/auth/guards";
import type { LanguageMode } from "@/lib/types";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const chunk = await assertChunkOwnership(id, scope);
      if (!(await isChunkMaterialActive(chunk))) {
        return NextResponse.json(
          { error: INACTIVE_MATERIAL_AI_ERROR },
          { status: 400 }
        );
      }
      const subject = await getSubject(chunk.subject_id, scope);
      if (!subject) {
        return NextResponse.json({ error: "Subject not found." }, { status: 404 });
      }

    const body = (await req.json()) as {
      selected_text?: string;
      language_mode?: string;
      custom_prompt?: string;
    };

    const selectedText = (body.selected_text || "").trim();
    if (!selectedText) {
      return NextResponse.json(
        { error: "Select some text to explain." },
        { status: 400 }
      );
    }

    const fallbackLang = ((await getSetting("default_language")) ||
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
      customPrompt: typeof body.custom_prompt === "string" ? body.custom_prompt : undefined,
    });

    const explanation = await createExplanation({
      chunk_id: chunk.id,
      selected_text: selectedText,
      language_mode: languageMode,
      explanation_markdown: explanationMarkdown,
    });

    return NextResponse.json({ explanation }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
