"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  BookOpen,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Flag,
  HelpCircle,
  History,
  LayoutGrid,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  PanelRightClose,
  PenTool,
  Play,
  RotateCcw,
  Save,
  Send,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { MarkdownView } from "@/components/MarkdownView";
import type {
  ConfidenceLevel,
  ErrorCategory,
  ExamConfig,
  ExamProfile,
  LearningNode,
  NlsatPartASummary,
  NlsatPartBItemResult,
  QuestionOrigin,
  QuestionVerificationStatus,
  SubjectiveTemplateDefault,
} from "@/lib/exam/types";
import type { PaperCraftTelemetry } from "@/types/study-studio-v6-7";
import { PaperCraftAutopsyPanel } from "./PaperCraftAutopsyPanel";

export interface NlsatMockRunnerProps {
  profile: ExamProfile;
  trackId?: string | null;
  stageId?: string | null;
  nodes?: LearningNode[];
  subjectId?: string;
  onAttemptCompleted?: () => void;
  onOpenSettings?: () => void;
  linkedTracks?: Array<{
    id: string;
    track_type?: string;
    title: string;
    role_label?: string;
  }>;
  onBackToReader?: () => void;
  onOpenBlueprintSetup?: () => void;
  paletteOpen?: boolean;
  onPaletteOpenChange?: (open: boolean) => void;
  focusMode?: boolean;
  onToggleFocusMode?: () => void;
  onMockRunningChange?: (running: boolean) => void;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

type MockMode = "part_a" | "part_b" | "full";
type DeliveryView = "cbt" | "pen_paper";
type RunnerPhase = "setup" | "part_a" | "part_a_results" | "part_b" | "part_b_results";

interface GeneratedPartAQuestion {
  id: string;
  passage: string;
  question_stem: string;
  options: [string, string, string, string];
  correct_index: 0 | 1 | 2 | 3;
  rationale: string;
  section_key: string;
  section_label: string;
  node_ids: string[];
  bloom_level: string;
  question_origin: QuestionOrigin;
  verification_status: QuestionVerificationStatus;
}

interface GeneratedPartBPrompt {
  question_id: string;
  template_id: string;
  title: string;
  part_key: string;
  prompt: string;
  max_marks: number;
  word_limit?: number;
  rubric: SubjectiveTemplateDefault["rubric"];
}

interface PartBAnswerDraft {
  answerText: string;
  imageBase64: string | null;
  imageMimeType: string | null;
  imagePreviewUrl: string | null;
  fileName: string | null;
}

interface PastMockAttemptRow {
  id: string;
  mode?: string;
  raw_score?: number | null;
  max_score?: number | null;
  percentage?: number | null;
  created_at: string;
}

const ORIGIN_BADGE_META: Record<
  QuestionOrigin,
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

const ERROR_CATEGORY_OPTIONS: Array<{
  value: Exclude<ErrorCategory, null>;
  label: string;
}> = [
  { value: "concept_gap", label: "Concept Gap" },
  { value: "misread", label: "Misread" },
  { value: "time_pressure", label: "Time Pressure" },
  { value: "careless", label: "Careless" },
  { value: "guess", label: "Guess" },
];

const CONFIDENCE_OPTIONS: Array<{
  value: ConfidenceLevel;
  label: string;
  activeClass: string;
}> = [
  {
    value: "low",
    label: "Wild Guess",
    activeClass: "border-stone-500 bg-stone-800 text-white",
  },
  {
    value: "medium",
    label: "50-50",
    activeClass: "border-amber-600 bg-amber-600 text-white",
  },
  {
    value: "high",
    label: "Sure-Shot",
    activeClass: "border-[#0f766e] bg-[#0f766e] text-white",
  },
];

function resolveConfig(profile: ExamProfile): ExamConfig {
  if (profile.config) return profile.config;
  try {
    return JSON.parse(profile.config_json) as ExamConfig;
  } catch {
    return {
      delivery_mode: "offline_pen_paper",
      duration_minutes: 150,
      total_marks: 150,
      correct_marks: 1,
      wrong_penalty: 0.25,
      unanswered_penalty: 0.25,
      sections: [],
    };
  }
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function normalizeOrigin(raw: unknown): QuestionOrigin {
  if (
    raw === "official_sample" ||
    raw === "past_paper" ||
    raw === "third_party" ||
    raw === "ai_generated"
  ) {
    return raw;
  }
  return "ai_generated";
}

function normalizeVerification(raw: unknown): QuestionVerificationStatus {
  if (
    raw === "human_verified" ||
    raw === "ai_verified" ||
    raw === "unverified"
  ) {
    return raw;
  }
  return "ai_verified";
}

function buildFallbackPartBPrompts(
  templates: SubjectiveTemplateDefault[],
  quickMode: boolean
): GeneratedPartBPrompt[] {
  const prompts: GeneratedPartBPrompt[] = [];
  for (const tpl of templates) {
    const count = quickMode ? 1 : Math.max(1, tpl.question_count || 1);
    for (let i = 0; i < count; i += 1) {
      const idxLabel = count > 1 ? ` #${i + 1}` : "";
      const isEssay =
        tpl.part_key.includes("essay") || (tpl.word_limit ?? 0) >= 350;
      prompts.push({
        question_id: `${tpl.id}-${i + 1}`,
        template_id: tpl.id,
        title: `${tpl.title}${idxLabel}`,
        part_key: tpl.part_key,
        prompt: isEssay
          ? `Write a structured analytical essay (within ${tpl.word_limit ?? 500} words) evaluating whether regulatory AI transparency rules should supersede commercial trade-secret protections in public procurement. Present a clear thesis, balanced counterarguments, and institutional safeguards.`
          : `Principle${idxLabel}: A statutory notification takes effect only upon publication in the Official Gazette unless the statute expressly provides for an earlier date. Fact Scenario: A licensing authority issued an internal circular restricting permits on March 1, but published it in the Gazette on March 18. A candidate applied on March 10 and was rejected under the circular. Apply IRAC reasoning without assuming outside legal rules.`,
        max_marks: tpl.marks_per_question || 12,
        word_limit: tpl.word_limit,
        rubric: tpl.rubric ?? [],
      });
    }
  }
  return prompts;
}

function normalizeGeneratedPayload(
  raw: Record<string, unknown>,
  config: ExamConfig,
  mode: MockMode,
  questionLength: number
): {
  partA: GeneratedPartAQuestion[];
  partB: GeneratedPartBPrompt[];
} {
  const rawPartA = (raw.partAQuestions ??
    raw.partA ??
    raw.questions ??
    []) as Array<Record<string, unknown>>;

  const sectionMap = new Map<string, string>();
  for (const sec of config.sections ?? []) {
    sectionMap.set(sec.section_key, sec.label);
  }

  const partA: GeneratedPartAQuestion[] = rawPartA.map((q, idx) => {
    const rawOpts = Array.isArray(q.options) ? q.options : [];
    const options: [string, string, string, string] = [
      String(rawOpts[0] ?? "Option A"),
      String(rawOpts[1] ?? "Option B"),
      String(rawOpts[2] ?? "Option C"),
      String(rawOpts[3] ?? "Option D"),
    ];
    const secKey = String(q.section_key ?? q.sectionKey ?? "part-a-rc");
    const ci = Number(q.correct_index ?? q.correctIndex ?? 0);
    const correct_index = (
      ci >= 0 && ci <= 3 ? ci : 0
    ) as 0 | 1 | 2 | 3;

    return {
      id: String(q.id ?? q.questionId ?? `mock-q-${idx + 1}`),
      passage: String(q.passage ?? q.passage_text ?? ""),
      question_stem: String(
        q.question_stem ?? q.stem ?? q.question_text ?? q.prompt ?? ""
      ),
      options,
      correct_index,
      rationale: String(q.rationale ?? q.explanation ?? ""),
      section_key: secKey,
      section_label: String(
        q.section_label ?? q.sectionLabel ?? sectionMap.get(secKey) ?? secKey
      ),
      node_ids: Array.isArray(q.node_ids)
        ? q.node_ids.map(String)
        : Array.isArray(q.nodeIds)
          ? q.nodeIds.map(String)
          : [],
      bloom_level: String(q.bloom_level ?? "apply"),
      question_origin: normalizeOrigin(q.question_origin ?? q.origin),
      verification_status: normalizeVerification(q.verification_status),
    };
  });

  const rawPartB = (raw.partBPrompts ??
    raw.partB ??
    raw.subjectivePrompts ??
    []) as Array<Record<string, unknown>>;

  const apiTemplates = (raw.subjective_templates ??
    raw.templates ??
    raw.subjectiveTemplates ??
    config.subjective_templates ??
    []) as SubjectiveTemplateDefault[];

  let partB: GeneratedPartBPrompt[] = rawPartB.map((item, idx) => ({
    question_id: String(
      item.question_id ?? item.questionId ?? item.id ?? `partb-${idx + 1}`
    ),
    template_id: String(
      item.template_id ?? item.templateId ?? `tpl-${idx + 1}`
    ),
    title: String(item.title ?? `Subjective Question ${idx + 1}`),
    part_key: String(item.part_key ?? item.partKey ?? "part_b_legal"),
    prompt: String(item.prompt ?? item.question_stem ?? ""),
    max_marks: Number(item.max_marks ?? item.maxMarks ?? item.marks ?? 12),
    word_limit:
      typeof item.word_limit === "number"
        ? item.word_limit
        : typeof item.wordLimit === "number"
          ? item.wordLimit
          : undefined,
    rubric: Array.isArray(item.rubric)
      ? (item.rubric as SubjectiveTemplateDefault["rubric"])
      : [],
  }));

  if (partB.length === 0 && mode !== "part_a" && apiTemplates.length > 0) {
    partB = buildFallbackPartBPrompts(apiTemplates, questionLength <= 5);
  }

  return { partA, partB };
}

export function NlsatMockRunner({
  profile,
  trackId = null,
  stageId = null,
  nodes = [],
  subjectId,
  onAttemptCompleted,
  onOpenSettings,
  linkedTracks,
  onBackToReader,
  onOpenBlueprintSetup,
  paletteOpen,
  onPaletteOpenChange,
  focusMode,
  onToggleFocusMode,
  onMockRunningChange,
  sidebarOpen,
  onToggleSidebar,
}: NlsatMockRunnerProps) {
  const config = useMemo(() => resolveConfig(profile), [profile]);
  const partASections = useMemo(
    () =>
      (config.sections ?? []).filter(
        (s) => s.part === "Part A" || s.modality === "mcq"
      ),
    [config]
  );

  // Setup configuration
  const [mode, setMode] = useState<MockMode>("full");
  const [questionLength, setQuestionLength] = useState<5 | 25 | 75>(5);
  const [sectionFilter, setSectionFilter] = useState<string>("all");
  const [deliveryView, setDeliveryView] = useState<DeliveryView>(
    config.delivery_mode === "offline_pen_paper" ? "pen_paper" : "cbt"
  );

  // Lifecycle state
  const [phase, setPhase] = useState<RunnerPhase>("setup");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pastAttempts, setPastAttempts] = useState<PastMockAttemptRow[]>([]);
  const [serverTemplates, setServerTemplates] = useState<
    SubjectiveTemplateDefault[]
  >(config.subjective_templates ?? []);

  // Toolbar popover & collapsible palette state
  const [internalPaletteOpen, setInternalPaletteOpen] = useState(true);
  const isPaletteOpen =
    paletteOpen !== undefined ? paletteOpen : internalPaletteOpen;
  const setPaletteOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === "function" ? next(isPaletteOpen) : next;
      if (paletteOpen === undefined) {
        setInternalPaletteOpen(resolved);
      }
      onPaletteOpenChange?.(resolved);
    },
    [isPaletteOpen, onPaletteOpenChange, paletteOpen]
  );

  const [scoringOpen, setScoringOpen] = useState(false);
  const [sessionOpen, setSessionOpen] = useState(false);
  const scoringContainerRef = useRef<HTMLDivElement | null>(null);
  const scoringTriggerRef = useRef<HTMLButtonElement | null>(null);
  const sessionContainerRef = useRef<HTMLDivElement | null>(null);
  const sessionTriggerRef = useRef<HTMLButtonElement | null>(null);
  const scoringPanelId = useId();
  const sessionPanelId = useId();
  const paletteAsideId = useId();

  const onMockRunningChangeRef = useRef(onMockRunningChange);
  useEffect(() => {
    onMockRunningChangeRef.current = onMockRunningChange;
  }, [onMockRunningChange]);

  useEffect(() => {
    onMockRunningChangeRef.current?.(phase === "part_a" || phase === "part_b");
  }, [phase]);

  useEffect(() => {
    return () => {
      onMockRunningChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    if (!scoringOpen && !sessionOpen) return;

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (
        scoringOpen &&
        scoringContainerRef.current &&
        target &&
        !scoringContainerRef.current.contains(target)
      ) {
        setScoringOpen(false);
      }
      if (
        sessionOpen &&
        sessionContainerRef.current &&
        target &&
        !sessionContainerRef.current.contains(target)
      ) {
        setSessionOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (scoringOpen) {
        setScoringOpen(false);
        scoringTriggerRef.current?.focus();
      }
      if (sessionOpen) {
        setSessionOpen(false);
        sessionTriggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [scoringOpen, sessionOpen]);

  // Part A session state
  const [partAQuestions, setPartAQuestions] = useState<GeneratedPartAQuestion[]>(
    []
  );
  const [activeQIndex, setActiveQIndex] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState<
    Record<string, number | null>
  >({});
  const [confidenceMap, setConfidenceMap] = useState<
    Record<string, ConfidenceLevel>
  >({});
  const [flaggedMap, setFlaggedMap] = useState<Record<string, boolean>>({});
  const [timeSpentMsMap, setTimeSpentMsMap] = useState<Record<string, number>>(
    {}
  );
  const questionEnterTimestampRef = useRef<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [activePass, setActivePass] = useState<1 | 2 | 3>(1);
  const [passSeconds, setPassSeconds] = useState<{ 1: number; 2: number; 3: number }>({
    1: 0,
    2: 0,
    3: 0,
  });
  const passEnterTimestampRef = useRef<number | null>(null);
  const [partAPaperCraftSession, setPartAPaperCraftSession] =
    useState<PaperCraftTelemetry | null>(null);

  // Part A submitted state
  const [partAAttemptId, setPartAAttemptId] = useState<string | null>(null);
  const [partASummary, setPartASummary] = useState<NlsatPartASummary | null>(
    null
  );
  const [errorTags, setErrorTags] = useState<Record<string, ErrorCategory>>({});
  const [savingTagId, setSavingTagId] = useState<string | null>(null);
  const [attemptRowIdByQId, setAttemptRowIdByQId] = useState<
    Record<string, string>
  >({});

  // Part B session state
  const [partBPrompts, setPartBPrompts] = useState<GeneratedPartBPrompt[]>([]);
  const [partBDrafts, setPartBDrafts] = useState<
    Record<string, PartBAnswerDraft>
  >({});
  const [partBRemainingSeconds, setPartBRemainingSeconds] = useState<number>(0);
  const [partBAttemptId, setPartBAttemptId] = useState<string | null>(null);
  const [partBResults, setPartBResults] = useState<NlsatPartBItemResult[]>([]);
  const [overrideInputs, setOverrideInputs] = useState<
    Record<string, { marks: string; note: string; saved?: boolean }>
  >({});
  const [savingOverrideId, setSavingOverrideId] = useState<string | null>(null);

  // Fetch past mock attempts & templates on mount / profile change
  const fetchPastMocks = useCallback(
    async (signal?: AbortSignal) => {
      const res = await fetch(
        `/api/exam/mock?examProfileId=${encodeURIComponent(profile.id)}`,
        { signal }
      );
      if (!res.ok) return null;
      return (await res.json()) as {
        attempts?: PastMockAttemptRow[];
        subjectiveTemplates?: SubjectiveTemplateDefault[];
        templates?: SubjectiveTemplateDefault[];
      };
    },
    [profile.id]
  );

  const loadPastMocks = useCallback(async () => {
    try {
      const data = await fetchPastMocks();
      if (!data) return;
      if (Array.isArray(data.attempts)) {
        setPastAttempts(data.attempts);
      }
      const tpls = data.subjectiveTemplates ?? data.templates;
      if (Array.isArray(tpls) && tpls.length > 0) {
        setServerTemplates(tpls);
      }
    } catch {
      // Non-fatal on initial load
    }
  }, [fetchPastMocks]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    fetchPastMocks(controller.signal)
      .then((data) => {
        if (!active || !data) return;
        if (Array.isArray(data.attempts)) {
          setPastAttempts(data.attempts);
        }
        const tpls = data.subjectiveTemplates ?? data.templates;
        if (Array.isArray(tpls) && tpls.length > 0) {
          setServerTemplates(tpls);
        }
      })
      .catch(() => {
        // Non-fatal on initial load
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [fetchPastMocks]);

  // Countdown tick during Part A / Part B
  useEffect(() => {
    if (phase !== "part_a" && phase !== "part_b") return;
    const id = setInterval(() => {
      if (phase === "part_a") {
        setRemainingSeconds((prev) => Math.max(0, prev - 1));
      } else {
        setPartBRemainingSeconds((prev) => Math.max(0, prev - 1));
      }
    }, 1000);
    return () => clearInterval(id);
  }, [phase]);

  function flushActiveQuestionTime(targetQId: string | undefined) {
    if (!targetQId || questionEnterTimestampRef.current === null) return;
    const delta = Math.max(0, Date.now() - questionEnterTimestampRef.current);
    setTimeSpentMsMap((prev) => ({
      ...prev,
      [targetQId]: (prev[targetQId] ?? 0) + delta,
    }));
    questionEnterTimestampRef.current = Date.now();
  }

  const switchPass = useCallback(
    (nextPass: 1 | 2 | 3) => {
      const now = Date.now();
      const deltaSec =
        passEnterTimestampRef.current !== null
          ? Math.max(0, Math.round((now - passEnterTimestampRef.current) / 1000))
          : 0;
      const currentPass = activePass;
      setPassSeconds((prev) => ({
        ...prev,
        [currentPass]: prev[currentPass] + deltaSec,
      }));
      passEnterTimestampRef.current = now;
      setActivePass(nextPass);
    },
    [activePass]
  );

  function jumpToQuestion(nextIndex: number) {
    if (nextIndex < 0 || nextIndex >= partAQuestions.length) return;
    flushActiveQuestionTime(partAQuestions[activeQIndex]?.id);
    setActiveQIndex(nextIndex);
    questionEnterTimestampRef.current = Date.now();
  }

  async function handleStartMock() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/exam/mock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate",
          examProfileId: profile.id,
          subjectId,
          part: mode === "full" ? "both" : mode,
          count: questionLength,
          sectionKeys: sectionFilter === "all" ? undefined : [sectionFilter],
          nodeIds: nodes.map((n) => n.id),
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          String(data.error || `Failed to generate mock (${res.status})`)
        );
      }

      const normalized = normalizeGeneratedPayload(
        data,
        {
          ...config,
          subjective_templates: serverTemplates,
        },
        mode,
        questionLength
      );

      setPartAQuestions(normalized.partA);
      setPartBPrompts(normalized.partB);
      setSelectedAnswers({});
      setConfidenceMap({});
      setFlaggedMap({});
      setTimeSpentMsMap({});
      setActivePass(1);
      setPassSeconds({ 1: 0, 2: 0, 3: 0 });
      passEnterTimestampRef.current = Date.now();
      setPartAPaperCraftSession(null);
      setErrorTags({});
      setAttemptRowIdByQId({});
      setPartAAttemptId(null);
      setPartASummary(null);
      setPartBAttemptId(null);
      setPartBResults([]);
      setOverrideInputs({});

      const initialDrafts: Record<string, PartBAnswerDraft> = {};
      for (const pb of normalized.partB) {
        initialDrafts[pb.question_id] = {
          answerText: "",
          imageBase64: null,
          imageMimeType: null,
          imagePreviewUrl: null,
          fileName: null,
        };
      }
      setPartBDrafts(initialDrafts);

      // Compute balanced durations
      const partADuration = Math.max(
        5 * 60,
        normalized.partA.length * 60
      );
      const partBDuration = Math.max(
        15 * 60,
        (config.duration_minutes ? Math.round(config.duration_minutes * 0.5) : 75) *
          60
      );
      setRemainingSeconds(partADuration);
      setPartBRemainingSeconds(partBDuration);

      if (mode === "part_b" || normalized.partA.length === 0) {
        setPhase("part_b");
      } else {
        setActiveQIndex(0);
        questionEnterTimestampRef.current = Date.now();
        setPhase("part_a");
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to start mock exam."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmitPartA() {
    flushActiveQuestionTime(partAQuestions[activeQIndex]?.id);
    setLoading(true);
    setErrorMsg(null);
    try {
      const payloadItems = partAQuestions.map((q) => ({
        questionId: q.id,
        sectionKey: q.section_key,
        sectionLabel: q.section_label,
        nodeIds: q.node_ids,
        stem: q.question_stem,
        passage: q.passage,
        options: q.options,
        selectedIndex:
          selectedAnswers[q.id] === undefined ? null : selectedAnswers[q.id],
        correctIndex: q.correct_index,
        questionOrigin: q.question_origin,
        verificationStatus: q.verification_status,
        confidenceLevel: confidenceMap[q.id] ?? null,
        timeSpentMs: timeSpentMsMap[q.id] ?? null,
      }));

      const res = await fetch("/api/exam/mock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit_part_a",
          examProfileId: profile.id,
          subjectId,
          items: payloadItems,
          durationUsedSec: Math.round(
            payloadItems.reduce((acc, it) => acc + (it.timeSpentMs ?? 0), 0) /
              1000
          ),
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          String(data.error || `Failed to score Part A (${res.status})`)
        );
      }

      const summary = (data.summary ?? data) as NlsatPartASummary;
      setPartASummary(summary);
      setPartAAttemptId(
        typeof data.attemptId === "string" ? data.attemptId : null
      );

      const attemptMap: Record<string, string> = {};
      if (Array.isArray(data.attempts)) {
        for (const row of data.attempts as Array<Record<string, unknown>>) {
          const qid = String(row.question_id ?? row.questionId ?? "");
          const rowId = String(row.id ?? "");
          if (qid && rowId) {
            attemptMap[qid] = rowId;
          }
        }
      }
      setAttemptRowIdByQId(attemptMap);

      const nowMs = Date.now();
      const tailPassSec =
        passEnterTimestampRef.current !== null
          ? Math.max(0, Math.round((nowMs - passEnterTimestampRef.current) / 1000))
          : 0;
      const finalPassSeconds = {
        1: passSeconds[1] + (activePass === 1 ? tailPassSec : 0),
        2: passSeconds[2] + (activePass === 2 ? tailPassSec : 0),
        3: passSeconds[3] + (activePass === 3 ? tailPassSec : 0),
      };
      setPassSeconds(finalPassSeconds);

      let sureShotCount = 0;
      let sureShotCorrect = 0;
      let fiftyFiftyCount = 0;
      let fiftyFiftyCorrect = 0;
      let wildGuessCount = 0;
      let wildGuessCorrect = 0;
      let blankCount = 0;
      let dangerousMisconceptions = 0;
      let evDeltaFiftyFifty = 0;
      let evDeltaWildGuess = 0;
      const originBreakdown: Record<QuestionOrigin, number> = {
        official_sample: 0,
        past_paper: 0,
        third_party: 0,
        ai_generated: 0,
      };

      const craftResponses = partAQuestions.map((q) => {
        const sel = selectedAnswers[q.id];
        const isBlank = sel === undefined || sel === null;
        const isCorrect = !isBlank && sel === q.correct_index;
        const conf = confidenceMap[q.id] ?? "medium";
        originBreakdown[q.question_origin] =
          (originBreakdown[q.question_origin] ?? 0) + 1;
        if (isBlank) {
          blankCount += 1;
        } else if (conf === "high") {
          sureShotCount += 1;
          if (isCorrect) sureShotCorrect += 1;
          else dangerousMisconceptions += 1;
        } else if (conf === "low") {
          wildGuessCount += 1;
          if (isCorrect) {
            wildGuessCorrect += 1;
            evDeltaWildGuess += config.correct_marks;
          } else {
            evDeltaWildGuess -= Math.abs(config.wrong_penalty);
          }
        } else {
          fiftyFiftyCount += 1;
          if (isCorrect) {
            fiftyFiftyCorrect += 1;
            evDeltaFiftyFifty += config.correct_marks;
          } else {
            evDeltaFiftyFifty -= Math.abs(config.wrong_penalty);
          }
        }
        return {
          isCorrect: isBlank ? null : isCorrect,
          isBlank,
          confidence: conf,
          elapsedSec: Math.round((timeSpentMsMap[q.id] ?? 0) / 1000),
          questionOrigin: q.question_origin,
          correctMarks: config.correct_marks,
          wrongPenalty: config.wrong_penalty,
          blankPenalty: config.unanswered_penalty,
        };
      });

      const totalPassSec = Math.max(
        1,
        finalPassSeconds[1] + finalPassSeconds[2] + finalPassSeconds[3]
      );
      const clientPreviewSession: PaperCraftTelemetry = {
        id: `preview-${Date.now()}`,
        track_id: trackId ?? profile.id,
        stage_id: stageId ?? null,
        mock_attempt_id: typeof data.attemptId === "string" ? data.attemptId : null,
        pass1_seconds: finalPassSeconds[1],
        pass2_seconds: finalPassSeconds[2],
        pass3_seconds: finalPassSeconds[3],
        sure_shot_count: sureShotCount,
        sure_shot_correct: sureShotCorrect,
        fifty_fifty_count: fiftyFiftyCount,
        fifty_fifty_correct: fiftyFiftyCorrect,
        wild_guess_count: wildGuessCount,
        wild_guess_correct: wildGuessCorrect,
        blank_count: blankCount,
        blank_penalty_marks_lost: Number(summary.unanswered_penalty_total ?? 0),
        negative_marks_lost: Number(summary.wrong_penalty_total ?? 0),
        ev_delta_fifty_fifty: Math.round(evDeltaFiftyFifty * 100) / 100,
        dangerous_misconceptions_count: dangerousMisconceptions,
        avg_sec_per_q: Number(summary.avg_seconds_per_question ?? 0),
        exam_benchmark_sec_per_q: Number(
          summary.benchmark_seconds_per_question ?? 60
        ),
        created_at: new Date().toISOString(),
        pass_split_pct: {
          pass1: Math.round((finalPassSeconds[1] / totalPassSec) * 100),
          pass2: Math.round((finalPassSeconds[2] / totalPassSec) * 100),
          pass3: Math.round((finalPassSeconds[3] / totalPassSec) * 100),
        },
        matrix: {
          sureShot: {
            total: sureShotCount,
            correct: sureShotCorrect,
            incorrect: sureShotCount - sureShotCorrect,
            accuracyPct:
              sureShotCount > 0
                ? Math.round((sureShotCorrect / sureShotCount) * 100)
                : 0,
          },
          fiftyFifty: {
            total: fiftyFiftyCount,
            correct: fiftyFiftyCorrect,
            incorrect: fiftyFiftyCount - fiftyFiftyCorrect,
            accuracyPct:
              fiftyFiftyCount > 0
                ? Math.round((fiftyFiftyCorrect / fiftyFiftyCount) * 100)
                : 0,
          },
          wildGuess: {
            total: wildGuessCount,
            correct: wildGuessCorrect,
            incorrect: wildGuessCount - wildGuessCorrect,
            accuracyPct:
              wildGuessCount > 0
                ? Math.round((wildGuessCorrect / wildGuessCount) * 100)
                : 0,
          },
          blankCount,
          dangerousMisconceptionsCount: dangerousMisconceptions,
          evDeltaFiftyFifty: Math.round(evDeltaFiftyFifty * 100) / 100,
          evDeltaWildGuess: Math.round(evDeltaWildGuess * 100) / 100,
          blankPenaltyMarksLost: Number(summary.unanswered_penalty_total ?? 0),
          negativeMarksLost: Number(summary.wrong_penalty_total ?? 0),
          recoverableBlankMarks:
            Math.abs(config.wrong_penalty) === 0
              ? Math.round(blankCount * config.correct_marks * 0.5 * 100) / 100
              : Math.round(Number(summary.unanswered_penalty_total ?? 0) * 100) / 100,
        },
        origin_breakdown: originBreakdown,
      };
      setPartAPaperCraftSession(clientPreviewSession);

      if (trackId) {
        try {
          const craftRes = await fetch(
            `/api/tracks/${encodeURIComponent(trackId)}/paper-craft`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                stageId: stageId ?? null,
                mockAttemptId:
                  typeof data.attemptId === "string" ? data.attemptId : null,
                pass1Seconds: finalPassSeconds[1],
                pass2Seconds: finalPassSeconds[2],
                pass3Seconds: finalPassSeconds[3],
                responses: craftResponses,
                stageScoring: {
                  correctMarks: config.correct_marks,
                  wrongPenalty: config.wrong_penalty,
                  blankPenalty: config.unanswered_penalty,
                },
                examBenchmarkSecPerQ: Number(
                  summary.benchmark_seconds_per_question ?? 60
                ),
              }),
            }
          );
          if (craftRes.ok) {
            const craftJson = (await craftRes.json()) as {
              session?: PaperCraftTelemetry;
            };
            if (craftJson.session) {
              setPartAPaperCraftSession(craftJson.session);
            }
          }

          if (dangerousMisconceptions > 0) {
            await fetch(
              `/api/tracks/${encodeURIComponent(trackId)}/corrective-actions`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  stageId: stageId ?? null,
                  sourceAttemptId:
                    typeof data.attemptId === "string" ? data.attemptId : null,
                  errorBucket: "concept_decay",
                  rootCauseNote: `${dangerousMisconceptions} Sure-Shot + Incorrect Dangerous Misconception(s) detected in ${profile.name} mock.`,
                }),
              }
            );
          }
        } catch {
          // keep client telemetry preview cleanly
        }
      }

      setPhase("part_a_results");
      onAttemptCompleted?.();
      loadPastMocks();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to submit Part A."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleTagErrorReason(
    questionId: string,
    category: Exclude<ErrorCategory, null>
  ) {
    setErrorTags((prev) => ({ ...prev, [questionId]: category }));
    setSavingTagId(questionId);
    try {
      await fetch("/api/exam/mistakes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: attemptRowIdByQId[questionId] ?? questionId,
          questionId,
          attemptId: partAAttemptId,
          examProfileId: profile.id,
          errorCategory: category,
        }),
      });
      onAttemptCompleted?.();
    } finally {
      setSavingTagId(null);
    }
  }

  function handlePartBImageUpload(questionId: string, file: File | null) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      setPartBDrafts((prev) => ({
        ...prev,
        [questionId]: {
          ...(prev[questionId] ?? {
            answerText: "",
            imageBase64: null,
            imageMimeType: null,
            imagePreviewUrl: null,
            fileName: null,
          }),
          imageBase64: base64,
          imageMimeType: file.type || "image/jpeg",
          imagePreviewUrl: result,
          fileName: file.name,
        },
      }));
    };
    reader.readAsDataURL(file);
  }

  async function handleSubmitPartB() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const submissions = partBPrompts.map((pb) => {
        const draft = partBDrafts[pb.question_id];
        return {
          questionId: pb.question_id,
          templateId: pb.template_id,
          title: pb.title,
          partKey: pb.part_key,
          prompt: pb.prompt,
          maxMarks: pb.max_marks,
          wordLimit: pb.word_limit,
          typedText: draft?.answerText ?? "",
          answerText: draft?.answerText ?? "",
          imageBase64: draft?.imageBase64 ?? undefined,
          imageMimeType: draft?.imageMimeType ?? undefined,
        };
      });

      const res = await fetch("/api/exam/mock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit_part_b",
          examProfileId: profile.id,
          attemptId: partAAttemptId ?? undefined,
          subjectId,
          templates: serverTemplates,
          submissions,
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          String(data.error || `Failed to grade Part B (${res.status})`)
        );
      }
      const results = (data.results ?? []) as NlsatPartBItemResult[];
      setPartBResults(results);
      if (typeof data.attemptId === "string") {
        setPartBAttemptId(data.attemptId);
      }
      const initOverrides: Record<
        string,
        { marks: string; note: string; saved?: boolean }
      > = {};
      for (const r of results) {
        initOverrides[r.question_id] = {
          marks: String(r.user_override_marks ?? r.awarded_marks),
          note: "",
        };
      }
      setOverrideInputs(initOverrides);
      setPhase("part_b_results");
      onAttemptCompleted?.();
      loadPastMocks();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to grade Part B."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveOverride(item: NlsatPartBItemResult) {
    const input = overrideInputs[item.question_id];
    if (!input) return;
    const numericMarks = Number(input.marks);
    if (!Number.isFinite(numericMarks)) return;

    const clamped = Math.max(0, Math.min(item.max_marks, numericMarks));
    setSavingOverrideId(item.question_id);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/exam/mock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "override_part_b",
          examProfileId: profile.id,
          attemptId: partBAttemptId ?? partAAttemptId,
          questionId: item.question_id,
          userOverrideMarks: clamped,
          note: input.note.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || "Failed to save score override");
      }
      setPartBResults((prev) =>
        prev.map((r) =>
          r.question_id === item.question_id
            ? { ...r, user_override_marks: clamped }
            : r
        )
      );
      setOverrideInputs((prev) => ({
        ...prev,
        [item.question_id]: { ...prev[item.question_id], saved: true },
      }));
      onAttemptCompleted?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not save score override."
      );
    } finally {
      setSavingOverrideId(null);
    }
  }

  const activeQuestion = partAQuestions[activeQIndex] ?? null;
  const answeredCount = partAQuestions.filter(
    (q) => selectedAnswers[q.id] !== undefined && selectedAnswers[q.id] !== null
  ).length;
  const flaggedCount = partAQuestions.filter((q) => flaggedMap[q.id]).length;
  const blankCount = partAQuestions.length - answeredCount;

  const phaseTitle =
    phase === "setup"
      ? "Configure Mock"
      : phase === "part_a"
        ? "Part A — Objective MCQ"
        : phase === "part_a_results"
          ? "Part A — Results"
          : phase === "part_b"
            ? "Part B — Subjective"
            : "Part B — Results";

  function handleSwitchToPartA() {
    if (phase === "setup") {
      setMode("part_a");
      return;
    }
    if (partAQuestions.length === 0) return;
    if (phase !== "part_a" && !partASummary) {
      questionEnterTimestampRef.current = Date.now();
    }
    setPhase(partASummary ? "part_a_results" : "part_a");
    setScoringOpen(false);
  }

  function handleSwitchToPartB() {
    if (phase === "setup") {
      setMode("part_b");
      return;
    }
    if (phase === "part_a") {
      flushActiveQuestionTime(partAQuestions[activeQIndex]?.id);
    }
    if (partBPrompts.length === 0) {
      const templatesForFallback =
        serverTemplates.length > 0
          ? serverTemplates
          : config.subjective_templates ?? [];
      const fallbackPrompts = buildFallbackPartBPrompts(
        templatesForFallback,
        questionLength <= 5
      );
      setPartBPrompts(fallbackPrompts);
      if (fallbackPrompts.length > 0) {
        setPartBDrafts((prev) => {
          const next = { ...prev };
          for (const pb of fallbackPrompts) {
            if (!next[pb.question_id]) {
              next[pb.question_id] = {
                answerText: "",
                imageBase64: null,
                imageMimeType: null,
                imagePreviewUrl: null,
                fileName: null,
              };
            }
          }
          return next;
        });
      }
      if (partBRemainingSeconds <= 0) {
        const partBDuration = Math.max(
          15 * 60,
          (config.duration_minutes
            ? Math.round(config.duration_minutes * 0.5)
            : 75) * 60
        );
        setPartBRemainingSeconds(partBDuration);
      }
    }
    setPhase(partBResults.length > 0 ? "part_b_results" : "part_b");
    setScoringOpen(false);
  }

  const cbtQuestionHeader = activeQuestion ? (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] pb-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-xs font-semibold text-[#1c1917]">
          Question {activeQIndex + 1} of {partAQuestions.length}
        </span>
        <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
          {activeQuestion.section_label}
        </span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
            ORIGIN_BADGE_META[activeQuestion.question_origin].className
          }`}
        >
          {ORIGIN_BADGE_META[activeQuestion.question_origin].label}
        </span>
        {activeQuestion.verification_status !== "unverified" && (
          <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-[#0f766e]">
            <ShieldCheck className="h-3 w-3" />
            {activeQuestion.verification_status === "human_verified"
              ? "Human-Verified"
              : "2-Pass AI Verified"}
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={() =>
          setFlaggedMap((prev) => ({
            ...prev,
            [activeQuestion.id]: !prev[activeQuestion.id],
          }))
        }
        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium ${
          flaggedMap[activeQuestion.id]
            ? "border-amber-400 bg-amber-50 text-[#9a3412]"
            : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
        }`}
      >
        <Flag className="h-3.5 w-3.5" />
        {flaggedMap[activeQuestion.id] ? "Flagged" : "Flag"}
      </button>
    </div>
  ) : null;

  const cbtPassageBlock =
    activeQuestion && activeQuestion.passage ? (
      <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3 sm:p-3.5 text-[15px] leading-[1.65] [&_.editorial-prose]:text-[15px]! [&_.editorial-prose]:leading-[1.65]!">
        <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
          Reading / Case Passage
        </p>
        <MarkdownView content={activeQuestion.passage} variant="editorial" />
      </div>
    ) : null;

  const cbtQuestionInteractionBody = activeQuestion ? (
    <>
      <div className="text-[15px] font-medium leading-relaxed text-[#1c1917]">
        <MarkdownView content={activeQuestion.question_stem} variant="companion" />
      </div>

      <div className="space-y-1.5">
        {activeQuestion.options.map((opt, optIdx) => {
          const selected = selectedAnswers[activeQuestion.id] === optIdx;
          return (
            <button
              key={optIdx}
              type="button"
              onClick={() =>
                setSelectedAnswers((prev) => ({
                  ...prev,
                  [activeQuestion.id]: optIdx,
                }))
              }
              className={`flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left text-sm transition-colors ${
                selected
                  ? "border-[#0f766e] bg-teal-50/70 font-medium text-[#1c1917]"
                  : "border-[#e5dfd5] bg-white text-[#1c1917] hover:bg-[#faf8f5]"
              }`}
            >
              <span
                className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border font-mono text-xs font-semibold ${
                  selected
                    ? "border-[#0f766e] bg-[#0f766e] text-white"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                }`}
              >
                {String.fromCharCode(65 + optIdx)}
              </span>
              <span className="flex-1 pt-0.5">{opt}</span>
            </button>
          );
        })}
      </div>

      {/* 1-Tap Confidence Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e5dfd5] pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-[#57534e]">
            Confidence:
          </span>
          {CONFIDENCE_OPTIONS.map((c) => {
            const active = confidenceMap[activeQuestion.id] === c.value;
            return (
              <button
                key={c.value}
                type="button"
                onClick={() =>
                  setConfidenceMap((prev) => ({
                    ...prev,
                    [activeQuestion.id]: c.value,
                  }))
                }
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors ${
                  active
                    ? c.activeClass
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                {c.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() =>
            setSelectedAnswers((prev) => ({
              ...prev,
              [activeQuestion.id]: null,
            }))
          }
          className="text-xs font-medium text-[#57534e] underline-offset-2 hover:text-[#9a3412] hover:underline"
        >
          Clear Response
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e5dfd5] pt-2.5">
        <button
          type="button"
          disabled={activeQIndex === 0}
          onClick={() => jumpToQuestion(activeQIndex - 1)}
          className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-1.5 text-xs font-semibold text-[#1c1917] disabled:opacity-40"
        >
          Previous
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={activeQIndex >= partAQuestions.length - 1}
            onClick={() => jumpToQuestion(activeQIndex + 1)}
            className="rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
          >
            Save &amp; Next
          </button>
          {!isPaletteOpen && (
            <button
              type="button"
              disabled={loading}
              onClick={handleSubmitPartA}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-60"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>Submit Part A</span>
            </button>
          )}
        </div>
      </div>
    </>
  ) : null;

  return (
    <div className="bg-[#faf8f5] text-[#1c1917]">
      {/* Single-line Merged Simulator Toolbar */}
      <header className="flex h-10 max-h-[44px] items-center justify-between gap-2 border-b border-[#e5dfd5] bg-white px-3 sm:px-4">
        {/* Left */}
        <div className="flex min-w-0 items-center gap-2">
          {sidebarOpen === false && onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label="Expand outline sidebar"
              title="Expand outline sidebar"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          {linkedTracks && linkedTracks.length > 0 ? (
            <Link
              href={`/tracks/${linkedTracks[0].id}`}
              title={`Back to ${linkedTracks[0].title}`}
              className="inline-flex h-7 max-w-[160px] shrink-0 items-center gap-1 rounded-full border border-[#d6cbbd] bg-[#faf8f5] px-2.5 text-[11px] font-medium text-[#1c1917] whitespace-nowrap transition-colors hover:bg-[#f3efe9]"
            >
              <ArrowLeft
                className="h-3 w-3 shrink-0 text-[#9a3412]"
                aria-hidden="true"
              />
              <span className="truncate">{linkedTracks[0].title}</span>
            </Link>
          ) : onBackToReader ? (
            <button
              type="button"
              onClick={onBackToReader}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[#d6cbbd] bg-[#faf8f5] px-2.5 text-[11px] font-medium text-[#1c1917] whitespace-nowrap transition-colors hover:bg-[#f3efe9]"
            >
              <ArrowLeft
                className="h-3 w-3 shrink-0 text-[#9a3412]"
                aria-hidden="true"
              />
              <span>Reader</span>
            </button>
          ) : null}

          <h1 className="min-w-0 truncate font-serif text-sm font-semibold text-[#1c1917]">
            {phaseTitle}
          </h1>

          {/* Tappable Scoring Pill + Popover */}
          <div ref={scoringContainerRef} className="relative shrink-0">
            <button
              ref={scoringTriggerRef}
              type="button"
              aria-expanded={scoringOpen}
              aria-controls={scoringPanelId}
              onClick={() => {
                setSessionOpen(false);
                setScoringOpen((prev) => !prev);
              }}
              className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-mono text-[11px] font-medium whitespace-nowrap transition-colors ${
                scoringOpen
                  ? "border-[#9a3412]/50 bg-[#fff7ed] text-[#9a3412]"
                  : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:border-[#d6cbbd] hover:text-[#1c1917]"
              }`}
            >
              <span>
                +{config.correct_marks} / -{config.wrong_penalty} / -
                {config.unanswered_penalty}
              </span>
              {scoringOpen ? (
                <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
            </button>

            <div
              id={scoringPanelId}
              aria-hidden={!scoringOpen}
              inert={!scoringOpen ? true : undefined}
              className={`absolute left-0 top-full z-40 mt-1 w-80 max-w-[calc(100vw-1.5rem)] rounded-xl border border-[#e5dfd5] bg-white p-3 shadow-lg transition-all duration-150 ease-out motion-reduce:transition-none ${
                scoringOpen
                  ? "pointer-events-auto visible translate-y-0 opacity-100"
                  : "pointer-events-none invisible -translate-y-1 opacity-0"
              }`}
            >
              <div className="space-y-2.5">
                <div className="border-b border-[#e5dfd5] pb-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
                    <Award
                      className="h-3.5 w-3.5 shrink-0 text-[#9a3412]"
                      aria-hidden="true"
                    />
                    <span className="truncate">{profile.name}</span>
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-[#57534e]">
                    {config.total_marks} marks · {config.duration_minutes} min
                  </div>
                </div>

                <div>
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
                    Marking Breakdown
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                    <div className="rounded-lg border border-teal-200 bg-teal-50/70 px-2 py-1">
                      <div className="text-[10px] font-sans text-[#57534e]">
                        Correct
                      </div>
                      <div className="font-semibold text-[#0f766e]">
                        +{config.correct_marks}
                      </div>
                    </div>
                    <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-2 py-1">
                      <div className="text-[10px] font-sans text-[#57534e]">
                        Wrong
                      </div>
                      <div className="font-semibold text-rose-700">
                        -{config.wrong_penalty}
                      </div>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-2 py-1">
                      <div className="text-[10px] font-sans text-[#57534e]">
                        Blank
                      </div>
                      <div className="font-semibold text-[#9a3412]">
                        -{config.unanswered_penalty}
                      </div>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
                    Part Switcher
                  </div>
                  <div
                    className={`grid gap-1 ${
                      phase === "setup" ? "grid-cols-3" : "grid-cols-2"
                    }`}
                  >
                    <button
                      type="button"
                      disabled={phase !== "setup" && partAQuestions.length === 0}
                      title={
                        phase !== "setup" && partAQuestions.length === 0
                          ? "No Part A questions in this session"
                          : "Switch to Part A"
                      }
                      onClick={handleSwitchToPartA}
                      className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                        (phase === "setup" && mode === "part_a") ||
                        phase === "part_a" ||
                        phase === "part_a_results"
                          ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                          : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                      }`}
                    >
                      Part A
                    </button>
                    <button
                      type="button"
                      onClick={handleSwitchToPartB}
                      className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors ${
                        (phase === "setup" && mode === "part_b") ||
                        phase === "part_b" ||
                        phase === "part_b_results"
                          ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                          : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                      }`}
                    >
                      Part B
                    </button>
                    {phase === "setup" && (
                      <button
                        type="button"
                        onClick={() => setMode("full")}
                        className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors ${
                          mode === "full"
                            ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                            : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                        }`}
                      >
                        Full
                      </button>
                    )}
                  </div>
                </div>

                {phase === "part_a" && (
                  <div>
                    <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
                      Delivery View
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => setDeliveryView("cbt")}
                        className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors ${
                          deliveryView === "cbt"
                            ? "border-[#0f766e] bg-teal-50/80 text-[#0f766e]"
                            : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                        }`}
                      >
                        CBT
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeliveryView("pen_paper")}
                        className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors ${
                          deliveryView === "pen_paper"
                            ? "border-[#0f766e] bg-teal-50/80 text-[#0f766e]"
                            : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                        }`}
                      >
                        Booklet
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right */}
        <div className="flex shrink-0 items-center gap-1.5">
          {phase === "part_a" && (
            <div
              aria-label={`Part A time remaining ${formatClock(remainingSeconds)}`}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 font-mono text-xs font-semibold text-[#9a3412] whitespace-nowrap"
            >
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{formatClock(remainingSeconds)}</span>
            </div>
          )}

          {phase === "part_b" && (
            <div
              aria-label={`Part B time remaining ${formatClock(partBRemainingSeconds)}`}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 font-mono text-xs font-semibold text-[#9a3412] whitespace-nowrap"
            >
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{formatClock(partBRemainingSeconds)}</span>
            </div>
          )}

          {phase === "part_a" && partAQuestions.length > 0 && (
            <button
              type="button"
              aria-expanded={isPaletteOpen}
              aria-controls={paletteAsideId}
              onClick={() => setPaletteOpen((prev) => !prev)}
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors ${
                isPaletteOpen
                  ? "border-[#0f766e]/40 bg-teal-50/70 text-[#0f766e]"
                  : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Palette {answeredCount}/{partAQuestions.length}
              </span>
              {isPaletteOpen ? (
                <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
            </button>
          )}

          {/* Session Menu Popover */}
          <div ref={sessionContainerRef} className="relative">
            <button
              ref={sessionTriggerRef}
              type="button"
              aria-expanded={sessionOpen}
              aria-controls={sessionPanelId}
              onClick={() => {
                setScoringOpen(false);
                setSessionOpen((prev) => !prev);
              }}
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors ${
                sessionOpen
                  ? "border-[#9a3412]/50 bg-[#fff7ed] text-[#9a3412]"
                  : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <span>Session</span>
              {sessionOpen ? (
                <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
            </button>

            <div
              id={sessionPanelId}
              aria-hidden={!sessionOpen}
              inert={!sessionOpen ? true : undefined}
              className={`absolute right-0 top-full z-40 mt-1 w-52 max-w-[calc(100vw-1.5rem)] rounded-xl border border-[#e5dfd5] bg-white p-1.5 shadow-lg transition-all duration-150 ease-out motion-reduce:transition-none ${
                sessionOpen
                  ? "pointer-events-auto visible translate-y-0 opacity-100"
                  : "pointer-events-none invisible -translate-y-1 opacity-0"
              }`}
            >
              <div className="flex flex-col gap-0.5">
                <button
                  type="button"
                  onClick={() => {
                    if (phase === "part_a") {
                      flushActiveQuestionTime(partAQuestions[activeQIndex]?.id);
                    }
                    setPhase("setup");
                    setSessionOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#faf8f5]"
                >
                  <RotateCcw
                    className="h-3.5 w-3.5 shrink-0 text-[#57534e]"
                    aria-hidden="true"
                  />
                  <span>New Session</span>
                </button>

                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenSettings();
                      setSessionOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#faf8f5]"
                  >
                    <Settings2
                      className="h-3.5 w-3.5 shrink-0 text-[#57534e]"
                      aria-hidden="true"
                    />
                    <span>Templates</span>
                  </button>
                )}

                {onOpenBlueprintSetup && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenBlueprintSetup();
                      setSessionOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#faf8f5]"
                  >
                    <SlidersHorizontal
                      className="h-3.5 w-3.5 shrink-0 text-[#57534e]"
                      aria-hidden="true"
                    />
                    <span>Exam Blueprint Setup</span>
                  </button>
                )}

                {onBackToReader && (
                  <button
                    type="button"
                    onClick={() => {
                      onBackToReader();
                      setSessionOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#faf8f5]"
                  >
                    <ArrowLeft
                      className="h-3.5 w-3.5 shrink-0 text-[#9a3412]"
                      aria-hidden="true"
                    />
                    <span>Back to Reader</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {onToggleFocusMode && (
            <button
              type="button"
              onClick={onToggleFocusMode}
              aria-pressed={Boolean(focusMode)}
              title={focusMode ? "Exit Focus Mode (Alt+F)" : "Focus Mode (Alt+F)"}
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors ${
                focusMode
                  ? "border-[#1c1917] bg-[#1c1917] text-white hover:bg-[#292524]"
                  : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              {focusMode ? (
                <Minimize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{focusMode ? "Exit Focus" : "Focus"}</span>
            </button>
          )}
        </div>
      </header>

      <div className="space-y-2 px-2.5 pb-2.5 pt-1.5 sm:px-3 sm:pb-3 sm:pt-1.5">
        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-700" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* PHASE 1: SETUP */}
        {phase === "setup" && (
          <div className="grid gap-3.5 lg:grid-cols-3">
            <div className="space-y-4 rounded-xl border border-[#e5dfd5] bg-white p-4 lg:col-span-2">
            {/* Mode Selector */}
            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                1. Exam Mode
              </label>
              <div className="grid gap-2.5 sm:grid-cols-3">
                {(
                  [
                    {
                      id: "part_a",
                      title: "Part A Only",
                      desc: "Passage MCQs + Confidence + Blank Penalty",
                    },
                    {
                      id: "part_b",
                      title: "Part B Only",
                      desc: "Legal IRAC & 500w Essay + Photo OCR",
                    },
                    {
                      id: "full",
                      title: "Full Part A + B",
                      desc: "Complete simulated exam flow",
                    },
                  ] as Array<{ id: MockMode; title: string; desc: string }>
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setMode(item.id)}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      mode === item.id
                        ? "border-[#9a3412] bg-[#fff7ed]"
                        : "border-[#e5dfd5] bg-[#faf8f5] hover:border-[#d6cbbd]"
                    }`}
                  >
                    <div className="text-sm font-semibold text-[#1c1917]">
                      {item.title}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#57534e]">
                      {item.desc}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            {/* Length + Section Selector */}
            {mode !== "part_b" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    2. Part A Length
                  </label>
                  <div className="flex gap-2">
                    {([5, 25, 75] as const).map((len) => (
                      <button
                        key={len}
                        type="button"
                        onClick={() => setQuestionLength(len)}
                        className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                          questionLength === len
                            ? "border-[#1c1917] bg-[#1c1917] text-white"
                            : "border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917] hover:bg-[#f3efe9]"
                        }`}
                      >
                        {len === 5
                          ? "Quick 5Q"
                          : len === 25
                            ? "Sectional 25Q"
                            : "Full 75Q"}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="mock-section-filter"
                    className="text-xs font-semibold uppercase tracking-wider text-[#57534e]"
                  >
                    3. Section Focus
                  </label>
                  <select
                    id="mock-section-filter"
                    value={sectionFilter}
                    onChange={(e) => setSectionFilter(e.target.value)}
                    className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs font-medium text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                  >
                    <option value="all">
                      Balanced Across All Part A Sections
                    </option>
                    {partASections.map((sec) => (
                      <option key={sec.section_key} value={sec.section_key}>
                        {sec.label} ({sec.question_count}Q)
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Delivery Interface Mode */}
            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                Delivery Format
              </label>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setDeliveryView("cbt")}
                  className={`flex items-center gap-2.5 rounded-xl border p-3 text-left ${
                    deliveryView === "cbt"
                      ? "border-[#0f766e] bg-teal-50/70"
                      : "border-[#e5dfd5] bg-[#faf8f5]"
                  }`}
                >
                  <Sparkles className="h-4 w-4 text-[#0f766e]" />
                  <div>
                    <div className="text-xs font-semibold text-[#1c1917]">
                      CBT Interactive Simulator
                    </div>
                    <div className="text-[11px] text-[#57534e]">
                      Question-by-question with palette, flag & per-item timer
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setDeliveryView("pen_paper")}
                  className={`flex items-center gap-2.5 rounded-xl border p-3 text-left ${
                    deliveryView === "pen_paper"
                      ? "border-[#0f766e] bg-teal-50/70"
                      : "border-[#e5dfd5] bg-[#faf8f5]"
                  }`}
                >
                  <FileText className="h-4 w-4 text-[#9a3412]" />
                  <div>
                    <div className="text-xs font-semibold text-[#1c1917]">
                      Offline Pen-and-Paper Booklet
                    </div>
                    <div className="text-[11px] text-[#57534e]">
                      Full printed booklet view + OMR response strip
                    </div>
                  </div>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#e5dfd5] pt-4">
              <div className="text-xs text-[#57534e]">
                {config.unanswered_penalty > 0 ? (
                  <span>
                    Warning: Leaving Part A questions blank incurs{" "}
                    <strong className="text-[#9a3412]">
                      -{config.unanswered_penalty}
                    </strong>{" "}
                    per unanswered question.
                  </span>
                ) : (
                  <span>Scoring rules synced from active exam blueprint.</span>
                )}
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={handleStartMock}
                className="inline-flex items-center gap-2 rounded-xl bg-[#9a3412] px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#7c2d12] disabled:opacity-60"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4 fill-current" />
                )}
                <span>{loading ? "Preparing Mock..." : "Launch Exam Mock"}</span>
              </button>
            </div>
          </div>

          {/* Right Sidebar: Editable Part B Templates Summary & Recent Attempts */}
          <div className="space-y-4">
            <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
              <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                <PenTool className="h-3.5 w-3.5 text-[#9a3412]" />
                Active Part B Templates
              </h2>
              <div className="mt-2.5 space-y-2">
                {serverTemplates.length === 0 ? (
                  <p className="text-xs text-[#57534e]">
                    No Part B templates configured.
                  </p>
                ) : (
                  serverTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between font-semibold text-[#1c1917]">
                        <span>{tpl.title}</span>
                        <span className="font-mono text-[#0f766e]">
                          {tpl.total_marks}m
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#57534e]">
                        {tpl.question_count} Qs × {tpl.marks_per_question}m
                        {tpl.word_limit ? ` · ${tpl.word_limit}w limit` : ""}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
              <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                <History className="h-3.5 w-3.5 text-[#0f766e]" />
                Recent Mock Attempts
              </h2>
              <div className="mt-2.5 space-y-2">
                {pastAttempts.length === 0 ? (
                  <p className="text-xs text-[#57534e]">
                    No mock attempts logged yet.
                  </p>
                ) : (
                  pastAttempts.slice(0, 5).map((att) => (
                    <div
                      key={att.id}
                      className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs"
                    >
                      <div>
                        <div className="font-medium text-[#1c1917]">
                          {att.mode || "NLSAT Mock"}
                        </div>
                        <div className="font-mono text-[10px] text-[#57534e]">
                          {att.created_at ? att.created_at.slice(0, 10) : "—"}
                        </div>
                      </div>
                      <div className="font-mono font-semibold text-[#0f766e]">
                        {att.raw_score !== null && att.raw_score !== undefined
                          ? `${Number(att.raw_score).toFixed(2)}${
                              att.max_score ? ` / ${att.max_score}` : ""
                            }`
                          : "Graded"}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PHASE 2: PART A RUNNING */}
      {phase === "part_a" && (
        <div
          className={
            isPaletteOpen
              ? "grid gap-3 lg:grid-cols-[minmax(0,1fr)_256px] xl:grid-cols-[minmax(0,1fr)_268px]"
              : ""
          }
        >
          {/* Main Question Area */}
          <div className="min-w-0 space-y-2">
            {deliveryView === "cbt" && activeQuestion ? (
              !isPaletteOpen && activeQuestion.passage ? (
                <div className="mx-auto grid max-w-6xl gap-3 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:items-start">
                  <div className="rounded-xl border border-[#e5dfd5] bg-white p-3 sm:p-3.5 space-y-2 lg:sticky lg:top-2 lg:max-h-[calc(100vh-5.5rem)] lg:overflow-y-auto">
                    {cbtPassageBlock}
                  </div>
                  <div className="rounded-xl border border-[#e5dfd5] bg-white p-3 sm:p-3.5 space-y-2.5">
                    {cbtQuestionHeader}
                    {cbtQuestionInteractionBody}
                  </div>
                </div>
              ) : (
                <div className={isPaletteOpen ? "" : "mx-auto max-w-4xl"}>
                  <div className="rounded-xl border border-[#e5dfd5] bg-white p-3 sm:p-3.5 space-y-2.5">
                    {cbtQuestionHeader}
                    {cbtPassageBlock}
                    {cbtQuestionInteractionBody}
                  </div>
                </div>
              )
            ) : (
              /* Offline Pen-and-Paper Booklet View */
              <div
                className={
                  isPaletteOpen
                    ? "space-y-2.5"
                    : "mx-auto max-w-4xl space-y-2.5"
                }
              >
                {partAQuestions.map((q, idx) => (
                  <div
                    key={q.id}
                    className="rounded-xl border border-[#e5dfd5] bg-white p-3 sm:p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-[#9a3412]">
                        Q{idx + 1} · {q.section_label}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            ORIGIN_BADGE_META[q.question_origin].className
                          }`}
                        >
                          {ORIGIN_BADGE_META[q.question_origin].label}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setFlaggedMap((prev) => ({
                              ...prev,
                              [q.id]: !prev[q.id],
                            }))
                          }
                          className={`rounded border px-2 py-0.5 text-[10px] ${
                            flaggedMap[q.id]
                              ? "border-amber-400 bg-amber-50 text-[#9a3412]"
                              : "border-[#e5dfd5] text-[#57534e]"
                          }`}
                        >
                          {flaggedMap[q.id] ? "Flagged" : "Flag"}
                        </button>
                      </div>
                    </div>

                    {q.passage && (
                      <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3 text-[15px] leading-[1.65] [&_.companion-prose]:text-[15px]! [&_.companion-prose]:leading-[1.65]!">
                        <MarkdownView content={q.passage} variant="companion" />
                      </div>
                    )}

                    <p className="text-sm font-medium text-[#1c1917]">
                      {q.question_stem}
                    </p>

                    <div className="grid gap-2 sm:grid-cols-2">
                      {q.options.map((opt, optIdx) => {
                        const selected = selectedAnswers[q.id] === optIdx;
                        return (
                          <button
                            key={optIdx}
                            type="button"
                            onClick={() =>
                              setSelectedAnswers((prev) => ({
                                ...prev,
                                [q.id]: optIdx,
                              }))
                            }
                            className={`flex items-start gap-2 rounded-lg border p-2.5 text-left text-xs ${
                              selected
                                ? "border-[#0f766e] bg-teal-50 font-semibold"
                                : "border-[#e5dfd5] bg-[#faf8f5]"
                            }`}
                          >
                            <span className="font-mono font-bold">
                              ({String.fromCharCode(65 + optIdx)})
                            </span>
                            <span>{opt}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="text-[11px] text-[#57534e]">
                        Confidence:
                      </span>
                      {CONFIDENCE_OPTIONS.map((c) => (
                        <button
                          key={c.value}
                          type="button"
                          onClick={() =>
                            setConfidenceMap((prev) => ({
                              ...prev,
                              [q.id]: c.value,
                            }))
                          }
                          className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                            confidenceMap[q.id] === c.value
                              ? c.activeClass
                              : "border-[#e5dfd5] bg-white text-[#57534e]"
                          }`}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}

                {!isPaletteOpen && partAQuestions.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-white px-3.5 py-2.5">
                    <div className="font-mono text-xs text-[#57534e]">
                      ✓ {answeredCount} Ans · ○ {blankCount} Blank (-
                      {config.unanswered_penalty}) · ⚑ {flaggedCount} Flag
                    </div>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={handleSubmitPartA}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-60"
                    >
                      {loading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      <span>Submit Part A</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Collapsible Question Palette Sidebar */}
          {isPaletteOpen && (
            <aside
              id={paletteAsideId}
              className="h-fit space-y-2.5 rounded-xl border border-[#e5dfd5] bg-white p-3"
            >
              <div className="flex items-center justify-between gap-1.5">
                <h2 className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
                  Question Palette
                </h2>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setDeliveryView((v) =>
                        v === "cbt" ? "pen_paper" : "cbt"
                      )
                    }
                    className="whitespace-nowrap text-[11px] font-medium text-[#9a3412] hover:underline"
                  >
                    {deliveryView === "cbt" ? "Booklet View" : "CBT View"}
                  </button>
                  <button
                    type="button"
                    aria-label="Collapse Question Palette"
                    aria-expanded={true}
                    aria-controls={paletteAsideId}
                    title="Collapse Question Palette"
                    onClick={() => setPaletteOpen(false)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
                  >
                    <PanelRightClose
                      className="h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-1 whitespace-nowrap rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[10.5px] font-medium">
                <span className="shrink-0 font-mono text-[#0f766e]">
                  ✓ {answeredCount} Ans
                </span>
                <span className="shrink-0 text-[#d6cbbd]" aria-hidden="true">
                  ·
                </span>
                <span className="shrink-0 font-mono text-[#57534e]">
                  ○ {blankCount} Blank (-{config.unanswered_penalty})
                </span>
                <span className="shrink-0 text-[#d6cbbd]" aria-hidden="true">
                  ·
                </span>
                <span className="shrink-0 font-mono text-[#9a3412]">
                  ⚑ {flaggedCount} Flag
                </span>
              </div>

              <div className="grid max-h-[260px] grid-cols-5 gap-1.5 overflow-y-auto p-1">
                {partAQuestions.map((q, idx) => {
                  const isAnswered =
                    selectedAnswers[q.id] !== undefined &&
                    selectedAnswers[q.id] !== null;
                  const isFlagged = Boolean(flaggedMap[q.id]);
                  const isActive =
                    idx === activeQIndex && deliveryView === "cbt";
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        setDeliveryView("cbt");
                        jumpToQuestion(idx);
                      }}
                      className={`relative h-7 rounded-md border font-mono text-xs font-semibold transition-all ${
                        isActive ? "ring-2 ring-[#1c1917] ring-offset-1" : ""
                      } ${
                        isFlagged
                          ? "border-amber-400 bg-amber-100 text-[#9a3412]"
                          : isAnswered
                            ? "border-[#0f766e] bg-[#0f766e] text-white"
                            : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                      }`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
                  Pass Pacing Switcher
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { pass: 1 as const, label: "Pass 1" },
                      { pass: 2 as const, label: "Pass 2" },
                      { pass: 3 as const, label: "Pass 3" },
                    ]
                  ).map((item) => (
                    <button
                      key={item.pass}
                      type="button"
                      onClick={() => switchPass(item.pass)}
                      className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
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

              <button
                type="button"
                disabled={loading}
                onClick={handleSubmitPartA}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-60"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                <span>Submit Part A</span>
              </button>
            </aside>
          )}
        </div>
      )}

      {/* PHASE 3: PART A RESULTS & UNANSWERED PENALTY IMPACT */}
      {phase === "part_a_results" && partASummary && (
        <div className="space-y-3.5">
          {/* Top Net Score + Penalty Breakdown Cards */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                Net Part A Score
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-[#0f766e]">
                {partASummary.net_score.toFixed(2)}{" "}
                <span className="text-sm font-normal text-[#57534e]">
                  / {partASummary.max_score}
                </span>
              </div>
              <div className="mt-0.5 text-xs text-[#57534e]">
                Accuracy: {partASummary.accuracy_pct.toFixed(1)}%
              </div>
            </div>

            <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0f766e]">
                Correct (+{config.correct_marks})
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-[#0f766e]">
                {partASummary.correct}
              </div>
              <div className="mt-0.5 font-mono text-xs text-[#0f766e]">
                +{partASummary.gross_score.toFixed(2)} marks
              </div>
            </div>

            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-800">
                Wrong (-{config.wrong_penalty})
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-rose-800">
                {partASummary.wrong}
              </div>
              <div className="mt-0.5 font-mono text-xs text-rose-800">
                -{partASummary.wrong_penalty_total.toFixed(2)} marks
              </div>
            </div>

            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
                Unanswered (-{config.unanswered_penalty})
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-[#9a3412]">
                {partASummary.unanswered}
              </div>
              <div className="mt-0.5 font-mono text-xs font-semibold text-[#9a3412]">
                -{partASummary.unanswered_penalty_total.toFixed(2)} blank penalty
              </div>
            </div>

            <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                Time / Q vs Benchmark
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-[#1c1917]">
                {Math.round(partASummary.avg_seconds_per_question)}s
              </div>
              <div className="mt-0.5 text-xs text-[#57534e]">
                Benchmark: {Math.round(partASummary.benchmark_seconds_per_question)}s (
                {partASummary.pacing_delta_seconds > 0
                  ? `+${Math.round(partASummary.pacing_delta_seconds)}s slower`
                  : `${Math.round(partASummary.pacing_delta_seconds)}s faster`}
                )
              </div>
            </div>
          </div>

          {/* Guessing ROI & Unanswered Penalty Insight */}
          <div className="rounded-xl border border-amber-200 bg-[#fff7ed] p-4">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#9a3412]">
              <HelpCircle className="h-4 w-4" />
              Part A Unanswered Penalty & Guessing ROI Analysis
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#1c1917]">
              {partASummary.guessing_roi_note}
            </p>
          </div>

          {partAPaperCraftSession && (
            <PaperCraftAutopsyPanel
              trackId={trackId ?? undefined}
              session={partAPaperCraftSession}
            />
          )}

          {/* Section Breakdown Table */}
          {partASummary.section_breakdown &&
            partASummary.section_breakdown.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-[#e5dfd5] bg-white p-4">
                <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                  Section Breakdown
                </h2>
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#e5dfd5] text-[#57534e]">
                      <th className="py-2 pr-3">Section</th>
                      <th className="py-2 px-2">Total</th>
                      <th className="py-2 px-2">Correct</th>
                      <th className="py-2 px-2">Wrong</th>
                      <th className="py-2 px-2">Blank</th>
                      <th className="py-2 px-2">Net Score</th>
                      <th className="py-2 pl-2">Avg Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {partASummary.section_breakdown.map((sec) => (
                      <tr
                        key={sec.section_key}
                        className="border-b border-[#e5dfd5]/60 last:border-0"
                      >
                        <td className="py-2 pr-3 font-medium text-[#1c1917]">
                          {sec.label}
                        </td>
                        <td className="py-2 px-2 font-mono">{sec.total}</td>
                        <td className="py-2 px-2 font-mono text-[#0f766e]">
                          {sec.correct}
                        </td>
                        <td className="py-2 px-2 font-mono text-rose-700">
                          {sec.wrong}
                        </td>
                        <td className="py-2 px-2 font-mono text-[#9a3412]">
                          {sec.unanswered}
                        </td>
                        <td className="py-2 px-2 font-mono font-semibold">
                          {sec.net_score.toFixed(2)}
                        </td>
                        <td className="py-2 pl-2 font-mono">
                          {Math.round(sec.avg_seconds)}s
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

          {mode === "full" && partBPrompts.length > 0 && (
            <div className="flex items-center justify-between rounded-xl border border-teal-200 bg-teal-50/70 p-4">
              <div>
                <h3 className="text-sm font-semibold text-[#0f766e]">
                  Continue to Part B Subjective Workspace
                </h3>
                <p className="text-xs text-[#57534e]">
                  {partBPrompts.length} subjective prompt
                  {partBPrompts.length > 1 ? "s" : ""} ready (typed or
                  handwritten photo OCR).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPhase("part_b")}
                className="rounded-lg bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0d5f59]"
              >
                Start Part B
              </button>
            </div>
          )}

          {/* Per-Question Review & Error-Reason Tagging */}
          <div className="space-y-3">
            <h2 className="font-serif text-base font-semibold text-[#1c1917]">
              Item Review &amp; Post-Submit Error Tagging
            </h2>
            {partAQuestions.map((q, idx) => {
              const sel = selectedAnswers[q.id];
              const isBlank = sel === undefined || sel === null;
              const isCorrect = !isBlank && sel === q.correct_index;
              const conf = confidenceMap[q.id] ?? null;
              const isDangerous = !isCorrect && conf === "high";
              const chosenTag = errorTags[q.id];

              return (
                <div
                  key={q.id}
                  className={`rounded-xl border bg-white p-4 space-y-2.5 ${
                    isDangerous
                      ? "border-rose-300"
                      : isCorrect
                        ? "border-[#e5dfd5]"
                        : "border-amber-200"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold">
                        Q{idx + 1}
                      </span>
                      {isCorrect ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                          <CheckCircle2 className="h-3 w-3" />
                          Correct (+{config.correct_marks})
                        </span>
                      ) : isBlank ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-[#9a3412]">
                          Unanswered (-{config.unanswered_penalty})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                          <XCircle className="h-3 w-3" />
                          Wrong (-{config.wrong_penalty})
                        </span>
                      )}

                      {isDangerous && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-700 px-2 py-0.5 text-[10px] font-semibold text-white">
                          <AlertTriangle className="h-3 w-3" />
                          Dangerous Misconception (High Conf + Wrong)
                        </span>
                      )}

                      {conf && (
                        <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] text-[#57534e]">
                          Confidence: {conf}
                        </span>
                      )}
                    </div>

                    <span className="font-mono text-[11px] text-[#57534e]">
                      {Math.round((timeSpentMsMap[q.id] ?? 0) / 1000)}s spent
                    </span>
                  </div>

                  <p className="text-sm font-medium text-[#1c1917]">
                    {q.question_stem}
                  </p>

                  <div className="grid gap-1.5 text-xs sm:grid-cols-2">
                    <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2">
                      <span className="font-semibold text-[#57534e]">
                        Your choice:{" "}
                      </span>
                      <span>
                        {isBlank
                          ? "Left Blank"
                          : `(${String.fromCharCode(65 + sel)}) ${q.options[sel]}`}
                      </span>
                    </div>
                    <div className="rounded-lg border border-teal-200 bg-teal-50/50 p-2">
                      <span className="font-semibold text-[#0f766e]">
                        Correct answer:{" "}
                      </span>
                      <span>
                        ({String.fromCharCode(65 + q.correct_index)}){" "}
                        {q.options[q.correct_index]}
                      </span>
                    </div>
                  </div>

                  {q.rationale && (
                    <p className="rounded-lg bg-[#faf8f5] p-2.5 text-xs text-[#57534e]">
                      <strong className="text-[#1c1917]">Rationale:</strong>{" "}
                      {q.rationale}
                    </p>
                  )}

                  {!isCorrect && (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-[#e5dfd5] pt-2">
                      <span className="text-[11px] font-semibold text-[#57534e]">
                        Tag Error Reason:
                      </span>
                      {ERROR_CATEGORY_OPTIONS.map((tag) => (
                        <button
                          key={tag.value}
                          type="button"
                          disabled={savingTagId === q.id}
                          onClick={() => handleTagErrorReason(q.id, tag.value)}
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                            chosenTag === tag.value
                              ? "border-[#9a3412] bg-[#9a3412] text-white"
                              : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:border-[#9a3412]/40 hover:text-[#1c1917]"
                          }`}
                        >
                          {tag.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* PHASE 4: PART B SUBJECTIVE WORKSPACE */}
      {phase === "part_b" && (
        <div className="space-y-3.5">
          {partBPrompts.length === 0 ? (
            <div className="rounded-xl border border-[#e5dfd5] bg-white p-5 text-center space-y-2">
              <p className="text-sm font-medium text-[#1c1917]">
                No Part B subjective templates are configured for this exam profile.
              </p>
              <p className="text-xs text-[#57534e]">
                Open Templates from the Session menu or start a Part B mock session to generate prompts.
              </p>
            </div>
          ) : (
            <>
              {partBPrompts.map((pb, idx) => {
            const draft = partBDrafts[pb.question_id] ?? {
              answerText: "",
              imageBase64: null,
              imageMimeType: null,
              imagePreviewUrl: null,
              fileName: null,
            };
            const words = countWords(draft.answerText);
            const overLimit = pb.word_limit ? words > pb.word_limit : false;

            return (
              <section
                key={pb.question_id}
                className="rounded-xl border border-[#e5dfd5] bg-white p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#e5dfd5] pb-3">
                  <div>
                    <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
                      <span>Prompt {idx + 1}</span>
                      <span>· {pb.title}</span>
                      <span>· {pb.max_marks} Marks</span>
                      {pb.word_limit && <span>· {pb.word_limit}-Word Limit</span>}
                    </div>
                    <div className="mt-1.5 text-sm leading-relaxed text-[#1c1917]">
                      <MarkdownView content={pb.prompt} variant="companion" />
                    </div>
                  </div>
                </div>

                {/* Rubric Criteria Preview */}
                {pb.rubric && pb.rubric.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {pb.rubric.map((crit) => (
                      <span
                        key={crit.key}
                        title={crit.description}
                        className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-0.5 text-[11px] text-[#57534e]"
                      >
                        <strong className="text-[#1c1917]">{crit.label}</strong>{" "}
                        ({crit.max_marks}m)
                      </span>
                    ))}
                  </div>
                )}

                {/* Dual Input: Typed Workspace + Handwritten Photo Upload + OCR */}
                <div className="grid gap-4 lg:grid-cols-3">
                  <div className="space-y-1.5 lg:col-span-2">
                    <div className="flex items-center justify-between text-xs">
                      <label
                        htmlFor={`partb-text-${pb.question_id}`}
                        className="font-semibold text-[#1c1917]"
                      >
                        Typed Answer Workspace
                      </label>
                      <span
                        className={`font-mono text-[11px] ${
                          overLimit
                            ? "font-semibold text-rose-700"
                            : "text-[#57534e]"
                        }`}
                      >
                        {words}
                        {pb.word_limit ? ` / ${pb.word_limit}` : ""} words
                      </span>
                    </div>
                    <textarea
                      id={`partb-text-${pb.question_id}`}
                      rows={9}
                      value={draft.answerText}
                      onChange={(e) =>
                        setPartBDrafts((prev) => ({
                          ...prev,
                          [pb.question_id]: {
                            ...draft,
                            answerText: e.target.value,
                          },
                        }))
                      }
                      placeholder="Draft your structured IRAC reasoning or analytical essay here (or upload a handwritten sheet photo on the right)..."
                      className="w-full rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3 text-sm leading-relaxed text-[#1c1917] placeholder:text-[#57534e]/70 focus:border-[#9a3412] focus:bg-white focus:outline-none"
                    />
                  </div>

                  {/* Handwritten Answer Photo Upload + OCR */}
                  <div className="flex flex-col justify-between rounded-xl border border-dashed border-[#e5dfd5] bg-[#faf8f5] p-4 space-y-3">
                    <div>
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
                        <Camera className="h-4 w-4 text-[#9a3412]" />
                        Handwritten Answer Photo (OCR)
                      </h3>
                      <p className="mt-1 text-[11px] text-[#57534e]">
                        Practice pen-and-paper writing and upload a photo. AI
                        transcribes and grades against your rubric.
                      </p>
                    </div>

                    {draft.imagePreviewUrl ? (
                      <div className="space-y-2">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={draft.imagePreviewUrl}
                          alt={`Handwritten upload for ${pb.title}`}
                          className="max-h-40 w-full rounded-lg border border-[#e5dfd5] object-contain bg-white"
                        />
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="truncate text-[#0f766e]">
                            {draft.fileName || "Photo attached"}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setPartBDrafts((prev) => ({
                                ...prev,
                                [pb.question_id]: {
                                  ...draft,
                                  imageBase64: null,
                                  imageMimeType: null,
                                  imagePreviewUrl: null,
                                  fileName: null,
                                },
                              }))
                            }
                            className="inline-flex items-center gap-1 text-rose-700 hover:underline"
                          >
                            <Trash2 className="h-3 w-3" />
                            Remove
                          </button>
                        </div>
                      </div>
                    ) : (
                      <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-[#e5dfd5] bg-white px-3 py-5 text-center transition-colors hover:border-[#9a3412]">
                        <Upload className="mb-1.5 h-5 w-5 text-[#9a3412]" />
                        <span className="text-xs font-semibold text-[#1c1917]">
                          Capture or Choose Photo
                        </span>
                        <span className="mt-0.5 text-[10px] text-[#57534e]">
                          PNG / JPG / WEBP
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          onChange={(e) =>
                            handlePartBImageUpload(
                              pb.question_id,
                              e.target.files?.[0] ?? null
                            )
                          }
                          className="sr-only"
                        />
                      </label>
                    )}
                  </div>
                </div>
              </section>
            );
          })}

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={loading}
              onClick={handleSubmitPartB}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0f766e] px-5 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-[#0d5f59] disabled:opacity-60"
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              <span>
                {loading
                  ? "Transcribing OCR & Grading Part B..."
                  : "Submit Part B for Rubric Grading"}
              </span>
            </button>
          </div>
            </>
          )}
        </div>
      )}

      {/* PHASE 5: PART B SIDE-BY-SIDE RESULTS & USER OVERRIDE */}
      {phase === "part_b_results" && (
        <div className="space-y-3.5">
          {partBResults.map((item) => {
            const effectiveScore =
              item.user_override_marks !== null &&
              item.user_override_marks !== undefined
                ? item.user_override_marks
                : item.awarded_marks;
            const ov = overrideInputs[item.question_id] ?? {
              marks: String(effectiveScore),
              note: "",
            };

            return (
              <section
                key={item.question_id}
                className="rounded-xl border border-[#e5dfd5] bg-white p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] pb-3">
                  <div>
                    <h2 className="font-serif text-base font-semibold text-[#1c1917]">
                      {item.title}
                    </h2>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#57534e]">
                      <span>AI Marks: {item.awarded_marks} / {item.max_marks}</span>
                      {item.ocr_source_used && (
                        <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-800">
                          OCR Transcribed
                        </span>
                      )}
                      {item.user_override_marks !== null &&
                        item.user_override_marks !== undefined && (
                          <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                            User Override: {item.user_override_marks} / {item.max_marks}
                          </span>
                        )}
                    </div>
                  </div>
                  <div className="font-mono text-xl font-bold text-[#0f766e]">
                    {effectiveScore} / {item.max_marks}
                  </div>
                </div>

                {/* Side-by-Side: Your Answer vs. Model Structure */}
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                      <BookOpen className="h-3.5 w-3.5" />
                      Your Answer
                    </h3>
                    <div className="whitespace-pre-wrap text-sm leading-relaxed text-[#1c1917]">
                      {item.user_answer_text || "(No answer text recorded)"}
                    </div>
                  </div>

                  <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-4">
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#0f766e]">
                      <Sparkles className="h-3.5 w-3.5" />
                      Model Structure (Rubric Ideal)
                    </h3>
                    <MarkdownView
                      content={item.model_structure || "No model structure returned."}
                      variant="companion"
                    />
                  </div>
                </div>

                {/* Criterion Breakdown */}
                {item.criteria_scores && item.criteria_scores.length > 0 && (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {item.criteria_scores.map((crit) => (
                      <div
                        key={crit.key}
                        className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3 text-xs"
                      >
                        <div className="flex items-center justify-between font-semibold text-[#1c1917]">
                          <span>{crit.label}</span>
                          <span className="font-mono text-[#0f766e]">
                            {crit.score} / {crit.max_marks}
                          </span>
                        </div>
                        <p className="mt-1 text-[#57534e]">{crit.feedback}</p>
                      </div>
                    ))}
                  </div>
                )}

                {/* User Score Override Controls */}
                <div className="flex flex-wrap items-end gap-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3">
                  <div>
                    <label
                      htmlFor={`override-marks-${item.question_id}`}
                      className="block text-[11px] font-semibold text-[#57534e]"
                    >
                      User Score Override (0–{item.max_marks})
                    </label>
                    <input
                      id={`override-marks-${item.question_id}`}
                      type="number"
                      min={0}
                      max={item.max_marks}
                      step={0.5}
                      value={ov.marks}
                      onChange={(e) =>
                        setOverrideInputs((prev) => ({
                          ...prev,
                          [item.question_id]: {
                            ...ov,
                            marks: e.target.value,
                            saved: false,
                          },
                        }))
                      }
                      className="mt-1 w-28 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 font-mono text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                    />
                  </div>

                  <div className="min-w-48 flex-1">
                    <label
                      htmlFor={`override-note-${item.question_id}`}
                      className="block text-[11px] font-semibold text-[#57534e]"
                    >
                      Self-Evaluation Note (optional)
                    </label>
                    <input
                      id={`override-note-${item.question_id}`}
                      type="text"
                      value={ov.note}
                      onChange={(e) =>
                        setOverrideInputs((prev) => ({
                          ...prev,
                          [item.question_id]: {
                            ...ov,
                            note: e.target.value,
                            saved: false,
                          },
                        }))
                      }
                      placeholder="e.g., Missed counterargument exception..."
                      className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={savingOverrideId === item.question_id}
                    onClick={() => handleSaveOverride(item)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#44403c] disabled:opacity-50"
                  >
                    {savingOverrideId === item.question_id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : ov.saved ? (
                      <Check className="h-3.5 w-3.5 text-teal-300" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    <span>{ov.saved ? "Saved Override" : "Save Override"}</span>
                  </button>
                </div>
              </section>
            );
          })}
        </div>
      )}
      </div>
    </div>
  );
}
