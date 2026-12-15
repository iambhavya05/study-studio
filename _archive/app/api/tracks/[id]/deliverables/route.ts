import { NextRequest, NextResponse, connection } from "next/server";
import { getDb, getSubject, newId, nowIso } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import type { DomainCategory, Subject } from "@/lib/types";
import type {
  WorkDeliverable,
  WorkDeliverableStatus,
} from "@/types/study-studio-v6";

const VERIFIED_MASTERY_THRESHOLD = 60;

const VALID_DELIVERABLE_STATUSES = new Set<WorkDeliverableStatus>([
  "planned",
  "in_progress",
  "blocked_by_theory",
  "done",
]);

function isValidDeliverableStatus(
  val: unknown
): val is WorkDeliverableStatus {
  return (
    typeof val === "string" &&
    VALID_DELIVERABLE_STATUSES.has(val as WorkDeliverableStatus)
  );
}

function parseSubjectIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .map((x) => (typeof x === "string" ? x.trim() : ""))
          .filter(Boolean)
      )
    );
  } catch {
    return [];
  }
}

function normalizeSubjectIds(
  idsInput: unknown,
  jsonInput: unknown,
  scope: string | null,
  fallbackJson = "[]"
): { json: string; invalidIds: string[] } {
  let rawIds: string[] | null = null;

  if (Array.isArray(idsInput)) {
    rawIds = idsInput
      .map((x) => (typeof x === "string" ? x.trim() : ""))
      .filter(Boolean);
  } else if (typeof jsonInput === "string") {
    rawIds = parseSubjectIds(jsonInput);
  }

  if (rawIds === null) {
    return { json: fallbackJson, invalidIds: [] };
  }

  const deduped = Array.from(new Set(rawIds));
  const valid: string[] = [];
  const invalidIds: string[] = [];
  for (const sid of deduped) {
    if (getSubject(sid, scope)) {
      valid.push(sid);
    } else {
      invalidIds.push(sid);
    }
  }
  return { json: JSON.stringify(valid), invalidIds };
}

interface SubjectReadinessInfo {
  subject_id: string;
  title: string;
  domain_category: DomainCategory;
  study_percent: number;
  verified_percent: number;
  total_chunks: number;
  verified_chunks: number;
  needs_review_chunks: number;
  open_gaps_count: number;
  is_blocking: boolean;
  blocking_reasons: string[];
}

function enrichDeliverablesWithReadiness(
  deliverables: WorkDeliverable[],
  scope: string | null,
  effectiveUserId: string
) {
  const db = getDb();
  const allRequiredIds = Array.from(
    new Set(
      deliverables.flatMap((d) => parseSubjectIds(d.required_subject_ids_json))
    )
  );

  const subjectMap = new Map<string, Subject>();
  for (const sid of allRequiredIds) {
    const subj = getSubject(sid, scope);
    if (subj) subjectMap.set(sid, subj);
  }

  const openGapsMap = new Map<string, number>();
  if (allRequiredIds.length > 0) {
    const placeholders = allRequiredIds.map(() => "?").join(",");
    const gapRows = db
      .prepare(
        `SELECT subject_id, COUNT(*) AS cnt
         FROM knowledge_gaps
         WHERE user_id = ?
           AND subject_id IN (${placeholders})
           AND status != 'resolved'
         GROUP BY subject_id`
      )
      .all(effectiveUserId, ...allRequiredIds) as {
      subject_id: string;
      cnt: number;
    }[];
    for (const r of gapRows) {
      openGapsMap.set(r.subject_id, Number(r.cnt) || 0);
    }
  }

  return deliverables.map((deliv) => {
    const requiredIds = parseSubjectIds(deliv.required_subject_ids_json);
    const subjectReadiness: SubjectReadinessInfo[] = [];

    for (const sid of requiredIds) {
      const subj = subjectMap.get(sid);
      if (!subj) continue;

      const studyPct = Math.round(subj.study_percent ?? 0);
      const verifiedPct = Math.round(subj.verified_percent ?? 0);
      const totalChunks = subj.total_chunks ?? 0;
      const verifiedChunks = subj.verified_chunks ?? 0;
      const needsReviewChunks = subj.needs_review_chunks ?? 0;
      const openGaps = openGapsMap.get(sid) ?? 0;

      const reasons: string[] = [];
      if (openGaps > 0) {
        reasons.push(
          `${openGaps} open knowledge ${openGaps === 1 ? "gap" : "gaps"}`
        );
      }
      if (totalChunks === 0) {
        reasons.push("No study material ingested/verified yet (0% verified)");
      } else if (verifiedPct < VERIFIED_MASTERY_THRESHOLD) {
        reasons.push(
          `Verified mastery ${verifiedPct}% (< ${VERIFIED_MASTERY_THRESHOLD}% threshold)`
        );
      }
      if (needsReviewChunks > 0) {
        reasons.push(`${needsReviewChunks} chunk(s) flagged needs review`);
      }

      subjectReadiness.push({
        subject_id: sid,
        title: subj.title,
        domain_category: subj.domain_category,
        study_percent: studyPct,
        verified_percent: verifiedPct,
        total_chunks: totalChunks,
        verified_chunks: verifiedChunks,
        needs_review_chunks: needsReviewChunks,
        open_gaps_count: openGaps,
        is_blocking: reasons.length > 0,
        blocking_reasons: reasons,
      });
    }

    const blockingSubjects = subjectReadiness.filter((s) => s.is_blocking);
    const blockedByTheory =
      deliv.status !== "done" &&
      subjectReadiness.length > 0 &&
      blockingSubjects.length > 0;

    const theoryReadinessPercent =
      subjectReadiness.length > 0
        ? Math.round(
            subjectReadiness.reduce((sum, s) => sum + s.verified_percent, 0) /
              subjectReadiness.length
          )
        : 100;

    const studyReadinessPercent =
      subjectReadiness.length > 0
        ? Math.round(
            subjectReadiness.reduce((sum, s) => sum + s.study_percent, 0) /
              subjectReadiness.length
          )
        : 100;

    const openGapsTotal = subjectReadiness.reduce(
      (sum, s) => sum + s.open_gaps_count,
      0
    );

    const blockingReasons = blockingSubjects.flatMap((s) =>
      s.blocking_reasons.map((r) => `${s.title}: ${r}`)
    );

    const effectiveStatus: WorkDeliverableStatus =
      deliv.status === "done"
        ? "done"
        : blockedByTheory
          ? "blocked_by_theory"
          : deliv.status === "blocked_by_theory"
            ? "planned"
            : deliv.status;

    return {
      ...deliv,
      required_subject_ids: requiredIds,
      blocked_by_theory: blockedByTheory,
      effective_status: effectiveStatus,
      theory_readiness_percent: theoryReadinessPercent,
      study_readiness_percent: studyReadinessPercent,
      open_gaps_total: openGapsTotal,
      blocking_reasons: blockingReasons,
      subject_readiness: subjectReadiness,
    };
  });
}

