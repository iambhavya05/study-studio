import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import {
  getEvaluationWithQuestions,
  getSubject,
  updateEvaluationElapsedTime,
  updateEvaluationQuestionAnswer,
} from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import {
  MAX_IMAGE_UPLOAD_BYTES,
  saveUploadedFile,
  UploadValidationError,
  validateImageUpload,
} from "@/lib/ingestion/extractors";
import { errorResponse } from "@/lib/api-helpers";
import { assertEvaluationOwnership, withUserScope } from "@/lib/auth/guards";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: evalId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertEvaluationOwnership(evalId, scope);
      const evalData = await getEvaluationWithQuestions(evalId);
    if (!evalData) {
      return NextResponse.json(
        { error: "Evaluation not found." },
        { status: 404 }
      );
    }
    if (evalData.evaluation.status !== "in_progress") {
      return NextResponse.json(
        { error: "This evaluation has already been submitted." },
        { status: 400 }
      );
    }

    const body = (await req.json()) as {
      question_id?: string;
      user_answer_text?: string;
      time_spent_sec?: number;
      actual_duration_sec?: number;
    };

    if (!body.question_id) {
      return NextResponse.json(
        { error: "question_id is required." },
        { status: 400 }
      );
    }

    const belongs = evalData.questions.some((q) => q.id === body.question_id);
    if (!belongs) {
      return NextResponse.json(
        { error: "Question does not belong to this evaluation." },
        { status: 404 }
      );
    }

    const updated = await updateEvaluationQuestionAnswer(body.question_id, {
      user_answer_text: body.user_answer_text,
      time_spent_sec: body.time_spent_sec,
    });

    if (typeof body.actual_duration_sec === "number") {
      await updateEvaluationElapsedTime(evalId, body.actual_duration_sec);
    }

    return NextResponse.json({ question: updated });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: evalId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertEvaluationOwnership(evalId, scope);
      const evalData = await getEvaluationWithQuestions(evalId);
    if (!evalData) {
      return NextResponse.json(
        { error: "Evaluation not found." },
        { status: 404 }
      );
    }
    if (evalData.evaluation.status !== "in_progress") {
      return NextResponse.json(
        { error: "This evaluation has already been submitted." },
        { status: 400 }
      );
    }

    const subject = await getSubject(evalData.evaluation.subject_id, scope);
    const formData = await req.formData();
    const questionId = String(formData.get("question_id") || "").trim();
    const file = formData.get("file");

    if (!questionId || !(file instanceof File)) {
      return NextResponse.json(
        { error: "question_id and handwritten answer image are required." },
        { status: 400 }
      );
    }

    const existingQ = evalData.questions.find((q) => q.id === questionId);
    if (!existingQ) {
      return NextResponse.json(
        { error: "Question does not belong to this evaluation." },
        { status: 404 }
      );
    }

    const { mimeType } = validateImageUpload(file);
    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.byteLength <= 0 || buffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "Uploaded image file size is out of bounds." },
        { status: buffer.byteLength <= 0 ? 400 : 413 }
      );
    }

    const ocrText = await aiProvider.ocrImageToMarkdown({
      base64Data: buffer.toString("base64"),
      mimeType,
      purpose: "exam_answer",
      subjectTitle: subject?.title,
      domain: subject?.domain_category,
    });

    const { relativePath, absolutePath } = saveUploadedFile(
      evalData.evaluation.subject_id,
      file.name || "handwritten-answer.jpg",
      buffer
    );

    try {
      const combinedText = existingQ.user_answer_text.trim()
        ? `${existingQ.user_answer_text.trim()}\n\n${ocrText}`
        : ocrText;

      const updated = await updateEvaluationQuestionAnswer(questionId, {
        user_answer_text: combinedText,
        user_answer_image_path: relativePath,
      });

      return NextResponse.json({ question: updated }, { status: 201 });
    } catch (err) {
      if (fs.existsSync(absolutePath)) {
        try {
          fs.unlinkSync(absolutePath);
        } catch {
          // Ignore cleanup failure
        }
      }
      throw err;
    }
    });
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
