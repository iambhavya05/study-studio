import { NextRequest, NextResponse } from "next/server";
import { metric } from "@vercel/functions";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import {
  CaJobStoreError,
  listCaClippings,
  pauseCaIngestionJob,
  stepCaIngestionJob,
  type UpsertCaClippingInput,
} from "@/lib/current-affairs/epaper-store";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const startedAt = Date.now();
  try {
    const { id } = await context.params;
    let body: {
      action?: unknown;
      batchSize?: unknown;
      leaseDurationMs?: unknown;
      nowMs?: unknown;
      resume?: unknown;
      forceResume?: unknown;
      leaseToken?: unknown;
      clippings?: unknown;
    } = {};

    const rawText = await req.text().catch(() => "");
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === "object") {
          body = parsed as typeof body;
        }
      } catch {
        throw new CaJobStoreError(
          "Invalid JSON request body.",
          400,
          "INVALID_JSON"
        );
      }
    }

    return await withUserScope(req, async ({ scope }) => {
      const userId = scope ?? LOCAL_GUEST_USER_ID;

      if (body.action === "pause") {
        const job = await pauseCaIngestionJob(id, userId);
        const clippings = await listCaClippings(id, userId);
        metric("ca.job.step_ms", Date.now() - startedAt, { outcome: "paused" });
        return NextResponse.json({
          job,
          clippings,
          leaseToken: null,
          processedBatch: null,
        });
      }

      const batchSize =
        typeof body.batchSize === "number" && Number.isFinite(body.batchSize)
          ? body.batchSize
          : undefined;
      const leaseDurationMs =
        typeof body.leaseDurationMs === "number" &&
        Number.isFinite(body.leaseDurationMs)
          ? body.leaseDurationMs
          : undefined;
      const nowMs =
        typeof body.nowMs === "number" && Number.isFinite(body.nowMs)
          ? body.nowMs
          : undefined;
      const resume =
        typeof body.resume === "boolean" ? body.resume : undefined;
      const forceResume =
        typeof body.forceResume === "boolean" ? body.forceResume : undefined;
      const leaseToken =
        typeof body.leaseToken === "string" ? body.leaseToken : undefined;
      const clippings = Array.isArray(body.clippings)
        ? (body.clippings as UpsertCaClippingInput[])
        : undefined;

      const result = await stepCaIngestionJob({
        jobId: id,
        userId,
        batchSize,
        leaseDurationMs,
        nowMs,
        resume,
        forceResume,
        leaseToken,
        clippings,
      });

      metric("ca.job.step_ms", Date.now() - startedAt, { outcome: "success" });
      return NextResponse.json(result);
    });
  } catch (err) {
    metric("ca.job.step_ms", Date.now() - startedAt, { outcome: "error" });
    return errorResponse(err, 400);
  }
}
