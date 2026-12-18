import { NextRequest, NextResponse } from "next/server";
import { listChunksBySubject } from "@/lib/db";
import {
  filterActiveChunksForSubject,
  listMaterialsBySubject,
} from "@/lib/materials/store";
import {
  aiProvider,
  hasConfiguredApiKey,
  MissingApiKeyError,
  type DraftObjectiveMilestone,
} from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import {
  buildDeterministicObjectiveDrafts,
  replaceOrSeedDraftedObjectives,
  seedObjectivesFromSyllabus,
} from "@/lib/objectives-store";
import { parseSyllabusText } from "@/lib/syllabus-parser";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ subject }) => {

    let body: {
      replaceExisting?: unknown;
      allowOfflineFallback?: unknown;
      source?: unknown;
    } = {};
    try {
      const text = await req.text();
      if (text.trim()) {
        body = JSON.parse(text) as {
          replaceExisting?: unknown;
          allowOfflineFallback?: unknown;
          source?: unknown;
        };
      }
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const replaceExisting = body.replaceExisting === true;
    const allowOfflineFallback = body.allowOfflineFallback !== false;

    const allMaterials = await listMaterialsBySubject(subjectId);
    const activeMaterials = allMaterials.filter((m) => m.is_active);
    const allChunks = await listChunksBySubject(subjectId);
    const activeChunks = await filterActiveChunksForSubject(subjectId, allChunks);

    if (
      (body.source === "syllabus" ||
        (activeMaterials.length === 0 && activeChunks.length === 0)) &&
      subject.syllabus_text?.trim()
    ) {
      const useAi = await hasConfiguredApiKey();
      const blueprint = await parseSyllabusText(subject.syllabus_text, {
        subjectTitle: subject.title,
        subjectObjective: subject.objective,
        domain: subject.domain_category,
        useAi,
      });
      if (blueprint.parts.length > 0) {
        const objectives = await seedObjectivesFromSyllabus(subjectId, blueprint, {
          replaceExisting,
        });
        return NextResponse.json({
          objectives,
          usedAi: blueprint.parserMode === "ai_refined",
          fromSyllabus: true,
        });
      }
    }

    if (activeMaterials.length === 0 && activeChunks.length === 0) {
      return NextResponse.json(
        {
          error:
            "Add or activate at least one study material (or attach a Syllabus) before drafting objectives.",
        },
        { status: 400 }
      );
    }

    let drafts: DraftObjectiveMilestone[] = [];
    let usedAi = false;

    if (await hasConfiguredApiKey()) {
      try {
        drafts = await aiProvider.draftSubjectObjectives({
          subjectTitle: subject.title,
          subjectObjective: subject.objective,
          domain: subject.domain_category,
          materials: activeMaterials.map((m) => ({
            id: m.id,
            title: m.title,
            source_type: m.source_type,
          })),
          chunks: activeChunks.map((c) => ({
            id: c.id,
            material_id: c.material_id,
            source_id: c.source_id,
            chapter_title: c.chapter_title,
            topic_title: c.topic_title,
            media_start_sec: c.media_start_sec,
            media_end_sec: c.media_end_sec,
          })),
        });
        usedAi = true;
      } catch (err) {
        if (!allowOfflineFallback) {
          return errorResponse(err, 502);
        }
        drafts = buildDeterministicObjectiveDrafts({
          subjectTitle: subject.title,
          subjectObjective: subject.objective,
          materials: activeMaterials.map((m) => ({
            id: m.id,
            title: m.title,
            source_type: m.source_type,
          })),
          chunks: activeChunks,
        });
        usedAi = false;
      }
    } else {
      if (!allowOfflineFallback) {
        return errorResponse(new MissingApiKeyError(), 400);
      }
      drafts = buildDeterministicObjectiveDrafts({
        subjectTitle: subject.title,
        subjectObjective: subject.objective,
        materials: activeMaterials.map((m) => ({
          id: m.id,
          title: m.title,
          source_type: m.source_type,
        })),
        chunks: activeChunks,
      });
      usedAi = false;
    }

    if (drafts.length === 0) {
      return NextResponse.json(
        { error: "Unable to draft milestones from current active materials." },
        { status: 400 }
      );
    }

    const objectives = await replaceOrSeedDraftedObjectives(subjectId, drafts, {
      replaceExisting,
    });

    return NextResponse.json({ objectives, usedAi });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
