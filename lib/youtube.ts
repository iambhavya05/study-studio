import type { VideoWatchRange } from "@/types/study-studio-v5";

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const YOUTUBE_ALLOWED_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
]);

/**
 * Extract an 11-character YouTube video ID from a URL or bare video ID string.
 * Supports youtube.com, www.youtube.com, m.youtube.com, youtube-nocookie.com,
 * youtu.be, /shorts/, /embed/, /live/, /v/, ?v=, and bare 11-char IDs.
 */
export function extractYoutubeVideoId(input: string): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (YOUTUBE_VIDEO_ID_RE.test(trimmed)) {
    return trimmed;
  }

  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return null;
    }

    const host = u.hostname.toLowerCase();
    if (!YOUTUBE_ALLOWED_HOSTS.has(host)) {
      return null;
    }

    let candidate: string | null = null;
    if (host === "youtu.be") {
      candidate = u.pathname.replace(/^\/+/, "").split("/")[0] || null;
    } else if (u.searchParams.has("v")) {
      candidate = u.searchParams.get("v");
    } else {
      const pathMatch = u.pathname.match(
        /^\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})(?:\/|$)/
      );
      if (pathMatch) {
        candidate = pathMatch[1];
      }
    }

    if (candidate && YOUTUBE_VIDEO_ID_RE.test(candidate)) {
      return candidate;
    }
  } catch {
    return null;
  }

  return null;
}

export function buildYoutubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

export interface YoutubeCaptionTrackMeta {
  languageCode?: string | null;
  kind?: string | null;
  vssId?: string | null;
}

export interface YoutubeAudioTrackMeta {
  captionTrackIndices?: number[] | null;
}

export const DEFAULT_YOUTUBE_PREFERRED_LANGS = [
  "en",
  "en-in",
  "en-us",
  "en-gb",
  "hi",
] as const;

function normalizeLangTag(lang: string | null | undefined): string {
  return typeof lang === "string" ? lang.trim().toLowerCase() : "";
}

function findTrackByLangPreference(
  tracks: YoutubeCaptionTrackMeta[],
  preferredLangs: readonly string[],
  requireNonAsr: boolean
): YoutubeCaptionTrackMeta | undefined {
  const candidates = tracks.filter((t) => {
    const code = normalizeLangTag(t.languageCode);
    if (!code) return false;
    return !requireNonAsr || normalizeLangTag(t.kind) !== "asr";
  });

  for (const rawPref of preferredLangs) {
    const pref = normalizeLangTag(rawPref);
    if (!pref) continue;
    const exact = candidates.find(
      (t) => normalizeLangTag(t.languageCode) === pref
    );
    if (exact) return exact;
    if (!pref.includes("-")) {
      const prefix = candidates.find((t) =>
        normalizeLangTag(t.languageCode).startsWith(`${pref}-`)
      );
      if (prefix) return prefix;
    }
  }
  return undefined;
}

function matchesPreferredLang(
  languageCode: string | null | undefined,
  preferredLangs: readonly string[]
): boolean {
  return Boolean(
    findTrackByLangPreference([{ languageCode }], preferredLangs, false)
  );
}

/**
 * Select the best YouTube caption language from InnerTube metadata instead of
 * blindly picking `captionTracks[0]` (which YouTube often sorts alphabetically,
 * e.g. `ar` before `en`).
 */
export function pickPreferredCaptionLang(params: {
  captionTracks?: YoutubeCaptionTrackMeta[] | null;
  audioTracks?: YoutubeAudioTrackMeta[] | null;
  defaultAudioTrackIndex?: number | null;
  preferredLangs?: readonly string[];
}): string | null {
  const tracks = Array.isArray(params.captionTracks) ? params.captionTracks : [];
  if (tracks.length === 0) return null;

  const preferredLangs =
    params.preferredLangs && params.preferredLangs.length > 0
      ? params.preferredLangs
      : DEFAULT_YOUTUBE_PREFERRED_LANGS;

  // 1. Prefer human-authored (non-ASR) captions in a preferred language.
  const manualPreferred = findTrackByLangPreference(tracks, preferredLangs, true);
  if (manualPreferred?.languageCode) {
    return manualPreferred.languageCode;
  }

  // 2. Respect the video's primary audio track caption when it's in a preferred language.
  const audioTracks = Array.isArray(params.audioTracks) ? params.audioTracks : [];
  const rawAudioIdx = params.defaultAudioTrackIndex;
  const audioIdx =
    typeof rawAudioIdx === "number" &&
    Number.isInteger(rawAudioIdx) &&
    rawAudioIdx >= 0 &&
    rawAudioIdx < audioTracks.length
      ? rawAudioIdx
      : 0;
  const primaryTrackIdx = audioTracks[audioIdx]?.captionTrackIndices?.[0];
  const defaultTrack =
    typeof primaryTrackIdx === "number" &&
    primaryTrackIdx >= 0 &&
    primaryTrackIdx < tracks.length
      ? tracks[primaryTrackIdx]
      : undefined;

  if (
    defaultTrack?.languageCode &&
    matchesPreferredLang(defaultTrack.languageCode, preferredLangs)
  ) {
    return defaultTrack.languageCode;
  }

  // 3. Otherwise pick the highest-priority preferred language track (including ASR).
  const anyPreferred = findTrackByLangPreference(tracks, preferredLangs, false);
  if (anyPreferred?.languageCode) {
    return anyPreferred.languageCode;
  }

  // 4. Fall back to the video's primary track over alphabetical captionTracks[0].
  if (defaultTrack?.languageCode) {
    return defaultTrack.languageCode;
  }

  return tracks[0]?.languageCode?.trim() || null;
}

