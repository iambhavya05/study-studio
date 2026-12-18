import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { requireFeedbackOwner } from "@/lib/auth/feedback-owner";
import { requireUser } from "@/lib/auth/session";
import { deleteErrorLog, updateErrorLog } from "@/lib/errors/store";
import { isErrorLogStatus, type ErrorLogStatus } from "@/lib/errors/types";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json(
        { error: "Invalid JSON body.", code: "VALIDATION_ERROR" },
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
    requireFeedbackOwner(user);
    const { id } = await context.params;

    if (body.status !== undefined && !isErrorLogStatus(body.status)) {
      return NextResponse.json(
        {
          error: "status must be open, acknowledged, resolved, or ignored.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const updated = await updateErrorLog(id, {
      ...(body.status !== undefined
        ? { status: body.status as ErrorLogStatus }
        : {}),
      ...(body.ownerNote !== undefined
        ? {
            ownerNote:
              body.ownerNote === null ? null : String(body.ownerNote),
          }
        : {}),
    });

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
    requireFeedbackOwner(user);
    const { id } = await context.params;
    await deleteErrorLog(id);
    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
