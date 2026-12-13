import { NextRequest, NextResponse } from "next/server";
import {
  getLiveSessionWithTurns,
  getSubject,
  listChunksBySubject,
} from "@/lib/db";
import { filterActiveChunksForSubject } from "@/lib/materials/store";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const data = getLiveSessionWithTurns(id);
    if (!data) {
      return NextResponse.json(
        { error: "Live session not found." },
        { status: 404 }
      );
    }

    const subject = getSubject(data.session.subject_id);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const allChunks = listChunksBySubject(subject.id);
    const activeChunks = filterActiveChunksForSubject(subject.id, allChunks);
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

    const systemPrompt = aiProvider.buildLiveSessionSystemPrompt({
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

    return NextResponse.json({
      ...conn,
      systemPrompt,
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
