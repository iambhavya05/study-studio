import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  deleteSubject,
  getSubject,
  listAnomaliesBySubject,
  listChunksBySubject,
  listNotesBySubject,
  listSourcesBySubject,
  LOCAL_GUEST_USER_ID,
  updateSubject,
} from "@/lib/db";
import { listMaterialsBySubject } from "@/lib/materials/store";
import { listHighlights } from "@/lib/highlights/store";
import {
  listVideoBookmarksBySubject,
  listVideoWatchStatesBySubject,
} from "@/lib/youtube-store";
import {
  listObjectivesWithMetrics,
  seedObjectivesFromSyllabus,
} from "@/lib/objectives-store";
import { listLinkedTracksForSubject } from "@/lib/tracks/queries";
import { isValidDomain } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import { parseSyllabusText } from "@/lib/syllabus-parser";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async ({ subject, scope }) => {
      const [
        sources,
        chunks,
        anomalies,
        notes,
        materials,
        highlights,
        videoStates,
        videoBookmarks,
        objectives,
        linkedTracks,
      ] = await Promise.all([
        listSourcesBySubject(id),
        listChunksBySubject(id),
        listAnomaliesBySubject(id),
        listNotesBySubject(id),
        listMaterialsBySubject(id),
        listHighlights({ subjectId: id }),
        listVideoWatchStatesBySubject(id),
        listVideoBookmarksBySubject(id),
        listObjectivesWithMetrics(id),
        listLinkedTracksForSubject(id, scope ?? LOCAL_GUEST_USER_ID),
      ]);
      return NextResponse.json({
        subject,
        sources,
        chunks,
        anomalies,
        notes,
        materials,
        highlights,
        videoStates,
        videoBookmarks,
        objectives,
        linkedTracks,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async ({ subject, scope }) => {
      const body = (await req.json()) as {
        title?: string;
        objective?: string;
        domain_category?: string;
        syllabus_text?: string | null;
        autoBreakdownSyllabus?: boolean;
        replaceExistingObjectives?: boolean;
        useAi?: boolean;
        active_chunk_id?: string | null;
        active_objective_id?: string | null;
      };

      if (
        body.domain_category !== undefined &&
        !isValidDomain(body.domain_category)
      ) {
        return NextResponse.json(
          { error: "Invalid domain category." },
          { status: 400 }
        );
      }

      let nextSyllabusMetaJson: string | null | undefined = undefined;
      let parsedBlueprint = null;
      if (body.syllabus_text !== undefined) {
        const trimmedSyllabus =
          typeof body.syllabus_text === "string"
            ? body.syllabus_text.trim()
            : "";
        if (!trimmedSyllabus) {
          nextSyllabusMetaJson = null;
        } else {
          parsedBlueprint = await parseSyllabusText(trimmedSyllabus, {
            subjectTitle: body.title ?? subject.title,
            subjectObjective: body.objective ?? subject.objective,
            domain: isValidDomain(body.domain_category)
              ? body.domain_category
              : subject.domain_category,
            useAi: body.useAi === true,
          });
          nextSyllabusMetaJson = JSON.stringify(parsedBlueprint);
        }
      }

      const updated = await updateSubject(id, {
        title: body.title,
        objective: body.objective,
        domain_category: body.domain_category,
        syllabus_text: body.syllabus_text,
        ...(nextSyllabusMetaJson !== undefined
          ? { syllabus_meta_json: nextSyllabusMetaJson }
          : {}),
        active_chunk_id: body.active_chunk_id,
        active_objective_id: body.active_objective_id,
      });
      if (!updated) {
        return NextResponse.json({ error: "Subject not found." }, { status: 404 });
      }

      if (
        parsedBlueprint &&
        parsedBlueprint.parts.length > 0 &&
        body.autoBreakdownSyllabus === true
      ) {
        await seedObjectivesFromSyllabus(id, parsedBlueprint, {
          replaceExisting: body.replaceExistingObjectives === true,
        });
      }

      const freshSubject = (await getSubject(id, scope)) ?? updated;
      return NextResponse.json({
        subject: freshSubject,
        objectives: await listObjectivesWithMetrics(id),
        syllabusBlueprint: parsedBlueprint,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async () => {
      const ok = await deleteSubject(id);
      if (!ok) {
        return NextResponse.json({ error: "Subject not found." }, { status: 404 });
      }
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
