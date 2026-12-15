"use client";

import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Edit3,
  Eye,
  FileText,
  GripVertical,
  Headphones,
  Image as ImageIcon,
  Layers,
  Loader2,
  MessageSquareQuote,
  Network,
  PenTool,
  Pin,
  PinOff,
  Presentation,
  RotateCw,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { MarkdownView } from "@/components/MarkdownView";
import type { VisualStage } from "@/lib/types";
import type {
  AiContentEntityKind,
  ManagedAiContentItem,
  StudioArtifactType,
} from "@/types/study-studio-v5";

export interface StudioContentManagerProps {
  subjectId: string;
  activeChunkId?: string | null;
  activeChunkTitle?: string | null;
  hasAiKey?: boolean;
  onContentChanged?: () => void;
  onJumpToChunk?: (chunkId: string) => void;
}

type TypeFilterKey = "all" | "pinned" | AiContentEntityKind;
type ScopeMode = "chunk" | "subject";

interface StudioTileMeta {
  type: StudioArtifactType;
  label: string;
  subtitle: string;
  badgeClass: string;
  icon: React.ComponentType<{ className?: string }>;
}

const STUDIO_TILES: StudioTileMeta[] = [
  {
    type: "mind_map",
    label: "Mind Map",
    subtitle: "Concept branches & links",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
    icon: Network,
  },
  {
    type: "flashcards",
    label: "Flashcards",
    subtitle: "Active-recall flip deck",
    badgeClass: "border-amber-200 bg-amber-50 text-[#9a3412]",
    icon: Layers,
  },
  {
    type: "infographic",
    label: "Infographic",
    subtitle: "High-density stat cards",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-800",
    icon: BarChart3,
  },
  {
    type: "comic",
    label: "Comic",
    subtitle: "Visual narrative panels",
    badgeClass: "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-800",
    icon: ImageIcon,
  },
  {
    type: "slide_deck",
    label: "Slide Deck",
    subtitle: "Structured slides + notes",
    badgeClass: "border-indigo-200 bg-indigo-50 text-indigo-800",
    icon: Presentation,
  },
  {
    type: "report",
    label: "Study Report",
    subtitle: "Deep analytical brief",
    badgeClass: "border-stone-300 bg-stone-100 text-stone-800",
    icon: ClipboardList,
  },
  {
    type: "audio_overview",
    label: "Audio Overview",
    subtitle: "Two-host podcast script",
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
    icon: Headphones,
  },
  {
    type: "whiteboard",
    label: "Whiteboard",
    subtitle: "Step-by-step formulas",
    badgeClass: "border-emerald-200 bg-emerald-50 text-emerald-800",
    icon: PenTool,
  },
  {
    type: "lecture_notes",
    label: "Lecture Notes",
    subtitle: "Clean revision handout",
    badgeClass: "border-orange-200 bg-orange-50 text-[#9a3412]",
    icon: BookOpen,
  },
];

const TILE_MAP: Record<StudioArtifactType, StudioTileMeta> = Object.fromEntries(
  STUDIO_TILES.map((t) => [t.type, t])
) as Record<StudioArtifactType, StudioTileMeta>;

const KIND_FILTERS: { key: TypeFilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pinned", label: "Pinned" },
  { key: "studio_artifact", label: "Artifacts" },
  { key: "visual_explanation", label: "Visuals" },
  { key: "explanation", label: "Explanations" },
  { key: "note", label: "Notes" },
];

function getItemKey(item: Pick<ManagedAiContentItem, "kind" | "id">): string {
  return `${item.kind}:${item.id}`;
}

function getBadgeMeta(item: ManagedAiContentItem): {
  label: string;
  className: string;
} {
  if (item.kind === "studio_artifact") {
    const meta = TILE_MAP[item.sub_type as StudioArtifactType];
    if (meta) {
      return { label: meta.label, className: meta.badgeClass };
    }
    return {
      label: "Artifact",
      className: "border-stone-200 bg-stone-100 text-stone-700",
    };
  }
  if (item.kind === "visual_explanation") {
    return {
      label: item.sub_type === "storyboard_frames" ? "Storyboard" : "Visual Diagram",
      className: "border-sky-200 bg-sky-50 text-sky-800",
    };
  }
  if (item.kind === "explanation") {
    return {
      label: "Explanation",
      className: "border-amber-200 bg-amber-50 text-[#9a3412]",
    };
  }
  const noteLabel =
    item.sub_type === "ai_generated"
      ? "AI Note"
      : item.sub_type === "handwritten_image"
        ? "Handwritten Note"
        : "Note";
  return {
    label: noteLabel,
    className: "border-teal-200 bg-teal-50 text-[#0f766e]",
  };
}

function sortItemsNormalized(items: ManagedAiContentItem[]): ManagedAiContentItem[] {
  return [...items].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) {
      return a.is_pinned ? -1 : 1;
    }
    if (a.order_index !== b.order_index) {
      return a.order_index - b.order_index;
    }
    const u = b.updated_at.localeCompare(a.updated_at);
    if (u !== 0) return u;
    return a.id.localeCompare(b.id);
  });
}

function parseJsonObjectSafe(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore parse error
  }
  return {};
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let curr = el?.parentElement ?? null;
  while (curr && curr !== document.body && curr !== document.documentElement) {
    const style = window.getComputedStyle(curr);
    if (/(auto|scroll)/.test(style.overflowY) && curr.scrollHeight > curr.clientHeight) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return null;
}

function getScrollOffsetY(scrollEl: HTMLElement | null): number {
  return scrollEl ? scrollEl.scrollTop : window.scrollY;
}

function applyScrollDeltaY(scrollEl: HTMLElement | null, delta: number) {
  if (delta === 0) return;
  if (scrollEl) {
    scrollEl.scrollTop += delta;
  } else {
    window.scrollBy(0, delta);
  }
}

// ---------------- INTERACTIVE ARTIFACT PREVIEW RENDERERS ----------------

function FlashcardsPreview({
  cards,
}: {
  cards: Array<{ front: string; back: string; hint?: string }>;
}) {
  const [idx, setIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [showHint, setShowHint] = useState(false);

  if (cards.length === 0) {
    return <p className="text-xs text-[#57534e]">No flashcards available.</p>;
  }

  const safeIdx = Math.min(idx, cards.length - 1);
  const card = cards[safeIdx];

  const goTo = (nextIdx: number) => {
    setIdx(nextIdx);
    setFlipped(false);
    setShowHint(false);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-[#57534e]">
        <span className="font-medium">
          Card {safeIdx + 1} of {cards.length}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safeIdx === 0}
            onClick={() => goTo(safeIdx - 1)}
            aria-label="Previous flashcard"
            className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Prev
          </button>
          <button
            type="button"
            disabled={safeIdx >= cards.length - 1}
            onClick={() => goTo(safeIdx + 1)}
            aria-label="Next flashcard"
            className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setFlipped((f) => !f)}
        aria-pressed={flipped}
        className={`w-full rounded-xl border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] ${
          flipped
            ? "border-[#0f766e]/40 bg-[#f0fdfa]"
            : "border-[#e5dfd5] bg-[#faf8f5] hover:border-[#9a3412]/40"
        }`}
      >
        <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
          <span>{flipped ? "Answer" : "Prompt"}</span>
          <span className="inline-flex items-center gap-1 text-[#9a3412]">
            <RotateCw className="h-3 w-3" aria-hidden="true" />
            Click to flip
          </span>
        </div>
        <p className="text-sm leading-relaxed text-[#1c1917]">
          {flipped ? card.back : card.front}
        </p>
      </button>

      {card.hint && !flipped && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowHint((h) => !h)}
            className="rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
          >
            {showHint ? "Hide hint" : "Show hint"}
          </button>
          {showHint && (
            <span className="text-xs italic text-[#57534e]">{card.hint}</span>
          )}
        </div>
      )}
    </div>
  );
}

