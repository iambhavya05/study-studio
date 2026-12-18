import { NextRequest, NextResponse } from "next/server";
import {
  getLiveSessionWithTurns,
  getSubject,
  listChunksBySubject,
} from "@/lib/db";
import { filterActiveChunksForSubject } from "@/lib/materials/store";
import { aiProvider } from "@/lib/ai/provider";
import {
  getActiveOrDefaultExamProfile,
  getLearningNodeById,
} from "@/lib/exam/blueprint";
import { getProvenanceBlocksForNode } from "@/lib/exam/ingestion-mapper";
import { buildTeachToMasterSystemPrompt } from "@/lib/exam/teach-to-master";
import { errorResponse } from "@/lib/api-helpers";
import { assertLiveSessionOwnership, withUserScope } from "@/lib/auth/guards";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertLiveSessionOwnership(id, scope);
      const data = await getLiveSessionWithTurns(id);
      if (!data) {
        return NextResponse.json(
          { error: "Live session not found." },
          { status: 404 }
        );
      }

      let bodyPreset: string | undefined;
      let bodyNodeId: string | undefined;
      try {
        const parsed = (await req.json()) as {
          preset?: string;
          nodeId?: string;
        };
        bodyPreset = parsed?.preset;
        bodyNodeId = parsed?.nodeId;
      } catch {
        // empty POST body is normal for standard live token calls
      }

      const subject = await getSubject(data.session.subject_id, scope);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const allChunks = await listChunksBySubject(subject.id);
    const activeChunks = await filterActiveChunksForSubject(subject.id, allChunks);
    const grounded = activeChunks.filter((c) =>
      data.session.syllabus_chunk_ids.includes(c.id)
    );

    if (grounded.length === 0) {
      return NextResponse.json(
        {
          error:
            "All chunks in this session's syllabus are disabled in Study Material Manager. Enable at least one material to continue.",
        },
        { status: 400 }
      );
    }

    const conn = await aiProvider.getLiveSessionConnectionInfo();

    const rawRole = String(data.session.simulation_role || "");
    const isTeachToMaster =
      bodyPreset === "teach_to_master" ||
      rawRole === "teach_to_master" ||
      rawRole.startsWith("teach_to_master:");
    const teachNodeId =
      bodyNodeId ||
      (rawRole.startsWith("teach_to_master:")
        ? rawRole.slice("teach_to_master:".length)
        : null);

    let systemPrompt = "";
    if (isTeachToMaster) {
      const profile = await getActiveOrDefaultExamProfile();
      const node =
        (teachNodeId ? await getLearningNodeById(teachNodeId) : null) ?? {
          id: grounded[0]?.id ?? subject.id,
          exam_profile_id: profile?.id ?? "",
          parent_id: null,
          kind: "competency" as const,
          section_key: subject.title,
          title: grounded[0]?.topic_title || subject.title,
          description: subject.objective,
          exam_weightage: 10,
          required_bloom_level: "analyze",
          estimated_minutes: 15,
          sort_order: 0,
        };
      const provBlocks = teachNodeId ? await getProvenanceBlocksForNode(teachNodeId) : [];
      const refSummary =
        provBlocks.length > 0
          ? provBlocks
              .slice(0, 3)
              .map((b) => b.cleaned_text || b.assembled_markdown)
              .join("\n\n")
          : grounded.map((c) => c.content_markdown).join("\n\n");
      systemPrompt = buildTeachToMasterSystemPrompt({
        examName: profile?.name || subject.title,
        node,
        referenceSummary: refSummary,
      });
    } else {
      systemPrompt = aiProvider.buildLiveSessionSystemPrompt({
        sessionType: data.session.session_type,
        simulationRole: data.session.simulation_role,
        subjectTitle: subject.title,
        subjectObjective: subject.objective,
        domain: subject.domain_category,
        languageMode: data.session.language_mode,
        difficulty: data.session.difficulty,
        bloomLevels: data.session.bloom_levels,
        chunks: grounded,
        plannedDurationSec: data.session.planned_duration_sec,
      });
    }

    return NextResponse.json({
      ...conn,
      systemPrompt,
      preset: isTeachToMaster ? "teach_to_master" : "standard",
    });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
