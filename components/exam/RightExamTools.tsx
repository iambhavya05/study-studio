"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import {
  BookOpenCheck,
  Compass,
  Image as ImageIcon,
  Languages,
  Loader2,
  Send,
  Sparkles,
  Target,
  Zap,
} from "lucide-react";
import { LANGUAGE_MODES } from "@/lib/domains";
import type { LanguageMode } from "@/lib/types";
import type { ExamProfile, LearningNode } from "@/lib/exam/types";

export interface RightExamToolsProps {
  activeNode: LearningNode | null;
  examProfile: ExamProfile | null;
  selectedText?: string;
  hasApiKey?: boolean;
  isExplaining?: boolean;
  onExplain: (mode: LanguageMode, customPrompt?: string) => void;
  onGenerateVisual?: (presetOrCustom?: string) => void;
  onGenerateTargetedDrills: (node: LearningNode) => void;
  onWhyMattersExam: (node: LearningNode) => void;
  existingCompanionSlot?: ReactNode;
}

const VISUAL_PRESETS: Array<{ id: string; label: string }> = [
  { id: "step_flowchart", label: "Step Flowchart" },
  { id: "comparison_table", label: "Comparison Matrix" },
  { id: "mind_map", label: "Concept Map" },
  { id: "storyboard_frames", label: "Storyboard" },
];

export function RightExamTools({
  activeNode,
  examProfile,
  selectedText,
  hasApiKey = true,
  isExplaining = false,
  onExplain,
  onGenerateVisual,
  onGenerateTargetedDrills,
  onWhyMattersExam,
  existingCompanionSlot,
}: RightExamToolsProps) {
  const [selectedLang, setSelectedLang] = useState<LanguageMode>("english");
  const [customPrompt, setCustomPrompt] = useState("");
  const [visualPrompt, setVisualPrompt] = useState("");
  const [selectedPreset, setSelectedPreset] = useState<string>("step_flowchart");

  const examDisplayName = examProfile?.name || "Target Exam";

  function handleCustomSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = customPrompt.trim();
    onExplain(selectedLang, cleaned || undefined);
  }

  return (
    <aside
      aria-label="Exam intelligence companion tools"
      className="flex h-full flex-col border-l border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917]"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-3.5 space-y-4">
        {/* Header Context */}
        <div className="rounded-xl border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#9a3412]">
              <Compass className="h-3 w-3" aria-hidden="true" />
              Exam Copilot
            </span>
            {!hasApiKey && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                API Key Missing
              </span>
            )}
          </div>
          <p className="mt-1 truncate font-serif text-sm font-semibold text-[#1c1917]">
            {activeNode ? activeNode.title : "No node selected"}
          </p>
          {selectedText && selectedText.trim().length > 0 && (
            <blockquote className="mt-2 line-clamp-2 rounded-md border-l-2 border-[#9a3412] bg-[#faf8f5] px-2.5 py-1 text-[11px] italic text-[#57534e]">
              “{selectedText.trim()}”
            </blockquote>
          )}
        </div>

        {/* 4-Language Explanation + Custom Prompt */}
        <section className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
              <Languages className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              Explain in 4 Languages
            </h3>
            {isExplaining && (
              <span className="inline-flex items-center gap-1 text-[11px] text-[#9a3412]">
                <Loader2 className="h-3 w-3 animate-spin" />
                Thinking...
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {LANGUAGE_MODES.map((mode) => {
              const active = selectedLang === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  disabled={isExplaining}
                  onClick={() => {
                    setSelectedLang(mode.id);
                    onExplain(mode.id, customPrompt.trim() || undefined);
                  }}
                  className={`rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-colors disabled:opacity-50 ${
                    active
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : "border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917] hover:border-[#d6cbbd]"
                  }`}
                >
                  {mode.shortLabel}
                </button>
              );
            })}
          </div>

          <form onSubmit={handleCustomSubmit} className="space-y-2">
            <label
              htmlFor="right-exam-custom-prompt"
              className="block text-[11px] font-medium text-[#57534e]"
            >
              Custom Exam Question / Prompt
            </label>
            <textarea
              id="right-exam-custom-prompt"
              rows={2}
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder="e.g., Break down exceptions, give an IRAC example, or clarify subtle distractors..."
              className="w-full resize-none rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2 text-xs text-[#1c1917] placeholder:text-[#57534e]/70 focus:border-[#9a3412] focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={isExplaining}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#44403c] disabled:opacity-50"
            >
              {isExplaining ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Ask in {LANGUAGE_MODES.find((m) => m.id === selectedLang)?.shortLabel}</span>
            </button>
          </form>
        </section>

        {/* Objective-First Exam Actions */}
        <section className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-2.5">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
            <Target className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            Objective-First Actions
          </h3>

          <button
            type="button"
            disabled={!activeNode}
            onClick={() => activeNode && onWhyMattersExam(activeNode)}
            className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5 text-left transition-colors hover:border-[#9a3412]/50 hover:bg-[#fff7ed] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9a3412]">
                <BookOpenCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Why this matters for {examDisplayName}
              </span>
              {activeNode && (
                <span className="font-mono text-[10px] font-semibold text-[#57534e]">
                  {Math.round(activeNode.exam_weightage)}% wt
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] text-[#57534e]">
              Inspect question patterns, common traps, and exact syllabus role.
            </p>
          </button>

          <button
            type="button"
            disabled={!activeNode}
            onClick={() => activeNode && onGenerateTargetedDrills(activeNode)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#0d5f59] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Generate Targeted Drills</span>
          </button>
        </section>

        {/* AI Visual Generator Trigger */}
        {onGenerateVisual && (
          <section className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-2.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
              <ImageIcon className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              AI Visual Generator
            </h3>

            <div className="flex flex-wrap gap-1.5">
              {VISUAL_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setSelectedPreset(preset.id)}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                    selectedPreset === preset.id
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="flex gap-1.5">
              <input
                type="text"
                value={visualPrompt}
                onChange={(e) => setVisualPrompt(e.target.value)}
                placeholder="Optional visual focus..."
                aria-label="Custom visual focus"
                className="min-w-0 flex-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#57534e]/70 focus:border-[#9a3412] focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() =>
                  onGenerateVisual(visualPrompt.trim() || selectedPreset)
                }
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#9a3412]/30 bg-[#9a3412] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12]"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Visual
              </button>
            </div>
          </section>
        )}

        {/* Existing Companion Slot (Explanations, Visuals, Media, Doubts, Notes, Anomalies) */}
        {existingCompanionSlot && (
          <section className="border-t border-[#e5dfd5] pt-3">
            {existingCompanionSlot}
          </section>
        )}
      </div>
    </aside>
  );
}
