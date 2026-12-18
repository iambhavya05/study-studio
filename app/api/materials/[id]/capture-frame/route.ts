import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { getChunk } from "@/lib/db";
import { assertSubjectOwnership, withUserScope } from "@/lib/auth/guards";
import { assertSafeExternalUrl } from "@/lib/ingestion/extractors";
import { getMaterial, getMaterialSource } from "@/lib/materials/store";
import {
  detectMimeTypeFromMagic,
  saveMediaAssetBuffer,
} from "@/lib/media/store";
import { buildYoutubeWatchUrl, extractYoutubeVideoId, formatTimestamp } from "@/lib/youtube";
import { getVideoWatchState } from "@/lib/youtube-store";

const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const FRAME_TIMEOUT_MS = 8000;

async function fetchYoutubeThumbnail(
  videoId: string
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const candidates = [
    `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
  ];

  for (const url of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FRAME_TIMEOUT_MS);
    try {
      const safeUrl = await assertSafeExternalUrl(url);
      const res = await fetch(safeUrl.toString(), {
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudyStudio/1.0",
          Accept: "image/jpeg,image/webp,image/png,image/*;q=0.8",
        },
      });
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        continue;
      }

      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      let exceeded = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > MAX_FRAME_BYTES) {
            exceeded = true;
            await reader.cancel().catch(() => {});
            break;
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }

      if (exceeded || total === 0) continue;
      const buffer = Buffer.concat(chunks, total);
      const mimeType = detectMimeTypeFromMagic(buffer);
      if (!mimeType) continue;
      return { buffer, mimeType };
    } catch {
      // Fall back to hqdefault.jpg
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: materialId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const material = await getMaterial(materialId);
      const watchState = await getVideoWatchState(materialId);
      if (!material && !watchState) {
        return NextResponse.json(
          { error: "Study material not found." },
          { status: 404 }
        );
      }

      const subjectId = material?.subject_id || watchState!.subject_id;
      await assertSubjectOwnership(subjectId, scope);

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

    const rawTs = body.timestampSec ?? body.timestamp_sec;
    if (
      typeof rawTs !== "number" ||
      !Number.isFinite(rawTs) ||
      rawTs < 0
    ) {
      return NextResponse.json(
        { error: "timestampSec must be a finite number >= 0." },
        { status: 400 }
      );
    }

    const rawChunkId = body.chunkId ?? body.chunk_id;
    let chunkId: string | null = null;
    if (rawChunkId !== undefined && rawChunkId !== null) {
      if (typeof rawChunkId !== "string") {
        return NextResponse.json(
          { error: "chunkId must be a string or null." },
          { status: 400 }
        );
      }
      if (rawChunkId.trim()) {
        const chunk = await getChunk(rawChunkId.trim());
        if (!chunk || chunk.subject_id !== subjectId) {
          return NextResponse.json(
            { error: "chunkId does not belong to this subject." },
            { status: 400 }
          );
        }
        chunkId = chunk.id;
      }
    }

    const formattedTs = formatTimestamp(rawTs);
    const caption =
      typeof body.caption === "string" && body.caption.trim()
        ? body.caption.trim()
        : `Video frame at ${formattedTs}`;

    const rawVideoId = body.videoId ?? body.video_id;
    const materialSource = material?.source_ref
      ? null
      : await getMaterialSource(materialId);
    const sourceFallback = material?.source_ref
      ? extractYoutubeVideoId(material.source_ref)
      : materialSource?.original_ref
        ? extractYoutubeVideoId(materialSource.original_ref)
        : null;

    const resolvedVideoId =
      (typeof rawVideoId === "string"
        ? extractYoutubeVideoId(rawVideoId)
        : null) ||
      watchState?.video_id ||
      sourceFallback;

    const sourceUrl = resolvedVideoId
      ? `${buildYoutubeWatchUrl(resolvedVideoId)}&t=${Math.floor(rawTs)}s`
      : null;

    const rawImageDataUrl = body.imageDataUrl ?? body.image_data_url;
    if (rawImageDataUrl !== undefined && rawImageDataUrl !== null) {
      if (typeof rawImageDataUrl !== "string") {
        return NextResponse.json(
          { error: "imageDataUrl must be a base64 image data URL string." },
          { status: 400 }
        );
      }
      const match = rawImageDataUrl
        .trim()
        .match(
          /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i
        );
      if (!match) {
        return NextResponse.json(
          {
            error:
              "imageDataUrl must be a valid base64 PNG, JPEG, or WebP data URL.",
          },
          { status: 400 }
        );
      }
      const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
      if (buffer.length === 0 || buffer.length > MAX_FRAME_BYTES) {
        return NextResponse.json(
          { error: "Captured frame image is empty or exceeds the 8 MB limit." },
          { status: 400 }
        );
      }
      const magicMime = detectMimeTypeFromMagic(buffer);
      if (!magicMime) {
        return NextResponse.json(
          { error: "Captured image payload is not a valid image file." },
          { status: 400 }
        );
      }

      const asset = await saveMediaAssetBuffer({
        subjectId,
        materialId,
        chunkId,
        originType: "youtube_frame",
        buffer,
        mimeType: magicMime,
        caption,
        altText: caption,
        sourceUrl,
      });

      return NextResponse.json({ asset }, { status: 201 });
    }

    if (!resolvedVideoId) {
      return NextResponse.json(
        {
          error:
            "Could not resolve a YouTube videoId for this material. Pass videoId or imageDataUrl.",
        },
        { status: 400 }
      );
    }

    const fetched = await fetchYoutubeThumbnail(resolvedVideoId);
    if (!fetched) {
      return NextResponse.json(
        {
          error:
            "Unable to download a YouTube frame thumbnail for this video.",
        },
        { status: 502 }
      );
    }

    const asset = await saveMediaAssetBuffer({
      subjectId,
      materialId,
      chunkId,
      originType: "youtube_frame",
      buffer: fetched.buffer,
      mimeType: fetched.mimeType,
      caption,
      altText: caption,
      sourceUrl,
    });

    return NextResponse.json({ asset }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
