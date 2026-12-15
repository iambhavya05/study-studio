import { NextRequest, NextResponse, connection } from "next/server";
import { getDb, newId, nowIso } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import type {
  ResearchApproach,
  ResearchApproachStatus,
} from "@/types/study-studio-v6";

const VALID_APPROACH_STATUSES = new Set<ResearchApproachStatus>([
  "exploring",
  "active",
  "validated",
  "parked",
  "refuted",
]);

function isValidApproachStatus(val: unknown): val is ResearchApproachStatus {
  return (
    typeof val === "string" &&
    VALID_APPROACH_STATUSES.has(val as ResearchApproachStatus)
  );
}

function normalizeAssumptionsJson(
  assumptions: unknown,
  assumptionsJson: unknown,
  fallback = "[]"
): string {
  if (Array.isArray(assumptions)) {
    const cleaned = assumptions
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean)
      .slice(0, 50);
    return JSON.stringify(cleaned);
  }
  if (typeof assumptionsJson === "string") {
    const trimmed = assumptionsJson.trim();
    if (!trimmed) return "[]";
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const cleaned = parsed
          .map((item) => (typeof item === "string" ? item.trim() : ""))
          .filter(Boolean)
          .slice(0, 50);
        return JSON.stringify(cleaned);
      }
    } catch {
      const lines = trimmed
        .split(/\r?\n/)
        .map((line) => line.replace(/^[-*•]\s*/, "").trim())
        .filter(Boolean)
        .slice(0, 50);
      return JSON.stringify(lines);
    }
  }
  return fallback;
}

function listApproachesForTrack(trackId: string): ResearchApproach[] {
  return getDb()
    .prepare(
      `SELECT * FROM research_approaches
       WHERE track_id = ?
       ORDER BY order_index ASC, created_at ASC`
    )
    .all(trackId) as ResearchApproach[];
}

