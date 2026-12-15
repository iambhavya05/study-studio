import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import { mapTrackSourcesToSyllabus } from "@/lib/agents/syllabus-mapper";

function parseOptionalStringArray(
  val: unknown,
  fieldName: string
): string[] | undefined {
  if (val === undefined) return undefined;
  if (!Array.isArray(val)) {
    throw Object.assign(new Error(`${fieldName} must be an array of IDs.`), {
      status: 400,
    });
  }
  return val.map((item) => String(item).trim()).filter(Boolean);
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const raw = await req.text();
      let body: Record<string, unknown> = {};
      if (raw.trim()) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            body = parsed as Record<string, unknown>;
          } else {
            return NextResponse.json(
              { error: "Request body must be a JSON object." },
              { status: 400 }
            );
          }
        } catch {
          return NextResponse.json(
            { error: "Invalid JSON body." },
            { status: 400 }
          );
        }
      }

      const subjectIds = parseOptionalStringArray(
        body.subjectIds ?? body.subject_ids,
        "subjectIds"
      );
      const chunkIds = parseOptionalStringArray(
        body.chunkIds ?? body.chunk_ids,
        "chunkIds"
      );
      const caEntryIds = parseOptionalStringArray(
        body.caEntryIds ?? body.ca_entry_ids,
        "caEntryIds"
      );
      const rawUseAi = body.useAi ?? body.use_ai;
      const useAi = typeof rawUseAi === "boolean" ? rawUseAi : undefined;

      const result = await mapTrackSourcesToSyllabus({
        trackId: id,
        subjectIds,
        chunkIds,
        caEntryIds,
        useAi,
      });

      return NextResponse.json(result);
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
