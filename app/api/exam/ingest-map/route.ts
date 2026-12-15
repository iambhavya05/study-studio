import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { getDb } from "@/lib/db";
import {
  buildChunkProvenanceLayers,
  getProvenanceBlocksForNode,
  mapChunksToLearningNodes,
} from "@/lib/exam/ingestion-mapper";

export async function GET(req: NextRequest) {
  try {
    await connection();
    const nodeId = req.nextUrl.searchParams.get("nodeId")?.trim() || "";
    if (!nodeId) {
      return NextResponse.json(
        { error: "nodeId query parameter is required." },
        { status: 400 }
      );
    }

    const blocks = getProvenanceBlocksForNode(nodeId);
    return NextResponse.json({ blocks });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const body = (rawBody.trim() ? JSON.parse(rawBody) : {}) as {
      examProfileId?: string;
      exam_profile_id?: string;
      chunkIds?: string[];
      chunk_ids?: string[];
      subjectId?: string;
      subject_id?: string;
      useAi?: boolean;
      use_ai?: boolean;
    };

    const rawExamProfileId = (
      body.examProfileId ??
      body.exam_profile_id ??
      ""
    ).trim();
    const rawChunkIds = body.chunkIds ?? body.chunk_ids;
    const subjectId = (body.subjectId ?? body.subject_id ?? "").trim() || undefined;
    const useAi = body.useAi ?? body.use_ai;

    if (rawChunkIds !== undefined && !Array.isArray(rawChunkIds)) {
      return NextResponse.json(
        { error: "chunkIds must be an array of chunk IDs." },
        { status: 400 }
      );
    }

    const chunkIds = Array.isArray(rawChunkIds)
      ? rawChunkIds.map((id) => String(id).trim()).filter(Boolean)
      : undefined;

    const db = getDb();
    let examProfileId = rawExamProfileId;

    if (examProfileId) {
      const exists = db
        .prepare("SELECT id FROM exam_profiles WHERE id = ?")
        .get(examProfileId) as { id: string } | undefined;
      if (!exists) {
        return NextResponse.json(
          { error: "Exam profile not found." },
          { status: 404 }
        );
      }
    } else {
      const activeProfile = db
        .prepare(
          `SELECT id
           FROM exam_profiles
           ORDER BY CASE WHEN status = 'verified' THEN 0 ELSE 1 END,
                    updated_at DESC
           LIMIT 1`
        )
        .get() as { id: string } | undefined;
      examProfileId = activeProfile?.id || "";
    }

    if (!examProfileId) {
      const prov = await buildChunkProvenanceLayers(chunkIds, subjectId, {
        useAi: useAi !== false,
      });
      return NextResponse.json({
        examProfileId: null,
        mappedCount: 0,
        skippedDuplicates: 0,
        flaggedConflicts: 0,
        blocksCreated: 0,
        provenanceProcessed: prov.processedCount,
      });
    }

    const result = await mapChunksToLearningNodes({
      examProfileId,
      chunkIds,
      subjectId,
      useAi: useAi !== false,
    });

    return NextResponse.json({
      examProfileId: result.examProfileId,
      mappedCount: result.mappedCount,
      skippedDuplicates: result.skippedDuplicates,
      flaggedConflicts: result.flaggedConflicts,
      blocksCreated: result.blocksCreated,
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
