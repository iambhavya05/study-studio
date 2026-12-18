import { NextRequest, NextResponse } from "next/server";
import {
  completeEvaluationAndUpdateChunks,
  ConflictError,
  getEvaluationWithQuestions,
  getSubject,
  listChunksBySubject,
  updateEvaluationQuestionAnswer,
} from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";
import { assertEvaluationOwnership, withUserScope } from "@/lib/auth/guards";
import type { Chunk } from "@/lib/types";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: evalId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertEvaluationOwnership(evalId, scope);
      const initial = await getEvaluationWithQuestions(evalId);
    if (!initial) {
      return NextResponse.json(
        { error: "Evaluation not found." },
        { status: 404 }
      );
    }

    if (initial.evaluation.status !== "in_progress") {
      return NextResponse.json(
        { error: "This evaluation has already been submitted." },
        { status: 409 }
      );
    }

    const body = (await req.json()) as {
      actual_duration_sec?: number;
      overtime?: boolean;
      answers?: {
        question_id: string;
        user_answer_text?: string;
        time_spent_sec?: number;
      }[];
    };

    // Persist any final in-flight answers/timings before grading
    if (Array.isArray(body.answers)) {
      for (const a of body.answers) {
        await updateEvaluationQuestionAnswer(a.question_id, {
          user_answer_text: a.user_answer_text,
          time_spent_sec: a.time_spent_sec,
        });
      }
    }

    const latest = (await getEvaluationWithQuestions(evalId))!;
    const subject = await getSubject(latest.evaluation.subject_id, scope);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const actualDurationSec = Math.max(
      0,
      Math.round(
        typeof body.actual_duration_sec === "number" &&
          Number.isFinite(body.actual_duration_sec)
          ? body.actual_duration_sec
          : latest.evaluation.actual_duration_sec
      )
    );
    const isOvertime =
      Boolean(body.overtime) ||
      actualDurationSec > latest.evaluation.planned_duration_sec;

    const subjectChunks = await listChunksBySubject(subject.id);
    const chunksById: Record<string, Chunk> = Object.fromEntries(
      subjectChunks.map((c) => [c.id, c])
    );

    const graded = await aiProvider.gradeBloomsEvaluation({
      subjectTitle: subject.title,
      subjectObjective: subject.objective,
      domain: subject.domain_category,
      difficulty: latest.evaluation.difficulty,
      plannedDurationSec: latest.evaluation.planned_duration_sec,
      actualDurationSec,
      isOvertime,
      chunksById,
      questions: latest.questions,
    });

    const completed = await completeEvaluationAndUpdateChunks({
      evaluation_id: evalId,
      actual_duration_sec: actualDurationSec,
      status: isOvertime ? "overtime_submitted" : "completed",
      mastery_score: graded.mastery_score,
      time_value_score: graded.time_value_score,
      overall_rating: graded.overall_rating,
      ai_summary_markdown: graded.ai_summary_markdown,
      questionGrades: graded.questionGrades,
    });

    return NextResponse.json(completed);
    });
  } catch (err) {
    if (err instanceof ConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    return errorResponse(err, 400);
  }
}
