"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  AlertCircle,
  Check,
  Copy,
  FileText,
  Grid,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { MediaAsset, MediaOriginType } from "@/types/study-studio-v5";

export interface MediaGalleryPanelProps {
  subjectId: string;
  activeChunkId?: string | null;
  onInsertMarkdown?: (markdown: string) => void;
  refreshTrigger?: number;
}

type MediaFilterKey =
  | "all"
  | "pdf_diagrams"
  | "web_image"
  | "youtube_frame"
  | "nano_banana_isolated";

type ScopeMode = "subject" | "chunk";

const FILTER_OPTIONS: Array<{ key: MediaFilterKey; label: string }> = [
  { key: "all", label: "All" },
  { key: "pdf_diagrams", label: "PDF Diagrams" },
  { key: "web_image", label: "Web Images" },
  { key: "youtube_frame", label: "YouTube Frames" },
  { key: "nano_banana_isolated", label: "Isolated PNGs" },
];

const ORIGIN_BADGE_MAP: Record<
  MediaOriginType,
  { label: string; className: string }
> = {
  pdf_xobject: {
    label: "PDF Figure",
    className: "bg-amber-50 text-amber-800 border-amber-200",
  },
  pdf_bbox_crop: {
    label: "PDF Diagram",
    className: "bg-orange-50 text-orange-800 border-orange-200",
  },
  web_image: {
    label: "Web Image",
    className: "bg-sky-50 text-sky-800 border-sky-200",
  },
  youtube_frame: {
    label: "YouTube Frame",
    className: "bg-rose-50 text-rose-800 border-rose-200",
  },
  nano_banana_isolated: {
    label: "Isolated PNG",
    className: "bg-teal-50 text-teal-800 border-teal-200",
  },
  user_upload: {
    label: "Uploaded",
    className: "bg-stone-100 text-stone-700 border-stone-200",
  },
};

const CHECKERBOARD_STYLE: CSSProperties = {
  backgroundColor: "#fafaf9",
  backgroundImage:
    "linear-gradient(45deg, #e7e5e4 25%, transparent 25%), linear-gradient(-45deg, #e7e5e4 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e7e5e4 75%), linear-gradient(-45deg, transparent 75%, #e7e5e4 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
};

function getAssetPublicUrl(asset: MediaAsset): string {
  return asset.public_url || `/api/media/${asset.file_path}`;
}

function formatAssetMarkdown(asset: MediaAsset): string {
  const rawAlt = (asset.alt_text || asset.caption || "Study visual").trim();
  const safeAlt = rawAlt.replace(/[\[\]\r\n]/g, " ").replace(/\s+/g, " ").trim();
  return `![${safeAlt || "Study visual"}](${getAssetPublicUrl(asset)})`;
}

