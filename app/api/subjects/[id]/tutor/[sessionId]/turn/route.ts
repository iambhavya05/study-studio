import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  AIProviderError,
  generateFollowUpProblem,
  getTutorSession,
  MissingApiKeyError,
  runSocraticTutorTurn,
  runVisualSolverTurn,
  saveWhiteboardToStudio,
  TutorNotFoundError,
  TutorValidationError,
} from "@/lib/ai/tutor-engine";
import {
  getDbUserScope,
  requireUser,
  UnauthorizedError,
} from "@/lib/auth/session";
import { getSubject } from "@/lib/db";

function mapTutorTurnError(err: unknown) {
  if (err instanceof UnauthorizedError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 401 }
    );
  }
  if (err instanceof TutorValidationError) {
    return NextResponse.json(
      { error: err.message, code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }
  if (err instanceof TutorNotFoundError) {
    return NextResponse.json(
      { error: err.message, code: "NOT_FOUND" },
      { status: 404 }
    );
  }
  if (err instanceof MissingApiKeyError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 400 }
    );
  }
  if (err instanceof AIProviderError) {
    return NextResponse.json(
      { error: err.message, code: "AI_PROVIDER_ERROR" },
      { status: 502 }
    );
  }
  return errorResponse(err, 500);
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string; sessionId: string }> }
) {
  try {
    const user = await requireUser(req);
    const { id: subjectId, sessionId } = await context.params;
    const subject = await getSubject(subjectId, getDbUserScope(user.id));
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const existing = await getTutorSession(sessionId, user.id);
    if (!existing || existing.subject_id !== subjectId) {
      return NextResponse.json(
        { error: "Tutor session not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    let body: Record<string, unknown>;
    try {
      const parsed = (await req.json()) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Request body must be a JSON object.", code: "VALIDATION_ERROR" },
          { status: 400 }
        );
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (action === "socratic_turn") {
      const userMessage =
        typeof body.userMessage === "string"
          ? body.userMessage
          : typeof body.message === "string"
            ? body.message
            : undefined;
      const problemImageAssetId =
        typeof body.problemImageAssetId === "string"
          ? body.problemImageAssetId
          : body.problemImageAssetId === null
            ? null
            : undefined;
      const revealSolution = body.revealSolution === true;

      const out = await runSocraticTutorTurn({
        sessionId,
        userId: user.id,
        message: userMessage,
        problemImageAssetId,
        revealSolution,
      });

      return NextResponse.json({
        session: out.session,
        result: {
          turn: out.turn,
          diagnosedMistake: out.diagnosedMistake,
          loggedGap: out.loggedGap,
        },
      });
    }

    if (action === "visual_solve" || action === "visual_solver") {
      const problemText =
        typeof body.problemPrompt === "string"
          ? body.problemPrompt
          : typeof body.problemText === "string"
            ? body.problemText
            : typeof body.message === "string"
              ? body.message
              : undefined;
      const problemImageAssetId =
        typeof body.problemImageAssetId === "string"
          ? body.problemImageAssetId
          : body.problemImageAssetId === null
            ? null
            : undefined;

      const out = await runVisualSolverTurn({
        sessionId,
        userId: user.id,
        problemText,
        problemImageAssetId,
      });

      return NextResponse.json({
        session: out.session,
        result: {
          steps: out.steps,
          finalAnswerMarkdown: out.finalAnswerMarkdown,
        },
      });
    }

    if (action === "follow_up") {
      const out = await generateFollowUpProblem({
        sessionId,
        userId: user.id,
      });

      return NextResponse.json({
        session: out.session,
        result: {
          turn: out.turn,
          targetMistake: out.targetMistake,
        },
      });
    }

    if (action === "save_whiteboard") {
      const title = typeof body.title === "string" ? body.title : undefined;
      const out = await saveWhiteboardToStudio({
        sessionId,
        userId: user.id,
        title,
      });

      return NextResponse.json({
        session: out.session,
        artifact: out.artifact,
      });
    }

    return NextResponse.json(
      {
        error:
          "Unsupported tutor turn action. Expected socratic_turn, visual_solve, follow_up, or save_whiteboard.",
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  } catch (err) {
    return mapTutorTurnError(err);
  }
}
