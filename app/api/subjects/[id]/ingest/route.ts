import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { createSourceWithChunks, LOCAL_GUEST_USER_ID, newId } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { withSubjectAccess } from "@/lib/auth/guards";
import { ReconsentRequiredError } from "@/lib/auth/google-tokens";
import {
  deleteLocalPdfQuietly,
  DRIVE_RECONNECT_URL,
  StorageError,
  uploadPdfStream,
  type CaStorageRef,
  type StoredPdfFileRecord,
} from "@/lib/storage";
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
import { upsertVideoWatchProgress } from "@/lib/youtube-store";
import { extractPdfMediaAssets } from "@/lib/media/pdf-extractor";
import {
  deleteMediaAssetsByMaterial,
  updateMediaAsset,
} from "@/lib/media/store";
import type { MediaAsset } from "@/types/study-studio-v5";
import {
  isValidMaterialLanguageMode,
  isValidOcrFallbackMode,
  normalizeLanguageMode,
  normalizeOcrFallbackMode,
} from "@/lib/materials/store";
import { processPdfBuffer } from "@/lib/pdf/devanagari-processor";
import { aiProvider, hasConfiguredApiKey } from "@/lib/ai/provider";
import { getActiveOrDefaultExamProfile } from "@/lib/exam/blueprint";
import {
  buildChunkProvenanceLayers,
  mapChunksToLearningNodes,
} from "@/lib/exam/ingestion-mapper";
import {
  assembleAndDeleteIntakeChunks,
  IntakeChunkError,
} from "@/lib/exam/intake-chunk-store";
import { errorResponse } from "@/lib/api-helpers";
import type { SourceType, Subject } from "@/lib/types";
import type {
  EncodingStatus,
  LanguageMode,
  OcrFallbackMode,
  PdfProcessChunk,
} from "@/types/study-studio-v4";

function attachPdfMediaToDrafts(
  assets: MediaAsset[],
  drafts: { chapter_title: string; topic_title: string; content_markdown: string }[]
): Map<string, number> {
  const assetChunkIndexMap = new Map<string, number>();
  if (assets.length === 0 || drafts.length === 0) return assetChunkIndexMap;

  const maxPage = Math.max(
    1,
    ...assets.map((a) => (typeof a.page_number === "number" ? a.page_number : 1))
  );
  const perChunkLines = new Map<number, string[]>();

  for (const asset of assets) {
    const pageNum = Math.max(1, asset.page_number ?? 1);
    const idx = Math.min(
      drafts.length - 1,
      Math.max(0, Math.floor(((pageNum - 1) / maxPage) * drafts.length))
    );
    assetChunkIndexMap.set(asset.id, idx);
    const label = asset.caption || asset.alt_text || `Diagram (Page ${pageNum})`;
    const url = asset.public_url || `/api/media/${asset.file_path}`;
    const list = perChunkLines.get(idx) ?? [];
    list.push(`![${label.replace(/[\[\]]/g, "")}](${url})\n*${label}*`);
    perChunkLines.set(idx, list);
  }

  for (const [idx, lines] of perChunkLines.entries()) {
    drafts[idx].content_markdown = `${drafts[idx].content_markdown.trim()}\n\n### Extracted Figures & Diagrams\n\n${lines.join("\n\n")}`;
  }

  return assetChunkIndexMap;
}

async function tryMapIngestedChunksToActiveExam(
  subjectId: string,
  chunkIds: string[]
) {
  if (chunkIds.length === 0) return null;
  try {
    const profile = await getActiveOrDefaultExamProfile();
    if (!profile) return null;
    await buildChunkProvenanceLayers(chunkIds, subjectId);
    const mapping = await mapChunksToLearningNodes({
      examProfileId: profile.id,
      chunkIds,
      subjectId,
      useAi: await hasConfiguredApiKey(),
    });
    return {
      examProfileId: profile.id,
      mappedCount: mapping.mappedCount,
      skippedDuplicates: mapping.skippedDuplicates,
      flaggedConflicts: mapping.flaggedConflicts,
    };
  } catch {
    return null;
  }
}

