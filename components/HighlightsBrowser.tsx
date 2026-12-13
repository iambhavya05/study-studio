"use client";

import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Edit3,
  Highlighter,
  Loader2,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  VIBGYOR_PALETTE,
  VIBGYOR_PALETTE_LIST,
  type HighlightRecord,
  type VibgyorColor,
} from "@/types/study-studio-v4";
import { VibgyorHighlightToolbar } from "./VibgyorHighlightToolbar";

export interface HighlightsBrowserProps {
  highlights: HighlightRecord[];
  chunksById?: Record<string, { topic_title: string; chapter_title: string }>;
  onJumpToChunk: (chunkId: string, highlightId: string) => void;
  onUpdateHighlight: (
    id: string,
    patch: { color?: VibgyorColor; note?: string | null }
  ) => Promise<void> | void;
  onDeleteHighlight: (id: string) => Promise<void> | void;
}

export function HighlightsBrowser({
  highlights,
  chunksById,
  onJumpToChunk,
  onUpdateHighlight,
  onDeleteHighlight,
}: HighlightsBrowserProps) {
  const [selectedColor, setSelectedColor] = useState<VibgyorColor | "all">(
    "all"
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const countsByColor = useMemo(() => {
    const counts: Record<VibgyorColor, number> = {
      violet: 0,
      indigo: 0,
      blue: 0,
      green: 0,
      yellow: 0,
      orange: 0,
      red: 0,
    };
    for (const hl of highlights) {
      if (hl.color in counts) {
        counts[hl.color] += 1;
      }
    }
    return counts;
  }, [highlights]);

  const filteredHighlights = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return highlights.filter((hl) => {
      if (selectedColor !== "all" && hl.color !== selectedColor) {
        return false;
      }
      if (!q) return true;
      const chunkInfo = chunksById?.[hl.chunk_id];
      const haystack = [
        hl.exact_text,
        hl.note ?? "",
        chunkInfo?.topic_title ?? "",
        chunkInfo?.chapter_title ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [highlights, selectedColor, searchQuery, chunksById]);

  function startEditNote(hl: HighlightRecord) {
    setEditingNoteId(hl.id);
    setNoteDraft(hl.note ?? "");
  }

  async function saveNote(hlId: string) {
    setBusyId(hlId);
    try {
      const cleaned = noteDraft.trim();
      await onUpdateHighlight(hlId, {
        note: cleaned.length > 0 ? cleaned : null,
      });
      setEditingNoteId(null);
    } finally {
      setBusyId(null);
    }
  }

  async function changeColor(hl: HighlightRecord, color: VibgyorColor) {
    if (hl.color === color) return;
    setBusyId(hl.id);
    try {
      await onUpdateHighlight(hl.id, { color });
    } finally {
      setBusyId(null);
    }
  }

  async function removeHighlight(hlId: string) {
    setBusyId(hlId);
    try {
      await onDeleteHighlight(hlId);
      if (editingNoteId === hlId) {
        setEditingNoteId(null);
      }
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      {/* Header & Search */}
      <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Highlighter className="h-4 w-4 text-[#9a3412]" />
            <h2 className="text-sm font-semibold text-[#1c1917]">
              VIBGYOR Highlights
            </h2>
            <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
              {highlights.length}
            </span>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#a8a29e]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search excerpts or notes…"
              aria-label="Search highlights"
              className="w-full rounded-lg border border-[#d6cbbd] bg-white py-1.5 pl-8 pr-7 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear highlight search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#a8a29e] hover:text-[#1c1917]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* VIBGYOR filter chips */}
        <div
          role="group"
          aria-label="Filter highlights by VIBGYOR color"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            onClick={() => setSelectedColor("all")}
            aria-pressed={selectedColor === "all"}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              selectedColor === "all"
                ? "border-[#1c1917] bg-[#1c1917] text-white"
                : "border-[#d6cbbd] bg-white text-[#57534e] hover:bg-[#f3efe9]"
            }`}
          >
            All
            <span className="opacity-75">({highlights.length})</span>
          </button>

          {VIBGYOR_PALETTE_LIST.map((entry) => {
            const active = selectedColor === entry.id;
            const count = countsByColor[entry.id];
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() =>
                  setSelectedColor(active ? "all" : entry.id)
                }
                aria-pressed={active}
                style={
                  active
                    ? {
                        backgroundColor: entry.bgRgba,
                        borderColor: entry.borderHex,
                      }
                    : undefined
                }
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "text-[#1c1917]"
                    : "border-[#d6cbbd] bg-white text-[#57534e] hover:bg-[#f3efe9]"
                }`}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: entry.hex }}
                />
                <span>{entry.label}</span>
                <span className="text-[10px] opacity-75">({count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Results list */}
      {highlights.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white/70 p-8 text-center text-sm text-[#78716c]">
          No highlights yet. Select any English or Devanagari passage in the
          reader and pick a VIBGYOR color to save it here.
        </div>
      ) : filteredHighlights.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white/70 p-8 text-center text-sm text-[#78716c]">
          <p>No highlights match your current filter.</p>
          <button
            type="button"
            onClick={() => {
              setSelectedColor("all");
              setSearchQuery("");
            }}
            className="mt-2 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredHighlights.map((hl) => {
            const palette =
              VIBGYOR_PALETTE[hl.color] ?? VIBGYOR_PALETTE.yellow;
            const chunkInfo = chunksById?.[hl.chunk_id];
            const isBusy = busyId === hl.id;
            const isEditingNote = editingNoteId === hl.id;

            return (
              <article
                key={hl.id}
                className="rounded-xl border border-[#e5dfd5] bg-white p-4 transition-shadow hover:shadow-sm"
              >
                {/* Top row: chunk location + color badge + actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span
                      style={{
                        backgroundColor: palette.bgRgba,
                        borderColor: palette.borderHex,
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold text-[#1c1917]"
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: palette.hex }}
                      />
                      {palette.label}
                    </span>

                    <button
                      type="button"
                      onClick={() => onJumpToChunk(hl.chunk_id, hl.id)}
                      className="inline-flex min-w-0 items-center gap-1 truncate text-xs font-semibold text-[#9a3412] hover:underline"
                    >
                      <span className="truncate">
                        {chunkInfo
                          ? `${chunkInfo.chapter_title} · ${chunkInfo.topic_title}`
                          : "Open passage"}
                      </span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#a8a29e]">
                      {new Date(hl.created_at).toLocaleDateString()}
                    </span>
                    <button
                      type="button"
                      onClick={() => onJumpToChunk(hl.chunk_id, hl.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                    >
                      Jump
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Highlighted quote */}
                <blockquote
                  dir="auto"
                  style={{
                    backgroundColor: palette.bgRgba,
                    borderColor: palette.borderHex,
                  }}
                  className="mt-2.5 rounded-md border-l-3 px-3 py-2 text-sm leading-relaxed text-[#1c1917]"
                >
                  {hl.exact_text}
                </blockquote>

                {/* Margin note preview or inline editor */}
                {isEditingNote ? (
                  <div className="mt-3 space-y-2">
                    <textarea
                      dir="auto"
                      rows={2}
                      value={noteDraft}
                      disabled={isBusy}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          void saveNote(hl.id);
                        }
                      }}
                      placeholder="Write a margin note…"
                      className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setEditingNoteId(null)}
                        className="rounded-lg px-2.5 py-1 text-[11px] font-medium text-[#57534e] hover:bg-[#f3efe9]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void saveNote(hl.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#1c1917] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#292524] disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Check className="h-3 w-3" />
                        )}
                        Save
                      </button>
                    </div>
                  </div>
                ) : hl.note ? (
                  <div className="mt-2.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs text-[#44403c]">
                    <span className="font-semibold text-[#57534e]">Note: </span>
                    <span dir="auto">{hl.note}</span>
                  </div>
                ) : null}

                {/* Footer controls: recolor, edit note, delete */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#f3efe9] pt-2.5">
                  <VibgyorHighlightToolbar
                    activeColor={hl.color}
                    busy={isBusy}
                    size="sm"
                    onSelectColor={(color) => void changeColor(hl, color)}
                  />

                  <div className="flex items-center gap-1.5">
                    {!isEditingNote && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => startEditNote(hl)}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                      >
                        <Edit3 className="h-3 w-3" />
                        {hl.note ? "Edit note" : "Add note"}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void removeHighlight(hl.id)}
                      aria-label="Delete highlight"
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      {isBusy && !isEditingNote ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
