import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { ReconsentRequiredError } from "@/lib/auth/google-tokens";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import {
  DRIVE_RECONNECT_URL,
  DriveFileUnavailableError,
  StorageError,
  streamStoredPdfFile,
} from "@/lib/storage";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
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

    const { id } = await context.params;
    const fileId = (id || "").trim();
    if (!fileId) {
      return NextResponse.json(
        { error: "File id is required.", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    return await withUserScope(req, async ({ scope }) => {
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const { response } = await streamStoredPdfFile({
        id: fileId,
        requesterUserId: effectiveUserId,
        rangeHeader: req.headers.get("range"),
      });

      return new NextResponse(response.stream, {
        status: response.status,
        headers: response.headers,
      });
    });
  } catch (err) {
    if (err instanceof ReconsentRequiredError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          reconnectUrl: DRIVE_RECONNECT_URL,
        },
        { status: 401 }
      );
    }
    if (err instanceof DriveFileUnavailableError) {
      return NextResponse.json(
        {
          error: err.message,
          code: "DRIVE_FILE_UNAVAILABLE",
          reason: err.reason,
          reconnectUrl: DRIVE_RECONNECT_URL,
        },
        { status: err.status }
      );
    }
    if (err instanceof StorageError) {
      const headers: Record<string, string> = {};
      if (err.status === 416 && err.contentRange) {
        headers["Content-Range"] = err.contentRange;
      }
      const body: Record<string, unknown> = {
        error: err.message,
        code: err.code,
      };
      if (err.reconnectUrl) {
        body.reconnectUrl = err.reconnectUrl;
      }
      return NextResponse.json(body, { status: err.status, headers });
    }
    return errorResponse(err, 500);
  }
}
