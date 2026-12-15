"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Eye, EyeOff, Flame } from "lucide-react";
import type { ChunkDwellSegment } from "@/types/study-studio-v5";

export interface ChunkDwellTrackerProps {
  chunkId: string;
  containerRef: React.RefObject<HTMLElement | null>;
  contentKey: string;
  onDwellFlushed?: (segments: ChunkDwellSegment[]) => void;
  showHeatmap?: boolean;
  onToggleHeatmap?: () => void;
}

type TrackerMode = "tracking" | "paused_hidden" | "paused_idle";
type HeatLevel = "none" | "low" | "med" | "high";

interface BlockMeta {
  index: number;
  element: HTMLElement;
  hash: string;
  excerpt: string;
  wordCount: number;
}

interface BlockVisibilityState {
  isVisible: boolean;
  hasBeenViewed: boolean;
  leftViewAt: number | null;
}

interface PendingDelta {
  dwellMs: number;
  revisitCount: number;
  hash: string;
  excerpt: string;
}

const BLOCK_SELECTOR = "p, blockquote, pre, table, ul, ol, h1, h2, h3, h4";
const IDLE_TIMEOUT_MS = 30_000;
const TICK_INTERVAL_MS = 1_000;
const FLUSH_INTERVAL_MS = 10_000;
const REVISIT_AWAY_THRESHOLD_MS = 3_000;
const DEFAULT_MS_PER_WORD = 260;

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function countWords(text: string): number {
  const cleaned = normalizeWhitespace(text);
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function hashBlockText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function collectTopLevelBlocks(container: HTMLElement): BlockMeta[] {
  const candidates = Array.from(
    container.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)
  );
  const topLevel = candidates.filter((el) => {
    let parent = el.parentElement;
    while (parent && parent !== container) {
      if (parent.matches(BLOCK_SELECTOR)) {
        return false;
      }
      parent = parent.parentElement;
    }
    return true;
  });

  return topLevel.map((element, index) => {
    const rawText = normalizeWhitespace(element.textContent || "");
    return {
      index,
      element,
      hash: hashBlockText(rawText || `block-${index}`),
      excerpt: rawText.slice(0, 220),
      wordCount: Math.max(8, countWords(rawText)),
    };
  });
}

function classifyHeatLevel(
  dwellMs: number,
  revisitCount: number,
  wordCount: number
): HeatLevel {
  if (dwellMs < 2500 && revisitCount === 0) return "none";
  const expectedMs = Math.max(2500, wordCount * DEFAULT_MS_PER_WORD);
  const ratio = dwellMs / expectedMs;

  if (ratio >= 3.0 || revisitCount >= 3 || dwellMs >= 60_000) {
    return "high";
  }
  if (ratio >= 2.0 || revisitCount >= 2) {
    return "med";
  }
  if (ratio >= 1.25 || revisitCount >= 1 || dwellMs >= 15_000) {
    return "low";
  }
  return "none";
}

function applyBlockHeatAttributes(
  block: BlockMeta,
  heat: HeatLevel,
  showHeatmap: boolean
): void {
  const { element, index } = block;
  element.setAttribute("data-block-index", String(index));
  element.setAttribute("data-dwell-heat", heat);

  if (!showHeatmap || heat === "none") {
    if (element.getAttribute("data-dwell-styled") === "1") {
      element.style.removeProperty("border-inline-start");
      element.style.removeProperty("padding-inline-start");
      element.style.removeProperty("background-color");
      element.style.removeProperty("border-radius");
      element.removeAttribute("data-dwell-styled");
    }
    return;
  }

  const palette: Record<
    Exclude<HeatLevel, "none">,
    { border: string; bg: string }
  > = {
    low: { border: "3px solid #eab308", bg: "rgba(234, 179, 8, 0.08)" },
    med: { border: "3px solid #f97316", bg: "rgba(249, 115, 22, 0.11)" },
    high: { border: "3px solid #dc2626", bg: "rgba(220, 38, 38, 0.12)" },
  };
  const styleToken = palette[heat];
  const isList = element.tagName === "UL" || element.tagName === "OL";

  element.setAttribute("data-dwell-styled", "1");
  element.style.borderInlineStart = styleToken.border;
  element.style.paddingInlineStart = isList ? "1.75rem" : "0.75rem";
  element.style.backgroundColor = styleToken.bg;
  element.style.borderRadius = "0.25rem";
}

