"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Layers,
  Pause,
  Play,
} from "lucide-react";
import { LANGUAGE_MODE_MAP } from "@/lib/domains";
import type { VisualExplanation, VisualStage } from "@/lib/types";

const SAFE_SVG_TAGS = new Set([
  "svg",
  "g",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "path",
  "text",
  "tspan",
  "defs",
  "marker",
  "lineargradient",
  "radialgradient",
  "stop",
  "title",
]);

function sanitizeSvgToNode(rawSvg: string): SVGSVGElement | null {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawSvg, "image/svg+xml");
    if (doc.querySelector("parsererror")) return null;
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== "svg") return null;

    const cleanElement = (el: Element): Element | null => {
      const tag = el.tagName.toLowerCase();
      if (!SAFE_SVG_TAGS.has(tag)) return null;

      const copy = document.createElementNS(
        "http://www.w3.org/2000/svg",
        el.tagName
      );
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on") || name === "style") continue;
        if (name === "href" || name === "xlink:href") {
          const normalized = attr.value.replace(/[\u0000-\u001f\u007f\s]+/g, "");
          const lower = normalized.toLowerCase();
          if (!/^https?:\/\//.test(lower) && !lower.startsWith("#")) {
            continue;
          }
          copy.setAttribute(attr.name, normalized);
          continue;
        }
        copy.setAttribute(attr.name, attr.value);
      }

      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          copy.appendChild(document.createTextNode(child.textContent || ""));
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const cleanedChild = cleanElement(child as Element);
          if (cleanedChild) copy.appendChild(cleanedChild);
        }
      }
      return copy;
    };

    const sanitized = cleanElement(root) as SVGSVGElement | null;
    if (sanitized) {
      sanitized.setAttribute("width", "100%");
      sanitized.style.maxHeight = "280px";
      sanitized.style.display = "block";
    }
    return sanitized;
  } catch {
    return null;
  }
}

