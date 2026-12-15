"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  GraduationCap,
  Loader2,
  Play,
  Send,
  Timer,
} from "lucide-react";
import { MarkdownView } from "./MarkdownView";
import { BLOOM_LEVELS, BLOOM_MAP } from "@/lib/domains";
import type {
  BloomLevel,
  Chunk,
  Evaluation,
  EvaluationDifficulty,
  EvaluationQuestion,
} from "@/lib/types";
import type { StudyMaterial } from "@/types/study-studio-v4";

interface EvaluateTabProps {
  subjectId: string;
  chunks: Chunk[];
  materials?: StudyMaterial[];
  evaluations: Evaluation[];
  selectedEvaluationId: string | null;
  onSelectEvaluationId: (id: string | null) => void;
  onWorkspaceRefresh: () => Promise<void>;
  onJumpToChunk: (chunkId: string) => void;
  onMissingApiKey: () => void;
  onError: (msg: string) => void;
  prefill?: {
    chunkIds: string[];
    bloomLevels: BloomLevel[];
    title?: string;
    nonce: number;
  } | null;
}

function formatDuration(totalSec: number): string {
  const abs = Math.max(0, Math.floor(Math.abs(totalSec)));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function EvaluateTab({
  subjectId,
  chunks,
  materials = [],
  evaluations,
  selectedEvaluationId,
  onSelectEvaluationId,
  onWorkspaceRefresh,
  onJumpToChunk,
  onMissingApiKey,
  onError,
  prefill,
}: EvaluateTabProps) {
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

  // Builder form state
  const [selectedChunkIds, setSelectedChunkIds] = useState<string[]>(() =>
    activeChunks
      .filter(
        (c) =>
          c.status === "supposedly_consumed" || c.status === "needs_review"
      )
      .map((c) => c.id)
  );
  const effectiveSelectedChunkIds = useMemo(
    () => selectedChunkIds.filter((id) => activeChunkIdSet.has(id)),
    [selectedChunkIds, activeChunkIdSet]
  );
  const [bloomLevels, setBloomLevels] = useState<BloomLevel[]>([
    "understand",
    "apply",
    "analyze",
  ]);
  const [difficulty, setDifficulty] = useState<EvaluationDifficulty>("medium");
  const [questionCount, setQuestionCount] = useState(5);
  const [plannedMinutes, setPlannedMinutes] = useState(10);
  const [customTitle, setCustomTitle] = useState("");
  const [generating, setGenerating] = useState(false);

  // Active exam/review state
  const [activeEval, setActiveEval] = useState<Evaluation | null>(null);
  const [prevPrefillNonce, setPrevPrefillNonce] = useState<number | null>(
    prefill?.nonce ?? null
  );
  if (prefill && prefill.nonce !== prevPrefillNonce) {
    setPrevPrefillNonce(prefill.nonce);
    setSelectedChunkIds(prefill.chunkIds);
    if (prefill.bloomLevels.length > 0) {
      setBloomLevels(prefill.bloomLevels);
    }
    if (prefill.title !== undefined) {
      setCustomTitle(prefill.title);
    }
    setActiveEval(null);
  }
  const [questions, setQuestions] = useState<EvaluationQuestion[]>([]);
  const [loadingEval, setLoadingEval] = useState(false);
  const [currentQIdx, setCurrentQIdx] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [overtimeAcknowledged, setOvertimeAcknowledged] = useState(false);
  const [autosaveStatus, setAutosaveStatus] = useState<
    "idle" | "saving" | "saved"
  >("idle");
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const photoInputRef = useRef<HTMLInputElement>(null);
  const answerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const elapsedRef = useRef(0);
  const questionsRef = useRef<EvaluationQuestion[]>([]);
  useEffect(() => {
    questionsRef.current = questions;
  }, [questions]);

  useEffect(() => {
    return () => {
      if (answerTimerRef.current) {
        clearTimeout(answerTimerRef.current);
      }
    };
  }, []);

  const displayedEval =
    selectedEvaluationId && activeEval?.id === selectedEvaluationId
      ? activeEval
      : null;

  // Group syllabus chunks by chapter
  const chapterGroups = useMemo(() => {
    const groups: { chapter: string; items: Chunk[] }[] = [];
    for (const c of chunks) {
      const last = groups[groups.length - 1];
      if (last && last.chapter === c.chapter_title) {
        last.items.push(c);
      } else {
        groups.push({ chapter: c.chapter_title, items: [c] });
      }
    }
    return groups;
  }, [chunks]);

  // Load evaluation details when selectedEvaluationId changes
  useEffect(() => {
    if (!selectedEvaluationId) {
      return;
    }
    let cancelled = false;
    fetch(`/api/evaluations/${selectedEvaluationId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            evaluation: Evaluation;
            questions: EvaluationQuestion[];
          } | null
        ) => {
          if (cancelled || !data) return;
          setActiveEval(data.evaluation);
          setQuestions(data.questions);
          setCurrentQIdx(0);
          const wallElapsed = Math.max(
            data.evaluation.actual_duration_sec,
            Math.floor(
              (Date.now() - new Date(data.evaluation.started_at).getTime()) /
                1000
            )
          );
          const nextElapsed =
            data.evaluation.status === "in_progress"
              ? wallElapsed
              : data.evaluation.actual_duration_sec;
          elapsedRef.current = nextElapsed;
          setElapsedSec(nextElapsed);
          setOvertimeAcknowledged(false);
          setLoadingEval(false);
        }
      )
      .catch(() => {
        if (!cancelled) setLoadingEval(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedEvaluationId]);

  // Live countdown & per-question timer when evaluation is in_progress
  useEffect(() => {
    if (!activeEval || activeEval.status !== "in_progress") return;
    const interval = setInterval(() => {
      setElapsedSec((prev) => {
        const next = prev + 1;
        elapsedRef.current = next;
        return next;
      });
      setQuestions((prev) =>
        prev.map((q, idx) =>
          idx === currentQIdx
            ? { ...q, time_spent_sec: q.time_spent_sec + 1 }
            : q
        )
      );
    }, 1000);
    return () => clearInterval(interval);
  }, [activeEval, currentQIdx]);

  // Periodic elapsed duration sync every 15s while in_progress
  useEffect(() => {
    if (!activeEval || activeEval.status !== "in_progress") return;
    const syncTimer = setInterval(() => {
      const q = questionsRef.current[currentQIdx];
      if (q) {
        fetch(`/api/evaluations/${activeEval.id}/answer`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question_id: q.id,
            user_answer_text: q.user_answer_text,
            time_spent_sec: q.time_spent_sec,
            actual_duration_sec: elapsedRef.current,
          }),
        }).catch(() => {});
      }
    }, 15000);
    return () => clearInterval(syncTimer);
  }, [activeEval, currentQIdx]);

  const persistQuestionAnswer = useCallback(
    async (q: EvaluationQuestion, currentElapsed: number) => {
      if (!activeEval) return;
      setAutosaveStatus("saving");
      try {
        const res = await fetch(`/api/evaluations/${activeEval.id}/answer`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question_id: q.id,
            user_answer_text: q.user_answer_text,
            time_spent_sec: q.time_spent_sec,
            actual_duration_sec: currentElapsed,
          }),
        });
        if (res.ok) {
          setAutosaveStatus("saved");
        }
      } catch {
        setAutosaveStatus("idle");
      }
    },
    [activeEval]
  );

  function handleAnswerChange(questionId: string, nextText: string) {
    setQuestions((prev) =>
      prev.map((q) =>
        q.id === questionId ? { ...q, user_answer_text: nextText } : q
      )
    );
    if (answerTimerRef.current) clearTimeout(answerTimerRef.current);
    setAutosaveStatus("saving");
    answerTimerRef.current = setTimeout(() => {
      const latestQ = questionsRef.current.find((q) => q.id === questionId);
      if (latestQ) {
        void persistQuestionAnswer(latestQ, elapsedRef.current);
      }
    }, 650);
  }

  function handleSelectMcqOption(questionId: string, optionText: string) {
    const updated = questions.map((q) =>
      q.id === questionId ? { ...q, user_answer_text: optionText } : q
    );
    setQuestions(updated);
    const target = updated.find((q) => q.id === questionId);
    if (target) {
      void persistQuestionAnswer(target, elapsedSec);
    }
  }

  function handleSwitchQuestion(nextIdx: number) {
    const curr = questions[currentQIdx];
    if (curr && activeEval?.status === "in_progress") {
      void persistQuestionAnswer(curr, elapsedSec);
    }
    setCurrentQIdx(nextIdx);
  }

  async function handleStartTest(e: React.FormEvent) {
    e.preventDefault();
    if (effectiveSelectedChunkIds.length === 0) {
      onError("Select at least one active syllabus chunk.");
      return;
    }
    if (bloomLevels.length === 0) {
      onError("Select at least one Bloom's Taxonomy level.");
      return;
    }

    setGenerating(true);
    try {
      const res = await fetch(`/api/subjects/${subjectId}/evaluations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: customTitle.trim() || undefined,
          chunk_ids: effectiveSelectedChunkIds,
          bloom_levels: bloomLevels,
          difficulty,
          question_count: questionCount,
          planned_duration_min: plannedMinutes,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onMissingApiKey();
          return;
        }
        throw new Error(data.error || "Failed to generate Bloom's test.");
      }

      setActiveEval(data.evaluation);
      setQuestions(data.questions);
      setCurrentQIdx(0);
      elapsedRef.current = 0;
      setElapsedSec(0);
      setOvertimeAcknowledged(false);
      onSelectEvaluationId(data.evaluation.id);
      await onWorkspaceRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to start test.");
    } finally {
      setGenerating(false);
    }
  }

  async function handleSubmitEvaluation(isOvertimeSubmission: boolean) {
    if (!activeEval || submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/evaluations/${activeEval.id}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actual_duration_sec: elapsedSec,
          overtime: isOvertimeSubmission,
          answers: questions.map((q) => ({
            question_id: q.id,
            user_answer_text: q.user_answer_text,
            time_spent_sec: q.time_spent_sec,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onMissingApiKey();
          return;
        }
        throw new Error(data.error || "Failed to grade evaluation.");
      }
      setActiveEval(data.evaluation);
      setQuestions(data.questions);
      await onWorkspaceRefresh();
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Failed to submit evaluation."
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleHandwrittenAnswerUpload(
    e: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const currQ = questions[currentQIdx];
    if (!file || !currQ || !activeEval) return;

    setUploadingPhoto(true);
    try {
      const fd = new FormData();
      fd.append("question_id", currQ.id);
      fd.append("file", file);
      const res = await fetch(`/api/evaluations/${activeEval.id}/answer`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          onMissingApiKey();
          return;
        }
        throw new Error(data.error || "Failed to OCR handwritten answer.");
      }
      setQuestions((prev) =>
        prev.map((q) => (q.id === currQ.id ? data.question : q))
      );
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : "Failed to upload handwritten answer."
      );
    } finally {
      setUploadingPhoto(false);
    }
  }

  // Loading selected evaluation
  if (selectedEvaluationId && loadingEval && !displayedEval) {
    return (
      <div className="flex items-center gap-2 p-8 text-sm text-[#57534e]">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading evaluation…
      </div>
    );
  }

  // VIEW A: TIMED EXAM RUNNER (when displayedEval.status === 'in_progress')
  if (displayedEval && displayedEval.status === "in_progress") {
    const remainingSec = displayedEval.planned_duration_sec - elapsedSec;
    const isOvertime = remainingSec < 0;
    const currQ = questions[currentQIdx];
    const answeredCount = questions.filter(
      (q) => q.user_answer_text.trim().length > 0
    ).length;

    return (
      <div className="mx-auto max-w-3xl space-y-5">
        {/* Top Exam Status Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
              Timed Evaluation · {displayedEval.difficulty}
            </p>
            <h2 className="text-base font-semibold text-[#1c1917]">
              {displayedEval.title}
            </h2>
            <p className="mt-0.5 text-xs text-[#57534e]">
              {answeredCount} of {questions.length} answered ·{" "}
              {autosaveStatus === "saving"
                ? "Autosaving…"
                : autosaveStatus === "saved"
                  ? "Autosaved"
                  : "Progress autosaved"}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 font-mono text-sm font-semibold ${
                isOvertime
                  ? "border-rose-300 bg-rose-50 text-rose-800"
                  : remainingSec <= 60
                    ? "border-amber-300 bg-amber-50 text-amber-900"
                    : "border-[#d6cbbd] bg-white text-[#1c1917]"
              }`}
            >
              <Timer className="h-4 w-4" />
              {isOvertime
                ? `+${formatDuration(remainingSec)} OVERTIME`
                : formatDuration(remainingSec)}
            </div>

            <button
              type="button"
              onClick={() => handleSubmitEvaluation(isOvertime)}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Submit &amp; Grade
            </button>
          </div>
        </div>

        {/* Overtime Gate Banner */}
        {isOvertime && !overtimeAcknowledged && (
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 p-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5 text-xs text-rose-900">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">
                  Planned time ({Math.round(displayedEval.planned_duration_sec / 60)}m) has elapsed.
                </p>
                <p className="mt-0.5">
                  Submit now for an on-time record, or continue in explicit
                  overtime so your Time Value Score stays honest.
                </p>
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => handleSubmitEvaluation(true)}
                disabled={submitting}
                className="rounded-lg bg-rose-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-900"
              >
                Submit Now
              </button>
              <button
                type="button"
                onClick={() => setOvertimeAcknowledged(true)}
                className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100"
              >
                Record Overtime
              </button>
            </div>
          </div>
        )}

        {/* Question Stepper Pills */}
        <div className="flex flex-wrap gap-1.5">
          {questions.map((q, idx) => {
            const isCurrent = idx === currentQIdx;
            const hasAns = q.user_answer_text.trim().length > 0;
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => handleSwitchQuestion(idx)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  isCurrent
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : hasAns
                      ? "border-teal-200 bg-teal-50 text-teal-800"
                      : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <span>Q{idx + 1}</span>
                <span className="text-[10px] capitalize opacity-75">
                  {q.bloom_level}
                </span>
              </button>
            );
          })}
        </div>

        {/* Active Question Card */}
        {currQ && (
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-5 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f3efe9] pb-3">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                    BLOOM_MAP[currQ.bloom_level]?.badgeClass || ""
                  }`}
                >
                  {currQ.bloom_level}
                </span>
                <span className="rounded bg-[#f3efe9] px-2 py-0.5 text-[11px] font-medium uppercase text-[#57534e]">
                  {currQ.question_type.replace("_", " ")}
                </span>
                {currQ.chunk_topic_title && (
                  <span className="text-xs text-[#78716c]">
                    Source: {currQ.chunk_topic_title}
                  </span>
                )}
              </div>

              <span className="inline-flex items-center gap-1 font-mono text-xs text-[#57534e]">
                <Clock className="h-3.5 w-3.5" />
                {formatDuration(currQ.time_spent_sec)} on Q{currentQIdx + 1}
              </span>
            </div>

            <div className="mt-4">
              <MarkdownView
                content={currQ.prompt_markdown}
                variant="editorial"
              />
            </div>

            {/* Answer Area */}
            <div className="mt-5 space-y-3">
              {currQ.question_type === "mcq" && currQ.options ? (
                <fieldset className="space-y-2">
                  <legend className="text-xs font-medium text-[#57534e]">
                    Choose the best answer
                  </legend>
                  {currQ.options.map((opt, oIdx) => {
                    const checked = currQ.user_answer_text === opt;
                    return (
                      <label
                        key={oIdx}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm transition-colors ${
                          checked
                            ? "border-[#9a3412] bg-[#fff7ed] text-[#1c1917]"
                            : "border-[#e5dfd5] bg-[#faf8f5]/50 text-[#44403c] hover:bg-[#faf8f5]"
                        }`}
                      >
                        <input
                          type="radio"
                          name={`mcq-${currQ.id}`}
                          value={opt}
                          checked={checked}
                          onChange={() =>
                            handleSelectMcqOption(currQ.id, opt)
                          }
                          className="mt-1 accent-[#9a3412]"
                        />
                        <span>{opt}</span>
                      </label>
                    );
                  })}
                </fieldset>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={`ans-${currQ.id}`}
                      className="text-xs font-medium text-[#57534e]"
                    >
                      Your Answer (Markdown supported, autosaved)
                    </label>
                    <button
                      type="button"
                      onClick={() => photoInputRef.current?.click()}
                      disabled={uploadingPhoto}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
                    >
                      {uploadingPhoto ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Camera className="h-3.5 w-3.5 text-[#0f766e]" />
                      )}
                      Upload Handwritten Answer (OCR)
                    </button>
                    <input
                      ref={photoInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handleHandwrittenAnswerUpload}
                      className="hidden"
                    />
                  </div>

                  {currQ.user_answer_image_path && (
                    <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`/api/uploads/${currQ.user_answer_image_path}`}
                        alt="Uploaded handwritten exam answer"
                        className="max-h-48 rounded object-contain"
                      />
                    </div>
                  )}

                  <textarea
                    id={`ans-${currQ.id}`}
                    rows={currQ.question_type === "long_case" ? 8 : 5}
                    value={currQ.user_answer_text}
                    onChange={(e) =>
                      handleAnswerChange(currQ.id, e.target.value)
                    }
                    onBlur={() => persistQuestionAnswer(currQ, elapsedSec)}
                    placeholder="Type your answer clearly, addressing all parts of the prompt…"
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white p-3 text-sm leading-relaxed text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
                  />
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-[#f3efe9] pt-4">
              <button
                type="button"
                disabled={currentQIdx <= 0}
                onClick={() => handleSwitchQuestion(currentQIdx - 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Previous
              </button>

              <button
                type="button"
                onClick={() => onSelectEvaluationId(null)}
                className="text-xs text-[#78716c] hover:underline"
              >
                Save &amp; Exit to Tests
              </button>

              <button
                type="button"
                disabled={currentQIdx >= questions.length - 1}
                onClick={() => handleSwitchQuestion(currentQIdx + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // VIEW B: GRADED SCORECARD & REVIEW
  if (displayedEval && displayedEval.status !== "in_progress") {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0f766e]">
              Evaluation Report ·{" "}
              {displayedEval.status === "overtime_submitted"
                ? "Overtime Submitted"
                : "Completed On Time"}
            </p>
            <h2 className="font-serif text-2xl font-medium text-[#1c1917]">
              {displayedEval.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onSelectEvaluationId(null)}
            className="rounded-lg border border-[#d6cbbd] bg-white px-3.5 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5]"
          >
            ← New / All Evaluations
          </button>
        </div>

        {/* 3-Card Composite Scorecard */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[#57534e]">
              Overall Rating
            </div>
            <div className="mt-1 text-3xl font-bold text-[#1c1917]">
              {displayedEval.overall_rating ?? 0}
              <span className="text-sm font-normal text-[#78716c]">/100</span>
            </div>
            <p className="mt-1 text-[11px] text-[#78716c]">
              75% Mastery + 25% Time Value
            </p>
          </div>

          <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-teal-800">
              Mastery Score
            </div>
            <div className="mt-1 text-3xl font-bold text-teal-900">
              {displayedEval.mastery_score ?? 0}
              <span className="text-sm font-normal text-teal-700">/100</span>
            </div>
            <p className="mt-1 text-[11px] text-teal-800">
              Weighted Bloom&apos;s rubric accuracy
            </p>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-amber-900">
              Time Value Score
            </div>
            <div className="mt-1 text-3xl font-bold text-amber-950">
              {displayedEval.time_value_score ?? 0}
              <span className="text-sm font-normal text-amber-800">/100</span>
            </div>
            <p className="mt-1 text-[11px] text-amber-900">
              {formatDuration(displayedEval.actual_duration_sec)} used vs{" "}
              {formatDuration(displayedEval.planned_duration_sec)} planned
            </p>
          </div>
        </div>

        {/* AI Summary */}
        {displayedEval.ai_summary_markdown && (
          <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              AI Diagnostic Debrief
            </h3>
            <div className="mt-2">
              <MarkdownView
                content={displayedEval.ai_summary_markdown}
                variant="companion"
              />
            </div>
          </div>
        )}

        {/* Question-by-question breakdown */}
        <div className="space-y-4">
          {questions.map((q, idx) => (
            <article
              key={q.id}
              className="rounded-xl border border-[#e5dfd5] bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f3efe9] pb-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-[#1c1917]">
                    Q{idx + 1}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${
                      BLOOM_MAP[q.bloom_level]?.badgeClass || ""
                    }`}
                  >
                    {q.bloom_level}
                  </span>
                  <span className="text-[11px] text-[#78716c]">
                    {formatDuration(q.time_spent_sec)} spent
                  </span>
                  {q.chunk_topic_title && (
                    <button
                      type="button"
                      onClick={() => onJumpToChunk(q.chunk_id)}
                      className="text-[11px] font-medium text-[#9a3412] hover:underline"
                    >
                      {q.chunk_topic_title} →
                    </button>
                  )}
                </div>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                    (q.ai_score ?? 0) >= 75
                      ? "border-teal-200 bg-teal-50 text-teal-800"
                      : (q.ai_score ?? 0) >= 55
                        ? "border-amber-200 bg-amber-50 text-amber-800"
                        : "border-rose-200 bg-rose-50 text-rose-800"
                  }`}
                >
                  {q.ai_score ?? 0}/100
                </span>
              </div>

              <div className="mt-3">
                <MarkdownView content={q.prompt_markdown} variant="companion" />
              </div>

              <div className="mt-3 rounded-lg border border-[#f3efe9] bg-[#faf8f5] p-3 text-xs">
                <div className="font-semibold text-[#57534e]">Your Answer:</div>
                {q.user_answer_image_path && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/uploads/${q.user_answer_image_path}`}
                    alt="Handwritten answer"
                    className="my-2 max-h-40 rounded border border-[#e5dfd5]"
                  />
                )}
                <p className="mt-1 whitespace-pre-wrap text-[#1c1917]">
                  {q.user_answer_text.trim() || "(No answer submitted)"}
                </p>
              </div>

              {q.ai_feedback_markdown && (
                <div className="mt-3 text-xs">
                  <span className="font-semibold text-[#0f766e]">
                    Feedback:{" "}
                  </span>
                  <MarkdownView
                    content={q.ai_feedback_markdown}
                    variant="companion"
                  />
                </div>
              )}

              {q.ideal_answer_markdown && (
                <details className="mt-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5 text-xs">
                  <summary className="cursor-pointer font-medium text-[#57534e]">
                    View Ideal Reference Answer
                  </summary>
                  <div className="mt-2">
                    <MarkdownView
                      content={q.ideal_answer_markdown}
                      variant="companion"
                    />
                  </div>
                </details>
              )}
            </article>
          ))}
        </div>
      </div>
    );
  }

  // VIEW C: TEST CONFIGURATION FORM + RECENT EVALUATIONS
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <form
        onSubmit={handleStartTest}
        className="space-y-5 rounded-xl border border-[#e5dfd5] bg-white p-5 shadow-2xs"
      >
        <div className="border-b border-[#f3efe9] pb-3">
          <h2 className="flex items-center gap-2 font-serif text-xl font-medium text-[#1c1917]">
            <GraduationCap className="h-5 w-5 text-[#9a3412]" />
            Custom Bloom&apos;s Taxonomy Evaluation Builder
          </h2>
          <p className="mt-1 text-xs text-[#57534e]">
            Test your active recall &amp; reasoning instead of trusting
            &ldquo;supposedly consumed&rdquo; reading. Scoring &ge;75% verifies
            chunks; &lt;55% flags them for review.
          </p>
        </div>

        {/* 1. Syllabus Picker */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              1. Syllabus Picker ({effectiveSelectedChunkIds.length} selected)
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
                className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
              >
                All Supposedly Consumed
              </button>
              <button
                type="button"
                onClick={() =>
                  setSelectedChunkIds(
                    activeChunks
                      .filter((c) => c.status === "needs_review")
                      .map((c) => c.id)
                  )
                }
                className="rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-900 hover:bg-rose-100"
              >
                Needs Review
              </button>
              <button
                type="button"
                onClick={() =>
                  setSelectedChunkIds(activeChunks.map((c) => c.id))
                }
                className="rounded-md border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
              >
                Select All
              </button>
              <button
                type="button"
                onClick={() => setSelectedChunkIds([])}
                className="rounded-md px-2 py-1 text-[11px] text-[#78716c] hover:bg-[#f3efe9]"
              >
                Clear
              </button>
            </div>
          </div>

          {chunks.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#d6cbbd] p-4 text-xs text-[#78716c]">
              Ingest study material first to select syllabus chunks.
            </div>
          ) : (
            <div className="max-h-52 space-y-3 overflow-y-auto rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3">
              {chapterGroups.map((group) => (
                <div key={group.chapter}>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
                    {group.chapter}
                  </div>
                  <div className="mt-1 space-y-1">
                    {group.items.map((c) => {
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
                          className={`flex items-center justify-between gap-2 rounded bg-white px-2.5 py-1.5 text-xs ${
                            isActive
                              ? "cursor-pointer hover:bg-[#fff7ed]/60"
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
                            <span className="truncate font-medium text-[#1c1917]">
                              {c.topic_title}
                            </span>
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
              ))}
            </div>
          )}
        </div>

        {/* 2. Bloom's Taxonomy Multi-Select */}
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
            2. Bloom&apos;s Taxonomy Parameters
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {BLOOM_LEVELS.map((b) => {
              const checked = bloomLevels.includes(b.id);
              return (
                <label
                  key={b.id}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors ${
                    checked
                      ? "border-[#9a3412] bg-[#fff7ed]"
                      : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setBloomLevels((prev) =>
                        prev.includes(b.id)
                          ? prev.filter((x) => x !== b.id)
                          : [...prev, b.id]
                      )
                    }
                    className="mt-0.5 accent-[#9a3412]"
                  />
                  <div>
                    <div className="text-xs font-semibold text-[#1c1917]">
                      {b.label}
                    </div>
                    <div className="text-[11px] text-[#57534e]">
                      {b.description}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* 3. Time Limit, Difficulty, Count */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label
              htmlFor="eval-title"
              className="mb-1 block text-xs font-medium text-[#57534e]"
            >
              Test Title (optional)
            </label>
            <input
              id="eval-title"
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="e.g., Checkpoint 1 — Applied Reasoning"
              className="w-full rounded-lg border border-[#d6cbbd] px-3 py-2 text-xs"
            />
          </div>

          <div>
            <label
              htmlFor="eval-difficulty"
              className="mb-1 block text-xs font-medium text-[#57534e]"
            >
              Difficulty
            </label>
            <select
              id="eval-difficulty"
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

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                htmlFor="eval-qcount"
                className="mb-1 block text-xs font-medium text-[#57534e]"
              >
                Questions
              </label>
              <input
                id="eval-qcount"
                type="number"
                min={1}
                max={20}
                value={questionCount}
                onChange={(e) => setQuestionCount(Number(e.target.value))}
                className="w-full rounded-lg border border-[#d6cbbd] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label
                htmlFor="eval-minutes"
                className="mb-1 block text-xs font-medium text-[#57534e]"
              >
                Mins
              </label>
              <input
                id="eval-minutes"
                type="number"
                min={1}
                max={180}
                value={plannedMinutes}
                onChange={(e) => setPlannedMinutes(Number(e.target.value))}
                className="w-full rounded-lg border border-[#d6cbbd] px-2.5 py-2 text-xs"
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end border-t border-[#f3efe9] pt-4">
          <button
            type="submit"
            disabled={generating || activeChunks.length === 0}
            className="inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
          >
            {generating ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Generating Bloom&apos;s Test…
              </>
            ) : (
              <>
                <Play className="h-4 w-4" />
                Start Timed Test
              </>
            )}
          </button>
        </div>
      </form>

      {/* Past / In-Progress Evaluations */}
      {evaluations.length > 0 && (
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
            Saved &amp; Past Evaluations
          </h3>
          {evaluations.map((ev) => (
            <button
              key={ev.id}
              type="button"
              onClick={() => {
                setLoadingEval(true);
                onSelectEvaluationId(ev.id);
              }}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-white p-3.5 text-left transition-colors hover:border-[#9a3412]/50 hover:bg-[#faf8f5]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium text-[#1c1917]">
                    {ev.title}
                  </span>
                  {ev.status === "in_progress" ? (
                    <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-800">
                      Resume In Progress
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-800">
                      <CheckCircle2 className="h-3 w-3" />
                      {ev.overall_rating ?? 0}/100
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#78716c]">
                  <span>{String(ev.started_at || "").slice(0, 10)}</span>
                  <span>·</span>
                  <span className="capitalize">{ev.difficulty}</span>
                  <span>·</span>
                  <span>{ev.bloom_levels.join(", ")}</span>
                </div>
              </div>
              <span className="shrink-0 text-xs font-medium text-[#9a3412]">
                {ev.status === "in_progress" ? "Resume →" : "Review →"}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