function formatDurationCompact(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function ChunkDwellTracker({
  chunkId,
  containerRef,
  contentKey,
  onDwellFlushed,
  showHeatmap,
  onToggleHeatmap,
}: ChunkDwellTrackerProps) {
  const [internalShowHeatmap, setInternalShowHeatmap] = useState(true);
  const [trackerMode, setTrackerMode] = useState<TrackerMode>("tracking");
  const [totalDwellMs, setTotalDwellMs] = useState(0);
  const [totalRevisits, setTotalRevisits] = useState(0);
  const [trackedBlocksCount, setTrackedBlocksCount] = useState(0);
  const [isFlushing, setIsFlushing] = useState(false);

  const effectiveShowHeatmap = showHeatmap ?? internalShowHeatmap;

  const onDwellFlushedRef = useRef(onDwellFlushed);
  const showHeatmapRef = useRef(effectiveShowHeatmap);
  const blocksRef = useRef<BlockMeta[]>([]);
  const totalsByBlockRef = useRef<
    Map<number, { dwellMs: number; revisitCount: number }>
  >(new Map());
  const pendingByBlockRef = useRef<Map<number, PendingDelta>>(new Map());
  const visibilityByBlockRef = useRef<Map<number, BlockVisibilityState>>(
    new Map()
  );
  const lastActivityAtRef = useRef<number>(0);

  useEffect(() => {
    onDwellFlushedRef.current = onDwellFlushed;
  }, [onDwellFlushed]);

  useEffect(() => {
    showHeatmapRef.current = effectiveShowHeatmap;
    for (const block of blocksRef.current) {
      const totals = totalsByBlockRef.current.get(block.index);
      const heat = classifyHeatLevel(
        totals?.dwellMs ?? 0,
        totals?.revisitCount ?? 0,
        block.wordCount
      );
      applyBlockHeatAttributes(block, heat, effectiveShowHeatmap);
    }
  }, [effectiveShowHeatmap]);

  const syncStatsAndHeatmap = useCallback(() => {
    let dwellSum = 0;
    let revisitSum = 0;
    for (const entry of totalsByBlockRef.current.values()) {
      dwellSum += entry.dwellMs;
      revisitSum += entry.revisitCount;
    }
    setTotalDwellMs(dwellSum);
    setTotalRevisits(revisitSum);

    for (const block of blocksRef.current) {
      const totals = totalsByBlockRef.current.get(block.index);
      const heat = classifyHeatLevel(
        totals?.dwellMs ?? 0,
        totals?.revisitCount ?? 0,
        block.wordCount
      );
      applyBlockHeatAttributes(block, heat, showHeatmapRef.current);
    }
  }, []);

  const flushPending = useCallback(
    async (
      targetChunkId: string,
      options?: { beacon?: boolean; keepalive?: boolean; isUnmounting?: boolean }
    ) => {
      if (!targetChunkId || pendingByBlockRef.current.size === 0) return;

      const payloadSegments: Array<{
        block_index: number;
        block_hash: string;
        block_excerpt: string;
        dwell_ms_delta: number;
        revisit_delta: number;
      }> = [];

      for (const [blockIndex, pending] of pendingByBlockRef.current.entries()) {
        if (pending.dwellMs <= 0 && pending.revisitCount <= 0) continue;
        payloadSegments.push({
          block_index: blockIndex,
          block_hash: pending.hash,
          block_excerpt: pending.excerpt,
          dwell_ms_delta: Math.min(60_000, Math.round(pending.dwellMs)),
          revisit_delta: Math.round(pending.revisitCount),
        });
      }

      if (payloadSegments.length === 0) return;

      // Clear pending buffers immediately before dispatch so concurrent pagehide/unmount
      // handlers never double-send the same deltas.
      pendingByBlockRef.current.clear();

      const endpoint = `/api/chunks/${encodeURIComponent(targetChunkId)}/dwell`;
      const bodyJson = JSON.stringify({ segments: payloadSegments });

      if (
        options?.beacon &&
        typeof navigator !== "undefined" &&
        typeof navigator.sendBeacon === "function"
      ) {
        try {
          const blob = new Blob([bodyJson], { type: "application/json" });
          const queued = navigator.sendBeacon(endpoint, blob);
          if (queued) return;
        } catch {
          // Fall through to keepalive fetch
        }
      }

      if (!options?.isUnmounting) {
        setIsFlushing(true);
      }

      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: bodyJson,
          keepalive: Boolean(options?.keepalive || options?.beacon),
        });
        if (res.ok && !options?.isUnmounting) {
          const data = (await res.json()) as {
            segments?: ChunkDwellSegment[];
          };
          if (Array.isArray(data.segments)) {
            for (const seg of data.segments) {
              const pending = pendingByBlockRef.current.get(seg.block_index);
              totalsByBlockRef.current.set(seg.block_index, {
                dwellMs: seg.dwell_ms + (pending?.dwellMs ?? 0),
                revisitCount: seg.revisit_count + (pending?.revisitCount ?? 0),
              });
            }
            syncStatsAndHeatmap();
            onDwellFlushedRef.current?.(data.segments);
          }
        }
      } catch {
        // Best-effort telemetry; ignore transient offline errors
      } finally {
        if (!options?.isUnmounting) {
          setIsFlushing(false);
        }
      }
    },
    [syncStatsAndHeatmap]
  );

  // Hydrate stored dwell segments whenever chunkId changes
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    totalsByBlockRef.current.clear();
    pendingByBlockRef.current.clear();
    visibilityByBlockRef.current.clear();

    fetch(`/api/chunks/${encodeURIComponent(chunkId)}/dwell`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { segments?: ChunkDwellSegment[] } | null) => {
        if (cancelled) return;
        if (data && Array.isArray(data.segments)) {
          for (const seg of data.segments) {
            const pending = pendingByBlockRef.current.get(seg.block_index);
            totalsByBlockRef.current.set(seg.block_index, {
              dwellMs: seg.dwell_ms + (pending?.dwellMs ?? 0),
              revisitCount: seg.revisit_count + (pending?.revisitCount ?? 0),
            });
          }
        }
        syncStatsAndHeatmap();
      })
      .catch(() => {
        if (!cancelled) {
          syncStatsAndHeatmap();
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [chunkId, syncStatsAndHeatmap]);

  // Observe blocks, user activity, visibility, active dwell ticks, and periodic/lifecycle flushes
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    lastActivityAtRef.current = Date.now();
    let io: IntersectionObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let lastSignature = "";

    const attachBlocksAndObserver = () => {
      const blocks = collectTopLevelBlocks(container);
      const signature = blocks
        .map((b) => `${b.index}:${b.hash}`)
        .join("|");
      if (signature === lastSignature && io) return;
      lastSignature = signature;

      blocksRef.current = blocks;
      setTrackedBlocksCount(blocks.length);

      for (const block of blocks) {
        if (!visibilityByBlockRef.current.has(block.index)) {
          visibilityByBlockRef.current.set(block.index, {
            isVisible: false,
            hasBeenViewed: false,
            leftViewAt: null,
          });
        }
        const totals = totalsByBlockRef.current.get(block.index);
        const heat = classifyHeatLevel(
          totals?.dwellMs ?? 0,
          totals?.revisitCount ?? 0,
          block.wordCount
        );
        applyBlockHeatAttributes(block, heat, showHeatmapRef.current);
      }

      if (io) {
        io.disconnect();
      }

      if (typeof IntersectionObserver !== "undefined") {
        io = new IntersectionObserver(
          (entries) => {
            const now = Date.now();
            let revisitChanged = false;

            for (const entry of entries) {
              const target = entry.target as HTMLElement;
              const idxAttr = target.getAttribute("data-block-index");
              const blockIndex = idxAttr !== null ? Number(idxAttr) : -1;
              if (!Number.isInteger(blockIndex) || blockIndex < 0) continue;

              const vis = visibilityByBlockRef.current.get(blockIndex) ?? {
                isVisible: false,
                hasBeenViewed: false,
                leftViewAt: null,
              };

              const visibleNow =
                entry.isIntersecting && entry.intersectionRatio >= 0.2;

              if (visibleNow) {
                if (!vis.isVisible) {
                  if (
                    vis.hasBeenViewed &&
                    vis.leftViewAt !== null &&
                    now - vis.leftViewAt >= REVISIT_AWAY_THRESHOLD_MS
                  ) {
                    const blockMeta = blocksRef.current[blockIndex];
                    const existingPending = pendingByBlockRef.current.get(
                      blockIndex
                    ) ?? {
                      dwellMs: 0,
                      revisitCount: 0,
                      hash: blockMeta?.hash ?? `block-${blockIndex}`,
                      excerpt: blockMeta?.excerpt ?? "",
                    };
                    existingPending.revisitCount += 1;
                    pendingByBlockRef.current.set(blockIndex, existingPending);

                    const curTotal = totalsByBlockRef.current.get(blockIndex) ?? {
                      dwellMs: 0,
                      revisitCount: 0,
                    };
                    totalsByBlockRef.current.set(blockIndex, {
                      dwellMs: curTotal.dwellMs,
                      revisitCount: curTotal.revisitCount + 1,
                    });
                    revisitChanged = true;
                  }
                  vis.isVisible = true;
                  vis.hasBeenViewed = true;
                  vis.leftViewAt = null;
                }
              } else if (vis.isVisible) {
                vis.isVisible = false;
                vis.leftViewAt = now;
              }

              visibilityByBlockRef.current.set(blockIndex, vis);
            }

            if (revisitChanged) {
              syncStatsAndHeatmap();
            }
          },
          { threshold: [0, 0.2, 0.5] }
        );

        for (const block of blocks) {
          io.observe(block.element);
        }
      }
    };

    attachBlocksAndObserver();

    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        attachBlocksAndObserver();
      });
      mutationObserver.observe(container, { childList: true, subtree: true });
    }

    const markActivity = () => {
      lastActivityAtRef.current = Date.now();
      if (!document.hidden) {
        setTrackerMode((prev) => (prev === "tracking" ? prev : "tracking"));
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        setTrackerMode("paused_hidden");
      } else {
        lastActivityAtRef.current = Date.now();
        setTrackerMode("tracking");
      }
    };

    const handlePageHide = () => {
      void flushPending(chunkId, { beacon: true, keepalive: true, isUnmounting: true });
    };

    const activityEvents: Array<keyof WindowEventMap> = [
      "pointerdown",
      "pointermove",
      "keydown",
      "touchstart",
      "wheel",
    ];
    for (const evt of activityEvents) {
      window.addEventListener(evt, markActivity, { passive: true });
    }
    document.addEventListener("scroll", markActivity, {
      passive: true,
      capture: true,
    });
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    const tickTimer = window.setInterval(() => {
      if (document.hidden) {
        setTrackerMode((prev) =>
          prev === "paused_hidden" ? prev : "paused_hidden"
        );
        return;
      }

      const now = Date.now();
      if (now - lastActivityAtRef.current > IDLE_TIMEOUT_MS) {
        setTrackerMode((prev) =>
          prev === "paused_idle" ? prev : "paused_idle"
        );
        return;
      }

      setTrackerMode((prev) => (prev === "tracking" ? prev : "tracking"));

      const visibleBlocks: BlockMeta[] = [];
      for (const block of blocksRef.current) {
        const vis = visibilityByBlockRef.current.get(block.index);
        if (vis?.isVisible) {
          visibleBlocks.push(block);
        }
      }

      if (visibleBlocks.length === 0) return;

      const totalWeight = visibleBlocks.reduce(
        (acc, b) => acc + Math.max(10, b.wordCount),
        0
      );

      for (const block of visibleBlocks) {
        const shareMs =
          visibleBlocks.length === 1
            ? TICK_INTERVAL_MS
            : Math.max(
                100,
                Math.round(
                  (TICK_INTERVAL_MS * Math.max(10, block.wordCount)) /
                    Math.max(1, totalWeight)
                )
              );

        const pending = pendingByBlockRef.current.get(block.index) ?? {
          dwellMs: 0,
          revisitCount: 0,
          hash: block.hash,
          excerpt: block.excerpt,
        };
        pending.dwellMs += shareMs;
        pending.hash = block.hash;
        pending.excerpt = block.excerpt;
        pendingByBlockRef.current.set(block.index, pending);

        const curTotal = totalsByBlockRef.current.get(block.index) ?? {
          dwellMs: 0,
          revisitCount: 0,
        };
        totalsByBlockRef.current.set(block.index, {
          dwellMs: curTotal.dwellMs + shareMs,
          revisitCount: curTotal.revisitCount,
        });
      }

      syncStatsAndHeatmap();
    }, TICK_INTERVAL_MS);

    const flushTimer = window.setInterval(() => {
      void flushPending(chunkId);
    }, FLUSH_INTERVAL_MS);

    return () => {
      window.clearInterval(tickTimer);
      window.clearInterval(flushTimer);
      for (const evt of activityEvents) {
        window.removeEventListener(evt, markActivity);
      }
      document.removeEventListener("scroll", markActivity, { capture: true });
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      if (io) io.disconnect();
      if (mutationObserver) mutationObserver.disconnect();
      void flushPending(chunkId, { keepalive: true, isUnmounting: true });
    };
  }, [chunkId, contentKey, containerRef, flushPending, syncStatsAndHeatmap]);

  const handleToggleHeatmap = () => {
    if (showHeatmap === undefined) {
      setInternalShowHeatmap((prev) => !prev);
    }
    onToggleHeatmap?.();
  };

  const statusMeta: Record<
    TrackerMode,
    { label: string; dotClass: string; textClass: string }
  > = {
    tracking: {
      label: "Tracking attention",
      dotClass: "bg-[#0f766e]",
      textClass: "text-[#0f766e]",
    },
    paused_hidden: {
      label: "Paused (tab hidden)",
      dotClass: "bg-[#a8a29e]",
      textClass: "text-[#57534e]",
    },
    paused_idle: {
      label: "Paused (idle > 30s)",
      dotClass: "bg-[#d97706]",
      textClass: "text-[#92400e]",
    },
  };

  const currentStatus = statusMeta[trackerMode];

  return (
    <div
      role="region"
      aria-label="Reading attention tracker"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 text-xs text-[#57534e]"
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <span
            className={`h-2 w-2 rounded-full ${currentStatus.dotClass}`}
            aria-hidden="true"
          />
          <Activity className="h-3.5 w-3.5" aria-hidden="true" />
          <span className={currentStatus.textClass}>{currentStatus.label}</span>
        </span>
        <span className="text-[#d6cbbd]" aria-hidden="true">
          ·
        </span>
        <span className="tabular-nums">
          Dwell:{" "}
          <strong className="font-semibold text-[#1c1917]">
            {formatDurationCompact(totalDwellMs)}
          </strong>
        </span>
        {trackedBlocksCount > 0 && (
          <>
            <span className="text-[#d6cbbd]" aria-hidden="true">
              ·
            </span>
            <span className="tabular-nums">{trackedBlocksCount} blocks</span>
          </>
        )}
        {totalRevisits > 0 && (
          <>
            <span className="text-[#d6cbbd]" aria-hidden="true">
              ·
            </span>
            <span className="tabular-nums">
              {totalRevisits} {totalRevisits === 1 ? "revisit" : "revisits"}
            </span>
          </>
        )}
        {isFlushing && (
          <span className="text-[11px] text-[#78716c]">Syncing…</span>
        )}
      </div>

      <div className="flex items-center gap-2">
        {effectiveShowHeatmap && (
          <span
            className="hidden items-center gap-1.5 text-[11px] text-[#78716c] sm:inline-flex"
            title="Dwell heatmap intensity"
          >
            <Flame className="h-3 w-3 text-[#ea580c]" aria-hidden="true" />
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-1 rounded-full bg-[#eab308]" />
              Low
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-1 rounded-full bg-[#f97316]" />
              Med
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-1 rounded-full bg-[#dc2626]" />
              High
            </span>
          </span>
        )}

        <button
          type="button"
          onClick={handleToggleHeatmap}
          aria-pressed={effectiveShowHeatmap}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] ${
            effectiveShowHeatmap
              ? "border-[#9a3412]/30 bg-[#ffedd5] text-[#9a3412] hover:bg-[#fed7aa]"
              : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#f3efe9]"
          }`}
        >
          {effectiveShowHeatmap ? (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{effectiveShowHeatmap ? "Heatmap On" : "Heatmap Off"}</span>
        </button>
      </div>
    </div>
  );
}
