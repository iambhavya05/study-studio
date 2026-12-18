import fs from "node:fs";
import path from "node:path";
import { connection, NextRequest, NextResponse } from "next/server";
import { AUDIO_DIR } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { assertAudioFileOwnership, withUserScope } from "@/lib/auth/guards";

function rangeNotSatisfiable(total: number): NextResponse {
  return new NextResponse(null, {
    status: 416,
    headers: {
      "Content-Range": `bytes */${total}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  try {
    await connection();
    const { filename } = await context.params;
    const safeName = path.basename(filename);
    return await withUserScope(req, async ({ scope }) => {
      await assertAudioFileOwnership(safeName, scope);
      const root = path.resolve(AUDIO_DIR);
      const abs = path.resolve(root, safeName);

  if (!abs.startsWith(root + path.sep)) {
    return NextResponse.json({ error: "Audio not found." }, { status: 404 });
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(abs);
  } catch {
    return NextResponse.json({ error: "Audio not found." }, { status: 404 });
  }
  if (!stat.isFile()) {
    return NextResponse.json({ error: "Audio not found." }, { status: 404 });
  }

  const total = stat.size;
  const range = req.headers.get("range");

  if (range) {
    if (total <= 0) {
      return rangeNotSatisfiable(total);
    }

    const match = range.trim().match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (match[1] === "" && match[2] === "")) {
      return rangeNotSatisfiable(total);
    }

    let start: number;
    let end: number;
    if (match[1] === "") {
      const suffixLen = Number(match[2]);
      if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
        return rangeNotSatisfiable(total);
      }
      start = Math.max(0, total - suffixLen);
      end = total - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
    }

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= total ||
      start > end
    ) {
      return rangeNotSatisfiable(total);
    }

    const chunkSize = end - start + 1;
    const buf = Buffer.alloc(chunkSize);
    const fd = fs.openSync(abs, "r");
    try {
      let bytesReadTotal = 0;
      while (bytesReadTotal < chunkSize) {
        const n = fs.readSync(
          fd,
          buf,
          bytesReadTotal,
          chunkSize - bytesReadTotal,
          start + bytesReadTotal
        );
        if (n === 0) break;
        bytesReadTotal += n;
      }
    } finally {
      fs.closeSync(fd);
    }

    return new NextResponse(buf, {
      status: 206,
      headers: {
        "Content-Type": "audio/wav",
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(chunkSize),
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const bytes = await fs.promises.readFile(abs);
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(total),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
    });
  } catch (err) {
    return errorResponse(err, 404);
  }
}
