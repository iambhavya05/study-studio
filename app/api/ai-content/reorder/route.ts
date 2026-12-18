import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import {
  isValidAiContentEntityKind,
  reorderAiContentItems,
  StudioContentValidationError,
} from "@/lib/studio-content";
import type { AiContentEntityKind } from "@/types/study-studio-v5";

export async function PATCH(req: NextRequest) {
  try {
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const rawSubjectId = body.subjectId ?? body.subject_id;
    if (typeof rawSubjectId !== "string" || !rawSubjectId.trim()) {
      return NextResponse.json(
        { error: "subjectId is required." },
        { status: 400 }
      );
    }
    const subjectId = rawSubjectId.trim();

    return await withSubjectAccess(req, subjectId, async () => {

    if (!Array.isArray(body.items)) {
      return NextResponse.json(
        { error: "items must be an array." },
        { status: 400 }
      );
    }

    const parsedItems: Array<{
      id: string;
      kind: AiContentEntityKind;
      order_index: number;
    }> = [];

    for (const rawItem of body.items) {
      if (!rawItem || typeof rawItem !== "object") {
        return NextResponse.json(
          { error: "Each item must be an object." },
          { status: 400 }
        );
      }
      const entry = rawItem as Record<string, unknown>;
      if (
        typeof entry.id !== "string" ||
        !entry.id.trim() ||
        !isValidAiContentEntityKind(entry.kind) ||
        typeof entry.order_index !== "number" ||
        !Number.isFinite(entry.order_index)
      ) {
        return NextResponse.json(
          {
            error:
              "Each item must include valid string id, kind, and numeric order_index.",
          },
          { status: 400 }
        );
      }
      parsedItems.push({
        id: entry.id.trim(),
        kind: entry.kind,
        order_index: entry.order_index,
      });
    }

    const ok = await reorderAiContentItems(subjectId, parsedItems);
    if (!ok) {
      return NextResponse.json(
        { error: "One or more items do not belong to this subject." },
        { status: 404 }
      );
    }

    return NextResponse.json({ ok: true });
    });
  } catch (err) {
    if (err instanceof StudioContentValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 500);
  }
}
