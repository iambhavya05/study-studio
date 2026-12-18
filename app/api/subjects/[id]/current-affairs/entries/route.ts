import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import {
  isValidCaStatus,
  isValidIsoDate,
  listCaEntries,
  listCaSources,
} from "@/lib/current-affairs/calendar";
import { ingestCurrentAffairs } from "@/lib/current-affairs/extractor";
import type { CaEntryStatus } from "@/types/study-studio-v6";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ scope }) => {
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const search = req.nextUrl.searchParams;
      const date = search.get("date")?.trim() || undefined;
      const dateFrom = search.get("dateFrom")?.trim() || undefined;
      const dateTo = search.get("dateTo")?.trim() || undefined;
      const publication = search.get("publication")?.trim() || undefined;
      const language = search.get("language")?.trim() || undefined;
      const theme = search.get("theme")?.trim() || undefined;
      const rawStatus = search.get("status")?.trim() || undefined;
      const unverifiedOnly = search.get("unverifiedOnly") === "true";
      const issueThreadId = search.get("issueThreadId")?.trim() || undefined;
      const q = search.get("q")?.trim() || undefined;

      if (date && !isValidIsoDate(date)) {
        return NextResponse.json(
          { error: "Invalid date parameter. Expected YYYY-MM-DD." },
          { status: 400 }
        );
      }
      if (dateFrom && !isValidIsoDate(dateFrom)) {
        return NextResponse.json(
          { error: "Invalid dateFrom parameter. Expected YYYY-MM-DD." },
          { status: 400 }
        );
      }
      if (dateTo && !isValidIsoDate(dateTo)) {
        return NextResponse.json(
          { error: "Invalid dateTo parameter. Expected YYYY-MM-DD." },
          { status: 400 }
        );
      }

      let status: CaEntryStatus | undefined;
      if (rawStatus) {
        if (!isValidCaStatus(rawStatus)) {
          return NextResponse.json(
            { error: "Invalid status filter." },
            { status: 400 }
          );
        }
        status = rawStatus;
      }

      const entries = await listCaEntries(subjectId, {
        date,
        dateFrom,
        dateTo,
        publication,
        language,
        theme,
        status,
        unverifiedOnly,
        issueThreadId,
        search: q,
        userId: effectiveUserId,
      });

      const allSources = await listCaSources(subjectId, effectiveUserId);
      const entrySourceIds = new Set(entries.map((e) => e.ca_source_id));
      const sources = date
        ? allSources.filter(
            (s) =>
              entrySourceIds.has(s.id) ||
              s.edition_date === date ||
              Boolean(
                s.edition_end_date &&
                  s.edition_date <= date &&
                  s.edition_end_date >= date
              )
          )
        : allSources;

      return NextResponse.json({
        entries,
        sources,
        total: entries.length,
      });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ subject, scope }) => {
      const body = (await req.json()) as {
        headline?: string;
        event_date?: string;
        publication_name?: string;
        language?: string;
        theme?: string;
        summary_markdown?: string;
      };

      const headline = body.headline?.trim();
      const summary = body.summary_markdown?.trim();
      if (!headline || !summary) {
        return NextResponse.json(
          { error: "headline and summary_markdown are required." },
          { status: 400 }
        );
      }
      if (body.event_date && !isValidIsoDate(body.event_date)) {
        return NextResponse.json(
          { error: "Invalid event_date. Expected YYYY-MM-DD." },
          { status: 400 }
        );
      }

      const formattedText = [
        `# ${headline}`,
        body.theme ? `Theme: ${body.theme.trim()}` : "",
        summary,
      ]
        .filter(Boolean)
        .join("\n\n");

      const result = await ingestCurrentAffairs({
        subjectId,
        subjectTitle: subject.title,
        domain: subject.domain_category,
        userId: scope ?? LOCAL_GUEST_USER_ID,
        sourceFormat: "text",
        coverageType: "clip",
        publicationName: body.publication_name?.trim() || "Manual Clip",
        language: body.language?.trim() || "auto",
        editionDate: body.event_date,
        text: formattedText,
        title: headline,
        useAi: false,
      });

      return NextResponse.json(
        { entry: result.entries[0] ?? null, entries: result.entries },
        { status: 201 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
