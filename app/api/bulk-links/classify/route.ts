import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { requireUser, UnauthorizedError } from "@/lib/auth/session";
import {
  classifyQueuedBulkLinks,
  listBulkLinksForUser,
} from "@/lib/ingestion/bulk-router";

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req);

    let itemIds: string[] | undefined;
    const rawBody = await req.text().catch(() => "");
    if (rawBody.trim()) {
      let body: { itemIds?: unknown };
      try {
        body = JSON.parse(rawBody) as { itemIds?: unknown };
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON request body." },
          { status: 400 }
        );
      }

      if (body.itemIds !== undefined) {
        if (!Array.isArray(body.itemIds)) {
          return NextResponse.json(
            { error: "itemIds must be an array of strings." },
            { status: 400 }
          );
        }
        itemIds = body.itemIds
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim())
          .filter(Boolean);
      }
    }

    const classifiedItems = await classifyQueuedBulkLinks({
      userId: user.id,
      itemIds,
    });

    return NextResponse.json({
      items: await listBulkLinksForUser(user.id),
      classifiedItems,
    });
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 401 }
      );
    }
    return errorResponse(err, 500);
  }
}
