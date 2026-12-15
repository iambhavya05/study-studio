import { NextRequest, NextResponse, connection } from "next/server";
import { getSetting } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import {
  countSyncableSubjectItems,
  createNotebook,
  DEFAULT_NOTEBOOK_ADAPTER,
  getNotebook,
  getNotebookSyncSummary,
  listNotebooks,
  NotebookApiError,
  saveNotebookLink,
  toNotebookHttpStatus,
  unlinkNotebook,
} from "@/lib/notebook-api";

function extractBearerToken(req: NextRequest, bodyToken?: string): string {
  const authHeader = req.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (match?.[1]?.trim()) return match[1].trim();
  return (bodyToken || "").trim();
}

function handleNotebookError(err: unknown) {
  if (err instanceof NotebookApiError) {
    return NextResponse.json(
      {
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {}),
      },
      { status: toNotebookHttpStatus(err) }
    );
  }
  return errorResponse(err, 500);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async () => {
      const summary = getNotebookSyncSummary(subjectId);
      const syncableCount = countSyncableSubjectItems(subjectId);
      const listRemote = req.nextUrl.searchParams.get("listRemote") === "1";

      if (listRemote) {
        const accessToken = extractBearerToken(req);
        if (accessToken) {
          const projectId = (
            req.nextUrl.searchParams.get("projectId") ||
            getSetting("google_cloud_project_id") ||
            ""
          ).trim();
          const remote = await listNotebooks({ accessToken, projectId });
          return NextResponse.json({
            ...summary,
            capabilities: DEFAULT_NOTEBOOK_ADAPTER.capabilities,
            syncableCount,
            remoteNotebooks: remote.notebooks,
          });
        }
        return NextResponse.json(
          {
            error:
              "Missing Google OAuth access token. Please sign in with Google Workspace first.",
            code: "AUTH_EXPIRED",
          },
          { status: 401 }
        );
      }

      return NextResponse.json({
        ...summary,
        capabilities: DEFAULT_NOTEBOOK_ADAPTER.capabilities,
        syncableCount,
      });
    });
  } catch (err) {
    return handleNotebookError(err);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ subject }) => {

    const body = (await req.json()) as {
      action?: "create" | "link";
      title?: string;
      notebookName?: string;
      projectId?: string;
      accessToken?: string;
    };

    const projectId = (
      body.projectId ||
      getSetting("google_cloud_project_id") ||
      ""
    ).trim();
    const accessToken = extractBearerToken(req, body.accessToken);

    if (body.action === "create") {
      const title =
        (body.title || subject.title || "Study Studio Notebook").trim();
      const created = await createNotebook({ accessToken, projectId, title });
      saveNotebookLink({
        subjectId,
        notebookName: created.name,
        notebookId: created.notebookId,
        notebookTitle: created.title || title,
        googleProjectId: projectId,
        syncStatus: "linked",
      });
      return NextResponse.json(
        {
          ...getNotebookSyncSummary(subjectId),
          capabilities: DEFAULT_NOTEBOOK_ADAPTER.capabilities,
          syncableCount: countSyncableSubjectItems(subjectId),
        },
        { status: 201 }
      );
    }

    if (body.action === "link") {
      const targetName = (body.notebookName || "").trim();
      if (!targetName) {
        return NextResponse.json(
          { error: "notebookName is required when linking an existing notebook." },
          { status: 400 }
        );
      }
      const remote = await getNotebook({
        accessToken,
        projectId,
        notebookName: targetName,
      });
      saveNotebookLink({
        subjectId,
        notebookName: remote.name,
        notebookId: remote.notebookId,
        notebookTitle:
          remote.title || body.title?.trim() || remote.notebookId,
        googleProjectId: projectId,
        syncStatus: "linked",
      });
      return NextResponse.json({
        ...getNotebookSyncSummary(subjectId),
        capabilities: DEFAULT_NOTEBOOK_ADAPTER.capabilities,
        syncableCount: countSyncableSubjectItems(subjectId),
      });
    }

    return NextResponse.json(
      { error: "Invalid action. Expected 'create' or 'link'." },
      { status: 400 }
    );
    });
  } catch (err) {
    return handleNotebookError(err);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, () => {
      unlinkNotebook(subjectId);
      return NextResponse.json({
        ok: true,
        ...getNotebookSyncSummary(subjectId),
        capabilities: DEFAULT_NOTEBOOK_ADAPTER.capabilities,
        syncableCount: countSyncableSubjectItems(subjectId),
      });
    });
  } catch (err) {
    return handleNotebookError(err);
  }
}
