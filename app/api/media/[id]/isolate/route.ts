import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertMediaAssetOwnership, withUserScope } from "@/lib/auth/guards";
import {
  isolateMediaAssetWithNanoBanana,
  NanoBananaError,
  type NanoBananaMode,
} from "@/lib/media/nano-banana";

const VALID_MODES = new Set<NanoBananaMode>([
  "diagram",
  "subject",
  "clean_whiteboard",
]);

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMediaAssetOwnership(id, scope);

    let prompt: string | undefined;
    let mode: NanoBananaMode = "diagram";

    const rawText = await req.text();
    if (rawText.trim()) {
      let body: Record<string, unknown>;
      try {
        const parsed = JSON.parse(rawText) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return NextResponse.json(
            { error: "Request body must be a JSON object." },
            { status: 400 }
          );
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON payload." },
          { status: 400 }
        );
      }

      if (body.prompt !== undefined) {
        if (typeof body.prompt !== "string") {
          return NextResponse.json(
            { error: "prompt must be a string." },
            { status: 400 }
          );
        }
        prompt = body.prompt;
      }

      if (body.mode !== undefined) {
        if (
          typeof body.mode !== "string" ||
          !VALID_MODES.has(body.mode as NanoBananaMode)
        ) {
          return NextResponse.json(
            {
              error:
                "mode must be one of 'diagram', 'subject', or 'clean_whiteboard'.",
            },
            { status: 400 }
          );
        }
        mode = body.mode as NanoBananaMode;
      }
    }

    const asset = await isolateMediaAssetWithNanoBanana({
      assetId: id,
      prompt,
      mode,
    });

    return NextResponse.json({ asset }, { status: 201 });
    });
  } catch (err) {
    if (err instanceof NanoBananaError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status }
      );
    }
    return errorResponse(err, 500);
  }
}
