import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import {
  listTrackSourceConflicts,
  resolveSyllabusSourceConflict,
  type ConflictResolutionType,
} from "@/lib/agents/syllabus-mapper";

const VALID_RESOLUTIONS = new Set<ConflictResolutionType>([
  "keep_this",
  "dismiss_this",
  "keep_both",
]);

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const includeRaw = req.nextUrl.searchParams.get("includeResolved")?.trim();
      const includeResolved = includeRaw === "1" || includeRaw === "true";
      const conflicts = await listTrackSourceConflicts(id, includeResolved);
      return NextResponse.json({ conflicts });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const body = (await req.json()) as {
        linkId?: string;
        link_id?: string;
        resolution?: string;
      };

      const linkId = String(body.linkId ?? body.link_id ?? "").trim();
      if (!linkId) {
        return NextResponse.json(
          { error: "linkId is required." },
          { status: 400 }
        );
      }

      const resolution = String(body.resolution ?? "").trim() as ConflictResolutionType;
      if (!VALID_RESOLUTIONS.has(resolution)) {
        return NextResponse.json(
          {
            error:
              "Invalid resolution. Expected 'keep_this', 'dismiss_this', or 'keep_both'.",
          },
          { status: 400 }
        );
      }

      const result = await resolveSyllabusSourceConflict({
        trackId: id,
        linkId,
        resolution,
      });

      if (!result.resolved) {
        return NextResponse.json(
          { error: "Conflict link not found for this track." },
          { status: 404 }
        );
      }

      const conflicts = await listTrackSourceConflicts(id, false);
      return NextResponse.json({ ...result, conflicts });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
