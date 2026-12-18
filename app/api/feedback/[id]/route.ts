import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  FeedbackForbiddenError,
  isFeedbackOwner,
} from "@/lib/auth/feedback-owner";
import { requireUser } from "@/lib/auth/session";
import {
  FeedbackNotFoundError,
  deleteFeedbackItem,
  getFeedbackItemById,
  updateFeedbackItem,
} from "@/lib/feedback/store";
import type {
  FeedbackItemStatus,
  FeedbackMark,
  FeedbackSeverity,
} from "@/lib/feedback/types";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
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
    const { id } = await context.params;
    const item = await getFeedbackItemById(id);
    if (!item) {
      throw new FeedbackNotFoundError();
    }

    const isOwner = isFeedbackOwner(user);
    const isAuthor = item.user_id === user.id;
    if (!isOwner && !isAuthor) {
      throw new FeedbackForbiddenError("You do not have access to this feedback item.");
    }

    return NextResponse.json({ item });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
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
    const { id } = await context.params;
    const item = await getFeedbackItemById(id);
    if (!item) {
      throw new FeedbackNotFoundError();
    }

    const isOwner = isFeedbackOwner(user);
    const isAuthor = item.user_id === user.id;
    if (!isOwner && !isAuthor) {
      throw new FeedbackForbiddenError("You do not have access to update this feedback item.");
    }

    const updated = await updateFeedbackItem(
      id,
      {
        ...(body.status !== undefined
          ? { status: body.status as FeedbackItemStatus }
          : {}),
        ...(body.ownerNote !== undefined
          ? {
              ownerNote:
                body.ownerNote === null ? null : String(body.ownerNote),
            }
          : {}),
        ...(body.elementMark !== undefined
          ? { elementMark: body.elementMark as FeedbackMark }
          : {}),
        ...(body.note !== undefined ? { note: String(body.note ?? "") } : {}),
        ...(body.severity !== undefined
          ? { severity: body.severity as FeedbackSeverity }
          : {}),
      },
      { isOwner, isAuthor }
    );

    return NextResponse.json({ item: updated });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser(req);
    const { id } = await context.params;
    const item = await getFeedbackItemById(id);
    if (!item) {
      throw new FeedbackNotFoundError();
    }

    const isOwner = isFeedbackOwner(user);
    const isAuthor = item.user_id === user.id;
    if (!isOwner && !isAuthor) {
      throw new FeedbackForbiddenError("You do not have access to delete this feedback item.");
    }

    await deleteFeedbackItem(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
