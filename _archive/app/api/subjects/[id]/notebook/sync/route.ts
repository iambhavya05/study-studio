import { NextRequest, NextResponse } from "next/server";
import { getSetting } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import {
  countSyncableSubjectItems,
  DEFAULT_NOTEBOOK_ADAPTER,
  getNotebookLink,
  getNotebookSyncSummary,
  NotebookApiError,
  refreshNotebookSourceStatuses,
  syncSubjectSourcesToNotebook,
  toNotebookHttpStatus,
} from "@/lib/notebook-api";

function extractBearerToken(req: NextRequest, bodyToken?: string): string {
  const authHeader = req.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (match?.[1]?.trim()) return match[1].trim();
  return (bodyToken || "").trim();
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  let subjectId = "";
  try {
    const params = await context.params;
    subjectId = params.id;
    return await withSubjectAccess(req, subjectId, async () => {

    let body: {
      projectId?: string;
      accessToken?: string;
      action?: "sync" | "refresh";
      forceResync?: boolean;
    } = {};
    try {
      body = (await req.json()) as typeof body;
    } catch {
      body = {};
    }

    const link = getNotebookLink(subjectId);
    if (!link) {
      return NextResponse.json(
        {
          error:
            "No Google Notebook is linked to this subject yet. Create or link a notebook first.",
          code: "NOTEBOOK_NOT_LINKED",
        },
        { status: 400 }
      );
    }

    const projectId = (
      body.projectId ||
      getSetting("google_cloud_project_id") ||
      ""
    ).trim();
    const accessToken = extractBearerToken(req, body.accessToken);

    if (body.action === "refresh") {
      const refreshed = await refreshNotebookSourceStatuses({
        subjectId,
        accessToken,
        projectId,
      });
      return NextResponse.json({
        ...refreshed,
        capabilities: DEFAULT_NOTEBOOK_ADAPTER.capabilities,
        syncableCount: countSyncableSubjectItems(subjectId),
      });
    }

    const synced = await syncSubjectSourcesToNotebook({
      subjectId,
      accessToken,
      projectId,
      forceResync: Boolean(body.forceResync),
    });
    return NextResponse.json({
      ...synced,
      capabilities: DEFAULT_NOTEBOOK_ADAPTER.capabilities,
      syncableCount: countSyncableSubjectItems(subjectId),
    });
    });
  } catch (err) {
    if (err instanceof NotebookApiError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          ...(err.details ? { details: err.details } : {}),
          ...(subjectId
            ? {
                ...getNotebookSyncSummary(subjectId),
                capabilities: DEFAULT_NOTEBOOK_ADAPTER.capabilities,
                syncableCount: countSyncableSubjectItems(subjectId),
              }
            : {}),
        },
        { status: toNotebookHttpStatus(err) }
      );
    }
    return errorResponse(err, 500);
  }
}
