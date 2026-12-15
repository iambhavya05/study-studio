"use client";

import { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Coffee,
  Loader2,
  Lock,
  Sparkles,
  Target,
  Unlock,
} from "lucide-react";
import type { LeisureChallengeOffer } from "@/types/study-studio-v6-7";

export interface LeisureChallengeCardProps {
  trackId?: string;
  offer?: LeisureChallengeOffer | null;
  refreshNonce?: number;
  onLaunchChallenge?: (offer: LeisureChallengeOffer) => void;
}

interface LoadedOfferState {
  key: string;
  offer: LeisureChallengeOffer | null;
  error: string | null;
}

export function LeisureChallengeCard({
  trackId,
  offer: providedOffer,
  refreshNonce = 0,
  onLaunchChallenge,
}: LeisureChallengeCardProps) {
  const [loadedState, setLoadedState] = useState<LoadedOfferState | null>(null);
  const [manualRefreshCount, setManualRefreshCount] = useState(0);
  const [reflectionOpen, setReflectionOpen] = useState(false);
  const [reflectionNotes, setReflectionNotes] = useState("");

  const shouldFetch = Boolean(trackId) && !providedOffer;
  const requestKey = `${trackId ?? ""}:${refreshNonce}:${manualRefreshCount}`;
  const loading = shouldFetch && loadedState?.key !== requestKey;

  useEffect(() => {
    if (!shouldFetch || !trackId) return;

    const controller = new AbortController();
    let active = true;

    fetch(
      `/api/tracks/${encodeURIComponent(trackId)}/leisure-challenge`,
      {
        cache: "no-store",
        signal: controller.signal,
      }
    )
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            body?.error || `Failed to load leisure challenge (${res.status})`
          );
        }
        return (await res.json()) as {
          offer?: LeisureChallengeOffer;
        } & Partial<LeisureChallengeOffer>;
      })
      .then((payload) => {
        if (!active) return;
        const resolved =
          payload.offer ??
          (typeof payload.trackId === "string"
            ? (payload as LeisureChallengeOffer)
            : null);
        setLoadedState({
          key: requestKey,
          offer: resolved,
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setLoadedState({
          key: requestKey,
          offer: null,
          error:
            err instanceof Error
              ? err.message
              : "Could not evaluate daily leisure gate.",
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [shouldFetch, trackId, requestKey]);

  const activeOffer = providedOffer ?? (loadedState?.key === requestKey ? loadedState.offer : null);
  const errorMsg = providedOffer ? null : loadedState?.key === requestKey ? loadedState.error : null;

  if (loading) {
    return (
      <section
        aria-label="Optional Bloom Stretch Challenge"
        className="rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-[#1c1917]"
      >
        <div className="flex items-center gap-2 text-xs text-[#57534e]">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0f766e]" />
          <span>Checking daily cadence completion gate...</span>
        </div>
      </section>
    );
  }

  if (errorMsg) {
    return (
      <section
        aria-label="Optional Bloom Stretch Challenge"
        className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {errorMsg}
          </span>
          {trackId && (
            <button
              type="button"
              onClick={() => setManualRefreshCount((c) => c + 1)}
              className="shrink-0 rounded-md border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-900 hover:bg-rose-100"
            >
              Retry
            </button>
          )}
        </div>
      </section>
    );
  }

  if (!activeOffer) {
    return null;
  }

  if (!activeOffer.unlocked) {
    const clampedPct = Math.min(
      100,
      Math.max(0, activeOffer.completionPercent)
    );
    const tooltip = [
      activeOffer.description,
      activeOffer.recommendedNodeTitle
        ? `Queued stretch topic: ${activeOffer.recommendedNodeTitle}`
        : null,
      activeOffer.targetBloomLevel,
    ]
      .filter(Boolean)
      .join(" · ");

    return (
      <section
        aria-label="Locked Optional Stretch Challenge"
        title={tooltip}
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-xl border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs text-[#57534e]"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Lock
            className="h-3.5 w-3.5 shrink-0 text-[#9a3412]"
            aria-hidden="true"
          />
          <span className="truncate">
            <span className="font-mono font-semibold text-[#1c1917]">
              {activeOffer.dailyBlocksCompleted}/{activeOffer.dailyBlocksTotal}
            </span>{" "}
            {activeOffer.dailyBlocksTotal === 0
              ? "daily blocks — schedule daily cadence to unlock optional Bloom 5–6 stretch"
              : `daily blocks to unlock optional Bloom 5–6 stretch · ${activeOffer.remainingMinutes}m left`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {activeOffer.recommendedNodeTitle && (
            <span className="hidden max-w-[180px] items-center gap-1 truncate rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e] lg:inline-flex">
              <Target
                className="h-2.5 w-2.5 shrink-0 text-[#0f766e]"
                aria-hidden="true"
              />
              <span className="truncate">
                {activeOffer.recommendedNodeTitle}
              </span>
            </span>
          )}
          <span className="hidden items-center gap-1 rounded-full border border-stone-200 bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e] md:inline-flex">
            <Coffee
              className="h-2.5 w-2.5 shrink-0 text-[#0f766e]"
              aria-hidden="true"
            />
            Optional · Zero Penalty
          </span>
          <div
            className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-[#e5dfd5] sm:block"
            role="progressbar"
            aria-valuenow={clampedPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Daily gate completion"
          >
            <div
              className="h-full rounded-full bg-[#9a3412] transition-all"
              style={{ width: `${clampedPct}%` }}
            />
          </div>
          <span className="font-mono text-[11px] font-medium text-[#1c1917] tabular-nums">
            {activeOffer.completionPercent}%
          </span>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Unlocked Optional Stretch Challenge"
      className="rounded-xl border border-[#0f766e]/35 bg-gradient-to-br from-teal-50/75 via-[#faf8f5] to-[#fff7ed]/60 p-4 text-[#1c1917]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#0f766e]">
              <Unlock className="h-3 w-3 shrink-0" aria-hidden="true" />
              100% Daily Plan Complete
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-[#fff7ed] px-2.5 py-0.5 text-[11px] font-medium text-[#9a3412]">
              <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
              {activeOffer.targetBloomLevel}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 font-mono text-[11px] text-[#57534e]">
              <Clock className="h-3 w-3 shrink-0 text-[#0f766e]" aria-hidden="true" />
              ~{activeOffer.estimatedMinutes}m optional
            </span>
          </div>

          <h3 className="mt-2 font-serif text-base font-semibold text-[#1c1917]">
            {activeOffer.title}
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-[#57534e]">
            {activeOffer.description}
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            if (onLaunchChallenge) {
              onLaunchChallenge(activeOffer);
            } else {
              setReflectionOpen((prev) => !prev);
            }
          }}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#115e59]"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Launch Optional Stretch
        </button>
      </div>

      {activeOffer.recommendedNodeTitle && (
        <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-white/90 px-2.5 py-1 text-[11px] text-[#1c1917]">
          <CheckCircle2
            className="h-3.5 w-3.5 text-[#0f766e]"
            aria-hidden="true"
          />
          <span>
            High-weight synthesis focus:{" "}
            <strong>{activeOffer.recommendedNodeTitle}</strong>
          </span>
        </div>
      )}

      {activeOffer.challengePrompts.length > 0 && (
        <ol className="mt-3 space-y-1.5">
          {activeOffer.challengePrompts.map((promptText, idx) => (
            <li
              key={`prompt-${idx}`}
              className="rounded-lg border border-[#e5dfd5] bg-white/90 px-3 py-2 text-xs leading-relaxed text-[#1c1917]"
            >
              <span className="mr-1.5 font-mono text-[11px] font-semibold text-[#0f766e]">
                {idx + 1}.
              </span>
              {promptText}
            </li>
          ))}
        </ol>
      )}

      {reflectionOpen && (
        <div className="mt-3 rounded-xl border border-teal-200 bg-white p-3 space-y-2">
          <label className="block text-xs">
            <span className="font-semibold text-[#1c1917]">
              Optional Synthesis Scratchpad (no grading, pure transfer)
            </span>
            <textarea
              rows={3}
              value={reflectionNotes}
              onChange={(e) => setReflectionNotes(e.target.value)}
              placeholder="Sketch your edge-case distinction, counterargument, or cross-topic synthesis here..."
              className="mt-1.5 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#0f766e]"
            />
          </label>
          <div className="flex items-center justify-between text-[11px] text-[#57534e]">
            <span>Stopping early or resting is always valid.</span>
            <button
              type="button"
              onClick={() => setReflectionOpen(false)}
              className="font-medium text-[#0f766e] hover:underline"
            >
              Hide Scratchpad
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
