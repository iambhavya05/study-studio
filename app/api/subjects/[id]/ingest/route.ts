import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { createSourceWithChunks, getSubject } from "@/lib/db";
import { chunkMarkdown } from "@/lib/ingestion/chunker";
import {
  extractDocxToMarkdown,
  extractImageViaOcr,
  extractWebsiteToMarkdown,
  extractYoutubeToMarkdown,
  saveUploadedFile,
  UploadValidationError,
  validateIngestUpload,
} from "@/lib/ingestion/extractors";
import {
  isValidMaterialLanguageMode,
  isValidOcrFallbackMode,
  normalizeLanguageMode,
  normalizeOcrFallbackMode,
} from "@/lib/materials/store";
import { processPdfBuffer } from "@/lib/pdf/devanagari-processor";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";
import type { SourceType } from "@/lib/types";
import type {
  EncodingStatus,
  LanguageMode,
  OcrFallbackMode,
  PdfProcessChunk,
} from "@/types/study-studio-v4";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    const subject = getSubject(subjectId);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }

    const contentType = req.headers.get("content-type") || "";

    // 1. File uploads (PDF, DOCX, TXT/MD, Image)
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      const customTitle = String(formData.get("title") || "").trim();
      const rawLanguageMode = formData.get("languageMode");
      const rawOcrFallback = formData.get("ocrFallback");

      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: "Please attach a file to ingest." },
          { status: 400 }
        );
      }

      if (
        rawLanguageMode !== null &&
        String(rawLanguageMode).trim() !== "" &&
        !isValidMaterialLanguageMode(rawLanguageMode)
      ) {
        return NextResponse.json(
          {
            error:
              "Invalid languageMode. Expected 'bilingual', 'english_only', or 'hindi_only'.",
          },
          { status: 400 }
        );
      }

      if (
        rawOcrFallback !== null &&
        String(rawOcrFallback).trim() !== "" &&
        !isValidOcrFallbackMode(rawOcrFallback)
      ) {
        return NextResponse.json(
          {
            error:
              "Invalid ocrFallback. Expected 'off', 'tesseract_local', or 'gemini_vision'.",
          },
          { status: 400 }
        );
      }

      const languageMode: LanguageMode = normalizeLanguageMode(rawLanguageMode);
      const ocrFallback: OcrFallbackMode =
        normalizeOcrFallbackMode(rawOcrFallback);

      const uploadInfo = validateIngestUpload(file);
      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      if (buffer.byteLength <= 0 || buffer.byteLength > uploadInfo.maxBytes) {
        return NextResponse.json(
          { error: "Uploaded file size is out of bounds." },
          { status: buffer.byteLength <= 0 ? 400 : 413 }
        );
      }

      const fileName = file.name || "document";
      const ext = path.win32.extname(fileName).toLowerCase();
      const sourceType: SourceType = uploadInfo.sourceType;
      const sourceTitle = customTitle || fileName.replace(/\.[^.]+$/, "");

      let extractedMarkdown = "";
      let drafts: {
        chapter_title: string;
        topic_title: string;
        content_markdown: string;
      }[] = [];
      let encodingStatus: EncodingStatus = "clean";
      let detectedFonts: string[] = [];
      let mojibakePages: number[] = [];

      if (ext === ".pdf" || uploadInfo.kind === "pdf") {
        const geminiOcrFn =
          ocrFallback === "gemini_vision"
            ? async (pageImageBase64: string, mimeType: string) =>
                aiProvider.ocrImageToMarkdown({
                  base64Data: pageImageBase64,
                  mimeType,
                  purpose: "source_page",
                  subjectTitle: subject.title,
                  domain: subject.domain_category,
                })
            : undefined;

        const pdfResult = await processPdfBuffer(buffer, {
          languageMode,
          ocrFallback,
          title: sourceTitle,
          geminiOcrFn,
        });

        extractedMarkdown = pdfResult.rawText.trim();
        encodingStatus = pdfResult.encodingStatus;
        detectedFonts = pdfResult.detectedFonts;
        mojibakePages = pdfResult.mojibakePages;
        drafts = pdfResult.chunks.map((c: PdfProcessChunk) => ({
          chapter_title: c.chapterTitle,
          topic_title: c.topicTitle,
          content_markdown: c.contentMarkdown,
        }));
      } else if (uploadInfo.kind === "doc") {
        extractedMarkdown = (await extractDocxToMarkdown(buffer)).trim();
        drafts = chunkMarkdown(extractedMarkdown, sourceTitle);
        encodingStatus = "clean";
      } else if (uploadInfo.kind === "text") {
        extractedMarkdown = buffer.toString("utf-8").trim();
        drafts = chunkMarkdown(extractedMarkdown, sourceTitle);
        encodingStatus = "clean";
      } else {
        extractedMarkdown = (
          await extractImageViaOcr({
            buffer,
            mimeType: uploadInfo.mimeType,
            subjectTitle: subject.title,
            domain: subject.domain_category,
          })
        ).trim();
        drafts = chunkMarkdown(extractedMarkdown, sourceTitle);
        encodingStatus = "ocr_fallback";
      }

      if (!extractedMarkdown.trim() || drafts.length === 0) {
        return NextResponse.json(
          { error: "No readable text could be extracted from this file." },
          { status: 422 }
        );
      }

      const { relativePath, absolutePath } = saveUploadedFile(
        subjectId,
        fileName,
        buffer
      );

      try {
        const created = createSourceWithChunks({
          subject_id: subjectId,
          title: sourceTitle,
          source_type: sourceType,
          original_ref: relativePath,
          raw_text: extractedMarkdown,
          file_name: fileName,
          language_mode: languageMode,
          encoding_status: encodingStatus,
          chunks: drafts,
        });

        return NextResponse.json(
          {
            ...created,
            encodingStatus,
            detectedFonts,
            mojibakePages,
          },
          { status: 201 }
        );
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

    // 2. JSON payload: youtube, website, web_import (topic or URL list), manual
    const body = (await req.json()) as {
      mode?: "youtube" | "website" | "web_import_topic" | "web_import_urls" | "manual";
      url?: string;
      urls?: string[];
      topicQuery?: string;
      title?: string;
      text?: string;
    };

    const mode = body.mode;

    if (mode === "youtube") {
      if (!body.url?.trim()) {
        return NextResponse.json(
          { error: "YouTube URL is required." },
          { status: 400 }
        );
      }
      const yt = await extractYoutubeToMarkdown({
        url: body.url,
        subjectTitle: subject.title,
        domain: subject.domain_category,
      });
      const title = body.title?.trim() || yt.title;
      const drafts = chunkMarkdown(yt.markdown, title);
      const created = createSourceWithChunks({
        subject_id: subjectId,
        title,
        source_type: "youtube",
        original_ref: body.url.trim(),
        raw_text: yt.markdown,
        chunks: drafts,
      });
      return NextResponse.json(created, { status: 201 });
    }

    if (mode === "website") {
      if (!body.url?.trim()) {
        return NextResponse.json(
          { error: "Website URL is required." },
          { status: 400 }
        );
      }
      const page = await extractWebsiteToMarkdown(body.url);
      const title = body.title?.trim() || page.title;
      const drafts = chunkMarkdown(page.markdown, title);
      const created = createSourceWithChunks({
        subject_id: subjectId,
        title,
        source_type: "website",
        original_ref: page.finalUrl,
        raw_text: page.markdown,
        chunks: drafts,
      });
      return NextResponse.json(created, { status: 201 });
    }

    if (mode === "web_import_urls") {
      const urls = (body.urls || []).map((u) => u.trim()).filter(Boolean);
      if (urls.length === 0) {
        return NextResponse.json(
          { error: "Provide at least one URL to import." },
          { status: 400 }
        );
      }
      const results = [];
      const errors: string[] = [];
      for (const u of urls.slice(0, 10)) {
        try {
          const page = await extractWebsiteToMarkdown(u);
          const drafts = chunkMarkdown(page.markdown, page.title);
          const created = createSourceWithChunks({
            subject_id: subjectId,
            title: page.title,
            source_type: "web_import",
            original_ref: page.finalUrl,
            raw_text: page.markdown,
            chunks: drafts,
          });
          results.push(created);
        } catch (e) {
          errors.push(
            `${u}: ${e instanceof Error ? e.message : "Failed to fetch"}`
          );
        }
      }
      if (results.length === 0) {
        return NextResponse.json(
          { error: `All URL imports failed: ${errors.join("; ")}` },
          { status: 422 }
        );
      }
      return NextResponse.json(
        { imported: results, errors },
        { status: 201 }
      );
    }

    if (mode === "web_import_topic") {
      const topicQuery = body.topicQuery?.trim();
      if (!topicQuery) {
        return NextResponse.json(
          { error: "Topic query is required." },
          { status: 400 }
        );
      }
      const generated = await aiProvider.generateTopicMaterial({
        topicQuery,
        subjectTitle: subject.title,
        subjectObjective: subject.objective,
        domain: subject.domain_category,
      });
      const title = body.title?.trim() || generated.title;
      const drafts = chunkMarkdown(generated.markdown, title);
      const created = createSourceWithChunks({
        subject_id: subjectId,
        title,
        source_type: "web_import",
        original_ref: `topic:${topicQuery}`,
        raw_text: generated.markdown,
        chunks: drafts,
      });
      return NextResponse.json(created, { status: 201 });
    }

    if (mode === "manual") {
      const rawText = (body.text || "").trim();
      if (!rawText) {
        return NextResponse.json(
          { error: "Paste or enter study text to ingest." },
          { status: 400 }
        );
      }
      const title = body.title?.trim() || "Pasted Study Material";
      const drafts = chunkMarkdown(rawText, title);
      const created = createSourceWithChunks({
        subject_id: subjectId,
        title,
        source_type: "manual",
        original_ref: "manual-paste",
        raw_text: rawText,
        chunks: drafts,
      });
      return NextResponse.json(created, { status: 201 });
    }

    return NextResponse.json(
      { error: "Invalid ingestion mode." },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
