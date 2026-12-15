"use client";

import { useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  GitCompare,
  Globe,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Loader2,
  Printer,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { MarkdownView } from "@/components/MarkdownView";
import { ModalDialog } from "@/components/ModalDialog";
import { ProvenanceDiffDrawer } from "./ProvenanceDiffDrawer";
import { SourceConflictBanner } from "./SourceConflictBanner";
import { VIBGYOR_PALETTE, type HighlightRecord, type VibgyorColor } from "@/types/study-studio-v4";
import type { LearningNode, ProvenanceBlock } from "@/lib/exam/types";
import type {
  ProvenanceBlock as TrackProvenanceBlock,
  SourceConflictItem,
} from "@/types/study-studio-v6-5";

export interface ProvenanceReaderProps {
  node: LearningNode | null;
  blocks: ProvenanceBlock[];
  conflictCount?: number;
  onResolvedConflict?: () => void;
  onExportCheatSheet?: () => void;
  fallbackReaderSlot?: ReactNode;
  highlights?: HighlightRecord[];
  subjectId?: string;
  trackId?: string | null;
  trackConflicts?: SourceConflictItem[];
  onTrackConflictsChanged?: () => void;
}

type ConflictResolutionAction = "keep_this" | "dismiss_other" | "keep_both";

const VIBGYOR_ORDER: VibgyorColor[] = [
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "indigo",
  "violet",
];

const VIBGYOR_EXAM_ROLE: Record<VibgyorColor, string> = {
  red: "Exceptions, Traps & Negatives",
  orange: "Case Laws, Examples & Applications",
  yellow: "Core Principles & High-Yield Rules",
  green: "Definitions & Key Terms",
  blue: "Facts, Dates & Statutes",
  indigo: "Counterarguments & Nuances",
  violet: "Synthesis & Connections",
};

function encodeMediaPath(rawPath: string): string {
  const cleaned = rawPath
    .trim()
    .replace(/^\/+/, "")
    .replace(/^api\/media\/+/, "");
  return cleaned
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function getSourceBadgeMeta(block: ProvenanceBlock): {
  kind: "pdf" | "web" | "ca" | "ai" | "source";
  label: string;
} {
  const pt = (block.provenance_type || "").toLowerCase();
  const st = (block.source_type || "").toLowerCase();
  const ref = (block.source_page_ref || "").trim();

  if (block.provenance_layer === "ai_generated" || pt === "ai_generated") {
    return { kind: "ai", label: "AI-Generated" };
  }
  if (pt === "current_affairs" || /^ca\b/i.test(ref)) {
    return { kind: "ca", label: ref || "CA Date" };
  }
  if (st === "pdf" || pt === "pdf_page") {
    return {
      kind: "pdf",
      label: ref ? `PDF ${ref}` : "PDF Source",
    };
  }
  if (st === "website" || st === "web_import" || pt === "web_url") {
    return {
      kind: "web",
      label: ref ? `Web · ${ref}` : "Web",
    };
  }
  return {
    kind: "source",
    label: ref || st.toUpperCase() || "Source",
  };
}

function buildCheatSheetMarkdown(params: {
  node: LearningNode | null;
  blocks: ProvenanceBlock[];
  highlights: HighlightRecord[];
}): string {
  const { node, blocks, highlights } = params;
  const title = node ? `${node.title} — 1-Page Rapid Revision Cheat Sheet` : "VIBGYOR 1-Page Rapid Revision Cheat Sheet";
  const lines: string[] = [`# ${title}`, ""];

  if (node) {
    lines.push(
      `> **Section:** ${node.section_key || "General"} · **Weightage:** ${Math.round(node.exam_weightage)}% · **Target Bloom:** ${node.required_bloom_level}`,
      ""
    );
    if (node.description) {
      lines.push(`**Objective:** ${node.description}`, "");
    }
  }

  if (highlights.length > 0) {
    lines.push("## VIBGYOR High-Yield Highlights", "");
    const byColor = new Map<VibgyorColor, HighlightRecord[]>();
    for (const hl of highlights) {
      const list = byColor.get(hl.color) ?? [];
      list.push(hl);
      byColor.set(hl.color, list);
    }
    for (const color of VIBGYOR_ORDER) {
      const group = byColor.get(color);
      if (!group || group.length === 0) continue;
      const meta = VIBGYOR_PALETTE[color];
      lines.push(`### ${meta.label} — ${VIBGYOR_EXAM_ROLE[color]}`);
      for (const item of group) {
        const noteSuffix = item.note ? ` *(Note: ${item.note})*` : "";
        lines.push(`- ${item.exact_text.trim()}${noteSuffix}`);
      }
      lines.push("");
    }
  } else if (blocks.length > 0) {
    lines.push("## Distilled Revision Points (From Provenance Blocks)", "");
    for (const blk of blocks) {
      const text = (blk.cleaned_text || blk.assembled_markdown || "").trim();
      if (!text) continue;
      const badge = getSourceBadgeMeta(blk).label;
      const excerpt = text
        .split(/\n+/)
        .filter((l) => l.trim().length > 0)
        .slice(0, 3)
        .join(" ");
      lines.push(`- **[${blk.topic_title || blk.chapter_title} · ${badge}]**: ${excerpt.slice(0, 320)}${excerpt.length > 320 ? "..." : ""}`);
    }
    lines.push("");
  } else {
    lines.push("_No VIBGYOR highlights or provenance blocks found yet. Highlight key passages in the reader to populate this rapid revision sheet._");
  }

  return lines.join("\n");
}

export function ProvenanceReader({
  node,
  blocks,
  conflictCount = 0,
  onResolvedConflict,
  onExportCheatSheet,
  fallbackReaderSlot,
  highlights,
  subjectId,
  trackId = null,
  trackConflicts = [],
  onTrackConflictsChanged,
}: ProvenanceReaderProps) {
  const [rawDiffOpen, setRawDiffOpen] = useState<Record<string, boolean>>({});
  const [diffDrawerBlock, setDiffDrawerBlock] = useState<ProvenanceBlock | null>(
    null
  );
  const [metaDrawerOpen, setMetaDrawerOpen] = useState<Record<string, boolean>>({});
  const [resolvingLinkId, setResolvingLinkId] = useState<string | null>(null);
  const [resolvedIds, setResolvedIds] = useState<Record<string, boolean>>({});
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [showFallbackAlongside, setShowFallbackAlongside] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{
    src: string;
    alt: string;
  } | null>(null);

  const [cheatSheetOpen, setCheatSheetOpen] = useState(false);
  const [cheatSheetMd, setCheatSheetMd] = useState("");
  const [exportBusy, setExportBusy] = useState(false);
  const [downloadedNotice, setDownloadedNotice] = useState(false);

  const conflictingBlocks = useMemo(
    () =>
      blocks.filter((b) => b.conflict_flag && !resolvedIds[b.link_id]),
    [blocks, resolvedIds]
  );

  const effectiveConflictCount = Math.max(
    conflictingBlocks.length,
    conflictCount > 0 && conflictingBlocks.length === 0
      ? 0
      : conflictCount
  );

  const hasAnyConflict =
    conflictingBlocks.length > 0 || (conflictCount > 0 && blocks.length === 0);

  async function handleResolveConflict(
    block: ProvenanceBlock,
    action: ConflictResolutionAction
  ) {
    setResolvingLinkId(block.link_id);
    setConflictError(null);
    try {
      const otherConflict = conflictingBlocks.find(
        (b) => b.link_id !== block.link_id
      );
      const res = await fetch("/api/exam/conflicts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          linkId: block.link_id,
          action,
          conflictingLinkId: otherConflict?.link_id,
          resolutionNote: `Resolved via ProvenanceReader (${action})`,
        }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(errData.error || `Failed to resolve conflict (${res.status})`);
      }
      setResolvedIds((prev) => ({
        ...prev,
        [block.link_id]: true,
        ...(action === "dismiss_other" && otherConflict
          ? { [otherConflict.link_id]: true }
          : {}),
      }));
      onResolvedConflict?.();
    } catch (err) {
      setConflictError(
        err instanceof Error ? err.message : "Could not resolve conflict."
      );
    } finally {
      setResolvingLinkId(null);
    }
  }

  async function handleExportCheatSheetClick() {
    if (onExportCheatSheet) {
      onExportCheatSheet();
      return;
    }

    setExportBusy(true);
    try {
      let resolvedHighlights = highlights ?? [];
      if (resolvedHighlights.length === 0 && subjectId) {
        const res = await fetch(
          `/api/highlights?subjectId=${encodeURIComponent(subjectId)}`
        );
        if (res.ok) {
          const data = (await res.json()) as {
            highlights?: HighlightRecord[];
          };
          resolvedHighlights = data.highlights ?? [];
        }
      }
      const md = buildCheatSheetMarkdown({
        node,
        blocks,
        highlights: resolvedHighlights,
      });
      setCheatSheetMd(md);
      setCheatSheetOpen(true);
    } finally {
      setExportBusy(false);
    }
  }

  function downloadCheatSheetMd() {
    const slug = (node?.title || "rapid-revision")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const blob = new Blob([cheatSheetMd], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug || "cheat-sheet"}-rapid-revision.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDownloadedNotice(true);
    setTimeout(() => setDownloadedNotice(false), 2000);
  }

  return (
    <div className="flex h-full flex-col bg-[#faf8f5] text-[#1c1917]">
      {/* Reader Header */}
      <header className="shrink-0 border-b border-[#e5dfd5] bg-white px-5 py-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-[#57534e]">
              <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[#9a3412]">
                <Layers className="h-3 w-3" aria-hidden="true" />
                3-Layer Provenance Reader
              </span>
              {node && (
                <>
                  <span>· {node.section_key.replace(/[-_]/g, " ")}</span>
                  <span>· {Math.round(node.exam_weightage)}% Weightage</span>
                  <span>· Bloom: {node.required_bloom_level}</span>
                </>
              )}
            </div>
            <h1 className="mt-1 font-serif text-xl font-semibold tracking-tight text-[#1c1917]">
              {node ? node.title : "Select a Competency or Topic"}
            </h1>
            {node?.description && (
              <p className="mt-0.5 text-xs leading-relaxed text-[#57534e]">
                {node.description}
              </p>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {fallbackReaderSlot && blocks.length > 0 && (
              <button
                type="button"
                onClick={() => setShowFallbackAlongside((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs font-medium text-[#57534e] hover:text-[#1c1917]"
              >
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                {showFallbackAlongside ? "Show Provenance" : "Raw Source View"}
              </button>
            )}

            <button
              type="button"
              disabled={exportBusy}
              onClick={handleExportCheatSheetClick}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#0f766e]/30 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-[#0f766e] transition-colors hover:bg-teal-100/80 disabled:opacity-60"
            >
              {exportBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Highlighter className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Export VIBGYOR Highlights → 1-Page Rapid Revision Cheat Sheet</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Scrollable Area */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="mx-auto max-w-4xl space-y-5">
          {/* Phase 6.5 Track-Level Source Conflict Banner */}
          {trackId && trackConflicts.length > 0 && (
            <SourceConflictBanner
              trackId={trackId}
              conflicts={trackConflicts}
              syllabusNodeId={node?.id}
              onResolved={() => {
                onTrackConflictsChanged?.();
                onResolvedConflict?.();
              }}
            />
          )}

          {/* Conflict Resolution Banner */}
          {hasAnyConflict && (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50/90 p-4 shadow-xs"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle
                  className="mt-0.5 h-5 w-5 shrink-0 text-[#9a3412]"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div>
                    <h2 className="text-sm font-semibold text-[#1c1917]">
                      Source Contradiction Detected (
                      {effectiveConflictCount || conflictingBlocks.length})
                    </h2>
                    <p className="mt-0.5 text-xs text-[#57534e]">
                      Multiple sources mapped to this node appear to conflict.
                      Choose which source to treat as authoritative without losing
                      your raw audit trail.
                    </p>
                  </div>

                  {conflictError && (
                    <p className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800">
                      {conflictError}
                    </p>
                  )}

                  {conflictingBlocks.map((blk) => {
                    const busy = resolvingLinkId === blk.link_id;
                    return (
                      <div
                        key={`conflict-${blk.link_id}`}
                        className="rounded-lg border border-amber-200 bg-white p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[#1c1917]">
                              {blk.topic_title || blk.chapter_title}
                              {blk.source_page_ref
                                ? ` · ${blk.source_page_ref}`
                                : ""}
                            </p>
                            {blk.conflict_note && (
                              <p className="mt-0.5 text-xs text-[#9a3412]">
                                {blk.conflict_note}
                              </p>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                handleResolveConflict(blk, "keep_this")
                              }
                              className="inline-flex items-center gap-1 rounded-md bg-[#0f766e] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
                            >
                              {busy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Check className="h-3 w-3" />
                              )}
                              Keep This Source
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                handleResolveConflict(blk, "dismiss_other")
                              }
                              className="rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
                            >
                              Dismiss Other
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                handleResolveConflict(blk, "keep_both")
                              }
                              className="rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-[11px] font-medium text-[#57534e] hover:text-[#1c1917] disabled:opacity-50"
                            >
                              Keep Both
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Either Fallback Reader or Assembled Provenance Blocks */}
          {showFallbackAlongside && fallbackReaderSlot ? (
            <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
              {fallbackReaderSlot}
            </div>
          ) : blocks.length === 0 ? (
            fallbackReaderSlot ? (
              <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
                {fallbackReaderSlot}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[#e5dfd5] bg-white p-8 text-center">
                <FileText className="mx-auto mb-2 h-6 w-6 text-[#57534e]/60" />
                <h3 className="font-serif text-base font-semibold text-[#1c1917]">
                  No Source Blocks Mapped Yet
                </h3>
                <p className="mx-auto mt-1 max-w-md text-xs text-[#57534e]">
                  Ingest a PDF, web article, YouTube transcript, or Current
                  Affairs update to automatically link 3-layer verified chunks
                  and extracted diagrams to this node.
                </p>
              </div>
            )
          ) : (
            <div className="space-y-4">
              {blocks.map((block) => {
                const badge = getSourceBadgeMeta(block);
                const showDiff = Boolean(rawDiffOpen[block.link_id]);
                const showMeta = Boolean(metaDrawerOpen[block.link_id]);
                const primaryContent =
                  block.cleaned_text || block.assembled_markdown || block.raw_text;
                const hasMeaningfulDiff =
                  Boolean(block.cleaned_text) &&
                  block.cleaned_text?.trim() !== block.raw_text?.trim();

                return (
                  <article
                    key={block.link_id}
                    className={`rounded-xl border bg-white p-5 shadow-2xs ${
                      block.conflict_flag && !resolvedIds[block.link_id]
                        ? "border-amber-300"
                        : "border-[#e5dfd5]"
                    }`}
                  >
                    {/* Block Provenance Header & Pills */}
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5]/70 pb-3">
                      <div className="min-w-0">
                        <h3 className="font-serif text-base font-semibold text-[#1c1917]">
                          {block.topic_title || block.chapter_title}
                        </h3>
                        {block.chapter_title &&
                          block.topic_title &&
                          block.chapter_title !== block.topic_title && (
                            <p className="text-[11px] text-[#57534e]">
                              {block.chapter_title}
                            </p>
                          )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {/* Source Provenance Pill */}
                        <button
                          type="button"
                          onClick={() =>
                            setMetaDrawerOpen((prev) => ({
                              ...prev,
                              [block.link_id]: !prev[block.link_id],
                            }))
                          }
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                            badge.kind === "pdf"
                              ? "border-amber-200 bg-amber-50 text-[#9a3412] hover:bg-amber-100"
                              : badge.kind === "web"
                                ? "border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100"
                                : badge.kind === "ca"
                                  ? "border-teal-200 bg-teal-50 text-[#0f766e] hover:bg-teal-100"
                                  : badge.kind === "ai"
                                    ? "border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100"
                                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                          }`}
                        >
                          {badge.kind === "pdf" && (
                            <FileText className="h-3 w-3" aria-hidden="true" />
                          )}
                          {badge.kind === "web" && (
                            <Globe className="h-3 w-3" aria-hidden="true" />
                          )}
                          {badge.kind === "ca" && (
                            <Calendar className="h-3 w-3" aria-hidden="true" />
                          )}
                          {badge.kind === "ai" && (
                            <Sparkles className="h-3 w-3" aria-hidden="true" />
                          )}
                          {badge.kind === "source" && (
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>{badge.label}</span>
                        </button>

                        {block.is_verified && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-[#0f766e]">
                            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                            Verified
                          </span>
                        )}

                        {/* [Raw Diff] opens ProvenanceDiffDrawer inspecting Layer 1 raw_text vs Layer 2 cleaned_text */}
                        <button
                          type="button"
                          onClick={() => {
                            setDiffDrawerBlock(block);
                            setRawDiffOpen((prev) => ({
                              ...prev,
                              [block.link_id]: !prev[block.link_id],
                            }));
                          }}
                          aria-pressed={showDiff || diffDrawerBlock?.link_id === block.link_id}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                            showDiff || diffDrawerBlock?.link_id === block.link_id
                              ? "border-[#1c1917] bg-[#1c1917] text-white"
                              : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:border-[#9a3412]/40 hover:text-[#1c1917]"
                          }`}
                        >
                          <GitCompare className="h-3 w-3" aria-hidden="true" />
                          <span>Raw Diff</span>
                        </button>
                      </div>
                    </div>

                    {/* Clickable Provenance Details Strip */}
                    {showMeta && (
                      <div className="mb-3 grid gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5 text-[11px] text-[#57534e] sm:grid-cols-4">
                        <div>
                          <span className="font-semibold text-[#1c1917]">Layer:</span>{" "}
                          {block.provenance_layer}
                        </div>
                        <div>
                          <span className="font-semibold text-[#1c1917]">Type:</span>{" "}
                          {block.provenance_type || block.source_type}
                        </div>
                        <div>
                          <span className="font-semibold text-[#1c1917]">
                            Relevance:
                          </span>{" "}
                          {Math.round((block.relevance_score ?? 1) * 100)}%
                        </div>
                        <div>
                          <span className="font-semibold text-[#1c1917]">
                            Captured:
                          </span>{" "}
                          {block.created_at ? block.created_at.slice(0, 10) : "—"}
                        </div>
                      </div>
                    )}

                    {/* Content: Layer 1 Raw Diff vs Layer 2/3 Cleaned View */}
                    {showDiff ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs text-amber-950">
                          <span>
                            Comparing <strong>Layer 1 (Immutable Raw Verbatim)</strong>{" "}
                            vs <strong>Layer 2 (OCR / Devanagari Cleaned)</strong>
                          </span>
                          <span className="font-mono text-[11px]">
                            {hasMeaningfulDiff ? "Cleaned differences present" : "Identical"}
                          </span>
                        </div>
                        <div className="grid gap-3 md:grid-cols-2">
                          <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3">
                            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
                              Layer 1 · Raw Verbatim Text
                            </p>
                            <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-[#1c1917]">
                              {block.raw_text || "(No raw text stored)"}
                            </pre>
                          </div>
                          <div className="rounded-lg border border-teal-200 bg-teal-50/30 p-3">
                            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#0f766e]">
                              Layer 2 · Cleaned Proofread Text
                            </p>
                            <div className="max-h-80 overflow-auto">
                              <MarkdownView
                                content={primaryContent}
                                variant="companion"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <MarkdownView
                        content={primaryContent}
                        variant="editorial"
                      />
                    )}

                    {/* Inline Extracted PDF Diagrams */}
                    {block.diagram_paths && block.diagram_paths.length > 0 && (
                      <div className="mt-4 space-y-2 border-t border-[#e5dfd5]/70 pt-3">
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                          <ImageIcon className="h-3.5 w-3.5 text-[#9a3412]" />
                          Extracted Source Figures ({block.diagram_paths.length})
                        </p>
                        <div className="grid gap-3 sm:grid-cols-2">
                          {block.diagram_paths.map((imgPath, idx) => {
                            const encoded = encodeMediaPath(imgPath);
                            const src = `/api/media/${encoded}`;
                            const alt = `${block.topic_title || "Study"} diagram ${idx + 1}`;
                            return (
                              <button
                                key={`${block.link_id}-img-${idx}`}
                                type="button"
                                onClick={() => setLightboxImage({ src, alt })}
                                className="group overflow-hidden rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2 text-left transition-colors hover:border-[#9a3412]/50"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={src}
                                  alt={alt}
                                  loading="lazy"
                                  className="max-h-56 w-full rounded object-contain bg-white"
                                />
                                <span className="mt-1.5 block truncate text-[11px] text-[#57534e] group-hover:text-[#9a3412]">
                                  Click to inspect figure · {badge.label}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Figure Zoom Lightbox */}
      <ModalDialog
        open={Boolean(lightboxImage)}
        onClose={() => setLightboxImage(null)}
        title={lightboxImage?.alt || "Extracted Source Figure"}
        maxWidthClass="max-w-3xl"
      >
        {lightboxImage && (
          <div className="flex flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={lightboxImage.src}
              alt={lightboxImage.alt}
              className="max-h-[65vh] w-auto rounded-lg border border-[#e5dfd5] object-contain"
            />
          </div>
        )}
      </ModalDialog>

      {/* Built-in VIBGYOR 1-Page Rapid Revision Cheat Sheet Export Modal */}
      <ModalDialog
        open={cheatSheetOpen}
        onClose={() => setCheatSheetOpen(false)}
        title="1-Page Rapid Revision Cheat Sheet"
        subtitle="Compiled from VIBGYOR highlights and verified node provenance"
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2">
            <span className="text-xs text-[#57534e]">
              Ready for single-page revision or print-to-PDF.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
              >
                <Printer className="h-3.5 w-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={downloadCheatSheetMd}
                className="inline-flex items-center gap-1 rounded-md bg-[#0f766e] px-3 py-1 text-xs font-semibold text-white hover:bg-[#0d5f59]"
              >
                {downloadedNotice ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Downloaded
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    Download .md
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-[#e5dfd5] bg-white p-5">
            <MarkdownView content={cheatSheetMd} variant="editorial" />
          </div>
        </div>
      </ModalDialog>

      {/* Layer 1 Raw Verbatim vs Layer 2 AI-Cleaned Diff Drawer */}
      <ProvenanceDiffDrawer
        open={Boolean(diffDrawerBlock)}
        onClose={() => setDiffDrawerBlock(null)}
        title={
          diffDrawerBlock?.topic_title ||
          diffDrawerBlock?.chapter_title ||
          "Source Provenance Diff"
        }
        block={
          diffDrawerBlock
            ? ({
                link_id: diffDrawerBlock.link_id,
                syllabus_node_id: diffDrawerBlock.node_id,
                target_id: diffDrawerBlock.chunk_id,
                link_type: "chunk",
                chunk_id: diffDrawerBlock.chunk_id,
                subject_id: diffDrawerBlock.subject_id,
                chapter_title: diffDrawerBlock.chapter_title,
                topic_title: diffDrawerBlock.topic_title,
                source_type: diffDrawerBlock.source_type,
                source_page_ref: diffDrawerBlock.source_page_ref,
                provenance_layer: diffDrawerBlock.provenance_layer,
                provenance_type: diffDrawerBlock.provenance_type,
                is_verified: diffDrawerBlock.is_verified,
                relevance_score: diffDrawerBlock.relevance_score,
                conflict_flag: diffDrawerBlock.conflict_flag,
                conflict_note: diffDrawerBlock.conflict_note,
                raw_text: diffDrawerBlock.raw_text,
                cleaned_text: diffDrawerBlock.cleaned_text,
                assembled_markdown: diffDrawerBlock.assembled_markdown,
                diagram_paths: diffDrawerBlock.diagram_paths,
                created_at: diffDrawerBlock.created_at,
              } satisfies TrackProvenanceBlock)
            : null
        }
      />
    </div>
  );
}
