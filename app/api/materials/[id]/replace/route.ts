import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { getSubject, listChunksBySubject } from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";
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
  getMaterial,
  isValidMaterialLanguageMode,
  isValidOcrFallbackMode,
  normalizeLanguageMode,
  normalizeOcrFallbackMode,
  replaceMaterialContent,
} from "@/lib/materials/store";
import { processPdfBuffer } from "@/lib/pdf/devanagari-processor";
import type { SourceType } from "@/lib/types";
import type {
  EncodingStatus,
  LanguageMode,
  OcrFallbackMode,
  PdfProcessChunk,
} from "@/types/study-studio-v4";

function parseKeepUserAnnotations(raw: unknown): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "false" || normalized === "0") return false;
    if (normalized === "true" || normalized === "1") return true;
  }
  return true;
}

function isYoutubeUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    return (
      host === "youtube.com" ||
      host === "www.youtube.com" ||
      host === "m.youtube.com" ||
      host === "youtu.be"
    );
  } catch {
    return false;
  }
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  let savedAbsolutePath: string | null = null;

  try {
    const { id: materialId } = await context.params;
    const material = getMaterial(materialId);
    if (!material) {
      return NextResponse.json(
        { error: "Study material not found." },
        { status: 404 }
      );
    }

    const subject = getSubject(material.subject_id);
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found." },
        { status: 404 }
      );
    }

    const contentType = req.headers.get("content-type") || "";
    let file: File | null = null;
    let url = "";
    let text = "";
    let customTitle = "";
    let rawLanguageMode: unknown;
    let rawOcrFallback: unknown;
    let rawKeepAnnotations: unknown;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const maybeFile = formData.get("file");
      file = maybeFile instanceof File && maybeFile.size > 0 ? maybeFile : null;
      url = String(formData.get("url") || "").trim();
      text = String(formData.get("text") || "").trim();
      customTitle = String(formData.get("title") || "").trim();
      rawLanguageMode = formData.get("languageMode");
      rawOcrFallback = formData.get("ocrFallback");
      rawKeepAnnotations = formData.get("keepUserAnnotations");
    } else if (contentType.includes("application/json")) {
      const body = (await req.json()) as {
        url?: string;
        text?: string;
        title?: string;
        languageMode?: string;
        ocrFallback?: string;
        keepUserAnnotations?: boolean | string;
      };
      url = String(body.url || "").trim();
      text = String(body.text || "").trim();
      customTitle = String(body.title || "").trim();
      rawLanguageMode = body.languageMode;
      rawOcrFallback = body.ocrFallback;
      rawKeepAnnotations = body.keepUserAnnotations;
    } else {
      return NextResponse.json(
        { error: "Expected multipart/form-data or application/json payload." },
        { status: 400 }
      );
    }

    if (
      rawLanguageMode !== null &&
      rawLanguageMode !== undefined &&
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
      rawOcrFallback !== undefined &&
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

    const languageMode: LanguageMode =
      rawLanguageMode && String(rawLanguageMode).trim()
        ? normalizeLanguageMode(rawLanguageMode)
        : material.language_mode;

    const ocrFallback: OcrFallbackMode =
      rawOcrFallback && String(rawOcrFallback).trim()
        ? normalizeOcrFallbackMode(rawOcrFallback)
        : "off";

    const keepUserAnnotations = parseKeepUserAnnotations(rawKeepAnnotations);

    let effectiveTitle = customTitle || material.title;
    let sourceType: SourceType = (material.source_type as SourceType) || "doc";
    let originalRef = material.file_name || "replaced-material";
    let fileName: string | null = material.file_name;
    let rawText = "";
    let encodingStatus: EncodingStatus = "clean";
    let detectedFonts: string[] = [];
    let mojibakePages: number[] = [];
    let chunks: {
      chapter_title: string;
      topic_title: string;
      content_markdown: string;
    }[] = [];

    if (file) {
      const uploadInfo = validateIngestUpload(file);
      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      if (buffer.byteLength <= 0 || buffer.byteLength > uploadInfo.maxBytes) {
        return NextResponse.json(
          { error: "Uploaded file size is out of bounds." },
          { status: buffer.byteLength <= 0 ? 400 : 413 }
        );
      }

      const uploadedName = file.name || "document";
      effectiveTitle =
        customTitle ||
        material.title ||
        uploadedName.replace(/\.[^.]+$/, "") ||
        "Study Material";
      sourceType = uploadInfo.sourceType;
      fileName = uploadedName;

      if (uploadInfo.kind === "pdf") {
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
          title: effectiveTitle,
          geminiOcrFn,
        });

        rawText = pdfResult.rawText.trim();
        encodingStatus = pdfResult.encodingStatus;
        detectedFonts = pdfResult.detectedFonts;
        mojibakePages = pdfResult.mojibakePages;
        chunks = pdfResult.chunks.map((c: PdfProcessChunk) => ({
          chapter_title: c.chapterTitle,
          topic_title: c.topicTitle,
          content_markdown: c.contentMarkdown,
        }));
      } else if (uploadInfo.kind === "doc") {
        rawText = (await extractDocxToMarkdown(buffer)).trim();
        chunks = chunkMarkdown(rawText, effectiveTitle);
        encodingStatus = "clean";
      } else if (uploadInfo.kind === "text") {
        rawText = buffer.toString("utf-8").trim();
        chunks = chunkMarkdown(rawText, effectiveTitle);
        encodingStatus = "clean";
      } else {
        rawText = (
          await extractImageViaOcr({
            buffer,
            mimeType: uploadInfo.mimeType,
            subjectTitle: subject.title,
            domain: subject.domain_category,
          })
        ).trim();
        chunks = chunkMarkdown(rawText, effectiveTitle);
        encodingStatus = "ocr_fallback";
      }

      if (!rawText || chunks.length === 0) {
        return NextResponse.json(
          { error: "No readable text could be extracted from this file." },
          { status: 422 }
        );
      }

      const saved = saveUploadedFile(material.subject_id, uploadedName, buffer);
      originalRef = saved.relativePath;
      savedAbsolutePath = saved.absolutePath;
    } else if (url) {
      if (isYoutubeUrl(url)) {
        const yt = await extractYoutubeToMarkdown({
          url,
          subjectTitle: subject.title,
          domain: subject.domain_category,
        });
        effectiveTitle = customTitle || material.title || yt.title;
        sourceType = "youtube";
        originalRef = url;
        fileName = url;
        rawText = yt.markdown.trim();
      } else {
        const page = await extractWebsiteToMarkdown(url);
        effectiveTitle = customTitle || material.title || page.title;
        sourceType = "website";
        originalRef = page.finalUrl;
        fileName = page.finalUrl;
        rawText = page.markdown.trim();
      }
      chunks = chunkMarkdown(rawText, effectiveTitle);
      encodingStatus = "clean";
    } else if (text) {
      effectiveTitle = customTitle || material.title;
      sourceType = "manual";
      originalRef = "manual-paste";
      fileName = null;
      rawText = text;
      chunks = chunkMarkdown(rawText, effectiveTitle);
      encodingStatus = "clean";
    } else {
      return NextResponse.json(
        { error: "Provide a replacement file, URL, or text." },
        { status: 400 }
      );
    }

    if (!rawText || chunks.length === 0) {
      return NextResponse.json(
        { error: "Replacement material produced no readable chunks." },
        { status: 422 }
      );
    }

    const result = replaceMaterialContent({
      materialId,
      title: effectiveTitle,
      sourceType,
      originalRef,
      fileName,
      rawText,
      languageMode,
      encodingStatus,
      keepUserAnnotations,
      chunks,
    });

    if (!result) {
      if (savedAbsolutePath && fs.existsSync(savedAbsolutePath)) {
        try {
          fs.unlinkSync(savedAbsolutePath);
        } catch {
          // Ignore cleanup error
        }
      }
      return NextResponse.json(
        { error: "Study material not found." },
        { status: 404 }
      );
    }

    const newIdSet = new Set(result.newChunkIds);
    const updatedChunks = listChunksBySubject(material.subject_id).filter((c) =>
      newIdSet.has(c.id)
    );

    return NextResponse.json({
      material: result.material,
      chunks: updatedChunks,
      replacedChunkCount: result.replacedChunkIds.length,
      encodingStatus,
      detectedFonts,
      mojibakePages,
    });
  } catch (err) {
    if (savedAbsolutePath && fs.existsSync(savedAbsolutePath)) {
      try {
        fs.unlinkSync(savedAbsolutePath);
      } catch {
        // Ignore cleanup failure
      }
    }
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
