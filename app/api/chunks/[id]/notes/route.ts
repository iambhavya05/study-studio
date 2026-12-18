import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  createNote,
  getSubject,
  listNotesByChunk,
} from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import {
  MAX_IMAGE_UPLOAD_BYTES,
  saveUploadedFile,
  UploadValidationError,
  validateImageUpload,
} from "@/lib/ingestion/extractors";
import { errorResponse } from "@/lib/api-helpers";
import { assertChunkOwnership, withUserScope } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertChunkOwnership(id, scope);
      return NextResponse.json({ notes: await listNotesByChunk(id) });
    });
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const chunk = await assertChunkOwnership(id, scope);
      const subject = await getSubject(chunk.subject_id, scope);
      if (!subject) {
        return NextResponse.json({ error: "Subject not found." }, { status: 404 });
      }

    const contentType = req.headers.get("content-type") || "";

    // Handwritten note image upload
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      const caption = String(formData.get("content_markdown") || "").trim();
      const runOcr = String(formData.get("runOcr") || "false") === "true";

      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: "Please attach an image file." },
          { status: 400 }
        );
      }

      const { mimeType } = validateImageUpload(file);
      const buffer = Buffer.from(await file.arrayBuffer());
      if (buffer.byteLength <= 0 || buffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: "Uploaded image file size is out of bounds." },
          { status: buffer.byteLength <= 0 ? 400 : 413 }
        );
      }

      let contentMarkdown = caption;
      if (runOcr) {
        contentMarkdown = await aiProvider.ocrImageToMarkdown({
          base64Data: buffer.toString("base64"),
          mimeType,
          purpose: "handwritten_note",
          subjectTitle: subject.title,
          domain: subject.domain_category,
        });
      }

      const { relativePath, absolutePath } = saveUploadedFile(
        chunk.subject_id,
        file.name || "handwritten-note.jpg",
        buffer
      );

      try {
        const note = await createNote({
          subject_id: chunk.subject_id,
          chunk_id: id,
          note_type: "handwritten_image",
          content_markdown: contentMarkdown,
          image_path: relativePath,
        });
        return NextResponse.json({ note }, { status: 201 });
      } catch (err) {
        if (fs.existsSync(absolutePath)) {
          try {
            fs.unlinkSync(absolutePath);
          } catch {
            // Ignore cleanup failure
          }
        }
        throw err;
      }
    }

    // JSON: manual or ai_generated
    const body = (await req.json()) as {
      note_type?: "manual" | "ai_generated";
      content_markdown?: string;
    };

    if (body.note_type === "ai_generated") {
      const aiNotes = await aiProvider.generateChunkNotes({
        chunkMarkdown: chunk.content_markdown,
        chapterTitle: chunk.chapter_title,
        topicTitle: chunk.topic_title,
        subjectTitle: subject.title,
        subjectObjective: subject.objective,
        domain: subject.domain_category,
      });
      const note = await createNote({
        subject_id: chunk.subject_id,
        chunk_id: id,
        note_type: "ai_generated",
        content_markdown: aiNotes,
      });
      return NextResponse.json({ note }, { status: 201 });
    }

    const note = await createNote({
      subject_id: chunk.subject_id,
      chunk_id: id,
      note_type: "manual",
      content_markdown: body.content_markdown ?? "",
    });
    return NextResponse.json({ note }, { status: 201 });
    });
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
