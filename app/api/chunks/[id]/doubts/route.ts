import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  clearDoubtsByChunk,
  createDoubtMessage,
  getChunk,
  getSubject,
  listDoubtsByChunk,
} from "@/lib/db";
import {
  INACTIVE_MATERIAL_AI_ERROR,
  isChunkMaterialActive,
} from "@/lib/materials/store";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";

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
  return NextResponse.json({ doubts: listDoubtsByChunk(id) });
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

    const body = (await req.json()) as { message?: string };
    const question = (body.message || "").trim();
    if (!question) {
      return NextResponse.json(
        { error: "Please enter a question or doubt." },
        { status: 400 }
      );
    }

    const priorHistory = listDoubtsByChunk(id);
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

    const userMsg = createDoubtMessage({
      chunk_id: id,
      role: "user",
      message_markdown: question,
    });
    const assistantMsg = createDoubtMessage({
      chunk_id: id,
      role: "assistant",
      message_markdown: reply,
    });

    return NextResponse.json(
      { userMessage: userMsg, assistantMessage: assistantMsg },
      { status: 201 }
    );
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  clearDoubtsByChunk(id);
  return NextResponse.json({ ok: true });
}