function getApproachForTrack(
  approachId: string,
  trackId: string
): ResearchApproach | null {
  const row = getDb()
    .prepare(
      "SELECT * FROM research_approaches WHERE id = ? AND track_id = ?"
    )
    .get(approachId, trackId) as ResearchApproach | undefined;
  return row ?? null;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  try {
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, () => {
      const approaches = listApproachesForTrack(trackId);
      return NextResponse.json({ approaches });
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
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async () => {
      const body = (await req.json()) as {
        title?: unknown;
        hypothesis?: unknown;
        methodology_markdown?: unknown;
        assumptions?: unknown;
        assumptions_json?: unknown;
        findings_markdown?: unknown;
        status?: unknown;
        order_index?: unknown;
      };

      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title) {
        return NextResponse.json(
          { error: "Approach title is required." },
          { status: 400 }
        );
      }

      if (body.status !== undefined && !isValidApproachStatus(body.status)) {
        return NextResponse.json(
          {
            error:
              "Invalid status. Must be exploring, active, validated, parked, or refuted.",
          },
          { status: 400 }
        );
      }

      const status: ResearchApproachStatus = isValidApproachStatus(body.status)
        ? body.status
        : "exploring";
      const hypothesis =
        typeof body.hypothesis === "string" ? body.hypothesis.trim() : "";
      const methodologyMarkdown =
        typeof body.methodology_markdown === "string"
          ? body.methodology_markdown
          : "";
      const findingsMarkdown =
        typeof body.findings_markdown === "string"
          ? body.findings_markdown
          : "";
      const assumptionsJson = normalizeAssumptionsJson(
        body.assumptions,
        body.assumptions_json,
        "[]"
      );

      const db = getDb();
      let orderIndex: number;
      if (
        typeof body.order_index === "number" &&
        Number.isFinite(body.order_index)
      ) {
        orderIndex = Math.max(0, Math.round(body.order_index));
      } else {
        const maxRow = db
          .prepare(
            "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM research_approaches WHERE track_id = ?"
          )
          .get(trackId) as { max_idx: number };
        orderIndex = (maxRow?.max_idx ?? -1) + 1;
      }

      const id = newId();
      const ts = nowIso();
      db.transaction(() => {
        db.prepare(
          `INSERT INTO research_approaches (
             id, track_id, title, hypothesis, methodology_markdown,
             assumptions_json, findings_markdown, status, order_index,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          trackId,
          title,
          hypothesis,
          methodologyMarkdown,
          assumptionsJson,
          findingsMarkdown,
          status,
          orderIndex,
          ts,
          ts
        );
        db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
          ts,
          trackId
        );
      })();

      const approach = getApproachForTrack(id, trackId);
      return NextResponse.json({ approach }, { status: 201 });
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
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async () => {
      const body = (await req.json()) as {
        id?: unknown;
        approachId?: unknown;
        title?: unknown;
        hypothesis?: unknown;
        methodology_markdown?: unknown;
        assumptions?: unknown;
        assumptions_json?: unknown;
        findings_markdown?: unknown;
        status?: unknown;
        order_index?: unknown;
      };

      const rawId =
        typeof body.approachId === "string"
          ? body.approachId
          : typeof body.id === "string"
            ? body.id
            : req.nextUrl.searchParams.get("approachId") || "";
      const approachId = rawId.trim();
      if (!approachId) {
        return NextResponse.json(
          { error: "approachId (or id) is required." },
          { status: 400 }
        );
      }

      const existing = getApproachForTrack(approachId, trackId);
      if (!existing) {
        return NextResponse.json(
          { error: "Research approach not found." },
          { status: 404 }
        );
      }

      let nextTitle = existing.title;
      if (body.title !== undefined) {
        if (typeof body.title !== "string" || !body.title.trim()) {
          return NextResponse.json(
            { error: "Approach title cannot be empty." },
            { status: 400 }
          );
        }
        nextTitle = body.title.trim();
      }

      if (body.status !== undefined && !isValidApproachStatus(body.status)) {
        return NextResponse.json(
          {
            error:
              "Invalid status. Must be exploring, active, validated, parked, or refuted.",
          },
          { status: 400 }
        );
      }
      const nextStatus: ResearchApproachStatus = isValidApproachStatus(
        body.status
      )
        ? body.status
        : existing.status;

      const nextHypothesis =
        typeof body.hypothesis === "string"
          ? body.hypothesis.trim()
          : existing.hypothesis;
      const nextMethodology =
        typeof body.methodology_markdown === "string"
          ? body.methodology_markdown
          : existing.methodology_markdown;
      const nextFindings =
        typeof body.findings_markdown === "string"
          ? body.findings_markdown
          : existing.findings_markdown;
      const nextAssumptionsJson =
        body.assumptions !== undefined || body.assumptions_json !== undefined
          ? normalizeAssumptionsJson(
              body.assumptions,
              body.assumptions_json,
              existing.assumptions_json
            )
          : existing.assumptions_json;
      const nextOrderIndex =
        typeof body.order_index === "number" &&
        Number.isFinite(body.order_index)
          ? Math.max(0, Math.round(body.order_index))
          : existing.order_index;

      const ts = nowIso();
      const db = getDb();
      db.transaction(() => {
        db.prepare(
          `UPDATE research_approaches
           SET title = ?, hypothesis = ?, methodology_markdown = ?,
               assumptions_json = ?, findings_markdown = ?, status = ?,
               order_index = ?, updated_at = ?
           WHERE id = ? AND track_id = ?`
        ).run(
          nextTitle,
          nextHypothesis,
          nextMethodology,
          nextAssumptionsJson,
          nextFindings,
          nextStatus,
          nextOrderIndex,
          ts,
          approachId,
          trackId
        );
        db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
          ts,
          trackId
        );
      })();

      const approach = getApproachForTrack(approachId, trackId);
      return NextResponse.json({ approach });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async () => {
      let approachId =
        req.nextUrl.searchParams.get("approachId") ||
        req.nextUrl.searchParams.get("id") ||
        "";

      if (!approachId) {
        try {
          const body = (await req.json()) as {
            id?: unknown;
            approachId?: unknown;
          };
          approachId = String(body.approachId ?? body.id ?? "").trim();
        } catch {
          approachId = "";
        }
      }

      approachId = approachId.trim();
      if (!approachId) {
        return NextResponse.json(
          { error: "approachId (or id) is required." },
          { status: 400 }
        );
      }

      const existing = getApproachForTrack(approachId, trackId);
      if (!existing) {
        return NextResponse.json(
          { error: "Research approach not found." },
          { status: 404 }
        );
      }

      const ts = nowIso();
      const db = getDb();
      db.transaction(() => {
        db.prepare(
          "DELETE FROM research_approaches WHERE id = ? AND track_id = ?"
        ).run(approachId, trackId);
        db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
          ts,
          trackId
        );
      })();

      return NextResponse.json({ ok: true, deletedId: approachId });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
