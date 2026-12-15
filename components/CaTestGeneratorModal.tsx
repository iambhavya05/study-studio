"use client";

import { useEffect, useId, useMemo, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Calendar,
  CheckCircle2,
  Loader2,
  Newspaper,
  Play,
  RotateCcw,
  Send,
  Sparkles,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import { MarkdownView } from "./MarkdownView";
import { BLOOM_LEVELS, BLOOM_MAP } from "@/lib/domains";
import type { BloomLevel } from "@/lib/types";
import type { CaEntryStatus, CaTestFilter } from "@/types/study-studio-v6";
import type {
  CaAnswerSubmission,
  CaGeneratedQuestion,
} from "@/app/api/subjects/[id]/current-affairs/test/route";

export interface CaTestGeneratorModalProps {
  subjectId: string;
  subjectTitle: string;
  open: boolean;
  onClose: () => void;
  initialFilter?: Partial<CaTestFilter>;
  onEntriesUpdated?: () => void | Promise<void>;
}

type ModalPhase = "configure" | "quiz" | "feedback";

interface CaMetadataResponse {
  totalEntries: number;
  unverifiedCount: number;
  dateMin: string | null;
  dateMax: string | null;
  publications: string[];
  themes: string[];
}

interface GradedCaQuestionResult {
  questionId: string;
  caEntryId: string;
  citation: string;
  scorePercent: number;
  outcome: "correct" | "partial" | "wrong" | "blank";
  feedbackMarkdown: string;
  idealAnswerMarkdown: string;
}

interface UpdatedCaEntrySummary {
  id: string;
  event_date: string;
  publication_name: string;
  headline: string;
  theme: string;
  status: CaEntryStatus;
  last_tested_at: string;
  entryScorePercent: number;
}

interface CaSubmitResponse {
  scorePercent: number;
  totalQuestions: number;
  gradedQuestions: GradedCaQuestionResult[];
  updatedEntries: UpdatedCaEntrySummary[];
  loggedGaps: Array<{
    id: string;
    concept_label: string;
    gap_score: number;
    ca_entry_id: string;
  }>;
  testedAt: string;
}

const DRILL_MODES: Array<{
  id: NonNullable<CaTestFilter["drillMode"]>;
  label: string;
  description: string;
}> = [
  {
    id: "daily_mcq",
    label: "Daily MCQ",
    description: "Rapid objective recall anchored to headlines and key facts.",
  },
  {
    id: "passage_mixed",
    label: "Passage Mixed",
    description: "News brief stimulus with coupled MCQ and short analysis.",
  },
  {
    id: "analytical_essay",
    label: "Analytical Essay",
    description: "Long-form policy, editorial, and institutional synthesis.",
  },
  {
    id: "blooms_drill",
    label: "Bloom's Drill",
    description: "Multi-level cognitive drill across selected Bloom tiers.",
  },
];

function statusBadgeClass(status: CaEntryStatus): string {
  switch (status) {
    case "verified":
      return "border-teal-200 bg-teal-50 text-teal-800";
    case "needs_review":
      return "border-rose-200 bg-rose-50 text-rose-800";
    case "supposedly_consumed":
      return "border-amber-200 bg-amber-50 text-amber-900";
    default:
      return "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]";
  }
}

export function CaTestGeneratorModal({
  subjectId,
  subjectTitle,
  open,
  onClose,
  initialFilter,
  onEntriesUpdated,
}: CaTestGeneratorModalProps) {
  const dateFromId = useId();
  const dateToId = useId();
  const qCountId = useId();

  const [phase, setPhase] = useState<ModalPhase>("configure");
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [meta, setMeta] = useState<CaMetadataResponse>({
    totalEntries: 0,
    unverifiedCount: 0,
    dateMin: null,
    dateMax: null,
    publications: [],
    themes: [],
  });

  // Filter form state
  const [dateFrom, setDateFrom] = useState(initialFilter?.dateFrom || "");
  const [dateTo, setDateTo] = useState(initialFilter?.dateTo || "");
  const [selectedPublications, setSelectedPublications] = useState<string[]>(
    initialFilter?.publications || []
  );
  const [selectedThemes, setSelectedThemes] = useState<string[]>(
    initialFilter?.themes || []
  );
  const [unverifiedOnly, setUnverifiedOnly] = useState<boolean>(
    Boolean(initialFilter?.unverifiedOnly)
  );
  const [drillMode, setDrillMode] = useState<
    NonNullable<CaTestFilter["drillMode"]>
  >(initialFilter?.drillMode || "daily_mcq");
  const [bloomLevels, setBloomLevels] = useState<BloomLevel[]>(
    initialFilter?.bloomLevels?.length
      ? initialFilter.bloomLevels
      : ["remember", "understand", "apply", "analyze"]
  );
  const [questionCount, setQuestionCount] = useState<number>(
    initialFilter?.questionCount || 5
  );

  // Quiz state
  const [generating, setGenerating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [questions, setQuestions] = useState<CaGeneratedQuestion[]>([]);
  const [generatorMode, setGeneratorMode] = useState<"ai" | "deterministic">(
    "deterministic"
  );
  const [matchedCount, setMatchedCount] = useState(0);
  const [activeQIdx, setActiveQIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, CaAnswerSubmission>>({});
  const [submitResult, setSubmitResult] = useState<CaSubmitResponse | null>(null);

  const [prevOpen, setPrevOpen] = useState(false);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setPhase("configure");
      setErrorMsg(null);
      setSubmitResult(null);
      setQuestions([]);
      setAnswers({});
      setLoadingMeta(true);

      if (initialFilter) {
        if (initialFilter.dateFrom !== undefined) {
          setDateFrom(initialFilter.dateFrom);
        }
        if (initialFilter.dateTo !== undefined) {
          setDateTo(initialFilter.dateTo);
        }
        setSelectedPublications(initialFilter.publications ?? []);
        setSelectedThemes(initialFilter.themes ?? []);
        if (initialFilter.unverifiedOnly !== undefined) {
          setUnverifiedOnly(initialFilter.unverifiedOnly);
        }
        if (initialFilter.drillMode) {
          setDrillMode(initialFilter.drillMode);
        }
        if (initialFilter.bloomLevels?.length) {
          setBloomLevels(initialFilter.bloomLevels);
        }
        if (initialFilter.questionCount) {
          setQuestionCount(initialFilter.questionCount);
        }
      }
    }
  }

  // Load metadata asynchronously whenever modal opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch(`/api/subjects/${subjectId}/current-affairs/test`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: CaMetadataResponse | null) => {
        if (cancelled || !data) return;
        setMeta(data);
        if (!initialFilter?.dateFrom && data.dateMin) {
          setDateFrom((prev) => prev || data.dateMin || "");
        }
        if (!initialFilter?.dateTo && data.dateMax) {
          setDateTo((prev) => prev || data.dateMax || "");
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingMeta(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, subjectId, initialFilter]);

  const activeFilter: CaTestFilter = useMemo(
    () => ({
      dateFrom,
      dateTo,
      publications:
        selectedPublications.length > 0 ? selectedPublications : undefined,
      themes: selectedThemes.length > 0 ? selectedThemes : undefined,
      unverifiedOnly,
      drillMode,
      bloomLevels,
      questionCount,
    }),
    [
      dateFrom,
      dateTo,
      selectedPublications,
      selectedThemes,
      unverifiedOnly,
      drillMode,
      bloomLevels,
      questionCount,
    ]
  );

  async function handleGenerateQuiz(e: React.FormEvent) {
    e.preventDefault();
    setGenerating(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/subjects/${subjectId}/current-affairs/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate",
          filter: activeFilter,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to generate Current Affairs test.");
      }

      setQuestions(data.questions || []);
      setGeneratorMode(data.generatorMode || "deterministic");
      setMatchedCount(data.matchedEntryCount || 0);
      setAnswers({});
      setActiveQIdx(0);
      setSubmitResult(null);
      setPhase("quiz");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not generate quiz."
      );
    } finally {
      setGenerating(false);
    }
  }

  async function handleSubmitQuiz() {
    if (submitting || questions.length === 0) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/subjects/${subjectId}/current-affairs/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit",
          filter: activeFilter,
          questions,
          answers,
        }),
      });
      const data = (await res.json()) as CaSubmitResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to submit Current Affairs test.");
      }
      setSubmitResult(data);
      setPhase("feedback");
      if (onEntriesUpdated) {
        await onEntriesUpdated();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not submit quiz."
      );
    } finally {
      setSubmitting(false);
    }
  }

  const currentQuestion = questions[activeQIdx] ?? null;

  function updateAnswer(
    questionId: string,
    updater: (prev: CaAnswerSubmission) => CaAnswerSubmission
  ) {
    setAnswers((prev) => {
      const existing = prev[questionId] || { questionId };
      return { ...prev, [questionId]: updater(existing) };
    });
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={`Current Affairs Tester — ${subjectTitle}`}
      subtitle="Strict date-range & source-filtered verification with calendar status updates"
      maxWidthClass="max-w-4xl"
    >
      {errorMsg && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* PHASE 1: CONFIGURE FILTER */}
      {phase === "configure" && (
        <form onSubmit={handleGenerateQuiz} className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-4 py-3 text-xs text-[#57534e]">
            <div className="flex items-center gap-2">
              <Newspaper className="h-4 w-4 text-[#9a3412]" />
              <span>
                {loadingMeta
                  ? "Scanning current affairs archive…"
                  : `${meta.totalEntries} entries archived (${meta.unverifiedCount} unverified)`}
              </span>
            </div>
            {meta.dateMin && meta.dateMax && (
              <span className="font-mono text-[11px]">
                Archive span: {meta.dateMin} → {meta.dateMax}
              </span>
            )}
          </div>

          {/* Date Range */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor={dateFromId}
                className="mb-1 flex items-center gap-1.5 text-xs font-medium text-[#57534e]"
              >
                <Calendar className="h-3.5 w-3.5 text-[#9a3412]" />
                Date From
              </label>
              <input
                id={dateFromId}
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917]"
              />
            </div>

            <div>
              <label
                htmlFor={dateToId}
                className="mb-1 flex items-center gap-1.5 text-xs font-medium text-[#57534e]"
              >
                <Calendar className="h-3.5 w-3.5 text-[#9a3412]" />
                Date To
              </label>
              <input
                id={dateToId}
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917]"
              />
            </div>

            <div>
              <label
                htmlFor={qCountId}
                className="mb-1 block text-xs font-medium text-[#57534e]"
              >
                Question Count
              </label>
              <input
                id={qCountId}
                type="number"
                min={1}
                max={20}
                value={questionCount}
                onChange={(e) =>
                  setQuestionCount(
                    Math.min(20, Math.max(1, Number(e.target.value) || 5))
                  )
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917]"
              />
            </div>
          </div>

          {/* Unverified-only toggle */}
          <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3">
            <label className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-[#1c1917]">
              <input
                type="checkbox"
                checked={unverifiedOnly}
                onChange={(e) => setUnverifiedOnly(e.target.checked)}
                className="accent-[#9a3412]"
              />
              <span>
                Test unverified / needs-review items only (exclude already verified
                entries)
              </span>
            </label>
          </div>

          {/* Publication & Theme Filters */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <fieldset className="space-y-2 rounded-xl border border-[#e5dfd5] bg-white p-3.5">
              <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                Publications ({selectedPublications.length || "All"})
              </legend>
              {meta.publications.length === 0 ? (
                <p className="text-xs text-[#78716c]">
                  All uploaded publications included.
                </p>
              ) : (
                <div className="max-h-36 space-y-1.5 overflow-y-auto">
                  {meta.publications.map((pub) => {
                    const checked = selectedPublications.includes(pub);
                    return (
                      <label
                        key={pub}
                        className="flex cursor-pointer items-center gap-2 text-xs text-[#1c1917]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedPublications((prev) =>
                              prev.includes(pub)
                                ? prev.filter((p) => p !== pub)
                                : [...prev, pub]
                            )
                          }
                          className="accent-[#9a3412]"
                        />
                        <span>{pub}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </fieldset>

            <fieldset className="space-y-2 rounded-xl border border-[#e5dfd5] bg-white p-3.5">
              <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                Themes ({selectedThemes.length || "All"})
              </legend>
              {meta.themes.length === 0 ? (
                <p className="text-xs text-[#78716c]">
                  All topic themes included.
                </p>
              ) : (
                <div className="max-h-36 space-y-1.5 overflow-y-auto">
                  {meta.themes.map((theme) => {
                    const checked = selectedThemes.includes(theme);
                    return (
                      <label
                        key={theme}
                        className="flex cursor-pointer items-center gap-2 text-xs text-[#1c1917]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedThemes((prev) =>
                              prev.includes(theme)
                                ? prev.filter((t) => t !== theme)
                                : [...prev, theme]
                            )
                          }
                          className="accent-[#9a3412]"
                        />
                        <span>{theme}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </fieldset>
          </div>

          {/* Drill Mode */}
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              Drill Mode
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {DRILL_MODES.map((dm) => {
                const selected = drillMode === dm.id;
                return (
                  <button
                    key={dm.id}
                    type="button"
                    onClick={() => setDrillMode(dm.id)}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      selected
                        ? "border-[#9a3412] bg-[#fff7ed]"
                        : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#1c1917]">
                      {dm.label}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#57534e]">
                      {dm.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/* Bloom's Selector when Bloom's Drill active */}
          {drillMode === "blooms_drill" && (
            <fieldset className="space-y-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
              <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                Bloom&apos;s Taxonomy Focus
              </legend>
              <div className="flex flex-wrap gap-2.5">
                {BLOOM_LEVELS.map((b) => {
                  const checked = bloomLevels.includes(b.id);
                  return (
                    <label
                      key={b.id}
                      className="flex cursor-pointer items-center gap-1.5 text-xs text-[#1c1917]"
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
                        className="accent-[#9a3412]"
                      />
                      <span>{b.label}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}

          <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#d6cbbd] bg-white px-4 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={generating}
              className="inline-flex items-center gap-2 rounded-lg bg-[#9a3412] px-5 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {generating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Generating Quiz…
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" />
                  Generate CA Quiz
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* PHASE 2: INTERACTIVE QUIZ RUNNER */}
      {phase === "quiz" && currentQuestion && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
            <div className="text-xs text-[#57534e]">
              Testing{" "}
              <strong className="text-[#1c1917]">{matchedCount}</strong>{" "}
              matched news entries ·{" "}
              <span className="capitalize">
                {drillMode.replace("_", " ")}
              </span>{" "}
              ({generatorMode === "ai" ? "AI" : "Offline"} grounded)
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSubmitQuiz()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Submit &amp; Verify Entries
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {questions.map((q, idx) => {
              const a = answers[q.id];
              const answered = Boolean(
                a &&
                  (a.answerText?.trim() ||
                    (a.subResponses && Object.keys(a.subResponses).length > 0))
              );
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setActiveQIdx(idx)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                    idx === activeQIdx
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : answered
                        ? "border-teal-200 bg-teal-50 text-teal-800"
                        : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                  }`}
                >
                  Q{idx + 1}
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-[#e5dfd5] bg-white p-5 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f3efe9] pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-[#9a3412]/30 bg-[#fff7ed] px-2.5 py-0.5 text-[11px] font-semibold text-[#9a3412]">
                  <BookOpen className="h-3 w-3" />
                  {currentQuestion.citation}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize ${
                    BLOOM_MAP[currentQuestion.bloomLevel]?.badgeClass || ""
                  }`}
                >
                  {currentQuestion.bloomLevel}
                </span>
                <span className="rounded bg-[#f3efe9] px-2 py-0.5 text-[10px] text-[#57534e]">
                  {currentQuestion.theme}
                </span>
              </div>
              <span className="text-[11px] text-[#78716c]">
                Q{activeQIdx + 1} of {questions.length}
              </span>
            </div>

            <div className="mt-4">
              <MarkdownView
                content={currentQuestion.promptMarkdown}
                variant="editorial"
              />
            </div>

            <div className="mt-4 space-y-4">
              {currentQuestion.modality === "mcq_single" &&
                currentQuestion.options && (
                  <fieldset className="space-y-2">
                    <legend className="text-xs font-medium text-[#57534e]">
                      Choose the accurate option
                    </legend>
                    {currentQuestion.options.map((opt, idx) => {
                      const checked = answers[currentQuestion.id]?.answerText === opt;
                      return (
                        <label
                          key={idx}
                          className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm transition-colors ${
                            checked
                              ? "border-[#9a3412] bg-[#fff7ed] text-[#1c1917]"
                              : "border-[#e5dfd5] bg-[#faf8f5]/50 text-[#44403c] hover:bg-[#faf8f5]"
                          }`}
                        >
                          <input
                            type="radio"
                            name={`ca-mcq-${currentQuestion.id}`}
                            value={opt}
                            checked={checked}
                            onChange={() =>
                              updateAnswer(currentQuestion.id, (prev) => ({
                                ...prev,
                                answerText: opt,
                              }))
                            }
                            className="mt-1 accent-[#9a3412]"
                          />
                          <span>{opt}</span>
                        </label>
                      );
                    })}
                  </fieldset>
                )}

              {currentQuestion.modality === "passage_case_set" && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-4">
                    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
                      Source News Brief
                    </div>
                    <MarkdownView
                      content={currentQuestion.passageMarkdown || ""}
                      variant="companion"
                    />
                  </div>
                  <div className="space-y-3">
                    {(currentQuestion.subQuestions || []).map((sub, sIdx) => {
                      const subResp =
                        answers[currentQuestion.id]?.subResponses?.[sub.id] || {
                          questionId: sub.id,
                        };
                      return (
                        <div
                          key={sub.id}
                          className="rounded-lg border border-[#e5dfd5] bg-white p-3"
                        >
                          <div className="mb-2 text-xs font-semibold text-[#1c1917]">
                            Sub-item {sIdx + 1}: {sub.promptMarkdown}
                          </div>
                          {sub.modality === "mcq_single" && sub.options ? (
                            <div className="space-y-1.5">
                              {sub.options.map((opt, oIdx) => {
                                const checked = subResp.answerText === opt;
                                return (
                                  <label
                                    key={oIdx}
                                    className="flex cursor-pointer items-start gap-2 rounded border border-[#e5dfd5] px-2.5 py-1.5 text-xs hover:bg-[#faf8f5]"
                                  >
                                    <input
                                      type="radio"
                                      name={`sub-${sub.id}`}
                                      value={opt}
                                      checked={checked}
                                      onChange={() =>
                                        updateAnswer(
                                          currentQuestion.id,
                                          (prev) => ({
                                            ...prev,
                                            subResponses: {
                                              ...(prev.subResponses || {}),
                                              [sub.id]: {
                                                questionId: sub.id,
                                                answerText: opt,
                                              },
                                            },
                                          })
                                        )
                                      }
                                      className="mt-0.5 accent-[#9a3412]"
                                    />
                                    <span>{opt}</span>
                                  </label>
                                );
                              })}
                            </div>
                          ) : (
                            <div>
                              <label
                                htmlFor={`sub-txt-${sub.id}`}
                                className="mb-1 block text-[11px] text-[#57534e]"
                              >
                                Analytical Response
                              </label>
                              <textarea
                                id={`sub-txt-${sub.id}`}
                                rows={3}
                                value={subResp.answerText || ""}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateAnswer(currentQuestion.id, (prev) => ({
                                    ...prev,
                                    subResponses: {
                                      ...(prev.subResponses || {}),
                                      [sub.id]: {
                                        questionId: sub.id,
                                        answerText: val,
                                      },
                                    },
                                  }));
                                }}
                                className="w-full rounded-lg border border-[#d6cbbd] p-2 text-xs text-[#1c1917]"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {(currentQuestion.modality === "written_short" ||
                currentQuestion.modality === "written_essay") && (
                <div>
                  <label
                    htmlFor={`ca-written-${currentQuestion.id}`}
                    className="mb-1 block text-xs font-medium text-[#57534e]"
                  >
                    {currentQuestion.modality === "written_essay"
                      ? "Analytical Essay Response"
                      : "Short Analytical Answer"}
                  </label>
                  <textarea
                    id={`ca-written-${currentQuestion.id}`}
                    rows={currentQuestion.modality === "written_essay" ? 8 : 5}
                    value={answers[currentQuestion.id]?.answerText || ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateAnswer(currentQuestion.id, (prev) => ({
                        ...prev,
                        answerText: val,
                      }));
                    }}
                    placeholder="Write your response anchored to the cited news item…"
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white p-3 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  />
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-[#f3efe9] pt-4">
              <button
                type="button"
                disabled={activeQIdx <= 0}
                onClick={() => setActiveQIdx((i) => i - 1)}
                className="rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] disabled:opacity-40"
              >
                ← Previous
              </button>
              {activeQIdx < questions.length - 1 ? (
                <button
                  type="button"
                  onClick={() => setActiveQIdx((i) => i + 1)}
                  className="rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#292524]"
                >
                  Next →
                </button>
              ) : (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitQuiz()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0d625b]"
                >
                  <Send className="h-3.5 w-3.5" />
                  Finish &amp; Grade
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* PHASE 3: SCORED FEEDBACK CARD */}
      {phase === "feedback" && submitResult && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0f766e]">
                Verification Complete
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-3xl font-bold text-[#1c1917]">
                  {submitResult.scorePercent}%
                </span>
                <span className="text-xs text-[#57534e]">
                  across {submitResult.totalQuestions} questions ·{" "}
                  {submitResult.updatedEntries.length} CA entries updated
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setPhase("configure")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              New Filter Drill
            </button>
          </div>

          {submitResult.loggedGaps.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950">
              <div className="flex items-center gap-1.5 font-semibold">
                <Sparkles className="h-4 w-4 text-[#9a3412]" />
                Logged {submitResult.loggedGaps.length} Knowledge Gap(s) for
                Revision
              </div>
              <ul className="mt-1.5 list-disc pl-5">
                {submitResult.loggedGaps.map((g) => (
                  <li key={g.id}>
                    {g.concept_label} (Gap score: {g.gap_score})
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Updated CA Entry Statuses */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              Updated Calendar Entry Statuses
            </h3>
            <div className="space-y-1.5">
              {submitResult.updatedEntries.map((u) => (
                <div
                  key={u.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-white px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-[#1c1917]">
                      {u.headline}
                    </span>
                    <span className="ml-2 text-[#78716c]">
                      [{u.publication_name} · {u.event_date}]
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-[#57534e]">
                      {u.entryScorePercent}%
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize ${statusBadgeClass(
                        u.status
                      )}`}
                    >
                      {u.status === "verified" && (
                        <CheckCircle2 className="h-3 w-3" />
                      )}
                      {u.status.replace("_", " ")}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Question-by-question feedback */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              Question Breakdown &amp; Citations
            </h3>
            {submitResult.gradedQuestions.map((g, idx) => (
              <div
                key={g.questionId}
                className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#9a3412]">
                    Q{idx + 1} · {g.citation}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-semibold ${
                      g.scorePercent >= 75
                        ? "border-teal-200 bg-teal-50 text-teal-800"
                        : g.scorePercent >= 55
                          ? "border-amber-200 bg-amber-50 text-amber-900"
                          : "border-rose-200 bg-rose-50 text-rose-800"
                    }`}
                  >
                    {g.scorePercent}%
                  </span>
                </div>
                <p className="mt-1.5 text-[#1c1917]">{g.feedbackMarkdown}</p>
                {g.idealAnswerMarkdown && (
                  <details className="mt-2 rounded border border-[#f3efe9] bg-[#faf8f5] p-2">
                    <summary className="cursor-pointer font-medium text-[#57534e]">
                      Reference Brief
                    </summary>
                    <div className="mt-1.5">
                      <MarkdownView
                        content={g.idealAnswerMarkdown}
                        variant="companion"
                      />
                    </div>
                  </details>
                )}
              </div>
            ))}
          </div>

          <div className="flex justify-end border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524]"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
