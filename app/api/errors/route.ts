import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  getFeedbackOwnerLabel,
  isFeedbackOwner,
  requireFeedbackOwner,
} from "@/lib/auth/feedback-owner";
import { requireUser } from "@/lib/auth/session";
import {
  ErrorLogValidationError,
  getErrorLogCounts,
  listErrorLogs,
  recordErrorLog,
} from "@/lib/errors/store";
import {
  isErrorLogSource,
  isErrorLogStatus,
  type ErrorLogSource,
  type ErrorLogStatus,
} from "@/lib/errors/types";

export async function GET(req: NextRequest) {
  try {
    try {
      await connection();
    } catch (err) {
      if (
        !(err instanceof Error && err.message.includes("outside a request scope"))
      ) {
        throw err;
      }
    }

    const user = await requireUser(req);
    requireFeedbackOwner(user);
    const ownerLabel = getFeedbackOwnerLabel();

    const sp = req.nextUrl.searchParams;
    if (sp.get("summary") === "1") {
      const counts = await getErrorLogCounts();
      return NextResponse.json({ counts, ownerLabel, isOwner: isFeedbackOwner(user) });
    }

    const rawSource = sp.get("source")?.trim() || "";
    if (rawSource && !isErrorLogSource(rawSource)) {
      return NextResponse.json(
        { error: "Invalid error source filter.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const rawStatus = sp.get("status")?.trim() || "";
    if (rawStatus && !isErrorLogStatus(rawStatus)) {
      return NextResponse.json(
        { error: "Invalid error status filter.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const { items, counts } = await listErrorLogs({
      source: rawSource ? (rawSource as ErrorLogSource) : null,
      status: rawStatus ? (rawStatus as ErrorLogStatus) : null,
      route: sp.get("route")?.trim() || null,
      q: sp.get("q")?.trim() || null,
    });

    return NextResponse.json({
      items,
      counts,
      ownerLabel,
      isOwner: isFeedbackOwner(user),
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json(
        { error: "Invalid request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body.", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }

  try {
    const user = await requireUser(req);

    if (!isErrorLogSource(body.source)) {
      throw new ErrorLogValidationError(
        "source must be one of: api_error, ai_fallback, runtime_error, unhandled_rejection, ui_error."
      );
    }
    if (typeof body.message !== "string" || !body.message.trim()) {
      throw new ErrorLogValidationError("message is required.");
    }

    const item = await recordErrorLog(user.id, {
      source: body.source,
      statusCode: typeof body.statusCode === "number" ? body.statusCode : null,
      httpMethod: typeof body.httpMethod === "string" ? body.httpMethod : null,
      endpoint: typeof body.endpoint === "string" ? body.endpoint : null,
      route: typeof body.route === "string" ? body.route : "/",
      feature: typeof body.feature === "string" ? body.feature : null,
      message: body.message,
      detail: body.detail,
    });

    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
