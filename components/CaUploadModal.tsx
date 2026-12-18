"use client";

import { useId, useRef, useState } from "react";
import {
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Type,
  Upload,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import type { OcrFallbackMode } from "@/types/study-studio-v4";
import type {
  CaCoverageType,
  CaEntry,
  CaSource,
} from "@/types/study-studio-v6";

export interface CaUploadModalProps {
  open: boolean;
  onClose: () => void;
  subjectId: string;
  initialDate?: string;
  onUploaded: (result: {
    caSource: CaSource;
    entries: CaEntry[];
    extractedMediaCount?: number;
  }) => void;
  onStartEpaperJob?: (params: {
    file: File;
    includeSportPages: boolean;
    editionDate?: string;
    publicationName?: string;
  }) => Promise<void>;
  onMissingApiKey?: () => void;
  onError?: (msg: string) => void;
}

type UploadTab = "pdf" | "image" | "url" | "text";

const UPLOAD_TABS: Array<{ id: UploadTab; label: string; Icon: typeof FileText }> =
  [
    { id: "pdf", label: "PDF / Compilation", Icon: FileText },
    { id: "image", label: "E-Paper Image", Icon: ImageIcon },
    { id: "url", label: "Article URL", Icon: Globe },
    { id: "text", label: "Paste Digest", Icon: Type },
  ];

const QUICK_PUBLICATIONS = [
  "The Hindu",
  "The Indian Express",
  "PIB",
  "Mint",
  "Dainik Jagran",
  "Jansatta",
];

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function CaUploadForm({
  onClose,
  subjectId,
  initialDate,
  onUploaded,
  onStartEpaperJob,
  onMissingApiKey,
  onError,
}: Omit<CaUploadModalProps, "open">) {
  const uid = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<UploadTab>("pdf");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [publicationName, setPublicationName] = useState("");
  const [language, setLanguage] = useState<"auto" | "en" | "hi" | "bilingual">(
    "auto"
  );
  const [coverageType, setCoverageType] = useState<CaCoverageType>("daily");
  const [editionDate, setEditionDate] = useState(initialDate || todayUtc());
  const [editionEndDate, setEditionEndDate] = useState("");
  const [ocrFallback, setOcrFallback] = useState<OcrFallbackMode>("off");
  const [useAi, setUseAi] = useState(true);
  const [includeSportPages, setIncludeSportPages] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [startingEpaperJob, setStartingEpaperJob] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const isPdfFileSelected =
    tab === "pdf" &&
    Boolean(file) &&
    (file!.name.toLowerCase().endsWith(".pdf") ||
      file!.type === "application/pdf");

  async function handleStartEpaperJob() {
    if (!isPdfFileSelected || !file || !onStartEpaperJob) return;
    setLocalError(null);
    setStartingEpaperJob(true);
    try {
      await onStartEpaperJob({
        file,
        includeSportPages,
        editionDate: editionDate || undefined,
        publicationName: publicationName.trim() || undefined,
      });
      onClose();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Failed to start E-Paper Stage A Gate job.";
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setStartingEpaperJob(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalError(null);

    if (tab === "pdf" && !file) {
      setLocalError("Please choose a PDF, DOCX, TXT, or Markdown file.");
      return;
    }
    if (tab === "image" && !file) {
      setLocalError("Please choose a newspaper clipping image (PNG/JPG/WebP).");
      return;
    }
    if (tab === "url" && !url.trim()) {
      setLocalError("Please enter an article URL.");
      return;
    }
    if (tab === "text" && !text.trim()) {
      setLocalError("Please paste newspaper or digest text.");
      return;
    }

    setSubmitting(true);
    try {
      let res: Response;

      if (tab === "pdf" || tab === "image") {
        const fd = new FormData();
        fd.append("file", file!);
        if (publicationName.trim()) {
          fd.append("publicationName", publicationName.trim());
        }
        fd.append("language", language);
        fd.append("coverageType", coverageType);
        if (editionDate) fd.append("editionDate", editionDate);
        if (
          (coverageType === "weekly" || coverageType === "monthly") &&
          editionEndDate
        ) {
          fd.append("editionEndDate", editionEndDate);
        }
        if (title.trim()) fd.append("title", title.trim());
        if (tab === "pdf") fd.append("ocrFallback", ocrFallback);
        if (tab === "image" && text.trim()) fd.append("text", text.trim());
        fd.append("useAi", useAi ? "true" : "false");

        res = await fetch(`/api/subjects/${subjectId}/current-affairs/upload`, {
          method: "POST",
          body: fd,
        });
      } else {
        res = await fetch(`/api/subjects/${subjectId}/current-affairs/upload`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: tab === "url" ? "url" : "text",
            url: tab === "url" ? url.trim() : undefined,
            text: tab === "text" ? text.trim() : undefined,
            title: title.trim() || undefined,
            publicationName: publicationName.trim() || undefined,
            language,
            coverageType: tab === "url" && coverageType === "daily" ? "clip" : coverageType,
            editionDate: editionDate || undefined,
            editionEndDate:
              (coverageType === "weekly" || coverageType === "monthly") &&
              editionEndDate
                ? editionEndDate
                : undefined,
            useAi,
          }),
        });
      }

      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onMissingApiKey?.();
        }
        throw new Error(data.error || "Failed to extract current affairs.");
      }

      onUploaded(data);
      onClose();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to upload edition.";
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div
        role="tablist"
        aria-label="Current affairs source format"
        className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-1 sm:grid-cols-4"
      >
        {UPLOAD_TABS.map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setTab(id);
                setFile(null);
                setLocalError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                active
                  ? "bg-white text-[#1c1917] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <Icon className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* Format-specific primary input */}
      {(tab === "pdf" || tab === "image") && (
        <div className="space-y-2">
          <label
            htmlFor={`${uid}-file`}
            className="block text-xs font-semibold text-[#1c1917]"
          >
            {tab === "pdf"
              ? "Newspaper or Compilation File (.pdf, .docx, .txt, .md)"
              : "E-Paper Clipping Image (.png, .jpg, .webp)"}
          </label>
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-[#d6cbbd] bg-[#faf8f5]/70 p-4">
            <input
              ref={fileInputRef}
              id={`${uid}-file`}
              type="file"
              accept={
                tab === "pdf"
                  ? ".pdf,.docx,.txt,.md,application/pdf"
                  : ".png,.jpg,.jpeg,.webp,.gif,image/*"
              }
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setLocalError(null);
              }}
              className="hidden"
              tabIndex={-1}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              <Upload className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              {file ? "Change File" : "Choose File"}
            </button>
            <span className="min-w-0 flex-1 truncate text-xs text-[#57534e]">
              {file
                ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`
                : tab === "pdf"
                  ? "Supports bilingual English + Devanagari Hindi (including Kruti Dev / DV-TT fonts) and embedded maps/diagrams."
                  : "Extracts text via Vision OCR (when AI key is set) or local Tesseract fallback."}
            </span>
          </div>
          {tab === "image" && (
            <div>
              <label
                htmlFor={`${uid}-img-notes`}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Optional Caption / Transcript Override
              </label>
              <textarea
                id={`${uid}-img-notes`}
                rows={2}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Leave blank to run automatic OCR, or paste headline/text to accompany the clipping…"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
          )}
        </div>
      )}

      {tab === "url" && (
        <div>
          <label
            htmlFor={`${uid}-url`}
            className="mb-1 block text-xs font-semibold text-[#1c1917]"
          >
            Article or PIB Press Release URL
          </label>
          <input
            id={`${uid}-url`}
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.thehindu.com/news/..."
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
        </div>
      )}

      {tab === "text" && (
        <div>
          <label
            htmlFor={`${uid}-text`}
            className="mb-1 block text-xs font-semibold text-[#1c1917]"
          >
            Paste Multi-Article Digest or News Text
          </label>
          <textarea
            id={`${uid}-text`}
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`Paste one or more articles (supports English & हिन्दी):\n\n## [The Hindu] Headline · 2026-03-14\nArticle summary or full text...\n\n## [Indian Express] Second Story · 2026-03-15\n...`}
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs leading-relaxed text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
        </div>
      )}

      {/* Publication, Coverage, Date & Language Metadata */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3.5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label
            htmlFor={`${uid}-pub`}
            className="mb-1 block text-xs font-medium text-[#1c1917]"
          >
            Publication / Source Name{" "}
            <span className="font-normal text-[#78716c]">
              (optional — auto-detects multi-newspaper digests)
            </span>
          </label>
          <input
            id={`${uid}-pub`}
            type="text"
            value={publicationName}
            onChange={(e) => setPublicationName(e.target.value)}
            placeholder="e.g., The Hindu, Indian Express, PIB, Dainik Jagran, Monthly Digest"
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
          <div className="mt-1.5 flex flex-wrap gap-1">
            {QUICK_PUBLICATIONS.map((pub) => (
              <button
                key={pub}
                type="button"
                onClick={() => setPublicationName(pub)}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  publicationName === pub
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#f3efe9]"
                }`}
              >
                {pub}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label
            htmlFor={`${uid}-coverage`}
            className="mb-1 block text-xs font-medium text-[#1c1917]"
          >
            Coverage Type
          </label>
          <select
            id={`${uid}-coverage`}
            value={coverageType}
            onChange={(e) => setCoverageType(e.target.value as CaCoverageType)}
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          >
            <option value="daily">Daily Edition</option>
            <option value="weekly">Weekly Compilation</option>
            <option value="monthly">Monthly Compilation</option>
            <option value="clip">Single Article / Clip</option>
          </select>
        </div>

        <div>
          <label
            htmlFor={`${uid}-lang`}
            className="mb-1 block text-xs font-medium text-[#1c1917]"
          >
            Language
          </label>
          <select
            id={`${uid}-lang`}
            value={language}
            onChange={(e) =>
              setLanguage(e.target.value as "auto" | "en" | "hi" | "bilingual")
            }
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          >
            <option value="auto">Auto-Detect (EN / HI / Bilingual)</option>
            <option value="en">English (en)</option>
            <option value="hi">Hindi Devanagari (hi)</option>
            <option value="bilingual">Bilingual (EN + HI)</option>
          </select>
        </div>

        <div>
          <label
            htmlFor={`${uid}-date`}
            className="mb-1 block text-xs font-medium text-[#1c1917]"
          >
            {coverageType === "weekly" || coverageType === "monthly"
              ? "Default / Start Date"
              : "Edition Date"}
          </label>
          <input
            id={`${uid}-date`}
            type="date"
            value={editionDate}
            onChange={(e) => setEditionDate(e.target.value)}
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
        </div>

        {coverageType === "weekly" || coverageType === "monthly" ? (
          <div>
            <label
              htmlFor={`${uid}-end-date`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Compilation End Date{" "}
              <span className="font-normal text-[#78716c]">(optional)</span>
            </label>
            <input
              id={`${uid}-end-date`}
              type="date"
              value={editionEndDate}
              onChange={(e) => setEditionEndDate(e.target.value)}
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>
        ) : (
          <div>
            <label
              htmlFor={`${uid}-title`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Custom Label{" "}
              <span className="font-normal text-[#78716c]">(optional)</span>
            </label>
            <input
              id={`${uid}-title`}
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Morning Editorial Notes"
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>
        )}

        {tab === "pdf" && (
          <div className="sm:col-span-2">
            <label
              htmlFor={`${uid}-ocr`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Scanned / Garbled Page OCR Fallback
            </label>
            <select
              id={`${uid}-ocr`}
              value={ocrFallback}
              onChange={(e) => setOcrFallback(e.target.value as OcrFallbackMode)}
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            >
              <option value="off">
                Off (Fast text + legacy Kruti Dev / DV-TT Hindi font repair)
              </option>
              <option value="tesseract_local">
                Local Tesseract OCR (hin+eng offline fallback)
              </option>
              <option value="gemini_vision">
                Gemini Vision OCR (for scanned e-paper PDFs)
              </option>
            </select>
          </div>
        )}

        {(coverageType === "weekly" || coverageType === "monthly") && (
          <p className="sm:col-span-2 text-[11px] text-[#57534e]">
            Per-item dates inside weekly/monthly compilations are automatically
            extracted so each story lands on its exact event date on the calendar.
          </p>
        )}

        <div className="sm:col-span-2 flex items-center gap-2 pt-1">
          <input
            id={`${uid}-use-ai`}
            type="checkbox"
            checked={useAi}
            onChange={(e) => setUseAi(e.target.checked)}
            className="h-4 w-4 rounded border-[#d6cbbd] accent-[#9a3412]"
          />
          <label htmlFor={`${uid}-use-ai`} className="text-xs text-[#1c1917]">
            Use AI article segmentation &amp; theme tagging when API key is
            configured (falls back cleanly offline)
          </label>
        </div>

        {tab === "pdf" && (
          <div className="sm:col-span-2 flex items-center gap-2">
            <input
              id={`${uid}-include-sport`}
              type="checkbox"
              checked={includeSportPages}
              onChange={(e) => setIncludeSportPages(e.target.checked)}
              className="h-4 w-4 rounded border-[#d6cbbd] accent-[#9a3412]"
            />
            <label
              htmlFor={`${uid}-include-sport`}
              className="text-xs text-[#1c1917]"
            >
              Include Sport pages
            </label>
          </div>
        )}
      </div>

      {localError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {localError}
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2 border-t border-[#e5dfd5] pt-3">
        <button
          type="button"
          onClick={onClose}
          disabled={submitting || startingEpaperJob}
          className="rounded-lg px-3.5 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] disabled:opacity-50"
        >
          Cancel
        </button>
        {isPdfFileSelected && onStartEpaperJob && (
          <button
            type="button"
            onClick={handleStartEpaperJob}
            disabled={submitting || startingEpaperJob}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412]/40 bg-[#fff7ed] px-3.5 py-2 text-xs font-semibold text-[#9a3412] hover:bg-[#ffedd5] disabled:opacity-50"
          >
            {startingEpaperJob && (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            )}
            Dissect E-Paper (Stage A Gate)
          </button>
        )}
        <button
          type="submit"
          disabled={submitting || startingEpaperJob}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
        >
          {submitting && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          )}
          Extract &amp; Add to Calendar
        </button>
      </div>
    </form>
  );
}

export function CaUploadModal({
  open,
  onClose,
  subjectId,
  initialDate,
  onUploaded,
  onStartEpaperJob,
  onMissingApiKey,
  onError,
}: CaUploadModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      closeOnBackdrop={false}
      title="Upload Newspaper, Compilation, or News Clip"
      subtitle="Automatically extracts dates, publications, themes, issue threads, diagrams, and full reader chunks."
      maxWidthClass="max-w-2xl"
    >
      {open && (
        <CaUploadForm
          onClose={onClose}
          subjectId={subjectId}
          initialDate={initialDate}
          onUploaded={onUploaded}
          onStartEpaperJob={onStartEpaperJob}
          onMissingApiKey={onMissingApiKey}
          onError={onError}
        />
      )}
    </ModalDialog>
  );
}
