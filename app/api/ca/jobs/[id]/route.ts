import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import {
  CaJobStoreError,
  getCaIngestionJob,
  listCaClippings,
  reconcileExpiredJobLease,
} from "@/lib/current-affairs/epaper-store";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";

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
    return await withUserScope(req, async ({ scope }) => {
      const userId = scope ?? LOCAL_GUEST_USER_ID;
      await reconcileExpiredJobLease(id);
      const job = await getCaIngestionJob(id, userId);
      if (!job) {
        throw new CaJobStoreError(
          "E-Paper ingestion job not found.",
          404,
          "NOT_FOUND"
        );
      }
      const clippings = await listCaClippings(id, userId);
      return NextResponse.json({
        job,
        pageMap: job.page_map,
        clippings,
      });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
