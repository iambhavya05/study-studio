"use client";

import { useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Film,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { Chunk, ChunkStatus } from "@/lib/types";
import type { EncodingStatus, StudyMaterial } from "@/types/study-studio-v4";
import type { MaterialProgressSummary } from "@/types/study-studio-v5";

export type SidebarChunk = Chunk & { material_id?: string | null };

export interface SidebarSourceGroupsProps {
  materials: StudyMaterial[];
  chunks: SidebarChunk[];
  activeChunkId: string | null;
  onSelectChunk: (chunkId: string) => void;
  onOpenMaterialManager: () => void;
  isReaderView?: boolean;
  materialProgressMap?: Record<string, MaterialProgressSummary>;
}

const STATUS_META: Record<
  ChunkStatus,
  { shortLabel: string; badgeClass: string }
> = {
  unopened: {
    shortLabel: "Unopened",
    badgeClass: "bg-stone-100 text-stone-600 border-stone-200",
  },
  in_progress: {
    shortLabel: "Reading",
    badgeClass: "bg-sky-50 text-sky-700 border-sky-200",
  },
  supposedly_consumed: {
    shortLabel: "Consumed",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  needs_review: {
    shortLabel: "Review",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
  },
  verified: {
    shortLabel: "Verified",
    badgeClass: "bg-teal-50 text-teal-800 border-teal-200",
  },
};

const COMPACT_ENCODING_META: Record<
  EncodingStatus,
  { label: string; className: string }
> = {
  clean: {
    label: "UTF-8",
    className: "border-teal-200 bg-teal-50 text-teal-800",
  },
  legacy_converted: {
    label: "Hindi Fixed",
    className: "border-indigo-200 bg-indigo-50 text-indigo-800",
  },
  ocr_fallback: {
    label: "OCR",
    className: "border-sky-200 bg-sky-50 text-sky-800",
  },
  mixed_repaired: {
    label: "Repaired",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  },
};

function groupChunksByChapter(items: SidebarChunk[]) {
  const groups: { chapter: string; items: SidebarChunk[] }[] = [];
  for (const c of items) {
    const last = groups[groups.length - 1];
    if (last && last.chapter === c.chapter_title) {
      last.items.push(c);
    } else {
      groups.push({ chapter: c.chapter_title, items: [c] });
    }
  }
  return groups;
}

function ChunkStatusIcon({ status }: { status: ChunkStatus }) {
  switch (status) {
    case "verified":
      return <CheckCircle2 className="h-3.5 w-3.5 text-[#0f766e]" />;
    case "needs_review":
      return <ShieldAlert className="h-3.5 w-3.5 text-rose-700" />;
    case "supposedly_consumed":
      return <Check className="h-3.5 w-3.5 text-amber-700" />;
    case "in_progress":
      return <Circle className="h-3.5 w-3.5 fill-sky-500/30 text-sky-700" />;
    default:
      return <Circle className="h-3.5 w-3.5 text-[#a8a29e]" />;
  }
}

export function SidebarSourceGroups({
  materials,
  chunks,
  activeChunkId,
  onSelectChunk,
  onOpenMaterialManager,
  isReaderView = true,
  materialProgressMap,
}: SidebarSourceGroupsProps) {
  const [filterQuery, setFilterQuery] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(
    () => new Set()
  );

  const normalizedQuery = filterQuery.trim().toLowerCase();

  const sourceGroups = useMemo(() => {
    const byMaterialId = new Map<string, SidebarChunk[]>();
    const materialIds = new Set(materials.map((m) => m.id));
    const orphanChunks: SidebarChunk[] = [];

    for (const chunk of chunks) {
      const matId = chunk.material_id || chunk.source_id;
      if (matId && materialIds.has(matId)) {
        const list = byMaterialId.get(matId) ?? [];
        list.push(chunk);
        byMaterialId.set(matId, list);
      } else {
        orphanChunks.push(chunk);
      }
    }

    const groups: {
      id: string;
      material: StudyMaterial | null;
      title: string;
      isActiveMaterial: boolean;
      encodingStatus: EncodingStatus;
      totalCount: number;
      chapters: { chapter: string; items: SidebarChunk[] }[];
      filteredCount: number;
    }[] = [];

    for (const mat of materials) {
      const matChunks = byMaterialId.get(mat.id) ?? [];
      const matTitleMatches =
        normalizedQuery.length > 0 &&
        mat.title.toLowerCase().includes(normalizedQuery);

      const matchingChunks = !normalizedQuery
        ? matChunks
        : matTitleMatches
          ? matChunks
          : matChunks.filter(
              (c) =>
                c.topic_title.toLowerCase().includes(normalizedQuery) ||
                c.chapter_title.toLowerCase().includes(normalizedQuery)
            );

      if (normalizedQuery && matchingChunks.length === 0) {
        continue;
      }

      groups.push({
        id: mat.id,
        material: mat,
        title: mat.title,
        isActiveMaterial: mat.is_active,
        encodingStatus: mat.encoding_status,
        totalCount: matChunks.length || mat.chunk_count,
        chapters: groupChunksByChapter(matchingChunks),
        filteredCount: matchingChunks.length,
      });
    }

    if (orphanChunks.length > 0) {
      const matchingOrphans = !normalizedQuery
        ? orphanChunks
        : orphanChunks.filter(
            (c) =>
              c.topic_title.toLowerCase().includes(normalizedQuery) ||
              c.chapter_title.toLowerCase().includes(normalizedQuery)
          );
      if (!normalizedQuery || matchingOrphans.length > 0) {
        groups.push({
          id: "__other_materials__",
          material: null,
          title: "Other Materials",
          isActiveMaterial: true,
          encodingStatus: "clean",
          totalCount: orphanChunks.length,
          chapters: groupChunksByChapter(matchingOrphans),
          filteredCount: matchingOrphans.length,
        });
      }
    }

    return groups;
  }, [materials, chunks, normalizedQuery]);

  function toggleGroup(id: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header + Filter Bar */}
      <div className="space-y-2 border-b border-[#e5dfd5] px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
            Sources ({materials.length})
          </span>
          <button
            type="button"
            onClick={onOpenMaterialManager}
            className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-1 text-[11px] font-medium text-[#44403c] transition-colors hover:bg-[#faf8f5] hover:text-[#1c1917]"
          >
            <SlidersHorizontal className="h-3 w-3 text-[#9a3412]" />
            Manage
          </button>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#a8a29e]" />
          <input
            type="search"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter chapters or topics…"
            aria-label="Filter chapters or topics"
            className="w-full rounded-lg border border-[#e5dfd5] bg-white py-1.5 pr-7 pl-8 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
          />
          {filterQuery && (
            <button
              type="button"
              onClick={() => setFilterQuery("")}
              aria-label="Clear filter"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-[#78716c] hover:text-[#1c1917]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Accordion Outline */}
      <nav
        aria-label="Study chunks outline"
        className="flex-1 overflow-y-auto px-2 py-2.5"
      >
        {chunks.length === 0 && materials.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-[#78716c]">
            No chunks yet. Click &ldquo;Add Study Material&rdquo; to ingest a
            PDF, webpage, YouTube video, image, or text.
          </div>
        ) : sourceGroups.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-[#78716c]">
            No chapters or topics match &ldquo;{filterQuery.trim()}&rdquo;.
          </div>
        ) : (
          <div className="space-y-2.5">
            {sourceGroups.map((group) => {
              const isExpanded =
                normalizedQuery.length > 0 || !collapsedIds.has(group.id);
              const encodingMeta =
                COMPACT_ENCODING_META[group.encodingStatus] ||
                COMPACT_ENCODING_META.clean;
              const containsActive = group.chapters.some((ch) =>
                ch.items.some((item) => item.id === activeChunkId)
              );
              const matProgress = materialProgressMap?.[group.id];
              const isYoutube = group.material?.source_type === "youtube";

              return (
                <section
                  key={group.id}
                  className={`rounded-lg border transition-colors ${
                    containsActive
                      ? "border-[#d6cbbd] bg-[#faf8f5]/90"
                      : "border-[#e5dfd5]/80 bg-[#faf8f5]/40"
                  } ${!group.isActiveMaterial ? "opacity-65" : ""}`}
                >
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => toggleGroup(group.id)}
                    className="flex w-full items-center gap-1.5 px-2.5 py-2 text-left transition-colors hover:bg-white/60"
                  >
                    <span className="shrink-0 text-[#78716c]">
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </span>
                    <span
                      title={
                        group.isActiveMaterial
                          ? "Active in AI context"
                          : "Inactive (excluded from AI context)"
                      }
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        group.isActiveMaterial ? "bg-[#0f766e]" : "bg-[#a8a29e]"
                      }`}
                    />
                    {isYoutube && (
                      <Film
                        className="h-3 w-3 shrink-0 text-[#9a3412]"
                        aria-hidden="true"
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[#1c1917]">
                      {group.title}
                    </span>
                    {isYoutube && matProgress && matProgress.videoDurationSec > 0 ? (
                      <span className="shrink-0 rounded border border-amber-200 bg-amber-50 px-1 py-0.2 text-[9px] font-medium tabular-nums text-amber-900">
                        {matProgress.videoWatchPercent}% watched
                      </span>
                    ) : (
                      <span
                        className={`shrink-0 rounded border px-1 py-0.2 text-[9px] font-medium ${encodingMeta.className}`}
                      >
                        {encodingMeta.label}
                      </span>
                    )}
                    <span className="shrink-0 rounded bg-[#e5dfd5]/70 px-1.5 py-0.2 text-[10px] font-medium text-[#44403c]">
                      {normalizedQuery ? group.filteredCount : group.totalCount}
                    </span>
                  </button>

                  {!group.isActiveMaterial && (
                    <div className="border-t border-[#e5dfd5]/60 px-2.5 py-1 text-[10px] text-[#78716c]">
                      Excluded from AI context
                    </div>
                  )}

                  {isExpanded && (
                    <div className="space-y-2.5 border-t border-[#e5dfd5]/70 px-1.5 py-2">
                      {group.chapters.length === 0 ? (
                        <p className="px-2 py-1 text-[11px] text-[#78716c]">
                          No chunks in this source.
                        </p>
                      ) : (
                        group.chapters.map((chapter) => (
                          <div key={chapter.chapter}>
                            <h3 className="px-2 text-[10px] font-semibold uppercase tracking-wider text-[#78716c]">
                              {chapter.chapter}
                            </h3>
                            <ul className="mt-1 space-y-0.5">
                              {chapter.items.map((chunk) => {
                                const isActive =
                                  isReaderView && chunk.id === activeChunkId;
                                const statusMeta = STATUS_META[chunk.status];
                                return (
                                  <li key={chunk.id}>
                                    <button
                                      type="button"
                                      onClick={() => onSelectChunk(chunk.id)}
                                      className={`flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                                        isActive
                                          ? "bg-white font-medium text-[#1c1917] shadow-xs ring-1 ring-[#9a3412]/40"
                                          : "text-[#44403c] hover:bg-white/75"
                                      }`}
                                    >
                                      <span className="mt-0.5 shrink-0">
                                        <ChunkStatusIcon
                                          status={chunk.status}
                                        />
                                      </span>
                                      <span className="min-w-0 flex-1">
                                        <span className="block truncate">
                                          {chunk.topic_title}
                                        </span>
                                        <span
                                          className={`mt-0.5 inline-block rounded border px-1.5 py-0.2 text-[10px] ${statusMeta.badgeClass}`}
                                        >
                                          {statusMeta.shortLabel}
                                        </span>
                                      </span>
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </nav>
    </div>
  );
}
