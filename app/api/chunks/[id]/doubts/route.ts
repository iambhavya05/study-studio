import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  clearDoubtsByChunk,
  createDoubtMessage,
  getSubject,
  listDoubtsByChunk,
} from "@/lib/db";
import {
  INACTIVE_MATERIAL_AI_ERROR,
  isChunkMaterialActive,
} from "@/lib/materials/store";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";
import { assertChunkOwnership, withUserScope } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertChunkOwnership(id, scope);
      return NextResponse.json({ doubts: await listDoubtsByChunk(id) });
    });
  } catch (err) {
    return errorResponse(err, 401);
  }
}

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

    const body = (await req.json()) as { message?: string };
    const question = (body.message || "").trim();
    if (!question) {
      return NextResponse.json(
        { error: "Please enter a question or doubt." },
        { status: 400 }
      );
    }

    const priorHistory = await listDoubtsByChunk(id);
    const reply = await aiProvider.answerDoubt({
      question,
      history: priorHistory,
      chunkMarkdown: chunk.content_markdown,
      chapterTitle: chunk.chapter_title,
      topicTitle: chunk.topic_title,
      subjectTitle: subject.title,
      subjectObjective: subject.objective,
      domain: subject.domain_category,
    });

    const userMsg = await createDoubtMessage({
      chunk_id: id,
      role: "user",
      message_markdown: question,
    });
    const assistantMsg = await createDoubtMessage({
      chunk_id: id,
      role: "assistant",
      message_markdown: reply,
    });

    return NextResponse.json(
      { userMessage: userMsg, assistantMessage: assistantMsg },
      { status: 201 }
    );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertChunkOwnership(id, scope);
      await clearDoubtsByChunk(id);
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
