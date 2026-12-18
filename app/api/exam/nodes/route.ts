import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { newId } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  getActiveOrDefaultExamProfile,
  getExamProfileById,
  getLearningNodeById,
  listLearningNodesWithMastery,
} from "@/lib/exam/blueprint";
import type {
  LearningNodeKind,
  NodeEdge,
  NodeRelationType,
} from "@/lib/exam/types";

const VALID_KINDS = new Set<LearningNodeKind>(["knowledge", "competency"]);
const VALID_RELATIONS = new Set<NodeRelationType>([
  "prerequisite",
  "maps_to",
  "related",
]);
const VALID_BLOOM = new Set([
  "remember",
  "understand",
  "apply",
  "analyze",
  "evaluate",
  "create",
]);

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async () => {

      const requestedProfileId =
        req.nextUrl.searchParams.get("examProfileId")?.trim() || "";

      const resolvedProfileId = requestedProfileId
        ? requestedProfileId
        : (await getActiveOrDefaultExamProfile()).id;

      const result = await listLearningNodesWithMastery(resolvedProfileId);
      if (!result.profile) {
        return NextResponse.json(
          { error: `Exam profile "${resolvedProfileId}" not found.` },
          { status: 404 }
        );
      }

      return NextResponse.json(result);
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const body = (await req.json()) as {
        examProfileId?: string;
        exam_profile_id?: string;
        parentId?: string | null;
        parent_id?: string | null;
        kind?: string;
        sectionKey?: string;
        section_key?: string;
        title?: string;
        description?: string;
        examWeightage?: number;
        exam_weightage?: number;
        requiredBloomLevel?: string;
        required_bloom_level?: string;
        estimatedMinutes?: number;
        estimated_minutes?: number;
        sortOrder?: number;
        sort_order?: number;
        prerequisiteNodeIds?: string[];
        edges?: Array<{
          from_node_id?: string;
          to_node_id?: string;
          relation_type?: string;
        }>;
      };

      const requestedProfileId = (
        body.examProfileId ||
        body.exam_profile_id ||
        ""
      ).trim();
      const profile = requestedProfileId
        ? await getExamProfileById(requestedProfileId)
        : await getActiveOrDefaultExamProfile();

      if (!profile) {
        return NextResponse.json(
          { error: `Exam profile "${requestedProfileId}" not found.` },
          { status: 404 }
        );
      }

      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title) {
        return NextResponse.json(
          { error: "Node title is required." },
          { status: 400 }
        );
      }

      const kind: LearningNodeKind =
        typeof body.kind === "string" && VALID_KINDS.has(body.kind as LearningNodeKind)
          ? (body.kind as LearningNodeKind)
          : "competency";

      const rawWeight = body.exam_weightage ?? body.examWeightage;
      const examWeightage =
        typeof rawWeight === "number" && Number.isFinite(rawWeight)
          ? Math.min(100, Math.max(0, rawWeight))
          : 5;

      const rawMinutes = body.estimated_minutes ?? body.estimatedMinutes;
      const estimatedMinutes =
        typeof rawMinutes === "number" && Number.isFinite(rawMinutes)
          ? Math.max(1, Math.round(rawMinutes))
          : 30;

      const rawBloom = (
        body.required_bloom_level ??
        body.requiredBloomLevel ??
        "understand"
      )
        .toString()
        .toLowerCase();
      const requiredBloom = VALID_BLOOM.has(rawBloom) ? rawBloom : "understand";

      const sectionKey = (
        body.section_key ??
        body.sectionKey ??
        profile.config?.sections[0]?.section_key ??
        ""
      ).trim();

      const parentId =
        typeof (body.parent_id ?? body.parentId) === "string" &&
        (body.parent_id ?? body.parentId)!.trim()
          ? (body.parent_id ?? body.parentId)!.trim()
          : null;

      const db = await getDbClient();

      if (parentId) {
        const parentRow = await db.queryOne<{ id: string }>(
          "SELECT id FROM learning_nodes WHERE id = ? AND exam_profile_id = ? LIMIT 1",
          [parentId, profile.id]
        );
        if (!parentRow) {
          return NextResponse.json(
            { error: "parent_id does not belong to this exam profile." },
            { status: 400 }
          );
        }
      }

      const rawSortOrder = body.sort_order ?? body.sortOrder;
      const maxSortRow = await db.queryOne<{ max_sort: number }>(
        "SELECT COALESCE(MAX(sort_order), 0) AS max_sort FROM learning_nodes WHERE exam_profile_id = ?",
        [profile.id]
      );
      const sortOrder =
        typeof rawSortOrder === "number" && Number.isFinite(rawSortOrder)
          ? Math.round(rawSortOrder)
          : Number(maxSortRow?.max_sort || 0) + 10;

      const nodeId = newId();
      const createdEdges: NodeEdge[] = [];

      await db.transaction(async (tx) => {
        await tx.execute(
          `INSERT INTO learning_nodes (
             id, exam_profile_id, parent_id, kind, section_key,
             title, description, exam_weightage, required_bloom_level,
             estimated_minutes, sort_order
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            nodeId,
            profile.id,
            parentId,
            kind,
            sectionKey,
            title,
            typeof body.description === "string" ? body.description.trim() : "",
            examWeightage,
            requiredBloom,
            estimatedMinutes,
            sortOrder,
          ]
        );

        await tx.execute(
          `INSERT INTO node_mastery_fsrs (
             node_id, state, stability, difficulty, elapsed_days,
             scheduled_days, reps, lapses, last_review_at, next_review_at, evidence_count
           ) VALUES (?, 'untested', 0, 0, 0, 0, 0, 0, NULL, NULL, 0)`,
          [nodeId]
        );

        const profileNodeRows = await tx.query<{ id: string }>(
          "SELECT id FROM learning_nodes WHERE exam_profile_id = ?",
          [profile.id]
        );
        const validIds = new Set(profileNodeRows.map((r) => r.id));

        const seenEdge = new Set<string>();

        const resolveNodeRef = (raw?: string): string => {
          const trimmed = (raw || "").trim();
          if (!trimmed || trimmed === "self" || trimmed === "$new") {
            return nodeId;
          }
          return trimmed;
        };

        const edgeCandidates: Array<{
          from_node_id: string;
          to_node_id: string;
          relation_type: NodeRelationType;
        }> = [];

        if (Array.isArray(body.prerequisiteNodeIds)) {
          for (const prereqId of body.prerequisiteNodeIds) {
            if (typeof prereqId === "string" && prereqId.trim()) {
              edgeCandidates.push({
                from_node_id: prereqId.trim(),
                to_node_id: nodeId,
                relation_type: "prerequisite",
              });
            }
          }
        }

        if (Array.isArray(body.edges)) {
          for (const e of body.edges) {
            if (!e || typeof e !== "object") continue;
            const rel: NodeRelationType =
              typeof e.relation_type === "string" &&
              VALID_RELATIONS.has(e.relation_type as NodeRelationType)
                ? (e.relation_type as NodeRelationType)
                : "prerequisite";
            edgeCandidates.push({
              from_node_id: resolveNodeRef(e.from_node_id),
              to_node_id: resolveNodeRef(e.to_node_id),
              relation_type: rel,
            });
          }
        }

        for (const candidate of edgeCandidates) {
          if (
            !validIds.has(candidate.from_node_id) ||
            !validIds.has(candidate.to_node_id) ||
            candidate.from_node_id === candidate.to_node_id
          ) {
            continue;
          }
          const sig = `${candidate.from_node_id}::${candidate.to_node_id}::${candidate.relation_type}`;
          if (seenEdge.has(sig)) continue;
          seenEdge.add(sig);
          const edgeId = newId();
          await tx.execute(
            `INSERT INTO node_edges (id, from_node_id, to_node_id, relation_type)
             VALUES (?, ?, ?, ?)`,
            [
              edgeId,
              candidate.from_node_id,
              candidate.to_node_id,
              candidate.relation_type,
            ]
          );
          createdEdges.push({
            id: edgeId,
            from_node_id: candidate.from_node_id,
            to_node_id: candidate.to_node_id,
            relation_type: candidate.relation_type,
          });
        }
      });

      const createdNode = await getLearningNodeById(nodeId);
      return NextResponse.json(
        { node: createdNode, edges: createdEdges },
        { status: 201 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const body = (await req.json()) as {
        nodeId?: string;
        id?: string;
        title?: unknown;
        description?: unknown;
        section_key?: unknown;
        sectionKey?: unknown;
        exam_weightage?: unknown;
        examWeightage?: unknown;
        required_bloom_level?: unknown;
        requiredBloomLevel?: unknown;
        estimated_minutes?: unknown;
        estimatedMinutes?: unknown;
        sort_order?: unknown;
        sortOrder?: unknown;
        kind?: unknown;
        parent_id?: unknown;
        parentId?: unknown;
      };

      const nodeId = (
        body.nodeId ||
        body.id ||
        req.nextUrl.searchParams.get("nodeId") ||
        ""
      ).trim();

      if (!nodeId) {
        return NextResponse.json(
          { error: "nodeId is required." },
          { status: 400 }
        );
      }

      const existing = await getLearningNodeById(nodeId);
      if (!existing) {
        return NextResponse.json(
          { error: `Learning node "${nodeId}" not found.` },
          { status: 404 }
        );
      }

      const updates: string[] = [];
      const params: unknown[] = [];

      if (body.title !== undefined) {
        if (typeof body.title !== "string" || !body.title.trim()) {
          return NextResponse.json(
            { error: "Node title must be a non-empty string." },
            { status: 400 }
          );
        }
        updates.push("title = ?");
        params.push(body.title.trim());
      }

      if (body.description !== undefined) {
        updates.push("description = ?");
        params.push(
          typeof body.description === "string" ? body.description.trim() : ""
        );
      }

      const nextSectionKey = body.section_key ?? body.sectionKey;
      if (nextSectionKey !== undefined) {
        updates.push("section_key = ?");
        params.push(
          typeof nextSectionKey === "string" ? nextSectionKey.trim() : ""
        );
      }

      const nextWeightage = body.exam_weightage ?? body.examWeightage;
      if (nextWeightage !== undefined) {
        const n = Number(nextWeightage);
        if (!Number.isFinite(n) || n < 0 || n > 100) {
          return NextResponse.json(
            { error: "exam_weightage must be a number between 0 and 100." },
            { status: 400 }
          );
        }
        updates.push("exam_weightage = ?");
        params.push(n);
      }

      const nextBloom = body.required_bloom_level ?? body.requiredBloomLevel;
      if (nextBloom !== undefined) {
        const cleanBloom = String(nextBloom).trim().toLowerCase();
        if (!VALID_BLOOM.has(cleanBloom)) {
          return NextResponse.json(
            { error: "Invalid required_bloom_level." },
            { status: 400 }
          );
        }
        updates.push("required_bloom_level = ?");
        params.push(cleanBloom);
      }

      const nextEstimated = body.estimated_minutes ?? body.estimatedMinutes;
      if (nextEstimated !== undefined) {
        const n = Number(nextEstimated);
        if (!Number.isFinite(n) || n < 1) {
          return NextResponse.json(
            { error: "estimated_minutes must be at least 1." },
            { status: 400 }
          );
        }
        updates.push("estimated_minutes = ?");
        params.push(Math.round(n));
      }

      const nextSortOrder = body.sort_order ?? body.sortOrder;
      if (nextSortOrder !== undefined) {
        const n = Number(nextSortOrder);
        if (!Number.isFinite(n)) {
          return NextResponse.json(
            { error: "sort_order must be a valid number." },
            { status: 400 }
          );
        }
        updates.push("sort_order = ?");
        params.push(Math.round(n));
      }

      if (body.kind !== undefined) {
        const cleanKind = String(body.kind).trim();
        if (!VALID_KINDS.has(cleanKind as LearningNodeKind)) {
          return NextResponse.json(
            { error: "kind must be 'knowledge' or 'competency'." },
            { status: 400 }
          );
        }
        updates.push("kind = ?");
        params.push(cleanKind);
      }

      const db = await getDbClient();
      const nextParentId = body.parent_id ?? body.parentId;
      if (nextParentId !== undefined) {
        const cleanParent =
          typeof nextParentId === "string" && nextParentId.trim()
            ? nextParentId.trim()
            : null;
        if (cleanParent === nodeId) {
          return NextResponse.json(
            { error: "A node cannot be its own parent." },
            { status: 400 }
          );
        }
        if (cleanParent) {
          const parentRow = await db.queryOne<{ id: string }>(
            "SELECT id FROM learning_nodes WHERE id = ? AND exam_profile_id = ? LIMIT 1",
            [cleanParent, existing.exam_profile_id]
          );
          if (!parentRow) {
            return NextResponse.json(
              { error: "parent_id does not belong to the same exam profile." },
              { status: 400 }
            );
          }
        }
        updates.push("parent_id = ?");
        params.push(cleanParent);
      }

      if (updates.length === 0) {
        return NextResponse.json(
          { error: "Provide at least one node field to update." },
          { status: 400 }
        );
      }

      params.push(nodeId);
      await db.execute(
        `UPDATE learning_nodes SET ${updates.join(", ")} WHERE id = ?`,
        params
      );

      const updated = await getLearningNodeById(nodeId);
      return NextResponse.json({ node: updated });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      let nodeId = (
        req.nextUrl.searchParams.get("nodeId") ||
        req.nextUrl.searchParams.get("id") ||
        ""
      ).trim();

      if (!nodeId) {
        const body = (await req.json().catch(() => null)) as {
          nodeId?: string;
          id?: string;
        } | null;
        nodeId = (body?.nodeId || body?.id || "").trim();
      }

      if (!nodeId) {
        return NextResponse.json(
          { error: "nodeId is required to delete a learning node." },
          { status: 400 }
        );
      }

      const db = await getDbClient();
      const res = await db.execute("DELETE FROM learning_nodes WHERE id = ?", [
        nodeId,
      ]);

      if (res.changes === 0) {
        return NextResponse.json(
          { error: `Learning node "${nodeId}" not found.` },
          { status: 404 }
        );
      }

      return NextResponse.json({ ok: true, deletedNodeId: nodeId });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
