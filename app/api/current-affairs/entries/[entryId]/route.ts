import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertCaEntryOwnership, withUserScope } from "@/lib/auth/guards";
import { getChunk, getDb } from "@/lib/db";
import {
  deleteCaEntry,
  getCaEntry,
  isValidCaRelevance,
  isValidCaStatus,
  isValidIsoDate,
  updateCaEntry,
} from "@/lib/current-affairs/calendar";
import type {
  CaEntryStatus,
  CaIssueThread,
  CaRelevance,
} from "@/types/study-studio-v6";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ entryId: string }> }
) {
  try {
    await connection();
    const { entryId } = await context.params;
    return await withUserScope(req, ({ scope }) => {
      assertCaEntryOwnership(entryId, scope);
      const entry = getCaEntry(entryId);
      if (!entry) {
        return NextResponse.json(
          { error: "Current affairs entry not found." },
          { status: 404 }
        );
      }
      const chunk = entry.chunk_id ? getChunk(entry.chunk_id) : null;
      const thread = entry.issue_thread_id
        ? (getDb()
            .prepare("SELECT * FROM ca_issue_threads WHERE id = ?")
            .get(entry.issue_thread_id) as CaIssueThread | undefined) ?? null
        : null;

      return NextResponse.json({ entry, chunk, thread });
    });
  } catch (err) {
    return errorResponse(err, 404);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ entryId: string }> }
) {
  try {
    const { entryId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const owned = assertCaEntryOwnership(entryId, scope);
      const body = (await req.json()) as {
        status?: unknown;
        relevance?: unknown;
        event_date?: unknown;
        headline?: unknown;
        theme?: unknown;
        summary_markdown?: unknown;
        key_facts?: unknown;
        publication_name?: unknown;
        issue_thread_id?: unknown;
      };

      if (body.status !== undefined && !isValidCaStatus(body.status)) {
        return NextResponse.json(
          { error: "Invalid entry status." },
          { status: 400 }
        );
      }
      if (body.relevance !== undefined && !isValidCaRelevance(body.relevance)) {
        return NextResponse.json(
          { error: "Invalid entry relevance." },
          { status: 400 }
        );
      }
      if (
        body.event_date !== undefined &&
        (typeof body.event_date !== "string" || !isValidIsoDate(body.event_date))
      ) {
        return NextResponse.json(
          { error: "Invalid event_date. Expected YYYY-MM-DD." },
          { status: 400 }
        );
      }
      if (
        body.issue_thread_id !== undefined &&
        body.issue_thread_id !== null
      ) {
        if (typeof body.issue_thread_id !== "string") {
          return NextResponse.json(
            { error: "Invalid issue_thread_id." },
            { status: 400 }
          );
        }
        const thread = getDb()
          .prepare("SELECT id, subject_id FROM ca_issue_threads WHERE id = ?")
          .get(body.issue_thread_id) as
          | { id: string; subject_id: string }
          | undefined;
        if (!thread || thread.subject_id !== owned.subject_id) {
          return NextResponse.json(
            { error: "Target issue thread does not belong to this subject." },
            { status: 400 }
          );
        }
      }

      const keyFacts = Array.isArray(body.key_facts)
        ? body.key_facts.map((f) => String(f).trim()).filter(Boolean)
        : undefined;

      const updated = updateCaEntry(entryId, {
        status: body.status as CaEntryStatus | undefined,
        relevance: body.relevance as CaRelevance | undefined,
        event_date:
          typeof body.event_date === "string" ? body.event_date : undefined,
        headline: typeof body.headline === "string" ? body.headline : undefined,
        theme: typeof body.theme === "string" ? body.theme : undefined,
        summary_markdown:
          typeof body.summary_markdown === "string"
            ? body.summary_markdown
            : undefined,
        key_facts: keyFacts,
        publication_name:
          typeof body.publication_name === "string"
            ? body.publication_name
            : undefined,
        issue_thread_id:
          body.issue_thread_id === null ||
          typeof body.issue_thread_id === "string"
            ? body.issue_thread_id
            : undefined,
      });

      if (!updated) {
        return NextResponse.json(
          { error: "Current affairs entry not found." },
          { status: 404 }
        );
      }

      return NextResponse.json({ entry: updated });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ entryId: string }> }
) {
  try {
    const { entryId } = await context.params;
    return await withUserScope(req, ({ scope }) => {
      assertCaEntryOwnership(entryId, scope);
      const ok = deleteCaEntry(entryId);
      if (!ok) {
        return NextResponse.json(
          { error: "Current affairs entry not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
