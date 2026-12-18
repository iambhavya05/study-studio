import fs from "node:fs";
import path from "node:path";
import { connection, NextRequest, NextResponse } from "next/server";
import { UPLOAD_DIR } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { assertAssetSegmentOwnership, withUserScope } from "@/lib/auth/guards";

const MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  try {
    await connection();
    const { path: segments } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertAssetSegmentOwnership(segments, scope);

      const rel = segments.join("/");
      const root = path.resolve(UPLOAD_DIR);
      const abs = path.resolve(root, rel);

      if (!abs.startsWith(root + path.sep)) {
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
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      };
      if (contentType === "application/octet-stream") {
        headers["Content-Disposition"] = "attachment";
      }

      return new NextResponse(bytes, {
        status: 200,
        headers,
      });
    });
  } catch (err) {
    return errorResponse(err, 404);
  }
}
