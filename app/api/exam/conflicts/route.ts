import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { getDbClient } from "@/lib/db/client";
import {
  listConflicts,
  resolveConflict,
  type ConflictResolutionAction,
} from "@/lib/exam/ingestion-mapper";

const VALID_ACTIONS = new Set<ConflictResolutionAction>([
  "keep_this",
  "dismiss_other",
  "keep_both",
  "mark_resolved",
]);

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async () => {
      const examProfileId =
        req.nextUrl.searchParams.get("examProfileId")?.trim() ||
        req.nextUrl.searchParams.get("exam_profile_id")?.trim() ||
        undefined;

      const conflicts = await listConflicts(examProfileId);
      return NextResponse.json({ conflicts });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const body = (await req.json()) as {
        linkId?: string;
        link_id?: string;
        action?: string;
        conflictingLinkId?: string;
        conflicting_link_id?: string;
        resolutionNote?: string;
        resolution_note?: string;
        examProfileId?: string;
        exam_profile_id?: string;
      };

      const linkId = (body.linkId ?? body.link_id ?? "").trim();
      if (!linkId) {
        return NextResponse.json(
          { error: "linkId is required." },
          { status: 400 }
        );
      }

      const rawAction = (body.action || "").trim() as ConflictResolutionAction;
      if (!VALID_ACTIONS.has(rawAction)) {
        return NextResponse.json(
          {
            error:
              "Invalid action. Expected 'keep_this', 'dismiss_other', 'keep_both', or 'mark_resolved'.",
          },
          { status: 400 }
        );
      }

      let examProfileId =
        (body.examProfileId ?? body.exam_profile_id ?? "").trim() || undefined;
      if (!examProfileId) {
        const db = await getDbClient();
        const row = await db.queryOne<{ exam_profile_id: string }>(
          `SELECT ln.exam_profile_id
           FROM node_chunk_links ncl
           JOIN learning_nodes ln ON ln.id = ncl.node_id
           WHERE ncl.id = ?`,
          [linkId]
        );
        examProfileId = row?.exam_profile_id;
      }

      const conflictingLinkId =
        (body.conflictingLinkId ?? body.conflicting_link_id ?? "").trim() ||
        undefined;
      const resolutionNote =
        (body.resolutionNote ?? body.resolution_note ?? "").trim() || undefined;

      const resolved = await resolveConflict({
        linkId,
        action: rawAction,
        conflictingLinkId,
        resolutionNote,
      });

      if (!resolved) {
        return NextResponse.json(
          { error: "Conflict link not found." },
          { status: 404 }
        );
      }

      const conflicts = await listConflicts(examProfileId);
      return NextResponse.json({ resolved, conflicts });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