function SlideDeckPreview({
  slides,
}: {
  slides: Array<{ title: string; bullets: string[]; speakerNotes?: string }>;
}) {
  const [idx, setIdx] = useState(0);
  const [showNotes, setShowNotes] = useState(false);

  if (slides.length === 0) {
    return <p className="text-xs text-[#57534e]">No slides available.</p>;
  }

  const safeIdx = Math.min(idx, slides.length - 1);
  const slide = slides[safeIdx];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-[#57534e]">
        <span className="font-medium">
          Slide {safeIdx + 1} of {slides.length}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safeIdx === 0}
            onClick={() => setIdx((i) => Math.max(0, i - 1))}
            aria-label="Previous slide"
            className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Prev
          </button>
          <button
            type="button"
            disabled={safeIdx >= slides.length - 1}
            onClick={() => setIdx((i) => Math.min(slides.length - 1, i + 1))}
            aria-label="Next slide"
            className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
        <h4 className="text-sm font-semibold text-[#1c1917]">{slide.title}</h4>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-[#292524]">
          {(slide.bullets || []).map((b, bi) => (
            <li key={bi}>{b}</li>
          ))}
        </ul>
      </div>

      {slide.speakerNotes && (
        <div>
          <button
            type="button"
            onClick={() => setShowNotes((s) => !s)}
            aria-expanded={showNotes}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#9a3412] hover:underline"
          >
            {showNotes ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {showNotes ? "Hide speaker notes" : "Speaker notes"}
          </button>
          {showNotes && (
            <p className="mt-1.5 rounded-lg border border-[#e5dfd5] bg-white p-3 text-xs leading-relaxed text-[#57534e]">
              {slide.speakerNotes}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function MindMapPreview({ payload }: { payload: Record<string, unknown> }) {
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const rootTitle =
    typeof payload.rootTitle === "string" && payload.rootTitle.trim()
      ? payload.rootTitle.trim()
      : "Core Concept";
  const rawBranches = Array.isArray(payload.branches)
    ? (payload.branches as Array<{
        title?: string;
        summary?: string;
        children?: Array<{ label?: string; detail?: string }>;
      }>)
    : [];
  const rawNodes = Array.isArray(payload.nodes)
    ? (payload.nodes as Array<{
        id?: string;
        label?: string;
        summary?: string;
        parentId?: string | null;
      }>)
    : [];

  const branches =
    rawBranches.length > 0
      ? rawBranches
      : rawNodes
          .filter((n) => n.parentId && n.parentId !== null)
          .slice(0, 8)
          .map((n) => ({
            title: n.label || "Concept",
            summary: n.summary || "",
            children: [],
          }));

  return (
    <div className="space-y-2.5">
      <div className="inline-flex items-center gap-2 rounded-lg border border-[#0f766e]/30 bg-[#f0fdfa] px-3 py-1.5 text-xs font-semibold text-[#0f766e]">
        <Network className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{rootTitle}</span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {branches.map((branch, idx) => {
          const isClosed = Boolean(collapsed[idx]);
          return (
            <div
              key={`${branch.title || "branch"}-${idx}`}
              className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3"
            >
              <button
                type="button"
                onClick={() =>
                  setCollapsed((prev) => ({ ...prev, [idx]: !prev[idx] }))
                }
                aria-expanded={!isClosed}
                className="flex w-full items-center justify-between gap-2 text-left text-xs font-semibold text-[#1c1917]"
              >
                <span>{branch.title || `Branch ${idx + 1}`}</span>
                {isClosed ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#57534e]" aria-hidden="true" />
                ) : (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#57534e]" aria-hidden="true" />
                )}
              </button>
              {branch.summary && (
                <p className="mt-1 text-xs text-[#57534e]">{branch.summary}</p>
              )}
              {!isClosed && Array.isArray(branch.children) && branch.children.length > 0 && (
                <ul className="mt-2 space-y-1 border-l-2 border-[#d6cbbd] pl-2.5 text-xs text-[#292524]">
                  {branch.children.map((child, ci) => (
                    <li key={ci}>
                      <span className="font-medium">{child.label}</span>
                      {child.detail && (
                        <span className="text-[#57534e]"> — {child.detail}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function VisualStagesPreview({
  selectedText,
  stages,
}: {
  selectedText: string;
  stages: VisualStage[];
}) {
  const [idx, setIdx] = useState(0);
  if (stages.length === 0) {
    return (
      <p className="text-xs text-[#57534e]">
        {selectedText || "No visual stages stored."}
      </p>
    );
  }
  const safeIdx = Math.min(idx, stages.length - 1);
  const stage = stages[safeIdx];

  return (
    <div className="space-y-2.5">
      {selectedText && (
        <blockquote className="border-l-2 border-[#d6cbbd] pl-2.5 text-xs italic text-[#57534e]">
          {selectedText}
        </blockquote>
      )}
      <div className="flex items-center justify-between text-xs text-[#57534e]">
        <span className="font-medium">
          Stage {safeIdx + 1} of {stages.length}
          {stage.stage_label ? ` — ${stage.stage_label}` : ""}
        </span>
        {stages.length > 1 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safeIdx === 0}
              onClick={() => setIdx((i) => Math.max(0, i - 1))}
              className="rounded border border-[#d6cbbd] bg-white px-2 py-0.5 text-xs hover:bg-[#f3efe9] disabled:opacity-40"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={safeIdx >= stages.length - 1}
              onClick={() => setIdx((i) => Math.min(stages.length - 1, i + 1))}
              className="rounded border border-[#d6cbbd] bg-white px-2 py-0.5 text-xs hover:bg-[#f3efe9] disabled:opacity-40"
            >
              Next
            </button>
          </div>
        )}
      </div>
      {stage.image_path && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={`/api/visuals/${stage.image_path}`}
          alt={stage.stage_label || `Visual stage ${safeIdx + 1}`}
          className="max-h-56 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] object-contain"
        />
      )}
      {stage.caption && (
        <p className="text-xs leading-relaxed text-[#292524]">{stage.caption}</p>
      )}
      {stage.text_segment && (
        <p className="rounded bg-[#faf8f5] p-2 text-xs text-[#57534e]">
          {stage.text_segment}
        </p>
      )}
    </div>
  );
}

function ItemPreviewPanel({
  item,
  onSaveMarkdown,
}: {
  item: ManagedAiContentItem;
  onSaveMarkdown: (item: ManagedAiContentItem, nextMarkdown: string) => Promise<void>;
}) {
  const payload = useMemo(
    () => parseJsonObjectSafe(item.payload_json),
    [item.payload_json]
  );

  const editableMarkdown: string | null = useMemo(() => {
    if (
      item.kind === "studio_artifact" &&
      (item.sub_type === "report" || item.sub_type === "lecture_notes")
    ) {
      return typeof payload.markdown === "string" ? payload.markdown : "";
    }
    if (item.kind === "note") {
      return typeof payload.content_markdown === "string"
        ? payload.content_markdown
        : "";
    }
    return null;
  }, [item.kind, item.sub_type, payload]);

  const [editingMd, setEditingMd] = useState(false);
  const [draftMd, setDraftMd] = useState("");
  const [savingMd, setSavingMd] = useState(false);

  const handleSaveMd = async () => {
    setSavingMd(true);
    try {
      await onSaveMarkdown(item, draftMd);
      setEditingMd(false);
    } finally {
      setSavingMd(false);
    }
  };

  if (item.kind === "studio_artifact") {
    switch (item.sub_type as StudioArtifactType) {
      case "flashcards": {
        const cards = Array.isArray(payload.cards)
          ? (payload.cards as Array<{ front: string; back: string; hint?: string }>)
          : [];
        return <FlashcardsPreview cards={cards} />;
      }
      case "slide_deck": {
        const slides = Array.isArray(payload.slides)
          ? (payload.slides as Array<{
              title: string;
              bullets: string[];
              speakerNotes?: string;
            }>)
          : [];
        return <SlideDeckPreview slides={slides} />;
      }
      case "mind_map":
        return <MindMapPreview payload={payload} />;
      case "infographic": {
        const sections = Array.isArray(payload.sections)
          ? (payload.sections as Array<{
              heading: string;
              stat: string;
              detail: string;
            }>)
          : [];
        return (
          <div className="space-y-2.5">
            {typeof payload.headline === "string" && payload.headline && (
              <div className="text-xs font-semibold text-[#1c1917]">
                {payload.headline}
              </div>
            )}
            <div className="grid gap-2.5 sm:grid-cols-2">
              {sections.map((sec, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3"
                >
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
                    {sec.heading}
                  </div>
                  {sec.stat && (
                    <div className="mt-1 text-base font-bold text-[#9a3412]">
                      {sec.stat}
                    </div>
                  )}
                  <p className="mt-1 text-xs leading-relaxed text-[#292524]">
                    {sec.detail}
                  </p>
                </div>
              ))}
            </div>
          </div>
        );
      }
      case "comic": {
        const panels = Array.isArray(payload.panels)
          ? (payload.panels as Array<{
              panelNumber?: number;
              scene?: string;
              caption?: string;
              dialogue?: string;
            }>)
          : [];
        return (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {panels.map((p, idx) => (
              <div
                key={idx}
                className="flex flex-col justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3"
              >
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wide text-[#9a3412]">
                    Panel {p.panelNumber ?? idx + 1}
                  </div>
                  {p.scene && (
                    <p className="mt-1 text-xs italic text-[#57534e]">
                      {p.scene}
                    </p>
                  )}
                  {p.dialogue && (
                    <div className="mt-2 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs font-medium text-[#1c1917]">
                      {p.dialogue}
                    </div>
                  )}
                </div>
                {p.caption && (
                  <p className="mt-2 border-t border-[#e5dfd5] pt-1.5 text-[11px] text-[#57534e]">
                    {p.caption}
                  </p>
                )}
              </div>
            ))}
          </div>
        );
      }
      case "whiteboard": {
        const blocks = Array.isArray(payload.blocks)
          ? (payload.blocks as Array<{
              step?: number;
              formulaOrDiagram?: string;
              explanation?: string;
            }>)
          : [];
        return (
          <div className="space-y-2">
            {blocks.map((b, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3"
              >
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#0f766e]">
                  Step {b.step ?? idx + 1}
                </div>
                {b.formulaOrDiagram && (
                  <pre className="mt-1.5 overflow-x-auto rounded-md bg-[#1c1917] px-3 py-2 font-mono text-xs text-[#faf8f5]">
                    {b.formulaOrDiagram}
                  </pre>
                )}
                {b.explanation && (
                  <p className="mt-1.5 text-xs leading-relaxed text-[#292524]">
                    {b.explanation}
                  </p>
                )}
              </div>
            ))}
          </div>
        );
      }
      case "audio_overview": {
        const takeaways = Array.isArray(payload.keyTakeaways)
          ? (payload.keyTakeaways as string[])
          : [];
        const script =
          typeof payload.hostsScriptMarkdown === "string"
            ? payload.hostsScriptMarkdown
            : "";
        return (
          <div className="space-y-3">
            {takeaways.length > 0 && (
              <div className="rounded-lg border border-teal-200 bg-teal-50/70 p-3">
                <div className="text-xs font-semibold text-[#0f766e]">
                  Key Takeaways
                </div>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-[#1c1917]">
                  {takeaways.map((t, idx) => (
                    <li key={idx}>{t}</li>
                  ))}
                </ul>
              </div>
            )}
            {script && <MarkdownView content={script} variant="companion" />}
          </div>
        );
      }
      case "report":
      case "lecture_notes":
        break;
    }
  }

  if (item.kind === "visual_explanation") {
    const stages = Array.isArray(payload.stages)
      ? (payload.stages as VisualStage[])
      : [];
    const selectedText =
      typeof payload.selected_text === "string" ? payload.selected_text : "";
    return <VisualStagesPreview selectedText={selectedText} stages={stages} />;
  }

  if (item.kind === "explanation") {
    const selectedText =
      typeof payload.selected_text === "string" ? payload.selected_text : "";
    const explanationMd =
      typeof payload.explanation_markdown === "string"
        ? payload.explanation_markdown
        : "";
    return (
      <div className="space-y-2.5">
        {selectedText && (
          <blockquote className="rounded-r-lg border-l-2 border-[#9a3412]/50 bg-[#fff7ed] px-3 py-2 text-xs italic text-[#44403c]">
            {selectedText}
          </blockquote>
        )}
        <MarkdownView content={explanationMd} variant="companion" />
      </div>
    );
  }

  const imagePath =
    item.kind === "note" && typeof payload.image_path === "string"
      ? payload.image_path
      : null;

  return (
    <div className="space-y-2.5">
      {imagePath && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={`/api/uploads/${imagePath}`}
          alt={item.title}
          className="max-h-60 rounded-lg border border-[#e5dfd5] object-contain"
        />
      )}
      {editableMarkdown !== null && !editingMd && (
        <div className="space-y-2">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                setDraftMd(editableMarkdown);
                setEditingMd(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              <Edit3 className="h-3 w-3" aria-hidden="true" />
              Edit Markdown
            </button>
          </div>
          {editableMarkdown ? (
            <MarkdownView content={editableMarkdown} variant="companion" />
          ) : (
            <p className="text-xs italic text-[#57534e]">Empty note body.</p>
          )}
        </div>
      )}
      {editableMarkdown !== null && editingMd && (
        <div className="space-y-2">
          <textarea
            value={draftMd}
            onChange={(e) => setDraftMd(e.target.value)}
            rows={7}
            aria-label={`Edit content for ${item.title}`}
            className="w-full rounded-lg border border-[#d6cbbd] bg-white p-2.5 font-mono text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={savingMd}
              onClick={() => setEditingMd(false)}
              className="rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={savingMd}
              onClick={handleSaveMd}
              className="inline-flex items-center gap-1 rounded-md bg-[#9a3412] px-3 py-1 text-xs font-medium text-white hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {savingMd && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
              Save Changes
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------- MAIN STUDIO CONTENT MANAGER ----------------

interface DragSession {
  pointerId: number;
  itemKey: string;
  itemTitle: string;
  initialVisibleIndex: number;
  groupStartVisibleIndex: number;
  groupEndVisibleIndex: number;
  startClientY: number;
  lastClientY: number;
  startScrollOffset: number;
  scrollContainer: HTMLElement | null;
  draggedEl: HTMLElement;
  handleEl: HTMLElement;
  dropInsertVisibleIndex: number;
  itemHeight: number;
  rafId: number | null;
  lastFrameTime: number;
}

export function StudioContentManager({
  subjectId,
  activeChunkId = null,
  activeChunkTitle = null,
  hasAiKey = true,
  onContentChanged,
  onJumpToChunk,
}: StudioContentManagerProps) {
  const baseId = useId();
  const [items, setItems] = useState<ManagedAiContentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [genScope, setGenScope] = useState<ScopeMode>(
    activeChunkId ? "chunk" : "subject"
  );
  const [customPrompt, setCustomPrompt] = useState("");
  const [generatingType, setGeneratingType] =
    useState<StudioArtifactType | null>(null);

  const [viewScope, setViewScope] = useState<ScopeMode>(
    activeChunkId ? "chunk" : "subject"
  );
  const [typeFilter, setTypeFilter] = useState<TypeFilterKey>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");

  const listRef = useRef<HTMLUListElement | null>(null);
  const itemNodeMapRef = useRef<Map<string, HTMLLIElement>>(new Map());
  const handleNodeMapRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const moveUpNodeMapRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const moveDownNodeMapRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const dragSessionRef = useRef<DragSession | null>(null);
  const pendingFlipRectsRef = useRef<Map<string, DOMRect> | null>(null);
  const pendingFocusRestoreRef = useRef<
    | { kind: "handle"; key: string }
    | { kind: "move"; key: string; dir: -1 | 1; wasAtBoundary: boolean }
    | null
  >(null);
  const announceTimerRef = useRef<number | null>(null);

  const effectiveGenScope: ScopeMode = activeChunkId ? genScope : "subject";
  const effectiveViewScope: ScopeMode = activeChunkId ? viewScope : "subject";

  const announceStatus = useCallback((message: string) => {
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    setStatusAnnouncement("");
    announceTimerRef.current = window.setTimeout(() => {
      setStatusAnnouncement(message);
      announceTimerRef.current = null;
    }, 120);
  }, []);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  const fetchContent = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = new URLSearchParams();
      if (effectiveViewScope === "chunk" && activeChunkId) {
        qs.set("chunkId", activeChunkId);
      }
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/ai-content?${qs.toString()}`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as {
        items?: ManagedAiContentItem[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to load AI content.");
      }
      setItems(sortItemsNormalized(data.items || []));
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to load AI content."
      );
    } finally {
      setLoading(false);
    }
  }, [subjectId, effectiveViewScope, activeChunkId]);

  useEffect(() => {
    const controller = new AbortController();
    const qs = new URLSearchParams();
    if (effectiveViewScope === "chunk" && activeChunkId) {
      qs.set("chunkId", activeChunkId);
    }
    fetch(
      `/api/subjects/${encodeURIComponent(subjectId)}/ai-content?${qs.toString()}`,
      { cache: "no-store", signal: controller.signal }
    )
      .then(async (res) => {
        const data = (await res.json()) as {
          items?: ManagedAiContentItem[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || "Failed to load AI content.");
        }
        if (!controller.signal.aborted) {
          setItems(sortItemsNormalized(data.items || []));
          setErrorMsg(null);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to load AI content."
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [subjectId, effectiveViewScope, activeChunkId]);

  const filterCounts = useMemo(() => {
    const counts: Record<TypeFilterKey, number> = {
      all: items.length,
      pinned: 0,
      studio_artifact: 0,
      visual_explanation: 0,
      explanation: 0,
      note: 0,
    };
    for (const item of items) {
      if (item.is_pinned) counts.pinned += 1;
      counts[item.kind] += 1;
    }
    return counts;
  }, [items]);

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter === "pinned" && !item.is_pinned) return false;
      if (
        typeFilter !== "all" &&
        typeFilter !== "pinned" &&
        item.kind !== typeFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.preview_text.toLowerCase().includes(q) ||
        item.sub_type.toLowerCase().includes(q) ||
        (item.chunk_title || "").toLowerCase().includes(q)
      );
    });
  }, [items, typeFilter, searchQuery]);

  // FLIP animation + focus restoration after React commits reordered DOM nodes
  useLayoutEffect(() => {
    const prevRects = pendingFlipRectsRef.current;
    const focusRestore = pendingFocusRestoreRef.current;
    pendingFlipRectsRef.current = null;
    pendingFocusRestoreRef.current = null;

    if (focusRestore) {
      const targetEl = itemNodeMapRef.current.get(focusRestore.key);
      if (targetEl) {
        targetEl.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      if (focusRestore.kind === "handle") {
        handleNodeMapRef.current
          .get(focusRestore.key)
          ?.focus({ preventScroll: true });
      } else {
        const btn =
          focusRestore.dir === -1
            ? focusRestore.wasAtBoundary
              ? moveDownNodeMapRef.current.get(focusRestore.key)
              : moveUpNodeMapRef.current.get(focusRestore.key)
            : focusRestore.wasAtBoundary
              ? moveUpNodeMapRef.current.get(focusRestore.key)
              : moveDownNodeMapRef.current.get(focusRestore.key);
        btn?.focus({ preventScroll: true });
      }
    }

    if (!prevRects || prefersReducedMotion()) return;

    for (const [key, node] of itemNodeMapRef.current.entries()) {
      const prevRect = prevRects.get(key);
      if (!prevRect) continue;
      for (const anim of node.getAnimations()) {
        anim.finish();
      }
      const nextRect = node.getBoundingClientRect();
      const dx = prevRect.left - nextRect.left;
      const dy = prevRect.top - nextRect.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      node.animate(
        [
          { translate: `${dx}px ${dy}px` },
          { translate: "0px 0px" },
        ],
        {
          duration: 180,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
        }
      );
    }
  }, [visibleItems]);

  const captureSiblingRects = useCallback(() => {
    const map = new Map<string, DOMRect>();
    for (const [key, el] of itemNodeMapRef.current.entries()) {
      for (const anim of el.getAnimations()) {
        anim.finish();
      }
      map.set(key, el.getBoundingClientRect());
    }
    return map;
  }, []);

  const persistReorder = useCallback(
    async (
      nextItems: ManagedAiContentItem[],
      rollbackItems: ManagedAiContentItem[]
    ) => {
      try {
        const payload = nextItems.map((it, idx) => ({
          id: it.id,
          kind: it.kind,
          order_index: idx,
        }));
        const res = await fetch("/api/ai-content/reorder", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subjectId, items: payload }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || "Failed to save new order.");
        }
        onContentChanged?.();
      } catch (err) {
        setItems(rollbackItems);
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to save new order."
        );
      }
    },
    [subjectId, onContentChanged]
  );

  const commitVisibleMove = useCallback(
    (
      sourceVisibleIndex: number,
      targetVisibleIndex: number,
      focusRestore:
        | { kind: "handle"; key: string }
        | { kind: "move"; key: string; dir: -1 | 1; wasAtBoundary: boolean },
      preCapturedRects?: Map<string, DOMRect>
    ) => {
      if (
        sourceVisibleIndex === targetVisibleIndex ||
        sourceVisibleIndex < 0 ||
        targetVisibleIndex < 0 ||
        sourceVisibleIndex >= visibleItems.length ||
        targetVisibleIndex >= visibleItems.length
      ) {
        return;
      }

      const movedItem = visibleItems[sourceVisibleIndex];
      const targetAnchor = visibleItems[targetVisibleIndex];
      if (!movedItem || !targetAnchor) return;
      if (movedItem.is_pinned !== targetAnchor.is_pinned) return;

      const prevItems = items;
      const movedKey = getItemKey(movedItem);
      const anchorKey = getItemKey(targetAnchor);

      const nextList = [...items];
      const fromFullIdx = nextList.findIndex((i) => getItemKey(i) === movedKey);
      const anchorFullIdx = nextList.findIndex(
        (i) => getItemKey(i) === anchorKey
      );
      if (fromFullIdx === -1 || anchorFullIdx === -1) return;

      const [removed] = nextList.splice(fromFullIdx, 1);
      nextList.splice(anchorFullIdx, 0, removed);

      const reindexed = nextList.map((it, idx) => ({
        ...it,
        order_index: idx,
      }));

      pendingFlipRectsRef.current = preCapturedRects ?? captureSiblingRects();
      pendingFocusRestoreRef.current = focusRestore;
      setItems(reindexed);
      announceStatus(
        `Moved ${movedItem.title} to position ${targetVisibleIndex + 1} of ${visibleItems.length}`
      );
      void persistReorder(reindexed, prevItems);
    },
    [items, visibleItems, captureSiblingRects, announceStatus, persistReorder]
  );

  const handleMoveButton = (visibleIndex: number, dir: -1 | 1) => {
    const item = visibleItems[visibleIndex];
    const targetIndex = visibleIndex + dir;
    if (!item || targetIndex < 0 || targetIndex >= visibleItems.length) return;
    if (visibleItems[targetIndex].is_pinned !== item.is_pinned) return;

    const groupBounds = getPinGroupBounds(visibleItems, item.is_pinned);
    const willBeAtBoundary =
      dir === -1
        ? targetIndex === groupBounds.start
        : targetIndex === groupBounds.end;

    commitVisibleMove(visibleIndex, targetIndex, {
      kind: "move",
      key: getItemKey(item),
      dir,
      wasAtBoundary: willBeAtBoundary,
    });
  };

  // ---------------- POINTER DRAG & DROP (per modern-web-guidance) ----------------

  const updateDropMarker = useCallback(
    (session: DragSession) => {
      const listEl = listRef.current;
      if (!listEl) return;

      const pointerRelY =
        session.lastClientY -
        listEl.getBoundingClientRect().top +
        listEl.scrollTop;

      let insertIdx = session.groupEndVisibleIndex + 1;
      for (
        let i = session.groupStartVisibleIndex;
        i <= session.groupEndVisibleIndex;
        i++
      ) {
        const sibling = visibleItems[i];
        const sibEl = sibling
          ? itemNodeMapRef.current.get(getItemKey(sibling))
          : null;
        if (!sibEl) continue;
        const midpoint = sibEl.offsetTop + sibEl.offsetHeight / 2;
        if (pointerRelY < midpoint) {
          insertIdx = i;
          break;
        }
      }

      session.dropInsertVisibleIndex = insertIdx;
      const isNoOp =
        insertIdx === session.initialVisibleIndex ||
        insertIdx === session.initialVisibleIndex + 1;

      if (isNoOp) {
        listEl.removeAttribute("data-drop");
        return;
      }

      const listRect = listEl.getBoundingClientRect();
      let markerY: number;
      if (insertIdx <= session.groupStartVisibleIndex) {
        const firstEl = itemNodeMapRef.current.get(
          getItemKey(visibleItems[session.groupStartVisibleIndex])
        );
        markerY = firstEl ? firstEl.getBoundingClientRect().top - 4 : listRect.top;
      } else if (insertIdx > session.groupEndVisibleIndex) {
        const lastEl = itemNodeMapRef.current.get(
          getItemKey(visibleItems[session.groupEndVisibleIndex])
        );
        markerY = lastEl
          ? lastEl.getBoundingClientRect().bottom + 4
          : listRect.bottom;
      } else {
        const prevEl = itemNodeMapRef.current.get(
          getItemKey(visibleItems[insertIdx - 1])
        );
        const nextEl = itemNodeMapRef.current.get(
          getItemKey(visibleItems[insertIdx])
        );
        if (prevEl && nextEl) {
          markerY =
            (prevEl.getBoundingClientRect().bottom +
              nextEl.getBoundingClientRect().top) /
            2;
        } else {
          markerY = listRect.top;
        }
      }

      listEl.setAttribute("data-drop", "true");
      listEl.style.setProperty("--drop-x", `${Math.round(listRect.left)}px`);
      listEl.style.setProperty("--drop-y", `${Math.round(markerY)}px`);
      listEl.style.setProperty("--drop-w", `${Math.round(listRect.width)}px`);
      listEl.style.setProperty("--drop-h", "2px");
    },
    [visibleItems]
  );

  const cleanupDragVisuals = useCallback((session: DragSession) => {
    if (session.rafId !== null) {
      window.cancelAnimationFrame(session.rafId);
      session.rafId = null;
    }
    const listEl = listRef.current;
    if (listEl) {
      listEl.removeAttribute("data-drop");
      listEl.style.removeProperty("--drop-x");
      listEl.style.removeProperty("--drop-y");
      listEl.style.removeProperty("--drop-w");
      listEl.style.removeProperty("--drop-h");
    }
    const el = session.draggedEl;
    el.style.translate = "";
    el.style.position = "";
    el.style.zIndex = "";
    el.style.scale = "";
    el.style.boxShadow = "";
    el.style.pointerEvents = "";
    setDraggingKey(null);
  }, []);

  const endDragSession = useCallback(
    (commit: boolean, cancelledByEscape = false) => {
      const session = dragSessionRef.current;
      if (!session) return;
      dragSessionRef.current = null;

      if (session.handleEl.hasPointerCapture(session.pointerId)) {
        try {
          session.handleEl.releasePointerCapture(session.pointerId);
        } catch {
          // Ignore release failures
        }
      }

      const preRects = captureSiblingRects();
      const releasedRect = session.draggedEl.getBoundingClientRect();
      preRects.set(session.itemKey, releasedRect);

      cleanupDragVisuals(session);

      if (cancelledByEscape) {
        session.draggedEl.scrollIntoView({
          block: "nearest",
          inline: "nearest",
        });
        session.handleEl.focus({ preventScroll: true });
        if (!prefersReducedMotion()) {
          const finalRect = session.draggedEl.getBoundingClientRect();
          const dx = releasedRect.left - finalRect.left;
          const dy = releasedRect.top - finalRect.top;
          if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
            session.draggedEl.animate(
              [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
              { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" }
            );
          }
        }
        announceStatus(`Cancelled reordering ${session.itemTitle}`);
        return;
      }

      if (!commit) return;

      const insertIdx = session.dropInsertVisibleIndex;
      const targetVisibleIndex =
        insertIdx > session.initialVisibleIndex ? insertIdx - 1 : insertIdx;

      if (targetVisibleIndex !== session.initialVisibleIndex) {
        commitVisibleMove(
          session.initialVisibleIndex,
          targetVisibleIndex,
          { kind: "handle", key: session.itemKey },
          preRects
        );
      } else if (!prefersReducedMotion()) {
        const finalRect = session.draggedEl.getBoundingClientRect();
        const dy = releasedRect.top - finalRect.top;
        if (Math.abs(dy) > 0.5) {
          session.draggedEl.animate(
            [{ translate: `0px ${dy}px` }, { translate: "0px 0px" }],
            { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" }
          );
        }
      }
    },
    [captureSiblingRects, cleanupDragVisuals, announceStatus, commitVisibleMove]
  );

  useEffect(() => {
    if (!draggingKey) return;

    const handlePointerMove = (e: PointerEvent) => {
      const session = dragSessionRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      session.lastClientY = e.clientY;
      const scrollDelta =
        getScrollOffsetY(session.scrollContainer) - session.startScrollOffset;
      const dy = e.clientY - session.startClientY + scrollDelta;
      session.draggedEl.style.translate = `0px ${dy}px`;
      updateDropMarker(session);
    };

    const handlePointerUp = (e: PointerEvent) => {
      const session = dragSessionRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      endDragSession(true, false);
    };

    const handlePointerCancel = (e: PointerEvent) => {
      const session = dragSessionRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      endDragSession(false, false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dragSessionRef.current) {
        e.preventDefault();
        endDragSession(false, true);
      }
    };

    const tickScroll = (now: number) => {
      const session = dragSessionRef.current;
      if (!session) return;
      const dt = Math.min(48, Math.max(0, now - session.lastFrameTime));
      session.lastFrameTime = now;

      const sc = session.scrollContainer;
      const boundsTop = sc ? sc.getBoundingClientRect().top : 0;
      const boundsBottom = sc
        ? sc.getBoundingClientRect().bottom
        : window.innerHeight;
      const edgeZone = Math.min(
        session.itemHeight,
        (boundsBottom - boundsTop) / 3
      );

      let speed = 0;
      if (session.lastClientY < boundsTop + edgeZone) {
        const depth = Math.min(
          1.5,
          (boundsTop + edgeZone - session.lastClientY) / Math.max(1, edgeZone)
        );
        speed = -depth * 0.55;
      } else if (session.lastClientY > boundsBottom - edgeZone) {
        const depth = Math.min(
          1.5,
          (session.lastClientY - (boundsBottom - edgeZone)) /
            Math.max(1, edgeZone)
        );
        speed = depth * 0.55;
      }

      if (speed !== 0 && dt > 0) {
        const before = getScrollOffsetY(sc);
        applyScrollDeltaY(sc, speed * dt);
        const after = getScrollOffsetY(sc);
        if (after !== before) {
          const scrollDelta = after - session.startScrollOffset;
          const dy = session.lastClientY - session.startClientY + scrollDelta;
          session.draggedEl.style.translate = `0px ${dy}px`;
          updateDropMarker(session);
        }
      }

      session.rafId = window.requestAnimationFrame(tickScroll);
    };

    const session = dragSessionRef.current;
    if (session) {
      session.lastFrameTime = performance.now();
      session.rafId = window.requestAnimationFrame(tickScroll);
    }

    document.addEventListener("pointermove", handlePointerMove);
    document.addEventListener("pointerup", handlePointerUp);
    document.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerup", handlePointerUp);
      document.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("keydown", handleKeyDown);
      if (dragSessionRef.current?.rafId != null) {
        window.cancelAnimationFrame(dragSessionRef.current.rafId);
      }
    };
  }, [draggingKey, updateDropMarker, endDragSession]);

  const handleDragPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    visibleIndex: number
  ) => {
    if (e.button !== 0 || dragSessionRef.current) return;
    const item = visibleItems[visibleIndex];
    if (!item) return;
    const key = getItemKey(item);
    const itemEl = itemNodeMapRef.current.get(key);
    if (!itemEl) return;

    const bounds = getPinGroupBounds(visibleItems, item.is_pinned);
    if (bounds.start === bounds.end) return;

    const handleEl = e.currentTarget;
    handleEl.setPointerCapture(e.pointerId);

    const scrollContainer = getScrollableAncestor(listRef.current);
    const rect = itemEl.getBoundingClientRect();

    for (const anim of itemEl.getAnimations()) {
      anim.finish();
    }

    itemEl.style.position = "relative";
    itemEl.style.zIndex = "30";
    itemEl.style.scale = "1.015";
    itemEl.style.boxShadow = "0 14px 32px -8px rgb(28 25 23 / 0.18)";
    itemEl.style.pointerEvents = "none";

    dragSessionRef.current = {
      pointerId: e.pointerId,
      itemKey: key,
      itemTitle: item.title,
      initialVisibleIndex: visibleIndex,
      groupStartVisibleIndex: bounds.start,
      groupEndVisibleIndex: bounds.end,
      startClientY: e.clientY,
      lastClientY: e.clientY,
      startScrollOffset: getScrollOffsetY(scrollContainer),
      scrollContainer,
      draggedEl: itemEl,
      handleEl,
      dropInsertVisibleIndex: visibleIndex,
      itemHeight: Math.max(48, rect.height),
      rafId: null,
      lastFrameTime: 0,
    };
    setDraggingKey(key);
  };

  // ---------------- CRUD ACTIONS ----------------

  const handleGenerate = async (artifactType: StudioArtifactType) => {
    if (!hasAiKey || generatingType) return;
    setGeneratingType(artifactType);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/ai-content`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            generate: true,
            artifactType,
            chunkId: effectiveGenScope === "chunk" ? activeChunkId : null,
            customPrompt: customPrompt.trim() || undefined,
          }),
        }
      );
      const data = (await res.json()) as {
        item?: ManagedAiContentItem;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to generate artifact.");
      }

      if (data.item) {
        const createdItem = data.item;
        const matchesCurrentView =
          effectiveViewScope === "subject" ||
          createdItem.chunk_id === activeChunkId;
        if (matchesCurrentView) {
          setItems((prev) => sortItemsNormalized([createdItem, ...prev]));
        } else {
          setViewScope("subject");
          await fetchContent();
        }
        setExpandedKeys((prev) => ({
          ...prev,
          [getItemKey(createdItem)]: true,
        }));
        announceStatus(`Generated ${createdItem.title}`);
      } else {
        await fetchContent();
      }
      setCustomPrompt("");
      onContentChanged?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to generate artifact."
      );
    } finally {
      setGeneratingType(null);
    }
  };

  const handleTogglePin = async (item: ManagedAiContentItem) => {
    const key = getItemKey(item);
    setBusyKey(key);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/ai-content/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: item.kind,
          is_pinned: !item.is_pinned,
        }),
      });
      const data = (await res.json()) as {
        item?: ManagedAiContentItem;
        error?: string;
      };
      if (!res.ok || !data.item) {
        throw new Error(data.error || "Failed to update pin state.");
      }
      const updated = data.item;
      setItems((prev) =>
        sortItemsNormalized(
          prev.map((it) => (getItemKey(it) === key ? updated : it))
        )
      );
      announceStatus(
        `${updated.is_pinned ? "Pinned" : "Unpinned"} ${updated.title}`
      );
      onContentChanged?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update pin state."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleCommitRename = async (item: ManagedAiContentItem) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setErrorMsg("Title cannot be empty.");
      return;
    }
    const key = getItemKey(item);
    if (trimmed === item.title) {
      setRenamingKey(null);
      return;
    }
    setBusyKey(key);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/ai-content/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: item.kind,
          title: trimmed,
        }),
      });
      const data = (await res.json()) as {
        item?: ManagedAiContentItem;
        error?: string;
      };
      if (!res.ok || !data.item) {
        throw new Error(data.error || "Failed to rename item.");
      }
      const updated = data.item;
      setItems((prev) =>
        prev.map((it) => (getItemKey(it) === key ? updated : it))
      );
      setRenamingKey(null);
      announceStatus(`Renamed to ${updated.title}`);
      onContentChanged?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to rename item."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveMarkdown = async (
    item: ManagedAiContentItem,
    nextMarkdown: string
  ) => {
    const key = getItemKey(item);
    setBusyKey(key);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/ai-content/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: item.kind,
          content_markdown: nextMarkdown,
        }),
      });
      const data = (await res.json()) as {
        item?: ManagedAiContentItem;
        error?: string;
      };
      if (!res.ok || !data.item) {
        throw new Error(data.error || "Failed to save content.");
      }
      const updated = data.item;
      setItems((prev) =>
        prev.map((it) => (getItemKey(it) === key ? updated : it))
      );
      announceStatus(`Saved changes to ${updated.title}`);
      onContentChanged?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save content."
      );
      throw err;
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (item: ManagedAiContentItem) => {
    const key = getItemKey(item);
    setBusyKey(key);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/ai-content/${encodeURIComponent(item.id)}?kind=${encodeURIComponent(item.kind)}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as { deleted?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete item.");
      }
      setItems((prev) => prev.filter((it) => getItemKey(it) !== key));
      setConfirmDeleteKey(null);
      announceStatus(`Deleted ${item.title}`);
      onContentChanged?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to delete item."
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div
      className={`space-y-6 ${draggingKey ? "studio-dragging-active" : ""}`}
    >
      <style>{`
        .studio-visually-hidden {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
        .studio-drag-handle {
          cursor: grab;
          touch-action: none;
          -webkit-user-select: none;
          user-select: none;
        }
        .studio-dragging-active,
        .studio-dragging-active * {
          cursor: grabbing !important;
        }
        .studio-reorder-list {
          position: relative;
        }
        .studio-reorder-list[data-drop="true"]::before {
          content: "";
          position: fixed;
          pointer-events: none;
          z-index: 40;
          left: calc(var(--drop-x) - 4px);
          top: calc(var(--drop-y) - 4px);
          width: 8px;
          height: 8px;
          border-radius: 9999px;
          border: 2px solid var(--drop-marker-color, #9a3412);
          background: #ffffff;
        }
        .studio-reorder-list[data-drop="true"]::after {
          content: "";
          position: fixed;
          pointer-events: none;
          z-index: 40;
          left: calc(var(--drop-x) + 4px);
          top: calc(var(--drop-y) - 1px);
          width: calc(var(--drop-w) - 4px);
          height: var(--drop-h, 2px);
          border-radius: 9999px;
          background: var(--drop-marker-color, #9a3412);
        }
        @media (forced-colors: active) {
          .studio-reorder-list[data-drop="true"]::before {
            border-color: Highlight;
            background: Canvas;
          }
          .studio-reorder-list[data-drop="true"]::after {
            background: Highlight;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .studio-reorder-item {
            transition: none !important;
          }
        }
      `}</style>

      {/* Single visually hidden live region for reorder/action announcements */}
      <p
        id={`${baseId}-status`}
        role="status"
        className="studio-visually-hidden"
      >
        {statusAnnouncement}
      </p>

      {/* Top Studio Quick-Launch Grid */}
      <section
        aria-labelledby={`${baseId}-launch-heading`}
        className="rounded-xl border border-[#e5dfd5] bg-white p-4 shadow-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3
              id={`${baseId}-launch-heading`}
              className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]"
            >
              <Sparkles className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
              Studio Content Generator
            </h3>
            <p className="mt-0.5 text-xs text-[#57534e]">
              Transform your active chunk or whole subject into structured study formats.
            </p>
          </div>

          <div
            role="group"
            aria-label="Generation target scope"
            className="inline-flex rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-xs"
          >
            <button
              type="button"
              disabled={!activeChunkId}
              onClick={() => setGenScope("chunk")}
              aria-pressed={effectiveGenScope === "chunk"}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                effectiveGenScope === "chunk"
                  ? "bg-white text-[#9a3412] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              Active Chunk
            </button>
            <button
              type="button"
              onClick={() => setGenScope("subject")}
              aria-pressed={effectiveGenScope === "subject"}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                effectiveGenScope === "subject"
                  ? "bg-white text-[#9a3412] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              Whole Subject
            </button>
          </div>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-[#57534e]">
          {effectiveGenScope === "chunk" && activeChunkId ? (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[#1c1917]">
              <FileText className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              Target: <strong className="font-medium">{activeChunkTitle || "Current Chunk"}</strong>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1">
              <BookOpen className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
              Target: Active subject chunks &amp; objective
              {!activeChunkId && " (select a chunk to target a single topic)"}
            </span>
          )}
        </div>

        <div className="mt-3">
          <label htmlFor={`${baseId}-focus-prompt`} className="sr-only">
            Optional focus prompt for Studio generation
          </label>
          <input
            id={`${baseId}-focus-prompt`}
            type="text"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            disabled={!hasAiKey || Boolean(generatingType)}
            placeholder="Optional focus prompt (e.g., highlight exam edge cases, compare mechanisms, keep concise)..."
            className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#78716c] focus:border-[#9a3412] focus:bg-white focus:outline-none disabled:opacity-50"
          />
        </div>

        {!hasAiKey && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Configure an AI API key or Local model endpoint in <strong>Settings</strong> to enable Studio artifact generation.
          </div>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {STUDIO_TILES.map((tile) => {
            const Icon = tile.icon;
            const isGeneratingThis = generatingType === tile.type;
            return (
              <button
                key={tile.type}
                type="button"
                disabled={!hasAiKey || Boolean(generatingType)}
                onClick={() => void handleGenerate(tile.type)}
                className="group flex items-start gap-2.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3 text-left transition-colors hover:border-[#9a3412]/40 hover:bg-[#fff7ed]/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${tile.badgeClass}`}
                >
                  {isGeneratingThis ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-[#1c1917]">
                    {isGeneratingThis ? `Generating ${tile.label}…` : tile.label}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-[#57534e]">
                    {tile.subtitle}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Unified Saved Content Manager */}
      <section
        aria-labelledby={`${baseId}-library-heading`}
        className="rounded-xl border border-[#e5dfd5] bg-white p-4 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3
              id={`${baseId}-library-heading`}
              className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]"
            >
              <StickyNote className="h-4 w-4 text-[#0f766e]" aria-hidden="true" />
              Saved AI Content &amp; Notes
            </h3>
            <p className="mt-0.5 text-xs text-[#57534e]">
              Pin, rename, preview, edit, and reorder artifacts, visuals, explanations, and notes together.
            </p>
          </div>

          <div
            role="group"
            aria-label="Saved items scope"
            className="inline-flex rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-xs"
          >
            <button
              type="button"
              disabled={!activeChunkId}
              onClick={() => {
                if (effectiveViewScope !== "chunk") {
                  setLoading(true);
                  setErrorMsg(null);
                  setViewScope("chunk");
                }
              }}
              aria-pressed={effectiveViewScope === "chunk"}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                effectiveViewScope === "chunk"
                  ? "bg-white text-[#1c1917] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              Current Chunk
            </button>
            <button
              type="button"
              onClick={() => {
                if (effectiveViewScope !== "subject") {
                  setLoading(true);
                  setErrorMsg(null);
                  setViewScope("subject");
                }
              }}
              aria-pressed={effectiveViewScope === "subject"}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                effectiveViewScope === "subject"
                  ? "bg-white text-[#1c1917] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              Whole Subject
            </button>
          </div>
        </div>

        {/* Filter Pills + Search Box */}
        <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div
            role="group"
            aria-label="Filter saved AI content by type"
            className="flex flex-wrap gap-1.5"
          >
            {KIND_FILTERS.map((f) => {
              const active = typeFilter === f.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTypeFilter(f.key)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:border-[#d6cbbd] hover:text-[#1c1917]"
                  }`}
                >
                  <span>{f.label}</span>
                  <span className="rounded-full bg-white/80 px-1.5 text-[10px] font-semibold">
                    {filterCounts[f.key]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-56">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#78716c]"
              aria-hidden="true"
            />
            <label htmlFor={`${baseId}-search`} className="sr-only">
              Search saved AI content
            </label>
            <input
              id={`${baseId}-search`}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by title or snippet..."
              className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] py-1.5 pl-8 pr-7 text-xs text-[#1c1917] placeholder:text-[#78716c] focus:border-[#9a3412] focus:bg-white focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear filter search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#78716c] hover:text-[#1c1917]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              aria-label="Dismiss error"
              className="text-rose-700 hover:text-rose-900"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Saved Items List */}
        <div className="mt-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#57534e]">
              <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" aria-hidden="true" />
              Loading saved study content…
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-[#faf8f5] px-4 py-8 text-center">
              <MessageSquareQuote
                className="mx-auto h-6 w-6 text-[#78716c]"
                aria-hidden="true"
              />
              <p className="mt-2 text-xs font-medium text-[#1c1917]">
                {items.length === 0
                  ? "No saved AI artifacts, visuals, explanations, or notes in this scope yet."
                  : "No items match your current filter."}
              </p>
              <p className="mt-1 text-[11px] text-[#57534e]">
                {items.length === 0
                  ? "Generate a Studio artifact above or save notes & explanations while studying."
                  : "Clear your search or switch filter pills to see all saved items."}
              </p>
            </div>
          ) : (
            <ul
              ref={listRef}
              className="studio-reorder-list space-y-2.5"
            >
              {visibleItems.map((item, visibleIndex) => {
                const key = getItemKey(item);
                const badge = getBadgeMeta(item);
                const isExpanded = Boolean(expandedKeys[key]);
                const isRenaming = renamingKey === key;
                const isConfirmingDelete = confirmDeleteKey === key;
                const isBusy = busyKey === key;
                const groupBounds = getPinGroupBounds(
                  visibleItems,
                  item.is_pinned
                );
                const canMoveUp = visibleIndex > groupBounds.start;
                const canMoveDown = visibleIndex < groupBounds.end;

                return (
                  <li
                    key={key}
                    ref={(el) => {
                      if (el) itemNodeMapRef.current.set(key, el);
                      else itemNodeMapRef.current.delete(key);
                    }}
                    style={{ scrollMargin: "1rem" }}
                    className={`studio-reorder-item rounded-xl border bg-white p-3 transition-colors ${
                      item.is_pinned
                        ? "border-[#9a3412]/35 bg-[#fffaf5]"
                        : "border-[#e5dfd5]"
                    }`}
                  >
                    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2.5">
                      {/* Dedicated Drag Handle + Accessible Keyboard Reorder Controls */}
                      <div className="flex items-center gap-0.5 pt-0.5">
                        <button
                          ref={(el) => {
                            if (el) handleNodeMapRef.current.set(key, el);
                            else handleNodeMapRef.current.delete(key);
                          }}
                          type="button"
                          onPointerDown={(e) =>
                            handleDragPointerDown(e, visibleIndex)
                          }
                          onLostPointerCapture={() => {
                            const active = dragSessionRef.current;
                            if (active && active.itemKey === key) {
                              endDragSession(false, false);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.altKey && e.key === "ArrowUp" && canMoveUp) {
                              e.preventDefault();
                              handleMoveButton(visibleIndex, -1);
                            } else if (
                              e.altKey &&
                              e.key === "ArrowDown" &&
                              canMoveDown
                            ) {
                              e.preventDefault();
                              handleMoveButton(visibleIndex, 1);
                            }
                          }}
                          disabled={!canMoveUp && !canMoveDown}
                          aria-label={`Drag to reorder ${item.title}`}
                          title="Drag to reorder (or Alt+Up / Alt+Down)"
                          className="studio-drag-handle rounded-md p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917] focus-visible:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#9a3412] disabled:cursor-default disabled:opacity-30"
                        >
                          <GripVertical className="h-4 w-4" aria-hidden="true" />
                        </button>

                        <div className="flex flex-col">
                          <button
                            ref={(el) => {
                              if (el) moveUpNodeMapRef.current.set(key, el);
                              else moveUpNodeMapRef.current.delete(key);
                            }}
                            type="button"
                            disabled={!canMoveUp}
                            onClick={() => handleMoveButton(visibleIndex, -1)}
                            aria-label={`Move ${item.title} up`}
                            title="Move up"
                            className="rounded p-0.5 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917] focus-visible:outline-2 focus-visible:outline-[#9a3412] disabled:opacity-25"
                          >
                            <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          </button>
                          <button
                            ref={(el) => {
                              if (el) moveDownNodeMapRef.current.set(key, el);
                              else moveDownNodeMapRef.current.delete(key);
                            }}
                            type="button"
                            disabled={!canMoveDown}
                            onClick={() => handleMoveButton(visibleIndex, 1)}
                            aria-label={`Move ${item.title} down`}
                            title="Move down"
                            className="rounded p-0.5 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917] focus-visible:outline-2 focus-visible:outline-[#9a3412] disabled:opacity-25"
                          >
                            <ArrowDown className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {/* Main Content Column (minmax(0,1fr) prevents overflow) */}
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          {item.is_pinned && (
                            <span className="inline-flex items-center gap-0.5 rounded-full border border-[#9a3412]/30 bg-[#ffedd5] px-1.5 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                              <Pin className="h-2.5 w-2.5" aria-hidden="true" />
                              Pinned
                            </span>
                          )}
                          {item.chunk_id && item.chunk_title && (
                            onJumpToChunk ? (
                              <button
                                type="button"
                                onClick={() => onJumpToChunk(item.chunk_id!)}
                                className="max-w-[14rem] truncate rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 text-[10px] text-[#57534e] hover:border-[#9a3412]/40 hover:text-[#9a3412]"
                                title={`Jump to ${item.chunk_title}`}
                              >
                                {item.chunk_title}
                              </button>
                            ) : (
                              <span className="max-w-[14rem] truncate rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 text-[10px] text-[#57534e]">
                                {item.chunk_title}
                              </span>
                            )
                          )}
                        </div>

                        {isRenaming ? (
                          <div className="flex items-center gap-1.5 pt-0.5">
                            <input
                              type="text"
                              ref={(el) => {
                                if (el && document.activeElement !== el) {
                                  el.focus();
                                }
                              }}
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  void handleCommitRename(item);
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setRenamingKey(null);
                                }
                              }}
                              aria-label={`New title for ${item.title}`}
                              className="w-full min-w-0 rounded-md border border-[#9a3412] bg-white px-2 py-1 text-xs font-medium text-[#1c1917] focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleCommitRename(item)}
                              aria-label="Save title"
                              className="rounded-md bg-[#9a3412] p-1 text-white hover:bg-[#7c2d12]"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingKey(null)}
                              aria-label="Cancel rename"
                              className="rounded-md border border-[#d6cbbd] bg-white p-1 text-[#57534e] hover:bg-[#f3efe9]"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <h4
                              onDoubleClick={() => {
                                setRenamingKey(key);
                                setRenameDraft(item.title);
                              }}
                              className="truncate text-sm font-semibold text-[#1c1917]"
                              title={item.title}
                            >
                              {item.title}
                            </h4>
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingKey(key);
                                setRenameDraft(item.title);
                              }}
                              aria-label={`Rename ${item.title}`}
                              title="Rename"
                              className="shrink-0 rounded p-0.5 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                            >
                              <Edit3 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                        )}

                        {!isExpanded && item.preview_text && (
                          <p className="line-clamp-2 text-xs leading-relaxed text-[#57534e]">
                            {item.preview_text}
                          </p>
                        )}
                      </div>

                      {/* Row Actions */}
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleTogglePin(item)}
                          aria-pressed={item.is_pinned}
                          aria-label={
                            item.is_pinned
                              ? `Unpin ${item.title}`
                              : `Pin ${item.title}`
                          }
                          title={item.is_pinned ? "Unpin" : "Pin to top"}
                          className={`rounded-md border p-1.5 transition-colors ${
                            item.is_pinned
                              ? "border-[#9a3412]/40 bg-[#ffedd5] text-[#9a3412]"
                              : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                          }`}
                        >
                          {item.is_pinned ? (
                            <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedKeys((prev) => ({
                              ...prev,
                              [key]: !prev[key],
                            }))
                          }
                          aria-expanded={isExpanded}
                          aria-label={
                            isExpanded
                              ? `Collapse preview for ${item.title}`
                              : `Preview ${item.title}`
                          }
                          title={isExpanded ? "Hide preview" : "Expand preview"}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
                            isExpanded
                              ? "border-[#0f766e]/40 bg-[#f0fdfa] text-[#0f766e]"
                              : "border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917] hover:bg-[#f3efe9]"
                          }`}
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span className="hidden sm:inline">
                            {isExpanded ? "Hide" : "Open"}
                          </span>
                        </button>

                        {isConfirmingDelete ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDelete(item)}
                              className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteKey(null)}
                              className="rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] font-medium text-[#57534e] hover:bg-[#f3efe9]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteKey(key)}
                            aria-label={`Delete ${item.title}`}
                            title="Delete"
                            className="rounded-md border border-[#e5dfd5] bg-[#faf8f5] p-1.5 text-[#57534e] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-3 border-t border-[#e5dfd5] pt-3">
                        <ItemPreviewPanel
                          item={item}
                          onSaveMarkdown={handleSaveMarkdown}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

function getPinGroupBounds(
  items: ManagedAiContentItem[],
  isPinned: boolean
): { start: number; end: number } {
  let start = -1;
  let end = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i].is_pinned === isPinned) {
      if (start === -1) start = i;
      end = i;
    }
  }
  return { start, end };
}
