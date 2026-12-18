import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  getDbUserScope,
  requireUser,
  UnauthorizedError,
} from "@/lib/auth/session";
import { listSubjects } from "@/lib/db";
import {
  clearCompletedBulkLinks,
  deleteBulkLinkItem,
  enqueueBulkLinksFromText,
  extractAndDedupeUrls,
  listBulkLinksForUser,
} from "@/lib/ingestion/bulk-router";
import { listObjectivesWithMetrics } from "@/lib/objectives-store";
import type { ObjectiveWithMetrics } from "@/types/study-studio-v5";

export async function GET(req: NextRequest) {
  await connection();
  try {
    const user = await requireUser(req);
    const userScope = getDbUserScope(user.id);
    const items = await listBulkLinksForUser(user.id);
    const subjects = await listSubjects(userScope);
    const objectivesBySubject: Record<string, ObjectiveWithMetrics[]> = {};

    for (const subject of subjects) {
      objectivesBySubject[subject.id] = await listObjectivesWithMetrics(
        subject.id
      );
    }

    return NextResponse.json({
      items,
      subjects,
      objectivesBySubject,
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

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req);

    let body: { rawText?: unknown };
    try {
      body = (await req.json()) as { rawText?: unknown };
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const rawText = typeof body.rawText === "string" ? body.rawText : "";
    if (!rawText.trim()) {
      return NextResponse.json(
        { error: "Paste at least one link or log containing URLs." },
        { status: 400 }
      );
    }

    const extracted = extractAndDedupeUrls(rawText);
    if (extracted.length === 0) {
      return NextResponse.json(
        { error: "No valid http:// or https:// URLs found in the pasted text." },
        { status: 400 }
      );
    }

    const addedItems = await enqueueBulkLinksFromText(user.id, rawText);
    const items = await listBulkLinksForUser(user.id);

    return NextResponse.json(
      {
        items,
        addedItems,
        addedCount: addedItems.length,
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 401 }
      );
    }
    return errorResponse(err, 400);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const user = await requireUser(req);

    let bodyId = "";
    let bodyClearCompleted = false;

    const rawBody = await req.text().catch(() => "");
    if (rawBody.trim()) {
      try {
        const parsed = JSON.parse(rawBody) as {
          id?: unknown;
          clearCompleted?: unknown;
        };
        if (typeof parsed.id === "string") {
          bodyId = parsed.id.trim();
        }
        if (parsed.clearCompleted === true) {
          bodyClearCompleted = true;
        }
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON request body." },
          { status: 400 }
        );
      }
    }

    const queryId = (req.nextUrl.searchParams.get("id") || "").trim();
    const queryClearCompleted =
      req.nextUrl.searchParams.get("clearCompleted") === "true";

    const targetId = queryId || bodyId;
    const clearCompleted = queryClearCompleted || bodyClearCompleted;

    if (targetId) {
      const deleted = await deleteBulkLinkItem(targetId, user.id);
      if (!deleted) {
        return NextResponse.json(
          { error: "Bulk link item not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({
        deleted: true,
        items: await listBulkLinksForUser(user.id),
      });
    }

    if (clearCompleted) {
      const clearedCount = await clearCompletedBulkLinks(user.id);
      return NextResponse.json({
        clearedCount,
        items: await listBulkLinksForUser(user.id),
      });
    }

    return NextResponse.json(
      { error: "Provide an item id or clearCompleted: true." },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 401 }
      );
    }
    return errorResponse(err, 400);
  }
}
