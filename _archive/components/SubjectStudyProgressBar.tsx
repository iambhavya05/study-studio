"use client";

import { useId, useState } from "react";
import {
  BarChart3,
  ChevronDown,
  ChevronUp,
  Compass,
  Film,
  ShieldCheck,
} from "lucide-react";
import { clamp01 } from "@/lib/progress";
import type { Chunk } from "@/lib/types";
import type { StudyMaterial } from "@/types/study-studio-v4";
import type {
  SubjectProgressSummary,
  VideoWatchState,
} from "@/types/study-studio-v5";

export interface SubjectStudyProgressBarProps {
  summary: SubjectProgressSummary;
  activeChunk?: Chunk | null;
  activeMaterial?: StudyMaterial | null;
  activeVideoState?: VideoWatchState | null;
  onOpenMasteryDashboard?: () => void;
  onOpenJourney?: () => void;
}

function formatMmSs(totalSeconds: number): string {
  const safe =
    Number.isFinite(totalSeconds) && totalSeconds > 0
      ? Math.floor(totalSeconds)
      : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Compact docked progress bar distinguishing Study Progress (read/watched) from
 * Verified Mastery, with an expandable breakdown drawer.
 */
export function SubjectStudyProgressBar({
  summary,
  activeChunk,
  activeMaterial,
  activeVideoState,
  onOpenMasteryDashboard,
  onOpenJourney,
}: SubjectStudyProgressBarProps) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const studyMeterId = useId();
  const masteryMeterId = useId();

  const total = summary.totalChunks;
  const verifiedPctRaw = total > 0 ? (summary.verifiedChunks / total) * 100 : 0;
  const consumedPctRaw = total > 0 ? (summary.consumedChunks / total) * 100 : 0;
  const needsReviewPctRaw =
    total > 0 ? (summary.needsReviewChunks / total) * 100 : 0;
  const chunkInProgressPctRaw =
    total > 0 ? (summary.inProgressChunks / total) * 100 : 0;

  // Include video-only study progress in the Reading/Watching segment so watching
  // a captionless or chunkless video visibly fills the honesty bar.
  const accountedPctRaw =
    verifiedPctRaw + consumedPctRaw + needsReviewPctRaw + chunkInProgressPctRaw;
  const extraVideoStudyPct = Math.max(
    0,
    Math.min(100 - accountedPctRaw, summary.studyPercent - accountedPctRaw)
  );
  const readingWatchingPctRaw = chunkInProgressPctRaw + extraVideoStudyPct;

  const isVideoActive = Boolean(
    activeVideoState &&
      (activeMaterial?.source_type === "youtube" ||
        activeChunk?.source_type === "youtube" ||
        activeVideoState.duration_sec > 0)
  );

  let activePillText: string | null = null;
  if (isVideoActive && activeVideoState) {
    const pos =
      activeVideoState.last_position_sec > 0
        ? activeVideoState.last_position_sec
        : activeVideoState.watched_seconds;
    activePillText =
      activeVideoState.duration_sec > 0
        ? `Video ${formatMmSs(pos)}/${formatMmSs(activeVideoState.duration_sec)}`
        : `Video ${formatMmSs(pos)}`;
  } else if (activeChunk) {
    const pct = Math.round(clamp01(activeChunk.scroll_progress) * 100);
    activePillText = `Chunk ${pct}%`;
  }

  const materialEntries = Object.values(summary.perMaterial);
  const progressAriaLabel = `Subject study progress ${summary.studyPercent}%, verified mastery ${summary.verifiedPercent}%. ${summary.verifiedChunks} verified, ${summary.consumedChunks} supposedly consumed, ${summary.inProgressChunks} in progress, ${summary.needsReviewChunks} needs review, ${summary.unopenedChunks} unopened out of ${summary.totalChunks} chunks.`;

  return (
    <section
      aria-label="Subject study progress"
      className="border-b border-[#e5dfd5] bg-[#faf8f5]/95 px-3 py-1.5 text-[#1c1917] sm:px-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
          <div className="flex shrink-0 items-center gap-2.5 text-xs">
            <span className="font-medium text-[#57534e]">
              Study:{" "}
              <strong className="font-semibold tabular-nums text-[#9a3412]">
                {summary.studyPercent}%
              </strong>
            </span>
            <span className="text-[#d6cbbd]" aria-hidden="true">
              ·
            </span>
            <span className="inline-flex items-center gap-1 font-medium text-[#57534e]">
              <ShieldCheck
                className="h-3.5 w-3.5 text-[#0f766e]"
                aria-hidden="true"
              />
              <span>Verified Mastery:</span>
              <strong className="font-semibold tabular-nums text-[#0f766e]">
                {summary.verifiedPercent}%
              </strong>
            </span>
          </div>

          <div
            role="progressbar"
            aria-label={progressAriaLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={summary.studyPercent}
            className="hidden h-2 min-w-[80px] flex-1 overflow-hidden rounded-full bg-stone-200 sm:flex"
          >
            {verifiedPctRaw > 0 && (
              <div
                style={{ width: `${verifiedPctRaw}%` }}
                className="h-full bg-[#0f766e] transition-[width] duration-300"
              />
            )}
            {consumedPctRaw > 0 && (
              <div
                style={{ width: `${consumedPctRaw}%` }}
                className="h-full bg-amber-500 transition-[width] duration-300"
              />
            )}
            {readingWatchingPctRaw > 0 && (
              <div
                style={{ width: `${readingWatchingPctRaw}%` }}
                className="h-full bg-sky-500 transition-[width] duration-300"
              />
            )}
            {needsReviewPctRaw > 0 && (
              <div
                style={{ width: `${needsReviewPctRaw}%` }}
                className="h-full bg-rose-500 transition-[width] duration-300"
              />
            )}
            <div className="h-full flex-1 bg-stone-200" />
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {activePillText && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#57534e]">
              {isVideoActive && (
                <Film
                  className="h-3 w-3 text-[#9a3412]"
                  aria-hidden="true"
                />
              )}
              {activePillText}
            </span>
          )}

          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex min-h-[26px] items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-medium text-[#57534e] transition-colors hover:border-[#9a3412]/40 hover:text-[#1c1917] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
          >
            <span>Breakdown</span>
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile full-width honesty bar */}
      <div
        aria-hidden="true"
        className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-full bg-stone-200 sm:hidden"
      >
        {verifiedPctRaw > 0 && (
          <div
            style={{ width: `${verifiedPctRaw}%` }}
            className="h-full bg-[#0f766e]"
          />
        )}
        {consumedPctRaw > 0 && (
          <div
            style={{ width: `${consumedPctRaw}%` }}
            className="h-full bg-amber-500"
          />
        )}
        {readingWatchingPctRaw > 0 && (
          <div
            style={{ width: `${readingWatchingPctRaw}%` }}
            className="h-full bg-sky-500"
          />
        )}
        {needsReviewPctRaw > 0 && (
          <div
            style={{ width: `${needsReviewPctRaw}%` }}
            className="h-full bg-rose-500"
          />
        )}
        <div className="h-full flex-1 bg-stone-200" />
      </div>

      {expanded && (
        <div
          id={panelId}
          className="mt-2.5 space-y-3 rounded-lg border border-[#e5dfd5] bg-white p-3 text-xs"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label
                  htmlFor={studyMeterId}
                  className="font-medium text-[#1c1917]"
                >
                  Study Progress (Read / Watched)
                </label>
                <span className="font-semibold tabular-nums text-[#9a3412]">
                  {summary.studyPercent}%
                </span>
              </div>
              <progress
                id={studyMeterId}
                max={100}
                value={summary.studyPercent}
                className="w-full accent-[#9a3412]"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label
                  htmlFor={masteryMeterId}
                  className="font-medium text-[#1c1917]"
                >
                  Verified Mastery (Tested ≥75%)
                </label>
                <span className="font-semibold tabular-nums text-[#0f766e]">
                  {summary.verifiedPercent}%
                </span>
              </div>
              <progress
                id={masteryMeterId}
                max={100}
                value={summary.verifiedPercent}
                className="w-full accent-[#0f766e]"
              />
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {[
              {
                label: "Verified",
                count: summary.verifiedChunks,
                pct: summary.verifiedPercent,
                dotClass: "bg-[#0f766e]",
              },
              {
                label: "Supposedly Consumed",
                count: summary.consumedChunks,
                pct: summary.supposedlyConsumedPercent,
                dotClass: "bg-amber-500",
              },
              {
                label: "In Progress",
                count: summary.inProgressChunks,
                pct: summary.readingInProgressPercent,
                dotClass: "bg-sky-500",
              },
              {
                label: "Needs Review",
                count: summary.needsReviewChunks,
                pct: summary.needsReviewPercent,
                dotClass: "bg-rose-500",
              },
              {
                label: "Unopened",
                count: summary.unopenedChunks,
                pct: summary.unopenedPercent,
                dotClass: "bg-stone-300",
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5"
              >
                <dt className="flex items-center gap-1.5 text-[11px] text-[#57534e]">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${item.dotClass}`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{item.label}</span>
                </dt>
                <dd className="mt-0.5 flex items-baseline justify-between font-semibold tabular-nums text-[#1c1917]">
                  <span>{item.count}</span>
                  <span className="text-[11px] font-normal text-[#78716c]">
                    {item.pct}%
                  </span>
                </dd>
              </div>
            ))}
          </dl>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#f3efe9] pt-2">
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#57534e]">
              <span>
                <strong className="font-semibold tabular-nums text-[#1c1917]">
                  {summary.totalChunks}
                </strong>{" "}
                total {summary.totalChunks === 1 ? "chunk" : "chunks"}
              </span>
              {(summary.videoCount > 0 ||
                summary.videoTotalSec > 0 ||
                summary.videoWatchedSec > 0) && (
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Film
                    className="h-3.5 w-3.5 text-[#9a3412]"
                    aria-hidden="true"
                  />
                  <span>
                    {summary.videoCount}{" "}
                    {summary.videoCount === 1 ? "video" : "videos"}:{" "}
                    {formatMmSs(summary.videoWatchedSec)} /{" "}
                    {formatMmSs(summary.videoTotalSec)} watched (
                    {summary.videoWatchPercent}%)
                  </span>
                </span>
              )}
              {materialEntries.length > 1 && (
                <span className="text-[#78716c]">
                  {materialEntries.length} materials
                </span>
              )}
            </div>

            {(onOpenMasteryDashboard || onOpenJourney) && (
              <div className="flex flex-wrap items-center gap-2">
                {onOpenJourney && (
                  <button
                    type="button"
                    onClick={onOpenJourney}
                    className="inline-flex min-h-[28px] items-center gap-1.5 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#1c1917] transition-colors hover:border-[#9a3412]/50 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
                  >
                    <Compass
                      className="h-3.5 w-3.5 text-[#9a3412]"
                      aria-hidden="true"
                    />
                    Study Journey
                  </button>
                )}
                {onOpenMasteryDashboard && (
                  <button
                    type="button"
                    onClick={onOpenMasteryDashboard}
                    className="inline-flex min-h-[28px] items-center gap-1.5 rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-medium text-[#0f766e] transition-colors hover:bg-teal-100/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f766e]"
                  >
                    <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                    Mastery Dashboard
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
