import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  getDbUserScope,
  requireUser,
  UnauthorizedError,
} from "@/lib/auth/session";
import { listSubjects } from "@/lib/db";
import { isValidDomain } from "@/lib/domains";
import {
  commitBulkLinks,
  type BulkLinkCommitDecision,
} from "@/lib/ingestion/bulk-router";

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req);

    let body: { decisions?: unknown };
    try {
      body = (await req.json()) as { decisions?: unknown };
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    if (!Array.isArray(body.decisions) || body.decisions.length === 0) {
      return NextResponse.json(
        { error: "decisions must be a non-empty array." },
        { status: 400 }
      );
    }

    const decisions: BulkLinkCommitDecision[] = [];
    for (const raw of body.decisions) {
      if (!raw || typeof raw !== "object") {
        return NextResponse.json(
          { error: "Each decision must be an object." },
          { status: 400 }
        );
      }
      const entry = raw as Record<string, unknown>;
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      const action = entry.action;
      if (!id || (action !== "ingest" && action !== "dismiss")) {
        return NextResponse.json(
          {
            error:
              "Each decision requires a valid id and action ('ingest' or 'dismiss').",
          },
          { status: 400 }
        );
      }

      decisions.push({
        id,
        action,
        subjectId:
          typeof entry.subjectId === "string" ? entry.subjectId.trim() : null,
        objectiveId:
          typeof entry.objectiveId === "string"
            ? entry.objectiveId.trim()
            : null,
        createSubjectTitle:
          typeof entry.createSubjectTitle === "string"
            ? entry.createSubjectTitle.trim()
            : null,
        domainCategory: isValidDomain(entry.domainCategory)
          ? entry.domainCategory
          : null,
      });
    }

    const outcome = await commitBulkLinks({
      userId: user.id,
      decisions,
    });

    return NextResponse.json({
      results: outcome.results,
      items: outcome.items,
      createdSubjects: outcome.createdSubjects,
      subjects: await listSubjects(getDbUserScope(user.id)),
    });
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 401 }
      );
    }
    return errorResponse(err, 500);
  }
}
