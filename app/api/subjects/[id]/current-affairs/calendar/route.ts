import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import {
  getCaCalendarData,
  isValidCaStatus,
  isValidIsoDate,
  isValidYearMonth,
} from "@/lib/current-affairs/calendar";
import type { CaEntryStatus } from "@/types/study-studio-v6";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ scope }) => {
      const search = req.nextUrl.searchParams;
      const month = search.get("month")?.trim() || undefined;
      const rawYear = search.get("year")?.trim() || undefined;
      const dateFrom = search.get("dateFrom")?.trim() || undefined;
      const dateTo = search.get("dateTo")?.trim() || undefined;
      const publication = search.get("publication")?.trim() || undefined;
      const language = search.get("language")?.trim() || undefined;
      const theme = search.get("theme")?.trim() || undefined;
      const rawStatus = search.get("status")?.trim() || undefined;

      if (month && !isValidYearMonth(month)) {
        return NextResponse.json(
          { error: "Invalid month parameter. Expected YYYY-MM." },
          { status: 400 }
        );
      }

      let year: number | undefined;
      if (rawYear) {
        const parsed = Number(rawYear);
        if (!Number.isInteger(parsed) || parsed < 1990 || parsed > 2100) {
          return NextResponse.json(
            { error: "Invalid year parameter." },
            { status: 400 }
          );
        }
        year = parsed;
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

      const data = await getCaCalendarData(subjectId, {
        month,
        year,
        dateFrom,
        dateTo,
        publication,
        language,
        theme,
        status,
        userId: scope ?? LOCAL_GUEST_USER_ID,
      });

      return NextResponse.json(data);
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
