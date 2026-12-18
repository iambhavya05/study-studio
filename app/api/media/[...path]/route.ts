import fs from "node:fs";
import path from "node:path";
import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertAssetSegmentOwnership, withUserScope } from "@/lib/auth/guards";
import { resolveSafeMediaPath } from "@/lib/media/store";

const MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  try {
    await connection();
    const { path: segments } = await context.params;
    if (!Array.isArray(segments) || segments.length === 0) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    return await withUserScope(req, async ({ scope }) => {
      await assertAssetSegmentOwnership(segments, scope);

      const rel = segments.join("/");
      const abs = resolveSafeMediaPath(rel);
      if (!abs) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(abs);
      } catch {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      if (!stat.isFile()) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }

      const ext = path.extname(abs).toLowerCase();
      const contentType = MIME_MAP[ext] || "application/octet-stream";
      const bytes = await fs.promises.readFile(abs);
      const headers: Record<string, string> = {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      };
      if (ext === ".svg") {
        headers["Content-Security-Policy"] = "sandbox";
      } else if (contentType === "application/octet-stream") {
        headers["Content-Disposition"] = "attachment";
      }

      return new NextResponse(new Uint8Array(bytes), {
        status: 200,
        headers,
      });
    });
  } catch (err) {
    return errorResponse(err, 404);
  }
}
