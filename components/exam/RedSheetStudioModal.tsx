"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Download,
  FileSpreadsheet,
  FileText,
  Headphones,
  Layers,
  Loader2,
  Pause,
  Play,
  Printer,
  RefreshCw,
  Sparkles,
  Square,
  Volume2,
} from "lucide-react";
import { MarkdownView } from "@/components/MarkdownView";
import { ModalDialog } from "@/components/ModalDialog";
import type { SyllabusNodeWithRelations } from "@/types/study-studio-v6-5";
import type {
  AudioRevisionLanguage,
  AudioRevisionScript,
  RedSheetDocument,
} from "@/types/study-studio-v6-7";

export interface RedSheetStudioModalProps {
  open: boolean;
  onClose: () => void;
  trackId: string;
  trackTitle?: string;
  initialNodeId?: string | null;
}

const LANGUAGE_OPTIONS: Array<{
  id: AudioRevisionLanguage;
  label: string;
  speechLang: string;
  hint: string;
}> = [
  {
    id: "english",
    label: "English",
    speechLang: "en-IN",
    hint: "Crisp exam English",
  },
  {
    id: "hindi",
    label: "Hindi (हिंदी)",
    speechLang: "hi-IN",
    hint: "Devanagari + key terms",
  },
  {
    id: "hinglish",
    label: "Hinglish",
    speechLang: "en-IN",
    hint: "Conversational coaching",
  },
];

const SPEECH_RATES = [0.9, 1.0, 1.25, 1.5] as const;

type SpeechPlaybackState = "idle" | "playing" | "paused" | "unsupported";

function toSlugFilename(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "red-sheet";
}

function triggerBlobDownload(content: string, filename: string, mimeType: string) {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function countCsvDataRows(csv?: string): number {
  if (!csv) return 0;
  const lines = csv
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l) => l.trim().length > 0);
  return Math.max(0, lines.length - 1);
}

function splitScriptParagraphs(scriptText: string): string[] {
  return scriptText
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function isSpeechSynthesisAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function RedSheetStudioModal({
  open,
  onClose,
  trackId,
  trackTitle,
  initialNodeId = null,
}: RedSheetStudioModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Rapid Revision Red Sheet & Audio Studio"
      subtitle={
        trackTitle
          ? `1-page active recall sheet, Anki CSV export, and weak-node audio coaching for ${trackTitle}`
          : "Compile VIBGYOR highlights and corrective traps into a 1-page Red Sheet, Anki deck, and spoken revision audio"
      }
      maxWidthClass="max-w-5xl"
    >
      {open ? (
        <RedSheetStudioContent
          key={`${trackId}:${initialNodeId ?? "track"}`}
          trackId={trackId}
          trackTitle={trackTitle}
          initialNodeId={initialNodeId}
        />
      ) : null}
    </ModalDialog>
  );
}

