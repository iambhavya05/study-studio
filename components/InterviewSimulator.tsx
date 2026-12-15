"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  Play,
  Radio,
  Scale,
  Send,
  Volume2,
} from "lucide-react";
import { GeminiLiveVoiceClient } from "@/lib/live-client";
import {
  BLOOM_LEVELS,
  defaultSimulationRoleForDomain,
  LANGUAGE_MODES,
  SIMULATION_PERSONAS,
  SIMULATION_PERSONA_MAP,
} from "@/lib/domains";
import { MarkdownView } from "./MarkdownView";
import type {
  AppSettings,
  BloomLevel,
  Chunk,
  DomainCategory,
  EvaluationDifficulty,
  LanguageMode,
  LiveSession,
  LiveTurn,
  SimulationRole,
} from "@/lib/types";
import type { StudyMaterial } from "@/types/study-studio-v4";

interface InterviewSimulatorProps {
  subjectId: string;
  subjectTitle: string;
  domain: DomainCategory;
  chunks: Chunk[];
  materials?: StudyMaterial[];
  settings: AppSettings;
  liveSessions: LiveSession[];
  selectedSessionId: string | null;
  onSelectSessionId: (id: string | null) => void;
  onWorkspaceRefresh: () => Promise<void>;
  onMissingApiKey: () => void;
  onOpenSettings: () => void;
  onError: (msg: string) => void;
  prefill?: {
    chunkIds: string[];
    bloomLevels: BloomLevel[];
    nonce: number;
  } | null;
}

