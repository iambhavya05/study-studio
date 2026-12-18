import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertMaterialOwnership, withUserScope } from "@/lib/auth/guards";
import {
  YoutubeValidationError,
  getVideoWatchState,
  listVideoBookmarks,
  upsertVideoWatchProgressWithResult,
} from "@/lib/youtube-store";
import type { VideoWatchRange } from "@/types/study-studio-v5";

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMaterialOwnership(id, scope);
      const watchState = await getVideoWatchState(id);
      if (!watchState) {
        return NextResponse.json(
          { error: "Video study material not found." },
          { status: 404 }
        );
      }

      const bookmarks = await listVideoBookmarks(id);
      return NextResponse.json({ watchState, bookmarks });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMaterialOwnership(id, scope);

    let body: Record<string, unknown>;
    try {
      const parsed = (await req.json()) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Request body must be a JSON object." },
          { status: 400 }
        );
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const rawDuration = body.durationSec ?? body.duration_sec;
    if (rawDuration !== undefined && !isNonNegativeFiniteNumber(rawDuration)) {
      return NextResponse.json(
        { error: "durationSec must be a finite number >= 0." },
        { status: 400 }
      );
    }

    const rawLastPos = body.lastPositionSec ?? body.last_position_sec;
    if (rawLastPos !== undefined && !isNonNegativeFiniteNumber(rawLastPos)) {
      return NextResponse.json(
        { error: "lastPositionSec must be a finite number >= 0." },
        { status: 400 }
      );
    }

    const rawPlaybackRate = body.playbackRate ?? body.playback_rate;
    if (
      rawPlaybackRate !== undefined &&
      (typeof rawPlaybackRate !== "number" ||
        !Number.isFinite(rawPlaybackRate) ||
        rawPlaybackRate < 0.25 ||
        rawPlaybackRate > 4)
    ) {
      return NextResponse.json(
        { error: "playbackRate must be a finite number between 0.25 and 4." },
        { status: 400 }
      );
    }

    const rawCompleted = body.completed;
    if (rawCompleted !== undefined && typeof rawCompleted !== "boolean") {
      return NextResponse.json(
        { error: "completed must be a boolean." },
        { status: 400 }
      );
    }

    const rawActiveChunkId = body.activeChunkId ?? body.active_chunk_id;
    if (
      rawActiveChunkId !== undefined &&
      rawActiveChunkId !== null &&
      typeof rawActiveChunkId !== "string"
    ) {
      return NextResponse.json(
        { error: "activeChunkId must be a string or null." },
        { status: 400 }
      );
    }

    const rawSegment = body.watchedSegment ?? body.watched_segment;
    let watchedSegment: VideoWatchRange | null | undefined;
    if (rawSegment !== undefined) {
      if (rawSegment === null) {
        watchedSegment = null;
      } else if (
        Array.isArray(rawSegment) &&
        rawSegment.length === 2 &&
        isNonNegativeFiniteNumber(rawSegment[0]) &&
        isNonNegativeFiniteNumber(rawSegment[1])
      ) {
        watchedSegment = [rawSegment[0], rawSegment[1]];
      } else {
        return NextResponse.json(
          {
            error:
              "watchedSegment must be a [startSec, endSec] tuple of finite numbers >= 0.",
          },
          { status: 400 }
        );
      }
    }

    const result = await upsertVideoWatchProgressWithResult({
      materialId: id,
      durationSec: rawDuration,
      lastPositionSec: rawLastPos,
      watchedSegment,
      playbackRate: rawPlaybackRate,
      completed: rawCompleted,
      activeChunkId: rawActiveChunkId,
    });

    if (!result) {
      return NextResponse.json(
        { error: "Video study material not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      watchState: result.watchState,
      ...(result.updatedChunk ? { updatedChunk: result.updatedChunk } : {}),
    });
    });
  } catch (err) {
    if (err instanceof YoutubeValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 400);
  }
}