function listDeliverablesForTrack(trackId: string): WorkDeliverable[] {
  return getDb()
    .prepare(
      `SELECT * FROM work_deliverables
       WHERE track_id = ?
       ORDER BY order_index ASC, updated_at DESC`
    )
    .all(trackId) as WorkDeliverable[];
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  try {
    const { id: trackId } = await context.params;
    return await withTrackAccess(
      req,
      trackId,
      ({ scope, effectiveUserId }) => {
        const raw = listDeliverablesForTrack(trackId);
        const deliverables = enrichDeliverablesWithReadiness(
          raw,
          scope,
          effectiveUserId
        );
        return NextResponse.json({ deliverables });
      }
    );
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
    return await withTrackAccess(
      req,
      trackId,
      async ({ scope, effectiveUserId }) => {
        const body = (await req.json()) as {
          title?: unknown;
          description?: unknown;
          required_subject_ids?: unknown;
          required_subject_ids_json?: unknown;
          status?: unknown;
          due_date?: unknown;
          order_index?: unknown;
        };

        const title = typeof body.title === "string" ? body.title.trim() : "";
        if (!title) {
          return NextResponse.json(
            { error: "Deliverable title is required." },
            { status: 400 }
          );
        }

        if (
          body.status !== undefined &&
          !isValidDeliverableStatus(body.status)
        ) {
          return NextResponse.json(
            {
              error:
                "Invalid deliverable status. Must be planned, in_progress, blocked_by_theory, or done.",
            },
            { status: 400 }
          );
        }

        const { json: requiredSubjectIdsJson, invalidIds } =
          normalizeSubjectIds(
            body.required_subject_ids,
            body.required_subject_ids_json,
            scope,
            "[]"
          );

        if (invalidIds.length > 0) {
          return NextResponse.json(
            {
              error: `Referenced prerequisite subject(s) not found: ${invalidIds.join(", ")}`,
            },
            { status: 400 }
          );
        }

        const status: WorkDeliverableStatus = isValidDeliverableStatus(
          body.status
        )
          ? body.status
          : "planned";
        const description =
          typeof body.description === "string" ? body.description.trim() : "";
        const dueDate =
          typeof body.due_date === "string" && body.due_date.trim()
            ? body.due_date.trim()
            : null;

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
              "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM work_deliverables WHERE track_id = ?"
            )
            .get(trackId) as { max_idx: number };
          orderIndex = (maxRow?.max_idx ?? -1) + 1;
        }

        const id = newId();
        const ts = nowIso();
        db.transaction(() => {
          db.prepare(
            `INSERT INTO work_deliverables (
               id, track_id, title, description, required_subject_ids_json,
               status, due_date, order_index, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            id,
            trackId,
            title,
            description,
            requiredSubjectIdsJson,
            status,
            dueDate,
            orderIndex,
            ts
          );
          db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
            ts,
            trackId
          );
        })();

        const inserted = db
          .prepare("SELECT * FROM work_deliverables WHERE id = ?")
          .get(id) as WorkDeliverable;
        const [enriched] = enrichDeliverablesWithReadiness(
          [inserted],
          scope,
          effectiveUserId
        );
        return NextResponse.json({ deliverable: enriched }, { status: 201 });
      }
    );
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
    return await withTrackAccess(
      req,
      trackId,
      async ({ scope, effectiveUserId }) => {
        const body = (await req.json()) as {
          id?: unknown;
          deliverableId?: unknown;
          title?: unknown;
          description?: unknown;
          required_subject_ids?: unknown;
          required_subject_ids_json?: unknown;
          status?: unknown;
          due_date?: unknown;
          order_index?: unknown;
        };

        const rawId =
          typeof body.deliverableId === "string"
            ? body.deliverableId
            : typeof body.id === "string"
              ? body.id
              : req.nextUrl.searchParams.get("deliverableId") || "";
        const deliverableId = rawId.trim();
        if (!deliverableId) {
          return NextResponse.json(
            { error: "deliverableId (or id) is required." },
            { status: 400 }
          );
        }

        const db = getDb();
        const existing = db
          .prepare(
            "SELECT * FROM work_deliverables WHERE id = ? AND track_id = ?"
          )
          .get(deliverableId, trackId) as WorkDeliverable | undefined;
        if (!existing) {
          return NextResponse.json(
            { error: "Work deliverable not found." },
            { status: 404 }
          );
        }

        let nextTitle = existing.title;
        if (body.title !== undefined) {
          if (typeof body.title !== "string" || !body.title.trim()) {
            return NextResponse.json(
              { error: "Deliverable title cannot be empty." },
              { status: 400 }
            );
          }
          nextTitle = body.title.trim();
        }

        if (
          body.status !== undefined &&
          !isValidDeliverableStatus(body.status)
        ) {
          return NextResponse.json(
            {
              error:
                "Invalid deliverable status. Must be planned, in_progress, blocked_by_theory, or done.",
            },
            { status: 400 }
          );
        }
        const nextStatus: WorkDeliverableStatus = isValidDeliverableStatus(
          body.status
        )
          ? body.status
          : existing.status;

        const nextDescription =
          typeof body.description === "string"
            ? body.description.trim()
            : existing.description;

        let nextRequiredIdsJson = existing.required_subject_ids_json;
        if (
          body.required_subject_ids !== undefined ||
          body.required_subject_ids_json !== undefined
        ) {
          const normalized = normalizeSubjectIds(
            body.required_subject_ids,
            body.required_subject_ids_json,
            scope,
            existing.required_subject_ids_json
          );
          if (normalized.invalidIds.length > 0) {
            return NextResponse.json(
              {
                error: `Referenced prerequisite subject(s) not found: ${normalized.invalidIds.join(", ")}`,
              },
              { status: 400 }
            );
          }
          nextRequiredIdsJson = normalized.json;
        }

        const nextDueDate =
          body.due_date === null || body.due_date === ""
            ? null
            : typeof body.due_date === "string"
              ? body.due_date.trim()
              : existing.due_date;

        const nextOrderIndex =
          typeof body.order_index === "number" &&
          Number.isFinite(body.order_index)
            ? Math.max(0, Math.round(body.order_index))
            : existing.order_index;

        const ts = nowIso();
        db.transaction(() => {
          db.prepare(
            `UPDATE work_deliverables
             SET title = ?, description = ?, required_subject_ids_json = ?,
                 status = ?, due_date = ?, order_index = ?, updated_at = ?
             WHERE id = ? AND track_id = ?`
          ).run(
            nextTitle,
            nextDescription,
            nextRequiredIdsJson,
            nextStatus,
            nextDueDate,
            nextOrderIndex,
            ts,
            deliverableId,
            trackId
          );
          db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
            ts,
            trackId
          );
        })();

        const updated = db
          .prepare("SELECT * FROM work_deliverables WHERE id = ?")
          .get(deliverableId) as WorkDeliverable;
        const [enriched] = enrichDeliverablesWithReadiness(
          [updated],
          scope,
          effectiveUserId
        );
        return NextResponse.json({ deliverable: enriched });
      }
    );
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
      let deliverableId =
        req.nextUrl.searchParams.get("deliverableId") ||
        req.nextUrl.searchParams.get("id") ||
        "";

      if (!deliverableId) {
        try {
          const body = (await req.json()) as {
            id?: unknown;
            deliverableId?: unknown;
          };
          deliverableId = String(body.deliverableId ?? body.id ?? "").trim();
        } catch {
          deliverableId = "";
        }
      }

      deliverableId = deliverableId.trim();
      if (!deliverableId) {
        return NextResponse.json(
          { error: "deliverableId (or id) is required." },
          { status: 400 }
        );
      }

      const db = getDb();
      const existing = db
        .prepare(
          "SELECT id FROM work_deliverables WHERE id = ? AND track_id = ?"
        )
        .get(deliverableId, trackId) as { id: string } | undefined;
      if (!existing) {
        return NextResponse.json(
          { error: "Work deliverable not found." },
          { status: 404 }
        );
      }

      const ts = nowIso();
      db.transaction(() => {
        db.prepare(
          "DELETE FROM work_deliverables WHERE id = ? AND track_id = ?"
        ).run(deliverableId, trackId);
        db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
          ts,
          trackId
        );
      })();

      return NextResponse.json({ ok: true, deletedId: deliverableId });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
