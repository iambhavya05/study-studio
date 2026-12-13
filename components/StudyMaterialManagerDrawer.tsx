"use client";

import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  FileText,
  FileUp,
  Globe,
  ImageIcon,
  Info,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Type,
  Video,
  X,
} from "lucide-react";
import type {
  EncodingStatus,
  LanguageMode,
  OcrFallbackMode,
  StudyMaterial,
} from "@/types/study-studio-v4";

export interface StudyMaterialManagerDrawerProps {
  open: boolean;
  onClose: () => void;
  subjectId?: string;
  materials: StudyMaterial[];
  onMaterialsChanged: () => Promise<void> | void;
  onAddMaterial: () => void;
  onMissingApiKey?: () => void;
}

const ENCODING_BADGE_MAP: Record<
  EncodingStatus,
  { label: string; className: string }
> = {
  clean: {
    label: "Clean UTF-8",
    className: "border-teal-200 bg-teal-50 text-teal-800",
  },
  legacy_converted: {
    label: "Legacy Hindi → Unicode",
    className: "border-indigo-200 bg-indigo-50 text-indigo-800",
  },
  ocr_fallback: {
    label: "OCR Fallback",
    className: "border-sky-200 bg-sky-50 text-sky-800",
  },
  mixed_repaired: {
    label: "Mixed Repaired",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  },
};

const LANGUAGE_FILTER_OPTIONS: { value: LanguageMode; label: string }[] = [
  { value: "bilingual", label: "Bilingual (EN + HI)" },
  { value: "english_only", label: "English Only" },
  { value: "hindi_only", label: "Hindi Only" },
];

const OCR_FALLBACK_OPTIONS: { value: OcrFallbackMode; label: string }[] = [
  { value: "off", label: "Off (Fastest)" },
  { value: "tesseract_local", label: "Local Tesseract (hin+eng)" },
  { value: "gemini_vision", label: "Gemini Vision OCR" },
];

function SourceTypeIcon({ sourceType }: { sourceType: string }) {
  switch (sourceType) {
    case "image":
      return <ImageIcon className="h-4 w-4 text-[#57534e]" />;
    case "youtube":
      return <Video className="h-4 w-4 text-[#57534e]" />;
    case "website":
    case "web_import":
      return <Globe className="h-4 w-4 text-[#57534e]" />;
    case "manual":
      return <Type className="h-4 w-4 text-[#57534e]" />;
    default:
      return <FileText className="h-4 w-4 text-[#57534e]" />;
  }
}

export function StudyMaterialManagerDrawer(
  props: StudyMaterialManagerDrawerProps
) {
  if (!props.open) return null;
  return <DrawerContent {...props} />;
}

