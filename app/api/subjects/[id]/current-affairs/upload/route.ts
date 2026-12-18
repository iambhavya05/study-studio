import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import { ReconsentRequiredError } from "@/lib/auth/google-tokens";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  deleteLocalPdfQuietly,
  DRIVE_RECONNECT_URL,
  StorageError,
  uploadPdfStream,
  type CaStorageRef,
  type StoredPdfFileRecord,
} from "@/lib/storage";
import { isValidIsoDate } from "@/lib/current-affairs/calendar";
import { ingestCurrentAffairs } from "@/lib/current-affairs/extractor";
import {
  UploadValidationError,
  validateIngestUpload,
} from "@/lib/ingestion/extractors";
import {
  isValidMaterialLanguageMode,
  isValidOcrFallbackMode,
} from "@/lib/materials/store";
import { hasConfiguredApiKey } from "@/lib/ai/provider";
import { getActiveOrDefaultExamProfile } from "@/lib/exam/blueprint";
import {
  buildChunkProvenanceLayers,
  mapChunksToLearningNodes,
} from "@/lib/exam/ingestion-mapper";
import type { LanguageMode, OcrFallbackMode } from "@/types/study-studio-v4";
import type { CaCoverageType, CaSourceFormat } from "@/types/study-studio-v6";

const VALID_COVERAGE_TYPES = new Set<CaCoverageType>([
  "daily",
  "weekly",
  "monthly",
  "clip",
]);

function normalizeCoverageType(raw: unknown): CaCoverageType {
  if (typeof raw === "string" && VALID_COVERAGE_TYPES.has(raw as CaCoverageType)) {
    return raw as CaCoverageType;
  }
  return "daily";
}

function parseCustomThemes(raw: unknown): string[] | undefined {
  if (Array.isArray(raw)) {
    const clean = raw.map((x) => String(x).trim()).filter(Boolean);
    return clean.length > 0 ? clean : undefined;
  }
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        const arr = JSON.parse(trimmed) as unknown[];
        if (Array.isArray(arr)) {
          const clean = arr.map((x) => String(x).trim()).filter(Boolean);
          return clean.length > 0 ? clean : undefined;
        }
      } catch {
        // Fall through to comma split
      }
    }
    const parts = trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.length > 0 ? parts : undefined;
  }
  return undefined;
}