function StageDiagramCanvas({ stage }: { stage: VisualStage }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mermaidId = useId().replace(/:/g, "_");
  const stageKey = `${stage.step_index}:${stage.diagram_kind}:${stage.svg_or_mermaid_code}`;
  const [failedStageKey, setFailedStageKey] = useState<string | null>(null);
  const renderError = failedStageKey === stageKey;

  useEffect(() => {
    let cancelled = false;
    const el = containerRef.current;
    if (!el || stage.image_path) return;

    el.replaceChildren();

    if (stage.diagram_kind === "mermaid") {
      import("mermaid")
        .then(async (mod) => {
          if (cancelled) return;
          const mermaid = mod.default;
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            flowchart: { htmlLabels: false },
            theme: "base",
            themeVariables: {
              background: "#faf8f5",
              primaryColor: "#fff7ed",
              primaryTextColor: "#1c1917",
              primaryBorderColor: "#9a3412",
              lineColor: "#0f766e",
              secondaryColor: "#f0fdfa",
              tertiaryColor: "#f3efe9",
            },
          });
          const { svg } = await mermaid.render(
            `m_${mermaidId}_${stage.step_index}`,
            stage.svg_or_mermaid_code
          );
          if (cancelled || !containerRef.current) return;
          const safeNode = sanitizeSvgToNode(svg);
          if (safeNode) {
            containerRef.current.replaceChildren(safeNode);
            setFailedStageKey(null);
          } else {
            setFailedStageKey(stageKey);
          }
        })
        .catch(() => {
          if (!cancelled) setFailedStageKey(stageKey);
        });
    } else {
      const safeNode = sanitizeSvgToNode(stage.svg_or_mermaid_code);
      if (safeNode) {
        el.replaceChildren(safeNode);
      } else {
        queueMicrotask(() => {
          if (!cancelled) setFailedStageKey(stageKey);
        });
      }
    }

    return () => {
      cancelled = true;
    };
  }, [stage, mermaidId, stageKey]);

  if (stage.image_path) {
    return (
      <div className="overflow-hidden rounded-lg border border-[#e5dfd5] bg-[#faf8f5]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/visuals/${stage.image_path}`}
          alt={stage.stage_label || `Storyboard frame ${stage.step_index + 1}`}
          className="h-56 w-full object-contain bg-[#faf8f5]"
        />
      </div>
    );
  }

  if (renderError) {
    return (
      <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-4 text-xs text-[#57534e]">
        <div className="font-semibold text-[#1c1917]">{stage.stage_label}</div>
        <p className="mt-1 font-mono text-[11px] whitespace-pre-wrap">
          {stage.svg_or_mermaid_code}
        </p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex min-h-[200px] items-center justify-center overflow-hidden rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2"
    />
  );
}

export function VisualPlayer({ visual }: { visual: VisualExplanation }) {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speedMs, setSpeedMs] = useState(2500);

  const stages = visual.stages;
  const safeStep = Math.min(step, Math.max(0, stages.length - 1));
  const activeStage = stages[safeStep];

  useEffect(() => {
    if (!playing || stages.length <= 1) return;
    const timer = setInterval(() => {
      setStep((curr) => {
        if (curr >= stages.length - 1) {
          setPlaying(false);
          return curr;
        }
        return curr + 1;
      });
    }, speedMs);
    return () => clearInterval(timer);
  }, [playing, speedMs, stages.length]);

  if (!activeStage) {
    return null;
  }

  return (
    <article className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
            {visual.mode === "storyboard_frames" ? (
              <Film className="h-3 w-3" />
            ) : (
              <Layers className="h-3 w-3" />
            )}
            {visual.mode === "storyboard_frames"
              ? "Storyboard Frames"
              : "Staged Concept Builder"}
          </span>
          <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-800">
            {LANGUAGE_MODE_MAP[visual.language_mode]?.shortLabel ||
              visual.language_mode}
          </span>
        </div>
        <span className="text-[10px] text-[#78716c]">
          Stage {safeStep + 1} / {stages.length}
        </span>
      </div>

      {/* Stage Graphic / Image */}
      <div className="mt-2.5">
        <StageDiagramCanvas stage={activeStage} />
      </div>

      {/* Active Text Segment (Words -> Sentences -> Paragraph) */}
      <div className="mt-2.5 rounded-lg border border-[#f3efe9] bg-[#faf8f5] p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[#9a3412]">
            {activeStage.stage_label || `Stage ${safeStep + 1}`}
          </span>
        </div>
        <p className="mt-1 border-l-2 border-[#9a3412]/50 pl-2 font-serif text-xs italic text-[#44403c]">
          &ldquo;{activeStage.text_segment}&rdquo;
        </p>
        <p className="mt-1.5 text-xs leading-relaxed text-[#1c1917]">
          {activeStage.caption}
        </p>
      </div>

      {/* Interactive Scrubber Player Controls */}
      <div className="mt-3 space-y-2 border-t border-[#f3efe9] pt-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (!playing && safeStep >= stages.length - 1) {
                setStep(0);
              }
              setPlaying((p) => !p);
            }}
            aria-label={playing ? "Pause storyboard" : "Play storyboard"}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-[#1c1917] text-white hover:bg-[#292524]"
          >
            {playing ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            disabled={safeStep <= 0}
            onClick={() => {
              setPlaying(false);
              setStep((s) => Math.max(0, s - 1));
            }}
            aria-label="Previous stage"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#d6cbbd] bg-white text-[#1c1917] disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>

          <input
            type="range"
            aria-label="Visual stage scrubber"
            min={0}
            max={Math.max(0, stages.length - 1)}
            value={safeStep}
            onChange={(e) => {
              setPlaying(false);
              setStep(Number(e.target.value));
            }}
            className="h-1.5 flex-1 cursor-pointer accent-[#9a3412]"
          />

          <button
            type="button"
            disabled={safeStep >= stages.length - 1}
            onClick={() => {
              setPlaying(false);
              setStep((s) => Math.min(stages.length - 1, s + 1));
            }}
            aria-label="Next stage"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#d6cbbd] bg-white text-[#1c1917] disabled:opacity-40"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>

          <select
            aria-label="Playback speed"
            value={speedMs}
            onChange={(e) => setSpeedMs(Number(e.target.value))}
            className="rounded border border-[#d6cbbd] bg-white px-1.5 py-1 text-[10px] text-[#57534e]"
          >
            <option value={1500}>1.5s</option>
            <option value={2500}>2.5s</option>
            <option value={4000}>4.0s</option>
          </select>
        </div>

        <div className="flex flex-wrap gap-1">
          {stages.map((st, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => {
                setPlaying(false);
                setStep(idx);
              }}
              className={`rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                idx === safeStep
                  ? "bg-[#9a3412] text-white"
                  : "bg-[#f3efe9] text-[#57534e] hover:bg-[#e5dfd5]"
              }`}
            >
              {idx + 1}. {st.stage_label ? st.stage_label.slice(0, 18) : `Step ${idx + 1}`}
            </button>
          ))}
        </div>
      </div>
    </article>
  );
}
