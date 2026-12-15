import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import { getDb, LOCAL_GUEST_USER_ID, nowIso } from "@/lib/db";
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
    return await withSubjectAccess(req, subjectId, ({ scope }) => {
      const search = req.nextUrl.searchParams;
      const theme = search.get("theme")?.trim() || undefined;
      const rawMin = search.get("minEntries")?.trim();
      const minEntries =
        rawMin && Number.isFinite(Number(rawMin))
          ? Math.max(1, Math.trunc(Number(rawMin)))
          : 1;

      const threads = listCaIssueThreads(subjectId, {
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

      const db = getDb();
      const ts = nowIso();

      if (body.action === "rename") {
        if (!body.threadId || !body.title?.trim()) {
          return NextResponse.json(
            { error: "threadId and title are required." },
            { status: 400 }
          );
        }
        const existing = db
          .prepare(
            "SELECT * FROM ca_issue_threads WHERE id = ? AND subject_id = ? AND user_id = ?"
          )
          .get(body.threadId, subjectId, effectiveUserId) as
          | CaIssueThread
          | undefined;
        if (!existing) {
          return NextResponse.json(
            { error: "Issue thread not found." },
            { status: 404 }
          );
        }

        db.prepare(
          `UPDATE ca_issue_threads
           SET title = ?, theme = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          body.title.trim(),
          body.theme?.trim() || existing.theme,
          ts,
          existing.id
        );
        const updated = db
          .prepare("SELECT * FROM ca_issue_threads WHERE id = ?")
          .get(existing.id) as CaIssueThread;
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
        const source = db
          .prepare(
            "SELECT id FROM ca_issue_threads WHERE id = ? AND subject_id = ? AND user_id = ?"
          )
          .get(body.threadId, subjectId, effectiveUserId) as
          | { id: string }
          | undefined;
        const target = db
          .prepare(
            "SELECT id FROM ca_issue_threads WHERE id = ? AND subject_id = ? AND user_id = ?"
          )
          .get(body.targetThreadId, subjectId, effectiveUserId) as
          | { id: string }
          | undefined;
        if (!source || !target) {
          return NextResponse.json(
            { error: "Source or target thread not found." },
            { status: 404 }
          );
        }

        db.transaction(() => {
          db.prepare(
            "UPDATE ca_entries SET issue_thread_id = ?, updated_at = ? WHERE issue_thread_id = ? AND subject_id = ?"
          ).run(target.id, ts, source.id, subjectId);
          db.prepare("DELETE FROM ca_issue_threads WHERE id = ?").run(source.id);
        })();

        const merged = recomputeIssueThreadStats(target.id);
        return NextResponse.json({ thread: merged });
      }

      if (body.action === "assign") {
        if (!body.entryId || !body.threadId) {
          return NextResponse.json(
            { error: "entryId and threadId are required." },
            { status: 400 }
          );
        }
        const entry = db
          .prepare(
            "SELECT id, issue_thread_id FROM ca_entries WHERE id = ? AND subject_id = ? AND user_id = ?"
          )
          .get(body.entryId, subjectId, effectiveUserId) as
          | { id: string; issue_thread_id: string | null }
          | undefined;
        const target = db
          .prepare(
            "SELECT id FROM ca_issue_threads WHERE id = ? AND subject_id = ? AND user_id = ?"
          )
          .get(body.threadId, subjectId, effectiveUserId) as
          | { id: string }
          | undefined;
        if (!entry || !target) {
          return NextResponse.json(
            { error: "Entry or target thread not found." },
            { status: 404 }
          );
        }

        db.prepare(
          "UPDATE ca_entries SET issue_thread_id = ?, updated_at = ? WHERE id = ?"
        ).run(target.id, ts, entry.id);

        if (entry.issue_thread_id && entry.issue_thread_id !== target.id) {
          recomputeIssueThreadStats(entry.issue_thread_id);
        }
        const updated = recomputeIssueThreadStats(target.id);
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
