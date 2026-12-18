import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  listCaIssueThreads,
  recomputeIssueThreadStats,
} from "@/lib/current-affairs/calendar";
import type { CaIssueThread } from "@/types/study-studio-v6";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ scope }) => {
      const search = req.nextUrl.searchParams;
      const theme = search.get("theme")?.trim() || undefined;
      const rawMin = search.get("minEntries")?.trim();
      const minEntries =
        rawMin && Number.isFinite(Number(rawMin))
          ? Math.max(1, Math.trunc(Number(rawMin)))
          : 1;

      const threads = await listCaIssueThreads(subjectId, {
        theme,
        minEntries,
        userId: scope ?? LOCAL_GUEST_USER_ID,
      });

      return NextResponse.json({ threads });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ scope }) => {
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const body = (await req.json()) as {
        action?: "rename" | "merge" | "assign";
        threadId?: string;
        targetThreadId?: string;
        entryId?: string;
        title?: string;
        theme?: string;
      };

      const db = await getDbClient();
      const ts = nowIso();

      if (body.action === "rename") {
        if (!body.threadId || !body.title?.trim()) {
          return NextResponse.json(
            { error: "threadId and title are required." },
            { status: 400 }
          );
        }
        const existing =
          (await db.queryOne<CaIssueThread>(
            "SELECT * FROM ca_issue_threads WHERE id = ? AND subject_id = ? AND user_id = ?",
            [body.threadId, subjectId, effectiveUserId]
          )) ?? undefined;
        if (!existing) {
          return NextResponse.json(
            { error: "Issue thread not found." },
            { status: 404 }
          );
        }

        await db.execute(
          `UPDATE ca_issue_threads
           SET title = ?, theme = ?, updated_at = ?
           WHERE id = ?`,
          [
            body.title.trim(),
            body.theme?.trim() || existing.theme,
            ts,
            existing.id,
          ]
        );
        const updated = await db.queryOne<CaIssueThread>(
          "SELECT * FROM ca_issue_threads WHERE id = ?",
          [existing.id]
        );
        return NextResponse.json({ thread: updated });
      }

      if (body.action === "merge") {
        if (
          !body.threadId ||
          !body.targetThreadId ||
          body.threadId === body.targetThreadId
        ) {
          return NextResponse.json(
            { error: "Distinct threadId and targetThreadId are required." },
            { status: 400 }
          );
        }
        const source =
          (await db.queryOne<{ id: string }>(
            "SELECT id FROM ca_issue_threads WHERE id = ? AND subject_id = ? AND user_id = ?",
            [body.threadId, subjectId, effectiveUserId]
          )) ?? undefined;
        const target =
          (await db.queryOne<{ id: string }>(
            "SELECT id FROM ca_issue_threads WHERE id = ? AND subject_id = ? AND user_id = ?",
            [body.targetThreadId, subjectId, effectiveUserId]
          )) ?? undefined;
        if (!source || !target) {
          return NextResponse.json(
            { error: "Source or target thread not found." },
            { status: 404 }
          );
        }

        await db.transaction(async (tx) => {
          await tx.execute(
            "UPDATE ca_entries SET issue_thread_id = ?, updated_at = ? WHERE issue_thread_id = ? AND subject_id = ?",
            [target.id, ts, source.id, subjectId]
          );
          await tx.execute("DELETE FROM ca_issue_threads WHERE id = ?", [
            source.id,
          ]);
        });

        const merged = await recomputeIssueThreadStats(target.id);
        return NextResponse.json({ thread: merged });
      }

      if (body.action === "assign") {
        if (!body.entryId || !body.threadId) {
          return NextResponse.json(
            { error: "entryId and threadId are required." },
            { status: 400 }
          );
        }
        const entry =
          (await db.queryOne<{ id: string; issue_thread_id: string | null }>(
            "SELECT id, issue_thread_id FROM ca_entries WHERE id = ? AND subject_id = ? AND user_id = ?",
            [body.entryId, subjectId, effectiveUserId]
          )) ?? undefined;
        const target =
          (await db.queryOne<{ id: string }>(
            "SELECT id FROM ca_issue_threads WHERE id = ? AND subject_id = ? AND user_id = ?",
            [body.threadId, subjectId, effectiveUserId]
          )) ?? undefined;
        if (!entry || !target) {
          return NextResponse.json(
            { error: "Entry or target thread not found." },
            { status: 404 }
          );
        }

        await db.execute(
          "UPDATE ca_entries SET issue_thread_id = ?, updated_at = ? WHERE id = ?",
          [target.id, ts, entry.id]
        );

        if (entry.issue_thread_id && entry.issue_thread_id !== target.id) {
          await recomputeIssueThreadStats(entry.issue_thread_id);
        }
        const updated = await recomputeIssueThreadStats(target.id);
        return NextResponse.json({ thread: updated });
      }

      return NextResponse.json(
        { error: "Unsupported thread action." },
        { status: 400 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
