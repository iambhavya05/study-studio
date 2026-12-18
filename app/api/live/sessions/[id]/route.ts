import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  getLiveSessionWithTurns,
  getSubject,
  listChunksBySubject,
  updateLiveSession,
} from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";
import { assertLiveSessionOwnership, withUserScope } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertLiveSessionOwnership(id, scope);
      const data = await getLiveSessionWithTurns(id);
      if (!data) {
        return NextResponse.json(
          { error: "Live session not found." },
          { status: 404 }
        );
      }

      const subject = await getSubject(data.session.subject_id, scope);
  let systemPrompt = "";
  if (subject) {
    const allChunks = await listChunksBySubject(subject.id);
    const grounded = allChunks.filter((c) =>
      data.session.syllabus_chunk_ids.includes(c.id)
    );
    systemPrompt = aiProvider.buildLiveSessionSystemPrompt({
      sessionType: data.session.session_type,
      simulationRole: data.session.simulation_role,
      subjectTitle: subject.title,
      subjectObjective: subject.objective,
      domain: subject.domain_category,
      languageMode: data.session.language_mode,
      difficulty: data.session.difficulty,
      bloomLevels: data.session.bloom_levels,
      chunks: grounded,
      plannedDurationSec: data.session.planned_duration_sec,
    });
  }

      return NextResponse.json({ ...data, systemPrompt });
    });
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertLiveSessionOwnership(id, scope);
      const body = (await req.json()) as {
      actual_duration_sec?: number;
      drive_file_id?: string | null;
      drive_web_view_link?: string | null;
      local_fallback_filename?: string | null;
    };

    if (
      body.actual_duration_sec !== undefined &&
      (typeof body.actual_duration_sec !== "number" ||
        !Number.isFinite(body.actual_duration_sec) ||
        body.actual_duration_sec < 0)
    ) {
      return NextResponse.json(
        { error: "actual_duration_sec must be a finite non-negative number." },
        { status: 400 }
      );
    }

    let sanitizedDriveLink = body.drive_web_view_link;
    if (
      body.drive_web_view_link !== undefined &&
      body.drive_web_view_link !== null
    ) {
      if (typeof body.drive_web_view_link !== "string") {
        return NextResponse.json(
          { error: "drive_web_view_link must be a string or null." },
          { status: 400 }
        );
      }
      const trimmed = body.drive_web_view_link.trim();
      if (!trimmed) {
        sanitizedDriveLink = null;
      } else {
        let parsed: URL;
        try {
          parsed = new URL(trimmed);
        } catch {
          return NextResponse.json(
            { error: "drive_web_view_link must be a valid https:// URL." },
            { status: 400 }
          );
        }
        if (parsed.protocol !== "https:") {
          return NextResponse.json(
            { error: "drive_web_view_link must use the https:// scheme." },
            { status: 400 }
          );
        }
        sanitizedDriveLink = parsed.toString();
      }
    }

    const updated = await updateLiveSession(id, {
      actual_duration_sec: body.actual_duration_sec,
      drive_file_id: body.drive_file_id,
      drive_web_view_link: sanitizedDriveLink,
      local_fallback_filename: body.local_fallback_filename,
    });
    if (!updated) {
      return NextResponse.json(
        { error: "Live session not found." },
        { status: 404 }
      );
    }
    return NextResponse.json({ session: updated });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
