import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { listChunksBySubject } from "@/lib/db";
import { aiProvider } from "@/lib/ai/provider";
import { errorResponse } from "@/lib/api-helpers";
import { assertSubjectOwnership, withUserScope } from "@/lib/auth/guards";
import { chunkMarkdown } from "@/lib/ingestion/chunker";
import {
  attachChunkMediaTimestamps,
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
import { extractPdfMediaAssets } from "@/lib/media/pdf-extractor";
import {
  deleteMediaAsset,
  listMediaAssetsBySubject,
  updateMediaAsset,
} from "@/lib/media/store";
import type { SourceType } from "@/lib/types";
import type {
  EncodingStatus,
  LanguageMode,
  OcrFallbackMode,
  PdfProcessChunk,
} from "@/types/study-studio-v4";
import type { MediaAsset } from "@/types/study-studio-v5";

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
  let newCreatedAssetIds: string[] = [];

  try {
    const { id: materialId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const material = await getMaterial(materialId);
      if (!material) {
        return NextResponse.json(
          { error: "Study material not found." },
          { status: 404 }
        );
      }

      const subject = await assertSubjectOwnership(material.subject_id, scope);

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
    const previousAssetIds = (
      await listMediaAssetsBySubject(material.subject_id, {
        materialId,
      })
    ).map((a) => a.id);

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
      media_start_sec?: number | null;
      media_end_sec?: number | null;
    }[] = [];
    let durationSec = 0;
    let extractedNewAssets: MediaAsset[] = [];
    const pdfChunkIndices = new Map<string, number>();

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

        try {
          const pdfMedia = await extractPdfMediaAssets({
            pdfBuffer: buffer,
            subjectId: material.subject_id,
            materialId,
          });
          extractedNewAssets = pdfMedia.assets;
          newCreatedAssetIds = extractedNewAssets.map((a) => a.id);
          if (extractedNewAssets.length > 0 && chunks.length > 0) {
            const maxPage = Math.max(
              1,
              ...extractedNewAssets.map((a) =>
                typeof a.page_number === "number" ? a.page_number : 1
              )
            );
            const perChunkLines = new Map<number, string[]>();
            for (const asset of extractedNewAssets) {
              const p = Math.max(1, asset.page_number ?? 1);
              const idx = Math.min(
                chunks.length - 1,
                Math.max(0, Math.floor(((p - 1) / maxPage) * chunks.length))
              );
              pdfChunkIndices.set(asset.id, idx);
              const label = asset.caption || asset.alt_text || `Diagram (Page ${p})`;
              const url = asset.public_url || `/api/media/${asset.file_path}`;
              const list = perChunkLines.get(idx) ?? [];
              list.push(`![${label.replace(/[\[\]]/g, "")}](${url})\n*${label}*`);
              perChunkLines.set(idx, list);
            }
            for (const [idx, lines] of perChunkLines.entries()) {
              chunks[idx].content_markdown = `${chunks[idx].content_markdown.trim()}\n\n### Extracted Figures & Diagrams\n\n${lines.join("\n\n")}`;
            }
          }
        } catch {
          // Do not block PDF replacement if media extraction fails
        }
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
        durationSec = yt.durationSec;
        chunks = attachChunkMediaTimestamps(
          chunkMarkdown(rawText, effectiveTitle),
          yt.durationSec
        );
      } else {
        const page = await extractWebsiteToMarkdown(url, {
          subjectId: material.subject_id,
          materialId,
        });
        extractedNewAssets = page.extractedMediaAssets;
        newCreatedAssetIds = extractedNewAssets.map((a) => a.id);
        effectiveTitle = customTitle || material.title || page.title;
        sourceType = "website";
        originalRef = page.finalUrl;
        fileName = page.finalUrl;
        rawText = page.markdown.trim();
        chunks = chunkMarkdown(rawText, effectiveTitle);
      }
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
      for (const assetId of newCreatedAssetIds) {
        await deleteMediaAsset(assetId);
      }
      return NextResponse.json(
        { error: "Replacement material produced no readable chunks." },
        { status: 422 }
      );
    }

    const result = await replaceMaterialContent({
      materialId,
      title: effectiveTitle,
      sourceType,
      originalRef,
      fileName,
      rawText,
      languageMode,
      encodingStatus,
      keepUserAnnotations,
      durationSec,
      chunks,
    });

    if (!result) {
      for (const assetId of newCreatedAssetIds) {
        await deleteMediaAsset(assetId);
      }
      if (savedAbsolutePath && fs.existsSync(/*turbopackIgnore: true*/ savedAbsolutePath)) {
        try {
          fs.unlinkSync(/*turbopackIgnore: true*/ savedAbsolutePath);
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
    const updatedChunks = (await listChunksBySubject(material.subject_id)).filter((c) =>
      newIdSet.has(c.id)
    );

    for (const asset of extractedNewAssets) {
      const idx = pdfChunkIndices.get(asset.id);
      const url = asset.public_url || `/api/media/${asset.file_path}`;
      const matched =
        (idx !== undefined ? updatedChunks[idx] : undefined) ||
        updatedChunks.find((c) => c.content_markdown.includes(url)) ||
        updatedChunks[0];
      if (matched) {
        await updateMediaAsset(asset.id, { chunk_id: matched.id });
      }
    }

    for (const oldAssetId of previousAssetIds) {
      if (!newCreatedAssetIds.includes(oldAssetId)) {
        await deleteMediaAsset(oldAssetId);
      }
    }

    return NextResponse.json({
      material: result.material,
      chunks: updatedChunks,
      replacedChunkCount: result.replacedChunkIds.length,
      encodingStatus,
      detectedFonts,
      mojibakePages,
    });
    });
  } catch (err) {
    for (const assetId of newCreatedAssetIds) {
      await deleteMediaAsset(assetId);
    }
    if (savedAbsolutePath && fs.existsSync(/*turbopackIgnore: true*/ savedAbsolutePath)) {
      try {
        fs.unlinkSync(/*turbopackIgnore: true*/ savedAbsolutePath);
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
