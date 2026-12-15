"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  FileAudio,
  Loader2,
  Mic,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Square,
  Upload,
  X,
} from "lucide-react";
import { LANGUAGE_MODES } from "@/lib/domains";
import type { Chunk, Source } from "@/lib/types";
import type { StudioArtifact, TutorSession } from "@/types/study-studio-v5";

export interface LiveLectureRecorderProps {
  open: boolean;
  onClose: () => void;
  subjectId: string;
  defaultLanguage?: string;
  onLectureIngested?: () => void;
}

interface LectureCaptureResponse {
  session: TutorSession;
  source: Source;
  chunks: Chunk[];
  artifacts: StudioArtifact[];
}

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

function selectSupportedAudioMime(): string {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return "";
  }
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return "";
}

function extensionForMime(mimeType: string): string {
  const clean = mimeType.split(";")[0].trim().toLowerCase();
  if (clean === "audio/mp4") return "m4a";
  if (clean === "audio/ogg") return "ogg";
  if (clean === "audio/mpeg") return "mp3";
  if (clean === "audio/wav") return "wav";
  return "webm";
}

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function LiveLectureRecorder({
  open,
  onClose,
  subjectId,
  defaultLanguage,
  onLectureIngested,
}: LiveLectureRecorderProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortedRef = useRef(false);
  const previewUrlRef = useRef<string | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const titleId = useId();
  const lectureTitleInputId = useId();
  const languageSelectId = useId();
  const fileUploadId = useId();

  const [recordingState, setRecordingState] = useState<
    "idle" | "recording" | "paused"
  >("idle");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [selectedMime, setSelectedMime] = useState<string>("");

  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);

  const [lectureTitle, setLectureTitle] = useState("");
  const [languageMode, setLanguageMode] = useState(
    defaultLanguage || "english"
  );

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [captureResult, setCaptureResult] =
    useState<LectureCaptureResponse | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseActiveRecording = useCallback(
    (abortClip: boolean) => {
      abortedRef.current = abortClip;
      clearTimer();

      const rec = recorderRef.current;
      if (rec) {
        if (abortClip) {
          rec.ondataavailable = null;
          rec.onstop = null;
        }
        if (rec.state !== "inactive") {
          try {
            rec.stop();
          } catch {
            // Ignore recorder stop errors during teardown
          }
        }
        recorderRef.current = null;
      }

      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
    },
    [clearTimer]
  );

  const replacePreviewUrl = useCallback((nextUrl: string | null) => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    previewUrlRef.current = nextUrl;
    setAudioPreviewUrl(nextUrl);
  }, []);

  // Native <dialog> close + Safari light-dismiss fallback
  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleClose = () => {
      el.returnValue = "";
      releaseActiveRecording(true);
      setRecordingState("idle");
      onCloseRef.current();
    };
    el.addEventListener("close", handleClose);

    let cleanupLightDismiss: (() => void) | undefined;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        );
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          el.close();
        }
        pressedOutside = false;
      };
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointerup", onUp);
      cleanupLightDismiss = () => {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      el.removeEventListener("close", handleClose);
      cleanupLightDismiss?.();
    };
  }, [releaseActiveRecording]);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    if (open) {
      if (!el.open) {
        el.showModal();
      }
    } else {
      releaseActiveRecording(true);
      if (el.open) {
        el.close();
      }
    }

    return () => {
      releaseActiveRecording(true);
      if (el.open) {
        el.close();
      }
    };
  }, [open, releaseActiveRecording]);

  useEffect(() => {
    return () => {
      releaseActiveRecording(true);
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, [releaseActiveRecording]);

  const startTimer = useCallback(() => {
    clearTimer();
    timerRef.current = setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
  }, [clearTimer]);

  const handleStartRecording = async () => {
    if (submitting || recordingState !== "idle") return;
    setErrorMsg(null);
    setCaptureResult(null);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function" ||
      typeof MediaRecorder === "undefined"
    ) {
      setErrorMsg(
        "Live microphone recording is unavailable in this browser. Use the audio file upload below instead."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chosenMime = selectSupportedAudioMime();
      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      abortedRef.current = false;
      chunksRef.current = [];
      streamRef.current = stream;
      recorderRef.current = recorder;

      const resolvedMime = recorder.mimeType || chosenMime || "audio/webm";
      setSelectedMime(resolvedMime);
      setElapsedSec(0);
      setAudioFile(null);
      replacePreviewUrl(null);

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        clearTimer();
        if (streamRef.current) {
          for (const track of streamRef.current.getTracks()) {
            track.stop();
          }
          streamRef.current = null;
        }
        recorderRef.current = null;

        if (abortedRef.current) {
          chunksRef.current = [];
          return;
        }

        const finalMime = recorder.mimeType || resolvedMime || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: finalMime });
        chunksRef.current = [];

        if (blob.size <= 0) {
          setRecordingState("idle");
          setErrorMsg(
            "Recorded audio clip was empty. Try recording again or upload an audio file."
          );
          return;
        }

        const ext = extensionForMime(finalMime);
        const timestampTag = new Date()
          .toISOString()
          .slice(0, 16)
          .replace(/[:T]/g, "-");
        const recordedFile = new File(
          [blob],
          `lecture-${timestampTag}.${ext}`,
          { type: finalMime }
        );
        const url = URL.createObjectURL(blob);
        setAudioFile(recordedFile);
        replacePreviewUrl(url);
        setRecordingState("idle");
      };

      recorder.start(500);
      setRecordingState("recording");
      startTimer();
    } catch (err) {
      releaseActiveRecording(true);
      setRecordingState("idle");
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow mic access or upload a recorded audio file below."
          : "Could not access microphone. Use the audio file upload below instead.";
      setErrorMsg(msg);
    }
  };

  const handlePauseRecording = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state !== "recording") return;
    try {
      rec.pause();
      clearTimer();
      setRecordingState("paused");
    } catch {
      setErrorMsg("Pause is not supported by this browser recorder.");
    }
  };

  const handleResumeRecording = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state !== "paused") return;
    try {
      rec.resume();
      startTimer();
      setRecordingState("recording");
    } catch {
      setErrorMsg("Resume is not supported by this browser recorder.");
    }
  };

  const handleStopRecording = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state === "inactive") return;
    abortedRef.current = false;
    rec.stop();
  };

  const handleClearAudio = () => {
    releaseActiveRecording(true);
    setRecordingState("idle");
    setElapsedSec(0);
    setAudioFile(null);
    replacePreviewUrl(null);
    setCaptureResult(null);
    setErrorMsg(null);
  };

  const handleUploadFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setErrorMsg(null);
    setCaptureResult(null);

    if (file.size <= 0) {
      setErrorMsg("Selected audio file is empty.");
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      setErrorMsg("Audio file exceeds the 25 MB upload limit.");
      return;
    }

    releaseActiveRecording(true);
    setRecordingState("idle");
    setElapsedSec(0);
    setAudioFile(file);
    setSelectedMime(file.type || "audio/*");
    replacePreviewUrl(URL.createObjectURL(file));

    if (!lectureTitle.trim()) {
      const stripped = file.name.replace(/\.[^.]+$/, "").trim();
      if (stripped) setLectureTitle(stripped);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;

    if (recordingState !== "idle") {
      setErrorMsg("Stop the active recording before transcribing.");
      return;
    }
    if (!audioFile) {
      setErrorMsg("Record a lecture clip or choose an audio file first.");
      return;
    }
    if (audioFile.size > MAX_AUDIO_BYTES) {
      setErrorMsg("Audio clip exceeds the 25 MB upload limit.");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setCaptureResult(null);

    try {
      const formData = new FormData();
      formData.append("audio", audioFile);
      if (lectureTitle.trim()) {
        formData.append("title", lectureTitle.trim());
      }
      if (languageMode) {
        formData.append("languageMode", languageMode);
      }

      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/lecture-capture`,
        {
          method: "POST",
          body: formData,
        }
      );
      const data = (await res.json()) as Partial<LectureCaptureResponse> & {
        error?: string;
      };

      if (!res.ok || !data.source || !data.chunks || !data.artifacts || !data.session) {
        setErrorMsg(
          data.error || "Failed to transcribe and structure lecture recording."
        );
        return;
      }

      setCaptureResult(data as LectureCaptureResponse);
      onLectureIngested?.();
    } catch {
      setErrorMsg("Network error while uploading lecture recording.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      className="w-[calc(100vw-1.5rem)] max-w-2xl overflow-hidden"
    >
      <div className="flex max-h-[88dvh] flex-col overflow-hidden bg-[#faf8f5] text-[#1c1917]">
        {/* Header */}
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e5dfd5] bg-white px-6 py-4">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#fff7ed] text-[#9a3412] ring-1 ring-[#fed7aa]">
              <Radio className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1
                id={titleId}
                className="text-base font-semibold tracking-tight text-[#1c1917]"
                style={{ textWrap: "balance" }}
              >
                Live Lecture Audio Capture
              </h1>
              <p className="mt-0.5 text-xs text-[#57534e]">
                Record a live lecture or upload audio (up to 25 MB) to convert
                into study chunks, lecture notes, and flashcards.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close Live Lecture Recorder"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        {/* Body */}
        <form
          onSubmit={handleSubmit}
          className="flex-1 space-y-4 overflow-y-auto px-6 py-5"
        >
          {/* Recorder Panel */}
          <section className="rounded-xl border border-[#e5dfd5] bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wide text-[#57534e]">
                  Microphone Capture
                </h2>
                <p className="mt-0.5 text-xs text-[#57534e]">
                  {recordingState === "recording"
                    ? "Recording live audio…"
                    : recordingState === "paused"
                      ? "Recording paused"
                      : audioFile
                        ? "Audio clip ready for transcription"
                        : "Press Start to record with your microphone"}
                </p>
              </div>

              <div className="inline-flex items-center gap-2 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1 font-mono text-sm font-semibold text-[#1c1917]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    recordingState === "recording"
                      ? "animate-pulse bg-rose-600"
                      : recordingState === "paused"
                        ? "bg-amber-500"
                        : "bg-stone-400"
                  }`}
                  aria-hidden="true"
                />
                <span>{formatDuration(elapsedSec)}</span>
              </div>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              {recordingState === "idle" ? (
                <button
                  type="button"
                  onClick={() => void handleStartRecording()}
                  disabled={submitting}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#9a3412] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-50"
                >
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  {audioFile ? "Record New Clip" : "Start Recording"}
                </button>
              ) : (
                <>
                  {recordingState === "recording" ? (
                    <button
                      type="button"
                      onClick={handlePauseRecording}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950 transition-colors hover:bg-amber-100"
                    >
                      <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                      Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleResumeRecording}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-900 transition-colors hover:bg-teal-100"
                    >
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      Resume
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleStopRecording}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#292524]"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    Stop
                  </button>
                </>
              )}

              {audioFile && recordingState === "idle" && (
                <button
                  type="button"
                  onClick={handleClearAudio}
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs font-medium text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917] disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Discard Clip
                </button>
              )}
            </div>

            {/* Fallback Audio File Upload */}
            <div className="mt-4 border-t border-[#e5dfd5] pt-3.5">
              <label
                htmlFor={fileUploadId}
                className="mb-1.5 block text-xs font-medium text-[#44403c]"
              >
                Or upload an existing audio recording
              </label>
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  ref={fileInputRef}
                  id={fileUploadId}
                  name="audioFile"
                  type="file"
                  accept="audio/*"
                  onChange={handleUploadFileChange}
                  disabled={submitting}
                  className="block w-full max-w-sm text-xs text-[#57534e] file:mr-3 file:rounded-md file:border file:border-[#d6cbbd] file:bg-[#faf8f5] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-[#1c1917] hover:file:bg-[#f3efe9]"
                />
                <span className="inline-flex items-center gap-1 text-[11px] text-[#57534e]">
                  <Upload className="h-3 w-3" aria-hidden="true" />
                  webm, mp4/m4a, mp3, wav, ogg, aac, flac (max 25 MB)
                </span>
              </div>
            </div>

            {/* Audio Playback Preview */}
            {audioPreviewUrl && audioFile && (
              <div className="mt-4 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#1c1917]">
                    <FileAudio
                      className="h-4 w-4 text-[#9a3412]"
                      aria-hidden="true"
                    />
                    {audioFile.name}
                  </span>
                  <span className="font-mono text-[11px] text-[#57534e]">
                    {formatFileSize(audioFile.size)}
                    {selectedMime ? ` · ${selectedMime.split(";")[0]}` : ""}
                  </span>
                </div>
                <audio controls src={audioPreviewUrl} className="w-full" />
              </div>
            )}
          </section>

          {/* Metadata Controls */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={lectureTitleInputId}
                className="mb-1 block text-xs font-medium text-[#44403c]"
              >
                Lecture Title (optional)
              </label>
              <input
                id={lectureTitleInputId}
                name="title"
                type="text"
                maxLength={140}
                value={lectureTitle}
                onChange={(e) => setLectureTitle(e.target.value)}
                placeholder="e.g., Lecture 04 — Membrane Potential"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor={languageSelectId}
                className="mb-1 block text-xs font-medium text-[#44403c]"
              >
                Output Language Mode
              </label>
              <select
                id={languageSelectId}
                name="languageMode"
                value={languageMode}
                onChange={(e) => setLanguageMode(e.target.value)}
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              >
                {LANGUAGE_MODES.map((lang) => (
                  <option key={lang.id} value={lang.id}>
                    {lang.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
            >
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Success Summary */}
          {captureResult && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-2 rounded-xl border border-teal-200 bg-teal-50/80 p-4 text-xs text-teal-950"
            >
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2
                  className="h-4 w-4 shrink-0 text-teal-700"
                  aria-hidden="true"
                />
                <span>
                  Lecture transcribed &amp; ingested: {captureResult.source.title}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-teal-200/70 bg-white px-3 py-2">
                  <p className="font-semibold text-[#1c1917]">
                    {captureResult.chunks.length} Study{" "}
                    {captureResult.chunks.length === 1 ? "Chunk" : "Chunks"}
                  </p>
                  <ul className="mt-1 list-disc pl-4 text-[11px] text-[#57534e]">
                    {captureResult.chunks.slice(0, 4).map((c) => (
                      <li key={c.id} className="truncate">
                        {c.topic_title}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-lg border border-teal-200/70 bg-white px-3 py-2">
                  <p className="font-semibold text-[#1c1917]">
                    {captureResult.artifacts.length} AI Studio{" "}
                    {captureResult.artifacts.length === 1
                      ? "Artifact"
                      : "Artifacts"}
                  </p>
                  <ul className="mt-1 list-disc pl-4 text-[11px] text-[#57534e]">
                    {captureResult.artifacts.map((art) => (
                      <li key={art.id} className="truncate">
                        [{art.artifact_type === "flashcards" ? "Flashcards" : "Lecture Notes"}]{" "}
                        {art.title}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* Footer Submit */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              disabled={submitting}
              className="rounded-lg border border-[#d6cbbd] bg-white px-3.5 py-2 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:opacity-50"
            >
              Close
            </button>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#0d625b] disabled:opacity-55"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <BookOpenCheck className="h-4 w-4" aria-hidden="true" />
              )}
              {submitting
                ? "Transcribing & Structuring Lecture…"
                : "Transcribe & Convert to Study Chunks + Flashcards"}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
