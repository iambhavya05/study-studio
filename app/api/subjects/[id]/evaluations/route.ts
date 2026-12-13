import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  createEvaluationWithQuestions,
  getSubject,
  listChunksBySubject,
  listEvaluationsBySubject,
} from "@/lib/db";
import { filterActiveChunksForSubject } from "@/lib/materials/store";
import { aiProvider } from "@/lib/ai/provider";
import { isValidBloomLevel } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";
import type { BloomLevel, EvaluationDifficulty } from "@/lib/types";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const { id } = await context.params;
  const subject = getSubject(id);
  if (!subject) {
    return NextResponse.json({ error: "Subject not found." }, { status: 404 });
  }
  return NextResponse.json({ evaluations: listEvaluationsBySubject(id) });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    const subject = getSubject(subjectId);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const body = (await req.json()) as {
      title?: string;
      chunk_ids?: string[];
      bloom_levels?: string[];
      difficulty?: EvaluationDifficulty;
      question_count?: number;
      planned_duration_min?: number;
    };

    const allChunks = listChunksBySubject(subjectId);
    const activeChunks = filterActiveChunksForSubject(subjectId, allChunks);
    const activeChunkSet = new Set(activeChunks.map((c) => c.id));
    const allChunkSet = new Set(allChunks.map((c) => c.id));
    const requestedValidIds = (body.chunk_ids || []).filter((cid) =>
      allChunkSet.has(cid)
    );
    const selectedChunkIds = requestedValidIds.filter((cid) =>
      activeChunkSet.has(cid)
    );

    if (selectedChunkIds.length === 0) {
      return NextResponse.json(
        {
          error:
            requestedValidIds.length > 0
              ? "All selected chunks belong to disabled study materials. Enable at least one material in Study Material Manager."
              : "Select at least one active syllabus chunk to test.",
        },
        { status: 400 }
      );
    }

    const bloomLevels: BloomLevel[] = (body.bloom_levels || []).filter(
      isValidBloomLevel
    );
    if (bloomLevels.length === 0) {
      return NextResponse.json(
        { error: "Select at least one Bloom's Taxonomy level." },
        { status: 400 }
      );
    }

    const difficulty: EvaluationDifficulty =
      body.difficulty === "easy" || body.difficulty === "hard"
        ? body.difficulty
        : "medium";
    const questionCount = Math.min(
      20,
      Math.max(1, Math.round(Number(body.question_count) || 5))
    );
    const plannedDurationMin = Math.min(
      180,
      Math.max(1, Math.round(Number(body.planned_duration_min) || 10))
    );

    const selectedChunks = activeChunks.filter((c) =>
      selectedChunkIds.includes(c.id)
    );

    const draft = await aiProvider.generateBloomsTest({
      subjectTitle: subject.title,
      subjectObjective: subject.objective,
      domain: subject.domain_category,
      chunks: selectedChunks,
      bloomLevels,
      difficulty,
      questionCount,
      plannedDurationMin,
    });

    const created = createEvaluationWithQuestions({
      subject_id: subjectId,
      title: body.title?.trim() || draft.title,
      syllabus_chunk_ids: selectedChunkIds,
      bloom_levels: bloomLevels,
      difficulty,
      planned_duration_sec: plannedDurationMin * 60,
      questions: draft.questions,
    });

    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
