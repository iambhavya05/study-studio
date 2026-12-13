import { NextRequest, NextResponse } from "next/server";
import {
  completeLiveSessionAndUpdateChunks,
  ConflictError,
  getLiveSessionWithTurns,
  getSubject,
  listChunksBySubject,
} from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: sessionId } = await context.params;
    const data = getLiveSessionWithTurns(sessionId);
    if (!data) {
      return NextResponse.json(
        { error: "Live session not found." },
        { status: 404 }
      );
    }
    if (data.session.completed_at !== null) {
      return NextResponse.json(
        { error: "This live session has already been completed." },
        { status: 409 }
      );
    }

    const body = (await req.json()) as { actual_duration_sec?: number };
    const actualDurationSec = Math.max(
      0,
      Math.round(
        typeof body.actual_duration_sec === "number" &&
          Number.isFinite(body.actual_duration_sec)
          ? body.actual_duration_sec
          : data.session.actual_duration_sec
      )
    );

    const subject = getSubject(data.session.subject_id);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const allChunks = listChunksBySubject(subject.id);
    const groundedChunks = allChunks.filter((c) =>
      data.session.syllabus_chunk_ids.includes(c.id)
    );

    const graded = await aiProvider.gradeLiveInterview({
      subjectTitle: subject.title,
      subjectObjective: subject.objective,
      domain: subject.domain_category,
      sessionType: data.session.session_type,
      simulationRole: data.session.simulation_role,
      difficulty: data.session.difficulty,
      bloomLevels: data.session.bloom_levels,
      plannedDurationSec: data.session.planned_duration_sec,
      actualDurationSec,
      chunks: groundedChunks,
      turns: data.turns,
    });

    const completed = completeLiveSessionAndUpdateChunks({
      session_id: sessionId,
      actual_duration_sec: actualDurationSec,
      mastery_score: graded.mastery_score,
      clarity_score: graded.clarity_score,
      time_value_score: graded.time_value_score,
      overall_rating: graded.overall_rating,
      ai_debrief_markdown: graded.ai_debrief_markdown,
      chunkScores: graded.chunkScores,
    });

    return NextResponse.json(completed);
  } catch (err) {
    if (err instanceof ConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    return errorResponse(err, 400);
  }
}
