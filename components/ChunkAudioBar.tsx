"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
} from "lucide-react";

interface ChunkAudioBarProps {
  chunkId: string;
  topicTitle: string;
  contentMarkdown: string;
  onActiveParagraphChange: (index: number | null) => void;
}

const SPEEDS = [0.8, 1.0, 1.25, 1.5] as const;

function splitSpeakableParagraphs(markdown: string): string[] {
  return markdown
    .split(/\n{2,}/)
    .map((p) =>
      p
        .replace(/```[\s\S]*?```/g, "Code example.")
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/[*_`~>]/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim()
    )
    .filter(Boolean);
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function ChunkAudioBar({
  chunkId,
  topicTitle,
  contentMarkdown,
  onActiveParagraphChange,
}: ChunkAudioBarProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeRef = useRef(true);
  const playTimerRef = useRef<number | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [cachedBadge, setCachedBadge] = useState(false);
  const [loadingTts, setLoadingTts] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1.0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [fallbackMode, setFallbackMode] = useState(false);
  const [fallbackParaIdx, setFallbackParaIdx] = useState(0);

  const paragraphs = useMemo(
    () => splitSpeakableParagraphs(contentMarkdown),
    [contentMarkdown]
  );

  // Cumulative character ratios per paragraph to map audio progress to paragraph index
  const paraWeights = useMemo(() => {
    const lengths = paragraphs.map((p) => Math.max(15, p.length));
    const total = lengths.reduce((a, b) => a + b, 0) || 1;
    return lengths.reduce<{ start: number; end: number; sum: number }[]>(
      (list, len) => {
        const prevSum = list.length > 0 ? list[list.length - 1].sum : 0;
        const nextSum = prevSum + len;
        list.push({ start: prevSum / total, end: nextSum / total, sum: nextSum });
        return list;
      },
      []
    );
  }, [paragraphs]);

  useLayoutEffect(() => {
    activeRef.current = true;
    const audioEl = audioRef.current;
    return () => {
      activeRef.current = false;
      if (playTimerRef.current !== null) {
        window.clearTimeout(playTimerRef.current);
        playTimerRef.current = null;
      }
      if (audioEl) {
        audioEl.pause();
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      onActiveParagraphChange(null);
    };
  }, [audioUrl, onActiveParagraphChange]);

  // Keep audio element playbackRate synced
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed, audioUrl]);

  const startBrowserSpeechFrom = useCallback(
    (startIndex: number, rate: number) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        return;
      }
      window.speechSynthesis.cancel();
      setFallbackMode(true);

      const list = paragraphs.length > 0 ? paragraphs : [topicTitle];
      let idx = Math.max(0, Math.min(startIndex, list.length - 1));
      setPlaying(true);

      const speakNext = () => {
        if (idx >= list.length) {
          setPlaying(false);
          onActiveParagraphChange(null);
          return;
        }
        setFallbackParaIdx(idx);
        onActiveParagraphChange(idx);
        const utt = new SpeechSynthesisUtterance(list[idx]);
        utt.rate = rate;
        utt.onend = () => {
          idx++;
          speakNext();
        };
        utt.onerror = () => {
          setPlaying(false);
          onActiveParagraphChange(null);
        };
        window.speechSynthesis.speak(utt);
      };

      speakNext();
    },
    [paragraphs, topicTitle, onActiveParagraphChange]
  );

  async function handleTogglePlay() {
    if (playing) {
      if (fallbackMode) {
        window.speechSynthesis.cancel();
        setPlaying(false);
        onActiveParagraphChange(null);
      } else if (audioRef.current) {
        audioRef.current.pause();
        setPlaying(false);
      }
      return;
    }

    if (fallbackMode) {
      startBrowserSpeechFrom(fallbackParaIdx, speed);
      return;
    }

    if (audioUrl && audioRef.current) {
      audioRef.current.playbackRate = speed;
      await audioRef.current.play();
      setPlaying(true);
      return;
    }

    // Generate or retrieve cached Gemini TTS WAV
    setLoadingTts(true);
    try {
      const res = await fetch(`/api/chunks/${chunkId}/tts`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        audioUrl?: string;
        cached?: boolean;
        error?: string;
      };
      if (!activeRef.current) return;
      if (!res.ok || !data.audioUrl) {
        // Immediate browser speechSynthesis fallback
        startBrowserSpeechFrom(0, speed);
        return;
      }
      setAudioUrl(data.audioUrl);
      setCachedBadge(Boolean(data.cached));
      setPlaying(true);
      // Play once <audio> mounts
      playTimerRef.current = window.setTimeout(() => {
        playTimerRef.current = null;
        if (activeRef.current && audioRef.current) {
          audioRef.current.playbackRate = speed;
          void audioRef.current.play().catch(() => {
            if (activeRef.current) {
              startBrowserSpeechFrom(0, speed);
            }
          });
        }
      }, 60);
    } catch {
      if (activeRef.current) {
        startBrowserSpeechFrom(0, speed);
      }
    } finally {
      if (activeRef.current) {
        setLoadingTts(false);
      }
    }
  }

  function handleJumpBack10s() {
    if (fallbackMode) {
      const prevIdx = Math.max(0, fallbackParaIdx - 1);
      if (playing) {
        startBrowserSpeechFrom(prevIdx, speed);
      } else {
        setFallbackParaIdx(prevIdx);
      }
      return;
    }
    if (audioRef.current) {
      audioRef.current.currentTime = Math.max(
        0,
        audioRef.current.currentTime - 10
      );
      setCurrentTime(audioRef.current.currentTime);
    }
  }

  function handleSpeedChange(nextSpeed: number) {
    setSpeed(nextSpeed);
    if (fallbackMode && playing) {
      startBrowserSpeechFrom(fallbackParaIdx, nextSpeed);
    }
  }

  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleTogglePlay}
          disabled={loadingTts}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#292524] disabled:opacity-60"
        >
          {loadingTts ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : playing ? (
            <Pause className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          {loadingTts ? "Generating…" : playing ? "Pause" : "Listen"}
        </button>

        <button
          type="button"
          onClick={handleJumpBack10s}
          disabled={!audioUrl && !fallbackMode}
          aria-label="Jump back 10 seconds"
          className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-40"
        >
          <RotateCcw className="h-3 w-3" />
          10s
        </button>

        <div className="flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-1 py-0.5">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => handleSpeedChange(s)}
              className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                speed === s
                  ? "bg-[#9a3412] text-white"
                  : "text-[#57534e] hover:bg-[#f3efe9]"
              }`}
            >
              {s}x
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-2 text-[11px] text-[#57534e]">
        {fallbackMode ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
            <Volume2 className="h-3 w-3" />
            Browser Speech Fallback · Para {fallbackParaIdx + 1}/
            {Math.max(1, paragraphs.length)}
          </span>
        ) : audioUrl ? (
          <>
            <span className="font-mono">
              {fmtTime(currentTime)} / {fmtTime(duration)}
            </span>
            {cachedBadge && (
              <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-800">
                Cached Audio
              </span>
            )}
          </>
        ) : (
          <span className="inline-flex items-center gap-1 text-[#78716c]">
            <Volume2 className="h-3.5 w-3.5" />
            Natural TTS Read-Aloud
          </span>
        )}
      </div>

      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            const d = e.currentTarget.duration || 0;
            setCurrentTime(t);
            setDuration(d);
            if (d > 0 && paraWeights.length > 0) {
              const ratio = t / d;
              const matchIdx = paraWeights.findIndex(
                (w) => ratio >= w.start && ratio <= w.end
              );
              onActiveParagraphChange(matchIdx >= 0 ? matchIdx : null);
            }
          }}
          onEnded={() => {
            setPlaying(false);
            onActiveParagraphChange(null);
          }}
          onPause={() => setPlaying(false)}
          onPlay={() => setPlaying(true)}
          className="hidden"
        />
      )}
    </div>
  );
}
