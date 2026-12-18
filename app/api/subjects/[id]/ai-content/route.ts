import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import {
  createStudioArtifact,
  generateStudioArtifact,
  getManagedAiContentItem,
  isValidAiContentEntityKind,
  isValidStudioArtifactType,
  listManagedAiContent,
  StudioContentNotFoundError,
  StudioContentValidationError,
  updateAiContentItem,
} from "@/lib/studio-content";
import type { AiContentEntityKind } from "@/types/study-studio-v5";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async () => {
      const sp = req.nextUrl.searchParams;
      const rawChunkId = sp.get("chunkId");
      const chunkId =
        rawChunkId && rawChunkId !== "all" && rawChunkId.trim()
          ? rawChunkId.trim()
          : null;

      const rawKind = sp.get("kind");
      let kind: AiContentEntityKind | "all" = "all";
      if (rawKind && rawKind !== "all") {
        if (!isValidAiContentEntityKind(rawKind)) {
          return NextResponse.json(
            { error: `Invalid kind filter: ${rawKind}` },
            { status: 400 }
          );
        }
        kind = rawKind;
      }

      const rawPinned = sp.get("pinned");
      const pinnedOnly = rawPinned === "true" || rawPinned === "1";

      const items = await listManagedAiContent(id, {
        chunkId,
        kind,
        pinnedOnly,
      });

      return NextResponse.json({ items });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async () => {

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const artifactType = body.artifactType ?? body.artifact_type;
    if (!isValidStudioArtifactType(artifactType)) {
      return NextResponse.json(
        { error: "Valid artifactType is required." },
        { status: 400 }
      );
    }

    const rawChunkId = body.chunkId ?? body.chunk_id;
    const chunkId =
      typeof rawChunkId === "string" && rawChunkId.trim()
        ? rawChunkId.trim()
        : null;
    const title = typeof body.title === "string" ? body.title : undefined;
    const customPrompt =
      typeof body.customPrompt === "string"
        ? body.customPrompt
        : typeof body.custom_prompt === "string"
          ? body.custom_prompt
          : undefined;
    const isPinned = Boolean(body.isPinned ?? body.is_pinned);

    if (body.generate === true) {
      let artifact = await generateStudioArtifact({
        subjectId,
        chunkId,
        artifactType,
        title,
        customPrompt,
      });

      if (isPinned && !artifact.is_pinned) {
        await updateAiContentItem({
          id: artifact.id,
          kind: "studio_artifact",
          is_pinned: true,
        });
        artifact = { ...artifact, is_pinned: true };
      }

      const item = await getManagedAiContentItem(artifact.id, "studio_artifact");
      return NextResponse.json({ artifact, item }, { status: 201 });
    }

    if (typeof title !== "string" || !title.trim()) {
      return NextResponse.json(
        { error: "title is required when creating an artifact." },
        { status: 400 }
      );
    }

    const rawPayloadJson = body.payloadJson ?? body.payload_json;
    let payloadJson: string;
    if (typeof rawPayloadJson === "string") {
      payloadJson = rawPayloadJson;
    } else if (body.payload !== undefined && body.payload !== null) {
      payloadJson = JSON.stringify(body.payload);
    } else {
      return NextResponse.json(
        { error: "payloadJson or payload is required." },
        { status: 400 }
      );
    }

    const artifact = await createStudioArtifact({
      subjectId,
      chunkId,
      artifactType,
      title,
      payloadJson,
      isPinned,
    });
    const item = await getManagedAiContentItem(artifact.id, "studio_artifact");
    return NextResponse.json({ artifact, item }, { status: 201 });
    });
  } catch (err) {
    if (err instanceof StudioContentNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof StudioContentValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 500);
  }
}