function DrawerContent({
  onClose,
  materials,
  onMaterialsChanged,
  onAddMaterial,
  onMissingApiKey,
}: StudyMaterialManagerDrawerProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  // Replace state
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const [replaceInputMode, setReplaceInputMode] = useState<
    "file" | "url" | "text"
  >("file");
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaceUrl, setReplaceUrl] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [replaceTitle, setReplaceTitle] = useState("");
  const [replaceLangMode, setReplaceLangMode] =
    useState<LanguageMode>("bilingual");
  const [replaceOcrFallback, setReplaceOcrFallback] =
    useState<OcrFallbackMode>("off");
  const [replaceKeepAnnotations, setReplaceKeepAnnotations] = useState(true);

  // Delete state
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteKeepAnnotations, setDeleteKeepAnnotations] = useState(true);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const activeCount = materials.filter((m) => m.is_active).length;

  async function handleToggleActive(material: StudyMaterial) {
    setError(null);
    setBusyId(material.id);
    try {
      const res = await fetch(`/api/materials/${material.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: material.is_active ? 0 : 1 }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to update material status.");
      }
      await onMaterialsChanged();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update material status."
      );
    } finally {
      setBusyId(null);
    }
  }

  function startRename(material: StudyMaterial) {
    setError(null);
    setReplacingId(null);
    setDeletingId(null);
    setRenamingId(material.id);
    setRenameDraft(material.title);
  }

  async function submitRename(materialId: string) {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setError("Material title cannot be empty.");
      return;
    }
    setError(null);
    setBusyId(materialId);
    try {
      const res = await fetch(`/api/materials/${materialId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to rename material.");
      }
      setRenamingId(null);
      await onMaterialsChanged();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to rename material."
      );
    } finally {
      setBusyId(null);
    }
  }

  function startReplace(material: StudyMaterial) {
    setError(null);
    setRenamingId(null);
    setDeletingId(null);
    setReplacingId(material.id);
    setReplaceInputMode("file");
    setReplaceFile(null);
    setReplaceUrl("");
    setReplaceText("");
    setReplaceTitle(material.title);
    setReplaceLangMode(material.language_mode || "bilingual");
    setReplaceOcrFallback("off");
    setReplaceKeepAnnotations(true);
  }

  async function submitReplace(e: React.FormEvent, materialId: string) {
    e.preventDefault();
    setError(null);

    if (replaceInputMode === "file" && !replaceFile) {
      setError("Please select a replacement file.");
      return;
    }
    if (replaceInputMode === "url" && !replaceUrl.trim()) {
      setError("Please enter a replacement URL.");
      return;
    }
    if (replaceInputMode === "text" && !replaceText.trim()) {
      setError("Please paste replacement text.");
      return;
    }

    setBusyId(materialId);
    try {
      const fd = new FormData();
      if (replaceInputMode === "file" && replaceFile) {
        fd.append("file", replaceFile);
      } else if (replaceInputMode === "url") {
        fd.append("url", replaceUrl.trim());
      } else {
        fd.append("text", replaceText);
      }
      if (replaceTitle.trim()) {
        fd.append("title", replaceTitle.trim());
      }
      fd.append("languageMode", replaceLangMode);
      fd.append("ocrFallback", replaceOcrFallback);
      fd.append(
        "keepUserAnnotations",
        replaceKeepAnnotations ? "true" : "false"
      );

      const res = await fetch(`/api/materials/${materialId}/replace`, {
        method: "PUT",
        body: fd,
      });
      const data = (await res.json()) as { error?: string; code?: string };
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onClose();
          onMissingApiKey?.();
          return;
        }
        throw new Error(data.error || "Failed to replace material.");
      }
      setReplacingId(null);
      await onMaterialsChanged();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to replace material."
      );
    } finally {
      setBusyId(null);
    }
  }

  function startDelete(material: StudyMaterial) {
    setError(null);
    setRenamingId(null);
    setReplacingId(null);
    setDeletingId(material.id);
    setDeleteKeepAnnotations(true);
  }

  async function confirmDelete(materialId: string) {
    setError(null);
    setBusyId(materialId);
    try {
      const res = await fetch(
        `/api/materials/${materialId}?keepUserAnnotations=${deleteKeepAnnotations ? "true" : "false"}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete material.");
      }
      setDeletingId(null);
      await onMaterialsChanged();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete material."
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#1c1917]/40 backdrop-blur-[2px]"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="material-manager-title"
        className="flex h-full w-full max-w-2xl flex-col border-l border-[#e5dfd5] bg-[#faf8f5] shadow-2xl"
      >
        {/* Header */}
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e5dfd5] bg-white px-6 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#9a3412]" />
              <h2
                id="material-manager-title"
                className="text-base font-semibold tracking-tight text-[#1c1917]"
              >
                Study Material Manager
              </h2>
              <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
                {activeCount}/{materials.length} active
              </span>
            </div>
            <p className="mt-1 text-xs text-[#57534e]">
              Control which sources feed AI tutoring, repair legacy Hindi PDF
              encoding, or replace and remove materials cleanly.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onAddMaterial();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#292524]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Study Material
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close study material manager"
              className="rounded-md p-1.5 text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Active-source exclusion info badge */}
        <div className="shrink-0 border-b border-[#e5dfd5] bg-[#fff7ed]/70 px-6 py-2.5">
          <div className="flex items-start gap-2 text-xs text-[#7c2d12]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9a3412]" />
            <span>
              <strong>Active source control:</strong> Unchecked (inactive)
              sources stay readable in your outline, but are{" "}
              <strong>excluded from AI context</strong> — including{" "}
              <em>Explanations</em>, <em>Doubts</em>, <em>Live Voice</em>, and{" "}
              <em>Quizzes / Evaluations</em>.
            </span>
          </div>
        </div>

        {/* Error banner */}
        {error && (
          <div className="mx-6 mt-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="text-rose-700 hover:text-rose-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Source Cards List */}
        <div className="flex-1 space-y-3 overflow-y-auto px-6 py-4">
          {materials.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white p-8 text-center">
              <p className="text-sm font-medium text-[#1c1917]">
                No study materials added yet
              </p>
              <p className="mt-1 text-xs text-[#78716c]">
                Upload a PDF, Word document, webpage, YouTube transcript, or
                notes to get started.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onAddMaterial();
                }}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#292524]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Study Material
              </button>
            </div>
          ) : (
            materials.map((material) => {
              const isBusy = busyId === material.id;
              const isRenaming = renamingId === material.id;
              const isReplacing = replacingId === material.id;
              const isDeleting = deletingId === material.id;
              const encodingMeta =
                ENCODING_BADGE_MAP[material.encoding_status] ||
                ENCODING_BADGE_MAP.clean;

              return (
                <article
                  key={material.id}
                  className={`rounded-xl border bg-white p-4 transition-all ${
                    material.is_active
                      ? "border-[#e5dfd5] shadow-xs"
                      : "border-[#e5dfd5] bg-[#faf8f5]/80 opacity-80"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {/* Active Toggle Checkbox */}
                    <label
                      className="mt-0.5 flex cursor-pointer items-center"
                      title={
                        material.is_active
                          ? "Active in AI context — uncheck to exclude"
                          : "Inactive — excluded from AI context"
                      }
                    >
                      <input
                        type="checkbox"
                        checked={material.is_active}
                        disabled={isBusy}
                        onChange={() => handleToggleActive(material)}
                        aria-label={`Include ${material.title} in AI context`}
                        className="h-4 w-4 rounded border-[#d6cbbd] text-[#9a3412] accent-[#9a3412] focus:ring-[#9a3412]"
                      />
                    </label>

                    <div className="min-w-0 flex-1">
                      {/* Title / Rename Editor */}
                      {isRenaming ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void submitRename(material.id);
                              } else if (e.key === "Escape") {
                                e.stopPropagation();
                                setRenamingId(null);
                              }
                            }}
                            aria-label="Material title"
                            autoFocus
                            className="min-w-[180px] flex-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-sm font-medium text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => submitRename(material.id)}
                            className="inline-flex items-center gap-1 rounded-md bg-[#1c1917] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Check className="h-3 w-3" />
                            )}
                            Save
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setRenamingId(null)}
                            className="rounded-md px-2 py-1 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <SourceTypeIcon sourceType={material.source_type} />
                            <h3 className="truncate text-sm font-semibold text-[#1c1917]">
                              {material.title}
                            </h3>
                            {!material.is_active && (
                              <span className="rounded border border-stone-200 bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                                Inactive
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Metadata Badges */}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${encodingMeta.className}`}
                        >
                          {encodingMeta.label}
                        </span>
                        <span className="inline-flex items-center rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-medium text-[#44403c]">
                          {material.chunk_count}{" "}
                          {material.chunk_count === 1 ? "chunk" : "chunks"}
                        </span>
                        <span className="inline-flex items-center rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] text-[#57534e] uppercase">
                          {material.source_type}
                        </span>
                        {material.file_name && (
                          <span
                            className="max-w-[220px] truncate text-[11px] text-[#78716c]"
                            title={material.file_name}
                          >
                            {material.file_name}
                          </span>
                        )}
                      </div>

                      {/* Action Row */}
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => startRename(material)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-[#44403c] transition-colors hover:bg-[#faf8f5] disabled:opacity-50"
                        >
                          <Pencil className="h-3 w-3" />
                          Rename
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            isReplacing
                              ? setReplacingId(null)
                              : startReplace(material)
                          }
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                            isReplacing
                              ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                              : "border-[#e5dfd5] bg-white text-[#44403c] hover:bg-[#faf8f5]"
                          }`}
                        >
                          <RefreshCw className="h-3 w-3" />
                          Replace / Re-upload
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            isDeleting
                              ? setDeletingId(null)
                              : startDelete(material)
                          }
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                            isDeleting
                              ? "border-rose-300 bg-rose-50 text-rose-800"
                              : "border-[#e5dfd5] bg-white text-rose-700 hover:bg-rose-50"
                          }`}
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </button>
                      </div>

                      {/* Inline Replace / Re-upload Form */}
                      {isReplacing && (
                        <form
                          onSubmit={(e) => submitReplace(e, material.id)}
                          className="mt-3 space-y-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
                              <FileUp className="h-3.5 w-3.5 text-[#9a3412]" />
                              Replace or Re-process Source
                            </span>
                            <div className="flex gap-1">
                              {(["file", "url", "text"] as const).map((m) => (
                                <button
                                  key={m}
                                  type="button"
                                  onClick={() => setReplaceInputMode(m)}
                                  className={`rounded px-2 py-0.5 text-[11px] font-medium capitalize ${
                                    replaceInputMode === m
                                      ? "bg-[#1c1917] text-white"
                                      : "bg-white text-[#57534e] ring-1 ring-[#e5dfd5]"
                                  }`}
                                >
                                  {m === "file"
                                    ? "File"
                                    : m === "url"
                                      ? "URL"
                                      : "Text"}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <label
                              htmlFor={`replace-title-${material.id}`}
                              className="mb-1 block text-[11px] font-medium text-[#57534e]"
                            >
                              Title
                            </label>
                            <input
                              id={`replace-title-${material.id}`}
                              type="text"
                              value={replaceTitle}
                              onChange={(e) => setReplaceTitle(e.target.value)}
                              className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                            />
                          </div>

                          {replaceInputMode === "file" && (
                            <div>
                              <label
                                htmlFor={`replace-file-${material.id}`}
                                className="mb-1 block text-[11px] font-medium text-[#57534e]"
                              >
                                Upload File (.pdf, .docx, .txt, .md, image)
                              </label>
                              <input
                                id={`replace-file-${material.id}`}
                                type="file"
                                accept=".pdf,.docx,.txt,.md,image/png,image/jpeg,image/webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                                onChange={(e) =>
                                  setReplaceFile(e.target.files?.[0] || null)
                                }
                                className="block w-full rounded-md border border-dashed border-[#d6cbbd] bg-white p-2 text-xs text-[#57534e] file:mr-3 file:rounded file:border-0 file:bg-[#1c1917] file:px-2.5 file:py-1 file:text-[11px] file:font-medium file:text-white"
                              />
                            </div>
                          )}

                          {replaceInputMode === "url" && (
                            <div>
                              <label
                                htmlFor={`replace-url-${material.id}`}
                                className="mb-1 block text-[11px] font-medium text-[#57534e]"
                              >
                                Replacement Website or YouTube URL
                              </label>
                              <input
                                id={`replace-url-${material.id}`}
                                type="url"
                                value={replaceUrl}
                                onChange={(e) => setReplaceUrl(e.target.value)}
                                placeholder="https://..."
                                className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                              />
                            </div>
                          )}

                          {replaceInputMode === "text" && (
                            <div>
                              <label
                                htmlFor={`replace-text-${material.id}`}
                                className="mb-1 block text-[11px] font-medium text-[#57534e]"
                              >
                                Paste Replacement Text / Markdown
                              </label>
                              <textarea
                                id={`replace-text-${material.id}`}
                                rows={4}
                                value={replaceText}
                                onChange={(e) => setReplaceText(e.target.value)}
                                className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 font-mono text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                              />
                            </div>
                          )}

                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <div>
                              <label
                                htmlFor={`replace-lang-${material.id}`}
                                className="mb-1 block text-[11px] font-medium text-[#57534e]"
                              >
                                Language Filter
                              </label>
                              <select
                                id={`replace-lang-${material.id}`}
                                value={replaceLangMode}
                                onChange={(e) =>
                                  setReplaceLangMode(
                                    e.target.value as LanguageMode
                                  )
                                }
                                className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                              >
                                {LANGUAGE_FILTER_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label
                                htmlFor={`replace-ocr-${material.id}`}
                                className="mb-1 block text-[11px] font-medium text-[#57534e]"
                              >
                                OCR Fallback
                              </label>
                              <select
                                id={`replace-ocr-${material.id}`}
                                value={replaceOcrFallback}
                                onChange={(e) =>
                                  setReplaceOcrFallback(
                                    e.target.value as OcrFallbackMode
                                  )
                                }
                                className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                              >
                                {OCR_FALLBACK_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#44403c]">
                            <input
                              type="checkbox"
                              checked={replaceKeepAnnotations}
                              onChange={(e) =>
                                setReplaceKeepAnnotations(e.target.checked)
                              }
                              className="h-3.5 w-3.5 rounded border-[#d6cbbd] accent-[#9a3412]"
                            />
                            Keep my Notes, Highlights &amp; Doubts
                          </label>

                          <div className="flex justify-end gap-2 pt-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setReplacingId(null)}
                              className="rounded-md px-2.5 py-1 text-xs font-medium text-[#57534e] hover:bg-[#e5dfd5]/60"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={isBusy}
                              className="inline-flex items-center gap-1.5 rounded-md bg-[#9a3412] px-3 py-1 text-xs font-medium text-white hover:bg-[#7c2d12] disabled:opacity-50"
                            >
                              {isBusy && (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              )}
                              Replace Material
                            </button>
                          </div>
                        </form>
                      )}

                      {/* Inline Delete Confirmation */}
                      {isDeleting && (
                        <div className="mt-3 space-y-2.5 rounded-lg border border-rose-200 bg-rose-50/70 p-3.5">
                          <p className="text-xs font-medium text-rose-950">
                            Delete &ldquo;{material.title}&rdquo; and its{" "}
                            {material.chunk_count}{" "}
                            {material.chunk_count === 1 ? "chunk" : "chunks"}?
                          </p>
                          <label className="flex cursor-pointer items-center gap-2 text-xs text-rose-900">
                            <input
                              type="checkbox"
                              checked={deleteKeepAnnotations}
                              onChange={(e) =>
                                setDeleteKeepAnnotations(e.target.checked)
                              }
                              className="h-3.5 w-3.5 rounded border-rose-300 accent-rose-700"
                            />
                            Keep my Notes, Highlights &amp; Doubts
                          </label>
                          <div className="flex justify-end gap-2 pt-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setDeletingId(null)}
                              className="rounded-md px-2.5 py-1 text-xs font-medium text-[#57534e] hover:bg-white"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => confirmDelete(material.id)}
                              className="inline-flex items-center gap-1.5 rounded-md bg-rose-700 px-3 py-1 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
                            >
                              {isBusy && (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              )}
                              Confirm Delete
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
