"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Bookmark,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  VideoOff,
  X,
} from "lucide-react";
import type { ChunkStatus } from "@/lib/types";
import type {
  MediaAsset,
  VideoBookmark,
  VideoWatchRange,
  VideoWatchState,
} from "@/types/study-studio-v5";
import {
  buildYoutubeWatchUrl,
  computeWatchPercent,
  computeWatchedSeconds,
  extractYoutubeVideoId,
  formatTimestamp,
  mergeWatchedIntervals,
  parseTimestampToSeconds,
} from "@/lib/youtube";

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getPlaybackRate: () => number;
  setPlaybackRate: (suggestedRate: number) => void;
  getIframe?: () => HTMLIFrameElement | null;
  destroy: () => void;
}

interface YTReadyEvent {
  target: YTPlayerInstance;
}

interface YTStateChangeEvent {
  target: YTPlayerInstance;
  data: number;
}

interface YTErrorEvent {
  target: YTPlayerInstance;
  data: number;
}

interface YTNamespace {
  Player: new (
    element: HTMLElement | string,
    options: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: YTReadyEvent) => void;
        onStateChange?: (event: YTStateChangeEvent) => void;
        onError?: (event: YTErrorEvent) => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState?: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const YT_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
const POLL_INTERVAL_MS = 2000;
const FLUSH_INTERVAL_MS = 5000;
const MAX_CONTINUOUS_DELTA_SEC = 5;

let ytIframeApiPromise: Promise<YTNamespace> | null = null;

function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("YouTube player requires a browser environment."));
  }
  if (window.YT && typeof window.YT.Player === "function") {
    return Promise.resolve(window.YT);
  }
  if (ytIframeApiPromise) {
    return ytIframeApiPromise;
  }

  ytIframeApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        ytIframeApiPromise = null;
        reject(new Error("Timed out loading YouTube player."));
      }
    }, 12000);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      try {
        prevReady?.();
      } catch {
        // Ignore third-party callback failures
      }
      if (!settled && window.YT && typeof window.YT.Player === "function") {
        settled = true;
        window.clearTimeout(timeoutId);
        resolve(window.YT);
      }
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existingScript) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeoutId);
          ytIframeApiPromise = null;
          reject(new Error("Could not load YouTube IFrame API (offline or blocked)."));
        }
      };
      document.head.appendChild(script);
    } else if (window.YT && typeof window.YT.Player === "function") {
      settled = true;
      window.clearTimeout(timeoutId);
      resolve(window.YT);
    }
  });

  return ytIframeApiPromise;
}

function describeYouTubeError(code: number): string {
  switch (code) {
    case 2:
      return "Invalid YouTube video ID or URL parameter.";
    case 5:
      return "This video cannot be played in the embedded HTML5 player.";
    case 100:
      return "This video is unavailable or has been removed.";
    case 101:
    case 150:
      return "Embedding is disabled by the video owner on YouTube.";
    default:
      return "YouTube player encountered an error loading this lecture.";
  }
}

function safeGetCurrentTime(player: YTPlayerInstance | null): number {
  if (!player) return 0;
  try {
    const t = player.getCurrentTime();
    return Number.isFinite(t) && t >= 0 ? t : 0;
  } catch {
    return 0;
  }
}

function safeGetDuration(player: YTPlayerInstance | null): number {
  if (!player) return 0;
  try {
    const d = player.getDuration();
    return Number.isFinite(d) && d > 0 ? d : 0;
  } catch {
    return 0;
  }
}

export interface YouTubeStudyPlayerProps {
  materialId: string;
  materialTitle: string;
  videoUrl: string;
  initialWatchState?: VideoWatchState | null;
  initialBookmarks?: VideoBookmark[];
  activeChunkId?: string | null;
  seekRequest?: { seconds: number; nonce: number } | null;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onTimeTick?: (currentSec: number, durationSec: number) => void;
  onWatchStateUpdated?: (next: VideoWatchState) => void;
  onChunkStatusUpdated?: (chunkId: string, status: ChunkStatus) => void;
  onBookmarksUpdated?: (materialId: string, next: VideoBookmark[]) => void;
  onFrameCaptured?: (asset: MediaAsset) => void;
}

export function YouTubeStudyPlayer(props: YouTubeStudyPlayerProps) {
  return <YouTubeStudyPlayerInner key={props.materialId} {...props} />;
}

