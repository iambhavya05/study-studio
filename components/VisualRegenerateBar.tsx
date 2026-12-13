"use client";

import { useState, type KeyboardEvent } from "react";
import { ChevronDown, Loader2, RefreshCw, Sparkles } from "lucide-react";
import type { VisualizePreset } from "@/types/study-studio-v4";
import {
  renderPresetIcon,
  VISUALIZE_PRESETS,
  type VisualizePresetOption,
  type VisualizeRunParams,
} from "./VisualizeSplitButton";

export interface VisualRegenerateBarProps {
  onRegenerate: (params: VisualizeRunParams) => Promise<void> | void;
  loading?: boolean;
  activePreset?: VisualizePreset;
  selectedText?: string;
}

export function VisualRegenerateBar({
  onRegenerate,
  loading = false,
  activePreset,
  selectedText,
}: VisualRegenerateBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [customPrompt, setCustomPrompt] = useState("");

  const handlePresetClick = (option: VisualizePresetOption) => {
    if (loading) return;
    void onRegenerate({ mode: option.mode, preset: option.id });
  };

  const handleCustomSubmit = () => {
    const trimmed = customPrompt.trim();
    if (!trimmed || loading) return;
    setCustomPrompt("");
    void onRegenerate({ mode: "custom", customPrompt: trimmed });
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      handleCustomSubmit();
    }
  };

  const quickPresets = VISUALIZE_PRESETS.slice(0, 4);

  return (
    <div className="rounded-xl border border-[#e5dfd5] bg-white p-2.5 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5]"
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9a3412]" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5 text-[#9a3412]" />
          )}
          <span>View differently…</span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-[#78716c] transition-transform ${
              expanded ? "rotate-180" : ""
            }`}
          />
        </button>

        <div className="flex flex-wrap items-center gap-1">
          {quickPresets.map((option) => {
            const isActive = activePreset === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={loading}
                onClick={() => handlePresetClick(option)}
                title={option.description}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50 ${
                  isActive
                    ? "border-[#9a3412] bg-[#9a3412] text-white"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:border-amber-300 hover:bg-[#fff7ed] hover:text-[#9a3412]"
                }`}
              >
                {renderPresetIcon(option.id, "h-3 w-3")}
                <span>{option.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {expanded && (
        <div className="mt-2.5 space-y-2 border-t border-[#f3efe9] pt-2.5">
          {selectedText?.trim() && (
            <p className="truncate text-[10px] text-[#78716c]">
              Target: &ldquo;{selectedText.trim()}&rdquo;
            </p>
          )}

          <div className="flex flex-wrap gap-1.5">
            {VISUALIZE_PRESETS.map((option) => {
              const isActive = activePreset === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  disabled={loading}
                  onClick={() => handlePresetClick(option)}
                  title={option.description}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                    isActive
                      ? "border-[#9a3412] bg-[#9a3412] text-white"
                      : "border-[#e5dfd5] bg-[#faf8f5] text-[#44403c] hover:border-amber-300 hover:bg-[#fff7ed] hover:text-[#9a3412]"
                  }`}
                >
                  {renderPresetIcon(option.id, "h-3 w-3")}
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              onKeyDown={handleInputKeyDown}
              disabled={loading}
              aria-label="Custom visualization prompt"
              placeholder="How do you want to visualize this?"
              className="min-w-0 flex-1 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none disabled:opacity-60"
            />
            <button
              type="button"
              onClick={handleCustomSubmit}
              disabled={!customPrompt.trim() || loading}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#1c1917] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-40"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>Generate</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
