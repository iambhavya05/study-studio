"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  ChevronDown,
  Clock,
  Film,
  GitBranch,
  Lightbulb,
  Loader2,
  Network,
  Sparkles,
  Table2,
  Wand2,
} from "lucide-react";
import type { VisualizeMode, VisualizePreset } from "@/types/study-studio-v4";

export interface VisualizeRunParams {
  mode: VisualizeMode;
  preset?: VisualizePreset;
  customPrompt?: string;
}

export interface VisualizeSplitButtonProps {
  chunkId?: string;
  selectedText?: string;
  loading?: boolean;
  hasSelection?: boolean;
  compact?: boolean;
  onRunVisualize: (params: VisualizeRunParams) => Promise<void> | void;
}

export interface VisualizePresetOption {
  id: VisualizePreset;
  label: string;
  shortLabel: string;
  description: string;
  mode: VisualizeMode;
}

export const VISUALIZE_PRESETS: readonly VisualizePresetOption[] = [
  {
    id: "auto_best_fit",
    label: "Auto (Best Fit)",
    shortLabel: "Auto",
    description: "Pick the clearest diagram for this passage",
    mode: "auto",
  },
  {
    id: "storyboard_frames",
    label: "Storyboard Frames",
    shortLabel: "Storyboard",
    description: "Step-by-step illustrated scene sequence",
    mode: "preset",
  },
  {
    id: "step_flowchart",
    label: "Step-by-Step Flowchart",
    shortLabel: "Flowchart",
    description: "Causal steps, branches, and outcomes",
    mode: "preset",
  },
  {
    id: "mind_map",
    label: "Mind Map",
    shortLabel: "Mind Map",
    description: "Central concept radiating to key branches",
    mode: "preset",
  },
  {
    id: "comparison_table",
    label: "Comparison Table",
    shortLabel: "Compare",
    description: "Side-by-side matrix of contrasts & rules",
    mode: "preset",
  },
  {
    id: "timeline",
    label: "Timeline",
    shortLabel: "Timeline",
    description: "Chronological or ordered milestones",
    mode: "preset",
  },
  {
    id: "real_world_analogy",
    label: "Real-World Analogy",
    shortLabel: "Analogy",
    description: "Map abstract ideas to everyday scenes",
    mode: "preset",
  },
] as const;

export function renderPresetIcon(preset: VisualizePreset, className = "h-3.5 w-3.5") {
  switch (preset) {
    case "auto_best_fit":
      return <Sparkles className={className} />;
    case "storyboard_frames":
      return <Film className={className} />;
    case "step_flowchart":
      return <GitBranch className={className} />;
    case "mind_map":
      return <Network className={className} />;
    case "comparison_table":
      return <Table2 className={className} />;
    case "timeline":
      return <Clock className={className} />;
    case "real_world_analogy":
      return <Lightbulb className={className} />;
  }
}

export function VisualizeSplitButton({
  chunkId,
  selectedText,
  loading = false,
  hasSelection = false,
  compact = false,
  onRunVisualize,
}: VisualizeSplitButtonProps) {
  const [open, setOpen] = useState(false);
  const [customPrompt, setCustomPrompt] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const handlePrimaryClick = () => {
    if (loading) return;
    setOpen(false);
    void onRunVisualize({ mode: "auto", preset: "auto_best_fit" });
  };

  const handlePresetClick = (option: VisualizePresetOption) => {
    if (loading) return;
    setOpen(false);
    void onRunVisualize({ mode: option.mode, preset: option.id });
  };

  const handleCustomSubmit = () => {
    const trimmed = customPrompt.trim();
    if (!trimmed || loading) return;
    setOpen(false);
    setCustomPrompt("");
    void onRunVisualize({ mode: "custom", customPrompt: trimmed });
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleCustomSubmit();
    }
  };

  const buttonTitle = hasSelection
    ? "Visualize selected text immediately"
    : selectedText?.trim()
      ? "Visualize passage immediately"
      : "Visualize current chunk immediately";

  const wrapperClass = compact
    ? "inline-flex items-stretch overflow-hidden rounded-lg border border-amber-500 bg-amber-600 text-white shadow-xs"
    : "inline-flex items-stretch overflow-hidden rounded-lg border border-amber-300 bg-[#fff7ed] text-[#9a3412]";

  const primaryBtnClass = compact
    ? "inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-60"
    : "inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#9a3412] hover:bg-amber-100/70 disabled:opacity-50";

  const dividerClass = compact
    ? "border-l border-amber-400/60 px-1.5 py-1.5 text-white hover:bg-amber-500 disabled:opacity-60"
    : "border-l border-amber-300 px-1.5 py-1.5 text-[#9a3412] hover:bg-amber-100/70 disabled:opacity-50";

  return (
    <div
      ref={rootRef}
      data-chunk-id={chunkId}
      className="relative inline-flex text-left"
    >
      <div className={wrapperClass}>
        <button
          type="button"
          onClick={handlePrimaryClick}
          disabled={loading}
          title={buttonTitle}
          className={primaryBtnClass}
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          <span>Visualize</span>
        </button>
        <button
          ref={toggleRef}
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          disabled={loading}
          aria-label="Choose visualization style"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={popoverId}
          className={`inline-flex items-center justify-center transition-colors ${dividerClass}`}
        >
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Visualization presets and custom prompt"
          className="absolute right-0 top-full z-50 mt-1.5 w-72 rounded-xl border border-[#e5dfd5] bg-white p-2.5 text-[#1c1917] shadow-xl"
        >
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#78716c]">
              Visual Style
            </span>
            {hasSelection && (
              <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-[#9a3412]">
                Selection
              </span>
            )}
          </div>

          <div className="space-y-0.5">
            {VISUALIZE_PRESETS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => handlePresetClick(option)}
                disabled={loading}
                className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[#faf8f5] focus:bg-[#faf8f5] focus:outline-none disabled:opacity-50"
              >
                <span className="mt-0.5 shrink-0 text-[#9a3412]">
                  {renderPresetIcon(option.id, "h-3.5 w-3.5")}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-medium text-[#1c1917]">
                    {option.label}
                  </span>
                  <span className="block text-[10px] leading-snug text-[#78716c]">
                    {option.description}
                  </span>
                </span>
              </button>
            ))}
          </div>

          <div className="mt-2 border-t border-[#f3efe9] pt-2">
            <label
              htmlFor={`${popoverId}-custom`}
              className="mb-1 flex items-center gap-1 text-[11px] font-medium text-[#57534e]"
            >
              <Wand2 className="h-3 w-3 text-[#9a3412]" />
              Custom Prompt
            </label>
            <textarea
              id={`${popoverId}-custom`}
              rows={2}
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder="How do you want to visualize this?"
              className="w-full resize-none rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none"
            />
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="text-[10px] text-[#a8a29e]">
                Enter to generate
              </span>
              <button
                type="button"
                onClick={handleCustomSubmit}
                disabled={!customPrompt.trim() || loading}
                className="inline-flex items-center gap-1 rounded-lg bg-[#1c1917] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#292524] disabled:opacity-40"
              >
                <Sparkles className="h-3 w-3" />
                Generate
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
