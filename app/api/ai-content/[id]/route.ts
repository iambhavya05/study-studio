import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertAiContentOwnership, withUserScope } from "@/lib/auth/guards";
import {
  deleteAiContentItem,
  isValidAiContentEntityKind,
  StudioContentValidationError,
  updateAiContentItem,
} from "@/lib/studio-content";
import type { AiContentEntityKind } from "@/types/study-studio-v5";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    let kind: AiContentEntityKind | undefined;
    if (body.kind !== undefined) {
      if (!isValidAiContentEntityKind(body.kind)) {
        return NextResponse.json(
          { error: `Invalid kind: ${String(body.kind)}` },
          { status: 400 }
        );
      }
      kind = body.kind;
    }

    let title: string | undefined;
    if (body.title !== undefined) {
      if (typeof body.title !== "string" || !body.title.trim()) {
        return NextResponse.json(
          { error: "title must be a non-empty string." },
          { status: 400 }
        );
      }
      title = body.title;
    }

    const rawPinned =
      body.is_pinned !== undefined ? body.is_pinned : body.isPinned;
    let is_pinned: boolean | undefined;
    if (rawPinned !== undefined) {
      if (typeof rawPinned !== "boolean") {
        return NextResponse.json(
          { error: "is_pinned must be a boolean." },
          { status: 400 }
        );
      }
      is_pinned = rawPinned;
    }

    const rawPayloadJson =
      body.payload_json !== undefined ? body.payload_json : body.payloadJson;
    let payload_json: string | undefined;
    if (rawPayloadJson !== undefined) {
      if (typeof rawPayloadJson !== "string") {
        return NextResponse.json(
          { error: "payload_json must be a JSON string." },
          { status: 400 }
        );
      }
      payload_json = rawPayloadJson;
    }

    const rawMarkdown =
      body.content_markdown !== undefined
        ? body.content_markdown
        : body.contentMarkdown;
    let content_markdown: string | undefined;
    if (rawMarkdown !== undefined) {
      if (typeof rawMarkdown !== "string") {
        return NextResponse.json(
          { error: "content_markdown must be a string." },
          { status: 400 }
        );
      }
      content_markdown = rawMarkdown;
    }

    await assertAiContentOwnership(id, scope, kind);
    const updated = await updateAiContentItem({
      id,
      kind,
      title,
      is_pinned,
      payload_json,
      content_markdown,
    });

    if (!updated) {
      return NextResponse.json(
        { error: "AI content item not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ item: updated });
    });
  } catch (err) {
    if (err instanceof StudioContentValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 500);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {

    let rawKind: unknown = req.nextUrl.searchParams.get("kind");
    if (!rawKind) {
      const text = await req.text().catch(() => "");
      if (text.trim()) {
        try {
          const parsed = JSON.parse(text) as { kind?: unknown };
          rawKind = parsed.kind;
        } catch {
          return NextResponse.json(
            { error: "Invalid JSON request body." },
            { status: 400 }
          );
        }
      }
    }

    let kind: AiContentEntityKind | undefined;
    if (rawKind !== undefined && rawKind !== null && rawKind !== "") {
      if (!isValidAiContentEntityKind(rawKind)) {
        return NextResponse.json(
          { error: `Invalid kind: ${String(rawKind)}` },
          { status: 400 }
        );
      }
      kind = rawKind;
    }

    await assertAiContentOwnership(id, scope, kind);
    const deleted = await deleteAiContentItem({ id, kind });
    if (!deleted) {
      return NextResponse.json(
        { error: "AI content item not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ deleted: true });
    });
  } catch (err) {
    if (err instanceof StudioContentValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 500);
  }
}
