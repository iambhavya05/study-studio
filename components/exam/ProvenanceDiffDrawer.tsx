"use client";

import { useMemo, useState } from "react";
import {
  Calendar,
  CheckCircle2,
  Columns2,
  Eye,
  FileText,
  GitCompare,
  Globe,
  Layers,
  ShieldCheck,
  Sparkles,
  Video,
} from "lucide-react";
import { MarkdownView } from "@/components/MarkdownView";
import { ModalDialog } from "@/components/ModalDialog";
import type { ProvenanceBlock, ProvenanceLayer } from "@/types/study-studio-v6-5";

export interface ProvenanceDiffData {
  chunkId: string;
  rawText: string;
  cleanedText: string;
  sourcePageRef: string | null;
  provenanceType: string;
  hasDiff: boolean;
  changedLines: Array<{ line: number; raw: string; cleaned: string }>;
}

export interface ProvenanceDiffDrawerProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  block?: ProvenanceBlock | null;
  diff?: ProvenanceDiffData | null;
  rawText?: string;
  cleanedText?: string | null;
  sourcePageRef?: string | null;
  provenanceLayer?: ProvenanceLayer;
  provenanceType?: string;
  isVerified?: boolean;
}

type DiffViewMode = "side_by_side" | "line_diff" | "markdown";

const LAYER_BADGE: Record<
  ProvenanceLayer,
  { label: string; className: string }
