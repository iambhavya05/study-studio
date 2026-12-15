"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Award,
  BookOpen,
  Camera,
  CheckCircle2,
  Clock,
  FileAudio,
  Headphones,
  Loader2,
  Lock,
  Mic,
  Play,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Timer,
  Volume2,
  XCircle,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import { MarkdownView } from "./MarkdownView";
import { PaperCraftAutopsyPanel } from "./exam/PaperCraftAutopsyPanel";
import type {
  AttemptConfidenceTier,
  PaperCraftTelemetry,
  QuestionOriginBadge,
} from "@/types/study-studio-v6-7";
import {
  analyzeBlankVsWrongStrategy,
  parseGateRules,
  parseScoringRules,
  scoreSection,
  sectionSpecFromRecord,
  type AdaptiveDifficulty,
  type ErrorCauseTag,
  type ExamQuestionSpec,
  type MockErrorLogEntry,
  type QuestionResponseInput,
  type StageScoreResult,
} from "@/lib/exams/scoring";
import type {
  ExamMockAttempt,
  ExamMockMode,
  ExamSection,
  ExamStage,
  QuestionModality,
} from "@/types/study-studio-v6";

export interface ExamMockRunnerProps {
  trackId: string;
  stage: ExamStage;
  sections: ExamSection[];
  open: boolean;
  onClose: () => void;
  onAttemptSaved?: (attempt: ExamMockAttempt) => void | Promise<void>;
  onErrorLogsSaved?: () => void | Promise<void>;
}

const ERROR_CAUSE_LABELS: { value: ErrorCauseTag; label: string }[] = [
  { value: "conceptual_gap", label: "Conceptual Gap" },
  { value: "misread_rule", label: "Misread Rule / Passage" },
  { value: "time_pressure", label: "Time Pressure" },
  { value: "silly_slip", label: "Silly Slip" },
  { value: "left_blank", label: "Left Blank" },
];

const SELF_REVIEW_PILLS = [
  "Answered Q?",
  "Rule-only?",
  "Clear conclusion?",
  "Clear flow?",
] as const;

type RunnerQuestionSpec = ExamQuestionSpec & {
  questionOrigin?: QuestionOriginBadge;
  syllabusNodeId?: string | null;
};

const ORIGIN_BADGE_DISPLAY: Record<
  QuestionOriginBadge,
  { label: string; className: string }
> = {
  official_sample: {
    label: "Official Sample",
    className: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  past_paper: {
    label: "Past Paper",
    className: "border-sky-200 bg-sky-50 text-sky-800",
  },
  third_party: {
    label: "Third-Party",
    className: "border-amber-200 bg-amber-50 text-amber-900",
  },
  ai_generated: {
    label: "AI-Generated",
    className: "border-violet-200 bg-violet-50 text-violet-800",
  },
};

const CONFIDENCE_TIER_OPTIONS: Array<{
  value: AttemptConfidenceTier;
  label: string;
  activeClass: string;
}> = [
  {
    value: "sure_shot",
    label: "Sure-Shot",
    activeClass: "border-[#0f766e] bg-[#0f766e] text-white",
  },
  {
    value: "fifty_fifty",
    label: "50-50",
    activeClass: "border-amber-600 bg-amber-600 text-white",
  },
  {
    value: "wild_guess",
    label: "Wild Guess",
    activeClass: "border-stone-600 bg-stone-800 text-white",
  },
];

const PASS_PACING_OPTIONS: Array<{
  pass: 1 | 2 | 3;
  label: string;
}> = [
  { pass: 1, label: "Pass 1: Sure-Shot Sweep" },
  { pass: 2, label: "Pass 2: 50-50 Elimination" },
  { pass: 3, label: "Pass 3: Final Verification" },
];

function isQuestionResponseFilled(
  q: ExamQuestionSpec,
  r?: QuestionResponseInput
): boolean {
  if (!r || r.isBlank) return false;
  if (q.modality === "passage_case_set" && q.subQuestions?.length) {
    return q.subQuestions.some((sub) =>
      isQuestionResponseFilled(sub, r.subResponses?.[sub.id])
    );
  }
  if (r.selectedOptions && r.selectedOptions.length > 0) return true;
  if (
    r.numericalValue !== undefined &&
    r.numericalValue !== null &&
    String(r.numericalValue).trim() !== ""
  ) {
    return true;
  }
  if (r.matrixSelections && Object.keys(r.matrixSelections).length > 0) {
    return true;
  }
  if (r.answerText && r.answerText.trim().length > 0) return true;
  if (r.audioTranscript && r.audioTranscript.trim().length > 0) return true;
  if (r.uploadedImagePath) return true;
  return false;
}

type RunnerPhase = "setup" | "running" | "results";

function formatClock(totalSeconds: number): string {
  const abs = Math.max(0, Math.floor(Math.abs(totalSeconds)));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function parseModalitiesList(raw: string): QuestionModality[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as QuestionModality[];
    }
  } catch {
    // ignore
  }
  return ["mcq_single"];
}

function formatModalityLabel(mod: QuestionModality): string {
  switch (mod) {
    case "mcq_single":
      return "MCQ (Single)";
    case "mcq_multi_partial":
      return "MCQ (Multi-Select)";
    case "numerical_tolerance":
      return "Numerical";
    case "matrix_match":
      return "Matrix Match";
    case "passage_case_set":
      return "Passage / Case Set";
    case "written_short":
      return "Short Written";
    case "written_essay":
      return "Analytical Essay";
    case "listening_audio":
      return "Listening Audio";
    case "speaking_recorded":
      return "Speaking Recorded";
    case "oral_interview_viva":
      return "Oral Interview / Viva";
  }
}

