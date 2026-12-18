import { NextRequest, NextResponse } from "next/server";
import {
  completeLiveSessionAndUpdateChunks,
  ConflictError,
  getLiveSessionWithTurns,
  getSubject,
  listChunksBySubject,
} from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import {
  getActiveOrDefaultExamProfile,
  getLearningNodeById,
} from "@/lib/exam/blueprint";
import { evaluateTeachToMasterSession } from "@/lib/exam/teach-to-master";
import { evaluateTrackVoiceDefense } from "@/lib/exam/voice-defense-bridge";
import { errorResponse } from "@/lib/api-helpers";
import { assertLiveSessionOwnership, withUserScope } from "@/lib/auth/guards";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: sessionId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertLiveSessionOwnership(sessionId, scope);
      const data = await getLiveSessionWithTurns(sessionId);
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

    const subject = await getSubject(data.session.subject_id, scope);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const allChunks = await listChunksBySubject(subject.id);
    const groundedChunks = allChunks.filter((c) =>
      data.session.syllabus_chunk_ids.includes(c.id)
    );

    const rawRole = String(data.session.simulation_role || "");
    const isTrackDefense = rawRole.startsWith("teach_to_master_track:");
    const isTeachToMaster =
      !isTrackDefense &&
      (rawRole === "teach_to_master" || rawRole.startsWith("teach_to_master:"));
    const teachNodeId = rawRole.startsWith("teach_to_master:")
      ? rawRole.slice("teach_to_master:".length)
      : null;

    let teachToMasterEvaluation = null;
    let voiceDefenseResult = null;
    let graded;
    if (isTrackDefense) {
      const parts = rawRole.slice("teach_to_master_track:".length).split(":");
      const defenseTrackId = parts[0] || "";
      const defenseSyllabusNodeId = parts[1] || null;
      const defenseStageId = parts[2] || null;
      if (defenseTrackId) {
        voiceDefenseResult = await evaluateTrackVoiceDefense({
          trackId: defenseTrackId,
          stageId: defenseStageId,
          syllabusNodeId: defenseSyllabusNodeId,
          nodeTitle: groundedChunks[0]?.topic_title || subject.title,
          turns: data.turns.map((t) => ({
            speaker: t.speaker,
            transcript_text: t.transcript_text,
          })),
          referenceSummary: groundedChunks
            .map((c) => c.content_markdown)
            .join("\n\n"),
          autoUpdateMastery: true,
        });
        graded = {
          mastery_score: voiceDefenseResult.accuracyScore,
          clarity_score: voiceDefenseResult.clarityScore,
          time_value_score: voiceDefenseResult.passed ? 92 : 58,
          overall_rating: voiceDefenseResult.overallScore,
          ai_debrief_markdown: voiceDefenseResult.summaryFeedback,
          chunkScores: groundedChunks.map((c) => ({
            chunk_id: c.id,
            score: voiceDefenseResult!.overallScore,
          })),
        };
      }
    } else if (isTeachToMaster) {
      const profile = await getActiveOrDefaultExamProfile();
      const node = teachNodeId ? await getLearningNodeById(teachNodeId) : null;
      if (node) {
        teachToMasterEvaluation = await evaluateTeachToMasterSession({
          node,
          turns: data.turns.map((t) => ({
            speaker: t.speaker,
            transcript_text: t.transcript_text,
            timestamp_sec: t.timestamp_sec,
          })),
          examName: profile?.name || subject.title,
        });
      }
      if (teachToMasterEvaluation) {
        graded = {
          mastery_score: teachToMasterEvaluation.accuracy_score,
          clarity_score: teachToMasterEvaluation.clarity_score,
          time_value_score: teachToMasterEvaluation.passed ? 90 : 55,
          overall_rating: Math.round(
            (teachToMasterEvaluation.accuracy_score +
              teachToMasterEvaluation.clarity_score) /
              2
          ),
          ai_debrief_markdown: teachToMasterEvaluation.summary_feedback,
          chunkScores: groundedChunks.map((c) => ({
            chunk_id: c.id,
            score: Math.round(
              (teachToMasterEvaluation!.accuracy_score +
                teachToMasterEvaluation!.clarity_score) /
                2
            ),
          })),
        };
      }
    }

    if (!graded) {
      graded = await aiProvider.gradeLiveInterview({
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
    }

    const completed = await completeLiveSessionAndUpdateChunks({
      session_id: sessionId,
      actual_duration_sec: actualDurationSec,
      mastery_score: graded.mastery_score,
      clarity_score: graded.clarity_score,
      time_value_score: graded.time_value_score,
      overall_rating: graded.overall_rating,
      ai_debrief_markdown: graded.ai_debrief_markdown,
      chunkScores: graded.chunkScores,
    });

    return NextResponse.json({
      ...completed,
      teachToMasterEvaluation,
      voiceDefenseResult,
    });
    });
  } catch (err) {
    if (err instanceof ConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    return errorResponse(err, 400);
  }
}
