"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Send,
  Volume2,
  X,
} from "lucide-react";
import { GeminiLiveVoiceClient } from "@/lib/live-client";
import { LANGUAGE_MODES } from "@/lib/domains";
import { MarkdownView } from "./MarkdownView";
import type { Chunk, LanguageMode, LiveTurn } from "@/lib/types";
import type { LearningNode, TeachToMasterEvaluation } from "@/lib/exam/types";

interface LiveVoiceDrawerProps {
  open: boolean;
  onClose: () => void;
  subjectId: string;
  chunk: Chunk;
  defaultLanguage: LanguageMode;
  onMissingApiKey: () => void;
  activeNode?: LearningNode | null;
  examName?: string;
  initialPreset?: "standard" | "teach_to_master";
  onTeachToMasterEvaluated?: () => void;
}

export function LiveVoiceDrawer({
  open,
  onClose,
  subjectId,
  chunk,
  defaultLanguage,
  onMissingApiKey,
  activeNode = null,
  examName,
  initialPreset = "standard",
  onTeachToMasterEvaluated,
}: LiveVoiceDrawerProps) {
  const [mode, setMode] = useState<"live_ws" | "ptt">("live_ws");
  const [preset, setPreset] = useState<"standard" | "teach_to_master">(
    initialPreset
  );
  const [wholeChapter, setWholeChapter] = useState(false);
  const [languageMode, setLanguageMode] =
    useState<LanguageMode>(defaultLanguage);
  const [gradingDefense, setGradingDefense] = useState(false);
  const [teachEvaluation, setTeachEvaluation] =
    useState<TeachToMasterEvaluation | null>(null);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [turns, setTurns] = useState<LiveTurn[]>([]);
  const [userPartial, setUserPartial] = useState("");
  const [aiPartial, setAiPartial] = useState("");
  const [wsStatus, setWsStatus] = useState<
    "idle" | "connecting" | "connected" | "error" | "closed"
  >("idle");
  const [statusError, setStatusError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [aiSpeaking, setAiSpeaking] = useState(false);

  // Push-to-Talk state
  const [recordingPtt, setRecordingPtt] = useState(false);
  const [sendingPtt, setSendingPtt] = useState(false);
  const [textInput, setTextInput] = useState("");
  const pttRecorderRef = useRef<MediaRecorder | null>(null);
  const pttStreamRef = useRef<MediaStream | null>(null);
  const pttChunksRef = useRef<Blob[]>([]);
  const pttAbortedRef = useRef(false);
  const pttAudioPlayerRef = useRef<HTMLAudioElement | null>(null);

  const liveClientRef = useRef<GeminiLiveVoiceClient | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const drawerActiveRef = useRef(open);
  const startedAtRef = useRef<number>(0);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, userPartial, aiPartial]);

  const stopMediaResources = useCallback(() => {
    pttAbortedRef.current = true;
    if (liveClientRef.current) {
      liveClientRef.current.close(true);
      liveClientRef.current = null;
    }
    if (pttRecorderRef.current) {
      const rec = pttRecorderRef.current;
      rec.ondataavailable = null;
      rec.onstop = null;
      if (rec.state !== "inactive") {
        rec.stop();
      }
      pttRecorderRef.current = null;
    }
    if (pttStreamRef.current) {
      for (const t of pttStreamRef.current.getTracks()) t.stop();
      pttStreamRef.current = null;
    }
    if (pttAudioPlayerRef.current) {
      pttAudioPlayerRef.current.pause();
    }
  }, []);

  useEffect(() => {
    drawerActiveRef.current = open;
    if (!open) {
      stopMediaResources();
    }
  }, [open, stopMediaResources]);

  const cleanupAllMedia = useCallback(() => {
    stopMediaResources();
    setRecordingPtt(false);
    setWsStatus("idle");
    setAiSpeaking(false);
  }, [stopMediaResources]);

  useEffect(() => {
    return () => {
      stopMediaResources();
    };
  }, [stopMediaResources]);

  const persistTurn = useCallback(
    async (speaker: "user" | "ai", text: string) => {
      const sid = sessionIdRef.current;
      if (!sid || !text.trim()) return;
      const elapsed = Math.max(
        0,
        Math.round((Date.now() - startedAtRef.current) / 1000)
      );
      try {
        const res = await fetch(`/api/live/sessions/${sid}/turn`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "log",
            speaker,
            transcript_text: text.trim(),
            timestamp_sec: elapsed,
          }),
        });
        if (res.ok) {
          const { turn } = (await res.json()) as { turn: LiveTurn };
          setTurns((prev) => [...prev, turn]);
        }
      } catch {
        // Ignore transient network failure
      }
    },
    []
  );

  async function createLiveSessionRecord(): Promise<string | null> {
    if (sessionIdRef.current) return sessionIdRef.current;
    const res = await fetch("/api/live/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject_id: subjectId,
        chunk_id: chunk.id,
        session_type: "study_live_chat",
        language_mode: languageMode,
        whole_chapter: wholeChapter,
        planned_duration_min: preset === "teach_to_master" ? 3 : 15,
        preset,
        node_id: activeNode?.id ?? null,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (data.code === "MISSING_API_KEY") {
        onMissingApiKey();
        return null;
      }
      throw new Error(data.error || "Failed to initialize voice session.");
    }
    startedAtRef.current = Date.now();
    return data.session.id as string;
  }

  async function ensureSessionCreated(): Promise<string | null> {
    const sid = await createLiveSessionRecord();
    if (!sid) return null;
    setSessionId(sid);
    sessionIdRef.current = sid;
    return sid;
  }

  async function handleStartLiveWs() {
    setStatusError(null);
    setWsStatus("connecting");
    const hadExistingSession = Boolean(sessionIdRef.current);
    try {
      const sid = await createLiveSessionRecord();
      if (!sid || !drawerActiveRef.current) {
        setWsStatus("idle");
        return;
      }

      const tokRes = await fetch(`/api/live/sessions/${sid}/token`, {
        method: "POST",
      });
      const tokData = (await tokRes.json()) as {
        tokenOrKey?: string;
        isEphemeral?: boolean;
        liveModel?: string;
        systemPrompt?: string;
        error?: string;
        code?: string;
      };
      if (!tokRes.ok || !tokData.tokenOrKey) {
        if (tokData.code === "MISSING_API_KEY") {
          setWsStatus("idle");
          onMissingApiKey();
          return;
        }
        throw new Error(tokData.error || "Failed to get Live API credentials.");
      }
      if (!drawerActiveRef.current) {
        setWsStatus("idle");
        return;
      }

      sessionIdRef.current = sid;
      const client = new GeminiLiveVoiceClient({
        onStatusChange: (st, detail) => {
          setWsStatus(st);
          if (st === "error" && detail) {
            setStatusError(
              `${detail} You can switch to Push-to-Talk Mode right above.`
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
      });

      if (!drawerActiveRef.current) {
        client.close(true);
        if (liveClientRef.current === client) {
          liveClientRef.current = null;
        }
        if (!hadExistingSession) {
          sessionIdRef.current = null;
        }
        setWsStatus("idle");
        return;
      }

      setSessionId(sid);
    } catch (err) {
      if (!hadExistingSession) {
        sessionIdRef.current = null;
        setSessionId(null);
      }
      liveClientRef.current = null;
      setWsStatus("error");
      setStatusError(
        err instanceof Error
          ? `${err.message} Try Push-to-Talk Mode.`
          : "Live API unavailable; try Push-to-Talk Mode."
      );
    }
  }

  async function handleStartPttRecording() {
    setStatusError(null);
    pttAbortedRef.current = false;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!drawerActiveRef.current || pttAbortedRef.current) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }

      const sid = await ensureSessionCreated();
      if (!sid || !drawerActiveRef.current || pttAbortedRef.current) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }

      pttStreamRef.current = stream;
      pttChunksRef.current = [];

      const candidateTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4;codecs=mp4a.40.2",
        "audio/mp4",
      ];
      const supportedMime =
        typeof MediaRecorder !== "undefined" &&
        typeof MediaRecorder.isTypeSupported === "function"
          ? candidateTypes.find((t) => MediaRecorder.isTypeSupported(t))
          : undefined;
      const recorder = supportedMime
        ? new MediaRecorder(stream, { mimeType: supportedMime })
        : new MediaRecorder(stream);
      const effectiveMime = recorder.mimeType || supportedMime || "audio/webm";
      pttRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) pttChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        for (const t of stream!.getTracks()) t.stop();
        if (pttStreamRef.current === stream) {
          pttStreamRef.current = null;
        }
        if (pttAbortedRef.current || !drawerActiveRef.current) return;

        const blob = new Blob(pttChunksRef.current, { type: effectiveMime });
        if (blob.size < 400) return;

        setSendingPtt(true);
        try {
          const ext = effectiveMime.includes("mp4") ? "m4a" : "webm";
          const fd = new FormData();
          fd.append("audio", blob, `voice-clip.${ext}`);
          fd.append(
            "timestamp_sec",
            String(Math.round((Date.now() - startedAtRef.current) / 1000))
          );
          fd.append("tts", "true");

          const res = await fetch(`/api/live/sessions/${sid}/turn`, {
            method: "POST",
            body: fd,
          });
          const data = await res.json();
          if (pttAbortedRef.current || !drawerActiveRef.current) return;
          if (!res.ok) {
            if (data.code === "MISSING_API_KEY") {
              onMissingApiKey();
              return;
            }
            throw new Error(data.error || "Failed to process voice clip.");
          }
          setTurns((prev) => [...prev, data.userTurn, data.aiTurn]);
          if (data.audioUrl && pttAudioPlayerRef.current) {
            pttAudioPlayerRef.current.src = data.audioUrl;
            void pttAudioPlayerRef.current.play().catch(() => {});
          }
        } catch (err) {
          if (!pttAbortedRef.current && drawerActiveRef.current) {
            setStatusError(
              err instanceof Error ? err.message : "Voice turn failed."
            );
          }
        } finally {
          if (drawerActiveRef.current) {
            setSendingPtt(false);
          }
        }
      };

      recorder.start();
      setRecordingPtt(true);
    } catch (err) {
      if (stream) {
        for (const t of stream.getTracks()) t.stop();
      }
      pttStreamRef.current = null;
      setStatusError(
        err instanceof Error ? err.message : "Microphone access denied."
      );
    }
  }

  function handleStopPttRecording() {
    if (pttRecorderRef.current && pttRecorderRef.current.state !== "inactive") {
      pttRecorderRef.current.stop();
    }
    setRecordingPtt(false);
  }

  async function handleSendTextMessage(e: React.FormEvent) {
    e.preventDefault();
    const txt = textInput.trim();
    if (!txt) return;

    if (mode === "live_ws" && wsStatus === "connected" && liveClientRef.current) {
      liveClientRef.current.sendTextTurn(txt);
      setTextInput("");
      return;
    }

    setSendingPtt(true);
    setStatusError(null);
    try {
      const sid = await ensureSessionCreated();
      if (!sid) return;
      const res = await fetch(`/api/live/sessions/${sid}/turn`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "ptt",
          user_text: txt,
          timestamp_sec: Math.round(
            (Date.now() - startedAtRef.current) / 1000
          ),
          tts: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onMissingApiKey();
          return;
        }
        throw new Error(data.error || "Failed to send message.");
      }
      setTurns((prev) => [...prev, data.userTurn, data.aiTurn]);
      setTextInput("");
      if (data.audioUrl && pttAudioPlayerRef.current) {
        pttAudioPlayerRef.current.src = data.audioUrl;
        void pttAudioPlayerRef.current.play().catch(() => {});
      }
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : "Failed to send voice turn."
      );
    } finally {
      setSendingPtt(false);
    }
  }

  async function handleFinishAndGradeDefense() {
    const sid = sessionIdRef.current;
    if (!sid || gradingDefense) return;
    setGradingDefense(true);
    setStatusError(null);
    stopMediaResources();
    try {
      const elapsed = Math.max(
        1,
        Math.round((Date.now() - startedAtRef.current) / 1000)
      );
      const res = await fetch(`/api/live/sessions/${sid}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actual_duration_sec: elapsed }),
      });
      const data = (await res.json()) as {
        error?: string;
        teachToMasterEvaluation?: TeachToMasterEvaluation | null;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to grade oral defense.");
      }
      if (data.teachToMasterEvaluation) {
        setTeachEvaluation(data.teachToMasterEvaluation);
      }
      if (onTeachToMasterEvaluated) {
        onTeachToMasterEvaluated();
      }
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : "Failed to evaluate oral defense."
      );
    } finally {
      setGradingDefense(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/35 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          cleanupAllMedia();
          onClose();
        }
      }}
    >
      <section
        aria-label="Live Voice Conversation Drawer"
        className="flex h-full w-full max-w-lg flex-col border-l border-[#e5dfd5] bg-[#faf8f5] shadow-2xl"
      >
        <header className="flex items-start justify-between gap-3 border-b border-[#e5dfd5] bg-white px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Radio
                className={`h-4 w-4 ${
                  wsStatus === "connected"
                    ? "animate-pulse text-[#0f766e]"
                    : "text-[#9a3412]"
                }`}
              />
              <h2 className="text-sm font-semibold text-[#1c1917]">
                {preset === "teach_to_master"
                  ? "Teach-to-Master (2-Min Oral Defense)"
                  : "Talk to Your Material (Live Voice)"}
              </h2>
            </div>
            <p className="mt-0.5 truncate text-xs text-[#57534e]">
              {preset === "teach_to_master" && activeNode
                ? `${examName ? `${examName} · ` : ""}${activeNode.title}`
                : `${chunk.chapter_title} · ${chunk.topic_title}`}
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              cleanupAllMedia();
              onClose();
            }}
            aria-label="Close Live Voice drawer"
            className="rounded-md p-1.5 text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        {/* Controls Bar */}
        <div className="space-y-2.5 border-b border-[#e5dfd5] bg-white/80 px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-[11px]">
              <button
                type="button"
                disabled={Boolean(sessionId)}
                onClick={() => setPreset("standard")}
                className={`rounded-md px-2.5 py-1 font-medium disabled:opacity-60 ${
                  preset === "standard"
                    ? "bg-[#9a3412] text-white"
                    : "text-[#57534e]"
                }`}
              >
                Standard Voice Tutor
              </button>
              <button
                type="button"
                disabled={Boolean(sessionId)}
                onClick={() => setPreset("teach_to_master")}
                className={`rounded-md px-2.5 py-1 font-medium disabled:opacity-60 ${
                  preset === "teach_to_master"
                    ? "bg-[#0f766e] text-white"
                    : "text-[#57534e]"
                }`}
              >
                Teach-to-Master (2m Defense)
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  cleanupAllMedia();
                  setMode("live_ws");
                }}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  mode === "live_ws"
                    ? "bg-[#1c1917] text-white"
                    : "text-[#57534e]"
                }`}
              >
                Gemini Live (WebSocket)
              </button>
              <button
                type="button"
                onClick={() => {
                  cleanupAllMedia();
                  setMode("ptt");
                }}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  mode === "ptt"
                    ? "bg-[#1c1917] text-white"
                    : "text-[#57534e]"
                }`}
              >
                Push-to-Talk Mode
              </button>
            </div>

            <select
              aria-label="Voice language mode"
              value={languageMode}
              disabled={Boolean(sessionId)}
              onChange={(e) => setLanguageMode(e.target.value as LanguageMode)}
              className="rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] text-[#1c1917] disabled:opacity-60"
            >
              {LANGUAGE_MODES.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.shortLabel}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between text-xs text-[#57534e]">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={wholeChapter}
                disabled={Boolean(sessionId)}
                onChange={(e) => setWholeChapter(e.target.checked)}
                className="accent-[#9a3412]"
              />
              <span>Whole Chapter Context</span>
            </label>

            {aiSpeaking && (
              <button
                type="button"
                onClick={() => liveClientRef.current?.interruptAudio()}
                className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900"
              >
                <Volume2 className="h-3 w-3 animate-pulse" />
                Interrupt AI
              </button>
            )}
          </div>
        </div>

        {/* Live Transcript Feed */}
        <div className="flex-1 space-y-3 overflow-y-auto p-5">
          {statusError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {statusError}
            </div>
          )}

          {turns.length === 0 && !userPartial && !aiPartial && (
            <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white/80 p-5 text-center text-xs leading-relaxed text-[#57534e]">
              <p className="font-medium text-[#1c1917]">
                Bilingual / Multilingual Tutor &amp; Translator
              </p>
              <p className="mt-1">
                Speak in English, Hindi, or Hinglish to ask for analogies,
                instant translations, or cross-question this chunk. Every turn
                is saved to SQLite &amp; FTS5.
              </p>
            </div>
          )}

          {turns.map((t) => (
            <div
              key={t.id}
              className={`rounded-xl border p-3 text-xs ${
                t.speaker === "user"
                  ? "ml-8 border-[#d6cbbd] bg-[#f3efe9]"
                  : "mr-6 border-[#e5dfd5] bg-white"
              }`}
            >
              <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#78716c]">
                <span>{t.speaker === "user" ? "You" : "Live Tutor"}</span>
                <span className="font-mono">{t.timestamp_sec}s</span>
              </div>
              <MarkdownView content={t.transcript_text} variant="companion" />
            </div>
          ))}

          {userPartial && (
            <div className="ml-8 rounded-xl border border-dashed border-[#d6cbbd] bg-[#f3efe9]/70 p-3 text-xs italic text-[#44403c]">
              You (listening…): {userPartial}
            </div>
          )}

          {aiPartial && (
            <div className="mr-6 rounded-xl border border-dashed border-teal-300 bg-white p-3 text-xs text-[#1c1917]">
              Tutor (speaking…): {aiPartial}
            </div>
          )}

          <div ref={transcriptEndRef} />
        </div>

        {/* Voice Controls Footer */}
        <div className="space-y-3 border-t border-[#e5dfd5] bg-white p-4">
          {mode === "live_ws" ? (
            <div className="flex items-center justify-between gap-2">
              {wsStatus !== "connected" ? (
                <button
                  type="button"
                  onClick={handleStartLiveWs}
                  disabled={wsStatus === "connecting"}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-[#0f766e] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#0d625b] disabled:opacity-60"
                >
                  {wsStatus === "connecting" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Mic className="h-4 w-4" />
                  )}
                  {wsStatus === "connecting"
                    ? "Connecting Gemini Live…"
                    : "Start Live Voice Session"}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !muted;
                      setMuted(next);
                      liveClientRef.current?.setMuted(next);
                    }}
                    className={`inline-flex flex-1 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
                      muted
                        ? "border-amber-300 bg-amber-50 text-amber-900"
                        : "border-[#d6cbbd] bg-[#faf8f5] text-[#1c1917]"
                    }`}
                  >
                    {muted ? (
                      <MicOff className="h-4 w-4" />
                    ) : (
                      <Mic className="h-4 w-4 text-[#0f766e]" />
                    )}
                    {muted ? "Mic Muted" : "Mic Live (Speak Freely)"}
                  </button>

                  <button
                    type="button"
                    onClick={cleanupAllMedia}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-800"
                  >
                    <PhoneOff className="h-4 w-4" />
                    End
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={
                  recordingPtt
                    ? handleStopPttRecording
                    : handleStartPttRecording
                }
                disabled={sendingPtt}
                className={`inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-60 ${
                  recordingPtt
                    ? "bg-rose-700 hover:bg-rose-800"
                    : "bg-[#1c1917] hover:bg-[#292524]"
                }`}
              >
                {sendingPtt ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Transcribing &amp; Replying…
                  </>
                ) : recordingPtt ? (
                  <>
                    <MicOff className="h-4 w-4 animate-pulse" />
                    Stop &amp; Send Voice Clip
                  </>
                ) : (
                  <>
                    <Mic className="h-4 w-4" />
                    Record Voice Clip (Push-to-Talk)
                  </>
                )}
              </button>
            </div>
          )}

          {teachEvaluation && (
            <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3.5 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#0f766e]">
                  Teach-to-Master Defense{" "}
                  {teachEvaluation.passed ? "Passed -> Exam-Ready" : "Needs Review"}
                </span>
                <span className="rounded-full border border-teal-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-[#1c1917]">
                  Accuracy {teachEvaluation.accuracy_score}% · Clarity{" "}
                  {teachEvaluation.clarity_score}%
                </span>
              </div>
              <p className="text-[#1c1917] leading-relaxed">
                {teachEvaluation.summary_feedback}
              </p>
              {teachEvaluation.gaps_identified.length > 0 && (
                <ul className="list-disc pl-4 text-[11px] text-[#9a3412]">
                  {teachEvaluation.gaps_identified.map((g, i) => (
                    <li key={i}>{g}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {preset === "teach_to_master" && sessionId && !teachEvaluation && (
            <button
              type="button"
              onClick={() => void handleFinishAndGradeDefense()}
              disabled={gradingDefense || turns.length === 0}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#0f766e] bg-[#0f766e]/10 px-3 py-2 text-xs font-semibold text-[#0f766e] hover:bg-[#0f766e]/15 disabled:opacity-50"
            >
              {gradingDefense && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Finish 2-Min Oral Defense &amp; Update FSRS Mastery
            </button>
          )}

          {/* Optional quick text input during voice session */}
          <form onSubmit={handleSendTextMessage} className="flex gap-2">
            <label htmlFor="live-voice-text" className="sr-only">
              Type a question or translation request
            </label>
            <input
              id="live-voice-text"
              type="text"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  void handleSendTextMessage(e);
                }
              }}
              placeholder="Or type a quick question / translate request…"
              className="flex-1 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={sendingPtt || !textInput.trim()}
              aria-label="Send message"
              className="rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>

          <audio ref={pttAudioPlayerRef} className="hidden" />
        </div>
      </section>
    </div>
  );
}
