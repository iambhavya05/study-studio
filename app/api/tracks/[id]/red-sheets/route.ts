import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import {
  compileTrackRedSheet,
  getRedSheetById,
  listTrackRedSheets,
  RedSheetCompilerError,
} from "@/lib/exam/red-sheet-compiler";
import type { AudioRevisionLanguage } from "@/types/study-studio-v6-7";

function toSafeFilename(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "red-sheet";
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const format = req.nextUrl.searchParams.get("format")?.trim().toLowerCase();
      const sheetId = req.nextUrl.searchParams.get("sheetId")?.trim();

      if (format === "markdown" || format === "anki") {
        const sheet = sheetId
          ? await getRedSheetById(sheetId)
          : (await listTrackRedSheets(id))[0] ?? null;
        if (!sheet || sheet.track_id !== id) {
          throw new RedSheetCompilerError(
            "Red Sheet not found on this track.",
            404,
            "RED_SHEET_NOT_FOUND"
          );
        }

        const slug = toSafeFilename(sheet.title);
        if (format === "markdown") {
          return new NextResponse(sheet.markdown_content, {
            status: 200,
            headers: {
              "Content-Type": "text/markdown; charset=utf-8",
              "Content-Disposition": `attachment; filename="${slug}.md"`,
            },
          });
        }

        return new NextResponse(sheet.anki_csv || "Front,Back,Tags\r\n", {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${slug}-anki.csv"`,
          },
        });
      }

      const redSheets = await listTrackRedSheets(id);
      return NextResponse.json({ redSheets });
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
        syllabusNodeId?: string | null;
        syllabus_node_id?: string | null;
        title?: string;
        audioLanguage?: AudioRevisionLanguage;
        audio_language?: AudioRevisionLanguage;
        useAi?: boolean;
        use_ai?: boolean;
      };

      const redSheet = await compileTrackRedSheet({
        trackId: id,
        syllabusNodeId:
          body.syllabusNodeId !== undefined
            ? body.syllabusNodeId
            : body.syllabus_node_id,
        title: body.title,
        audioLanguage: body.audioLanguage ?? body.audio_language,
        useAi: body.useAi !== undefined ? body.useAi : body.use_ai,
      });

      return NextResponse.json({ redSheet }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