/**
 * Format seconds as `m:ss` or `h:mm:ss` for durations >= 1 hour.
 */
export function formatTimestamp(totalSeconds: number): string {
  const clamped =
    Number.isFinite(totalSeconds) && totalSeconds > 0
      ? Math.floor(totalSeconds)
      : 0;
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Parse timestamps in `mm:ss`, `m:ss`, `h:mm:ss`, or `[mm:ss]` / `[h:mm:ss]` format.
 */
export function parseTimestampToSeconds(raw: string): number | null {
  if (typeof raw !== "string") return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;

  if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return null;

  const hmsMatch = cleaned.match(/^(\d+):([0-5]\d):([0-5]\d)$/);
  if (hmsMatch) {
    const hours = Number(hmsMatch[1]);
    const minutes = Number(hmsMatch[2]);
    const seconds = Number(hmsMatch[3]);
    return hours * 3600 + minutes * 60 + seconds;
  }

  const msMatch = cleaned.match(/^(\d+):([0-5]\d)$/);
  if (msMatch) {
    const minutes = Number(msMatch[1]);
    const seconds = Number(msMatch[2]);
    return minutes * 60 + seconds;
  }

  return null;
}

function sanitizeRange(range: VideoWatchRange): VideoWatchRange | null {
  if (!Array.isArray(range) || range.length < 2) return null;
  const rawStart = range[0];
  const rawEnd = range[1];
  if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return null;

  const start = Math.max(0, rawStart);
  const end = Math.max(0, rawEnd);
  if (end <= start) return null;

  return [start, end];
}

function coalesceSortedRanges(
  ranges: VideoWatchRange[],
  maxGapSec: number
): VideoWatchRange[] {
  if (ranges.length === 0) return [];
  const gap = Number.isFinite(maxGapSec) && maxGapSec >= 0 ? maxGapSec : 0;

  const sorted = ranges
    .map((r): VideoWatchRange => [r[0], r[1]])
    .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

  const merged: VideoWatchRange[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const [nextStart, nextEnd] = sorted[i];
    const curr = merged[merged.length - 1];
    if (nextStart <= curr[1] + gap) {
      curr[1] = Math.max(curr[1], nextEnd);
    } else {
      merged.push([nextStart, nextEnd]);
    }
  }
  return merged;
}

/**
 * Merge a newly observed playback segment into existing watched intervals.
 * - Clamps negative values to 0.
 * - Skips invalid/empty ranges (`end <= start`).
 * - Rejects `newRange` if its span exceeds `maxSegmentSpanSec` so scrubbing
 *   ahead never falsely inflates watched ranges.
 * - Sorts and merges overlapping or nearly-adjacent intervals (`nextStart <= currEnd + maxGapSec`).
 */
export function mergeWatchedIntervals(
  existing: VideoWatchRange[],
  newRange: VideoWatchRange,
  maxGapSec = 2,
  maxSegmentSpanSec = 15
): VideoWatchRange[] {
  const cleanExisting: VideoWatchRange[] = [];
  if (Array.isArray(existing)) {
    for (const item of existing) {
      const sanitized = sanitizeRange(item);
      if (sanitized) cleanExisting.push(sanitized);
    }
  }

  const sanitizedNew = sanitizeRange(newRange);
  if (sanitizedNew) {
    const span = sanitizedNew[1] - sanitizedNew[0];
    const maxSpan =
      Number.isFinite(maxSegmentSpanSec) && maxSegmentSpanSec >= 0
        ? maxSegmentSpanSec
        : Infinity;
    if (span <= maxSpan) {
      cleanExisting.push(sanitizedNew);
    }
  }

  return coalesceSortedRanges(cleanExisting, maxGapSec);
}

/**
 * Compute unique watched seconds across intervals, clamping to `durationSec` if > 0.
 */
export function computeWatchedSeconds(
  ranges: VideoWatchRange[],
  durationSec?: number
): number {
  if (!Array.isArray(ranges) || ranges.length === 0) return 0;

  const hasDuration =
    durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0;

  const sanitized: VideoWatchRange[] = [];
  for (const item of ranges) {
    const clean = sanitizeRange(item);
    if (!clean) continue;
    const start = hasDuration ? Math.min(clean[0], durationSec) : clean[0];
    const end = hasDuration ? Math.min(clean[1], durationSec) : clean[1];
    if (end > start) {
      sanitized.push([start, end]);
    }
  }

  // Merge strictly overlapping ranges (gap = 0) so overlapping spans are never double-counted.
  const disjoint = coalesceSortedRanges(sanitized, 0);
  let total = 0;
  for (const [start, end] of disjoint) {
    total += end - start;
  }

  if (hasDuration) {
    total = Math.min(total, durationSec);
  }

  return Math.round(total * 1000) / 1000;
}

/**
 * Compute watch completion percentage (0..100 rounded cleanly).
 */
export function computeWatchPercent(
  watchedSeconds: number,
  durationSec: number
): number {
  if (
    !Number.isFinite(durationSec) ||
    durationSec <= 0 ||
    !Number.isFinite(watchedSeconds) ||
    watchedSeconds <= 0
  ) {
    return 0;
  }
  const pct = Math.round((watchedSeconds / durationSec) * 100);
  return Math.min(100, Math.max(0, pct));
}