async function tryMapCaChunksToActiveExam(
  subjectId: string,
  chunkIds: string[],
  allowAi = true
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
      useAi: allowAi && (await hasConfiguredApiKey()),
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

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ subject, scope }) => {
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const contentType = req.headers.get("content-type") || "";

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        const file = formData.get("file");
        const rawUrl = String(formData.get("url") || "").trim();
        const rawText = String(formData.get("text") || "").trim();

        const publicationName = String(
          formData.get("publicationName") ?? formData.get("publication_name") ?? ""
        ).trim();
        const language = String(formData.get("language") || "auto").trim();
        const coverageType = normalizeCoverageType(
          formData.get("coverageType") ?? formData.get("coverage_type")
        );
        const editionDate = String(
          formData.get("editionDate") ?? formData.get("edition_date") ?? ""
        ).trim();
        const editionEndDate = String(
          formData.get("editionEndDate") ?? formData.get("edition_end_date") ?? ""
        ).trim();
        const title = String(formData.get("title") || "").trim();
        const rawOcr = formData.get("ocrFallback") ?? formData.get("ocr_fallback");
        const rawMatLang =
          formData.get("materialLanguageMode") ??
          formData.get("languageMode");
        const useAiRaw = formData.get("useAi") ?? formData.get("use_ai");
        const customThemes = parseCustomThemes(
          formData.get("customThemes") ?? formData.get("custom_themes")
        );

        if (editionDate && !isValidIsoDate(editionDate)) {
          return NextResponse.json(
            { error: "Invalid editionDate. Expected YYYY-MM-DD." },
            { status: 400 }
          );
        }
        if (editionEndDate && !isValidIsoDate(editionEndDate)) {
          return NextResponse.json(
            { error: "Invalid editionEndDate. Expected YYYY-MM-DD." },
            { status: 400 }
          );
        }

        let ocrFallback: OcrFallbackMode = "off";
        if (rawOcr !== null && String(rawOcr).trim() !== "") {
          if (!isValidOcrFallbackMode(String(rawOcr))) {
            return NextResponse.json(
              {
                error:
                  "Invalid ocrFallback. Expected 'off', 'tesseract_local', or 'gemini_vision'.",
              },
              { status: 400 }
            );
          }
          ocrFallback = String(rawOcr) as OcrFallbackMode;
        }

        let materialLanguageMode: LanguageMode | undefined;
        if (rawMatLang !== null && String(rawMatLang).trim() !== "") {
          if (!isValidMaterialLanguageMode(String(rawMatLang))) {
            return NextResponse.json(
              {
                error:
                  "Invalid materialLanguageMode. Expected 'bilingual', 'english_only', or 'hindi_only'.",
              },
              { status: 400 }
            );
          }
          materialLanguageMode = String(rawMatLang) as LanguageMode;
        }

        if (file instanceof File) {
          const uploadInfo = validateIngestUpload(file);
          const buffer = Buffer.from(await file.arrayBuffer());
          if (buffer.byteLength <= 0 || buffer.byteLength > uploadInfo.maxBytes) {
            return NextResponse.json(
              { error: "Uploaded file size is out of bounds." },
              { status: buffer.byteLength <= 0 ? 400 : 413 }
            );
          }

          const sourceFormat: CaSourceFormat =
            uploadInfo.kind === "pdf"
              ? "pdf"
              : uploadInfo.kind === "image"
                ? "image"
                : "text";

          // Phase 7.2: ONLY PDF uploads go through the storage adapter
          let uploadedPdfRecord: StoredPdfFileRecord | null = null;
          let uploadedPdfStorageRef: CaStorageRef | null = null;
          if (uploadInfo.kind === "pdf") {
            const pdfStream = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(buffer));
                controller.close();
              },
            });
            const uploaded = await uploadPdfStream({
              userId: effectiveUserId,
              subjectId,
              fileName: file.name || "newspaper.pdf",
              contentType: uploadInfo.mimeType,
              stream: pdfStream,
            });
            uploadedPdfRecord = uploaded.record;
            uploadedPdfStorageRef = uploaded.storageRef;
          }

          let result: Awaited<ReturnType<typeof ingestCurrentAffairs>>;
          try {
            result = await ingestCurrentAffairs({
              subjectId,
              subjectTitle: subject.title,
              domain: subject.domain_category,
              userId: effectiveUserId,
              sourceFormat,
              coverageType,
              publicationName: publicationName || undefined,
              language: language || "auto",
              editionDate: editionDate || undefined,
              editionEndDate: editionEndDate || null,
              fileName: file.name || "newspaper",
              buffer,
              mimeType: uploadInfo.mimeType,
              text: rawText || undefined,
              title: title || undefined,
              ocrFallback,
              materialLanguageMode,
              useAi: useAiRaw === null ? undefined : String(useAiRaw) !== "false",
              customThemes,
            });
          } catch (err) {
            if (uploadedPdfRecord) {
              const db = await getDbClient();
              await db.execute("DELETE FROM stored_pdf_files WHERE id = ?", [
                uploadedPdfRecord.id,
              ]);
              if (uploadedPdfRecord.driver === "local") {
                deleteLocalPdfQuietly(uploadedPdfRecord.local_rel_path);
              }
            }
            throw err;
          }

          if (uploadedPdfRecord) {
            const db = await getDbClient();
            await db.execute(
              "UPDATE ca_sources SET storage_file_id = ? WHERE id = ?",
              [uploadedPdfRecord.id, result.caSource.id]
            );
            await db.execute(
              "UPDATE study_materials SET storage_file_id = ? WHERE id = ?",
              [uploadedPdfRecord.id, result.materialId]
            );
          }

          const allowAi = useAiRaw === null ? true : String(useAiRaw) !== "false";
          const examMapping = await tryMapCaChunksToActiveExam(
            subjectId,
            result.chunks.map((c) => c.id),
            allowAi
          );
          return NextResponse.json(
            {
              ...result,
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
        }

        if (rawUrl) {
          const result = await ingestCurrentAffairs({
            subjectId,
            subjectTitle: subject.title,
            domain: subject.domain_category,
            userId: effectiveUserId,
            sourceFormat: "url",
            coverageType: coverageType || "clip",
            publicationName: publicationName || undefined,
            language: language || "auto",
            editionDate: editionDate || undefined,
            editionEndDate: editionEndDate || null,
            url: rawUrl,
            title: title || undefined,
            useAi: useAiRaw === null ? undefined : String(useAiRaw) !== "false",
            customThemes,
          });
          const allowAi = useAiRaw === null ? true : String(useAiRaw) !== "false";
          const examMapping = await tryMapCaChunksToActiveExam(
            subjectId,
            result.chunks.map((c) => c.id),
            allowAi
          );
          return NextResponse.json({ ...result, examMapping }, { status: 201 });
        }

        if (rawText) {
          const result = await ingestCurrentAffairs({
            subjectId,
            subjectTitle: subject.title,
            domain: subject.domain_category,
            userId: effectiveUserId,
            sourceFormat: "text",
            coverageType,
            publicationName: publicationName || undefined,
            language: language || "auto",
            editionDate: editionDate || undefined,
            editionEndDate: editionEndDate || null,
            text: rawText,
            title: title || undefined,
            useAi: useAiRaw === null ? undefined : String(useAiRaw) !== "false",
            customThemes,
          });
          const allowAi = useAiRaw === null ? true : String(useAiRaw) !== "false";
          const examMapping = await tryMapCaChunksToActiveExam(
            subjectId,
            result.chunks.map((c) => c.id),
            allowAi
          );
          return NextResponse.json({ ...result, examMapping }, { status: 201 });
        }

        return NextResponse.json(
          { error: "Attach a newspaper file, URL, or article text." },
          { status: 400 }
        );
      }

      const body = (await req.json()) as {
        mode?: "url" | "text";
        sourceFormat?: CaSourceFormat;
        url?: string;
        text?: string;
        title?: string;
        publicationName?: string;
        publication_name?: string;
        language?: string;
        coverageType?: CaCoverageType;
        coverage_type?: CaCoverageType;
        editionDate?: string;
        edition_date?: string;
        editionEndDate?: string;
        edition_end_date?: string;
        useAi?: boolean;
        use_ai?: boolean;
        customThemes?: string[];
      };

      const editionDate = (body.editionDate ?? body.edition_date ?? "").trim();
      const editionEndDate = (
        body.editionEndDate ??
        body.edition_end_date ??
        ""
      ).trim();

      if (editionDate && !isValidIsoDate(editionDate)) {
        return NextResponse.json(
          { error: "Invalid editionDate. Expected YYYY-MM-DD." },
          { status: 400 }
        );
      }
      if (editionEndDate && !isValidIsoDate(editionEndDate)) {
        return NextResponse.json(
          { error: "Invalid editionEndDate. Expected YYYY-MM-DD." },
          { status: 400 }
        );
      }

      const publicationName = (
        body.publicationName ??
        body.publication_name ??
        ""
      ).trim();
      const coverageType = normalizeCoverageType(
        body.coverageType ?? body.coverage_type
      );

      if (body.mode === "url" || body.sourceFormat === "url" || body.url?.trim()) {
        if (!body.url?.trim()) {
          return NextResponse.json(
            { error: "Article URL is required." },
            { status: 400 }
          );
        }
        const result = await ingestCurrentAffairs({
          subjectId,
          subjectTitle: subject.title,
          domain: subject.domain_category,
          userId: effectiveUserId,
          sourceFormat: "url",
          coverageType: body.coverageType || body.coverage_type || "clip",
          publicationName: publicationName || undefined,
          language: body.language || "auto",
          editionDate: editionDate || undefined,
          editionEndDate: editionEndDate || null,
          url: body.url.trim(),
          title: body.title?.trim() || undefined,
          useAi: body.useAi ?? body.use_ai,
          customThemes: body.customThemes,
        });
        const allowAi = (body.useAi ?? body.use_ai) !== false;
        const examMapping = await tryMapCaChunksToActiveExam(
          subjectId,
          result.chunks.map((c) => c.id),
          allowAi
        );
        return NextResponse.json({ ...result, examMapping }, { status: 201 });
      }

      if (body.text?.trim()) {
        const result = await ingestCurrentAffairs({
          subjectId,
          subjectTitle: subject.title,
          domain: subject.domain_category,
          userId: effectiveUserId,
          sourceFormat: "text",
          coverageType,
          publicationName: publicationName || undefined,
          language: body.language || "auto",
          editionDate: editionDate || undefined,
          editionEndDate: editionEndDate || null,
          text: body.text.trim(),
          title: body.title?.trim() || undefined,
          useAi: body.useAi ?? body.use_ai,
          customThemes: body.customThemes,
        });
        const allowAi = (body.useAi ?? body.use_ai) !== false;
        const examMapping = await tryMapCaChunksToActiveExam(
          subjectId,
          result.chunks.map((c) => c.id),
          allowAi
        );
        return NextResponse.json({ ...result, examMapping }, { status: 201 });
      }

      return NextResponse.json(
        { error: "Provide a valid file, url, or text payload." },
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
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
