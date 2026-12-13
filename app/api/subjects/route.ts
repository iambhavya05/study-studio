import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { createSubject, listSubjects } from "@/lib/db";
import { isValidDomain } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";

export async function GET() {
  await connection();
  return NextResponse.json({ subjects: listSubjects() });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      title?: string;
      objective?: string;
      domain_category?: string;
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

    const subject = createSubject({
      title: body.title,
      objective: body.objective,
      domain_category: body.domain_category,
    });
    return NextResponse.json({ subject }, { status: 201 });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