export function ExamMockRunner({
  trackId,
  stage,
  sections,
  open,
  onClose,
  onAttemptSaved,
  onErrorLogsSaved,
}: ExamMockRunnerProps) {
  const difficultySelectId = useId();
  const countPerSectionId = useId();

  const stageSections = useMemo(
    () =>
      [...sections]
        .filter((s) => s.stage_id === stage.id)
        .sort((a, b) => a.order_index - b.order_index),
    [sections, stage.id]
  );

  const nonExemptSections = useMemo(
    () => stageSections.filter((s) => !s.is_exempt),
    [stageSections]
  );

  const gateRules = useMemo(
    () => parseGateRules(stage.gate_rules_json),
    [stage.gate_rules_json]
  );

  // Setup state
  const [phase, setPhase] = useState<RunnerPhase>("setup");
  const [mockMode, setMockMode] = useState<ExamMockMode>(
    stage.timer_mode === "per_module_adaptive" ? "adaptive_sim" : "full_stage"
  );
  const [selectedSectionIds, setSelectedSectionIds] = useState<string[]>(() =>
    nonExemptSections.map((s) => s.id)
  );
  const [difficulty, setDifficulty] = useState<"easy" | "medium" | "hard">("medium");
  const [questionCountPerSection, setQuestionCountPerSection] = useState<number>(4);

  // Active exam state
  const [generating, setGenerating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [routingAdaptive, setRoutingAdaptive] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [generatorMode, setGeneratorMode] = useState<"ai" | "deterministic">(
    "deterministic"
  );

  const [questionsBySectionId, setQuestionsBySectionId] = useState<
    Record<string, RunnerQuestionSpec[]>
  >({});
  const [responsesBySectionId, setResponsesBySectionId] = useState<
    Record<string, Record<string, QuestionResponseInput>>
  >({});

  const [activeSectionIdx, setActiveSectionIdx] = useState(0);
  const [activeQuestionIdx, setActiveQuestionIdx] = useState(0);
  const [lockedSectionIds, setLockedSectionIds] = useState<Set<string>>(new Set());
  const [completedPeriodIds, setCompletedPeriodIds] = useState<Set<string>>(
    new Set()
  );

  // Timers
  const [totalElapsedSec, setTotalElapsedSec] = useState(0);
  const [sectionElapsedSec, setSectionElapsedSec] = useState<Record<string, number>>(
    {}
  );
  const [timerPaused, setTimerPaused] = useState(false);

  // Adaptive routing state
  const [adaptiveRouteResult, setAdaptiveRouteResult] =
    useState<AdaptiveDifficulty | null>(null);
  const [adaptiveModule1Accuracy, setAdaptiveModule1Accuracy] = useState<
    number | null
  >(null);

  // Audio playback cap + mic recording + OCR upload state
  const [replayCounts, setReplayCounts] = useState<Record<string, number>>({});
  const [speakingActiveQId, setSpeakingActiveQId] = useState<string | null>(null);
  const [recordingQId, setRecordingQId] = useState<string | null>(null);
  const [transcribingQId, setTranscribingQId] = useState<string | null>(null);
  const [uploadingImageQId, setUploadingImageQId] = useState<string | null>(null);

  // Final result state
  const [stageResult, setStageResult] = useState<StageScoreResult | null>(null);
  const [newlyExemptIds, setNewlyExemptIds] = useState<string[]>([]);
  const [lastAttemptId, setLastAttemptId] = useState<string | null>(null);
  const [untimedRecoveryMode, setUntimedRecoveryMode] = useState(false);
  const [selfReviewChecks, setSelfReviewChecks] = useState<
    Record<string, Record<string, boolean>>
  >({});

  // Strategy helpers: combined time split & blank-penalty submit check & error logging
  const [timeSplitOverridesMin, setTimeSplitOverridesMin] = useState<
    Record<string, number>
  >({});
  const [pendingSubmitConfirm, setPendingSubmitConfirm] = useState(false);
  const [errorLogDrafts, setErrorLogDrafts] = useState<
    Record<string, { cause: ErrorCauseTag; note: string }>
  >({});
  const [savingErrorLogs, setSavingErrorLogs] = useState(false);
  const [errorSaveNotice, setErrorSaveNotice] = useState<string | null>(null);

  // Phase 6.7: Confidence tags, Pass 1/2/3 pacing, per-item timer, Paper-Craft session
  const [confidenceMap, setConfidenceMap] = useState<
    Record<string, AttemptConfidenceTier>
  >({});
  const [activePass, setActivePass] = useState<1 | 2 | 3>(1);
  const [passSeconds, setPassSeconds] = useState<{
    1: number;
    2: number;
    3: number;
  }>({ 1: 0, 2: 0, 3: 0 });
  const passEnterAtRef = useRef<number | null>(null);
  const [questionElapsedSec, setQuestionElapsedSec] = useState<
    Record<string, number>
  >({});
  const [paperCraftSession, setPaperCraftSession] =
    useState<PaperCraftTelemetry | null>(null);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadTargetRef = useRef<{
    sectionId: string;
    questionId: string;
    subjectId: string | null;
  } | null>(null);

  const micStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const totalElapsedRef = useRef(0);
  const [prevOpen, setPrevOpen] = useState(false);
  const [prevStageId, setPrevStageId] = useState(stage.id);

  if (open !== prevOpen || stage.id !== prevStageId) {
    const justOpened = open && !prevOpen;
    const stageChanged = stage.id !== prevStageId;
    if (open !== prevOpen) setPrevOpen(open);
    if (stage.id !== prevStageId) setPrevStageId(stage.id);

    if (justOpened || stageChanged) {
      setPhase("setup");
      setSelectedSectionIds(nonExemptSections.map((s) => s.id));
      setMockMode(
        stage.timer_mode === "per_module_adaptive" ? "adaptive_sim" : "full_stage"
      );
      setErrorMsg(null);
      setTotalElapsedSec(0);
      setSpeakingActiveQId(null);
      setRecordingQId(null);
      setPendingSubmitConfirm(false);
      setLastAttemptId(null);
      setUntimedRecoveryMode(false);
      setSelfReviewChecks({});
      setErrorLogDrafts({});
      setErrorSaveNotice(null);
      setConfidenceMap({});
      setActivePass(1);
      setPassSeconds({ 1: 0, 2: 0, 3: 0 });
      setQuestionElapsedSec({});
      setPaperCraftSession(null);
    } else if (!open) {
      setSpeakingActiveQId(null);
      setRecordingQId(null);
    }
  }

  useEffect(() => {
    totalElapsedRef.current = totalElapsedSec;
  }, [totalElapsedSec]);

  const releaseHardwareResources = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    if (mediaRecorderRef.current) {
      if (mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      mediaRecorderRef.current = null;
    }
    if (micStreamRef.current) {
      for (const t of micStreamRef.current.getTracks()) {
        t.stop();
      }
      micStreamRef.current = null;
    }
  }, []);

  const stopHardwareAndSpeech = useCallback(() => {
    releaseHardwareResources();
    setSpeakingActiveQId(null);
    setRecordingQId(null);
  }, [releaseHardwareResources]);

  useEffect(() => {
    if (!open) {
      releaseHardwareResources();
    }
    return () => {
      releaseHardwareResources();
    };
  }, [open, releaseHardwareResources]);

  const activeSittingSections = useMemo(() => {
    if (untimedRecoveryMode) {
      return stageSections.filter(
        (s) => !s.is_exempt && (questionsBySectionId[s.id]?.length ?? 0) > 0
      );
    }
    if (mockMode === "sectional") {
      return stageSections.filter(
        (s) => s.is_exempt || selectedSectionIds.includes(s.id)
      );
    }
    return stageSections;
  }, [
    untimedRecoveryMode,
    stageSections,
    questionsBySectionId,
    mockMode,
    selectedSectionIds,
  ]);

  const activeNonExemptSections = useMemo(
    () => activeSittingSections.filter((s) => !s.is_exempt),
    [activeSittingSections]
  );

  const currentSection = activeNonExemptSections[activeSectionIdx] ?? null;
  const currentQuestions = currentSection
    ? questionsBySectionId[currentSection.id] || []
    : [];
  const currentQuestion = currentQuestions[activeQuestionIdx] ?? null;

  const combinedTotalBudgetSec = useMemo(() => {
    if (stage.duration_minutes && stage.duration_minutes > 0) {
      return stage.duration_minutes * 60;
    }
    const secSum = activeNonExemptSections.reduce(
      (sum, s) => sum + (s.section_duration_minutes || 15),
      0
    );
    return Math.max(60, secSum * 60);
  }, [stage.duration_minutes, activeNonExemptSections]);

  const resolvedTimeSplitsMin = useMemo(() => {
    const totalMin = Math.max(10, Math.round(combinedTotalBudgetSec / 60));
    const count = Math.max(1, activeNonExemptSections.length);
    const out: Record<string, number> = {};
    for (const sec of activeNonExemptSections) {
      const custom = timeSplitOverridesMin[sec.id];
      if (typeof custom === "number" && Number.isFinite(custom) && custom >= 1) {
        out[sec.id] = Math.round(custom);
      } else if (
        sec.section_duration_minutes &&
        sec.section_duration_minutes > 0
      ) {
        out[sec.id] = sec.section_duration_minutes;
      } else {
        out[sec.id] = Math.max(5, Math.round(totalMin / count));
      }
    }
    return out;
  }, [activeNonExemptSections, combinedTotalBudgetSec, timeSplitOverridesMin]);

  const blankStrategyReport = useMemo(
    () =>
      analyzeBlankVsWrongStrategy(
        activeNonExemptSections.map((s) => ({
          id: s.id,
          title: s.title,
          scoringRules: parseScoringRules(s.scoring_rules_json),
        }))
      ),
    [activeNonExemptSections]
  );

  const unansweredTrapInfo = useMemo(() => {
    const trapIds = new Set(
      blankStrategyReport.sections
        .filter((s) => s.recommendNeverLeaveBlank)
        .map((s) => s.sectionId)
    );
    let trapBlankCount = 0;
    let firstTrapTarget: { sectionIdx: number; questionIdx: number } | null =
      null;
    const trapSectionNames: string[] = [];

    for (let sIdx = 0; sIdx < activeNonExemptSections.length; sIdx += 1) {
      const sec = activeNonExemptSections[sIdx];
      if (!trapIds.has(sec.id)) continue;
      const qs = questionsBySectionId[sec.id] || [];
      const resps = responsesBySectionId[sec.id] || {};
      let secHasBlank = false;
      for (let qIdx = 0; qIdx < qs.length; qIdx += 1) {
        const q = qs[qIdx];
        if (!isQuestionResponseFilled(q, resps[q.id])) {
          trapBlankCount += 1;
          secHasBlank = true;
          if (!firstTrapTarget) {
            firstTrapTarget = { sectionIdx: sIdx, questionIdx: qIdx };
          }
        }
      }
      if (secHasBlank) trapSectionNames.push(sec.title);
    }

    return {
      trapBlankCount,
      firstTrapTarget,
      trapSectionNames,
    } as {
      trapBlankCount: number;
      firstTrapTarget: { sectionIdx: number; questionIdx: number } | null;
      trapSectionNames: string[];
    };
  }, [
    blankStrategyReport.sections,
    activeNonExemptSections,
    questionsBySectionId,
    responsesBySectionId,
  ]);

  const getSectionBudgetSec = useCallback(
    (sec: ExamSection): number => {
      if (sec.section_duration_minutes && sec.section_duration_minutes > 0) {
        return sec.section_duration_minutes * 60;
      }
      const perSec = Math.max(
        5,
        Math.round(
          (stage.duration_minutes || 30) /
            Math.max(1, activeNonExemptSections.length)
        )
      );
      return perSec * 60;
    },
    [stage.duration_minutes, activeNonExemptSections.length]
  );

  // Ref for latest submit callback so timer expiry can invoke cleanly
  const handleSubmitMockRef = useRef<() => Promise<void>>(async () => {});
  const handleAdvanceSectionRef = useRef<() => Promise<void>>(async () => {});

  // Tick active exam timer
  useEffect(() => {
    if (!open || phase !== "running" || timerPaused || !currentSection) return;
    const interval = setInterval(() => {
      const nextTotal = totalElapsedRef.current + 1;
      totalElapsedRef.current = nextTotal;
      setTotalElapsedSec(nextTotal);
      if (currentQuestion?.id) {
        const qId = currentQuestion.id;
        setQuestionElapsedSec((prev) => ({
          ...prev,
          [qId]: (prev[qId] || 0) + 1,
        }));
      }
      setSectionElapsedSec((prev) => {
        const nextForSec = (prev[currentSection.id] || 0) + 1;
        const updated = { ...prev, [currentSection.id]: nextForSec };

        if (!untimedRecoveryMode && stage.timer_mode === "strict_sectional_lock") {
          const budget = getSectionBudgetSec(currentSection);
          if (nextForSec >= budget) {
            void handleAdvanceSectionRef.current();
          }
        } else if (
          !untimedRecoveryMode &&
          stage.timer_mode === "combined" &&
          nextTotal >= combinedTotalBudgetSec
        ) {
          void handleSubmitMockRef.current();
        }
        return updated;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [
    open,
    phase,
    timerPaused,
    currentSection,
    currentQuestion?.id,
    stage.timer_mode,
    untimedRecoveryMode,
    getSectionBudgetSec,
    combinedTotalBudgetSec,
  ]);

  const updateResponse = useCallback(
    (
      sectionId: string,
      questionId: string,
      updater: (prev: QuestionResponseInput) => QuestionResponseInput
    ) => {
      setResponsesBySectionId((prev) => {
        const secMap = { ...(prev[sectionId] || {}) };
        const existing = secMap[questionId] || { questionId };
        secMap[questionId] = updater(existing);
        return { ...prev, [sectionId]: secMap };
      });
    },
    []
  );

  async function handleStartMock() {
    if (activeNonExemptSections.length === 0) {
      setErrorMsg(
        "All selected sections are marked Exempt. Clear exemption or select a non-exempt section."
      );
      return;
    }

    setGenerating(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/tracks/${trackId}/mock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate",
          stageId: stage.id,
          sectionIds:
            mockMode === "sectional" ? selectedSectionIds : undefined,
          mode: mockMode,
          difficulty,
          questionCountPerSection,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to generate mock exam.");
      }

      setQuestionsBySectionId(data.questionsBySectionId || {});
      setResponsesBySectionId({});
      setGeneratorMode(data.generatorMode || "deterministic");
      setActiveSectionIdx(0);
      setActiveQuestionIdx(0);
      setLockedSectionIds(new Set());
      setCompletedPeriodIds(new Set());
      totalElapsedRef.current = 0;
      setTotalElapsedSec(0);
      setSectionElapsedSec({});
      setTimerPaused(false);
      setAdaptiveRouteResult(null);
      setAdaptiveModule1Accuracy(null);
      setReplayCounts({});
      setStageResult(null);
      setNewlyExemptIds([]);
      setLastAttemptId(null);
      setUntimedRecoveryMode(false);
      setSelfReviewChecks({});
      setPendingSubmitConfirm(false);
      setErrorLogDrafts({});
      setErrorSaveNotice(null);
      setConfidenceMap({});
      setActivePass(1);
      setPassSeconds({ 1: 0, 2: 0, 3: 0 });
      passEnterAtRef.current = Date.now();
      setQuestionElapsedSec({});
      setPaperCraftSession(null);
      setPhase("running");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to start mock exam."
      );
    } finally {
      setGenerating(false);
    }
  }

  const switchPass = useCallback(
    (nextPass: 1 | 2 | 3) => {
      const now = Date.now();
      const delta =
        passEnterAtRef.current !== null
          ? Math.max(0, Math.round((now - passEnterAtRef.current) / 1000))
          : 0;
      const current = activePass;
      setPassSeconds((prev) => ({
        ...prev,
        [current]: prev[current] + delta,
      }));
      passEnterAtRef.current = now;
      setActivePass(nextPass);
    },
    [activePass]
  );

  const handleSubmitMock = useCallback(async () => {
    if (submitting) return;
    stopHardwareAndSpeech();
    setSubmitting(true);
    setPendingSubmitConfirm(false);
    setErrorMsg(null);
    const nowMs = Date.now();
    const tailPassDelta =
      passEnterAtRef.current !== null
        ? Math.max(0, Math.round((nowMs - passEnterAtRef.current) / 1000))
        : 0;
    const finalPassSeconds = {
      1: passSeconds[1] + (activePass === 1 ? tailPassDelta : 0),
      2: passSeconds[2] + (activePass === 2 ? tailPassDelta : 0),
      3: passSeconds[3] + (activePass === 3 ? tailPassDelta : 0),
    };
    setPassSeconds(finalPassSeconds);
    const activeSplitTargets =
      !untimedRecoveryMode &&
      stage.timer_mode === "combined" &&
      activeNonExemptSections.length >= 2
        ? resolvedTimeSplitsMin
        : undefined;
    const submitSectionIds = untimedRecoveryMode
      ? activeNonExemptSections.map((s) => s.id)
      : mockMode === "sectional"
        ? selectedSectionIds
        : undefined;
    try {
      const res = await fetch(`/api/tracks/${trackId}/mock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit",
          stageId: stage.id,
          sectionIds: submitSectionIds,
          mode: mockMode,
          durationUsedSec: totalElapsedSec,
          sectionTimeSec: sectionElapsedSec,
          timeSplitTargetsMin: activeSplitTargets,
          questionsBySectionId,
          responsesBySectionId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to submit mock attempt.");
      }

      const nextStageResult = data.stageResult as StageScoreResult;
      setStageResult(nextStageResult);
      setNewlyExemptIds(data.newlyExemptedSectionIds || []);
      setLastAttemptId(data.attempt?.id || null);

      const initialDrafts: Record<string, { cause: ErrorCauseTag; note: string }> =
        {};
      const outcomeByQId = new Map<
        string,
        "correct" | "partial" | "wrong" | "blank"
      >();
      for (const secRes of nextStageResult?.sectionResults || []) {
        const targetSec = activeSplitTargets?.[secRes.sectionId];
        const actualSec = sectionElapsedSec[secRes.sectionId] || 0;
        const ranOver = Boolean(targetSec && actualSec > targetSec * 60 * 1.1);
        for (const qr of secRes.questionResults) {
          outcomeByQId.set(qr.questionId, qr.outcome);
          if (qr.outcome === "correct") continue;
          const defaultCause: ErrorCauseTag =
            qr.outcome === "blank"
              ? "left_blank"
              : ranOver
                ? "time_pressure"
                : "conceptual_gap";
          initialDrafts[`${secRes.sectionId}:${qr.questionId}`] = {
            cause: defaultCause,
            note: "",
          };
        }
      }

      // Phase 6.7: Record Paper-Craft Telemetry & auto-open Corrective Actions for Dangerous Misconceptions
      const craftResponses: Array<{
        isCorrect: boolean | null;
        isBlank: boolean;
        confidence: AttemptConfidenceTier;
        elapsedSec: number;
        questionOrigin: QuestionOriginBadge;
        correctMarks: number;
        wrongPenalty: number;
        blankPenalty: number;
        syllabusNodeId: string | null;
      }> = [];
      let dangerousCount = 0;
      let blankTrapCount = 0;
      let firstDangerousNodeId: string | null = null;

      const activeSecResults = (nextStageResult?.sectionResults || []).filter(
        (s) => !s.isExempt
      );
      const totalItems = activeSecResults.reduce(
        (sum, s) => sum + (questionsBySectionId[s.sectionId]?.length || 0),
        0
      );
      const fallbackPerQSec =
        totalItems > 0
          ? Math.max(1, Math.round(Math.max(1, totalElapsedSec) / totalItems))
          : 30;

      for (const secRes of activeSecResults) {
        const sec = stageSections.find((s) => s.id === secRes.sectionId);
        const rules = sec ? parseScoringRules(sec.scoring_rules_json) : null;
        const cMarks = rules?.correct_marks ?? 1;
        const wPen = Math.abs(rules?.wrong_penalty ?? 0);
        const bPen = Math.abs(rules?.blank_penalty ?? 0);
        const secQs = questionsBySectionId[secRes.sectionId] || [];
        const secResps = responsesBySectionId[secRes.sectionId] || {};

        for (const q of secQs) {
          const outcome = outcomeByQId.get(q.id);
          const isBlank = outcome
            ? outcome === "blank"
            : !isQuestionResponseFilled(q, secResps[q.id]);
          const isCorrect = isBlank
            ? null
            : outcome === "correct" || outcome === "partial";
          const conf = confidenceMap[q.id] ?? "fifty_fifty";
          const qOrigin: QuestionOriginBadge = q.questionOrigin ?? "ai_generated";

          if (!isBlank && isCorrect === false && conf === "sure_shot") {
            dangerousCount += 1;
            if (!firstDangerousNodeId && q.syllabusNodeId) {
              firstDangerousNodeId = q.syllabusNodeId;
            }
          }
          if (isBlank && bPen > 0) {
            blankTrapCount += 1;
          }

          craftResponses.push({
            isCorrect,
            isBlank,
            confidence: conf,
            elapsedSec: Math.max(
              1,
              questionElapsedSec[q.id] || fallbackPerQSec
            ),
            questionOrigin: qOrigin,
            correctMarks: cMarks,
            wrongPenalty: wPen,
            blankPenalty: bPen,
            syllabusNodeId: q.syllabusNodeId ?? null,
          });
        }
      }

      if (craftResponses.length > 0) {
        try {
          const craftRes = await fetch(
            `/api/tracks/${encodeURIComponent(trackId)}/paper-craft`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                stageId: stage.id,
                mockAttemptId: data.attempt?.id ?? null,
                pass1Seconds: finalPassSeconds[1],
                pass2Seconds: finalPassSeconds[2],
                pass3Seconds: finalPassSeconds[3],
                responses: craftResponses,
              }),
            }
          );
          if (craftRes.ok) {
            const craftJson = (await craftRes.json()) as {
              session?: PaperCraftTelemetry;
            };
            if (craftJson.session) {
              setPaperCraftSession(craftJson.session);
            }
          }

          if (dangerousCount > 0) {
            await fetch(
              `/api/tracks/${encodeURIComponent(trackId)}/corrective-actions`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  stageId: stage.id,
                  syllabusNodeId: firstDangerousNodeId,
                  sourceAttemptId: data.attempt?.id ?? null,
                  errorBucket: "concept_decay",
                  rootCauseNote: `${dangerousCount} Sure-Shot + Incorrect Dangerous Misconception(s) flagged in ${stage.title}.`,
                }),
              }
            );
          } else if (blankTrapCount > 0) {
            await fetch(
              `/api/tracks/${encodeURIComponent(trackId)}/corrective-actions`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  stageId: stage.id,
                  syllabusNodeId: null,
                  sourceAttemptId: data.attempt?.id ?? null,
                  errorBucket: "strategy_time_trap",
                  rootCauseNote: `${blankTrapCount} blank penalty item(s) lost marks in ${stage.title}.`,
                }),
              }
            );
          }
        } catch {
          // Non-blocking paper-craft / corrective hook
        }
      }

      setErrorLogDrafts(initialDrafts);
      setSelfReviewChecks({});
      setErrorSaveNotice(null);
      setPhase("results");
      if (data.attempt && onAttemptSaved) {
        await onAttemptSaved(data.attempt);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to score mock attempt."
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    submitting,
    stopHardwareAndSpeech,
    activePass,
    passSeconds,
    stage.timer_mode,
    stage.id,
    stage.title,
    stageSections,
    untimedRecoveryMode,
    activeNonExemptSections,
    resolvedTimeSplitsMin,
    trackId,
    mockMode,
    selectedSectionIds,
    totalElapsedSec,
    sectionElapsedSec,
    questionElapsedSec,
    questionsBySectionId,
    responsesBySectionId,
    confidenceMap,
    onAttemptSaved,
  ]);

  const handleRequestSubmitClick = useCallback(() => {
    if (submitting || routingAdaptive) return;
    if (unansweredTrapInfo.trapBlankCount > 0 && !pendingSubmitConfirm) {
      setPendingSubmitConfirm(true);
      return;
    }
    void handleSubmitMock();
  }, [
    submitting,
    routingAdaptive,
    unansweredTrapInfo.trapBlankCount,
    pendingSubmitConfirm,
    handleSubmitMock,
  ]);

  async function handleSaveErrorLogs() {
    if (!lastAttemptId || !stageResult || savingErrorLogs) return;
    setSavingErrorLogs(true);
    setErrorSaveNotice(null);
    setErrorMsg(null);
    try {
      const entries: MockErrorLogEntry[] = [];
      const ts = new Date().toISOString();
      const secSubjectLookup = new Map(
        sections.map((s) => [s.id, s.subject_id])
      );
      for (const secRes of stageResult.sectionResults) {
        const secQs = questionsBySectionId[secRes.sectionId] || [];
        const qLookup = new Map(secQs.map((q) => [q.id, q]));
        for (const qr of secRes.questionResults) {
          if (qr.outcome === "correct") continue;
          const draft = errorLogDrafts[`${secRes.sectionId}:${qr.questionId}`];
          if (!draft) continue;
          const spec = qLookup.get(qr.questionId);
          entries.push({
            questionId: qr.questionId,
            sectionId: secRes.sectionId,
            sectionTitle: secRes.title,
            promptExcerpt: (spec?.promptMarkdown || qr.feedbackMarkdown || "Item")
              .replace(/[#*`>\n]+/g, " ")
              .trim()
              .slice(0, 180),
            outcome: qr.outcome,
            cause: draft.cause,
            note: draft.note.trim(),
            chunkId: spec?.chunkId ?? null,
            subjectId: secSubjectLookup.get(secRes.sectionId) ?? null,
            loggedAt: ts,
          });
        }
      }

      const res = await fetch(`/api/tracks/${trackId}/mock`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attemptId: lastAttemptId, errorLogs: entries }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save error logs.");
      }

      setStageResult((prev) =>
        prev ? { ...prev, errorLogs: data.errorLogs || entries } : prev
      );
      const synced = Number(data.syncedGapCount || 0);
      setErrorSaveNotice(
        synced > 0
          ? `Saved ${entries.length} error log item(s) and synced ${synced} weak concept(s) to Knowledge Gaps.`
          : `Saved ${entries.length} error log item(s) to this mock attempt.`
      );
      if (onErrorLogsSaved) {
        await onErrorLogsSaved();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save error log."
      );
    } finally {
      setSavingErrorLogs(false);
    }
  }

  const handleAdvanceSection = useCallback(async () => {
    if (!currentSection) return;
    stopHardwareAndSpeech();

    const isLast = activeSectionIdx >= activeNonExemptSections.length - 1;

    // Lock current section for strict_sectional_lock & per_module_adaptive
    if (
      !untimedRecoveryMode &&
      (stage.timer_mode === "strict_sectional_lock" ||
        stage.timer_mode === "per_module_adaptive")
    ) {
      setLockedSectionIds((prev) => new Set(prev).add(currentSection.id));
    }

    if (stage.timer_mode === "multi_day_periods") {
      setCompletedPeriodIds((prev) => new Set(prev).add(currentSection.id));
    }

    if (isLast) {
      await handleSubmitMock();
      return;
    }

    const nextSec = activeNonExemptSections[activeSectionIdx + 1];

    // Per-module adaptive routing after Module 1
    if (
      !untimedRecoveryMode &&
      stage.timer_mode === "per_module_adaptive" &&
      activeSectionIdx === 0 &&
      nextSec
    ) {
      const mod1Score = scoreSection({
        section: sectionSpecFromRecord(currentSection),
        questions: questionsBySectionId[currentSection.id] || [],
        responses: responsesBySectionId[currentSection.id] || {},
      });
      const rules = parseScoringRules(currentSection.scoring_rules_json);
      const routing = rules.adaptive_routing ?? {
        upper_threshold_fraction: 0.75,
        lower_threshold_fraction: 0.4,
      };
      const totalItems = Math.max(1, mod1Score.questionCount);
      const acc =
        (mod1Score.correctCount + mod1Score.partialCount * 0.5) / totalItems;
      const route: AdaptiveDifficulty =
        acc >= routing.upper_threshold_fraction
          ? "harder"
          : acc < routing.lower_threshold_fraction
            ? "easier"
            : "standard";

      setAdaptiveModule1Accuracy(Math.round(acc * 100));
      setAdaptiveRouteResult(route);
      setRoutingAdaptive(true);

      try {
        const res = await fetch(`/api/tracks/${trackId}/mock`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "generate",
            stageId: stage.id,
            sectionIds: [nextSec.id],
            mode: "adaptive_sim",
            adaptiveRoute: route,
            questionCountPerSection,
          }),
        });
        const data = await res.json();
        if (res.ok && data.questionsBySectionId?.[nextSec.id]) {
          setQuestionsBySectionId((prev) => ({
            ...prev,
            [nextSec.id]: data.questionsBySectionId[nextSec.id],
          }));
        }
      } catch {
        // Keep previously generated Module 2 questions as fallback
      } finally {
        setRoutingAdaptive(false);
      }
    }

    setActiveSectionIdx((i) => i + 1);
    setActiveQuestionIdx(0);
    setTimerPaused(false);
  }, [
    currentSection,
    stopHardwareAndSpeech,
    activeSectionIdx,
    activeNonExemptSections,
    stage.timer_mode,
    stage.id,
    untimedRecoveryMode,
    questionsBySectionId,
    responsesBySectionId,
    trackId,
    questionCountPerSection,
    handleSubmitMock,
  ]);

  const recoveryData = useMemo(() => {
    if (!stageResult) {
      return {
        missedCount: 0,
        recoveryQuestionsBySectionId: {} as Record<string, ExamQuestionSpec[]>,
      };
    }
    const bySec: Record<string, ExamQuestionSpec[]> = {};
    let missedCount = 0;
    for (const secRes of stageResult.sectionResults) {
      if (secRes.isExempt) continue;
      const missedIds = new Set(
        secRes.questionResults
          .filter((qr) => qr.outcome !== "correct")
          .map((qr) => qr.questionId)
      );
      if (missedIds.size === 0) continue;
      const secQuestions = (questionsBySectionId[secRes.sectionId] || []).filter(
        (q) => missedIds.has(q.id)
      );
      if (secQuestions.length > 0) {
        bySec[secRes.sectionId] = secQuestions;
        missedCount += secQuestions.length;
      }
    }
    return { missedCount, recoveryQuestionsBySectionId: bySec };
  }, [stageResult, questionsBySectionId]);

  function handleStartUntimedRecovery() {
    if (recoveryData.missedCount === 0) return;
    stopHardwareAndSpeech();
    setUntimedRecoveryMode(true);
    setQuestionsBySectionId(recoveryData.recoveryQuestionsBySectionId);
    setResponsesBySectionId({});
    setActiveSectionIdx(0);
    setActiveQuestionIdx(0);
    setLockedSectionIds(new Set());
    setCompletedPeriodIds(new Set());
    totalElapsedRef.current = 0;
    setTotalElapsedSec(0);
    setSectionElapsedSec({});
    setTimerPaused(false);
    setStageResult(null);
    setNewlyExemptIds([]);
    setLastAttemptId(null);
    setPendingSubmitConfirm(false);
    setErrorLogDrafts({});
    setErrorSaveNotice(null);
    setSelfReviewChecks({});
    setConfidenceMap({});
    setActivePass(1);
    setPassSeconds({ 1: 0, 2: 0, 3: 0 });
    passEnterAtRef.current = Date.now();
    setQuestionElapsedSec({});
    setPaperCraftSession(null);
    setPhase("running");
  }

  useEffect(() => {
    handleSubmitMockRef.current = handleSubmitMock;
    handleAdvanceSectionRef.current = handleAdvanceSection;
  }, [handleSubmitMock, handleAdvanceSection]);

  function handlePlayListeningAudio(q: ExamQuestionSpec) {
    const maxPlays = q.maxReplays ?? 2;
    const used = replayCounts[q.id] || 0;
    if (used >= maxPlays) return;

    setReplayCounts((prev) => ({ ...prev, [q.id]: used + 1 }));
    if (
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      q.audioTranscript
    ) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(q.audioTranscript);
      utter.rate = 0.96;
      utter.onend = () => setSpeakingActiveQId(null);
      utter.onerror = () => setSpeakingActiveQId(null);
      setSpeakingActiveQId(q.id);
      window.speechSynthesis.speak(utter);
    }
  }

  async function handleToggleMicRecording(
    sectionId: string,
    questionId: string,
    subjectId: string | null
  ) {
    if (recordingQId === questionId && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecordingQId(null);
      return;
    }

    stopHardwareAndSpeech();
    setErrorMsg(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      micStreamRef.current = stream;
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
      const recorder = mime
        ? new MediaRecorder(stream, { mimeType: mime })
        : new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        for (const t of stream.getTracks()) t.stop();
        micStreamRef.current = null;
        const blob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        if (blob.size === 0) return;

        setTranscribingQId(questionId);
        try {
          const fd = new FormData();
          fd.append("kind", "speaking_audio");
          if (subjectId) fd.append("subjectId", subjectId);
          fd.append(
            "file",
            new File([blob], `speaking-${questionId}.webm`, {
              type: blob.type || "audio/webm",
            })
          );
          const res = await fetch(`/api/tracks/${trackId}/mock`, {
            method: "POST",
            body: fd,
          });
          const data = await res.json();
          if (res.ok && data.transcript) {
            updateResponse(sectionId, questionId, (prev) => ({
              ...prev,
              audioTranscript: data.transcript,
              answerText: prev.answerText || data.transcript,
            }));
          }
        } catch {
          setErrorMsg(
            "Could not transcribe spoken audio; type your spoken transcript in the box below."
          );
        } finally {
          setTranscribingQId(null);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(500);
      setRecordingQId(questionId);
    } catch {
      setErrorMsg(
        "Microphone permission unavailable — type your speaking response in the transcript box below."
      );
    }
  }

  async function handleHandwrittenFileSelected(
    e: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const target = pendingUploadTargetRef.current;
    if (!file || !target) return;

    setUploadingImageQId(target.questionId);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("kind", "handwritten_image");
      if (target.subjectId) fd.append("subjectId", target.subjectId);
      fd.append("file", file);

      const res = await fetch(`/api/tracks/${trackId}/mock`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to process handwritten photo.");
      }

      updateResponse(target.sectionId, target.questionId, (prev) => ({
        ...prev,
        uploadedImagePath: data.imagePath || prev.uploadedImagePath || null,
        answerText: prev.answerText?.trim()
          ? `${prev.answerText.trim()}\n\n${data.ocrText || ""}`
          : data.ocrText || "",
      }));
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Failed to upload handwritten answer."
      );
    } finally {
      setUploadingImageQId(null);
      pendingUploadTargetRef.current = null;
    }
  }

  function renderModalityInput(
    sec: ExamSection,
    q: ExamQuestionSpec,
    resp: QuestionResponseInput,
    onUpdate: (updater: (prev: QuestionResponseInput) => QuestionResponseInput) => void
  ) {
    switch (q.modality) {
      case "mcq_single":
        return (
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-[#57534e]">
              Select one option
            </legend>
            {(q.options || []).map((opt, idx) => {
              const checked = resp.answerText === opt;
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
                    name={`mcq-${q.id}`}
                    value={opt}
                    checked={checked}
                    onChange={() =>
                      onUpdate((prev) => ({ ...prev, answerText: opt }))
                    }
                    className="mt-1 accent-[#9a3412]"
                  />
                  <span>{opt}</span>
                </label>
              );
            })}
          </fieldset>
        );

      case "mcq_multi_partial": {
        const selected = new Set(resp.selectedOptions || []);
        return (
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-[#57534e]">
              Select all applicable options (partial credit rules apply)
            </legend>
            {(q.options || []).map((opt, idx) => {
              const checked = selected.has(opt);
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
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      onUpdate((prev) => {
                        const curr = new Set(prev.selectedOptions || []);
                        if (curr.has(opt)) curr.delete(opt);
                        else curr.add(opt);
                        return { ...prev, selectedOptions: Array.from(curr) };
                      })
                    }
                    className="mt-1 accent-[#9a3412]"
                  />
                  <span>{opt}</span>
                </label>
              );
            })}
          </fieldset>
        );
      }

      case "numerical_tolerance": {
        const inputId = `num-${q.id}`;
        const tol =
          q.numericalTolerance ??
          parseScoringRules(sec.scoring_rules_json).numerical_tolerance ??
          0;
        return (
          <div className="space-y-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-4">
            <label
              htmlFor={inputId}
              className="block text-xs font-semibold text-[#57534e]"
            >
              Numeric Response (tolerance ±{tol})
            </label>
            <input
              id={inputId}
              type="number"
              step="any"
              value={resp.numericalValue ?? ""}
              onChange={(e) =>
                onUpdate((prev) => ({
                  ...prev,
                  numericalValue: e.target.value,
                }))
              }
              placeholder="Enter numeric value…"
              className="w-full max-w-xs rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 font-mono text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>
        );
      }

      case "matrix_match": {
        const rows = q.matrixRows || Object.keys(q.matrixPairs || {});
        const cols =
          q.matrixCols ||
          Array.from(
            new Set(
              Object.values(q.matrixPairs || {}).flatMap((v) =>
                Array.isArray(v) ? v : [v]
              )
            )
          );
        const selections = resp.matrixSelections || {};
        return (
          <div className="overflow-x-auto rounded-lg border border-[#e5dfd5] bg-white">
            <table className="w-full border-collapse text-xs">
              <thead className="bg-[#faf8f5] text-[#57534e]">
                <tr>
                  <th className="border-b border-r border-[#e5dfd5] px-3 py-2 text-left font-semibold">
                    Column I (Row)
                  </th>
                  {cols.map((col, cIdx) => (
                    <th
                      key={cIdx}
                      className="border-b border-[#e5dfd5] px-3 py-2 text-center font-semibold"
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rIdx) => {
                  const rowSel = selections[row];
                  const selectedList = Array.isArray(rowSel)
                    ? rowSel
                    : rowSel
                      ? [rowSel]
                      : [];
                  return (
                    <tr key={rIdx} className="border-b border-[#f3efe9] last:border-b-0">
                      <th
                        scope="row"
                        className="border-r border-[#e5dfd5] bg-[#faf8f5]/60 px-3 py-2.5 text-left font-medium text-[#1c1917]"
                      >
                        {row}
                      </th>
                      {cols.map((col, cIdx) => {
                        const isChecked = selectedList.includes(col);
                        return (
                          <td key={cIdx} className="px-3 py-2.5 text-center">
                            <label className="inline-flex cursor-pointer items-center justify-center gap-1">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() =>
                                  onUpdate((prev) => {
                                    const nextMap = {
                                      ...(prev.matrixSelections || {}),
                                    };
                                    const currVal = nextMap[row];
                                    const currArr = Array.isArray(currVal)
                                      ? [...currVal]
                                      : currVal
                                        ? [currVal]
                                        : [];
                                    if (currArr.includes(col)) {
                                      const filtered = currArr.filter(
                                        (x) => x !== col
                                      );
                                      if (filtered.length === 0) {
                                        delete nextMap[row];
                                      } else {
                                        nextMap[row] =
                                          filtered.length === 1
                                            ? filtered[0]
                                            : filtered;
                                      }
                                    } else {
                                      const nextArr = [...currArr, col];
                                      nextMap[row] =
                                        nextArr.length === 1
                                          ? nextArr[0]
                                          : nextArr;
                                    }
                                    return {
                                      ...prev,
                                      matrixSelections: nextMap,
                                    };
                                  })
                                }
                                className="accent-[#9a3412]"
                              />
                              <span className="sr-only">
                                Match {row} with {col}
                              </span>
                            </label>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      }

      case "passage_case_set": {
        const children = q.subQuestions || [];
        const subMap = resp.subResponses || {};
        return (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="max-h-96 overflow-y-auto rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-4">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
                Case / Passage Stimulus
              </div>
              <MarkdownView
                content={q.passageMarkdown || q.promptMarkdown}
                variant="companion"
              />
            </div>

            <div className="space-y-4">
              {children.map((subQ, sIdx) => {
                const subResp = subMap[subQ.id] || { questionId: subQ.id };
                return (
                  <div
                    key={subQ.id}
                    className="rounded-lg border border-[#e5dfd5] bg-white p-3.5"
                  >
                    <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold text-[#57534e]">
                      <span>Item {sIdx + 1}</span>
                      <span className="rounded bg-[#f3efe9] px-1.5 py-0.5 text-[10px]">
                        {formatModalityLabel(subQ.modality)}
                      </span>
                    </div>
                    <div className="mb-3 text-sm">
                      <MarkdownView
                        content={subQ.promptMarkdown}
                        variant="companion"
                      />
                    </div>
                    {renderModalityInput(sec, subQ, subResp, (subUpdater) =>
                      onUpdate((prev) => {
                        const prevSubs = prev.subResponses || {};
                        const prevChild = prevSubs[subQ.id] || {
                          questionId: subQ.id,
                        };
                        return {
                          ...prev,
                          subResponses: {
                            ...prevSubs,
                            [subQ.id]: subUpdater(prevChild),
                          },
                        };
                      })
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      }

      case "listening_audio": {
        const maxPlays = q.maxReplays ?? 2;
        const usedPlays = replayCounts[q.id] || 0;
        const remainingPlays = Math.max(0, maxPlays - usedPlays);
        const isPlaying = speakingActiveQId === q.id;
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
              <div className="flex items-center gap-2.5">
                <Headphones className="h-4 w-4 text-[#9a3412]" />
                <div>
                  <div className="text-xs font-semibold text-[#1c1917]">
                    Audio Stimulus (Replay Cap: {remainingPlays} of {maxPlays} left)
                  </div>
                  <div className="text-[11px] text-[#57534e]">
                    {isPlaying
                      ? "Playing audio briefing…"
                      : "Listen carefully before selecting your answer."}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={remainingPlays <= 0 || isPlaying}
                onClick={() => handlePlayListeningAudio(q)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-45"
              >
                {isPlaying ? (
                  <Volume2 className="h-3.5 w-3.5 animate-pulse" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {isPlaying
                  ? "Playing…"
                  : remainingPlays > 0
                    ? "Play Audio"
                    : "Replay Limit Reached"}
              </button>
            </div>

            {q.audioTranscript && (
              <details className="rounded-lg border border-[#e5dfd5] bg-white p-3 text-xs">
                <summary className="cursor-pointer font-medium text-[#57534e]">
                  Audio Transcript / Accessibility Fallback
                </summary>
                <p className="mt-2 leading-relaxed text-[#44403c]">
                  {q.audioTranscript}
                </p>
              </details>
            )}

            {q.options && q.options.length > 0 ? (
              renderModalityInput(
                sec,
                { ...q, modality: "mcq_single" },
                resp,
                onUpdate
              )
            ) : (
              <div>
                <label
                  htmlFor={`listen-${q.id}`}
                  className="mb-1 block text-xs font-medium text-[#57534e]"
                >
                  Your Answer from Audio
                </label>
                <textarea
                  id={`listen-${q.id}`}
                  rows={4}
                  value={resp.answerText || ""}
                  onChange={(e) =>
                    onUpdate((prev) => ({
                      ...prev,
                      answerText: e.target.value,
                    }))
                  }
                  placeholder="Summarize the answer heard in the audio clip…"
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white p-3 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>
            )}
          </div>
        );
      }

      case "speaking_recorded": {
        const isRec = recordingQId === q.id;
        const isTrans = transcribingQId === q.id;
        const transcriptId = `speak-${q.id}`;
        return (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
              <div className="flex items-center gap-2.5">
                <FileAudio className="h-4 w-4 text-[#0f766e]" />
                <div>
                  <div className="text-xs font-semibold text-[#1c1917]">
                    Spoken Response Recorder
                  </div>
                  <div className="text-[11px] text-[#57534e]">
                    {isRec
                      ? "Recording in progress… click Stop when done."
                      : isTrans
                        ? "Transcribing recorded audio…"
                        : "Record via microphone or enter transcript fallback below."}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  void handleToggleMicRecording(
                    sec.id,
                    q.id,
                    sec.subject_id
                  )
                }
                disabled={isTrans}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
                  isRec
                    ? "bg-rose-700 hover:bg-rose-800"
                    : "bg-[#0f766e] hover:bg-[#0d625b]"
                }`}
              >
                {isTrans ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isRec ? (
                  <Square className="h-3.5 w-3.5" />
                ) : (
                  <Mic className="h-3.5 w-3.5" />
                )}
                {isRec ? "Stop Recording" : isTrans ? "Transcribing…" : "Record Answer"}
              </button>
            </div>

            <div>
              <label
                htmlFor={transcriptId}
                className="mb-1 block text-xs font-medium text-[#57534e]"
              >
                Spoken Transcript / Text Fallback
              </label>
              <textarea
                id={transcriptId}
                rows={4}
                value={resp.audioTranscript ?? resp.answerText ?? ""}
                onChange={(e) =>
                  onUpdate((prev) => ({
                    ...prev,
                    audioTranscript: e.target.value,
                    answerText: e.target.value,
                  }))
                }
                placeholder="Your recorded transcript appears here, or type your spoken response directly…"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white p-3 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
          </div>
        );
      }

      case "oral_interview_viva": {
        const vivaInputId = `viva-${q.id}`;
        return (
          <div className="space-y-3">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950">
              <div className="flex items-center gap-2 font-semibold">
                <Sparkles className="h-4 w-4 text-[#9a3412]" />
                Oral Interview / Viva Handoff Notice
              </div>
              <p className="mt-1 leading-relaxed">
                This item simulates an oral viva / board defense. For real-time
                voice cross-examination, use the{" "}
                <strong>Live Interview Simulator</strong> inside the linked subject
                workspace, or submit your structured oral defense script below for
                immediate rubric scoring.
              </p>
            </div>

            <div>
              <label
                htmlFor={vivaInputId}
                className="mb-1 block text-xs font-medium text-[#57534e]"
              >
                Oral Defense Outline / Viva Response
              </label>
              <textarea
                id={vivaInputId}
                rows={5}
                value={resp.answerText || ""}
                onChange={(e) =>
                  onUpdate((prev) => ({ ...prev, answerText: e.target.value }))
                }
                placeholder="Write your structured oral defense, key statutory/mechanism points, and rebuttal…"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white p-3 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
          </div>
        );
      }

      case "written_essay":
      case "written_short":
      default: {
        const textareaId = `written-${q.id}`;
        const textVal = resp.answerText || "";
        const wordCount = textVal.trim()
          ? textVal.trim().split(/\s+/).length
          : 0;
        const isUploading = uploadingImageQId === q.id;
        const isEssay = q.modality === "written_essay";
        const targetWords = isEssay ? 500 : 200;
        const meterProgress = Math.min(targetWords * 1.25, wordCount);
        const overTarget = wordCount > targetWords * 1.15;
        return (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor={textareaId}
                  className="text-xs font-medium text-[#57534e]"
                >
                  {isEssay
                    ? `Long-Form Analytical Essay (${wordCount} / ~${targetWords}w)`
                    : `Short Problem-Solving Answer (${wordCount} / ~${targetWords}w)`}
                </label>
                <progress
                  max={Math.round(targetWords * 1.25)}
                  value={meterProgress}
                  aria-label="Target word count meter"
                  className={`h-2 w-24 overflow-hidden rounded-full ${
                    overTarget ? "accent-amber-600" : "accent-[#9a3412]"
                  }`}
                />
                {overTarget && (
                  <span className="text-[11px] font-medium text-amber-700">
                    Keep tight (~{targetWords}w ceiling)
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={isUploading}
                onClick={() => {
                  pendingUploadTargetRef.current = {
                    sectionId: sec.id,
                    questionId: q.id,
                    subjectId: sec.subject_id,
                  };
                  imageInputRef.current?.click();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
              >
                {isUploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Camera className="h-3.5 w-3.5 text-[#0f766e]" />
                )}
                Upload Handwritten Photo (OCR)
              </button>
            </div>

            <details className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs text-[#57534e]">
              <summary className="flex cursor-pointer items-center gap-1.5 font-semibold text-[#1c1917]">
                <BookOpen className="h-3.5 w-3.5 text-[#9a3412]" />
                {isEssay
                  ? "Analytical Essay Structure Cue (~500w)"
                  : "IRAC / Principle-Fact Structure Cue (~200w)"}
              </summary>
              {isEssay ? (
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  <li>
                    <strong>Thesis (1st para):</strong> State your direct, defensible stance upfront.
                  </li>
                  <li>
                    <strong>2–3 Pillars:</strong> One distinct claim + real-world / historical evidence per paragraph.
                  </li>
                  <li>
                    <strong>Counter-Argument &amp; Rebuttal:</strong> Acknowledge the strongest opposing view before weighing why your thesis holds.
                  </li>
                  <li>
                    <strong>Synthesis:</strong> Close cleanly without repeating earlier sentences word-for-word.
                  </li>
                </ul>
              ) : (
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  <li>
                    <strong>Issue:</strong> Pinpoint the exact dispute in 1–2 crisp lines.
                  </li>
                  <li>
                    <strong>Rule:</strong> Apply ONLY the given principle/statute — do not assume unstated external exceptions.
                  </li>
                  <li>
                    <strong>Application:</strong> Map each condition in the rule directly onto facts from the scenario.
                  </li>
                  <li>
                    <strong>Conclusion:</strong> Commit to a decisive outcome (liable / valid / meets condition) matching your application.
                  </li>
                </ul>
              )}
              <p className="mt-1.5 text-[11px] italic text-[#78716c]">
                Paper-mode tip: write by hand in 20–25m and snap a photo above to OCR-grade.
              </p>
            </details>

            {resp.uploadedImagePath && (
              <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/uploads/${resp.uploadedImagePath}`}
                  alt="Uploaded handwritten mock answer"
                  className="max-h-44 rounded object-contain"
                />
              </div>
            )}

            <textarea
              id={textareaId}
              rows={q.modality === "written_essay" ? 8 : 4}
              value={textVal}
              onChange={(e) =>
                onUpdate((prev) => ({ ...prev, answerText: e.target.value }))
              }
              placeholder="Write your clear, structured response…"
              className="w-full rounded-lg border border-[#d6cbbd] bg-white p-3 text-sm leading-relaxed text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
            />
          </div>
        );
      }
    }
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={`Mock Simulator — ${stage.title}`}
      subtitle={`Stage Kind: ${stage.stage_kind.replace(/_/g, " ")} · Timer Mode: ${stage.timer_mode.replace(/_/g, " ")}`}
      maxWidthClass="max-w-5xl"
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleHandwrittenFileSelected}
        className="hidden"
      />

      {errorMsg && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* PHASE 1: SETUP */}
      {phase === "setup" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 sm:grid-cols-3">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                Timer Architecture
              </div>
              <div className="mt-1 text-sm font-semibold text-[#1c1917]">
                {stage.timer_mode.replace(/_/g, " ")}
              </div>
              <p className="mt-0.5 text-xs text-[#57534e]">
                {stage.timer_mode === "strict_sectional_lock"
                  ? "Previous sections lock once submitted or timed out."
                  : stage.timer_mode === "per_module_adaptive"
                    ? "Module 1 accuracy dynamically routes Module 2 difficulty."
                    : stage.timer_mode === "multi_day_periods"
                      ? "Each section runs as a distinct sitting period."
                      : stage.timer_mode === "untimed_log"
                        ? "Open-ended practice timer with elapsed log."
                        : "Shared stage-wide countdown across all sections."}
              </p>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                Progression Gates
              </div>
              <div className="mt-1 space-y-0.5 text-xs text-[#1c1917]">
                <div>
                  Min Qualifying:{" "}
                  <strong>
                    {gateRules.qualifying_min_percent != null
                      ? `${gateRules.qualifying_min_percent}%`
                      : "None"}
                  </strong>
                </div>
                <div>
                  Counts Toward Merit:{" "}
                  <strong>
                    {gateRules.counts_toward_merit === false ? "No (Qualifying)" : "Yes"}
                  </strong>
                </div>
                {gateRules.shortlist_ratio != null && (
                  <div>
                    Shortlist Ratio: <strong>{gateRules.shortlist_ratio}</strong>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2.5">
              <div>
                <label
                  htmlFor={difficultySelectId}
                  className="mb-1 block text-xs font-medium text-[#57534e]"
                >
                  Initial Difficulty
                </label>
                <select
                  id={difficultySelectId}
                  value={difficulty}
                  onChange={(e) =>
                    setDifficulty(
                      e.target.value as "easy" | "medium" | "hard"
                    )
                  }
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                >
                  <option value="easy">Easy / Foundation</option>
                  <option value="medium">Standard Exam Level</option>
                  <option value="hard">Hard / Stretch</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor={countPerSectionId}
                  className="mb-1 block text-xs font-medium text-[#57534e]"
                >
                  Questions per Section
                </label>
                <input
                  id={countPerSectionId}
                  type="number"
                  min={1}
                  max={20}
                  value={questionCountPerSection}
                  onChange={(e) =>
                    setQuestionCountPerSection(
                      Math.min(20, Math.max(1, Number(e.target.value) || 4))
                    )
                  }
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[#57534e]">
              Attempt Mode:
            </span>
            {(
              [
                { id: "full_stage", label: "Full Stage" },
                { id: "sectional", label: "Sectional Drill" },
                ...(stage.timer_mode === "per_module_adaptive"
                  ? [{ id: "adaptive_sim" as const, label: "Adaptive Simulation" }]
                  : []),
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMockMode(opt.id)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  mockMode === opt.id
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              Sections in Stage ({stageSections.length})
            </div>
            {stageSections.map((sec) => {
              const rules = parseScoringRules(sec.scoring_rules_json);
              const mods = parseModalitiesList(sec.modalities_json);
              const checked = selectedSectionIds.includes(sec.id);
              return (
                <div
                  key={sec.id}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs ${
                    sec.is_exempt
                      ? "border-teal-200 bg-teal-50/40"
                      : "border-[#e5dfd5] bg-white"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    {mockMode === "sectional" && !sec.is_exempt && (
                      <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedSectionIds((prev) =>
                              prev.includes(sec.id)
                                ? prev.filter((id) => id !== sec.id)
                                : [...prev, sec.id]
                            )
                          }
                          className="accent-[#9a3412]"
                        />
                        <span className="font-semibold text-[#1c1917]">
                          {sec.title}
                        </span>
                      </label>
                    )}
                    {(mockMode !== "sectional" || sec.is_exempt) && (
                      <span className="font-semibold text-[#1c1917]">
                        {sec.title}
                      </span>
                    )}
                    {sec.is_exempt && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-800">
                        <ShieldCheck className="h-3 w-3" />
                        Exempt (Carried Forward)
                      </span>
                    )}
                    {rules.is_qualifying_only && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                        Qualifying Only
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#57534e]">
                    <span>
                      +{rules.correct_marks} / -{rules.wrong_penalty} / blank -
                      {rules.blank_penalty}
                    </span>
                    <span>·</span>
                    <span>{mods.map(formatModalityLabel).join(", ")}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {blankStrategyReport.hasAnyBlankPenaltyTrap && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div className="space-y-1">
                <div className="font-semibold">
                  Blank-Penalty Strategy Coach: Do NOT Leave Questions Blank
                </div>
                <p className="text-amber-900">
                  Sections{" "}
                  <strong>
                    {blankStrategyReport.sections
                      .filter((s) => s.recommendNeverLeaveBlank)
                      .map((s) => s.sectionTitle)
                      .join(", ")}
                  </strong>{" "}
                  deduct marks for blanks directly. A guessed answer can never score worse than a guaranteed blank deduction and carries positive expected value — prioritize pace so every item gets an attempt.
                </p>
              </div>
            </div>
          )}

          {stage.timer_mode === "combined" &&
            activeNonExemptSections.length >= 2 && (
              <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-[#1c1917]">
                      Target Time Split Planner ({Math.round(combinedTotalBudgetSec / 60)}m Combined Clock)
                    </div>
                    <div className="text-[11px] text-[#57534e]">
                      Set your planned minutes per part so you track pacing live without locking sections early.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTimeSplitOverridesMin({})}
                    className="rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                  >
                    Reset Defaults
                  </button>
                </div>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {activeNonExemptSections.map((sec) => (
                    <label
                      key={sec.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                    >
                      <span className="truncate font-medium text-[#1c1917]">
                        {sec.title}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1">
                        <input
                          type="number"
                          min={1}
                          max={600}
                          value={resolvedTimeSplitsMin[sec.id] ?? 30}
                          onChange={(e) => {
                            const val = Math.max(
                              1,
                              Math.round(Number(e.target.value) || 1)
                            );
                            setTimeSplitOverridesMin((prev) => ({
                              ...prev,
                              [sec.id]: val,
                            }));
                          }}
                          className="w-16 rounded border border-[#d6cbbd] px-1.5 py-0.5 text-right font-mono text-xs"
                        />
                        <span className="text-[11px] text-[#78716c]">min</span>
                      </span>
                    </label>
                  ))}
                </div>
                {(() => {
                  const plannedTotal = activeNonExemptSections.reduce(
                    (sum, s) => sum + (resolvedTimeSplitsMin[s.id] || 0),
                    0
                  );
                  const stageMin = Math.round(combinedTotalBudgetSec / 60);
                  return (
                    <div
                      className={`mt-2 text-[11px] font-medium ${
                        plannedTotal === stageMin
                          ? "text-teal-800"
                          : "text-amber-800"
                      }`}
                    >
                      Planned split sum: {plannedTotal}m / {stageMin}m stage total
                      {plannedTotal !== stageMin
                        ? " (adjust minutes to match stage clock exactly if desired)"
                        : " (balanced)"}
                    </div>
                  );
                })()}
              </div>
            )}

          <div className="flex items-center justify-end gap-2 border-t border-[#e5dfd5] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#d6cbbd] bg-white px-4 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={generating || activeNonExemptSections.length === 0}
              onClick={handleStartMock}
              className="inline-flex items-center gap-2 rounded-lg bg-[#9a3412] px-5 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {generating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Preparing Mock Exam…
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" />
                  Start Mock Simulation
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* PHASE 2: RUNNING */}
      {phase === "running" && currentSection && (
        <div className="space-y-4">
          {/* Top Runner Status & Timer Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
                  {untimedRecoveryMode
                    ? "untimed recovery drill"
                    : stage.timer_mode.replace(/_/g, " ")}
                </span>
                <span className="rounded bg-[#f3efe9] px-1.5 py-0.5 text-[10px] text-[#57534e]">
                  {generatorMode === "ai" ? "AI Grounded" : "Offline Grounded"}
                </span>
                {adaptiveRouteResult && (
                  <span className="rounded-full border border-teal-300 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-800">
                    Adaptive Route: {adaptiveRouteResult.toUpperCase()} (M1:{" "}
                    {adaptiveModule1Accuracy}%)
                  </span>
                )}
              </div>
              <div className="text-sm font-semibold text-[#1c1917]">
                Section {activeSectionIdx + 1} of{" "}
                {activeNonExemptSections.length}: {currentSection.title}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {untimedRecoveryMode || stage.timer_mode === "untimed_log" ? (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 font-mono text-xs font-semibold text-teal-900">
                  <Clock className="h-3.5 w-3.5 text-[#0f766e]" />
                  {untimedRecoveryMode ? "Recovery Elapsed:" : "Elapsed:"}{" "}
                  {formatClock(totalElapsedSec)}
                </div>
              ) : stage.timer_mode === "strict_sectional_lock" ? (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 font-mono text-xs font-semibold text-[#1c1917]">
                  <Timer className="h-3.5 w-3.5 text-[#9a3412]" />
                  Sec Left:{" "}
                  {formatClock(
                    Math.max(
                      0,
                      getSectionBudgetSec(currentSection) -
                        (sectionElapsedSec[currentSection.id] || 0)
                    )
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 font-mono text-xs font-semibold text-[#1c1917]">
                    <Timer className="h-3.5 w-3.5 text-[#9a3412]" />
                    Left:{" "}
                    {formatClock(
                      Math.max(0, combinedTotalBudgetSec - totalElapsedSec)
                    )}
                  </div>
                  {stage.timer_mode === "combined" &&
                    activeNonExemptSections.length >= 2 &&
                    resolvedTimeSplitsMin[currentSection.id] && (
                      <div
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] font-semibold ${
                          (sectionElapsedSec[currentSection.id] || 0) >
                          resolvedTimeSplitsMin[currentSection.id] * 60
                            ? "border-amber-300 bg-amber-50 text-amber-900"
                            : "border-[#e5dfd5] bg-white text-[#57534e]"
                        }`}
                      >
                        Part: {formatClock(sectionElapsedSec[currentSection.id] || 0)} /{" "}
                        {resolvedTimeSplitsMin[currentSection.id]}m
                      </div>
                    )}
                </div>
              )}

              {stage.timer_mode === "multi_day_periods" && (
                <button
                  type="button"
                  onClick={() => setTimerPaused((p) => !p)}
                  className="rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                >
                  {timerPaused ? "Resume Period" : "Pause Between Periods"}
                </button>
              )}

              <button
                type="button"
                disabled={submitting || routingAdaptive}
                onClick={handleRequestSubmitClick}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Submit Stage
              </button>
            </div>
          </div>

          {pendingSubmitConfirm && unansweredTrapInfo.trapBlankCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div>
                  <strong>
                    {unansweredTrapInfo.trapBlankCount} blank item(s)
                  </strong>{" "}
                  still open in{" "}
                  <strong>
                    {unansweredTrapInfo.trapSectionNames.join(", ")}
                  </strong>{" "}
                  (blank penalty guarantees mark loss — guessing scores at least as high).
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {unansweredTrapInfo.firstTrapTarget && (
                  <button
                    type="button"
                    onClick={() => {
                      const t = unansweredTrapInfo.firstTrapTarget!;
                      setActiveSectionIdx(t.sectionIdx);
                      setActiveQuestionIdx(t.questionIdx);
                      setPendingSubmitConfirm(false);
                    }}
                    className="rounded-lg border border-amber-400 bg-white px-2.5 py-1 font-semibold text-amber-950 hover:bg-amber-100"
                  >
                    Jump to Blank Item
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSubmitMock()}
                  className="rounded-lg bg-[#9a3412] px-2.5 py-1 font-semibold text-white hover:bg-[#7c2d12]"
                >
                  Confirm Final Submit
                </button>
                <button
                  type="button"
                  onClick={() => setPendingSubmitConfirm(false)}
                  className="rounded-lg px-2 py-1 text-amber-900 hover:bg-amber-100"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Pass 1 / Pass 2 / Pass 3 Pacing Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs">
            <span className="font-semibold text-[#57534e]">
              Pass Pacing Mode:
            </span>
            <div className="flex flex-wrap gap-1.5">
              {PASS_PACING_OPTIONS.map((item) => (
                <button
                  key={item.pass}
                  type="button"
                  onClick={() => switchPass(item.pass)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    activePass === item.pass
                      ? "border-[#9a3412] bg-[#9a3412] text-white"
                      : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Section Navigation Strip (respects strict_sectional_lock & exemptions) */}
          <div className="flex flex-wrap gap-1.5">
            {activeSittingSections.map((sec) => {
              if (sec.is_exempt) {
                return (
                  <span
                    key={sec.id}
                    className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-medium text-teal-800"
                  >
                    <ShieldCheck className="h-3 w-3" />
                    {sec.title} (Exempt)
                  </span>
                );
              }
              const nonExIdx = activeNonExemptSections.findIndex(
                (x) => x.id === sec.id
              );
              const isCurrent = nonExIdx === activeSectionIdx;
              const isLockedByStrict =
                !untimedRecoveryMode &&
                stage.timer_mode === "strict_sectional_lock" &&
                (lockedSectionIds.has(sec.id) || nonExIdx > activeSectionIdx);
              const isLockedByAdaptive =
                !untimedRecoveryMode &&
                stage.timer_mode === "per_module_adaptive" &&
                (lockedSectionIds.has(sec.id) || nonExIdx > activeSectionIdx);
              const isLocked = isLockedByStrict || isLockedByAdaptive;
              const isPeriodDone = completedPeriodIds.has(sec.id);

              return (
                <button
                  key={sec.id}
                  type="button"
                  disabled={isLocked || routingAdaptive}
                  onClick={() => {
                    if (!isLocked) {
                      setActiveSectionIdx(nonExIdx);
                      setActiveQuestionIdx(0);
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                    isCurrent
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : isLocked
                        ? "cursor-not-allowed border-[#e5dfd5] bg-[#f3efe9] text-[#a8a29e]"
                        : isPeriodDone
                          ? "border-teal-200 bg-teal-50 text-teal-800"
                          : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                  }`}
                >
                  {isLocked && <Lock className="h-3 w-3" />}
                  {isPeriodDone && !isLocked && (
                    <CheckCircle2 className="h-3 w-3" />
                  )}
                  <span>
                    {stage.timer_mode === "multi_day_periods"
                      ? `Period ${nonExIdx + 1}: ${sec.title}`
                      : sec.title}
                  </span>
                </button>
              );
            })}
          </div>

          {routingAdaptive && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              <Loader2 className="h-4 w-4 animate-spin" />
              Evaluating Module 1 accuracy and calibrating adaptive Module 2…
            </div>
          )}

          {/* Question Pills within Active Section */}
          <div className="flex flex-wrap gap-1.5">
            {currentQuestions.map((q, qIdx) => {
              const r = (responsesBySectionId[currentSection.id] || {})[q.id];
              const hasResp = Boolean(
                r &&
                  (r.answerText?.trim() ||
                    r.audioTranscript?.trim() ||
                    r.uploadedImagePath ||
                    (r.selectedOptions && r.selectedOptions.length > 0) ||
                    (r.numericalValue !== undefined &&
                      r.numericalValue !== null &&
                      String(r.numericalValue).trim() !== "") ||
                    (r.matrixSelections &&
                      Object.keys(r.matrixSelections).length > 0) ||
                    (r.subResponses && Object.keys(r.subResponses).length > 0))
              );
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setActiveQuestionIdx(qIdx)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                    qIdx === activeQuestionIdx
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : hasResp
                        ? "border-teal-200 bg-teal-50 text-teal-800"
                        : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                  }`}
                >
                  Q{qIdx + 1}
                </button>
              );
            })}
          </div>

          {/* Active Question Card */}
          {currentQuestion && (
            <div className="rounded-xl border border-[#e5dfd5] bg-white p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f3efe9] pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-[#f3efe9] px-2 py-0.5 text-[11px] font-semibold text-[#1c1917]">
                    {formatModalityLabel(currentQuestion.modality)}
                  </span>
                  {(() => {
                    const qOrigin: QuestionOriginBadge =
                      currentQuestion.questionOrigin ?? "ai_generated";
                    const originMeta = ORIGIN_BADGE_DISPLAY[qOrigin];
                    return (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${originMeta.className}`}
                      >
                        {originMeta.label}
                      </span>
                    );
                  })()}
                  {currentQuestion.citation && (
                    <span className="text-[11px] text-[#78716c]">
                      {currentQuestion.citation}
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-[#78716c]">
                  Item {activeQuestionIdx + 1} of {currentQuestions.length}
                </span>
              </div>

              {currentQuestion.modality !== "passage_case_set" && (
                <div className="mt-4">
                  <MarkdownView
                    content={currentQuestion.promptMarkdown}
                    variant="editorial"
                  />
                </div>
              )}

              <div className="mt-4">
                {renderModalityInput(
                  currentSection,
                  currentQuestion,
                  (responsesBySectionId[currentSection.id] || {})[
                    currentQuestion.id
                  ] || { questionId: currentQuestion.id },
                  (updater) =>
                    updateResponse(
                      currentSection.id,
                      currentQuestion.id,
                      updater
                    )
                )}
              </div>

              {/* 1-Tap Confidence Selector */}
              <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-[#f3efe9] pt-3">
                <span className="text-[11px] font-medium text-[#57534e]">
                  Confidence:
                </span>
                {CONFIDENCE_TIER_OPTIONS.map((opt) => {
                  const active = confidenceMap[currentQuestion.id] === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setConfidenceMap((prev) => ({
                          ...prev,
                          [currentQuestion.id]: opt.value,
                        }))
                      }
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold transition-colors ${
                        active
                          ? opt.activeClass
                          : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {/* Navigation Footer */}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[#f3efe9] pt-4">
                <button
                  type="button"
                  disabled={activeQuestionIdx <= 0}
                  onClick={() => setActiveQuestionIdx((i) => i - 1)}
                  className="rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] disabled:opacity-40"
                >
                  ← Previous Item
                </button>

                <div className="flex items-center gap-2">
                  {activeQuestionIdx < currentQuestions.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => setActiveQuestionIdx((i) => i + 1)}
                      className="rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#292524]"
                    >
                      Next Item →
                    </button>
                  ) : activeSectionIdx < activeNonExemptSections.length - 1 ? (
                    <button
                      type="button"
                      disabled={routingAdaptive}
                      onClick={() => void handleAdvanceSection()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12]"
                    >
                      {untimedRecoveryMode
                        ? "Next Section →"
                        : stage.timer_mode === "strict_sectional_lock"
                          ? "Lock & Advance Section →"
                          : stage.timer_mode === "per_module_adaptive"
                            ? "Complete Module 1 & Route →"
                            : stage.timer_mode === "multi_day_periods"
                              ? "Complete Period & Continue →"
                              : "Next Section →"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleRequestSubmitClick}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0d625b]"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Finish &amp; Score Mock
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* PHASE 3: RESULTS */}
      {phase === "results" && stageResult && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
            <div>
              <div className="flex items-center gap-2">
                {stageResult.qualified ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-2.5 py-0.5 text-xs font-semibold text-teal-800">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Qualified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
                    <XCircle className="h-3.5 w-3.5" />
                    Not Qualified
                  </span>
                )}
                {stageResult.adaptiveRoute && (
                  <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                    Adaptive Route: {stageResult.adaptiveRoute}
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-xs text-[#57534e]">
                {stageResult.qualifyingReasons.join(" ")}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {recoveryData.missedCount > 0 && (
                <button
                  type="button"
                  onClick={handleStartUntimedRecovery}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-amber-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Redo Missed Items ({recoveryData.missedCount}) Untimed
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setUntimedRecoveryMode(false);
                  setSelfReviewChecks({});
                  setPhase("setup");
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                New Mock Sitting
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5">
              <div className="text-[11px] font-medium uppercase text-[#57534e]">
                Raw Score
              </div>
              <div className="mt-1 text-2xl font-bold text-[#1c1917]">
                {stageResult.rawScore}
                <span className="text-xs font-normal text-[#78716c]">
                  /{stageResult.maxScore}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3.5">
              <div className="text-[11px] font-medium uppercase text-teal-800">
                Accuracy %
              </div>
              <div className="mt-1 text-2xl font-bold text-teal-900">
                {stageResult.percentage}%
              </div>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3.5">
              <div className="text-[11px] font-medium uppercase text-amber-900">
                Scaled ({stageResult.scaleTransform.replace("_", " ")})
              </div>
              <div className="mt-1 text-2xl font-bold text-amber-950">
                {stageResult.scaledScore}
              </div>
            </div>

            <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5">
              <div className="text-[11px] font-medium uppercase text-[#57534e]">
                Duration &amp; Review Budget
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-[#1c1917]">
                {formatClock(totalElapsedSec)}
              </div>
              <div className="mt-0.5 text-[11px] text-[#78716c]">
                Suggested 1.1x review:{" "}
                <strong className="text-[#9a3412]">
                  {Math.max(10, Math.round((totalElapsedSec / 60) * 1.1))}m
                </strong>
              </div>
            </div>
          </div>

          {(() => {
            const totals = stageResult.sectionResults.reduce(
              (acc, s) => {
                if (s.isExempt) return acc;
                acc.correct += s.correctCount;
                acc.partial += s.partialCount;
                acc.wrong += s.wrongCount;
                acc.blank += s.blankCount;
                return acc;
              },
              { correct: 0, partial: 0, wrong: 0, blank: 0 }
            );
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-semibold text-[#1c1917]">
                    Attempt Outcome Audit:
                  </span>
                  <span className="text-teal-800 font-semibold">
                    {totals.correct} Right
                  </span>
                  {totals.partial > 0 && (
                    <span className="text-amber-800 font-semibold">
                      {totals.partial} Partial
                    </span>
                  )}
                  <span className="text-rose-700 font-semibold">
                    {totals.wrong} Wrong
                  </span>
                  <span className="text-[#57534e] font-semibold">
                    {totals.blank} Blank
                  </span>
                </div>
                {totals.blank > 0 && blankStrategyReport.hasAnyBlankPenaltyTrap && (
                  <span className="text-[11px] font-medium text-amber-900">
                    Tip: Convert blanks in penalty sections into eliminated guesses next sitting.
                  </span>
                )}
              </div>
            );
          })()}

          {paperCraftSession && (
            <PaperCraftAutopsyPanel
              trackId={trackId}
              session={paperCraftSession}
            />
          )}

          {newlyExemptIds.length > 0 && (
            <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs text-teal-900">
              <Award className="h-4 w-4 shrink-0 text-teal-700" />
              <span>
                Paper Exemption Carry-Forward earned on{" "}
                <strong>{newlyExemptIds.length}</strong> section(s) — saved for
                future sittings!
              </span>
            </div>
          )}

          <div className="space-y-3">
            {stageResult.sectionResults.map((secRes) => (
              <div
                key={secRes.sectionId}
                className="rounded-xl border border-[#e5dfd5] bg-white p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f3efe9] pb-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[#1c1917]">
                      {secRes.title}
                    </span>
                    {secRes.isExempt && (
                      <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-800">
                        Exempt (Skipped)
                      </span>
                    )}
                    {secRes.isQualifyingOnly && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                        Qualifying Only
                      </span>
                    )}
                    {!secRes.passedSectionalCutoff && (
                      <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                        Below Cutoff ({secRes.sectionalCutoff})
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-semibold text-[#1c1917]">
                    {secRes.isExempt
                      ? "Exempt Preserved"
                      : `${secRes.rawScore}/${secRes.maxScore} (${secRes.percentage}%) · ${secRes.correctCount}✓ ${secRes.partialCount}~ ${secRes.wrongCount}✕ ${secRes.blankCount}○`}
                    {!secRes.isExempt &&
                      (sectionElapsedSec[secRes.sectionId] ||
                        stageResult.sectionTimeSec?.[secRes.sectionId]) !==
                        undefined && (
                        <span className="ml-2 font-mono text-[11px] font-normal text-[#57534e]">
                          [
                          {formatClock(
                            stageResult.sectionTimeSec?.[secRes.sectionId] ??
                              sectionElapsedSec[secRes.sectionId] ??
                              0
                          )}
                          {stageResult.timeSplitTargetsMin?.[secRes.sectionId]
                            ? ` / ${stageResult.timeSplitTargetsMin[secRes.sectionId]}m target`
                            : ""}
                          ]
                        </span>
                      )}
                  </div>
                </div>

                {secRes.questionResults.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {secRes.questionResults.map((qr, qIdx) => {
                      const draftKey = `${secRes.sectionId}:${qr.questionId}`;
                      const draft = errorLogDrafts[draftKey];
                      const qSpec = (
                        questionsBySectionId[secRes.sectionId] || []
                      ).find((q) => q.id === qr.questionId);
                      const excerpt = qSpec?.promptMarkdown
                        ? qSpec.promptMarkdown
                            .replace(/[#*`>\n]+/g, " ")
                            .trim()
                            .slice(0, 140)
                        : null;
                      return (
                        <div
                          key={qr.questionId}
                          className="rounded-lg border border-[#f3efe9] bg-[#faf8f5] p-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#1c1917]">
                              Q{qIdx + 1} · {formatModalityLabel(qr.modality)}
                            </span>
                            <span
                              className={`font-semibold ${
                                qr.outcome === "correct"
                                  ? "text-teal-700"
                                  : qr.outcome === "partial"
                                    ? "text-amber-700"
                                    : "text-rose-700"
                              }`}
                            >
                              {qr.marks}/{qr.maxMarks} ({qr.outcome})
                            </span>
                          </div>
                          {excerpt && (
                            <p className="mt-1 text-[11px] italic text-[#78716c]">
                              {excerpt}
                              {qSpec && qSpec.promptMarkdown.length > 140
                                ? "…"
                                : ""}
                            </p>
                          )}
                          {qr.feedbackMarkdown && (
                            <p className="mt-1 text-[#57534e]">
                              {qr.feedbackMarkdown}
                            </p>
                          )}
                          {(qr.modality === "written_short" ||
                            qr.modality === "written_essay") &&
                            qr.outcome !== "correct" && (
                              <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#ece6dc] pt-2">
                                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
                                  Self-Review:
                                </span>
                                {SELF_REVIEW_PILLS.map((label) => {
                                  const checked = Boolean(
                                    selfReviewChecks[draftKey]?.[label]
                                  );
                                  return (
                                    <button
                                      key={label}
                                      type="button"
                                      aria-pressed={checked}
                                      onClick={() =>
                                        setSelfReviewChecks((prev) => ({
                                          ...prev,
                                          [draftKey]: {
                                            ...(prev[draftKey] || {}),
                                            [label]: !checked,
                                          },
                                        }))
                                      }
                                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                                        checked
                                          ? "border-teal-300 bg-teal-50 text-[#0f766e]"
                                          : "border-[#d6cbbd] bg-white text-[#57534e] hover:bg-[#f3efe9]"
                                      }`}
                                    >
                                      {checked ? "✓ " : ""}
                                      {label}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          {qr.outcome !== "correct" && draft && (
                            <div className="mt-2 grid gap-2 border-t border-[#ece6dc] pt-2 sm:grid-cols-12">
                              <select
                                aria-label={`Mistake cause for Q${qIdx + 1}`}
                                value={draft.cause}
                                onChange={(e) => {
                                  const nextCause = e.target
                                    .value as ErrorCauseTag;
                                  setErrorLogDrafts((prev) => ({
                                    ...prev,
                                    [draftKey]: {
                                      ...(prev[draftKey] || { note: "" }),
                                      cause: nextCause,
                                    },
                                  }));
                                }}
                                className="rounded border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] text-[#1c1917] sm:col-span-4"
                              >
                                {ERROR_CAUSE_LABELS.map((c) => (
                                  <option key={c.value} value={c.value}>
                                    {c.label}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="text"
                                aria-label={`Takeaway note for Q${qIdx + 1}`}
                                value={draft.note}
                                onChange={(e) => {
                                  const nextNote = e.target.value;
                                  setErrorLogDrafts((prev) => ({
                                    ...prev,
                                    [draftKey]: {
                                      ...(prev[draftKey] || {
                                        cause: "conceptual_gap",
                                      }),
                                      note: nextNote,
                                    },
                                  }));
                                }}
                                placeholder="Why missed / rule or fix to remember next sitting…"
                                className="rounded border border-[#d6cbbd] bg-white px-2.5 py-1 text-[11px] text-[#1c1917] sm:col-span-8"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>

          {errorSaveNotice && (
            <div className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-medium text-teal-900">
              {errorSaveNotice}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e5dfd5] pt-3">
            {lastAttemptId && Object.keys(errorLogDrafts).length > 0 ? (
              <button
                type="button"
                disabled={savingErrorLogs}
                onClick={() => void handleSaveErrorLogs()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412] bg-[#fff7ed] px-4 py-2 text-xs font-semibold text-[#9a3412] hover:bg-amber-100 disabled:opacity-50"
              >
                {savingErrorLogs ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save Error Log &amp; Sync Knowledge Gaps
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524]"
            >
              Done &amp; Return to Dashboard
            </button>
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