function YouTubeStudyPlayerInner({
  materialId,
  materialTitle,
  videoUrl,
  initialWatchState,
  initialBookmarks,
  activeChunkId,
  seekRequest,
  collapsed,
  onToggleCollapse,
  onTimeTick,
  onWatchStateUpdated,
  onChunkStatusUpdated,
  onBookmarksUpdated,
  onFrameCaptured,
}: YouTubeStudyPlayerProps) {
  const playerMountRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const bookmarkButtonRef = useRef<HTMLButtonElement>(null);
  const bookmarkLabelInputRef = useRef<HTMLInputElement>(null);

  const playerRef = useRef<YTPlayerInstance | null>(null);
  const playerReadyRef = useRef(false);
  const isPlayingRef = useRef(false);
  const mountedRef = useRef(true);
  const hasActivityRef = useRef(false);
  const anchorTimeRef = useRef<number | null>(null);
  const pendingSegmentRef = useRef<VideoWatchRange | null>(null);
  const lastKnownPosRef = useRef<number>(
    initialWatchState?.last_position_sec ?? 0
  );
  const durationRef = useRef<number>(initialWatchState?.duration_sec ?? 0);
  const playbackRateRef = useRef<number>(
    initialWatchState?.playback_rate ?? 1
  );
  const activeChunkIdRef = useRef<string | null | undefined>(activeChunkId);
  const onTimeTickRef = useRef(onTimeTick);
  const onWatchStateUpdatedRef = useRef(onWatchStateUpdated);
  const onChunkStatusUpdatedRef = useRef(onChunkStatusUpdated);
  const lastSeekNonceRef = useRef<number | null>(null);
  const pendingSeekSecRef = useRef<number | null>(null);

  const bookmarkPanelId = useId();
  const timestampInputId = useId();
  const labelInputId = useId();
  const noteInputId = useId();

  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const isCollapsed = collapsed ?? internalCollapsed;

  const [watchState, setWatchState] = useState<VideoWatchState | null>(
    initialWatchState ?? null
  );
  const watchStateRef = useRef<VideoWatchState | null>(
    initialWatchState ?? null
  );
  const [bookmarks, setBookmarks] = useState<VideoBookmark[]>(
    initialBookmarks ?? []
  );

  const [currentTime, setCurrentTime] = useState<number>(
    initialWatchState?.last_position_sec ?? 0
  );
  const [duration, setDuration] = useState<number>(
    initialWatchState?.duration_sec ?? 0
  );
  const [playbackRate, setPlaybackRate] = useState<number>(
    initialWatchState?.playback_rate ?? 1
  );
  const [resumedFromSec, setResumedFromSec] = useState<number | null>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [playerLoading, setPlayerLoading] = useState<boolean>(
    Boolean(
      extractYoutubeVideoId(videoUrl) ||
        initialWatchState?.video_id ||
        initialWatchState?.video_url
    )
  );
  const [retryToken, setRetryToken] = useState(0);

  const [trackedInitialWatch, setTrackedInitialWatch] =
    useState(initialWatchState);
  if (initialWatchState !== trackedInitialWatch) {
    setTrackedInitialWatch(initialWatchState);
    if (initialWatchState && !watchState) {
      setWatchState(initialWatchState);
      setCurrentTime(initialWatchState.last_position_sec);
      setDuration(initialWatchState.duration_sec);
      setPlaybackRate(initialWatchState.playback_rate);
    }
  }

  const [trackedInitialBookmarks, setTrackedInitialBookmarks] =
    useState(initialBookmarks);
  if (initialBookmarks !== trackedInitialBookmarks) {
    setTrackedInitialBookmarks(initialBookmarks);
    if (initialBookmarks !== undefined) {
      setBookmarks(initialBookmarks);
    }
  }

  const [bookmarkFormOpen, setBookmarkFormOpen] = useState(false);
  const [capturingFrame, setCapturingFrame] = useState(false);
  const [bmTimestampInput, setBmTimestampInput] = useState("0:00");
  const [bmLabelInput, setBmLabelInput] = useState("");
  const [bmNoteInput, setBmNoteInput] = useState("");
  const [bmError, setBmError] = useState<string | null>(null);
  const [savingBookmark, setSavingBookmark] = useState(false);
  const [deletingBookmarkId, setDeletingBookmarkId] = useState<string | null>(
    null
  );
  const [liveStatus, setLiveStatus] = useState("");

  useEffect(() => {
    activeChunkIdRef.current = activeChunkId;
  }, [activeChunkId]);

  useEffect(() => {
    onTimeTickRef.current = onTimeTick;
  }, [onTimeTick]);

  useEffect(() => {
    onWatchStateUpdatedRef.current = onWatchStateUpdated;
  }, [onWatchStateUpdated]);

  useEffect(() => {
    onChunkStatusUpdatedRef.current = onChunkStatusUpdated;
  }, [onChunkStatusUpdated]);

  useEffect(() => {
    watchStateRef.current = watchState;
    if (!hasActivityRef.current && watchState) {
      lastKnownPosRef.current = watchState.last_position_sec;
      durationRef.current = watchState.duration_sec;
      playbackRateRef.current = watchState.playback_rate;
    }
  }, [watchState]);

  const videoId = useMemo(() => {
    return (
      extractYoutubeVideoId(videoUrl) ||
      extractYoutubeVideoId(watchState?.video_id ?? "") ||
      extractYoutubeVideoId(watchState?.video_url ?? "") ||
      null
    );
  }, [videoUrl, watchState?.video_id, watchState?.video_url]);

  const externalWatchUrl = useMemo(() => {
    if (videoId) return buildYoutubeWatchUrl(videoId);
    return videoUrl || watchState?.video_url || "https://www.youtube.com";
  }, [videoId, videoUrl, watchState?.video_url]);

  // Hydrate from API if initialWatchState was not supplied by parent
  useEffect(() => {
    if (initialWatchState !== undefined) return;
    let cancelled = false;
    fetch(`/api/materials/${encodeURIComponent(materialId)}/video-progress`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            watchState?: VideoWatchState;
            bookmarks?: VideoBookmark[];
          } | null
        ) => {
          if (cancelled || !data) return;
          if (data.watchState) {
            setWatchState(data.watchState);
            watchStateRef.current = data.watchState;
            setCurrentTime(data.watchState.last_position_sec);
            setDuration(data.watchState.duration_sec);
            setPlaybackRate(data.watchState.playback_rate);
            lastKnownPosRef.current = data.watchState.last_position_sec;
            durationRef.current = data.watchState.duration_sec;
            playbackRateRef.current = data.watchState.playback_rate;
          }
          if (Array.isArray(data.bookmarks)) {
            setBookmarks(data.bookmarks);
          }
        }
      )
      .catch(() => {
        // Silent fallback when offline
      });
    return () => {
      cancelled = true;
    };
  }, [materialId, initialWatchState]);

  const applyLocalSegmentOptimistic = useCallback(
    (seg: VideoWatchRange, pos: number, dur: number) => {
      setWatchState((prev) => {
        const effectiveDur = dur > 0 ? dur : prev?.duration_sec ?? 0;
        const baseRanges = prev?.watched_ranges ?? [];
        const merged = mergeWatchedIntervals(baseRanges, seg);
        const watchedSec = computeWatchedSeconds(
          merged,
          effectiveDur > 0 ? effectiveDur : undefined
        );
        const watchPct = computeWatchPercent(watchedSec, effectiveDur);
        const next: VideoWatchState = prev
          ? {
              ...prev,
              duration_sec: effectiveDur,
              last_position_sec: pos,
              max_position_sec: Math.max(prev.max_position_sec, pos),
              watched_ranges: merged,
              watched_seconds: watchedSec,
              watch_percent: watchPct,
              completed: prev.completed || watchPct >= 90,
              playback_rate: playbackRateRef.current,
              updated_at: new Date().toISOString(),
            }
          : {
              material_id: materialId,
              subject_id: "",
              video_id: videoId ?? "",
              video_url: externalWatchUrl,
              duration_sec: effectiveDur,
              last_position_sec: pos,
              max_position_sec: pos,
              watched_ranges: merged,
              watched_seconds: watchedSec,
              watch_percent: watchPct,
              completed: watchPct >= 90,
              playback_rate: playbackRateRef.current,
              last_watched_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
        watchStateRef.current = next;
        return next;
      });
    },
    [materialId, videoId, externalWatchUrl]
  );

  const flushProgress = useCallback(
    async (options?: {
      completed?: boolean;
      keepalive?: boolean;
      overridePositionSec?: number;
      force?: boolean;
    }) => {
      const segToSend = pendingSegmentRef.current;
      pendingSegmentRef.current = null;

      if (
        !options?.force &&
        !hasActivityRef.current &&
        !segToSend &&
        options?.completed !== true
      ) {
        return;
      }

      const pos =
        options?.overridePositionSec !== undefined
          ? Math.max(0, options.overridePositionSec)
          : Math.max(0, lastKnownPosRef.current);
      const dur = durationRef.current;

      const payload: {
        durationSec?: number;
        lastPositionSec: number;
        watchedSegment?: VideoWatchRange | null;
        playbackRate: number;
        completed?: boolean;
        activeChunkId?: string | null;
      } = {
        lastPositionSec: pos,
        playbackRate: playbackRateRef.current,
        activeChunkId: activeChunkIdRef.current ?? null,
      };
      if (dur > 0) {
        payload.durationSec = dur;
      }
      if (segToSend) {
        payload.watchedSegment = segToSend;
      }
      if (options?.completed === true) {
        payload.completed = true;
      }

      try {
        const res = await fetch(
          `/api/materials/${encodeURIComponent(materialId)}/video-progress`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            keepalive: options?.keepalive ?? true,
          }
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          watchState?: VideoWatchState;
          updatedChunk?: { id: string; status: ChunkStatus };
        };

        if (mountedRef.current && data.watchState) {
          let mergedState = data.watchState;
          if (pendingSegmentRef.current) {
            const extraRanges = mergeWatchedIntervals(
              data.watchState.watched_ranges,
              pendingSegmentRef.current
            );
            const effDur =
              data.watchState.duration_sec > 0
                ? data.watchState.duration_sec
                : durationRef.current;
            const watchedSec = computeWatchedSeconds(
              extraRanges,
              effDur > 0 ? effDur : undefined
            );
            mergedState = {
              ...data.watchState,
              watched_ranges: extraRanges,
              watched_seconds: watchedSec,
              watch_percent: computeWatchPercent(watchedSec, effDur),
            };
          }
          setWatchState(mergedState);
          watchStateRef.current = mergedState;
          onWatchStateUpdatedRef.current?.(mergedState);
        }

        if (data.updatedChunk) {
          onChunkStatusUpdatedRef.current?.(
            data.updatedChunk.id,
            data.updatedChunk.status
          );
        }
      } catch {
        // Restore unsent segment if request failed due to transient error
        if (segToSend && !pendingSegmentRef.current) {
          pendingSegmentRef.current = segToSend;
        }
      }
    },
    [materialId]
  );

  const samplePlaybackTick = useCallback(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;

    const curr = safeGetCurrentTime(player);
    const dur = safeGetDuration(player);
    if (dur > 0 && dur !== durationRef.current) {
      durationRef.current = dur;
      setDuration(dur);
    }

    setCurrentTime(curr);
    lastKnownPosRef.current = curr;
    onTimeTickRef.current?.(curr, dur > 0 ? dur : durationRef.current);

    const prev = anchorTimeRef.current;
    if (prev !== null) {
      const delta = curr - prev;
      if (delta > 0.1 && delta <= MAX_CONTINUOUS_DELTA_SEC) {
        hasActivityRef.current = true;
        const existingPending = pendingSegmentRef.current;
        if (
          existingPending &&
          prev <= existingPending[1] + 2 &&
          curr - existingPending[0] <= 14
        ) {
          pendingSegmentRef.current = [existingPending[0], curr];
        } else {
          if (existingPending) {
            void flushProgress({ keepalive: false });
          }
          pendingSegmentRef.current = [prev, curr];
        }
        applyLocalSegmentOptimistic(
          [prev, curr],
          curr,
          dur > 0 ? dur : durationRef.current
        );
      } else if (delta > MAX_CONTINUOUS_DELTA_SEC || delta < -0.5) {
        // User scrubbed or jumped: flush prior continuous segment and reset anchor cleanly.
        if (pendingSegmentRef.current) {
          void flushProgress({ keepalive: false });
        }
        hasActivityRef.current = true;
      }
    }

    anchorTimeRef.current = curr;
  }, [applyLocalSegmentOptimistic, flushProgress]);

  const seekToSeconds = useCallback(
    (seconds: number, options?: { announce?: boolean; isRestart?: boolean }) => {
      const dur = durationRef.current;
      const target =
        dur > 0 ? Math.min(dur, Math.max(0, seconds)) : Math.max(0, seconds);

      if (pendingSegmentRef.current) {
        void flushProgress({ keepalive: false });
      }

      anchorTimeRef.current = target;
      lastKnownPosRef.current = target;
      hasActivityRef.current = true;
      setCurrentTime(target);

      if (options?.isRestart) {
        setResumedFromSec(null);
      }

      if (playerRef.current && playerReadyRef.current) {
        playerRef.current.seekTo(target, true);
      } else {
        pendingSeekSecRef.current = target;
      }

      if (options?.isRestart) {
        void flushProgress({
          force: true,
          overridePositionSec: 0,
          keepalive: false,
        });
        setLiveStatus("Restarted lecture from 0:00.");
      } else if (options?.announce !== false) {
        setLiveStatus(`Seeked to ${formatTimestamp(target)}.`);
      }
    },
    [flushProgress]
  );

  // Respond to external seekRequest prop
  useEffect(() => {
    if (!seekRequest) return;
    if (lastSeekNonceRef.current === seekRequest.nonce) return;
    lastSeekNonceRef.current = seekRequest.nonce;
    seekToSeconds(seekRequest.seconds, { announce: true });
  }, [seekRequest, seekToSeconds]);

  // Initialize YouTube IFrame Player API
  useEffect(() => {
    mountedRef.current = true;
    const mountEl = playerMountRef.current;
    if (!mountEl || !videoId) {
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;
    let flushTimer: number | null = null;
    let localPlayer: YTPlayerInstance | null = null;

    const clearTimers = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (flushTimer !== null) {
        window.clearInterval(flushTimer);
        flushTimer = null;
      }
    };

    playerReadyRef.current = false;
    isPlayingRef.current = false;

    const startPolling = () => {
      clearTimers();
      pollTimer = window.setInterval(() => {
        if (isPlayingRef.current) {
          samplePlaybackTick();
        }
      }, POLL_INTERVAL_MS);
      flushTimer = window.setInterval(() => {
        if (isPlayingRef.current) {
          void flushProgress({ keepalive: false });
        }
      }, FLUSH_INTERVAL_MS);
    };

    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled || !playerMountRef.current) return;

        const host = document.createElement("div");
        host.className = "h-full w-full";
        playerMountRef.current.innerHTML = "";
        playerMountRef.current.appendChild(host);

        const initialPos = watchStateRef.current?.last_position_sec ?? 0;
        const initialDur = watchStateRef.current?.duration_sec ?? 0;
        const shouldResumeOnStart =
          initialPos > 1 && (initialDur <= 0 || initialPos < initialDur - 3);

        localPlayer = new YT.Player(host, {
          videoId,
          width: "100%",
          height: "100%",
          playerVars: {
            autoplay: 0,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            ...(shouldResumeOnStart ? { start: Math.floor(initialPos) } : {}),
          },
          events: {
            onReady: (event) => {
              if (cancelled) return;
              playerRef.current = event.target;
              playerReadyRef.current = true;
              setPlayerLoading(false);

              const iframe = event.target.getIframe?.();
              if (iframe) {
                iframe.setAttribute(
                  "title",
                  `YouTube lecture player: ${materialTitle}`
                );
              }

              const dur = safeGetDuration(event.target);
              if (dur > 0) {
                durationRef.current = dur;
                setDuration(dur);
              }

              const savedRate = watchStateRef.current?.playback_rate ?? 1;
              if (savedRate && savedRate !== 1) {
                try {
                  event.target.setPlaybackRate(savedRate);
                } catch {
                  // Ignore unsupported playback rate error
                }
              }

              if (pendingSeekSecRef.current !== null) {
                const target = pendingSeekSecRef.current;
                pendingSeekSecRef.current = null;
                event.target.seekTo(target, true);
                anchorTimeRef.current = target;
                lastKnownPosRef.current = target;
                setCurrentTime(target);
                return;
              }

              const resumePos = watchStateRef.current?.last_position_sec ?? 0;
              if (resumePos > 1 && (dur <= 0 || resumePos < dur - 3)) {
                setResumedFromSec(resumePos);
                setCurrentTime(resumePos);
                anchorTimeRef.current = resumePos;
                lastKnownPosRef.current = resumePos;
                const playerPos = safeGetCurrentTime(event.target);
                if (Math.abs(playerPos - resumePos) > 2) {
                  event.target.seekTo(resumePos, true);
                }
              }
            },
            onStateChange: (event) => {
              if (cancelled) return;
              const state = event.data;

              if (state === YT_STATE.PLAYING) {
                isPlayingRef.current = true;
                hasActivityRef.current = true;
                const curr = safeGetCurrentTime(event.target);
                const dur = safeGetDuration(event.target);
                if (dur > 0) {
                  durationRef.current = dur;
                  setDuration(dur);
                }
                anchorTimeRef.current = curr;
                lastKnownPosRef.current = curr;
                setCurrentTime(curr);
                startPolling();
              } else if (state === YT_STATE.PAUSED) {
                if (isPlayingRef.current) {
                  samplePlaybackTick();
                }
                isPlayingRef.current = false;
                clearTimers();
                void flushProgress({ keepalive: true });
              } else if (state === YT_STATE.ENDED) {
                if (isPlayingRef.current) {
                  samplePlaybackTick();
                }
                isPlayingRef.current = false;
                clearTimers();
                const dur = safeGetDuration(event.target) || durationRef.current;
                if (dur > 0) {
                  durationRef.current = dur;
                  setDuration(dur);
                  setCurrentTime(dur);
                  lastKnownPosRef.current = dur;
                }
                void flushProgress({
                  completed: true,
                  keepalive: true,
                  overridePositionSec: dur > 0 ? dur : lastKnownPosRef.current,
                });
              } else if (state === YT_STATE.BUFFERING) {
                const curr = safeGetCurrentTime(event.target);
                if (anchorTimeRef.current !== null) {
                  const delta = Math.abs(curr - anchorTimeRef.current);
                  if (delta > MAX_CONTINUOUS_DELTA_SEC) {
                    if (pendingSegmentRef.current) {
                      void flushProgress({ keepalive: false });
                    }
                    anchorTimeRef.current = curr;
                  }
                }
              }
            },
            onError: (event) => {
              if (cancelled) return;
              isPlayingRef.current = false;
              clearTimers();
              setPlayerLoading(false);
              setPlayerError(describeYouTubeError(event.data));
            },
          },
        });
        playerRef.current = localPlayer;
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPlayerLoading(false);
        setPlayerError(
          err instanceof Error
            ? err.message
            : "Could not initialize YouTube player."
        );
      });

    const handleVisibilityOrHide = () => {
      if (
        document.visibilityState === "hidden" ||
        !isPlayingRef.current
      ) {
        if (isPlayingRef.current) {
          samplePlaybackTick();
        }
        void flushProgress({ keepalive: true });
      }
    };

    const handlePageHide = () => {
      if (isPlayingRef.current) {
        samplePlaybackTick();
      }
      void flushProgress({ keepalive: true });
    };

    document.addEventListener("visibilitychange", handleVisibilityOrHide);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      cancelled = true;
      mountedRef.current = false;
      document.removeEventListener("visibilitychange", handleVisibilityOrHide);
      window.removeEventListener("pagehide", handlePageHide);

      if (isPlayingRef.current) {
        samplePlaybackTick();
      }
      isPlayingRef.current = false;
      clearTimers();
      void flushProgress({ keepalive: true });

      try {
        localPlayer?.destroy();
      } catch {
        // Ignore cleanup errors from detached iframe
      }
      if (playerRef.current === localPlayer) {
        playerRef.current = null;
      }
      playerReadyRef.current = false;
      if (mountEl) {
        mountEl.innerHTML = "";
      }
    };
  }, [
    materialId,
    materialTitle,
    videoId,
    retryToken,
    flushProgress,
    samplePlaybackTick,
  ]);

  function handleToggleCollapse() {
    if (!isCollapsed && isPlayingRef.current && playerRef.current) {
      try {
        playerRef.current.pauseVideo();
      } catch {
        // Ignore
      }
    }
    if (onToggleCollapse) {
      onToggleCollapse();
    } else {
      setInternalCollapsed((prev) => !prev);
    }
  }

  function handleSpeedChange(rate: number) {
    setPlaybackRate(rate);
    playbackRateRef.current = rate;
    hasActivityRef.current = true;
    if (playerRef.current && playerReadyRef.current) {
      try {
        playerRef.current.setPlaybackRate(rate);
      } catch {
        // Ignore
      }
    }
    void flushProgress({ force: true, keepalive: false });
    setLiveStatus(`Playback speed set to ${rate}x.`);
  }

  function handleTrackClick(e: React.MouseEvent<HTMLDivElement>) {
    const el = trackRef.current;
    const effDuration = duration > 0 ? duration : watchState?.duration_sec ?? 0;
    if (!el || effDuration <= 0) return;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    seekToSeconds(ratio * effDuration);
  }

  function handleTrackKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const effDuration = duration > 0 ? duration : watchState?.duration_sec ?? 0;
    if (effDuration <= 0) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      seekToSeconds(currentTime + 5);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekToSeconds(currentTime - 5);
    } else if (e.key === "Home") {
      e.preventDefault();
      seekToSeconds(0);
    } else if (e.key === "End") {
      e.preventDefault();
      seekToSeconds(effDuration);
    }
  }

  function handleOpenBookmarkForm() {
    if (bookmarkFormOpen) {
      setBookmarkFormOpen(false);
      return;
    }
    const snapSec =
      playerRef.current && playerReadyRef.current
        ? safeGetCurrentTime(playerRef.current)
        : currentTime;
    setBmTimestampInput(formatTimestamp(snapSec));
    setBmLabelInput("");
    setBmNoteInput("");
    setBmError(null);
    setBookmarkFormOpen(true);
    window.setTimeout(() => {
      bookmarkLabelInputRef.current?.focus();
    }, 20);
  }

  function handleCloseBookmarkForm() {
    setBookmarkFormOpen(false);
    setBmError(null);
    bookmarkButtonRef.current?.focus();
  }

  async function handleCaptureFrame() {
    if (capturingFrame || !videoId) return;
    setCapturingFrame(true);
    setBmError(null);
    const snapSec =
      playerRef.current && playerReadyRef.current
        ? safeGetCurrentTime(playerRef.current)
        : currentTime;
    try {
      const res = await fetch(
        `/api/materials/${encodeURIComponent(materialId)}/capture-frame`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoId,
            timestampSec: snapSec,
            chunkId: activeChunkId ?? null,
            caption: `Video frame at ${formatTimestamp(snapSec)} — ${materialTitle}`,
          }),
        }
      );
      const data = (await res.json()) as {
        asset?: MediaAsset;
        error?: string;
      };
      if (!res.ok || !data.asset) {
        throw new Error(data.error || "Failed to capture video frame.");
      }
      setLiveStatus(`Captured frame at ${formatTimestamp(snapSec)} to Media Gallery.`);
      onFrameCaptured?.(data.asset);
    } catch (err) {
      setLiveStatus(
        err instanceof Error ? err.message : "Could not capture frame."
      );
    } finally {
      setCapturingFrame(false);
    }
  }

  async function handleSaveBookmark(e: React.FormEvent) {
    e.preventDefault();
    if (savingBookmark) return;

    const parsedSec = parseTimestampToSeconds(bmTimestampInput);
    if (parsedSec === null) {
      setBmError("Enter a valid timestamp such as 1:25 or 1:02:30.");
      setLiveStatus("Invalid bookmark timestamp.");
      return;
    }
    const trimmedLabel = bmLabelInput.trim();
    if (!trimmedLabel) {
      setBmError("Enter a short label for this bookmark.");
      bookmarkLabelInputRef.current?.focus();
      setLiveStatus("Bookmark label is required.");
      return;
    }

    setSavingBookmark(true);
    setBmError(null);

    try {
      const res = await fetch(
        `/api/materials/${encodeURIComponent(materialId)}/bookmarks`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chunkId: activeChunkId ?? null,
            timestampSec: parsedSec,
            label: trimmedLabel,
            noteMarkdown: bmNoteInput.trim(),
          }),
        }
      );
      const data = (await res.json()) as {
        bookmark?: VideoBookmark;
        error?: string;
      };
      if (!res.ok || !data.bookmark) {
        const msg = data.error || "Could not save bookmark.";
        setBmError(msg);
        setLiveStatus(msg);
        return;
      }

      const saved = data.bookmark;
      const nextList = [...bookmarks, saved].sort(
        (a, b) => a.timestamp_sec - b.timestamp_sec
      );
      setBookmarks(nextList);
      onBookmarksUpdated?.(materialId, nextList);
      setBookmarkFormOpen(false);
      setLiveStatus(
        `Saved bookmark "${saved.label}" at ${formatTimestamp(saved.timestamp_sec)}.`
      );
      bookmarkButtonRef.current?.focus();
    } catch {
      setBmError("Network error while saving bookmark.");
      setLiveStatus("Network error while saving bookmark.");
    } finally {
      setSavingBookmark(false);
    }
  }

  async function handleDeleteBookmark(bm: VideoBookmark) {
    if (deletingBookmarkId) return;
    setDeletingBookmarkId(bm.id);
    try {
      const res = await fetch(
        `/api/video-bookmarks/${encodeURIComponent(bm.id)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        const nextList = bookmarks.filter((item) => item.id !== bm.id);
        setBookmarks(nextList);
        onBookmarksUpdated?.(materialId, nextList);
        setLiveStatus(`Deleted bookmark "${bm.label}".`);
      } else {
        setLiveStatus("Could not delete bookmark.");
      }
    } catch {
      setLiveStatus("Network error while deleting bookmark.");
    } finally {
      setDeletingBookmarkId(null);
    }
  }

  const effectiveDuration =
    duration > 0 ? duration : watchState?.duration_sec ?? 0;
  const watchedRanges = watchState?.watched_ranges ?? [];
  const watchedSeconds =
    watchState?.watched_seconds ??
    computeWatchedSeconds(watchedRanges, effectiveDuration || undefined);
  const watchPercent =
    watchState?.watch_percent ??
    computeWatchPercent(watchedSeconds, effectiveDuration);
  const isCompleted = Boolean(watchState?.completed) || watchPercent >= 90;
  const markerPosSec =
    currentTime > 0 ? currentTime : watchState?.last_position_sec ?? 0;
  const markerLeftPct =
    effectiveDuration > 0
      ? Math.min(100, Math.max(0, (markerPosSec / effectiveDuration) * 100))
      : 0;

  return (
    <section
      aria-label={`YouTube lecture player: ${materialTitle}`}
      className="mb-5 overflow-hidden rounded-xl border border-[#e5dfd5] bg-white shadow-xs"
    >
      {/* Top Player Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#9a3412]/10 text-[#9a3412]">
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-[#1c1917]">
              {materialTitle}
            </p>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#57534e]">
              <span className="font-mono">
                {formatTimestamp(currentTime)} /{" "}
                {formatTimestamp(effectiveDuration)}
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.25 text-[10px] font-medium ${
                  isCompleted
                    ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                    : "border-[#e5dfd5] bg-white text-[#57534e]"
                }`}
              >
                {isCompleted && (
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                )}
                {watchPercent}% watched
              </span>
              {resumedFromSec !== null && resumedFromSec > 1 && (
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.25 text-[10px] font-medium text-amber-900">
                  Resumed from {formatTimestamp(resumedFromSec)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {(currentTime > 1 || (watchState?.last_position_sec ?? 0) > 1) && (
            <button
              type="button"
              onClick={() =>
                seekToSeconds(0, { announce: true, isRestart: true })
              }
              className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Restart 0:00
            </button>
          )}
          <a
            href={externalWatchUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] font-medium text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
          >
            YouTube
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <button
            type="button"
            onClick={handleToggleCollapse}
            aria-expanded={!isCollapsed}
            aria-label={
              isCollapsed ? "Expand video player" : "Collapse video player"
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
          >
            {isCollapsed ? (
              <>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                Expand
              </>
            ) : (
              <>
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                Collapse
              </>
            )}
          </button>
        </div>
      </div>

      {/* Collapsible Video Frame */}
      <div className={isCollapsed ? "hidden" : "block"}>
        {!videoId || playerError ? (
          <div className="flex flex-col items-center justify-center gap-2.5 bg-[#faf8f5] px-6 py-8 text-center">
            <VideoOff
              className="h-7 w-7 text-[#9a3412]"
              aria-hidden="true"
            />
            <div className="max-w-md space-y-1">
              <p className="text-sm font-semibold text-[#1c1917]">
                Embedded player unavailable
              </p>
              <p className="text-xs text-[#57534e]">
                {playerError ||
                  "Could not extract a valid YouTube video ID from this source URL."}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {videoId && (
                <button
                  type="button"
                  onClick={() => {
                    setPlayerError(null);
                    setPlayerLoading(true);
                    setRetryToken((n) => n + 1);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Retry Embed
                </button>
              )}
              <a
                href={externalWatchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
              >
                Watch on YouTube
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>
        ) : (
          <div
            title={`YouTube lecture player: ${materialTitle}`}
            className="relative aspect-video w-full bg-[#1c1917]"
          >
            <div ref={playerMountRef} className="h-full w-full" />
            {playerLoading && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#1c1917]/80 text-xs text-[#faf8f5]">
                <Loader2
                  className="mr-2 h-4 w-4 animate-spin"
                  aria-hidden="true"
                />
                Loading YouTube lecture…
              </div>
            )}
          </div>
        )}
      </div>

      {/* Custom Watched-Ranges Timeline Strip + Controls */}
      <div className="space-y-2.5 bg-[#faf8f5] px-3.5 py-3">
        {/* Bookmark Pin Row + Interactive Track */}
        <div className="relative pt-3">
          {/* Clickable Bookmark Pins above the track (siblings of slider for clean ARIA) */}
          {effectiveDuration > 0 && bookmarks.length > 0 && (
            <div className="pointer-events-none absolute inset-x-0 top-0 h-4">
              {bookmarks.map((bm) => {
                const leftPct = Math.min(
                  100,
                  Math.max(0, (bm.timestamp_sec / effectiveDuration) * 100)
                );
                return (
                  <button
                    key={bm.id}
                    type="button"
                    onClick={() => seekToSeconds(bm.timestamp_sec)}
                    style={{ left: `${leftPct}%` }}
                    aria-label={`Jump to bookmark ${bm.label} at ${formatTimestamp(bm.timestamp_sec)}`}
                    title={`${formatTimestamp(bm.timestamp_sec)} — ${bm.label}`}
                    className="pointer-events-auto absolute top-0 -translate-x-1/2 rounded-full border border-white bg-[#9a3412] p-0.5 text-white shadow-xs transition-transform hover:scale-125 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
                  >
                    <Bookmark className="h-2.5 w-2.5" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}

          {/* Click-to-seek slider track */}
          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="Video watched progress timeline"
            aria-valuemin={0}
            aria-valuemax={Math.max(0, Math.round(effectiveDuration))}
            aria-valuenow={Math.round(markerPosSec)}
            aria-valuetext={`${formatTimestamp(markerPosSec)} of ${formatTimestamp(effectiveDuration)}, ${watchPercent}% watched`}
            onClick={handleTrackClick}
            onKeyDown={handleTrackKeyDown}
            className="group relative flex h-5 cursor-pointer items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
          >
            <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]">
              {/* Watched intervals rendered in teal #0f766e */}
              {effectiveDuration > 0 &&
                watchedRanges.map(([start, end], idx) => {
                  const leftPct = Math.min(
                    100,
                    Math.max(0, (start / effectiveDuration) * 100)
                  );
                  const rightPct = Math.min(
                    100,
                    Math.max(leftPct, (end / effectiveDuration) * 100)
                  );
                  const widthPct = Math.max(0.5, rightPct - leftPct);
                  return (
                    <span
                      key={`${start}-${end}-${idx}`}
                      aria-hidden="true"
                      style={{
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        backgroundColor: "#0f766e",
                      }}
                      className="absolute inset-y-0 rounded-full"
                    />
                  );
                })}
            </div>

            {/* Playhead / last_position_sec marker */}
            {effectiveDuration > 0 && (
              <span
                aria-hidden="true"
                style={{ left: `${markerLeftPct}%` }}
                className="pointer-events-none absolute top-1/2 h-4 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-[#b45309] shadow-xs ring-1 ring-[#1c1917]/40 transition-transform group-hover:scale-110"
              />
            )}
          </div>
        </div>

        {/* Speed Selector & Bookmark Trigger Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-[#57534e]">
              Speed
            </span>
            <div
              role="group"
              aria-label="Playback speed"
              className="flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-1 py-0.5"
            >
              {PLAYBACK_SPEEDS.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => handleSpeedChange(rate)}
                  aria-pressed={playbackRate === rate}
                  className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                    playbackRate === rate
                      ? "bg-[#9a3412] text-white"
                      : "text-[#57534e] hover:bg-[#f3efe9]"
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>
            <span className="text-[11px] text-[#78716c]">
              {formatTimestamp(watchedSeconds)} unique watched
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {videoId && (
              <button
                type="button"
                onClick={handleCaptureFrame}
                disabled={capturingFrame}
                className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:opacity-50"
              >
                {capturingFrame ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0f766e]" aria-hidden="true" />
                ) : (
                  <Camera className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
                )}
                Capture Frame
              </button>
            )}
            <button
              ref={bookmarkButtonRef}
              type="button"
              onClick={handleOpenBookmarkForm}
              aria-expanded={bookmarkFormOpen}
              aria-controls={bookmarkPanelId}
              className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
            >
              <Plus className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              Bookmark {formatTimestamp(currentTime)}
            </button>
          </div>
        </div>

        {/* Inline Bookmark Creation Popover / Form */}
        {bookmarkFormOpen && (
          <form
            id={bookmarkPanelId}
            onSubmit={handleSaveBookmark}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                handleCloseBookmarkForm();
              }
            }}
            className="rounded-xl border border-[#d6cbbd] bg-white p-3 shadow-sm"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-[#1c1917]">
                Add Video Bookmark
              </span>
              <button
                type="button"
                onClick={handleCloseBookmarkForm}
                aria-label="Close bookmark form"
                className="rounded-md p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-[7.5rem_1fr]">
              <div>
                <label
                  htmlFor={timestampInputId}
                  className="mb-1 block text-[11px] font-medium text-[#57534e]"
                >
                  Timestamp
                </label>
                <input
                  id={timestampInputId}
                  type="text"
                  value={bmTimestampInput}
                  onChange={(e) => setBmTimestampInput(e.target.value)}
                  placeholder="0:00"
                  required
                  className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1.5 font-mono text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor={labelInputId}
                  className="mb-1 block text-[11px] font-medium text-[#57534e]"
                >
                  Label
                </label>
                <input
                  ref={bookmarkLabelInputRef}
                  id={labelInputId}
                  type="text"
                  value={bmLabelInput}
                  onChange={(e) => setBmLabelInput(e.target.value)}
                  placeholder="Key formula, theorem, or example"
                  required
                  className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-2.5">
              <label
                htmlFor={noteInputId}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Note (optional)
              </label>
              <textarea
                id={noteInputId}
                rows={2}
                value={bmNoteInput}
                onChange={(e) => setBmNoteInput(e.target.value)}
                placeholder="Add context or follow-up reminder…"
                className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none"
              />
            </div>

            {bmError && (
              <p className="mt-2 text-xs text-rose-700" role="alert">
                {bmError}
              </p>
            )}

            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCloseBookmarkForm}
                className="rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingBookmark}
                className="inline-flex items-center gap-1 rounded-lg bg-[#1c1917] px-3 py-1 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-60"
              >
                {savingBookmark && (
                  <Loader2
                    className="h-3 w-3 animate-spin"
                    aria-hidden="true"
                  />
                )}
                Save Bookmark
              </button>
            </div>
          </form>
        )}

        {/* Saved Bookmarks List */}
        {bookmarks.length > 0 && (
          <ul
            aria-label="Video bookmarks"
            className="flex flex-wrap gap-1.5 pt-0.5"
          >
            {bookmarks.map((bm) => (
              <li
                key={bm.id}
                className="inline-flex max-w-full items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2 py-1 text-xs text-[#1c1917]"
              >
                <button
                  type="button"
                  onClick={() => seekToSeconds(bm.timestamp_sec)}
                  title={bm.note_markdown || bm.label}
                  className="inline-flex min-w-0 items-center gap-1.5 text-left hover:text-[#9a3412]"
                >
                  <span className="shrink-0 rounded bg-[#ffedd5] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#9a3412]">
                    {formatTimestamp(bm.timestamp_sec)}
                  </span>
                  <span className="truncate font-medium">{bm.label}</span>
                </button>
                <button
                  type="button"
                  disabled={deletingBookmarkId === bm.id}
                  onClick={() => handleDeleteBookmark(bm)}
                  aria-label={`Delete bookmark ${bm.label}`}
                  className="shrink-0 rounded p-0.5 text-[#78716c] hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                >
                  {deletingBookmarkId === bm.id ? (
                    <Loader2
                      className="h-3 w-3 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Accessible Status Announcements */}
        <p
          role="status"
          aria-live="polite"
          className={
            liveStatus ? "text-[11px] text-[#57534e]" : "sr-only"
          }
        >
          {liveStatus}
        </p>
      </div>
    </section>
  );
}
