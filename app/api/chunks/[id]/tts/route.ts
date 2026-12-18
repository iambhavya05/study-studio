import { NextRequest, NextResponse } from "next/server";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";
import { assertChunkOwnership, withUserScope } from "@/lib/auth/guards";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const chunk = await assertChunkOwnership(id, scope);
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
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
