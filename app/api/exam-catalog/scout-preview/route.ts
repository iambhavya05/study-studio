import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { scoutExamBlueprintBundle } from "@/lib/agents/official-exam-scout";

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const rawBody = (await req.json().catch(() => null)) as {
        examName?: unknown;
        catalogSlug?: unknown;
        officialUrls?: unknown;
        brochureText?: unknown;
        forceRefresh?: unknown;
        useAi?: unknown;
        nowDate?: unknown;
      } | null;

      if (!rawBody || typeof rawBody !== "object") {
        return NextResponse.json(
          { error: "Invalid JSON request body." },
          { status: 400 }
        );
      }

      const examName =
        typeof rawBody.examName === "string" ? rawBody.examName.trim() : "";
      const catalogSlug =
        typeof rawBody.catalogSlug === "string" && rawBody.catalogSlug.trim()
          ? rawBody.catalogSlug.trim()
          : null;

      if (!examName && !catalogSlug) {
        return NextResponse.json(
          { error: "examName or catalogSlug is required." },
          { status: 400 }
        );
      }

      let officialUrls: string[] | undefined;
      if (Array.isArray(rawBody.officialUrls)) {
        officialUrls = rawBody.officialUrls
          .filter((u): u is string => typeof u === "string")
          .map((u) => u.trim())
          .filter(Boolean);
      } else if (typeof rawBody.officialUrls === "string") {
        officialUrls = rawBody.officialUrls
          .split(/[\s,]+/)
          .map((u) => u.trim())
          .filter(Boolean);
      }

      const brochureText =
        typeof rawBody.brochureText === "string"
          ? rawBody.brochureText
          : undefined;
      const forceRefresh = rawBody.forceRefresh === true;
      const useAi =
        typeof rawBody.useAi === "boolean" ? rawBody.useAi : undefined;
      const nowDate =
        typeof rawBody.nowDate === "string" ? rawBody.nowDate : undefined;

      const bundle = await scoutExamBlueprintBundle({
        examName,
        catalogSlug,
        officialUrls,
        brochureText,
        forceRefresh,
        useAi,
        nowDate,
      });

      return NextResponse.json({ bundle });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
