import { NextRequest, NextResponse } from "next/server";
import { getChunk } from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const chunk = getChunk(id);
    if (!chunk) {
      return NextResponse.json({ error: "Chunk not found." }, { status: 404 });
    }

    const { fileName, cached } = await aiProvider.generateChunkTtsAudio({
      chunkId: chunk.id,
      contentMarkdown: chunk.content_markdown,
      topicTitle: chunk.topic_title,
    });

    return NextResponse.json({
      audioUrl: `/api/audio/${encodeURIComponent(fileName)}`,
      fileName,
      cached,
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
