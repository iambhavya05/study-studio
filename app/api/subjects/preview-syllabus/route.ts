import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { isValidDomain } from "@/lib/domains";
import { parseSyllabusText } from "@/lib/syllabus-parser";

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const body = (await req.json()) as {
        syllabus_text?: string;
        title?: string;
        objective?: string;
        domain_category?: string;
        use_ai?: boolean;
      };

      const syllabusText =
        typeof body.syllabus_text === "string" ? body.syllabus_text.trim() : "";
      if (!syllabusText) {
        return NextResponse.json(
          { error: "Paste or upload syllabus text first to preview breakdown." },
          { status: 400 }
        );
      }

      const blueprint = await parseSyllabusText(syllabusText, {
        subjectTitle: body.title,
        subjectObjective: body.objective,
        domain: isValidDomain(body.domain_category)
          ? body.domain_category
          : undefined,
        useAi: body.use_ai === true,
      });

      return NextResponse.json({ blueprint });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