function fmtClock(sec: number): string {
  const abs = Math.max(0, Math.floor(Math.abs(sec)));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function InterviewSimulator({
  subjectId,
  subjectTitle,
  domain,
  chunks,
  materials = [],
  settings,
  liveSessions,
  selectedSessionId,
  onSelectSessionId,
  onWorkspaceRefresh,
  onMissingApiKey,
  onError,
  prefill,
}: InterviewSimulatorProps) {
  const inactiveMaterialIds = useMemo(
    () => new Set(materials.filter((m) => !m.is_active).map((m) => m.id)),
    [materials]
  );

  const activeChunks = useMemo(
    () =>
      chunks.filter((c) => {
        const mid = c.material_id || c.source_id;
        return !mid || !inactiveMaterialIds.has(mid);
      }),
    [chunks, inactiveMaterialIds]
  );

  const activeChunkIdSet = useMemo(
    () => new Set(activeChunks.map((c) => c.id)),
    [activeChunks]
  );

  // Setup form state
  const [selectedChunkIds, setSelectedChunkIds] = useState<string[]>(() => {
    const consumed = activeChunks
      .filter(
        (c) =>
          c.status === "supposedly_consumed" || c.status === "needs_review"
      )
      .map((c) => c.id);
    return consumed.length > 0 ? consumed : activeChunks.map((c) => c.id);
  });
  const effectiveSelectedChunkIds = useMemo(
    () => selectedChunkIds.filter((id) => activeChunkIdSet.has(id)),
    [selectedChunkIds, activeChunkIdSet]
  );
  const [simulationRole, setSimulationRole] = useState<SimulationRole>(() =>
    defaultSimulationRoleForDomain(domain)
  );
  const [difficulty, setDifficulty] = useState<EvaluationDifficulty>("medium");
  const [bloomLevels, setBloomLevels] = useState<BloomLevel[]>([
    "understand",
    "apply",
    "analyze",
    "evaluate",
  ]);
  const [languageMode, setLanguageMode] = useState<LanguageMode>(
    settings.defaultLanguage || "english"
  );
  const [plannedMinutes, setPlannedMinutes] = useState(5);
  const [recordAudioOnly] = useState(true);
  const [starting, setStarting] = useState(false);

  // Active / Review session state
  const [activeSession, setActiveSession] = useState<LiveSession | null>(null);
  const [prevPrefillNonce, setPrevPrefillNonce] = useState<number | null>(
    prefill?.nonce ?? null
  );
  if (prefill && prefill.nonce !== prevPrefillNonce) {
    setPrevPrefillNonce(prefill.nonce);
    setSelectedChunkIds(prefill.chunkIds);
    if (prefill.bloomLevels.length > 0) {
      setBloomLevels(prefill.bloomLevels);
    }
    setActiveSession(null);
  }
  const [turns, setTurns] = useState<LiveTurn[]>([]);
  const [userPartial, setUserPartial] = useState("");
  const [aiPartial, setAiPartial] = useState("");
  const [wsStatus, setWsStatus] = useState<
    "idle" | "connecting" | "connected" | "error" | "closed"
  >("idle");
  const [wsFallbackNote, setWsFallbackNote] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [aiSpeaking, setAiSpeaking] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [completing, setCompleting] = useState(false);

  // Push-to-talk / text fallback inside Interview room
  const [pttText, setPttText] = useState("");
  const [sendingTurn, setSendingTurn] = useState(false);
  const pttAudioRef = useRef<HTMLAudioElement | null>(null);

  const camStreamRef = useRef<MediaStream | null>(null);
  const liveClientRef = useRef<GeminiLiveVoiceClient | null>(null);
  const activeSessionRef = useRef<LiveSession | null>(null);
  const elapsedRef = useRef<number>(0);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);

  useEffect(() => {
    elapsedRef.current = elapsedSec;
  }, [elapsedSec]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, userPartial, aiPartial]);

  const stopAllHardware = useCallback(() => {
    if (liveClientRef.current) {
      liveClientRef.current.close(true);
      liveClientRef.current = null;
    }
    if (camStreamRef.current) {
      for (const track of camStreamRef.current.getTracks()) {
        track.stop();
      }
      camStreamRef.current = null;
    }
    setAiSpeaking(false);
    setWsStatus("idle");
  }, []);

  // Release mic on unmount or navigation
  useEffect(() => {
    return () => {
      stopAllHardware();
    };
  }, [stopAllHardware]);

  // Load selected past session when clicked from history/dashboard
  useEffect(() => {
    if (!selectedSessionId) return;
    if (activeSessionRef.current?.id === selectedSessionId) return;
    let cancelled = false;
    fetch(`/api/live/sessions/${selectedSessionId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { session: LiveSession; turns: LiveTurn[] } | null) => {
        if (cancelled || !data) return;
        setActiveSession(data.session);
        setTurns(data.turns);
        setElapsedSec(data.session.actual_duration_sec);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId]);

  const displayedSession =
    selectedSessionId && activeSession?.id === selectedSessionId
      ? activeSession
      : null;

  // Live timer while session is active and not completed
  useEffect(() => {
    if (!displayedSession || displayedSession.completed_at || paused) return;
    const t = setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(t);
  }, [displayedSession, paused]);

  const persistTurn = useCallback(
    async (speaker: "user" | "ai", text: string) => {
      const s = activeSessionRef.current;
      if (!s || !text.trim()) return;
      try {
        const res = await fetch(`/api/live/sessions/${s.id}/turn`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "log",
            speaker,
            transcript_text: text.trim(),
            timestamp_sec: elapsedRef.current,
          }),
        });
        if (res.ok) {
          const { turn } = (await res.json()) as { turn: LiveTurn };
          setTurns((prev) => [...prev, turn]);
        }
      } catch {
        // ignore
      }
    },
    []
  );

  async function handleStartSimulation(e: React.FormEvent) {
    e.preventDefault();
    if (effectiveSelectedChunkIds.length === 0) {
      onError("Select at least one active syllabus chunk.");
      return;
    }
    if (bloomLevels.length === 0) {
      onError("Select at least one Bloom's parameter.");
      return;
    }

    stopAllHardware();
    setStarting(true);
    setWsFallbackNote(null);
    setTurns([]);
    setElapsedSec(0);
    setPaused(false);
    setMuted(false);

    try {
      const sessionType =
        simulationRole === "general_interviewer" ? "interview" : "simulation";

      const createRes = await fetch("/api/live/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject_id: subjectId,
          chunk_id: effectiveSelectedChunkIds[0],
          session_type: sessionType,
          simulation_role: simulationRole,
          syllabus_chunk_ids: effectiveSelectedChunkIds,
          bloom_levels: bloomLevels,
          difficulty,
          language_mode: languageMode,
          planned_duration_min: plannedMinutes,
        }),
      });
      const createData = await createRes.json();
      if (!createRes.ok) {
        if (createData.code === "MISSING_API_KEY") {
          onMissingApiKey();
          return;
        }
        throw new Error(createData.error || "Failed to create simulation.");
      }

      const createdSession = createData.session as LiveSession;
      setActiveSession(createdSession);
      activeSessionRef.current = createdSession;
      onSelectSessionId(createdSession.id);

      // Acquire microphone only (local audio-only simulation)
      let mediaStream: MediaStream | null = null;
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: false,
        });
        camStreamRef.current = mediaStream;
      } catch {
        setWsFallbackNote(
          "Microphone unavailable — text/PTT fallback mode is ready below."
        );
      }

      // Connect Gemini Live WebSocket if token available
      try {
        const tokRes = await fetch(
          `/api/live/sessions/${createdSession.id}/token`,
          { method: "POST" }
        );
        const tokData = (await tokRes.json()) as {
          tokenOrKey?: string;
          isEphemeral?: boolean;
          liveModel?: string;
          systemPrompt?: string;
          code?: string;
        };
        if (tokRes.status === 400 && tokData.code === "MISSING_API_KEY") {
          stopAllHardware();
          onSelectSessionId(null);
          onMissingApiKey();
          return;
        }

        if (tokRes.ok && tokData.tokenOrKey && mediaStream) {
          const client = new GeminiLiveVoiceClient({
            onStatusChange: (st, detail) => {
              setWsStatus(st);
              if (st === "error" && detail) {
                setWsFallbackNote(
                  `${detail} You can still respond via text/PTT below.`
                );
              }
            },
            onUserTranscriptPartial: setUserPartial,
            onAiTranscriptPartial: setAiPartial,
            onTurnCommitted: (speaker, finalText) => {
              void persistTurn(speaker, finalText);
            },
            onAiSpeakingChange: setAiSpeaking,
          });
          liveClientRef.current = client;
          await client.connect({
            tokenOrKey: tokData.tokenOrKey,
            isEphemeral: Boolean(tokData.isEphemeral),
            liveModel: tokData.liveModel || "gemini-4-live",
            systemPrompt: tokData.systemPrompt || "",
            existingMicStream: mediaStream,
            initialPrompt:
              "Begin the session now. Greet the candidate briefly in character and ask your opening question.",
          });
        }
      } catch {
        if (liveClientRef.current) {
          liveClientRef.current.close(true);
          liveClientRef.current = null;
        }
        setWsFallbackNote(
          "Live voice stream unavailable; use the text/PTT turn box below to continue the simulation."
        );
      }
    } catch (err) {
      stopAllHardware();
      onError(
        err instanceof Error ? err.message : "Failed to start simulation."
      );
    } finally {
      setStarting(false);
    }
  }

  async function handleSendFallbackTurn(e: React.FormEvent) {
    e.preventDefault();
    if (!displayedSession || !pttText.trim() || sendingTurn) return;
    const text = pttText.trim();

    if (wsStatus === "connected" && liveClientRef.current) {
      liveClientRef.current.sendTextTurn(text);
      setPttText("");
      return;
    }

    setSendingTurn(true);
    try {
      const res = await fetch(
        `/api/live/sessions/${displayedSession.id}/turn`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "ptt",
            user_text: text,
            timestamp_sec: elapsedSec,
            tts: true,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onMissingApiKey();
          return;
        }
        throw new Error(data.error || "Failed to send response.");
      }
      setTurns((prev) => [...prev, data.userTurn, data.aiTurn]);
      setPttText("");
      if (data.audioUrl && pttAudioRef.current) {
        pttAudioRef.current.src = data.audioUrl;
        void pttAudioRef.current.play().catch(() => {});
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Turn failed.");
    } finally {
      setSendingTurn(false);
    }
  }

  async function handleEndAndEvaluate() {
    if (!displayedSession || completing) return;
    setCompleting(true);
    stopAllHardware();

    try {
      const res = await fetch(
        `/api/live/sessions/${displayedSession.id}/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actual_duration_sec: elapsedSec }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onMissingApiKey();
          return;
        }
        throw new Error(data.error || "Failed to grade session.");
      }

      setActiveSession(data.session);
      setTurns(data.turns);
      await onWorkspaceRefresh();
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Failed to complete simulation."
      );
    } finally {
      setCompleting(false);
    }
  }

  const interviewSessions = useMemo(
    () => liveSessions.filter((s) => s.session_type !== "study_live_chat"),
    [liveSessions]
  );

  // VIEW A: LIVE INTERVIEW ROOM
  if (displayedSession && !displayedSession.completed_at) {
    const persona =
      (displayedSession.simulation_role &&
        SIMULATION_PERSONA_MAP[displayedSession.simulation_role]) ||
      SIMULATION_PERSONA_MAP.general_interviewer;
    const remainingSec = displayedSession.planned_duration_sec - elapsedSec;
    const isOvertime = remainingSec < 0;

    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-950">
                <Scale className="h-3 w-3" />
                {persona.label}
              </span>
            </div>
            <p className="mt-1 text-xs text-[#57534e]">
              Difficulty: <strong className="capitalize">{displayedSession.difficulty}</strong> · Bloom&apos;s:{" "}
              {displayedSession.bloom_levels.join(", ")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-lg border px-3 py-1.5 font-mono text-sm font-semibold ${
                isOvertime
                  ? "border-rose-300 bg-rose-50 text-rose-800"
                  : "border-[#d6cbbd] bg-white text-[#1c1917]"
              }`}
            >
              {isOvertime
                ? `+${fmtClock(remainingSec)} OVERTIME`
                : fmtClock(remainingSec)}
            </span>

            <button
              type="button"
              onClick={() => {
                const next = !muted;
                setMuted(next);
                liveClientRef.current?.setMuted(next);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                muted
                  ? "border-amber-300 bg-amber-50 text-amber-900"
                  : "border-[#d6cbbd] bg-white text-[#1c1917]"
              }`}
            >
              {muted ? (
                <MicOff className="h-3.5 w-3.5" />
              ) : (
                <Mic className="h-3.5 w-3.5 text-[#0f766e]" />
              )}
              {muted ? "Muted" : "Mute"}
            </button>

            <button
              type="button"
              onClick={() => liveClientRef.current?.interruptAudio()}
              disabled={!aiSpeaking}
              className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] disabled:opacity-40"
            >
              <Volume2 className="h-3.5 w-3.5" />
              Interrupt
            </button>

            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917]"
            >
              {paused ? (
                <Play className="h-3.5 w-3.5" />
              ) : (
                <Pause className="h-3.5 w-3.5" />
              )}
              {paused ? "Resume" : "Pause"}
            </button>

            <button
              type="button"
              onClick={handleEndAndEvaluate}
              disabled={completing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-60"
            >
              {completing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PhoneOff className="h-3.5 w-3.5" />
              )}
              End &amp; Rate
            </button>
          </div>
        </div>

        {wsFallbackNote && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {wsFallbackNote}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Left: Audio & AI Waveform */}
          <div className="space-y-3">
            <div className="flex aspect-video items-center justify-center rounded-xl border border-[#e5dfd5] bg-[#1c1917] px-4 text-center text-xs text-stone-300">
              {recordAudioOnly
                ? "Local Audio-Only Oral Simulation Room"
                : "Audio-Only Simulation Room"}
            </div>

            <div className="flex items-center justify-between rounded-xl border border-[#e5dfd5] bg-white p-3.5">
              <div className="flex items-center gap-2.5">
                <Radio
                  className={`h-5 w-5 ${
                    aiSpeaking
                      ? "animate-pulse text-[#0f766e]"
                      : wsStatus === "connected"
                        ? "text-[#9a3412]"
                        : "text-[#a8a29e]"
                  }`}
                />
                <div>
                  <div className="text-xs font-semibold text-[#1c1917]">
                    {persona.label}
                  </div>
                  <div className="text-[11px] text-[#57534e]">
                    {aiSpeaking
                      ? "Speaking…"
                      : wsStatus === "connected"
                        ? "Listening live"
                        : "Ready for typed / PTT turn"}
                  </div>
                </div>
              </div>
              <div className="flex items-end gap-1 h-5">
                {[12, 20, 14, 22, 10].map((h, i) => (
                  <span
                    key={i}
                    style={{ height: aiSpeaking ? `${h}px` : "4px" }}
                    className="w-1 rounded-full bg-[#9a3412] transition-all"
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Right: Rolling Live Transcript + Text/PTT Turn Input */}
          <div className="flex h-[420px] flex-col rounded-xl border border-[#e5dfd5] bg-white">
            <div className="border-b border-[#f3efe9] px-4 py-2.5 text-xs font-semibold text-[#57534e]">
              Live Cross-Examination Transcript
            </div>
            <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
              {turns.map((t) => (
                <div
                  key={t.id}
                  className={`rounded-lg border p-2.5 text-xs ${
                    t.speaker === "user"
                      ? "ml-6 border-[#d6cbbd] bg-[#faf8f5]"
                      : "mr-6 border-[#e5dfd5] bg-white"
                  }`}
                >
                  <div className="mb-0.5 flex justify-between text-[10px] font-semibold uppercase text-[#78716c]">
                    <span>
                      {t.speaker === "user" ? "Candidate" : persona.label}
                    </span>
                    <span className="font-mono">{fmtClock(t.timestamp_sec)}</span>
                  </div>
                  <MarkdownView content={t.transcript_text} variant="companion" />
                </div>
              ))}
              {userPartial && (
                <div className="ml-6 rounded-lg border border-dashed border-[#d6cbbd] bg-[#faf8f5] p-2 text-xs italic text-[#57534e]">
                  {userPartial}
                </div>
              )}
              {aiPartial && (
                <div className="mr-6 rounded-lg border border-dashed border-teal-300 p-2 text-xs text-[#1c1917]">
                  {aiPartial}
                </div>
              )}
              <div ref={transcriptEndRef} />
            </div>

            <form
              onSubmit={handleSendFallbackTurn}
              className="flex gap-2 border-t border-[#f3efe9] p-3"
            >
              <label htmlFor="sim-turn-input" className="sr-only">
                Submit spoken or typed rebuttal
              </label>
              <input
                id="sim-turn-input"
                type="text"
                value={pttText}
                onChange={(e) => setPttText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    void handleSendFallbackTurn(e);
                  }
                }}
                placeholder="Type your oral argument / answer (or speak into mic)…"
                className="flex-1 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={sendingTurn || !pttText.trim()}
                className="inline-flex items-center gap-1 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                {sendingTurn ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send
              </button>
            </form>
            <audio ref={pttAudioRef} className="hidden" />
          </div>
        </div>
      </div>
    );
  }

  // VIEW B: COMPLETED INTERVIEW SCORECARD & VIDEO STORAGE
  if (displayedSession && displayedSession.completed_at) {
    const persona =
      (displayedSession.simulation_role &&
        SIMULATION_PERSONA_MAP[displayedSession.simulation_role]) ||
      SIMULATION_PERSONA_MAP.general_interviewer;

    return (
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0f766e]">
              {persona.modeTitle} · {persona.label}
            </p>
            <h2 className="font-serif text-2xl font-medium text-[#1c1917]">
              Simulation Evaluation &amp; Debrief
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveSession(null);
              onSelectSessionId(null);
            }}
            className="rounded-lg border border-[#d6cbbd] bg-white px-3.5 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5]"
          >
            ← New / All Simulations
          </button>
        </div>

        {/* 4-Card Rating Breakdown */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
            <div className="text-[11px] font-medium uppercase text-[#57534e]">
              Overall Rating
            </div>
            <div className="mt-1 text-3xl font-bold text-[#1c1917]">
              {displayedSession.overall_rating ?? 0}
              <span className="text-sm font-normal text-[#78716c]">/100</span>
            </div>
          </div>

          <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-4">
            <div className="text-[11px] font-medium uppercase text-teal-800">
              Mastery
            </div>
            <div className="mt-1 text-3xl font-bold text-teal-900">
              {displayedSession.mastery_score ?? 0}
              <span className="text-sm font-normal text-teal-700">/100</span>
            </div>
          </div>

          <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-4">
            <div className="text-[11px] font-medium uppercase text-sky-900">
              Delivery / Clarity
            </div>
            <div className="mt-1 text-3xl font-bold text-sky-950">
              {displayedSession.clarity_score ?? 0}
              <span className="text-sm font-normal text-sky-800">/100</span>
            </div>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4">
            <div className="text-[11px] font-medium uppercase text-amber-900">
              Time Value
            </div>
            <div className="mt-1 text-3xl font-bold text-amber-950">
              {displayedSession.time_value_score ?? 0}
              <span className="text-sm font-normal text-amber-800">/100</span>
            </div>
            <div className="mt-0.5 text-[10px] text-amber-900">
              {fmtClock(displayedSession.actual_duration_sec)} /{" "}
              {fmtClock(displayedSession.planned_duration_sec)}
            </div>
          </div>
        </div>

        {/* Turn Breakdown */}

        {/* AI Debrief */}
        {displayedSession.ai_debrief_markdown && (
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              AI Evaluation &amp; Timestamped Highlights
            </h3>
            <div className="mt-2.5">
              <MarkdownView
                content={displayedSession.ai_debrief_markdown}
                variant="companion"
              />
            </div>
          </div>
        )}

        {/* Transcript */}
        <div className="rounded-xl border border-[#e5dfd5] bg-white p-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
            Full Transcript ({turns.length} turns)
          </h3>
          <div className="space-y-2.5">
            {turns.map((t) => (
              <div
                key={t.id}
                className="rounded-lg border border-[#f3efe9] bg-[#faf8f5]/70 p-3 text-xs"
              >
                <div className="mb-1 flex justify-between text-[10px] font-semibold uppercase text-[#78716c]">
                  <span>
                    {t.speaker === "user" ? "Candidate" : persona.label}
                  </span>
                  <span className="font-mono">{fmtClock(t.timestamp_sec)}</span>
                </div>
                <MarkdownView content={t.transcript_text} variant="companion" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // VIEW C: INTERVIEW & SIMULATION SETUP
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <form
        onSubmit={handleStartSimulation}
        className="space-y-5 rounded-xl border border-[#e5dfd5] bg-white p-5 shadow-2xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#f3efe9] pb-3">
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 font-serif text-xl font-medium text-[#1c1917]">
              <Scale className="h-5 w-5 shrink-0 text-[#9a3412]" />
              Interview &amp; Oral Defense Simulation Room
            </h2>
            <p className="mt-1 text-xs text-[#57534e]">
              Practice oral defense for <strong>{subjectTitle}</strong> — legal
              representation or structured viva under live audio cross-questioning
              or typed push-to-talk turns.
            </p>
          </div>
        </div>

        {/* Persona selector */}
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
            1. Simulation Persona
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {SIMULATION_PERSONAS.map((p) => {
              const selected = simulationRole === p.id;
              return (
                <label
                  key={p.id}
                  className={`cursor-pointer rounded-lg border p-3 transition-colors ${
                    selected
                      ? "border-[#9a3412] bg-[#fff7ed]"
                      : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
                  }`}
                >
                  <input
                    type="radio"
                    name="sim_role"
                    value={p.id}
                    checked={selected}
                    onChange={() => setSimulationRole(p.id)}
                    className="sr-only"
                  />
                  <div className="text-xs font-semibold text-[#1c1917]">
                    {p.label}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug text-[#57534e]">
                    {p.description}
                  </div>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* Syllabus quick picker */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              2. Syllabus Scope ({effectiveSelectedChunkIds.length} chunks)
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setSelectedChunkIds(
                    activeChunks
                      .filter((c) => c.status === "supposedly_consumed")
                      .map((c) => c.id)
                  )
                }
                className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900"
              >
                All Supposedly Consumed
              </button>
              <button
                type="button"
                onClick={() =>
                  setSelectedChunkIds(activeChunks.map((c) => c.id))
                }
                className="rounded border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#1c1917]"
              >
                Select All
              </button>
            </div>
          </div>

          <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5">
            {chunks.map((c) => {
              const isActive = activeChunkIdSet.has(c.id);
              const checked =
                isActive && effectiveSelectedChunkIds.includes(c.id);
              return (
                <label
                  key={c.id}
                  title={
                    isActive
                      ? undefined
                      : "Disabled in Study Material Manager"
                  }
                  className={`flex items-center justify-between gap-2 rounded bg-white px-2.5 py-1 text-xs ${
                    isActive
                      ? "cursor-pointer"
                      : "cursor-not-allowed opacity-55"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!isActive}
                      onChange={() =>
                        setSelectedChunkIds((prev) =>
                          prev.includes(c.id)
                            ? prev.filter((id) => id !== c.id)
                            : [...prev, c.id]
                        )
                      }
                      className="accent-[#9a3412]"
                    />
                    <span className="truncate">{c.topic_title}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {!isActive && (
                      <span className="rounded border border-stone-200 bg-stone-100 px-1.5 py-0.5 text-[9px] font-medium text-stone-600">
                        Inactive
                      </span>
                    )}
                    <span className="text-[10px] capitalize text-[#78716c]">
                      {c.status.replace("_", " ")}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        {/* Difficulty, Language, Time, Bloom's */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label
              htmlFor="sim-diff"
              className="mb-1 block text-xs font-medium text-[#57534e]"
            >
              Difficulty
            </label>
            <select
              id="sim-diff"
              value={difficulty}
              onChange={(e) =>
                setDifficulty(e.target.value as EvaluationDifficulty)
              }
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs"
            >
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="sim-lang"
              className="mb-1 block text-xs font-medium text-[#57534e]"
            >
              Language
            </label>
            <select
              id="sim-lang"
              value={languageMode}
              onChange={(e) => setLanguageMode(e.target.value as LanguageMode)}
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs"
            >
              {LANGUAGE_MODES.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="sim-mins"
              className="mb-1 block text-xs font-medium text-[#57534e]"
            >
              Time Limit (Minutes)
            </label>
            <input
              id="sim-mins"
              type="number"
              min={1}
              max={60}
              value={plannedMinutes}
              onChange={(e) => setPlannedMinutes(Number(e.target.value))}
              className="w-full rounded-lg border border-[#d6cbbd] px-2.5 py-2 text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {BLOOM_LEVELS.map((b) => {
            const active = bloomLevels.includes(b.id);
            return (
              <button
                key={b.id}
                type="button"
                onClick={() =>
                  setBloomLevels((prev) =>
                    prev.includes(b.id)
                      ? prev.filter((x) => x !== b.id)
                      : [...prev, b.id]
                  )
                }
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                  active
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] text-[#57534e]"
                }`}
              >
                {b.label}
              </button>
            );
          })}
        </div>

        <div className="flex justify-end border-t border-[#f3efe9] pt-4">
          <button
            type="submit"
            disabled={starting || activeChunks.length === 0}
            className="inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
          >
            {starting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Entering Simulation Room…
              </>
            ) : (
              <>
                <Play className="h-4 w-4" />
                Start Simulation
              </>
            )}
          </button>
        </div>
      </form>

      {interviewSessions.length > 0 && (
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
            Past Interviews &amp; Simulations
          </h3>
          {interviewSessions.map((s) => {
            const p =
              (s.simulation_role && SIMULATION_PERSONA_MAP[s.simulation_role]) ||
              SIMULATION_PERSONA_MAP.general_interviewer;
            return (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-white p-3.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[#1c1917]">
                      {p.label}
                    </span>
                    {s.overall_rating !== null && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-800">
                        <CheckCircle2 className="h-3 w-3" />
                        {s.overall_rating}/100
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-[#78716c]">
                    {String(s.started_at || "").slice(0, 10)} ·{" "}
                    <span className="capitalize">{s.difficulty}</span> ·{" "}
                    {fmtClock(s.actual_duration_sec)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectSessionId(s.id)}
                    className="text-xs font-semibold text-[#9a3412] hover:underline"
                  >
                    Debrief →
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
