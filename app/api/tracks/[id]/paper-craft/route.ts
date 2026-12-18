import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import {
  listTrackPaperCraftSessions,
  PaperCraftError,
  recordPaperCraftSession,
  type RecordPaperCraftSessionParams,
} from "@/lib/exam/paper-craft";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const payload = await listTrackPaperCraftSessions(id);
      return NextResponse.json(payload);
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        throw new PaperCraftError(
          "Request body must be valid JSON.",
          400,
          "INVALID_JSON"
        );
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new PaperCraftError(
          "Request body must be a JSON object.",
          400,
          "INVALID_PAYLOAD"
        );
      }

      const payload = body as unknown as Omit<
        RecordPaperCraftSessionParams,
        "trackId"
      >;
      const session = await recordPaperCraftSession({
        ...payload,
        trackId: id,
      });
      const { sessions, summary } = await listTrackPaperCraftSessions(id);

      return NextResponse.json(
        {
          session,
          sessions,
          summary,
        },
        { status: 201 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