async function processAndPersistUploadedFile(params: {
  subjectId: string;
  subject: Subject;
  effectiveUserId: string;
  file: File;
  buffer: Buffer;
  customTitle: string;
  languageMode: LanguageMode;
  ocrFallback: OcrFallbackMode;
}): Promise<NextResponse> {
  const {
    subjectId,
    subject,
    effectiveUserId,
    file,
    buffer,
    customTitle,
    languageMode,
    ocrFallback,
  } = params;

  const uploadInfo = validateIngestUpload(file);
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
  const preMaterialId = newId();

  let extractedMarkdown = "";
  let drafts: {
    chapter_title: string;
    topic_title: string;
    content_markdown: string;
  }[] = [];
  let encodingStatus: EncodingStatus = "clean";
  let detectedFonts: string[] = [];
  let mojibakePages: number[] = [];
  let extractedPdfAssets: MediaAsset[] = [];
  let pdfAssetChunkIndices = new Map<string, number>();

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

    try {
      const pdfMedia = await extractPdfMediaAssets({
        pdfBuffer: buffer,
        subjectId,
        materialId: preMaterialId,
      });
      extractedPdfAssets = pdfMedia.assets;
      pdfAssetChunkIndices = attachPdfMediaToDrafts(
        extractedPdfAssets,
        drafts
      );
    } catch {
      // Visual extraction failure never blocks PDF text ingestion
    }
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
    if (extractedPdfAssets.length > 0) {
      await deleteMediaAssetsByMaterial(preMaterialId);
    }
    return NextResponse.json(
      { error: "No readable text could be extracted from this file." },
      { status: 422 }
    );
  }

  let uploadedPdfRecord: StoredPdfFileRecord | null = null;
  let uploadedPdfStorageRef: CaStorageRef | null = null;
  let relativePath = "";
  let absolutePath: string | null = null;

  if (ext === ".pdf" || uploadInfo.kind === "pdf") {
    const pdfStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(buffer));
        controller.close();
      },
    });
    const uploaded = await uploadPdfStream({
      userId: effectiveUserId,
      subjectId,
      fileName,
      contentType: uploadInfo.mimeType,
      stream: pdfStream,
    });
    uploadedPdfRecord = uploaded.record;
    uploadedPdfStorageRef = uploaded.storageRef;
    relativePath =
      uploaded.record.driver === "google_drive"
        ? `/api/storage/drive-file/${encodeURIComponent(uploaded.record.id)}`
        : uploaded.record.local_rel_path || "";
  } else {
    // Non-PDF uploads (images/DOCX/TXT/audio/media) stay on the local volume
    const saved = saveUploadedFile(subjectId, fileName, buffer);
    relativePath = saved.relativePath;
    absolutePath = saved.absolutePath;
  }

  try {
    const created = await createSourceWithChunks({
      id: preMaterialId,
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

    if (uploadedPdfRecord) {
      const db = await getDbClient();
      await db.execute(
        "UPDATE study_materials SET storage_file_id = ? WHERE id = ?",
        [uploadedPdfRecord.id, created.source.id]
      );
    }

    for (const asset of extractedPdfAssets) {
      const idx = pdfAssetChunkIndices.get(asset.id);
      const chunkId =
        idx !== undefined ? created.chunks[idx]?.id ?? null : null;
      if (chunkId) {
        await updateMediaAsset(asset.id, { chunk_id: chunkId });
      }
    }

    const examMapping = await tryMapIngestedChunksToActiveExam(
      subjectId,
      created.chunks.map((c) => c.id)
    );

    return NextResponse.json(
      {
        ...created,
        encodingStatus,
        detectedFonts,
        mojibakePages,
        extractedMediaCount: extractedPdfAssets.length,
        examMapping,
        ...(uploadedPdfRecord
          ? {
              storageFileId: uploadedPdfRecord.id,
              storageRef: uploadedPdfStorageRef,
            }
          : {}),
      },
      { status: 201 }
    );
  } catch (err) {
    await deleteMediaAssetsByMaterial(preMaterialId);
    if (uploadedPdfRecord) {
      const db = await getDbClient();
      await db.execute("DELETE FROM stored_pdf_files WHERE id = ?", [
        uploadedPdfRecord.id,
      ]);
      if (uploadedPdfRecord.driver === "local") {
        deleteLocalPdfQuietly(uploadedPdfRecord.local_rel_path);
      }
    } else if (absolutePath && fs.existsSync(absolutePath)) {
      try {
        fs.unlinkSync(absolutePath);
      } catch {
        // Ignore cleanup failure
      }
    }
    throw err;
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ subject, scope }) => {
    const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;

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

      return processAndPersistUploadedFile({
        subjectId,
        subject,
        effectiveUserId,
        file,
        buffer,
        customTitle,
        languageMode,
        ocrFallback,
      });
    }

    // 2. JSON payload: staged_file, youtube, website, web_import (topic or URL list), manual
    const body = (await req.json()) as {
      mode?:
        | "staged_file"
        | "youtube"
        | "website"
        | "web_import_topic"
        | "web_import_urls"
        | "manual";
      stagedUploadId?: string;
      languageMode?: string;
      ocrFallback?: string;
      url?: string;
      urls?: string[];
      topicQuery?: string;
      title?: string;
      text?: string;
      skipTranscript?: boolean;
    };

    const mode = body.mode;

    if (mode === "staged_file") {
      const stagedUploadId =
        typeof body.stagedUploadId === "string"
          ? body.stagedUploadId.trim()
          : "";
      if (!stagedUploadId) {
        return NextResponse.json(
          { error: "stagedUploadId is required." },
          { status: 400 }
        );
      }
      if (
        body.languageMode !== undefined &&
        String(body.languageMode).trim() !== "" &&
        !isValidMaterialLanguageMode(body.languageMode)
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
        body.ocrFallback !== undefined &&
        String(body.ocrFallback).trim() !== "" &&
        !isValidOcrFallbackMode(body.ocrFallback)
      ) {
        return NextResponse.json(
          {
            error:
              "Invalid ocrFallback. Expected 'off', 'tesseract_local', or 'gemini_vision'.",
          },
          { status: 400 }
        );
      }

      const assembled = await assembleAndDeleteIntakeChunks(
        stagedUploadId,
        effectiveUserId
      );
      const assembledFile = new File(
        [new Uint8Array(assembled.buffer)],
        assembled.fileName,
        { type: assembled.mimeType }
      );
      return processAndPersistUploadedFile({
        subjectId,
        subject,
        effectiveUserId,
        file: assembledFile,
        buffer: assembled.buffer,
        customTitle: typeof body.title === "string" ? body.title.trim() : "",
        languageMode: normalizeLanguageMode(body.languageMode),
        ocrFallback: normalizeOcrFallbackMode(body.ocrFallback),
      });
    }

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
        skipTranscript: Boolean(body.skipTranscript),
      });
      const title = body.title?.trim() || yt.title;
      const drafts = attachChunkMediaTimestamps(
        chunkMarkdown(yt.markdown, title),
        yt.durationSec
      );
      const created = await createSourceWithChunks({
        subject_id: subjectId,
        title,
        source_type: "youtube",
        original_ref: body.url.trim(),
        raw_text: yt.markdown,
        chunks: drafts,
      });
      if (yt.durationSec > 0) {
        await upsertVideoWatchProgress({
          materialId: created.source.id,
          durationSec: yt.durationSec,
        });
      }
      const examMapping = await tryMapIngestedChunksToActiveExam(
        subjectId,
        created.chunks.map((c) => c.id)
      );
      return NextResponse.json(
        { ...created, hasCaptions: yt.hasCaptions, examMapping },
        { status: 201 }
      );
    }

    if (mode === "website") {
      if (!body.url?.trim()) {
        return NextResponse.json(
          { error: "Website URL is required." },
          { status: 400 }
        );
      }
      const preMaterialId = newId();
      try {
        const page = await extractWebsiteToMarkdown(body.url, {
          subjectId,
          materialId: preMaterialId,
        });
        const title = body.title?.trim() || page.title;
        const drafts = chunkMarkdown(page.markdown, title);
        const created = await createSourceWithChunks({
          id: preMaterialId,
          subject_id: subjectId,
          title,
          source_type: "website",
          original_ref: page.finalUrl,
          raw_text: page.markdown,
          chunks: drafts,
        });
        for (const asset of page.extractedMediaAssets) {
          const url = asset.public_url || `/api/media/${asset.file_path}`;
          const matchedChunk =
            created.chunks.find((c) => c.content_markdown.includes(url)) ||
            created.chunks[0];
          if (matchedChunk) {
            await updateMediaAsset(asset.id, { chunk_id: matchedChunk.id });
          }
        }
        const examMapping = await tryMapIngestedChunksToActiveExam(
          subjectId,
          created.chunks.map((c) => c.id)
        );
        return NextResponse.json({ ...created, examMapping }, { status: 201 });
      } catch (err) {
        await deleteMediaAssetsByMaterial(preMaterialId);
        throw err;
      }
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
        const preMaterialId = newId();
        try {
          const page = await extractWebsiteToMarkdown(u, {
            subjectId,
            materialId: preMaterialId,
          });
          const drafts = chunkMarkdown(page.markdown, page.title);
          const created = await createSourceWithChunks({
            id: preMaterialId,
            subject_id: subjectId,
            title: page.title,
            source_type: "web_import",
            original_ref: page.finalUrl,
            raw_text: page.markdown,
            chunks: drafts,
          });
          for (const asset of page.extractedMediaAssets) {
            const url = asset.public_url || `/api/media/${asset.file_path}`;
            const matchedChunk =
              created.chunks.find((c) => c.content_markdown.includes(url)) ||
              created.chunks[0];
            if (matchedChunk) {
              await updateMediaAsset(asset.id, { chunk_id: matchedChunk.id });
            }
          }
          results.push(created);
        } catch (e) {
          await deleteMediaAssetsByMaterial(preMaterialId);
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
      const createdChunkIds = results.flatMap((r) =>
        r.chunks.map((c) => c.id)
      );
      const examMapping = await tryMapIngestedChunksToActiveExam(
        subjectId,
        createdChunkIds
      );
      return NextResponse.json(
        { imported: results, errors, examMapping },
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
      const created = await createSourceWithChunks({
        subject_id: subjectId,
        title,
        source_type: "web_import",
        original_ref: `topic:${topicQuery}`,
        raw_text: generated.markdown,
        chunks: drafts,
      });
      const examMapping = await tryMapIngestedChunksToActiveExam(
        subjectId,
        created.chunks.map((c) => c.id)
      );
      return NextResponse.json({ ...created, examMapping }, { status: 201 });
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
      const created = await createSourceWithChunks({
        subject_id: subjectId,
        title,
        source_type: "manual",
        original_ref: "manual-paste",
        raw_text: rawText,
        chunks: drafts,
      });
      const examMapping = await tryMapIngestedChunksToActiveExam(
        subjectId,
        created.chunks.map((c) => c.id)
      );
      return NextResponse.json({ ...created, examMapping }, { status: 201 });
    }

    return NextResponse.json(
      { error: "Invalid ingestion mode." },
      { status: 400 }
    );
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
    if (err instanceof StorageError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          ...(err.reconnectUrl ? { reconnectUrl: err.reconnectUrl } : {}),
        },
        { status: err.status }
      );
    }
    if (err instanceof IntakeChunkError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 500);
  }
}