function RedSheetStudioContent({
  trackId,
  trackTitle,
  initialNodeId,
}: Omit<RedSheetStudioModalProps, "open" | "onClose">) {
  const [redSheets, setRedSheets] = useState<RedSheetDocument[]>([]);
  const [nodes, setNodes] = useState<SyllabusNodeWithRelations[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedNodeId, setSelectedNodeId] = useState<string>(
    initialNodeId ?? ""
  );
  const [language, setLanguage] = useState<AudioRevisionLanguage>("hinglish");
  const [customTitle, setCustomTitle] = useState("");
  const [activeSheetId, setActiveSheetId] = useState<string | null>(null);

  const [compiling, setCompiling] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);

  const [audioScript, setAudioScript] = useState<AudioRevisionScript | null>(
    null
  );
  const [generatingAudio, setGeneratingAudio] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);

  const [speechState, setSpeechState] = useState<SpeechPlaybackState>(() =>
    isSpeechSynthesisAvailable() ? "idle" : "unsupported"
  );
  const [speechRate, setSpeechRate] = useState<number>(1.0);
  const [activeParaIdx, setActiveParaIdx] = useState<number>(0);

  const speechRunIdRef = useRef(0);
  const mountedRef = useRef(true);

  const stopSpeech = useCallback(() => {
    speechRunIdRef.current += 1;
    if (isSpeechSynthesisAvailable()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore headless or restricted browser speechSynthesis errors
      }
    }
    if (mountedRef.current) {
      setSpeechState(isSpeechSynthesisAvailable() ? "idle" : "unsupported");
      setActiveParaIdx(0);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      speechRunIdRef.current += 1;
      if (isSpeechSynthesisAvailable()) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore cleanup errors
        }
      }
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    const encodedId = encodeURIComponent(trackId);
    const sheetsReq = fetch(`/api/tracks/${encodedId}/red-sheets`, {
      signal: controller.signal,
    }).then(async (res) => {
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          payload?.error || `Failed to load Red Sheets (${res.status})`
        );
      }
      return (await res.json()) as { redSheets?: RedSheetDocument[] };
    });

    const syllabusReq = fetch(`/api/tracks/${encodedId}/syllabus`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return { flatNodes: [] as SyllabusNodeWithRelations[] };
        return (await res.json()) as {
          flatNodes?: SyllabusNodeWithRelations[];
        };
      })
      .catch(() => ({ flatNodes: [] as SyllabusNodeWithRelations[] }));

    void Promise.all([sheetsReq, syllabusReq])
      .then(([sheetsData, syllabusData]) => {
        if (!active) return;
        const loadedSheets = Array.isArray(sheetsData.redSheets)
          ? sheetsData.redSheets
          : [];
        const loadedNodes = Array.isArray(syllabusData.flatNodes)
          ? syllabusData.flatNodes
          : [];

        setRedSheets(loadedSheets);
        setNodes(loadedNodes);

        if (loadedSheets.length > 0) {
          const preferred = initialNodeId
            ? loadedSheets.find((s) => s.syllabus_node_id === initialNodeId) ??
              loadedSheets[0]
            : loadedSheets[0];
          setActiveSheetId(preferred.id);
          if (
            preferred.audio_language === "english" ||
            preferred.audio_language === "hindi" ||
            preferred.audio_language === "hinglish"
          ) {
            setLanguage(preferred.audio_language);
          }
          if (preferred.audio_summary_script) {
            setAudioScript({
              trackId,
              redSheetId: preferred.id,
              title: preferred.title,
              language:
                preferred.audio_language === "english" ||
                preferred.audio_language === "hindi" ||
                preferred.audio_language === "hinglish"
                  ? preferred.audio_language
                  : "hinglish",
              scriptText: preferred.audio_summary_script,
              estimatedDurationMinutes: Math.max(
                1,
                Math.round(
                  (preferred.audio_summary_script.split(/\s+/).length / 135) *
                    10
                ) / 10
              ),
              focusNodeIds: preferred.syllabus_node_id
                ? [preferred.syllabus_node_id]
                : [],
              focusNodeTitles: preferred.node_title ? [preferred.node_title] : [],
              highlightsIncluded: preferred.source_highlight_ids?.length ?? 0,
              audioUrl: null,
              generatedAt: preferred.updated_at,
              mode: "deterministic",
            });
          }
        }

        setLoadError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setLoadError(
          err instanceof Error ? err.message : "Could not load Red Sheets."
        );
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [trackId, initialNodeId]);

  const activeSheet = useMemo(
    () =>
      redSheets.find((s) => s.id === activeSheetId) ?? redSheets[0] ?? null,
    [redSheets, activeSheetId]
  );

  const leafOrSelectableNodes = useMemo(() => {
    const parentIds = new Set(
      nodes.map((n) => n.parent_id).filter((id): id is string => Boolean(id))
    );
    return [...nodes].sort((a, b) => {
      const aIsLeaf = parentIds.has(a.id) ? 1 : 0;
      const bIsLeaf = parentIds.has(b.id) ? 1 : 0;
      if (aIsLeaf !== bIsLeaf) return aIsLeaf - bIsLeaf;
      return b.weight - a.weight;
    });
  }, [nodes]);

  const ankiCardCount = useMemo(
    () => countCsvDataRows(activeSheet?.anki_csv),
    [activeSheet]
  );

  const scriptParagraphs = useMemo(
    () => (audioScript ? splitScriptParagraphs(audioScript.scriptText) : []),
    [audioScript]
  );

  async function handleCompileRedSheet() {
    if (compiling) return;
    setCompiling(true);
    setCompileError(null);
    stopSpeech();

    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/red-sheets`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            syllabusNodeId: selectedNodeId || null,
            title: customTitle.trim() || undefined,
            audioLanguage: language,
          }),
        }
      );

      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          payload?.error || `Failed to compile Red Sheet (${res.status})`
        );
      }

      const data = (await res.json()) as { redSheet: RedSheetDocument };
      const compiled = data.redSheet;

      setRedSheets((prev) => {
        const filtered = prev.filter((s) => s.id !== compiled.id);
        return [compiled, ...filtered];
      });
      setActiveSheetId(compiled.id);
    } catch (err) {
      setCompileError(
        err instanceof Error
          ? err.message
          : "Could not compile Red Sheet."
      );
    } finally {
      setCompiling(false);
    }
  }

  async function handleGenerateAudioRevision() {
    if (generatingAudio) return;
    setGeneratingAudio(true);
    setAudioError(null);
    stopSpeech();

    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/audio-revision`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            redSheetId: activeSheet?.id ?? null,
            language,
            maxMinutes: 4,
          }),
        }
      );

      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          payload?.error || `Failed to generate audio revision (${res.status})`
        );
      }

      const data = (await res.json()) as { audioScript: AudioRevisionScript };
      setAudioScript(data.audioScript);

      if (data.audioScript.redSheetId) {
        setRedSheets((prev) =>
          prev.map((sheet) =>
            sheet.id === data.audioScript.redSheetId
              ? {
                  ...sheet,
                  audio_summary_script: data.audioScript.scriptText,
                  audio_language: data.audioScript.language,
                }
              : sheet
          )
        );
      }
    } catch (err) {
      setAudioError(
        err instanceof Error
          ? err.message
          : "Could not generate audio revision script."
      );
    } finally {
      setGeneratingAudio(false);
    }
  }

  const startSpeakingFrom = useCallback(
    (startIndex: number, rate: number) => {
      if (!audioScript || !isSpeechSynthesisAvailable()) {
        setSpeechState("unsupported");
        return;
      }

      const paragraphs = splitScriptParagraphs(audioScript.scriptText);
      if (paragraphs.length === 0) return;

      const runId = ++speechRunIdRef.current;
      try {
        window.speechSynthesis.cancel();
      } catch {
        setSpeechState("unsupported");
        return;
      }

      const targetLang =
        LANGUAGE_OPTIONS.find((l) => l.id === audioScript.language)
          ?.speechLang || "en-IN";
      let idx = Math.max(0, Math.min(startIndex, paragraphs.length - 1));
      setSpeechState("playing");

      const speakNext = () => {
        if (!mountedRef.current || speechRunIdRef.current !== runId) return;
        if (idx >= paragraphs.length) {
          setSpeechState("idle");
          setActiveParaIdx(0);
          return;
        }

        setActiveParaIdx(idx);
        try {
          const utterance = new SpeechSynthesisUtterance(paragraphs[idx]);
          utterance.lang = targetLang;
          utterance.rate = rate;
          utterance.onend = () => {
            if (!mountedRef.current || speechRunIdRef.current !== runId) return;
            idx += 1;
            speakNext();
          };
          utterance.onerror = () => {
            if (!mountedRef.current || speechRunIdRef.current !== runId) return;
            setSpeechState("idle");
          };
          window.speechSynthesis.speak(utterance);
        } catch {
          setSpeechState("unsupported");
        }
      };

      speakNext();
    },
    [audioScript]
  );

  function handleTogglePlayPause() {
    if (!audioScript) return;
    if (!isSpeechSynthesisAvailable()) {
      setSpeechState("unsupported");
      return;
    }

    if (speechState === "playing") {
      try {
        window.speechSynthesis.pause();
        setSpeechState("paused");
      } catch {
        stopSpeech();
      }
      return;
    }

    if (speechState === "paused") {
      try {
        window.speechSynthesis.resume();
        setSpeechState("playing");
      } catch {
        startSpeakingFrom(activeParaIdx, speechRate);
      }
      return;
    }

    startSpeakingFrom(0, speechRate);
  }

  function handleRateChange(nextRate: number) {
    setSpeechRate(nextRate);
    if (speechState === "playing") {
      startSpeakingFrom(activeParaIdx, nextRate);
    }
  }

  function handleSelectSheet(sheet: RedSheetDocument) {
    stopSpeech();
    setActiveSheetId(sheet.id);
    if (
      sheet.audio_language === "english" ||
      sheet.audio_language === "hindi" ||
      sheet.audio_language === "hinglish"
    ) {
      setLanguage(sheet.audio_language);
    }
    if (sheet.audio_summary_script) {
      setAudioScript({
        trackId,
        redSheetId: sheet.id,
        title: sheet.title,
        language:
          sheet.audio_language === "english" ||
          sheet.audio_language === "hindi" ||
          sheet.audio_language === "hinglish"
            ? sheet.audio_language
            : "hinglish",
        scriptText: sheet.audio_summary_script,
        estimatedDurationMinutes: Math.max(
          1,
          Math.round(
            (sheet.audio_summary_script.split(/\s+/).length / 135) * 10
          ) / 10
        ),
        focusNodeIds: sheet.syllabus_node_id ? [sheet.syllabus_node_id] : [],
        focusNodeTitles: sheet.node_title ? [sheet.node_title] : [],
        highlightsIncluded: sheet.source_highlight_ids?.length ?? 0,
        audioUrl: null,
        generatedAt: sheet.updated_at,
        mode: "deterministic",
      });
    } else {
      setAudioScript(null);
    }
  }

  function handleExportMarkdown() {
    if (!activeSheet) return;
    triggerBlobDownload(
      activeSheet.markdown_content,
      `${toSlugFilename(activeSheet.title)}.md`,
      "text/markdown;charset=utf-8"
    );
  }

  function handleExportAnkiCsv() {
    if (!activeSheet) return;
    triggerBlobDownload(
      activeSheet.anki_csv || "Front,Back,Tags\r\n",
      `${toSlugFilename(activeSheet.title)}-anki.csv`,
      "text/csv;charset=utf-8"
    );
  }

  function handlePrint() {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      try {
        window.print();
      } catch {
        // ignore print errors in headless environments
      }
    }
  }

  return (
    <div className="space-y-5 text-[#1c1917]">
      {/* Top Compiler Controls */}
      <section className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 space-y-3.5 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
              Compile 1-Page Rapid Revision Red Sheet
            </h2>
            <p className="mt-0.5 text-xs text-[#57534e]">
              Synthesizes Red/Orange/Yellow VIBGYOR highlights, corrective error
              traps, and linked Current Affairs into a printable sheet + Anki CSV.
            </p>
          </div>
          {trackTitle ? (
            <span className="rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#57534e]">
              {trackTitle}
            </span>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="md:col-span-5">
            <label
              htmlFor="red-sheet-node-select"
              className="block text-[11px] font-medium text-[#57534e]"
            >
              Scope (Track-Wide or Syllabus Node)
            </label>
            <select
              id="red-sheet-node-select"
              value={selectedNodeId}
              onChange={(e) => setSelectedNodeId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            >
              <option value="">Track-Wide Red Sheet (All Subjects)</option>
              {leafOrSelectableNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title} (M{n.maturity_level} · wt {Math.round(n.weight)})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <span className="block text-[11px] font-medium text-[#57534e]">
              Audio & Revision Language
            </span>
            <div
              role="radiogroup"
              aria-label="Audio revision language"
              className="mt-1 grid grid-cols-3 gap-1 rounded-lg border border-[#e5dfd5] bg-white p-1"
            >
              {LANGUAGE_OPTIONS.map((opt) => {
                const active = language === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setLanguage(opt.id)}
                    title={opt.hint}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                      active
                        ? "bg-[#9a3412] text-white"
                        : "text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917]"
                    }`}
                  >
                    {opt.id === "hindi" ? "Hindi" : opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="md:col-span-3">
            <label
              htmlFor="red-sheet-title-input"
              className="block text-[11px] font-medium text-[#57534e]"
            >
              Sheet Title (optional)
            </label>
            <input
              id="red-sheet-title-input"
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="Auto-named from scope"
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={compiling}
              onClick={handleCompileRedSheet}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {compiling ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {compiling
                ? "Compiling Red Sheet…"
                : activeSheet
                  ? "Compile / Refresh 1-Page Red Sheet"
                  : "Compile 1-Page Red Sheet"}
            </button>

            <button
              type="button"
              disabled={generatingAudio}
              onClick={handleGenerateAudioRevision}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#115e59] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {generatingAudio ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Headphones className="h-3.5 w-3.5" />
              )}
              {generatingAudio
                ? "Generating Audio Script…"
                : `Generate Audio (${language === "hindi" ? "Hindi" : language === "hinglish" ? "Hinglish" : "English"})`}
            </button>
          </div>

          {activeSheet ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleExportMarkdown}
                className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:border-[#9a3412]/40 hover:bg-[#fff7ed]"
              >
                <FileText className="h-3.5 w-3.5 text-[#9a3412]" />
                Export .md
              </button>
              <button
                type="button"
                onClick={handleExportAnkiCsv}
                className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:border-[#0f766e]/40 hover:bg-teal-50"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-[#0f766e]" />
                Anki CSV ({ankiCardCount})
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
              >
                <Printer className="h-3.5 w-3.5 text-[#57534e]" />
                Print / PDF
              </button>
            </div>
          ) : null}
        </div>
      </section>

      {loadError ? (
        <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      ) : null}

      {compileError ? (
        <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{compileError}</span>
        </div>
      ) : null}

      {audioError ? (
        <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{audioError}</span>
        </div>
      ) : null}

      {/* Saved Sheets Selector Strip */}
      {redSheets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 print:hidden">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#57534e]">
            <Layers className="h-3.5 w-3.5 text-[#9a3412]" />
            Saved Sheets ({redSheets.length}):
          </span>
          {redSheets.map((sheet) => {
            const isSelected = activeSheet?.id === sheet.id;
            return (
              <button
                key={sheet.id}
                type="button"
                onClick={() => handleSelectSheet(sheet)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  isSelected
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                {sheet.node_title || sheet.title}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Audio Revision Script & SpeechSynthesis Player */}
      {audioScript ? (
        <section className="rounded-xl border border-[#0f766e]/30 bg-[#f4fbfa] p-4 space-y-3 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0f766e]">
                  <Volume2 className="h-4 w-4" />
                  {audioScript.title}
                </span>
                <span className="rounded-full border border-teal-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                  ~{audioScript.estimatedDurationMinutes} min ·{" "}
                  {audioScript.mode === "ai_enriched"
                    ? "AI Polished"
                    : "Offline Script"}
                </span>
                <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                  {audioScript.highlightsIncluded} highlights
                </span>
              </div>
              {audioScript.focusNodeTitles.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <span className="text-[11px] text-[#57534e]">
                    Weak-node focus:
                  </span>
                  {audioScript.focusNodeTitles.map((title) => (
                    <span
                      key={title}
                      className="rounded-md border border-teal-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#1c1917]"
                    >
                      {title}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={speechState === "unsupported"}
                onClick={handleTogglePlayPause}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {speechState === "playing" ? (
                  <>
                    <Pause className="h-3.5 w-3.5" />
                    Pause
                  </>
                ) : speechState === "paused" ? (
                  <>
                    <Play className="h-3.5 w-3.5" />
                    Resume
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" />
                    Play Audio
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={speechState === "idle" || speechState === "unsupported"}
                onClick={stopSpeech}
                aria-label="Stop audio playback"
                className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5] disabled:opacity-40"
              >
                <Square className="h-3 w-3" />
                Stop
              </button>

              <div className="flex items-center gap-0.5 rounded-lg border border-[#e5dfd5] bg-white p-0.5">
                {SPEECH_RATES.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => handleRateChange(rate)}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      speechRate === rate
                        ? "bg-[#0f766e] text-white"
                        : "text-[#57534e] hover:bg-[#faf8f5]"
                    }`}
                  >
                    {rate}x
                  </button>
                ))}
              </div>
            </div>
          </div>

          {speechState === "unsupported" ? (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
              Browser Speech Synthesis is unavailable in this environment. You
              can still read and rehearse the full spoken script below.
            </p>
          ) : null}

          <div className="max-h-52 space-y-2 overflow-y-auto rounded-lg border border-[#e5dfd5] bg-white p-3 text-xs leading-relaxed text-[#1c1917]">
            {scriptParagraphs.map((para, idx) => {
              const isActive =
                (speechState === "playing" || speechState === "paused") &&
                activeParaIdx === idx;
              return (
                <p
                  key={idx}
                  className={`rounded px-2 py-1 transition-colors ${
                    isActive
                      ? "border-l-2 border-[#0f766e] bg-[#f4fbfa] font-medium"
                      : ""
                  }`}
                >
                  {para}
                </p>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Main 1-Page Printable Red Sheet Preview */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] py-12 text-xs text-[#57534e]">
          <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
          Loading Rapid Revision Red Sheets…
        </div>
      ) : activeSheet ? (
        <article className="rounded-xl border border-[#e5dfd5] bg-[#fffefb] p-5 shadow-xs print:border-none print:p-0 print:shadow-none">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] pb-2.5 print:hidden">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1c1917]">
                <BookOpen className="h-3.5 w-3.5 text-[#9a3412]" />
                {activeSheet.title}
              </span>
              <span className="rounded-full border border-orange-200 bg-[#fff7ed] px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                {activeSheet.source_highlight_ids?.length ?? 0} highlights
              </span>
              <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                {activeSheet.source_action_ids?.length ?? 0} corrective traps
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={compiling}
                onClick={handleCompileRedSheet}
                className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#57534e] hover:text-[#1c1917]"
              >
                <RefreshCw className="h-3 w-3" />
                Recompile
              </button>
              <button
                type="button"
                onClick={handleExportAnkiCsv}
                className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 py-1 text-[11px] font-semibold text-[#0f766e] hover:bg-teal-100"
              >
                <Download className="h-3 w-3" />
                Anki CSV
              </button>
            </div>
          </div>

          <MarkdownView
            content={activeSheet.markdown_content}
            variant="companion"
          />
        </article>
      ) : (
        <div className="rounded-xl border border-dashed border-[#d6cfc4] bg-[#faf8f5] px-6 py-10 text-center">
          <BookOpen className="mx-auto h-7 w-7 text-[#9a3412]/70" />
          <h3 className="mt-2.5 text-sm font-semibold text-[#1c1917]">
            No Rapid Revision Red Sheet compiled yet
          </h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-[#57534e]">
            Click <strong>Compile 1-Page Red Sheet</strong> above to synthesize
            your VIBGYOR highlights, corrective error traps, and Current Affairs
            links into a printable sheet and Anki deck.
          </p>
        </div>
      )}
    </div>
  );
}
