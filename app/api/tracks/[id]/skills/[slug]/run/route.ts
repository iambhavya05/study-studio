import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import {
  isCoachingSkillSlug,
  listCoachingSkillRuns,
  loadCoachingSkillManifest,
  runCoachingSkill,
} from "@/lib/agents/skill-runtime";
import { COACHING_SKILL_SLUGS } from "@/types/study-studio-v6-7";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string; slug: string }> }
) {
  try {
    await connection();
    const { id, slug } = await context.params;
    if (!isCoachingSkillSlug(slug)) {
      return NextResponse.json(
        {
          error: `Invalid coaching skill slug "${slug}". Expected one of: ${COACHING_SKILL_SLUGS.join(", ")}.`,
          code: "INVALID_SKILL_SLUG",
        },
        { status: 400 }
      );
    }

    return await withTrackAccess(req, id, async ({ track }) => {
      const scopeAll = req.nextUrl.searchParams.get("scope") === "all";
      const rawLimit = req.nextUrl.searchParams.get("limit");
      const parsedLimit = rawLimit ? Number(rawLimit) : undefined;
      const limit =
        parsedLimit !== undefined && Number.isFinite(parsedLimit)
          ? parsedLimit
          : undefined;

      const data = await listCoachingSkillRuns(track.id, {
        ...(scopeAll ? {} : { slug }),
        limit,
      });
      const manifest = loadCoachingSkillManifest(slug);
      const latestRun = data.latestBySlug[slug] ?? null;

      return NextResponse.json({
        slug,
        manifest,
        latestRun,
        manifests: data.manifests,
        latestBySlug: data.latestBySlug,
        recentRuns: data.recentRuns,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string; slug: string }> }
) {
  try {
    const { id, slug } = await context.params;
    if (!isCoachingSkillSlug(slug)) {
      return NextResponse.json(
        {
          error: `Invalid coaching skill slug "${slug}". Expected one of: ${COACHING_SKILL_SLUGS.join(", ")}.`,
          code: "INVALID_SKILL_SLUG",
        },
        { status: 400 }
      );
    }

    return await withTrackAccess(req, id, async ({ track }) => {
      const rawBody = (await req.json().catch(() => ({}))) as {
        triggerEvent?: unknown;
        useAi?: unknown;
        contextOverrides?: unknown;
      };

      const triggerEvent =
        typeof rawBody.triggerEvent === "string" &&
        rawBody.triggerEvent.trim().length > 0
          ? rawBody.triggerEvent.trim()
          : undefined;

      const useAi =
        typeof rawBody.useAi === "boolean" ? rawBody.useAi : undefined;

      let contextOverrides: Record<string, unknown> | undefined;
      if (
        rawBody.contextOverrides !== undefined &&
        rawBody.contextOverrides !== null
      ) {
        if (
          typeof rawBody.contextOverrides !== "object" ||
          Array.isArray(rawBody.contextOverrides)
        ) {
          return NextResponse.json(
            { error: "contextOverrides must be a plain JSON object." },
            { status: 400 }
          );
        }
        contextOverrides = rawBody.contextOverrides as Record<string, unknown>;
      }

      const result = await runCoachingSkill({
        trackId: track.id,
        slug,
        triggerEvent,
        useAi,
        contextOverrides,
      });

      return NextResponse.json(
        {
          run: result,
          output: result.output,
        },
        { status: 201 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