function formatYoutubeTimestampBadge(asset: MediaAsset): string | null {
  if (asset.origin_type !== "youtube_frame") return null;
  if (asset.source_url) {
    const match = asset.source_url.match(/[?&]t=(\d+)/);
    if (match) {
      const sec = Number(match[1]);
      if (Number.isFinite(sec) && sec >= 0) {
        const hrs = Math.floor(sec / 3600);
        const mins = Math.floor((sec % 3600) / 60);
        const rem = sec % 60;
        if (hrs > 0) {
          return `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
        }
        return `${mins}:${String(rem).padStart(2, "0")}`;
      }
    }
  }
  const capMatch = asset.caption.match(/\b(\d+:\d{2}(?::\d{2})?)\b/);
  return capMatch ? capMatch[1] : null;
}

function getSafeExternalHref(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function matchesFilter(asset: MediaAsset, filter: MediaFilterKey): boolean {
  if (filter === "all") return true;
  if (filter === "pdf_diagrams") {
    return (
      asset.origin_type === "pdf_xobject" ||
      asset.origin_type === "pdf_bbox_crop"
    );
  }
  return asset.origin_type === filter;
}

export function MediaGalleryPanel({
  subjectId,
  activeChunkId,
  onInsertMarkdown,
  refreshTrigger = 0,
}: MediaGalleryPanelProps) {
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [filter, setFilter] = useState<MediaFilterKey>("all");
  const [scope, setScope] = useState<ScopeMode>("subject");
  const [uploading, setUploading] = useState<boolean>(false);
  const [isolatingId, setIsolatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [lightboxAsset, setLightboxAsset] = useState<MediaAsset | null>(null);
  const [checkerboardPreview, setCheckerboardPreview] = useState<boolean>(true);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const effectiveScope: ScopeMode =
    scope === "chunk" && activeChunkId ? "chunk" : "subject";

  useEffect(() => {
    if (!subjectId) return;
    let cancelled = false;
    const controller = new AbortController();

    async function fetchGallery() {
      try {
        const qs = new URLSearchParams();
        if (effectiveScope === "chunk" && activeChunkId) {
          qs.set("chunkId", activeChunkId);
        }
        const queryStr = qs.toString();
        const res = await fetch(
          `/api/subjects/${encodeURIComponent(subjectId)}/media${
            queryStr ? `?${queryStr}` : ""
          }`,
          { cache: "no-store", signal: controller.signal }
        );
        const data = (await res.json()) as {
          assets?: MediaAsset[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || "Failed to load media gallery.");
        }
        if (!cancelled) {
          setAssets(Array.isArray(data.assets) ? data.assets : []);
          setErrorBanner(null);
        }
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        setErrorBanner(
          err instanceof Error ? err.message : "Unable to load media assets."
        );
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void fetchGallery();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [subjectId, effectiveScope, activeChunkId, refreshTrigger]);

  const handleScopeChange = useCallback(
    (nextScope: ScopeMode) => {
      if (nextScope === effectiveScope) return;
      setLoading(true);
      setErrorBanner(null);
      setScope(nextScope);
    },
    [effectiveScope]
  );

  // Native <dialog> light-dismiss + close handling per modern-web-guidance
  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleClose = () => {
      el.returnValue = "";
      setLightboxAsset(null);
    };
    el.addEventListener("close", handleClose);

    // Safari fallback for browsers without <dialog closedby="any">
    let cleanupFallback: (() => void) | undefined;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        );
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          el.close();
        }
        pressedOutside = false;
      };
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointerup", onUp);
      cleanupFallback = () => {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      el.removeEventListener("close", handleClose);
      cleanupFallback?.();
    };
  }, []);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    if (lightboxAsset) {
      if (!el.open) {
        el.showModal();
      }
    } else if (el.open) {
      el.close();
    }
  }, [lightboxAsset]);

  const openLightbox = (asset: MediaAsset) => {
    setCheckerboardPreview(asset.is_isolated_transparent);
    setLightboxAsset(asset);
  };

  const handleUploadChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setUploading(true);
    setErrorBanner(null);
    try {
      const form = new FormData();
      form.append("file", file);
      if (effectiveScope === "chunk" && activeChunkId) {
        form.append("chunkId", activeChunkId);
      }

      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/media`,
        {
          method: "POST",
          body: form,
        }
      );
      const data = (await res.json()) as {
        asset?: MediaAsset;
        error?: string;
      };
      if (!res.ok || !data.asset) {
        throw new Error(data.error || "Failed to upload image.");
      }
      setAssets((prev) => [data.asset!, ...prev]);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Image upload failed."
      );
    } finally {
      setUploading(false);
    }
  };

  const handleIsolate = async (asset: MediaAsset) => {
    setIsolatingId(asset.id);
    setErrorBanner(null);
    try {
      const res = await fetch(
        `/api/media/${encodeURIComponent(asset.id)}/isolate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "diagram" }),
        }
      );
      const data = (await res.json()) as {
        asset?: MediaAsset;
        error?: string;
      };
      if (!res.ok || !data.asset) {
        throw new Error(
          data.error ||
            `Nano Banana 3 isolation failed (HTTP ${res.status}).`
        );
      }
      const created = data.asset;
      setAssets((prev) => [created, ...prev]);
      if (lightboxAsset?.id === asset.id) {
        setCheckerboardPreview(true);
        setLightboxAsset(created);
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error
          ? err.message
          : "Nano Banana 3 PNG isolation failed."
      );
    } finally {
      setIsolatingId(null);
    }
  };

  const handleCopyMarkdown = async (asset: MediaAsset) => {
    const md = formatAssetMarkdown(asset);
    try {
      await navigator.clipboard.writeText(md);
      setCopiedId(asset.id);
      setTimeout(() => {
        setCopiedId((curr) => (curr === asset.id ? null : curr));
      }, 1800);
    } catch {
      if (onInsertMarkdown) {
        onInsertMarkdown(md);
      } else {
        setErrorBanner("Clipboard copy was blocked by the browser.");
      }
    }
  };

  const handleDelete = async (asset: MediaAsset) => {
    setDeletingId(asset.id);
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/media/${encodeURIComponent(asset.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(data.error || "Failed to delete media asset.");
      }
      setAssets((prev) => prev.filter((item) => item.id !== asset.id));
      if (lightboxAsset?.id === asset.id) {
        dialogRef.current?.close();
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to delete media asset."
      );
    } finally {
      setDeletingId(null);
    }
  };

  const filteredAssets = useMemo(
    () => assets.filter((asset) => matchesFilter(asset, filter)),
    [assets, filter]
  );

  const filterCounts = useMemo(() => {
    const counts: Record<MediaFilterKey, number> = {
      all: assets.length,
      pdf_diagrams: 0,
      web_image: 0,
      youtube_frame: 0,
      nano_banana_isolated: 0,
    };
    for (const a of assets) {
      if (a.origin_type === "pdf_xobject" || a.origin_type === "pdf_bbox_crop") {
        counts.pdf_diagrams++;
      } else if (a.origin_type === "web_image") {
        counts.web_image++;
      } else if (a.origin_type === "youtube_frame") {
        counts.youtube_frame++;
      } else if (a.origin_type === "nano_banana_isolated") {
        counts.nano_banana_isolated++;
      }
    }
    return counts;
  }, [assets]);

  const lightboxSafeUrl = lightboxAsset
    ? getSafeExternalHref(lightboxAsset.source_url)
    : null;

  return (
    <section
      aria-label="Subject Media Gallery"
      className="flex flex-col gap-4 rounded-xl border border-[#e5dfd5] bg-white p-4"
    >
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#f3efe9] text-[#9a3412]">
            <ImageIcon className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-[#1c1917]">
              Media & Extracted Diagrams
            </h2>
            <p className="text-xs text-[#57534e]">
              {assets.length} {assets.length === 1 ? "asset" : "assets"} in{" "}
              {effectiveScope === "chunk" ? "current section" : "whole subject"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Scope toggle */}
          <div
            role="group"
            aria-label="Gallery scope"
            className="inline-flex rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-xs"
          >
            <button
              type="button"
              onClick={() => handleScopeChange("subject")}
              aria-pressed={effectiveScope === "subject"}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                effectiveScope === "subject"
                  ? "bg-white text-[#1c1917] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              Whole Subject
            </button>
            <button
              type="button"
              disabled={!activeChunkId}
              onClick={() => handleScopeChange("chunk")}
              aria-pressed={effectiveScope === "chunk"}
              title={
                activeChunkId
                  ? "Show media linked to the active study section"
                  : "Select a section first to filter by current chunk"
              }
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                effectiveScope === "chunk"
                  ? "bg-white text-[#1c1917] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              } disabled:cursor-not-allowed disabled:opacity-45`}
            >
              Current Chunk
            </button>
          </div>

          {/* Upload button */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="sr-only"
            onChange={handleUploadChange}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9a3412]" />
            ) : (
              <Upload className="h-3.5 w-3.5 text-[#9a3412]" />
            )}
            {uploading ? "Uploading..." : "Upload Image"}
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#e5dfd5] pb-3">
        {FILTER_OPTIONS.map((opt) => {
          const active = filter === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              onClick={() => setFilter(opt.key)}
              aria-pressed={active}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                active
                  ? "border-[#9a3412] bg-[#ffedd5] text-[#9a3412]"
                  : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917]"
              }`}
            >
              <span>{opt.label}</span>
              <span className="rounded-full bg-white/75 px-1.5 py-0.2 text-[11px] tabular-nums text-[#57534e]">
                {filterCounts[opt.key]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Error Alert */}
      {errorBanner && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <p>{errorBanner}</p>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label="Dismiss error message"
            className="rounded p-0.5 text-rose-700 hover:bg-rose-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Gallery Grid / Empty State */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#57534e]">
          <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
          <span>Loading extracted media...</span>
        </div>
      ) : filteredAssets.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5] px-4 py-8 text-center">
          <p className="text-sm font-medium text-[#1c1917]">
            No media items match this view
          </p>
          <p className="mt-1 text-xs text-[#57534e]">
            Ingest a PDF or web article, capture a YouTube frame, or upload an
            image to build your visual library.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filteredAssets.map((asset) => {
            const imgSrc = getAssetPublicUrl(asset);
            const badge = ORIGIN_BADGE_MAP[asset.origin_type] ?? {
              label: asset.origin_type,
              className: "bg-stone-100 text-stone-700 border-stone-200",
            };
            const tsBadge = formatYoutubeTimestampBadge(asset);
            const isIsolating = isolatingId === asset.id;
            const isDeleting = deletingId === asset.id;
            const isCopied = copiedId === asset.id;

            return (
              <article
                key={asset.id}
                className="flex flex-col overflow-hidden rounded-xl border border-[#e5dfd5] bg-[#faf8f5] transition-shadow hover:shadow-sm"
              >
                {/* Thumbnail Preview Button */}
                <button
                  type="button"
                  onClick={() => openLightbox(asset)}
                  style={
                    asset.is_isolated_transparent ? CHECKERBOARD_STYLE : undefined
                  }
                  className="group relative flex h-40 w-full items-center justify-center overflow-hidden border-b border-[#e5dfd5] bg-white p-2 text-left"
                  aria-label={`Inspect ${asset.caption || "media image"}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={imgSrc}
                    alt={asset.alt_text || asset.caption || "Study visual"}
                    loading="lazy"
                    className="max-h-full max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
                  />
                  <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-[#1c1917]/75 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">
                    <Maximize2 className="h-3 w-3" />
                    Inspect
                  </span>
                </button>

                {/* Metadata & Actions */}
                <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      {asset.page_number !== null && (
                        <span className="inline-flex items-center rounded-md border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#57534e]">
                          Page {asset.page_number}
                        </span>
                      )}
                      {tsBadge && (
                        <span className="inline-flex items-center rounded-md border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#57534e]">
                          {tsBadge}
                        </span>
                      )}
                    </div>

                    <p
                      className="line-clamp-2 text-xs font-medium text-[#1c1917]"
                      title={asset.caption || asset.alt_text}
                    >
                      {asset.caption || asset.alt_text || "Untitled media"}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {asset.origin_type !== "nano_banana_isolated" && (
                      <button
                        type="button"
                        disabled={isIsolating || isDeleting}
                        onClick={() => void handleIsolate(asset)}
                        title="Isolate diagram onto transparent PNG using Nano Banana 3"
                        className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-1 text-[11px] font-medium text-[#1c1917] transition-colors hover:border-[#9a3412]/40 hover:bg-[#ffedd5]/50 disabled:opacity-50"
                      >
                        {isIsolating ? (
                          <Loader2 className="h-3 w-3 animate-spin text-[#9a3412]" />
                        ) : (
                          <Sparkles className="h-3 w-3 text-[#9a3412]" />
                        )}
                        {isIsolating ? "Isolating..." : "Isolate PNG"}
                      </button>
                    )}

                    {onInsertMarkdown && (
                      <button
                        type="button"
                        onClick={() =>
                          onInsertMarkdown(formatAssetMarkdown(asset))
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-1 text-[11px] font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
                      >
                        <FileText className="h-3 w-3 text-[#0f766e]" />
                        Insert
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleCopyMarkdown(asset)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-1 text-[11px] font-medium text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
                    >
                      {isCopied ? (
                        <Check className="h-3 w-3 text-[#0f766e]" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {isCopied ? "Copied" : "Copy MD"}
                    </button>

                    <button
                      type="button"
                      disabled={isDeleting || isIsolating}
                      onClick={() => void handleDelete(asset)}
                      aria-label={`Delete ${asset.caption || "media asset"}`}
                      className="ml-auto inline-flex items-center rounded-md border border-transparent p-1 text-[#57534e] transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                    >
                      {isDeleting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Light-dismiss native <dialog> lightbox per modern-web-guidance */}
      <dialog
        ref={dialogRef}
        aria-labelledby="media-lightbox-title"
        {...({ closedby: "any" } as Record<string, string>)}
        className="w-[calc(100vw-2rem)] max-w-4xl overflow-hidden"
      >
        {lightboxAsset && (
          <div className="flex max-h-[88dvh] flex-col overflow-hidden bg-white">
            <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e5dfd5] px-5 py-3.5">
              <div className="min-w-0">
                <h1
                  id="media-lightbox-title"
                  className="truncate text-base font-semibold tracking-tight text-[#1c1917]"
                  style={{ textWrap: "balance" }}
                >
                  {lightboxAsset.caption ||
                    lightboxAsset.alt_text ||
                    "Media Preview"}
                </h1>
                <p className="mt-0.5 text-xs text-[#57534e]">
                  {ORIGIN_BADGE_MAP[lightboxAsset.origin_type]?.label ||
                    lightboxAsset.origin_type}
                  {lightboxAsset.page_number !== null
                    ? ` · Page ${lightboxAsset.page_number}`
                    : ""}
                  {lightboxAsset.width && lightboxAsset.height
                    ? ` · ${lightboxAsset.width}×${lightboxAsset.height}px`
                    : ""}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {lightboxAsset.is_isolated_transparent && (
                  <button
                    type="button"
                    onClick={() => setCheckerboardPreview((prev) => !prev)}
                    aria-pressed={checkerboardPreview}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      checkerboardPreview
                        ? "border-[#0f766e] bg-teal-50 text-[#0f766e]"
                        : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                    }`}
                  >
                    <Grid className="h-3.5 w-3.5" />
                    Checkerboard
                  </button>
                )}

                <button
                  type="button"
                  autoFocus
                  onClick={() => dialogRef.current?.close()}
                  aria-label="Close media preview"
                  className="rounded-md p-1.5 text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </header>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5 md:flex-row">
              <div
                style={checkerboardPreview ? CHECKERBOARD_STYLE : undefined}
                className="flex min-h-[260px] flex-1 items-center justify-center rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={getAssetPublicUrl(lightboxAsset)}
                  alt={
                    lightboxAsset.alt_text ||
                    lightboxAsset.caption ||
                    "Expanded study visual"
                  }
                  className="max-h-[60dvh] max-w-full object-contain"
                />
              </div>

              <aside className="flex w-full shrink-0 flex-col justify-between gap-4 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 md:w-64">
                <dl className="space-y-2.5 text-xs">
                  <div>
                    <dt className="font-medium text-[#57534e]">Origin</dt>
                    <dd className="mt-0.5 text-[#1c1917]">
                      {ORIGIN_BADGE_MAP[lightboxAsset.origin_type]?.label ||
                        lightboxAsset.origin_type}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium text-[#57534e]">Format</dt>
                    <dd className="mt-0.5 font-mono text-[11px] text-[#1c1917]">
                      {lightboxAsset.mime_type}
                    </dd>
                  </div>
                  {lightboxAsset.width && lightboxAsset.height && (
                    <div>
                      <dt className="font-medium text-[#57534e]">Dimensions</dt>
                      <dd className="mt-0.5 tabular-nums text-[#1c1917]">
                        {lightboxAsset.width} × {lightboxAsset.height} px
                      </dd>
                    </div>
                  )}
                  {lightboxAsset.is_isolated_transparent && (
                    <div>
                      <dt className="font-medium text-[#57534e]">
                        Alpha Transparency
                      </dt>
                      <dd className="mt-0.5 text-[#0f766e]">
                        Isolated transparent PNG
                      </dd>
                    </div>
                  )}
                  {lightboxAsset.bbox_json && (
                    <div>
                      <dt className="font-medium text-[#57534e]">
                        Normalized BBox
                      </dt>
                      <dd className="mt-0.5 font-mono text-[11px] text-[#1c1917]">
                        {lightboxAsset.bbox_json}
                      </dd>
                    </div>
                  )}
                  {lightboxSafeUrl && (
                    <div>
                      <dt className="font-medium text-[#57534e]">Source URL</dt>
                      <dd className="mt-0.5 truncate">
                        <a
                          href={lightboxSafeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#9a3412] underline hover:opacity-80"
                        >
                          {lightboxSafeUrl}
                        </a>
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="flex flex-col gap-2">
                  {lightboxAsset.origin_type !== "nano_banana_isolated" && (
                    <button
                      type="button"
                      disabled={isolatingId === lightboxAsset.id}
                      onClick={() => void handleIsolate(lightboxAsset)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-50"
                    >
                      {isolatingId === lightboxAsset.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {isolatingId === lightboxAsset.id
                        ? "Isolating PNG..."
                        : "Isolate Transparent PNG"}
                    </button>
                  )}

                  {onInsertMarkdown && (
                    <button
                      type="button"
                      onClick={() => {
                        onInsertMarkdown(formatAssetMarkdown(lightboxAsset));
                        dialogRef.current?.close();
                      }}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-3 py-2 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
                    >
                      <FileText className="h-3.5 w-3.5 text-[#0f766e]" />
                      Insert into Note
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdown(lightboxAsset)}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-3 py-2 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
                  >
                    {copiedId === lightboxAsset.id ? (
                      <Check className="h-3.5 w-3.5 text-[#0f766e]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedId === lightboxAsset.id
                      ? "Copied Markdown!"
                      : "Copy Markdown"}
                  </button>
                </div>
              </aside>
            </div>
          </div>
        )}
      </dialog>
    </section>
  );
}
