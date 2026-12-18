import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import {
  createSyllabusNodeOrEdge,
  deleteSyllabusNodeOrEdge,
  getTrackSyllabusGraph,
  updateSyllabusNodeOrStageTarget,
} from "@/lib/exam/syllabus-graph";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const graph = await getTrackSyllabusGraph(id);
      return NextResponse.json(graph);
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
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const body = (await req.json()) as {
        kind?: string;
        title?: string;
        description?: string | null;
        node_kind?: string;
        parent_id?: string | null;
        subject_id?: string | null;
        weight?: number;
        estimated_minutes?: number;
        order_index?: number;
        maturity_level?: number;
        stage_targets?: Array<{
          stage_id: string;
          required_modality?: string;
          target_bloom_level?: string;
          stage_maturity_level?: number;
          stage_verified_percent?: number;
        }>;
        from_node_id?: string;
        to_node_id?: string;
        relation_type?: string;
      };

      const resolvedKind =
        body.kind === "edge" || body.kind === "node"
          ? body.kind
          : body.from_node_id || body.to_node_id
            ? "edge"
            : body.title
              ? "node"
              : null;

      if (!resolvedKind) {
        return NextResponse.json(
          { error: "kind must be 'node' or 'edge'." },
          { status: 400 }
        );
      }

      if (resolvedKind === "edge") {
        const result = await createSyllabusNodeOrEdge({
          kind: "edge",
          trackId: id,
          from_node_id: body.from_node_id ?? "",
          to_node_id: body.to_node_id ?? "",
          relation_type: body.relation_type,
        });
        return NextResponse.json(
          {
            createdType: result.createdType,
            createdId: result.createdId,
            ...result.graph,
          },
          { status: 201 }
        );
      }

      const result = await createSyllabusNodeOrEdge({
        kind: "node",
        trackId: id,
        title: body.title ?? "",
        description: body.description,
        node_kind: body.node_kind,
        parent_id: body.parent_id,
        subject_id: body.subject_id,
        weight: body.weight,
        estimated_minutes: body.estimated_minutes,
        order_index: body.order_index,
        maturity_level: body.maturity_level,
        stage_targets: body.stage_targets,
      });

      return NextResponse.json(
        {
          createdType: result.createdType,
          createdId: result.createdId,
          ...result.graph,
        },
        { status: 201 }
      );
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
        nodeId?: string;
        id?: string;
        title?: string;
        description?: string | null;
        node_kind?: string;
        parent_id?: string | null;
        subject_id?: string | null;
        weight?: number;
        estimated_minutes?: number;
        order_index?: number;
        maturity_level?: number;
        study_percent?: number;
        drill_reps?: number;
        accuracy_percent?: number;
        avg_sec_per_q?: number;
        stageTarget?: {
          stageId?: string;
          stage_id?: string;
          stage_maturity_level?: number;
          stage_verified_percent?: number;
          required_modality?: string;
          target_bloom_level?: string;
        };
      };

      const nodeId = (body.nodeId || body.id || "").trim();
      const stageTarget = body.stageTarget
        ? {
            stageId: (
              body.stageTarget.stageId ||
              body.stageTarget.stage_id ||
              ""
            ).trim(),
            stage_maturity_level: body.stageTarget.stage_maturity_level,
            stage_verified_percent: body.stageTarget.stage_verified_percent,
            required_modality: body.stageTarget.required_modality,
            target_bloom_level: body.stageTarget.target_bloom_level,
          }
        : undefined;

      const result = await updateSyllabusNodeOrStageTarget({
        trackId: id,
        nodeId,
        title: body.title,
        description: body.description,
        node_kind: body.node_kind,
        parent_id: body.parent_id,
        subject_id: body.subject_id,
        weight: body.weight,
        estimated_minutes: body.estimated_minutes,
        order_index: body.order_index,
        maturity_level: body.maturity_level,
        study_percent: body.study_percent,
        drill_reps: body.drill_reps,
        accuracy_percent: body.accuracy_percent,
        avg_sec_per_q: body.avg_sec_per_q,
        stageTarget,
      });

      return NextResponse.json({
        updatedNodeId: result.updatedNodeId,
        updatedStageTargetId: result.updatedStageTargetId,
        ...result.graph,
      });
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
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      let nodeId = req.nextUrl.searchParams.get("nodeId")?.trim() || "";
      let edgeId = req.nextUrl.searchParams.get("edgeId")?.trim() || "";

      if (!nodeId && !edgeId) {
        const body = (await req.json().catch(() => null)) as {
          nodeId?: string;
          edgeId?: string;
        } | null;
        nodeId = body?.nodeId?.trim() || "";
        edgeId = body?.edgeId?.trim() || "";
      }

      const result = await deleteSyllabusNodeOrEdge({
        trackId: id,
        nodeId: nodeId || undefined,
        edgeId: edgeId || undefined,
      });
      return NextResponse.json({
        deleted: result.deleted,
        ...result.graph,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
