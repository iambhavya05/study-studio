import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { createSubject, getSubject, listSubjects } from "@/lib/db";
import { isValidDomain } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { seedObjectivesFromSyllabus } from "@/lib/objectives-store";
import { parseSyllabusText } from "@/lib/syllabus-parser";

export async function GET(req: NextRequest) {
  try {
    try {
      await connection();
    } catch (err) {
      if (
        !(err instanceof Error && err.message.includes("outside a request scope"))
      ) {
        throw err;
      }
    }
    return await withUserScope(req, async ({ scope }) =>
      NextResponse.json({ subjects: await listSubjects(scope) })
    );
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
      const body = (await req.json()) as {
        title?: string;
        objective?: string;
        domain_category?: string;
        syllabus_text?: string;
        autoBreakdownSyllabus?: boolean;
        useAi?: boolean;
      };

      if (!body.title?.trim()) {
        return NextResponse.json(
          { error: "Subject title is required." },
          { status: 400 }
        );
      }
      if (!body.objective?.trim()) {
        return NextResponse.json(
          { error: "Concrete study objective is required." },
          { status: 400 }
        );
      }
      if (!isValidDomain(body.domain_category)) {
        return NextResponse.json(
          { error: "Please choose one of the 7 valid study domains." },
          { status: 400 }
        );
      }

      const rawSyllabus =
        typeof body.syllabus_text === "string" ? body.syllabus_text.trim() : "";

      const blueprint = rawSyllabus
        ? await parseSyllabusText(rawSyllabus, {
            subjectTitle: body.title.trim(),
            subjectObjective: body.objective.trim(),
            domain: body.domain_category,
            useAi: body.useAi === true,
          })
        : null;

      const subject = await createSubject({
        title: body.title,
        objective: body.objective,
        domain_category: body.domain_category,
        syllabus_text: rawSyllabus || null,
        syllabus_meta_json: blueprint ? JSON.stringify(blueprint) : null,
        user_id: scope,
      });

      let objectivesCount = 0;
      if (
        blueprint &&
        blueprint.parts.length > 0 &&
        body.autoBreakdownSyllabus !== false
      ) {
        const created = await seedObjectivesFromSyllabus(subject.id, blueprint, {
          replaceExisting: true,
        });
        objectivesCount = created.length;
      }

      const freshSubject = (await getSubject(subject.id, scope)) ?? subject;
      return NextResponse.json(
        {
          subject: freshSubject,
          syllabusBlueprint: blueprint,
          objectivesCount,
        },
        { status: 201 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
