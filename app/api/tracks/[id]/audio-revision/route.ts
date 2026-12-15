import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import { generateWeakNodeAudioRevision } from "@/lib/exam/audio-revision";
import type { AudioRevisionLanguage } from "@/types/study-studio-v6-7";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const body = (await req.json().catch(() => ({}))) as {
        redSheetId?: string | null;
        red_sheet_id?: string | null;
        language?: AudioRevisionLanguage;
        maxMinutes?: number;
        max_minutes?: number;
        useAi?: boolean;
        use_ai?: boolean;
      };

      const audioScript = await generateWeakNodeAudioRevision({
        trackId: id,
        redSheetId:
          body.redSheetId !== undefined ? body.redSheetId : body.red_sheet_id,
        language: body.language,
        maxMinutes:
          body.maxMinutes !== undefined ? body.maxMinutes : body.max_minutes,
        useAi: body.useAi !== undefined ? body.useAi : body.use_ai,
      });

      return NextResponse.json({ audioScript }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
