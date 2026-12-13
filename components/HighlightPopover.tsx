"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  Lightbulb,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  VIBGYOR_PALETTE,
  type HighlightRecord,
  type VibgyorColor,
} from "@/types/study-studio-v4";
import { VibgyorHighlightToolbar } from "./VibgyorHighlightToolbar";

export interface HighlightPopoverProps {
  highlight: HighlightRecord;
  anchorRect?: { top: number; left: number };
  onChangeColor: (
    highlightId: string,
    color: VibgyorColor
  ) => Promise<void> | void;
  onSaveNote: (
    highlightId: string,
    note: string | null
  ) => Promise<void> | void;
  onExplain?: (highlight: HighlightRecord) => void;
  onVisualize?: (highlight: HighlightRecord) => void;
  onDelete: (highlightId: string) => Promise<void> | void;
  onClose: () => void;
  busy?: boolean;
}

export function HighlightPopover({
  highlight,
  anchorRect,
  onChangeColor,
  onSaveNote,
  onExplain,
  onVisualize,
  onDelete,
  onClose,
  busy = false,
}: HighlightPopoverProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  const [trackedHighlight, setTrackedHighlight] = useState({
    id: highlight.id,
    note: highlight.note,
  });
  const [noteDraft, setNoteDraft] = useState(highlight.note ?? "");
  const [savingNote, setSavingNote] = useState(false);
  const [savingColor, setSavingColor] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (
    trackedHighlight.id !== highlight.id ||
    trackedHighlight.note !== highlight.note
  ) {
    setTrackedHighlight({ id: highlight.id, note: highlight.note });
    setNoteDraft(highlight.note ?? "");
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
      }
    }
    function handleMouseDown(e: MouseEvent) {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [onClose]);

  const palette = VIBGYOR_PALETTE[highlight.color] ?? VIBGYOR_PALETTE.yellow;
  const isBusy = busy || savingNote || savingColor || deleting;
  const normalizedDraft = noteDraft.trim();
  const normalizedOriginal = (highlight.note ?? "").trim();
  const noteChanged = normalizedDraft !== normalizedOriginal;

  async function handleSelectColor(color: VibgyorColor) {
    if (color === highlight.color || isBusy) return;
    setSavingColor(true);
    try {
      await onChangeColor(highlight.id, color);
    } finally {
      setSavingColor(false);
    }
  }

  async function handleSubmitNote(e?: React.FormEvent) {
    e?.preventDefault();
    if (isBusy) return;
    setSavingNote(true);
    try {
      await onSaveNote(
        highlight.id,
        normalizedDraft.length > 0 ? normalizedDraft : null
      );
    } finally {
      setSavingNote(false);
    }
  }

  async function handleDelete() {
    if (isBusy) return;
    setDeleting(true);
    try {
      await onDelete(highlight.id);
    } finally {
      setDeleting(false);
    }
  }

  const placeAbove = anchorRect ? anchorRect.top > 280 : false;
  const positionStyle: React.CSSProperties | undefined = anchorRect
    ? {
        position: "fixed",
        top: placeAbove
          ? Math.max(12, anchorRect.top - 10)
          : Math.max(12, anchorRect.top + 10),
        left: `clamp(11.5rem, ${anchorRect.left}px, calc(100vw - 11.5rem))`,
        transform: placeAbove
          ? "translate(-50%, -100%)"
          : "translate(-50%, 0)",
      }
    : undefined;

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label="Highlight options"
      style={positionStyle}
      className="z-50 w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-[#d6cbbd] bg-white p-3.5 text-[#1c1917] shadow-xl"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: palette.hex }}
          />
          <span className="text-xs font-semibold text-[#1c1917]">
            {palette.label} Highlight
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close highlight popover"
          className="rounded-md p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Excerpt preview */}
      <blockquote
        dir="auto"
        style={{
          backgroundColor: palette.bgRgba,
          borderColor: palette.borderHex,
        }}
        className="mt-2 line-clamp-2 rounded-md border-l-2 px-2.5 py-1.5 text-xs leading-relaxed text-[#1c1917]"
      >
        {highlight.exact_text}
      </blockquote>

      {/* Color switcher */}
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[#57534e]">Color</span>
        <VibgyorHighlightToolbar
          activeColor={highlight.color}
          busy={isBusy}
          size="sm"
          onSelectColor={handleSelectColor}
        />
      </div>

      {/* Margin note editor */}
      <form onSubmit={handleSubmitNote} className="mt-3 space-y-2">
        <label
          htmlFor={`highlight-note-${highlight.id}`}
          className="block text-[11px] font-medium text-[#57534e]"
        >
          Margin Note
        </label>
        <textarea
          id={`highlight-note-${highlight.id}`}
          dir="auto"
          rows={2}
          value={noteDraft}
          disabled={isBusy}
          onChange={(e) => setNoteDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSubmitNote();
            }
          }}
          placeholder="Add a personal takeaway or question…"
          className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none"
        />
        {noteChanged && (
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isBusy}
              className="inline-flex items-center gap-1 rounded-lg bg-[#1c1917] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {savingNote ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Check className="h-3 w-3" />
              )}
              Save Note
            </button>
          </div>
        )}
      </form>

      {/* Actions */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-[#e5dfd5] pt-2.5">
        <div className="flex items-center gap-1.5">
          {onExplain && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onExplain(highlight)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
            >
              <Lightbulb className="h-3 w-3 text-[#9a3412]" />
              Explain
            </button>
          )}
          {onVisualize && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onVisualize(highlight)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
            >
              <Sparkles className="h-3 w-3 text-[#9a3412]" />
              Visualize
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={isBusy}
          onClick={handleDelete}
          aria-label="Delete highlight"
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
        >
          {deleting ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Trash2 className="h-3 w-3" />
          )}
          Delete
        </button>
      </div>
    </div>
  );
}
