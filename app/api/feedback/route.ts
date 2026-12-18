import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  getFeedbackOwnerLabel,
  isFeedbackOwner,
  requireFeedbackOwner,
} from "@/lib/auth/feedback-owner";
import { requireUser } from "@/lib/auth/session";
import {
  FeedbackValidationError,
  createFeedbackItem,
  listFeedbackItems,
} from "@/lib/feedback/store";
import { getErrorLogCounts } from "@/lib/errors/store";
import {
  isFeedbackMark,
  isFeedbackSeverity,
  isFeedbackStatus,
  isFeedbackTargetKind,
  type FeedbackInteractionEvent,
  type FeedbackItemStatus,
  type FeedbackMark,
  type FeedbackSeverity,
  type FeedbackTargetKind,
} from "@/lib/feedback/types";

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
    const isOwner = isFeedbackOwner(user);
    const ownerLabel = getFeedbackOwnerLabel();

    const sp = req.nextUrl.searchParams;
    const rawScope = (sp.get("scope") || "mine").trim().toLowerCase();
    if (rawScope !== "mine" && rawScope !== "inbox") {
      return NextResponse.json(
        { error: "scope must be 'mine' or 'inbox'.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    if (rawScope === "inbox") {
      requireFeedbackOwner(user);
    }

    const rawMark = sp.get("mark")?.trim() || "";
    if (rawMark && !isFeedbackMark(rawMark)) {
      return NextResponse.json(
        { error: "Invalid feedback mark filter.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const rawStatus = sp.get("status")?.trim() || "";
    if (rawStatus && !isFeedbackStatus(rawStatus)) {
      return NextResponse.json(
        { error: "Invalid feedback status filter.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const { items, counts } = await listFeedbackItems({
      userId: rawScope === "inbox" ? null : user.id,
      mark: rawMark ? (rawMark as FeedbackMark) : null,
      status: rawStatus ? (rawStatus as FeedbackItemStatus) : null,
      route: sp.get("route")?.trim() || null,
      q: sp.get("q")?.trim() || null,
    });

    const openErrorCount =
      isOwner ? (await getErrorLogCounts()).open : 0;

    return NextResponse.json({
      items,
      isOwner,
      ownerLabel,
      counts,
      openErrorCount,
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
    const ownerLabel = getFeedbackOwnerLabel();

    if (typeof body.route !== "string" || !body.route.trim()) {
      throw new FeedbackValidationError("route is required.");
    }
    if (!isFeedbackMark(body.elementMark)) {
      throw new FeedbackValidationError(
        "elementMark must be one of: clear, confusing, missing_needed, unwanted."
      );
    }
    if (
      body.targetKind !== undefined &&
      !isFeedbackTargetKind(body.targetKind)
    ) {
      throw new FeedbackValidationError(
        "targetKind must be one of: element, empty_space, session."
      );
    }
    if (body.severity !== undefined && !isFeedbackSeverity(body.severity)) {
      throw new FeedbackValidationError(
        "severity must be one of: low, medium, high."
      );
    }

    const item = await createFeedbackItem(user.id, {
      route: body.route,
      elementMark: body.elementMark,
      targetKind: body.targetKind as FeedbackTargetKind | undefined,
      elementLabel:
        typeof body.elementLabel === "string" ? body.elementLabel : null,
      elementSelector:
        typeof body.elementSelector === "string" ? body.elementSelector : null,
      elementTag: typeof body.elementTag === "string" ? body.elementTag : null,
      featureKey: typeof body.featureKey === "string" ? body.featureKey : null,
      bboxJson:
        body.bboxJson === null || body.bboxJson === undefined
          ? null
          : (body.bboxJson as string),
      pointJson:
        body.pointJson === null || body.pointJson === undefined
          ? null
          : (body.pointJson as string),
      note: typeof body.note === "string" ? body.note : "",
      severity: body.severity as FeedbackSeverity | undefined,
      viewportJson:
        body.viewportJson === null || body.viewportJson === undefined
          ? null
          : (body.viewportJson as string),
      sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
      recentEvents: Array.isArray(body.recentEvents)
        ? (body.recentEvents as FeedbackInteractionEvent[])
        : undefined,
    });

    return NextResponse.json({ item, ownerLabel }, { status: 201 });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