> = {
  verbatim: {
    label: "Layer 1 · Verbatim",
    className: "border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917]",
  },
  ai_cleaned: {
    label: "Layer 2 · AI-Cleaned",
    className: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  ai_generated: {
    label: "Layer 3 · AI-Generated",
    className: "border-violet-200 bg-violet-50 text-violet-800",
  },
};

function OriginTypeIcon({ provenanceType }: { provenanceType: string }) {
  const lower = provenanceType.toLowerCase();
  if (lower === "current_affairs") {
    return <Calendar className="h-3 w-3" aria-hidden="true" />;
  }
  if (lower === "youtube" || lower === "video_segment") {
    return <Video className="h-3 w-3" aria-hidden="true" />;
  }
  if (lower === "web_url") {
    return <Globe className="h-3 w-3" aria-hidden="true" />;
  }
  if (lower === "ai_generated") {
    return <Sparkles className="h-3 w-3" aria-hidden="true" />;
  }
  return <FileText className="h-3 w-3" aria-hidden="true" />;
}

export function ProvenanceDiffDrawer({
  open,
  onClose,
  title,
  block,
  diff,
  rawText: rawProp,
  cleanedText: cleanedProp,
  sourcePageRef: pageRefProp,
  provenanceLayer: layerProp,
  provenanceType: typeProp,
  isVerified: verifiedProp,
}: ProvenanceDiffDrawerProps) {
  const [viewMode, setViewMode] = useState<DiffViewMode>("side_by_side");

  const resolvedRaw = diff?.rawText ?? block?.raw_text ?? rawProp ?? "";
  const resolvedCleaned =
    diff?.cleanedText ?? block?.cleaned_text ?? cleanedProp ?? resolvedRaw;
  const resolvedPageRef =
    diff?.sourcePageRef ?? block?.source_page_ref ?? pageRefProp ?? null;
  const resolvedType =
    diff?.provenanceType ?? block?.provenance_type ?? typeProp ?? "verbatim";
  const resolvedLayer: ProvenanceLayer =
    block?.provenance_layer ??
    layerProp ??
    (resolvedCleaned !== resolvedRaw ? "ai_cleaned" : "verbatim");
  const resolvedVerified = block?.is_verified ?? verifiedProp ?? false;
  const resolvedTitle =
    title || block?.topic_title || block?.chapter_title || "3-Layer Source Provenance Diff";

  const lineDiffs = useMemo(() => {
    if (diff?.changedLines) {
      return diff.changedLines;
    }
    const rawLines = resolvedRaw.replace(/\r\n/g, "\n").split("\n");
    const cleanedLines = resolvedCleaned.replace(/\r\n/g, "\n").split("\n");
    const maxLen = Math.max(rawLines.length, cleanedLines.length);
    const changed: Array<{ line: number; raw: string; cleaned: string }> = [];
    for (let i = 0; i < maxLen; i++) {
      const r = rawLines[i] ?? "";
      const c = cleanedLines[i] ?? "";
      if (r !== c) {
        changed.push({ line: i + 1, raw: r, cleaned: c });
      }
    }
    return changed;
  }, [diff, resolvedRaw, resolvedCleaned]);

  const hasDiff = diff?.hasDiff ?? (lineDiffs.length > 0 || resolvedRaw !== resolvedCleaned);
  const layerMeta = LAYER_BADGE[resolvedLayer] ?? LAYER_BADGE.ai_cleaned;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={resolvedTitle}
      subtitle="Audit Layer 1 Immutable Raw Extracted Text against Layer 2 AI-Cleaned Text"
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-4">
        {/* Provenance Meta & Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${layerMeta.className}`}
            >
              <Layers className="h-3 w-3" aria-hidden="true" />
              {layerMeta.label}
            </span>

            {resolvedPageRef && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-[#9a3412]">
                <OriginTypeIcon provenanceType={resolvedType} />
                <span>{resolvedPageRef}</span>
              </span>
            )}

            <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 text-[11px] text-[#57534e]">
              {resolvedType}
            </span>

            {resolvedVerified && (
              <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                Verified
              </span>
            )}
          </div>

          <div
            role="tablist"
            aria-label="Provenance diff view mode"
            className="inline-flex items-center rounded-lg border border-[#e5dfd5] bg-white p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "side_by_side"}
              onClick={() => setViewMode("side_by_side")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === "side_by_side"
                  ? "bg-[#1c1917] text-white"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
              Side-by-Side
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "line_diff"}
              onClick={() => setViewMode("line_diff")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === "line_diff"
                  ? "bg-[#1c1917] text-white"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <GitCompare className="h-3.5 w-3.5" aria-hidden="true" />
              Line Diff ({lineDiffs.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "markdown"}
              onClick={() => setViewMode("markdown")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === "markdown"
                  ? "bg-[#1c1917] text-white"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              Cleaned View
            </button>
          </div>
        </div>

        {/* Diff Status Strip */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
            hasDiff
              ? "border-amber-200 bg-[#fff7ed] text-[#9a3412]"
              : "border-teal-200 bg-teal-50/70 text-[#0f766e]"
          }`}
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            {hasDiff ? (
              <>
                <GitCompare className="h-3.5 w-3.5" aria-hidden="true" />
                {lineDiffs.length} line{lineDiffs.length === 1 ? "" : "s"} normalized from
                immutable Layer 1 raw extract without altering legal or factual substance.
              </>
            ) : (
              <>
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Layer 2 Cleaned Text matches Layer 1 Immutable Raw Text verbatim.
              </>
            )}
          </span>
          <span className="font-mono text-[11px] text-[#57534e]">
            {resolvedRaw.length} → {resolvedCleaned.length} chars
          </span>
        </div>

        {/* View Content */}
        {viewMode === "side_by_side" && (
          <div className="grid gap-3 md:grid-cols-2">
            <section className="flex flex-col rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 border-b border-[#e5dfd5] pb-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                  Layer 1 · Immutable Raw Extracted Text
                </h2>
                <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#57534e]">
                  Read-Only
                </span>
              </div>
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-[#1c1917]">
                {resolvedRaw || "(No raw text recorded)"}
              </pre>
            </section>

            <section className="flex flex-col rounded-xl border border-teal-200 bg-teal-50/25 p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 border-b border-teal-200/70 pb-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#0f766e]">
                  Layer 2 · AI-Cleaned Text
                </h2>
                <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#0f766e]">
                  OCR / Spacing Normalized
                </span>
              </div>
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-[#1c1917]">
                {resolvedCleaned || "(No cleaned text recorded)"}
              </pre>
            </section>
          </div>
        )}

        {viewMode === "line_diff" && (
          <div className="rounded-xl border border-[#e5dfd5] bg-white">
            {lineDiffs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#57534e]">
                No line-level changes between Layer 1 raw text and Layer 2 cleaned text.
              </div>
            ) : (
              <div className="max-h-96 divide-y divide-[#e5dfd5] overflow-y-auto font-mono text-xs">
                {lineDiffs.map((item) => (
                  <div key={`diff-line-${item.line}`} className="p-3 space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
                      Line {item.line}
                    </div>
                    <div className="rounded-md border border-rose-200 bg-rose-50/70 px-2.5 py-1.5 text-rose-950 whitespace-pre-wrap break-words">
                      <span className="mr-2 select-none font-bold text-rose-700">−</span>
                      {item.raw || "(empty line)"}
                    </div>
                    <div className="rounded-md border border-teal-200 bg-teal-50/70 px-2.5 py-1.5 text-teal-950 whitespace-pre-wrap break-words">
                      <span className="mr-2 select-none font-bold text-[#0f766e]">+</span>
                      {item.cleaned || "(empty line)"}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {viewMode === "markdown" && (
          <div className="max-h-96 overflow-y-auto rounded-xl border border-[#e5dfd5] bg-white p-4">
            <MarkdownView
              content={resolvedCleaned || resolvedRaw || "_No content available._"}
              variant="companion"
            />
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
