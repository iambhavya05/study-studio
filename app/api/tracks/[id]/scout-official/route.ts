import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import {
  listTrackNoticeDiffs,
  runOfficialExamScout,
  scoutExamBlueprintBundle,
} from "@/lib/agents/official-exam-scout";
import type { NoticeDiffStatus } from "@/types/study-studio-v6-5";

const VALID_STATUSES = new Set<NoticeDiffStatus>([
  "pending",
  "applied",
  "dismissed",
]);

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async ({ track }) => {
      const rawStatus = req.nextUrl.searchParams.get("status")?.trim();
      const statusFilter =
        rawStatus && VALID_STATUSES.has(rawStatus as NoticeDiffStatus)
          ? (rawStatus as NoticeDiffStatus)
          : undefined;
      const diffs = await listTrackNoticeDiffs(track.id, statusFilter);
      const pendingCount = statusFilter
        ? statusFilter === "pending"
          ? diffs.length
          : (await listTrackNoticeDiffs(track.id, "pending")).length
        : diffs.filter((d) => d.status === "pending").length;
      return NextResponse.json({
        trackId: track.id,
        diffs,
        pendingCount,
      });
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
    return await withTrackAccess(req, id, async ({ track }) => {
      const rawBody = (await req.json().catch(() => ({}))) as {
        officialUrls?: unknown;
        brochureText?: unknown;
        useAi?: unknown;
        dryRun?: unknown;
        includeBundle?: unknown;
        forceRefresh?: unknown;
      };

      const officialUrls = Array.isArray(rawBody.officialUrls)
        ? rawBody.officialUrls.filter(
            (u): u is string => typeof u === "string" && u.trim().length > 0
          )
        : undefined;
      const brochureText =
        typeof rawBody.brochureText === "string"
          ? rawBody.brochureText
          : undefined;
      const useAi =
        typeof rawBody.useAi === "boolean" ? rawBody.useAi : undefined;
      const dryRun =
        typeof rawBody.dryRun === "boolean" ? rawBody.dryRun : false;
      const includeBundle = rawBody.includeBundle === true;
      const forceRefresh = rawBody.forceRefresh === true;

      const scoutResult = await runOfficialExamScout({
        trackId: track.id,
        officialUrls,
        brochureText,
        useAi,
        dryRun,
      });

      const pendingDiffs = await listTrackNoticeDiffs(track.id, "pending");

      if (includeBundle) {
        let catalogSlug: string | null = null;
        try {
          const cfg = JSON.parse(track.config_json || "{}") as Record<
            string,
            unknown
          >;
          const candidate =
            cfg.exam_catalog_slug ?? cfg.catalogSlug ?? cfg.catalog_slug;
          if (typeof candidate === "string" && candidate.trim()) {
            catalogSlug = candidate.trim();
          }
        } catch {
          catalogSlug = null;
        }

        const bundle = await scoutExamBlueprintBundle({
          examName: track.title,
          catalogSlug,
          officialUrls,
          brochureText,
          forceRefresh,
          useAi,
        });

        return NextResponse.json({
          ...scoutResult,
          pendingDiffs,
          bundle,
        });
      }

      return NextResponse.json({
        ...scoutResult,
        pendingDiffs,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
