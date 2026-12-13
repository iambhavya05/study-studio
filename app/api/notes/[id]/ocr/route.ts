import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getNote, getSubject, UPLOAD_DIR, updateNote } from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";

function guessMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/jpeg";
}

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const note = getNote(id);
    if (!note || !note.image_path) {
      return NextResponse.json(
        { error: "Handwritten note image not found." },
        { status: 404 }
      );
    }

    const root = path.resolve(UPLOAD_DIR);
    const abs = path.resolve(root, note.image_path);
    if (
      !abs.startsWith(root + path.sep) ||
      !fs.existsSync(abs) ||
      !fs.statSync(abs).isFile()
    ) {
      return NextResponse.json(
        { error: "Image file missing on disk." },
        { status: 404 }
      );
    }

    const subject = getSubject(note.subject_id);
    const buffer = fs.readFileSync(abs);
    const extracted = await aiProvider.ocrImageToMarkdown({
      base64Data: buffer.toString("base64"),
      mimeType: guessMime(abs),
      purpose: "handwritten_note",
      subjectTitle: subject?.title,
      domain: subject?.domain_category,
    });

    const updated = updateNote(id, { content_markdown: extracted });
    return NextResponse.json({ note: updated });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
