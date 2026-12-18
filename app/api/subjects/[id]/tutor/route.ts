import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  AIProviderError,
  createTutorSession,
  deleteTutorSession,
  getTutorSession,
  listTutorSessions,
  MissingApiKeyError,
  runSocraticTutorTurn,
  runVisualSolverTurn,
  TutorNotFoundError,
  TutorValidationError,
} from "@/lib/ai/tutor-engine";
import {
  getDbUserScope,
  requireUser,
  UnauthorizedError,
} from "@/lib/auth/session";
import { getSubject } from "@/lib/db";
import type { TutorMode } from "@/types/study-studio-v5";

function mapTutorRouteError(err: unknown) {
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

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  try {
    const user = await requireUser(req);
    const { id: subjectId } = await context.params;
    const subject = await getSubject(subjectId, getDbUserScope(user.id));
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const sessions = await listTutorSessions(subjectId, user.id);
    return NextResponse.json({ sessions });
  } catch (err) {
    return mapTutorRouteError(err);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser(req);
    const { id: subjectId } = await context.params;
    const subject = await getSubject(subjectId, getDbUserScope(user.id));
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found.", code: "NOT_FOUND" },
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

    const rawMode =
      typeof body.mode === "string" ? body.mode.trim() : undefined;
    const normalizedMode: TutorMode | undefined =
      rawMode === "visual_solve"
        ? "visual_solver"
        : (rawMode as TutorMode | undefined);

    const title = typeof body.title === "string" ? body.title : undefined;
    const chunkId =
      typeof body.chunkId === "string"
        ? body.chunkId
        : body.chunkId === null
          ? null
          : undefined;
    const problemImageAssetId =
      typeof body.problemImageAssetId === "string"
        ? body.problemImageAssetId
        : body.problemImageAssetId === null
          ? null
          : undefined;

    const rawPrompt =
      body.initialMessage ??
      body.message ??
      body.problemPrompt ??
      body.problemText;
    const initialPrompt =
      typeof rawPrompt === "string" ? rawPrompt.trim() : "";
    const revealSolution = body.revealSolution === true;

    const created = await createTutorSession({
      subjectId,
      userId: user.id,
      chunkId,
      mode: normalizedMode,
      title,
      problemImageAssetId,
    });

    const shouldRunVisualImmediate =
      created.mode === "visual_solver" &&
      (Boolean(initialPrompt) || Boolean(created.problem_image_asset_id));
    const shouldRunSocraticImmediate =
      created.mode !== "visual_solver" &&
      (Boolean(initialPrompt) ||
        revealSolution ||
        (Boolean(created.problem_image_asset_id) && body.runInitialTurn === true));

    if (shouldRunVisualImmediate) {
      try {
        const out = await runVisualSolverTurn({
          sessionId: created.id,
          userId: user.id,
          problemText: initialPrompt || undefined,
          problemImageAssetId: created.problem_image_asset_id,
        });
        return NextResponse.json(
          {
            session: out.session,
            result: {
              steps: out.steps,
              finalAnswerMarkdown: out.finalAnswerMarkdown,
            },
          },
          { status: 201 }
        );
      } catch (err) {
        await deleteTutorSession(created.id, user.id);
        throw err;
      }
    }

    if (shouldRunSocraticImmediate) {
      try {
        const out = await runSocraticTutorTurn({
          sessionId: created.id,
          userId: user.id,
          message: initialPrompt || undefined,
          problemImageAssetId: created.problem_image_asset_id,
          revealSolution,
        });
        return NextResponse.json(
          {
            session: out.session,
            result: {
              turn: out.turn,
              diagnosedMistake: out.diagnosedMistake,
              loggedGap: out.loggedGap,
            },
          },
          { status: 201 }
        );
      } catch (err) {
        await deleteTutorSession(created.id, user.id);
        throw err;
      }
    }

    return NextResponse.json({ session: created }, { status: 201 });
  } catch (err) {
    return mapTutorRouteError(err);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser(req);
    const { id: subjectId } = await context.params;
    const subject = await getSubject(subjectId, getDbUserScope(user.id));
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const sessionId =
      req.nextUrl.searchParams.get("sessionId")?.trim() || "";
    if (!sessionId) {
      return NextResponse.json(
        {
          error: "sessionId query parameter is required.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const existing = await getTutorSession(sessionId, user.id);
    if (!existing || existing.subject_id !== subjectId) {
      return NextResponse.json(
        { error: "Tutor session not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const deleted = await deleteTutorSession(sessionId, user.id);
    if (!deleted) {
      return NextResponse.json(
        { error: "Tutor session not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return NextResponse.json({ ok: true, deletedId: sessionId });
  } catch (err) {
    return mapTutorRouteError(err);
  }
}
