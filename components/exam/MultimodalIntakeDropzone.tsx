"use client";

import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  FileImage,
  FileText,
  Flame,
  Link2,
  Loader2,
  Sparkles,
  Trash2,
  Type,
  UploadCloud,
} from "lucide-react";
import type {
  IntakeKind,
  MultimodalIntakeResult,
} from "@/types/study-studio-v6-5";
import {
  CHUNK_INTAKE_UPLOAD_BYTES,
  DIRECT_INTAKE_UPLOAD_BYTES,
  MAX_INTAKE_FILE_BYTES,
  buildFileTooLargeMessage,
  formatBytesMb,
} from "@/lib/exam/intake-constants";
import { reportClientError } from "@/lib/errors/client-reporter";

export interface MultimodalIntakeDropzoneProps {
  examName?: string;
  trackId?: string | null;
  uploadedResults: MultimodalIntakeResult[];
  onIntakeParsed: (result: MultimodalIntakeResult) => void;
  onRemoveResult?: (index: number) => void;
}

type DropzoneTab = Extract<IntakeKind, "syllabus" | "past_paper" | "timetable">;

const ACCEPTED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);
const ACCEPTED_EXT_RE = /\.(png|jpe?g|webp|pdf)$/i;

function createChunkUploadId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `intake_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `intake_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 12)}`;
}

async function readIntakeErrorMessage(
  res: Response,
  fallbackContext: string,
  fileName?: string,
  fileSizeBytes?: number | null
): Promise<string> {
  const rawText = await res.text().catch(() => "");
  let parsedError: string | null = null;
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown };
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        parsedError = parsed.error.trim();
      }
    } catch {
      // Ignore malformed JSON from upstream proxy error pages.
    }
  }
  if (res.status === 413) {
    return (
      parsedError ||
      buildFileTooLargeMessage(fileName || "file", fileSizeBytes)
    );
  }
  if (parsedError) return parsedError;
  return `${fallbackContext} (${res.status}).`;
}

const INTAKE_TABS: Array<{
  id: DropzoneTab;
  label: string;
  helper: string;
  Icon: typeof BookOpen;
}> = [
  {
    id: "syllabus",
    label: "Syllabus",
    helper: "Extract units, chapters, and topic weights from a syllabus PDF, photo, URL, or text.",
    Icon: BookOpen,
  },
  {
    id: "past_paper",
    label: "Past / Sample Papers",
    helper: "Analyze past/sample questions to boost high-frequency exam topics and extract sample Qs.",
    Icon: Flame,
  },
  {
    id: "timetable",
    label: "Timetable / Date-Sheet",
    helper: "Extract exam dates, unit-test windows, and milestone schedules from a date-sheet.",
    Icon: CalendarDays,
  },
];

const KIND_LABELS: Record<IntakeKind, string> = {
  syllabus: "Syllabus",
  past_paper: "Past / Sample Paper",
  timetable: "Timetable / Date-Sheet",
  notification: "Notification",
};

function unwrapIntakeResponse(payload: unknown): MultimodalIntakeResult | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidate =
    obj.result && typeof obj.result === "object"
      ? (obj.result as MultimodalIntakeResult)
      : (obj as unknown as MultimodalIntakeResult);
  if (
    candidate &&
    typeof candidate.intakeKind === "string" &&
    Array.isArray(candidate.syllabusNodes)
  ) {
    return candidate;
  }
  return null;
}

function isSupportedFile(file: File): boolean {
  if (file.type && ACCEPTED_MIME_TYPES.has(file.type.toLowerCase())) {
    return true;
  }
  return ACCEPTED_EXT_RE.test(file.name);
}

export function MultimodalIntakeDropzone({
  examName,
  trackId = null,
  uploadedResults,
  onIntakeParsed,
  onRemoveResult,
}: MultimodalIntakeDropzoneProps) {
  const baseId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<DropzoneTab>("syllabus");
  const [dragActive, setDragActive] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [pastedText, setPastedText] = useState("");
  const [submittingMode, setSubmittingMode] = useState<
    "file" | "url" | "text" | null
  >(null);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileUploadLockRef = useRef(false);

  const activeTabMeta =
    INTAKE_TABS.find((t) => t.id === activeTab) ?? INTAKE_TABS[0];
  const busy = submittingMode !== null;

  async function submitFile(file: File) {
    if (fileUploadLockRef.current || busy) {
      return;
    }
    setErrorMsg(null);

    if (!isSupportedFile(file)) {
      setErrorMsg(
        `Unsupported file "${file.name}". Please upload PNG, JPEG, WebP, or PDF.`
      );
      return;
    }
    if (file.size <= 0) {
      setErrorMsg(`File "${file.name}" is empty.`);
      return;
    }
    if (file.size > MAX_INTAKE_FILE_BYTES) {
      const msg = buildFileTooLargeMessage(file.name, file.size);
      setErrorMsg(msg);
      reportClientError({
        source: "ui_error",
        statusCode: 413,
        feature: "multimodal_intake",
        endpoint: "/api/exam-catalog/parse-intake",
        message: msg,
        detail: { fileName: file.name, sizeBytes: file.size },
      });
      return;
    }

    fileUploadLockRef.current = true;
    setSubmittingMode("file");
    setUploadProgress(null);

    let stagedUploadId: string | null = null;
    try {
      const isPdf =
        file.type.toLowerCase() === "application/pdf" ||
        file.name.toLowerCase().endsWith(".pdf");
      const resolvedMime =
        file.type || (isPdf ? "application/pdf" : "application/octet-stream");

      let res: Response;
      if (file.size > DIRECT_INTAKE_UPLOAD_BYTES) {
        const uploadId = createChunkUploadId();
        stagedUploadId = uploadId;
        const totalChunks = Math.ceil(file.size / CHUNK_INTAKE_UPLOAD_BYTES);

        for (let idx = 0; idx < totalChunks; idx++) {
          setUploadProgress(
            `Uploading "${file.name}" (${formatBytesMb(file.size)}) · part ${
              idx + 1
            }/${totalChunks}…`
          );
          const start = idx * CHUNK_INTAKE_UPLOAD_BYTES;
          const end = Math.min(file.size, start + CHUNK_INTAKE_UPLOAD_BYTES);
          const chunkFd = new FormData();
          chunkFd.append("uploadId", uploadId);
          chunkFd.append("chunkIndex", String(idx));
          chunkFd.append("totalChunks", String(totalChunks));
          chunkFd.append("fileName", file.name);
          chunkFd.append("mimeType", resolvedMime);
          chunkFd.append("chunk", file.slice(start, end), file.name);

          const chunkRes = await fetch("/api/exam-catalog/parse-intake/chunk", {
            method: "POST",
            body: chunkFd,
          });
          if (!chunkRes.ok) {
            throw new Error(
              await readIntakeErrorMessage(
                chunkRes,
                `Failed to upload part ${idx + 1} of "${file.name}"`,
                file.name,
                file.size
              )
            );
          }
        }

        setUploadProgress(`Parsing "${file.name}" (${formatBytesMb(file.size)})…`);
        res = await fetch("/api/exam-catalog/parse-intake", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stagedUploadId: uploadId,
            intakeKind: activeTab,
            sourceType: isPdf ? "pdf" : "image",
            fileName: file.name,
            mimeType: resolvedMime,
            ...(trackId ? { trackId } : {}),
            ...(examName?.trim() ? { examName: examName.trim() } : {}),
          }),
        });
        stagedUploadId = null;
      } else {
        setUploadProgress(`Parsing "${file.name}"…`);
        const formData = new FormData();
        formData.append("file", file);
        formData.append("intakeKind", activeTab);
        formData.append("sourceType", isPdf ? "pdf" : "image");
        if (trackId) {
          formData.append("trackId", trackId);
        }
        if (examName && examName.trim()) {
          formData.append("examName", examName.trim());
        }

        res = await fetch("/api/exam-catalog/parse-intake", {
          method: "POST",
          body: formData,
        });
      }

      if (!res.ok) {
        throw new Error(
          await readIntakeErrorMessage(
            res,
            `Failed to parse "${file.name}"`,
            file.name,
            file.size
          )
        );
      }

      const data = (await res.json().catch(() => null)) as
        | { result?: MultimodalIntakeResult; error?: string }
        | null;
      const parsed = unwrapIntakeResponse(data);
      if (!parsed) {
        throw new Error("Unexpected response from intake parser.");
      }
      onIntakeParsed(parsed);
    } catch (err: unknown) {
      if (stagedUploadId) {
        void fetch(
          `/api/exam-catalog/parse-intake/chunk?uploadId=${encodeURIComponent(
            stagedUploadId
          )}`,
          { method: "DELETE" }
        ).catch(() => undefined);
      }
      setErrorMsg(
        err instanceof Error ? err.message : "Could not parse uploaded file."
      );
    } finally {
      fileUploadLockRef.current = false;
      setSubmittingMode(null);
      setUploadProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function submitUrl() {
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setErrorMsg("Enter a valid http(s) link before parsing.");
      return;
    }
    try {
      const parsedUrl = new URL(trimmed);
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        setErrorMsg("Direct link URL must start with http:// or https://.");
        return;
      }
    } catch {
      setErrorMsg("Enter a valid URL starting with http:// or https://.");
      return;
    }

    setSubmittingMode("url");
    setErrorMsg(null);
    try {
      const res = await fetch("/api/exam-catalog/parse-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intakeKind: activeTab,
          sourceType: "url",
          sourceUrl: trimmed,
          ...(trackId ? { trackId } : {}),
          ...(examName?.trim() ? { examName: examName.trim() } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { result?: MultimodalIntakeResult; error?: string }
        | null;

      if (!res.ok) {
        throw new Error(data?.error || `Failed to parse URL (${res.status}).`);
      }
      const parsed = unwrapIntakeResponse(data);
      if (!parsed) {
        throw new Error("Unexpected response from intake parser.");
      }
      setUrlInput("");
      onIntakeParsed(parsed);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not parse direct link."
      );
    } finally {
      setSubmittingMode(null);
    }
  }

  async function submitText() {
    const trimmed = pastedText.trim();
    if (!trimmed) {
      setErrorMsg("Paste syllabus units, paper excerpts, or date-sheet lines first.");
      return;
    }

    setSubmittingMode("text");
    setErrorMsg(null);
    try {
      const res = await fetch("/api/exam-catalog/parse-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intakeKind: activeTab,
          sourceType: "text",
          rawText: trimmed,
          ...(trackId ? { trackId } : {}),
          ...(examName?.trim() ? { examName: examName.trim() } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { result?: MultimodalIntakeResult; error?: string }
        | null;

      if (!res.ok) {
        throw new Error(data?.error || `Failed to parse text (${res.status}).`);
      }
      const parsed = unwrapIntakeResponse(data);
      if (!parsed) {
        throw new Error("Unexpected response from intake parser.");
      }
      setPastedText("");
      onIntakeParsed(parsed);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not parse pasted text."
      );
    } finally {
      setSubmittingMode(null);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (file) {
      void submitFile(file);
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
    if (busy) return;
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void submitFile(file);
    }
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!busy && !dragActive) {
      setDragActive(true);
    }
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
  }

  const fileInputId = `${baseId}-file`;
  const urlInputId = `${baseId}-url`;
  const textInputId = `${baseId}-text`;

  return (
    <section
      aria-label="Multimodal Syllabus and Past-Paper Intake"
      className="space-y-4 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Multimodal Exam Intake
          </div>
          <p className="mt-0.5 text-xs text-[#57534e]">
            Upload syllabus PDFs/screenshots, past papers, or date-sheets{examName ? ` for ${examName}` : ""}.
          </p>
        </div>
        <span className="rounded-full border border-[#d6cfc4] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#57534e]">
          {uploadedResults.length} parsed
        </span>
      </div>

      {/* 3 Mode Tabs */}
      <div
        role="tablist"
        aria-label="Intake document type"
        className="grid grid-cols-1 gap-1.5 sm:grid-cols-3"
      >
        {INTAKE_TABS.map(({ id, label, Icon }) => {
          const isSelected = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => {
                setActiveTab(id);
                setErrorMsg(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                isSelected
                  ? "border-[#9a3412] bg-[#9a3412] text-white shadow-xs"
                  : "border-[#e5dfd5] bg-white text-[#57534e] hover:border-[#9a3412]/40 hover:text-[#1c1917]"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      <p className="text-xs text-[#57534e]">{activeTabMeta.helper}</p>

      {/* File Dropzone */}
      <div
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        className={`relative rounded-xl border-2 border-dashed p-4 text-center transition-colors ${
          dragActive
            ? "border-[#0f766e] bg-teal-50/70"
            : "border-[#d6cfc4] bg-white hover:border-[#9a3412]/50"
        }`}
      >
        <input
          ref={fileInputRef}
          id={fileInputId}
          type="file"
          accept="image/png,image/jpeg,image/webp,application/pdf,.png,.jpg,.jpeg,.webp,.pdf"
          onChange={handleFileChange}
          disabled={busy}
          className="hidden"
          tabIndex={-1}
        />
        <div className="mx-auto flex max-w-md flex-col items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e5dfd5] bg-[#faf8f5] text-[#9a3412]">
            {submittingMode === "file" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <UploadCloud className="h-4 w-4" aria-hidden="true" />
            )}
          </div>
          <div className="text-xs text-[#1c1917]">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setErrorMsg(null);
                if (fileInputRef.current) {
                  fileInputRef.current.value = "";
                  fileInputRef.current.click();
                }
              }}
              className="cursor-pointer font-semibold text-[#0f766e] hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              Choose a file
            </button>{" "}
            <span className="text-[#57534e]">or drag &amp; drop here</span>
          </div>
          {uploadProgress && (
            <p
              role="status"
              aria-live="polite"
              className="text-[11px] font-medium text-[#9a3412]"
            >
              {uploadProgress}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-[#57534e]">
            <span className="inline-flex items-center gap-1">
              <FileImage className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
              PNG / JPEG / WebP
            </span>
            <span>·</span>
            <span className="inline-flex items-center gap-1">
              <FileText className="h-3 w-3 text-[#0f766e]" aria-hidden="true" />
              PDF (max 15 MB)
            </span>
          </div>
        </div>
      </div>

      {/* Direct Link URL + Pasted Text */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <label
            htmlFor={urlInputId}
            className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]"
          >
            <Link2 className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            Direct Link URL
          </label>
          <div className="mt-2 flex items-center gap-2">
            <input
              id={urlInputId}
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              disabled={busy}
              placeholder="https://example.edu/syllabus-or-datesheet.pdf"
              className="min-w-0 flex-1 rounded-lg border border-[#d6cfc4] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#0f766e] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void submitUrl()}
              disabled={busy || !urlInput.trim()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#0f766e] bg-[#0f766e] px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#115e59] disabled:opacity-50"
            >
              {submittingMode === "url" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                "Parse URL"
              )}
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <label
            htmlFor={textInputId}
            className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]"
          >
            <Type className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Paste Text / Date-Sheet
          </label>
          <div className="mt-2 space-y-2">
            <textarea
              id={textInputId}
              rows={2}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              disabled={busy}
              placeholder="Paste syllabus modules, PYQ topic frequency, or timetable rows..."
              className="w-full resize-y rounded-lg border border-[#d6cfc4] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void submitText()}
                disabled={busy || !pastedText.trim()}
                className="inline-flex items-center gap-1 rounded-lg border border-[#9a3412] bg-[#9a3412] px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-50"
              >
                {submittingMode === "text" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  "Parse Text"
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
        >
          <AlertTriangle
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9a3412]"
            aria-hidden="true"
          />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Parsed Results List */}
      {uploadedResults.length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            Parsed Intake Artifacts ({uploadedResults.length})
          </p>
          <ul className="space-y-2">
            {uploadedResults.map((res, idx) => {
              const unitCount = res.syllabusNodes.length;
              const boostCount = res.topicWeightBoosts.length;
              const milestoneCount = Math.max(
                res.milestones.length,
                res.detectedDates.length
              );
              const sourceLabel =
                res.fileName || res.sourceUrl || `Pasted ${res.sourceType}`;

              return (
                <li
                  key={`${res.intakeId ?? idx}-${sourceLabel}`}
                  className="rounded-lg border border-[#e5dfd5] bg-white p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-orange-200 bg-[#fff7ed] px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                          {KIND_LABELS[res.intakeKind]}
                        </span>
                        <span className="rounded-full border border-[#d6cfc4] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium uppercase text-[#57534e]">
                          {res.sourceType}
                        </span>
                        <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-[#0f766e]">
                          {res.modelUsed}
                        </span>
                        <span className="truncate text-xs font-semibold text-[#1c1917]">
                          {sourceLabel}
                        </span>
                      </div>
                      {res.summary && (
                        <p className="text-xs text-[#57534e]">{res.summary}</p>
                      )}
                    </div>

                    {onRemoveResult && (
                      <button
                        type="button"
                        onClick={() => onRemoveResult(idx)}
                        aria-label={`Remove ${sourceLabel}`}
                        className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#57534e] transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-800"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        Remove
                      </button>
                    )}
                  </div>

                  {/* Extraction Count Badges */}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                      {unitCount} units extracted
                    </span>
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-[#9a3412]">
                      {boostCount} high-weight PYQ topics boosted
                    </span>
                    <span className="rounded-full border border-[#d6cfc4] bg-[#faf8f5] px-2.5 py-0.5 text-[11px] font-semibold text-[#1c1917]">
                      {milestoneCount} milestone dates found
                    </span>
                    {res.sampleQuestions.length > 0 && (
                      <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold text-sky-800">
                        {res.sampleQuestions.length} sample questions
                      </span>
                    )}
                  </div>

                  {res.warnings.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-[11px] text-[#9a3412]">
                      {res.warnings.map((w, wIdx) => (
                        <li key={wIdx} className="flex items-center gap-1">
                          <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>{w}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
