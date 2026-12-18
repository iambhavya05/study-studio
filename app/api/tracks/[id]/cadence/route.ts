import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import {
  generateCadenceBlocks,
  listTrackCadenceBlocks,
  rolloverIncompleteDailyBlocks,
  updateCadenceBlockStatus,
} from "@/lib/exam/cutoff-roi";
import type {
  CadenceBlockStatus,
  CadenceHorizon,
} from "@/types/study-studio-v6-6";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const horizonParam =
        (req.nextUrl.searchParams.get("horizon")?.trim() as
          | CadenceHorizon
          | "all"
          | undefined) || "all";
      const autoParam = req.nextUrl.searchParams.get("autoGenerate");
      const autoGenerateIfEmpty = autoParam !== "false";

      const blocks = await listTrackCadenceBlocks(id, {
        horizon: horizonParam,
        autoGenerateIfEmpty,
      });

      return NextResponse.json({ blocks });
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
      const body = (await req.json().catch(() => ({}))) as {
        action?: string;
        horizon?: CadenceHorizon | "all";
        baseDate?: string;
        asOfDate?: string;
        replacePending?: boolean;
      };

      if (body.action === "rollover") {
        const result = await rolloverIncompleteDailyBlocks(
          id,
          body.asOfDate ?? body.baseDate
        );
        return NextResponse.json({
          action: "rollover",
          rolledOverCount: result.rolledOverCount,
          blocks: result.blocks,
        });
      }

      const blocks = await generateCadenceBlocks({
        trackId: id,
        horizon: body.horizon ?? "all",
        baseDate: body.baseDate,
        replacePending: body.replacePending ?? true,
      });

      return NextResponse.json(
        {
          action: "generate",
          blocks,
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
        blockId?: string;
        id?: string;
        status?: CadenceBlockStatus;
        actualMinutes?: number;
        actual_minutes?: number;
      };

      const blockId = (body.blockId || body.id || "").trim();
      const status = body.status as CadenceBlockStatus;
      const actualMinutes =
        body.actualMinutes !== undefined
          ? body.actualMinutes
          : body.actual_minutes;

      const block = await updateCadenceBlockStatus(
        id,
        blockId,
        status,
        actualMinutes
      );

      return NextResponse.json({ block });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
