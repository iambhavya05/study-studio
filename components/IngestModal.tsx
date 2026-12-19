"use client";

import { useState } from "react";
import {
  FileText,
  Globe,
  ImageIcon,
  Loader2,
  Sparkles,
  Type,
  Video,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import {
  CHUNK_INTAKE_UPLOAD_BYTES,
  DIRECT_INTAKE_UPLOAD_BYTES,
  MAX_INTAKE_FILE_BYTES,
  buildFileTooLargeMessage,
  formatBytesMb,
} from "@/lib/exam/intake-constants";
import type { LanguageMode, OcrFallbackMode } from "@/types/study-studio-v4";

type IngestTab =
  | "file"
  | "image"
  | "youtube"
  | "website"
  | "related"
  | "manual";

export interface IngestModalProps {
  open: boolean;
  onClose: () => void;
  subjectId: string;
  onIngested: () => void;
  onMissingApiKey: () => void;
  initialFile?: File | null;
  replaceMaterialId?: string | null;
  replaceMaterialTitle?: string | null;
  initialLanguageMode?: LanguageMode;
}

const TABS: { id: IngestTab; label: string; Icon: typeof FileText }[] = [
  { id: "file", label: "PDF / Doc", Icon: FileText },
  { id: "image", label: "Page OCR", Icon: ImageIcon },
  { id: "youtube", label: "YouTube", Icon: Video },
  { id: "website", label: "Website", Icon: Globe },
  { id: "related", label: "Related", Icon: Sparkles },
  { id: "manual", label: "Paste Text", Icon: Type },
];

const LANGUAGE_MODES: { value: LanguageMode; label: string }[] = [
  { value: "bilingual", label: "Bilingual (EN + HI)" },
  { value: "english_only", label: "English Only" },
  { value: "hindi_only", label: "Hindi Only" },
];

const OCR_FALLBACK_MODES: {
  value: OcrFallbackMode;
  label: string;
  hint: string;
}[] = [
  {
    value: "off",
    label: "Off (Fastest)",
    hint: "Uses fast offline text & legacy Hindi font decoding (no OCR).",
  },
  {
    value: "tesseract_local",
    label: "Local Tesseract (hin+eng)",
    hint: "Runs offline Tesseract OCR (hin+eng) on pages flagged with garbled/mojibake text.",
  },
  {
    value: "gemini_vision",
    label: "Gemini Vision OCR",
    hint: "Uses Gemini Vision OCR on scanned or garbled pages (requires an API key in Settings).",
  },
];

function isChunkableFile(f: File): boolean {
  const lower = f.name.toLowerCase();
  const mime = (f.type || "").split(";")[0].trim().toLowerCase();
  return (
    mime === "application/pdf" ||
    lower.endsWith(".pdf") ||
    mime === "image/png" ||
    mime === "image/jpeg" ||
    mime === "image/jpg" ||
    mime === "image/webp" ||
    /\.(png|jpe?g|webp)$/.test(lower)
  );
}

function makeUploadId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ing_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `ing_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

async function parseJsonSafe(
  res: Response
): Promise<{ error?: string; code?: string }> {
  const text = await res.text();
  if (text.trim().startsWith("{")) {
    try {
      return JSON.parse(text) as { error?: string; code?: string };
    } catch {
      return {};
    }
  }
  if (res.status === 413) {
    return {
      error:
        "File exceeded the server upload size limit (4.5 MB per direct request). Split or compress the PDF into parts under 15 MB.",
    };
  }
  if (res.status === 502 || res.status === 504) {
    return {
      error:
        "The server timed out while processing this file. Try a smaller PDF (under 15 MB) with OCR Off.",
    };
  }
  return text.trim() ? { error: text.trim().slice(0, 220) } : {};
}

export function IngestModal({
  open,
  onClose,
  subjectId,
  onIngested,
  onMissingApiKey,
  initialFile = null,
  replaceMaterialId = null,
  replaceMaterialTitle = null,
  initialLanguageMode = "bilingual",
}: IngestModalProps) {
  const isReplaceMode = Boolean(replaceMaterialId);

  const [tab, setTab] = useState<IngestTab>(() =>
    initialFile?.type.startsWith("image/") ? "image" : "file"
  );
  const [title, setTitle] = useState(replaceMaterialTitle || "");
  const [file, setFile] = useState<File | null>(initialFile);
  const [languageMode, setLanguageMode] =
    useState<LanguageMode>(initialLanguageMode);
  const [ocrFallback, setOcrFallback] = useState<OcrFallbackMode>("off");
  const [keepUserAnnotations, setKeepUserAnnotations] = useState(true);
  const [url, setUrl] = useState("");
  const [skipYoutubeTranscript, setSkipYoutubeTranscript] = useState(false);
  const [relatedMode, setRelatedMode] = useState<"topic" | "urls">("topic");
  const [topicQuery, setTopicQuery] = useState("");
  const [urlListText, setUrlListText] = useState("");
  const [manualText, setManualText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [prevSyncProps, setPrevSyncProps] = useState({
    open,
    initialFile,
    replaceMaterialId,
    replaceMaterialTitle,
    initialLanguageMode,
  });

  if (
    prevSyncProps.open !== open ||
    prevSyncProps.initialFile !== initialFile ||
    prevSyncProps.replaceMaterialId !== replaceMaterialId ||
    prevSyncProps.replaceMaterialTitle !== replaceMaterialTitle ||
    prevSyncProps.initialLanguageMode !== initialLanguageMode
  ) {
    setPrevSyncProps({
      open,
      initialFile,
      replaceMaterialId,
      replaceMaterialTitle,
      initialLanguageMode,
    });
    if (open) {
      if (initialFile) {
        setFile(initialFile);
        setTab(initialFile.type.startsWith("image/") ? "image" : "file");
      } else if (prevSyncProps.initialFile && !initialFile) {
        setFile(null);
      }
      if (replaceMaterialTitle !== null) {
        setTitle(replaceMaterialTitle);
      }
      if (prevSyncProps.initialLanguageMode !== initialLanguageMode) {
        setLanguageMode(initialLanguageMode);
      }
      setError(null);
    }
  }

  function resetFields() {
    setTitle("");
    setFile(null);
    setLanguageMode(initialLanguageMode);
    setOcrFallback("off");
    setKeepUserAnnotations(true);
    setUrl("");
    setSkipYoutubeTranscript(false);
    setTopicQuery("");
    setUrlListText("");
    setManualText("");
    setUploadStatus(null);
    setError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setUploadStatus(null);
    setError(null);
    let stagedUploadId: string | null = null;

    try {
      let res: Response;

      if (isReplaceMode && replaceMaterialId) {
        const fd = new FormData();
        if (tab === "file" || tab === "image") {
          if (!file) {
            throw new Error(
              tab === "image"
                ? "Select a page or slide image to OCR."
                : "Select a PDF, DOCX, TXT, or Markdown file."
            );
          }
          if (file.size > DIRECT_INTAKE_UPLOAD_BYTES) {
            throw new Error(
              `File "${file.name}" (${formatBytesMb(file.size)}) exceeds the 4 MB direct replacement limit. Compress or split it, or delete and ingest a smaller part.`
            );
          }
          fd.append("file", file);
        } else if (tab === "youtube" || tab === "website") {
          if (!url.trim()) {
            throw new Error("Enter a replacement URL.");
          }
          fd.append("url", url.trim());
        } else if (tab === "manual") {
          if (!manualText.trim()) {
            throw new Error("Paste replacement text.");
          }
          fd.append("text", manualText);
        } else {
          throw new Error(
            "Batch related imports cannot replace a single material. Use PDF/Doc, Page OCR, YouTube, Website, or Paste Text."
          );
        }

        if (title.trim()) fd.append("title", title.trim());
        fd.append("languageMode", languageMode);
        fd.append("ocrFallback", ocrFallback);
        fd.append(
          "keepUserAnnotations",
          keepUserAnnotations ? "true" : "false"
        );

        res = await fetch(`/api/materials/${replaceMaterialId}/replace`, {
          method: "PUT",
          body: fd,
        });
      } else if (tab === "file" || tab === "image") {
        if (!file) {
          throw new Error(
            tab === "image"
              ? "Select a page or slide image to OCR."
              : "Select a PDF, DOCX, TXT, or Markdown file."
          );
        }
        if (file.size > MAX_INTAKE_FILE_BYTES) {
          throw new Error(buildFileTooLargeMessage(file.name, file.size));
        }

        if (file.size > DIRECT_INTAKE_UPLOAD_BYTES) {
          if (!isChunkableFile(file)) {
            throw new Error(
              `File "${file.name}" (${formatBytesMb(file.size)}) exceeds the 4 MB direct upload limit for DOCX/TXT/MD files. Convert to PDF (up to 15 MB) or paste text in sections.`
            );
          }

          const uploadId = makeUploadId();
          stagedUploadId = uploadId;
          const totalChunks = Math.ceil(file.size / CHUNK_INTAKE_UPLOAD_BYTES);
          const mimeType = file.type || "application/pdf";

          for (let idx = 0; idx < totalChunks; idx++) {
            setUploadStatus(`Uploading part ${idx + 1} of ${totalChunks}…`);
            const start = idx * CHUNK_INTAKE_UPLOAD_BYTES;
            const end = Math.min(file.size, start + CHUNK_INTAKE_UPLOAD_BYTES);
            const slice = file.slice(start, end, mimeType);
            const chunkFd = new FormData();
            chunkFd.append("uploadId", uploadId);
            chunkFd.append("chunkIndex", String(idx));
            chunkFd.append("totalChunks", String(totalChunks));
            chunkFd.append("fileName", file.name);
            chunkFd.append("mimeType", mimeType);
            chunkFd.append("chunk", slice, file.name);

            const chunkRes = await fetch("/api/exam-catalog/parse-intake/chunk", {
              method: "POST",
              body: chunkFd,
            });
            if (!chunkRes.ok) {
              const chunkErr = await parseJsonSafe(chunkRes);
              throw new Error(
                chunkErr.error ||
                  `Upload part ${idx + 1} of ${totalChunks} failed (HTTP ${chunkRes.status}).`
              );
            }
          }

          setUploadStatus("Extracting text & building chunks…");
          res = await fetch(`/api/subjects/${subjectId}/ingest`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "staged_file",
              stagedUploadId: uploadId,
              title: title.trim() || undefined,
              languageMode: tab === "file" ? languageMode : undefined,
              ocrFallback: tab === "file" ? ocrFallback : undefined,
            }),
          });
          stagedUploadId = null;
        } else {
          const fd = new FormData();
          fd.append("file", file);
          if (title.trim()) fd.append("title", title.trim());
          if (tab === "file") {
            fd.append("languageMode", languageMode);
            fd.append("ocrFallback", ocrFallback);
          }
          res = await fetch(`/api/subjects/${subjectId}/ingest`, {
            method: "POST",
            body: fd,
          });
        }
      } else if (tab === "youtube") {
        res = await fetch(`/api/subjects/${subjectId}/ingest`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "youtube",
            url: url.trim(),
            title: title.trim() || undefined,
            skipTranscript: skipYoutubeTranscript,
          }),
        });
      } else if (tab === "website") {
        res = await fetch(`/api/subjects/${subjectId}/ingest`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "website",
            url: url.trim(),
            title: title.trim() || undefined,
          }),
        });
      } else if (tab === "related") {
        if (relatedMode === "topic") {
          res = await fetch(`/api/subjects/${subjectId}/ingest`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "web_import_topic",
              topicQuery: topicQuery.trim(),
              title: title.trim() || undefined,
            }),
          });
        } else {
          const urls = urlListText
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          res = await fetch(`/api/subjects/${subjectId}/ingest`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "web_import_urls",
              urls,
            }),
          });
        }
      } else {
        res = await fetch(`/api/subjects/${subjectId}/ingest`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "manual",
            title: title.trim() || undefined,
            text: manualText,
          }),
        });
      }

      const data = await parseJsonSafe(res);
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onClose();
          onMissingApiKey();
          return;
        }
        throw new Error(data.error || `Ingestion failed (HTTP ${res.status}).`);
      }

      resetFields();
      onIngested();
      onClose();
    } catch (err) {
      if (stagedUploadId) {
        void fetch(
          `/api/exam-catalog/parse-intake/chunk?uploadId=${encodeURIComponent(stagedUploadId)}`,
          { method: "DELETE" }
        ).catch(() => undefined);
      }
      setError(err instanceof Error ? err.message : "Ingestion failed.");
    } finally {
      setUploadStatus(null);
      setSubmitting(false);
    }
  }

  const visibleTabs = isReplaceMode
    ? TABS.filter((t) => t.id !== "related")
    : TABS;

  const selectedOcrHint =
    OCR_FALLBACK_MODES.find((m) => m.value === ocrFallback)?.hint || "";

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      closeOnBackdrop={false}
      title={isReplaceMode ? "Replace Study Material" : "Ingest Study Material"}
      subtitle={
        isReplaceMode
          ? "Re-upload or update this source and regenerate its chunks cleanly."
          : "Extracted text is automatically converted into Markdown and segmented into 300–600 word bite-sized chunks."
      }
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-4">
        <div
          role="tablist"
          aria-label="Ingestion sources"
          className="flex flex-wrap gap-1 border-b border-[#e5dfd5]"
        >
          {visibleTabs.map(({ id, label, Icon }) => {
            const selected = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setTab(id);
                  setError(null);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-[#57534e] transition-colors hover:text-[#1c1917] sm:px-3 sm:py-2.5"
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                {label}
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {tab !== "related" || relatedMode === "topic" ? (
            <div>
              <label
                htmlFor="ingest-title"
                className="mb-1 block text-xs font-medium text-[#57534e]"
              >
                Source Title (optional — auto-detected if blank)
              </label>
              <input
                id="ingest-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Chapter 4 — Glomerular Filtration"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
          ) : null}

          {tab === "file" && (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="ingest-doc-file"
                  className="mb-1.5 block text-sm font-medium text-[#1c1917]"
                >
                  Upload Document (.pdf, .docx, .txt, .md)
                </label>
                <input
                  id="ingest-doc-file"
                  type="file"
                  accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="block w-full rounded-lg border border-dashed border-[#d6cbbd] bg-[#faf8f5] p-4 text-sm text-[#57534e] file:mr-4 file:rounded-md file:border-0 file:bg-[#1c1917] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-[#292524]"
                />
                {file && (
                  <p className="mt-1.5 text-xs font-medium text-[#1c1917]">
                    Selected: {file.name} ({formatBytesMb(file.size)})
                  </p>
                )}
                {file && file.size > MAX_INTAKE_FILE_BYTES && (
                  <p className="mt-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                    This file exceeds the 15 MB cloud upload limit. Compress it
                    or split it into smaller PDF parts (&lt; 15 MB each) before
                    ingesting.
                  </p>
                )}
                {file &&
                  !isReplaceMode &&
                  isChunkableFile(file) &&
                  file.size > DIRECT_INTAKE_UPLOAD_BYTES &&
                  file.size <= MAX_INTAKE_FILE_BYTES && (
                    <p className="mt-1.5 rounded-lg border border-teal-200 bg-teal-50/70 px-2.5 py-1.5 text-xs text-[#0f766e]">
                      Large file detected — will upload automatically in 1.5 MB
                      chunks.
                    </p>
                  )}
                <p className="mt-1.5 text-xs text-[#78716c]">
                  Automatically repairs legacy Hindi PDF fonts (Kruti Dev,
                  DV-TT, Chanakya, Shree-Dev) into clean Unicode Devanagari.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3.5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="ingest-language-filter"
                    className="mb-1 block text-xs font-medium text-[#1c1917]"
                  >
                    Language Filter
                  </label>
                  <select
                    id="ingest-language-filter"
                    value={languageMode}
                    onChange={(e) =>
                      setLanguageMode(e.target.value as LanguageMode)
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  >
                    {LANGUAGE_MODES.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="ingest-ocr-fallback"
                    className="mb-1 block text-xs font-medium text-[#1c1917]"
                  >
                    OCR Fallback
                  </label>
                  <select
                    id="ingest-ocr-fallback"
                    value={ocrFallback}
                    onChange={(e) =>
                      setOcrFallback(e.target.value as OcrFallbackMode)
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  >
                    {OCR_FALLBACK_MODES.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {selectedOcrHint && (
                  <p className="text-[11px] text-[#57534e] sm:col-span-2">
                    {selectedOcrHint}
                  </p>
                )}
              </div>
            </div>
          )}

          {tab === "image" && (
            <div>
              <label
                htmlFor="ingest-image-file"
                className="mb-1.5 block text-sm font-medium text-[#1c1917]"
              >
                Upload Book Page or Slide Image (Gemini Vision OCR)
              </label>
              <input
                id="ingest-image-file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="block w-full rounded-lg border border-dashed border-[#d6cbbd] bg-[#faf8f5] p-4 text-sm text-[#57534e] file:mr-4 file:rounded-md file:border-0 file:bg-[#1c1917] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-[#292524]"
              />
              {file && (
                <p className="mt-1.5 text-xs font-medium text-[#1c1917]">
                  Selected: {file.name} ({formatBytesMb(file.size)})
                </p>
              )}
              <p className="mt-1.5 text-xs text-[#78716c]">
                Uses Gemini Vision to extract clean Markdown headings, lists,
                and tables from photographed pages.
              </p>
            </div>
          )}

          {tab === "youtube" && (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="ingest-youtube-url"
                  className="mb-1.5 block text-sm font-medium text-[#1c1917]"
                >
                  YouTube Video URL
                </label>
                <input
                  id="ingest-youtube-url"
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
                />
                <p className="mt-1.5 text-xs text-[#78716c]">
                  Embeds the video right inside Study Studio and tracks where
                  you left off. If captions are available, segments them into
                  timestamped topic chunks; captionless videos stay watchable
                  with timestamp bookmarks and notes.
                </p>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[#44403c]">
                <input
                  type="checkbox"
                  checked={skipYoutubeTranscript}
                  onChange={(e) => setSkipYoutubeTranscript(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#d6cbbd] accent-[#9a3412]"
                />
                Watch in-app without fetching transcript (video &amp; notes only)
              </label>
            </div>
          )}

          {tab === "website" && (
            <div>
              <label
                htmlFor="ingest-website-url"
                className="mb-1.5 block text-sm font-medium text-[#1c1917]"
              >
                Article / Documentation URL
              </label>
              <input
                id="ingest-website-url"
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://..."
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
              />
              <p className="mt-1.5 text-xs text-[#78716c]">
                Extracts main article text server-side via Readability and
                converts it to clean Markdown.
              </p>
            </div>
          )}

          {tab === "related" && (
            <div className="space-y-3">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setRelatedMode("topic")}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    relatedMode === "topic"
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : "border-[#e5dfd5] text-[#57534e]"
                  }`}
                >
                  Topic Reference Query (AI)
                </button>
                <button
                  type="button"
                  onClick={() => setRelatedMode("urls")}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    relatedMode === "urls"
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : "border-[#e5dfd5] text-[#57534e]"
                  }`}
                >
                  Batch URL List
                </button>
              </div>

              {relatedMode === "topic" ? (
                <div>
                  <label
                    htmlFor="ingest-topic-query"
                    className="mb-1.5 block text-sm font-medium text-[#1c1917]"
                  >
                    Topic Query
                  </label>
                  <input
                    id="ingest-topic-query"
                    type="text"
                    required
                    value={topicQuery}
                    onChange={(e) => setTopicQuery(e.target.value)}
                    placeholder="e.g., Countercurrent multiplier mechanism in loop of Henle"
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
                  />
                  <p className="mt-1.5 text-xs text-[#78716c]">
                    Generates structured, domain-framed reference chapters and
                    chunks tailored to your subject objective.
                  </p>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="ingest-url-list"
                    className="mb-1.5 block text-sm font-medium text-[#1c1917]"
                  >
                    Paste URLs (one per line, up to 10)
                  </label>
                  <textarea
                    id="ingest-url-list"
                    rows={5}
                    required
                    value={urlListText}
                    onChange={(e) => setUrlListText(e.target.value)}
                    placeholder={
                      "https://example.com/article-1\nhttps://example.com/article-2"
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 font-mono text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
                  />
                </div>
              )}
            </div>
          )}

          {tab === "manual" && (
            <div>
              <label
                htmlFor="ingest-manual-text"
                className="mb-1.5 block text-sm font-medium text-[#1c1917]"
              >
                Paste Study Text or Markdown
              </label>
              <textarea
                id="ingest-manual-text"
                rows={7}
                required
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder={
                  "# Chapter 1: Core Principles\n\n## Topic 1.1: Foundations\nPaste your notes, textbook excerpt, or Markdown here..."
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 font-mono text-xs leading-relaxed text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
          )}

          {isReplaceMode && (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs text-[#44403c]">
              <input
                type="checkbox"
                checked={keepUserAnnotations}
                onChange={(e) => setKeepUserAnnotations(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[#d6cbbd] accent-[#9a3412]"
              />
              Keep my Notes, Highlights &amp; Doubts
            </label>
          )}

          {uploadStatus && !error && (
            <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-2 text-xs text-[#0f766e]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              <span>{uploadStatus}</span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-sm font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="bg-ink-cta inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-4 py-2 text-sm font-medium text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {isReplaceMode ? "Replace & Re-chunk" : "Ingest & Chunk"}
            </button>
          </div>
        </form>
      </div>
    </ModalDialog>
  );
}
