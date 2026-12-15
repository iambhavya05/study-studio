"use client";

import { useId, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Code2,
  Database,
  Download,
  Eye,
  File,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Link2,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Tag,
  Terminal,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import type {
  ResearchApproach,
  TrackVaultFile,
  VaultFileCategory,
} from "@/types/study-studio-v6";

export interface TrackVaultPanelProps {
  trackId: string;
  vaultFiles: TrackVaultFile[];
  approaches?: ResearchApproach[];
  onFilesChanged?: (files: TrackVaultFile[]) => void;
  onTrackUpdated?: () => void | Promise<void>;
}

type VaultPreviewPayload =
  | {
      kind: "csv";
      headers: string[];
      rows: string[][];
      totalRowsEstimate: number;
      truncated: boolean;
    }
  | {
      kind: "json";
      schema: string[];
      textExcerpt: string;
      truncated: boolean;
    }
  | {
      kind: "notebook";
      language: string;
      cellCount: number;
      textExcerpt: string;
      truncated: boolean;
    }
  | {
      kind: "code" | "text";
      language: string;
      textExcerpt: string;
      lineCount: number;
      truncated: boolean;
    }
  | {
      kind: "image";
      url: string;
      mimeType: string;
      sizeBytes: number;
    }
  | {
      kind: "pdf";
      url: string;
      mimeType: string;
      sizeBytes: number;
    }
  | {
      kind: "binary";
      url: string;
      mimeType: string;
      sizeBytes: number;
    };

const CATEGORY_META: Record<
  VaultFileCategory,
  { label: string; badgeClass: string }
> = {
  paper: {
    label: "Paper",
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
  },
  dataset: {
    label: "Dataset",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  code: {
    label: "Code",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  notebook: {
    label: "Notebook",
    badgeClass: "border-amber-200 bg-amber-50 text-amber-800",
  },
  media: {
    label: "Media",
    badgeClass: "border-violet-200 bg-violet-50 text-violet-800",
  },
  document: {
    label: "Document",
    badgeClass: "border-stone-200 bg-stone-100 text-stone-700",
  },
  other: {
    label: "Other",
    badgeClass: "border-stone-200 bg-stone-50 text-stone-600",
  },
};

const FILTER_OPTIONS: Array<{ id: "all" | VaultFileCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "paper", label: "Papers" },
  { id: "dataset", label: "Datasets" },
  { id: "code", label: "Code" },
  { id: "notebook", label: "Notebooks" },
  { id: "media", label: "Media" },
  { id: "document", label: "Documents" },
  { id: "other", label: "Other" },
];

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function CategoryIcon({ category }: { category: VaultFileCategory }) {
  const cls = "h-4 w-4 shrink-0";
  switch (category) {
    case "paper":
      return <BookOpen className={`${cls} text-rose-700`} aria-hidden="true" />;
    case "dataset":
      return <FileSpreadsheet className={`${cls} text-[#0f766e]`} aria-hidden="true" />;
    case "code":
      return <Code2 className={`${cls} text-sky-700`} aria-hidden="true" />;
    case "notebook":
      return <Terminal className={`${cls} text-amber-700`} aria-hidden="true" />;
    case "media":
      return <ImageIcon className={`${cls} text-violet-700`} aria-hidden="true" />;
    case "document":
      return <FileText className={`${cls} text-[#57534e]`} aria-hidden="true" />;
    default:
      return <File className={`${cls} text-[#78716c]`} aria-hidden="true" />;
  }
}

export function TrackVaultPanel({
  trackId,
  vaultFiles,
  approaches = [],
  onFilesChanged,
  onTrackUpdated,
}: TrackVaultPanelProps) {
  const uid = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [files, setFiles] = useState<TrackVaultFile[]>(vaultFiles);
  const [prevVaultFiles, setPrevVaultFiles] =
    useState<TrackVaultFile[]>(vaultFiles);
  if (prevVaultFiles !== vaultFiles) {
    setPrevVaultFiles(vaultFiles);
    setFiles(vaultFiles);
  }

  const [categoryFilter, setCategoryFilter] = useState<"all" | VaultFileCategory>(
    "all"
  );
  const [approachFilter, setApproachFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Upload controls
  const [uploadCategory, setUploadCategory] = useState<"auto" | VaultFileCategory>(
    "auto"
  );
  const [uploadApproachId, setUploadApproachId] = useState<string>("");
  const [uploadTags, setUploadTags] = useState("");
  const [uploadNotes, setUploadNotes] = useState("");
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Snippet creator toggle
  const [snippetMode, setSnippetMode] = useState(false);
  const [snippetName, setSnippetName] = useState("");
  const [snippetContent, setSnippetContent] = useState("");

  // Preview / Metadata Modal
  const [previewFile, setPreviewFile] = useState<TrackVaultFile | null>(null);
  const [previewData, setPreviewData] = useState<VaultPreviewPayload | null>(
    null
  );
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [editCategory, setEditCategory] = useState<VaultFileCategory>("other");
  const [editApproachId, setEditApproachId] = useState<string>("");
  const [editTags, setEditTags] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const approachMap = useMemo(
    () => new Map(approaches.map((a) => [a.id, a])),
    [approaches]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: files.length };
    for (const f of files) {
      counts[f.file_category] = (counts[f.file_category] || 0) + 1;
    }
    return counts;
  }, [files]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((f) => {
      if (categoryFilter !== "all" && f.file_category !== categoryFilter) {
        return false;
      }
      if (approachFilter === "unlinked" && f.approach_id !== null) {
        return false;
      }
      if (
        approachFilter !== "all" &&
        approachFilter !== "unlinked" &&
        f.approach_id !== approachFilter
      ) {
        return false;
      }
      if (q) {
        const hay = `${f.file_name} ${f.summary_notes} ${f.tags_json}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [files, categoryFilter, approachFilter, searchQuery]);

  async function commitFileList(next: TrackVaultFile[]) {
    setFiles(next);
    onFilesChanged?.(next);
    await onTrackUpdated?.();
  }

  async function handleUploadFiles(selectedFiles: FileList | File[]) {
    const list = Array.from(selectedFiles);
    if (list.length === 0) return;
    setUploading(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      let currentFiles = [...files];
      for (const file of list) {
        const fd = new FormData();
        fd.append("file", file);
        if (uploadCategory !== "auto") {
          fd.append("file_category", uploadCategory);
        }
        if (uploadApproachId) {
          fd.append("approach_id", uploadApproachId);
        }
        if (uploadTags.trim()) {
          fd.append("tags", uploadTags.trim());
        }
        if (uploadNotes.trim()) {
          fd.append("summary_notes", uploadNotes.trim());
        }

        const res = await fetch(
          `/api/tracks/${encodeURIComponent(trackId)}/vault`,
          {
            method: "POST",
            body: fd,
          }
        );
        const data = (await res.json()) as {
          file?: TrackVaultFile;
          error?: string;
        };
        if (!res.ok || !data.file) {
          throw new Error(data.error || `Failed to upload ${file.name}.`);
        }
        currentFiles = [data.file, ...currentFiles];
      }
      setUploadTags("");
      setUploadNotes("");
      setStatusMsg(
        list.length === 1
          ? `Uploaded "${list[0].name}" to Research Vault.`
          : `Uploaded ${list.length} artifacts to Research Vault.`
      );
      await commitFileList(currentFiles);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Vault upload failed.");
    } finally {
      setUploading(false);
    }
  }

  async function handleSaveSnippet(e: React.FormEvent) {
    e.preventDefault();
    if (!snippetName.trim() || !snippetContent.trim()) {
      setErrorMsg("Enter both a filename (e.g. notes.md or script.py) and content.");
      return;
    }
    setUploading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/vault`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            file_name: snippetName.trim(),
            content: snippetContent,
            ...(uploadCategory !== "auto" ? { file_category: uploadCategory } : {}),
            approach_id: uploadApproachId || null,
            tags: uploadTags,
            summary_notes: uploadNotes,
          }),
        }
      );
      const data = (await res.json()) as {
        file?: TrackVaultFile;
        error?: string;
      };
      if (!res.ok || !data.file) {
        throw new Error(data.error || "Failed to save snippet.");
      }
      setSnippetName("");
      setSnippetContent("");
      setSnippetMode(false);
      setUploadTags("");
      setUploadNotes("");
      setStatusMsg(`Saved "${data.file.file_name}" to Research Vault.`);
      await commitFileList([data.file, ...files]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save snippet.");
    } finally {
      setUploading(false);
    }
  }

  async function openPreview(file: TrackVaultFile) {
    setPreviewFile(file);
    setPreviewData(null);
    setLoadingPreview(true);
    setErrorMsg(null);
    setEditCategory(file.file_category);
    setEditApproachId(file.approach_id || "");
    setEditTags(parseTags(file.tags_json).join(", "));
    setEditNotes(file.summary_notes || "");

    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/vault/${encodeURIComponent(file.id)}?preview=1`
      );
      const data = (await res.json()) as {
        file?: TrackVaultFile;
        preview?: VaultPreviewPayload;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to load file preview.");
      }
      if (data.file) setPreviewFile(data.file);
      if (data.preview) setPreviewData(data.preview);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not preview vault file."
      );
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleSaveMetadata(e: React.FormEvent) {
    e.preventDefault();
    if (!previewFile) return;
    setSavingMeta(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/vault/${encodeURIComponent(previewFile.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            file_category: editCategory,
            approach_id: editApproachId || null,
            tags: editTags,
            summary_notes: editNotes,
          }),
        }
      );
      const data = (await res.json()) as {
        file?: TrackVaultFile;
        error?: string;
      };
      if (!res.ok || !data.file) {
        throw new Error(data.error || "Failed to update artifact metadata.");
      }
      setPreviewFile(data.file);
      const next = files.map((f) => (f.id === data.file!.id ? data.file! : f));
      setStatusMsg(`Updated metadata for "${data.file.file_name}".`);
      await commitFileList(next);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save metadata."
      );
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleDeleteFile(file: TrackVaultFile) {
    if (!window.confirm(`Delete "${file.file_name}" from the Research Vault?`)) {
      return;
    }
    setDeletingId(file.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/vault/${encodeURIComponent(file.id)}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete vault file.");
      }
      if (previewFile?.id === file.id) {
        setPreviewFile(null);
        setPreviewData(null);
      }
      const next = files.filter((f) => f.id !== file.id);
      setStatusMsg(`Removed "${file.file_name}".`);
      await commitFileList(next);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to delete vault file."
      );
    } finally {
      setDeletingId(null);
    }
  }

  const uploadCategoryId = `${uid}-upload-cat`;
  const uploadApproachIdDom = `${uid}-upload-approach`;
  const uploadTagsId = `${uid}-upload-tags`;
  const uploadNotesId = `${uid}-upload-notes`;
  const searchInputId = `${uid}-vault-search`;
  const approachFilterId = `${uid}-approach-filter`;
  const snippetNameId = `${uid}-snippet-name`;
  const snippetContentId = `${uid}-snippet-content`;

  return (
    <section
      aria-label="Research Vault"
      className="rounded-xl border border-[#e5dfd5] bg-white p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-4">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#fff7ed] text-[#9a3412]">
            <Database className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h3 className="font-serif text-lg font-medium text-[#1c1917]">
              Research Vault
            </h3>
            <p className="text-xs text-[#57534e]">
              Mixed-artifact repository for papers, CSV/JSON datasets, scripts,
              notebooks, figures, and notes (up to 50 MB per file).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSnippetMode((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
          >
            <Code2 className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            {snippetMode ? "Hide Snippet Editor" : "Add Code / Note Snippet"}
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#292524] disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Upload Artifact
          </button>
        </div>
      </div>

      {/* Upload Dropzone & Metadata Strip */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files?.length) {
            void handleUploadFiles(e.dataTransfer.files);
          }
        }}
        className={`mt-4 rounded-xl border border-dashed p-3.5 transition-colors ${
          dragOver
            ? "border-[#9a3412] bg-[#fff7ed]"
            : "border-[#d6cbbd] bg-[#faf8f5]/70"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={(e) => {
            if (e.target.files?.length) {
              void handleUploadFiles(e.target.files);
            }
            e.target.value = "";
          }}
          className="sr-only"
          aria-label="Choose files to upload to research vault"
        />

        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <UploadCloud
              className="h-5 w-5 shrink-0 text-[#9a3412]"
              aria-hidden="true"
            />
            <div className="text-xs text-[#57534e]">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="font-semibold text-[#9a3412] underline decoration-[#9a3412]/40 underline-offset-2 hover:decoration-[#9a3412]"
              >
                Select files
              </button>{" "}
              or drag and drop PDFs, CSVs, JSON, `.py`/`.ts`/`.ipynb`, images,
              or docs here.
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor={uploadCategoryId}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Category
              </label>
              <select
                id={uploadCategoryId}
                value={uploadCategory}
                onChange={(e) =>
                  setUploadCategory(e.target.value as "auto" | VaultFileCategory)
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              >
                <option value="auto">Auto-detect</option>
                <option value="paper">Paper (PDF)</option>
                <option value="dataset">Dataset (CSV/JSON)</option>
                <option value="code">Code</option>
                <option value="notebook">Notebook (.ipynb)</option>
                <option value="media">Media / Figure</option>
                <option value="document">Document</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div>
              <label
                htmlFor={uploadApproachIdDom}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Link Approach
              </label>
              <select
                id={uploadApproachIdDom}
                value={uploadApproachId}
                onChange={(e) => setUploadApproachId(e.target.value)}
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              >
                <option value="">General Vault</option>
                {approaches.map((ap) => (
                  <option key={ap.id} value={ap.id}>
                    {ap.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor={uploadTagsId}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Tags
              </label>
              <input
                id={uploadTagsId}
                type="text"
                value={uploadTags}
                onChange={(e) => setUploadTags(e.target.value)}
                placeholder="baseline, ablation"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor={uploadNotesId}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Summary Notes
              </label>
              <input
                id={uploadNotesId}
                type="text"
                value={uploadNotes}
                onChange={(e) => setUploadNotes(e.target.value)}
                placeholder="Optional note..."
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
          </div>
        </div>

        {snippetMode && (
          <form
            onSubmit={handleSaveSnippet}
            className="mt-3 space-y-2.5 border-t border-[#e5dfd5] pt-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label
                  htmlFor={snippetNameId}
                  className="mb-1 block text-xs font-medium text-[#1c1917]"
                >
                  Snippet Filename
                </label>
                <input
                  id={snippetNameId}
                  type="text"
                  required
                  value={snippetName}
                  onChange={(e) => setSnippetName(e.target.value)}
                  placeholder="e.g., eval_metrics.py, data.csv, synthesis.md"
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label
                htmlFor={snippetContentId}
                className="mb-1 block text-xs font-medium text-[#1c1917]"
              >
                Snippet Content
              </label>
              <textarea
                id={snippetContentId}
                rows={4}
                required
                value={snippetContent}
                onChange={(e) => setSnippetContent(e.target.value)}
                placeholder="Paste CSV rows, JSON config, Python/TS script, or Markdown lab log..."
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 font-mono text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSnippetMode(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={uploading}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#7c2d12] disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Save Snippet to Vault
              </button>
            </div>
          </form>
        )}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div
          role="status"
          className="mt-3 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-[#0f766e]"
        >
          {statusMsg}
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTER_OPTIONS.map((opt) => {
            const count = categoryCounts[opt.id] || 0;
            const active = categoryFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCategoryFilter(opt.id)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                <span>{opt.label}</span>
                <span className="tabular-nums opacity-75">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {approaches.length > 0 && (
            <div className="flex items-center gap-1.5">
              <label htmlFor={approachFilterId} className="sr-only">
                Filter by research approach
              </label>
              <select
                id={approachFilterId}
                value={approachFilter}
                onChange={(e) => setApproachFilter(e.target.value)}
                className="rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              >
                <option value="all">All Approaches</option>
                <option value="unlinked">General Vault (Unlinked)</option>
                {approaches.map((ap) => (
                  <option key={ap.id} value={ap.id}>
                    {ap.title}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="relative">
            <label htmlFor={searchInputId} className="sr-only">
              Search vault artifacts
            </label>
            <Search
              className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[#78716c]"
              aria-hidden="true"
            />
            <input
              id={searchInputId}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter filename, notes, tags…"
              className="rounded-lg border border-[#d6cbbd] bg-white py-1.5 pr-3 pl-8 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Vault File List */}
      {filteredFiles.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-[#e5dfd5] bg-[#faf8f5]/70 px-4 py-8 text-center">
          <FolderOpen
            className="mx-auto h-7 w-7 text-[#a8a29e]"
            aria-hidden="true"
          />
          <p className="mt-2 text-sm font-medium text-[#1c1917]">
            {files.length === 0
              ? "No research artifacts uploaded yet"
              : "No vault files match this filter"}
          </p>
          <p className="mt-1 text-xs text-[#57534e]">
            Upload PDFs, benchmark CSVs, JSON logs, experiment scripts, or
            figures and link them directly to competing approaches.
          </p>
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-[#f3efe9] rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/35">
          {filteredFiles.map((file) => {
            const meta =
              CATEGORY_META[file.file_category] || CATEGORY_META.other;
            const tags = parseTags(file.tags_json);
            const linkedApproach = file.approach_id
              ? approachMap.get(file.approach_id)
              : null;
            const rawUrl = `/api/tracks/${encodeURIComponent(trackId)}/vault/${encodeURIComponent(file.id)}`;

            return (
              <li
                key={file.id}
                className="flex flex-col justify-between gap-3 p-3.5 transition-colors hover:bg-white sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <CategoryIcon category={file.file_category} />
                    <button
                      type="button"
                      onClick={() => void openPreview(file)}
                      className="truncate text-left text-sm font-semibold text-[#1c1917] hover:text-[#9a3412] hover:underline"
                    >
                      {file.file_name}
                    </button>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                    >
                      {meta.label}
                    </span>
                    <span className="text-[11px] tabular-nums text-[#78716c]">
                      {formatBytes(file.size_bytes)}
                    </span>
                    {linkedApproach && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                        <Link2 className="h-2.5 w-2.5 text-[#9a3412]" aria-hidden="true" />
                        {linkedApproach.title}
                      </span>
                    )}
                  </div>

                  {file.summary_notes && (
                    <p className="line-clamp-2 text-xs text-[#57534e]">
                      {file.summary_notes}
                    </p>
                  )}

                  {tags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      {tags.map((t) => (
                        <span
                          key={t}
                          className="inline-flex items-center gap-1 rounded border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[10px] text-[#57534e]"
                        >
                          <Tag className="h-2.5 w-2.5 text-[#78716c]" aria-hidden="true" />
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void openPreview(file)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                  >
                    <Eye className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
                    Preview
                  </button>
                  <a
                    href={`${rawUrl}?download=1`}
                    download={file.file_name}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                  >
                    <Download className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
                    Download
                  </a>
                  <button
                    type="button"
                    disabled={deletingId === file.id}
                    onClick={() => void handleDeleteFile(file)}
                    aria-label={`Delete ${file.file_name}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2 py-1.5 text-xs font-medium text-[#57534e] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                  >
                    {deletingId === file.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Preview & Metadata Modal */}
      <ModalDialog
        open={Boolean(previewFile)}
        onClose={() => {
          setPreviewFile(null);
          setPreviewData(null);
        }}
        title={previewFile?.file_name || "Artifact Preview"}
        subtitle={
          previewFile
            ? `${CATEGORY_META[previewFile.file_category]?.label || "Artifact"} · ${formatBytes(previewFile.size_bytes)} · ${previewFile.mime_type}`
            : undefined
        }
        maxWidthClass="max-w-4xl"
      >
        {previewFile && (
          <div className="space-y-5">
            {loadingPreview ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#57534e]">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Inspecting artifact…</span>
              </div>
            ) : previewData?.kind === "csv" ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#57534e]">
                  <span>
                    CSV / Table Preview ({previewData.headers.length} columns ·{" "}
                    ~{previewData.totalRowsEstimate} rows)
                  </span>
                  {previewData.truncated && (
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                      Showing first 50 rows
                    </span>
                  )}
                </div>
                <div className="max-h-96 overflow-auto rounded-lg border border-[#e5dfd5]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 bg-[#faf8f5]">
                      <tr>
                        {previewData.headers.map((h, i) => (
                          <th
                            key={i}
                            className="border-b border-[#e5dfd5] px-3 py-2 font-semibold text-[#1c1917]"
                          >
                            {h || `Col ${i + 1}`}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f3efe9] bg-white">
                      {previewData.rows.map((row, rIdx) => (
                        <tr key={rIdx} className="hover:bg-[#faf8f5]">
                          {previewData.headers.map((_, cIdx) => (
                            <td
                              key={cIdx}
                              className="max-w-[220px] truncate px-3 py-1.5 font-mono text-[11px] text-[#44403c]"
                              title={row[cIdx] ?? ""}
                            >
                              {row[cIdx] ?? ""}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : previewData?.kind === "json" ? (
              <div className="space-y-2">
                {previewData.schema.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-semibold text-[#57534e]">
                      Detected keys:
                    </span>
                    {previewData.schema.map((k) => (
                      <span
                        key={k}
                        className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] text-[#0f766e]"
                      >
                        {k}
                      </span>
                    ))}
                  </div>
                )}
                <pre className="max-h-96 overflow-auto rounded-lg bg-[#1c1917] p-4 font-mono text-xs leading-relaxed text-[#faf8f5]">
                  <code>{previewData.textExcerpt}</code>
                </pre>
              </div>
            ) : previewData?.kind === "code" ||
              previewData?.kind === "notebook" ||
              previewData?.kind === "text" ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#57534e]">
                  <span className="font-mono uppercase">
                    {previewData.language}
                    {previewData.kind === "notebook"
                      ? ` · ${previewData.cellCount} cells`
                      : ` · ${previewData.lineCount} lines`}
                  </span>
                  {previewData.truncated && (
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-900">
                      Excerpt truncated — download for full file
                    </span>
                  )}
                </div>
                <pre className="max-h-96 overflow-auto rounded-lg bg-[#1c1917] p-4 font-mono text-xs leading-relaxed text-[#faf8f5]">
                  <code>{previewData.textExcerpt}</code>
                </pre>
              </div>
            ) : previewData?.kind === "image" ? (
              <div className="flex flex-col items-center rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewData.url}
                  alt={previewFile.file_name}
                  className="max-h-[420px] rounded-lg object-contain"
                />
              </div>
            ) : previewData?.kind === "pdf" ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-[#57534e]">
                    Inline PDF preview
                  </span>
                  <div className="flex items-center gap-2">
                    <a
                      href={previewData.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-lg border border-[#d6cbbd] bg-white px-3 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                    >
                      Open PDF in New Tab
                    </a>
                    <a
                      href={`${previewData.url}?download=1`}
                      download={previewFile.file_name}
                      className="rounded-lg bg-[#1c1917] px-3 py-1 text-xs font-medium text-white hover:bg-[#292524]"
                    >
                      Download PDF
                    </a>
                  </div>
                </div>
                <iframe
                  src={previewData.url}
                  title={previewFile.file_name}
                  className="h-[440px] w-full rounded-lg border border-[#e5dfd5] bg-white"
                />
              </div>
            ) : (
              <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-6 text-center">
                <p className="text-sm font-medium text-[#1c1917]">
                  Binary artifact ({previewFile.mime_type})
                </p>
                <p className="mt-1 text-xs text-[#57534e]">
                  Download to open with your local desktop or lab tools.
                </p>
                <a
                  href={`/api/tracks/${encodeURIComponent(trackId)}/vault/${encodeURIComponent(previewFile.id)}?download=1`}
                  download={previewFile.file_name}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#292524]"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download {previewFile.file_name}
                </a>
              </div>
            )}

            {/* Metadata & Approach Link Editor */}
            <form
              onSubmit={handleSaveMetadata}
              className="space-y-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-4"
            >
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                Artifact Notes, Tags &amp; Approach Link
              </h4>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor={`${uid}-edit-cat`}
                    className="mb-1 block text-xs font-medium text-[#1c1917]"
                  >
                    Category
                  </label>
                  <select
                    id={`${uid}-edit-cat`}
                    value={editCategory}
                    onChange={(e) =>
                      setEditCategory(e.target.value as VaultFileCategory)
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  >
                    <option value="paper">Paper</option>
                    <option value="dataset">Dataset</option>
                    <option value="code">Code</option>
                    <option value="notebook">Notebook</option>
                    <option value="media">Media</option>
                    <option value="document">Document</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={`${uid}-edit-approach`}
                    className="mb-1 block text-xs font-medium text-[#1c1917]"
                  >
                    Linked Approach
                  </label>
                  <select
                    id={`${uid}-edit-approach`}
                    value={editApproachId}
                    onChange={(e) => setEditApproachId(e.target.value)}
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  >
                    <option value="">General Vault</option>
                    {approaches.map((ap) => (
                      <option key={ap.id} value={ap.id}>
                        {ap.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={`${uid}-edit-tags`}
                    className="mb-1 block text-xs font-medium text-[#1c1917]"
                  >
                    Tags (comma-separated)
                  </label>
                  <input
                    id={`${uid}-edit-tags`}
                    type="text"
                    value={editTags}
                    onChange={(e) => setEditTags(e.target.value)}
                    placeholder="e.g., benchmark, ablation, v2"
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor={`${uid}-edit-notes`}
                  className="mb-1 block text-xs font-medium text-[#1c1917]"
                >
                  Summary Notes
                </label>
                <textarea
                  id={`${uid}-edit-notes`}
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Key findings, dataset caveats, or experiment observations…"
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => void handleDeleteFile(previewFile)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete Artifact
                </button>
                <button
                  type="submit"
                  disabled={savingMeta}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#115e59] disabled:opacity-50"
                >
                  {savingMeta && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  )}
                  Save Notes &amp; Links
                </button>
              </div>
            </form>
          </div>
        )}
      </ModalDialog>
    </section>
  );
}
