import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import {
  getExamCatalogEntryBySlug,
  searchExamCatalog,
  toExamCatalogSearchResult,
} from "@/lib/exam/catalog";

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, () => {
      const q = req.nextUrl.searchParams.get("q") ?? "";
      const slug = req.nextUrl.searchParams.get("slug")?.trim() ?? "";
      const rawLimit = Number(req.nextUrl.searchParams.get("limit") ?? 15);
      const limit = Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(50, Math.floor(rawLimit)))
        : 15;

      if (slug) {
        const entry = getExamCatalogEntryBySlug(slug);
        const results = q.trim()
          ? searchExamCatalog(q, limit)
          : entry
            ? [toExamCatalogSearchResult(entry, 1000, null)]
            : [];
        return NextResponse.json({ entry, results });
      }

      const results = searchExamCatalog(q, limit);
      return NextResponse.json({ entry: null, results });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
