"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileUp,
  Globe,
  Layers,
  Loader2,
  Plus,
  Rocket,
  Sliders,
  Sparkles,
  Trash2,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import { ExamTimelineStrip } from "./ExamTimelineStrip";
import { ExamCatalogAutocomplete } from "./exam/ExamCatalogAutocomplete";
import { ScoutPreviewCard } from "./exam/ScoutPreviewCard";
import { MultimodalIntakeDropzone } from "./exam/MultimodalIntakeDropzone";
import { RetentionBlueprintPreview } from "./exam/RetentionBlueprintPreview";
import {
  WizardBlueprintExporter,
  WizardSliceExportButtons,
  type WizardAuditInput,
} from "./exam/WizardBlueprintExporter";
import {
  applyPastPaperWeightBoosts,
  buildHorizonRetentionPlan,
} from "@/lib/exam/horizon-retention";
import {
  DEFAULT_CLOCK_PREFERENCES,
  normalizeClockPreferences,
  resolveEffectiveTimezone,
} from "@/lib/clock/time-prefs";
import { STUDY_DOMAINS } from "@/lib/domains";
import { reportClientError } from "@/lib/errors/client-reporter";
import type { DomainCategory, Subject } from "@/lib/types";
import type {
  ClockPreferences,
  ExamCatalogEntry,
  ExamCatalogEdge,
  ExamCatalogNode,
  ExamScoutBundle,
  MultimodalIntakeResult,
  RetentionBlueprintPlan,
  ScoutExtractionDiagnostic,
  TopicWeightBoost,
} from "@/types/study-studio-v6-5";
import type {
  GateRules,
  GoalTrack,
  MilestoneBadgeType,
  PartialCreditRule,
  QuestionModality,
  ScaleTransform,
  ScoringRules,
  StageKind,
  TimerMode,
} from "@/types/study-studio-v6";

export interface ExamPrepWizardModalProps {
  open: boolean;
  onClose: () => void;
  existingSubjects?: Subject[];
  onCreated?: (track: GoalTrack) => void;
}

interface WizardMilestoneDraft {
  title: string;
  event_date: string;
  date_end: string | null;
  badge_type: MilestoneBadgeType;
  stage_index: number | null;
}

interface WizardSubjectMapping {
  mode: "create" | "link" | "none";
  existing_subject_id: string | null;
  new_subject_title: string;
  new_subject_objective: string;
  domain_category: DomainCategory;
  is_current_affairs: boolean;
  syllabus_excerpt: string;
}

interface WizardSectionDraft {
  section_key?: string;
  title: string;
  modalities: QuestionModality[];
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes: number | null;
  scoring_rules: ScoringRules;
  is_optional: boolean;
  is_exempt: boolean;
  subject_mapping: WizardSubjectMapping;
}

interface WizardStageDraft {
  stage_key?: string;
  title: string;
  stage_kind: StageKind;
  stage_date: string | null;
  duration_minutes: number | null;
  timer_mode: TimerMode;
  gate_rules: GateRules;
  sections: WizardSectionDraft[];
}

interface WizardBlueprint {
  examName: string;
  objectiveStatement: string;
  targetDate: string | null;
  dailyMinutes: number;
  includeCurrentAffairs: boolean;
  currentAffairsConfig: {
    window_start: string | null;
    window_end: string | null;
    themes: string[];
    publications: string[];
    cadence: "daily" | "weekly" | "monthly";
  };
  stages: WizardStageDraft[];
  milestones: WizardMilestoneDraft[];
  extractedNotes: string[];
  sourceSummary?: {
    sourceUrl: string | null;
    extractedChars: number;
    parserMode: "ai" | "deterministic";
  };
}

const STAGE_KINDS: { value: StageKind; label: string }[] = [
  { value: "objective", label: "Objective" },
  { value: "subjective", label: "Subjective / Written" },
  { value: "hybrid", label: "Hybrid (Objective + Subjective)" },
  { value: "adaptive", label: "Adaptive Modules" },
  { value: "language_multimodal", label: "Language Multimodal" },
  { value: "oral_viva", label: "Oral / Interview / Viva" },
  { value: "practical_training", label: "Practical / Clinical" },
];

const TIMER_MODES: { value: TimerMode; label: string }[] = [
  { value: "combined", label: "Combined Stage Timer" },
  { value: "strict_sectional_lock", label: "Strict Sectional Lock" },
  { value: "per_module_adaptive", label: "Per-Module Adaptive" },
  { value: "multi_day_periods", label: "Multi-Day Periods" },
  { value: "untimed_log", label: "Untimed Log" },
];

const MODALITIES: { value: QuestionModality; label: string }[] = [
  { value: "mcq_single", label: "MCQ Single Choice" },
  { value: "mcq_multi_partial", label: "MCQ Multi-Correct" },
  { value: "numerical_tolerance", label: "Numerical / Tolerance" },
  { value: "passage_case_set", label: "Passage / Case Set" },
  { value: "matrix_match", label: "Matrix / Column Match" },
  { value: "written_short", label: "Written Short Answer" },
  { value: "written_essay", label: "Written Essay" },
  { value: "listening_audio", label: "Listening Audio" },
  { value: "speaking_recorded", label: "Speaking Recorded" },
  { value: "oral_interview_viva", label: "Oral Interview / Viva" },
];

const PARTIAL_CREDIT_RULES: { value: PartialCreditRule; label: string }[] = [
  { value: "all_or_nothing", label: "All or Nothing" },
  { value: "exact", label: "Exact Match" },
  { value: "subset_no_wrong", label: "Subset (No Wrong Option)" },
  { value: "proportional", label: "Proportional Partial Credit" },
];

const SCALE_TRANSFORMS: { value: ScaleTransform; label: string }[] = [
  { value: "raw", label: "Raw Marks" },
  { value: "scaled_band", label: "Scaled Band" },
  { value: "composite", label: "Composite Score" },
  { value: "percentile", label: "Percentile (0–100)" },
  { value: "stanine", label: "Stanine (1–9)" },
];

const MILESTONE_BADGES: { value: MilestoneBadgeType; label: string }[] = [
  { value: "official", label: "Official" },
  { value: "expected", label: "Expected" },
  { value: "milestone", label: "Milestone" },
  { value: "deliverable", label: "Deliverable" },
  { value: "personal", label: "Personal" },
];

function createEmptySection(examName: string, idx: number): WizardSectionDraft {
  const title = `Section ${idx + 1}`;
  return {
    title,
    modalities: ["mcq_single"],
    question_count: 25,
    marks_weight: 50,
    section_duration_minutes: null,
    scoring_rules: {
      correct_marks: 1,
      wrong_penalty: 0.25,
      blank_penalty: 0,
      partial_credit_rule: "all_or_nothing",
      numerical_tolerance: 0.01,
      is_qualifying_only: false,
      sectional_cutoff: null,
      exemption_threshold: null,
      scale_transform: "raw",
      scale_min: null,
      scale_max: null,
      adaptive_routing: null,
    },
    is_optional: false,
    is_exempt: false,
    subject_mapping: {
      mode: "create",
      existing_subject_id: null,
      new_subject_title: title,
      new_subject_objective: `Master ${title} for ${examName || "this exam"}.`,
      domain_category: "other",
      is_current_affairs: false,
      syllabus_excerpt: "",
    },
  };
}

function createEmptyStage(examName: string, idx: number): WizardStageDraft {
  const today = new Date().toISOString().slice(0, 10);
  return {
    title: `Stage ${idx + 1}`,
    stage_kind: "objective",
    stage_date: today,
    duration_minutes: 120,
    timer_mode: "combined",
    gate_rules: {
      qualifying_min_percent: null,
      shortlist_ratio: null,
      counts_toward_merit: true,
      exemption_threshold: null,
    },
    sections: [createEmptySection(examName, 0)],
  };
}

const MONTH_NAME_MAP: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

function inferStageDateFromHint(
  hint: string | null | undefined,
  fallbackOffsetDays: number
): string {
  const now = new Date();
  const baseUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  if (hint && /^\d{4}-\d{2}-\d{2}/.test(hint.trim())) {
    return hint.trim().slice(0, 10);
  }
  const lower = (hint || "").toLowerCase();
  for (const [mName, mNum] of Object.entries(MONTH_NAME_MAP)) {
    if (lower.includes(mName)) {
      let year = baseUtc.getUTCFullYear();
      const candidate = new Date(Date.UTC(year, mNum - 1, 15));
      if (candidate.getTime() <= baseUtc.getTime() + 14 * 86_400_000) {
        year += 1;
      }
      return `${year}-${String(mNum).padStart(2, "0")}-15`;
    }
  }
  const fallback = new Date(baseUtc.getTime() + fallbackOffsetDays * 86_400_000);
  return fallback.toISOString().slice(0, 10);
}

function buildBlueprintFromCatalogEntry(entry: ExamCatalogEntry): WizardBlueprint {
  const todayIso = new Date().toISOString().slice(0, 10);
  const stages: WizardStageDraft[] = entry.stages.map((st, sIdx) => {
    const inferredDate = inferStageDateFromHint(
      st.stage_date || st.typical_month || entry.typical_cycle,
      90 + sIdx * 75
    );
    const sections: WizardSectionDraft[] = st.sections.map((sec) => {
      const matchingNodeTitles = entry.nodes
        .filter((n) => n.section_key === sec.section_key || n.subject_title === sec.title)
        .map((n) => `- ${n.title}${n.description ? `: ${n.description}` : ""}`);
      const syllabusExcerpt =
        sec.syllabus_excerpt ||
        (matchingNodeTitles.length > 0 ? matchingNodeTitles.join("\n") : "");

      return {
        section_key: sec.section_key,
        title: sec.title,
        modalities:
          sec.modalities.length > 0 ? [...sec.modalities] : ["mcq_single"],
        question_count: sec.question_count ?? null,
        marks_weight: sec.marks_weight ?? null,
        section_duration_minutes: sec.section_duration_minutes ?? null,
        scoring_rules: { ...sec.scoring_rules },
        is_optional: Boolean(sec.is_optional),
        is_exempt: Boolean(sec.is_exempt),
        subject_mapping: {
          mode: "create",
          existing_subject_id: null,
          new_subject_title: sec.title,
          new_subject_objective: `Master ${sec.title} for ${entry.name}.`,
          domain_category: sec.domain_category || "other",
          is_current_affairs: Boolean(sec.is_current_affairs),
          syllabus_excerpt: syllabusExcerpt,
        },
      };
    });

    return {
      stage_key: st.stage_key,
      title: st.title,
      stage_kind: st.stage_kind,
      stage_date: inferredDate,
      duration_minutes: st.duration_minutes ?? null,
      timer_mode: st.timer_mode,
      gate_rules: { ...st.gate_rules },
      sections: sections.length > 0 ? sections : [createEmptySection(entry.name, 0)],
    };
  });

  const lastStageDate =
    stages[stages.length - 1]?.stage_date ||
    inferStageDateFromHint(entry.typical_cycle, 180);
  const firstStageDate = stages[0]?.stage_date || lastStageDate;

  const milestones: WizardMilestoneDraft[] = stages.map((st, sIdx) => ({
    title: `${st.title} Exam Window`,
    event_date: st.stage_date || lastStageDate,
    date_end: null,
    badge_type: "expected",
    stage_index: sIdx,
  }));

  return {
    examName: entry.name,
    objectiveStatement:
      entry.objective_statement ||
      `Master ${entry.stages.length === 1 ? "1 stage" : `all ${entry.stages.length} stages`} and ${entry.nodes.length} official syllabus ${entry.nodes.length === 1 ? "node" : "nodes"} for ${entry.name}.`,
    targetDate: firstStageDate,
    dailyMinutes: entry.default_daily_minutes || 120,
    includeCurrentAffairs: Boolean(entry.include_current_affairs),
    currentAffairsConfig: {
      window_start: entry.include_current_affairs ? todayIso : null,
      window_end: entry.include_current_affairs ? lastStageDate : null,
      themes: entry.current_affairs_themes ?? [],
      publications: entry.include_current_affairs ? ["The Hindu", "PIB"] : [],
      cadence: "daily",
    },
    stages,
    milestones,
    extractedNotes: [
      `Hydrated from Global Exam Catalog (${entry.country} · ${entry.primary_portal_domain}) with ${entry.nodes.length} syllabus nodes.`,
    ],
    sourceSummary: {
      sourceUrl: entry.official_urls[0] ?? null,
      extractedChars: 0,
      parserMode: "deterministic",
    },
  };
}

function ExamPrepWizardInner({
  onClose,
  existingSubjects,
  onCreated,
}: Omit<ExamPrepWizardModalProps, "open">) {
  const router = useRouter();
  const baseId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [fetchedSubjects, setFetchedSubjects] = useState<Subject[]>([]);
  const subjectsList =
    existingSubjects && existingSubjects.length > 0
      ? existingSubjects
      : fetchedSubjects;

  useEffect(() => {
    if (existingSubjects && existingSubjects.length > 0) {
      return;
    }
    let active = true;
    fetch("/api/subjects")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { subjects?: Subject[] } | null) => {
        if (active && Array.isArray(data?.subjects)) {
          setFetchedSubjects(data.subjects);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [existingSubjects]);

  // Step 1 state
  const [examName, setExamName] = useState("");
  const [selectedCatalogSlug, setSelectedCatalogSlug] = useState<string | null>(
    null
  );
  const [selectedCatalogEntry, setSelectedCatalogEntry] =
    useState<ExamCatalogEntry | null>(null);
  const [isCatalogHydrated, setIsCatalogHydrated] = useState(false);
  const [customNodesDraft, setCustomNodesDraft] = useState<ExamCatalogNode[]>([]);
  const [customEdgesDraft, setCustomEdgesDraft] = useState<ExamCatalogEdge[]>([]);
  const [sourceUrl, setSourceUrl] = useState("");
  const [brochureText, setBrochureText] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [showManualOverrides, setShowManualOverrides] = useState(false);
  const [manualStageCount, setManualStageCount] = useState(1);
  const [manualTimerMode, setManualTimerMode] =
    useState<TimerMode>("combined");
  const [manualIncludeCa, setManualIncludeCa] = useState(false);
  const [manualTargetDate, setManualTargetDate] = useState("");
  const [manualDailyMinutes, setManualDailyMinutes] = useState(120);
  const [manualCorrectMarks, setManualCorrectMarks] = useState(1);
  const [manualWrongPenalty, setManualWrongPenalty] = useState(0.25);

  const [drafting, setDrafting] = useState(false);
  const [scoutingDates, setScoutingDates] = useState(false);
  const [scoutDatesMessage, setScoutDatesMessage] = useState<string | null>(null);
  const [scoutBundle, setScoutBundle] = useState<ExamScoutBundle | null>(null);
  const [scoutError, setScoutError] = useState<string | null>(null);
  const [intakeResults, setIntakeResults] = useState<MultimodalIntakeResult[]>([]);
  const [anchorIsoNow] = useState(() => new Date().toISOString());
  const [clockPrefs, setClockPrefs] = useState<ClockPreferences>(
    DEFAULT_CLOCK_PREFERENCES
  );
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [blueprint, setBlueprint] = useState<WizardBlueprint | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/settings/clock", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { preferences?: ClockPreferences } | null) => {
        if (active && data?.preferences) {
          setClockPrefs(normalizeClockPreferences(data.preferences));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Step 2 & 3 interactive controls
  const [expandedGateStage, setExpandedGateStage] = useState<number | null>(
    null
  );
  const [activeStageIdx, setActiveStageIdx] = useState(0);
  const [themesText, setThemesText] = useState("");
  const [publicationsText, setPublicationsText] = useState("");
  const [newMilestoneTitle, setNewMilestoneTitle] = useState("");
  const [newMilestoneDate, setNewMilestoneDate] = useState("");
  const [newMilestoneBadge, setNewMilestoneBadge] =
    useState<MilestoneBadgeType>("milestone");

  const [launching, setLaunching] = useState(false);
  const [launchStage, setLaunchStage] = useState<
    "idle" | "creating_track" | "seeding_subjects" | "opening_workspace"
  >("idle");
  const [launchSlow, setLaunchSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const launchingRef = useRef(false);
  const launchAbortRef = useRef<AbortController | null>(null);
  const launchStageTimersRef = useRef<number[]>([]);
  const launchErrorRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);

  function clearLaunchStageTimers() {
    for (const id of launchStageTimersRef.current) {
      window.clearTimeout(id);
    }
    launchStageTimersRef.current = [];
  }

  function revealLaunchError() {
    window.requestAnimationFrame(() => {
      launchErrorRef.current?.scrollIntoView({ block: "nearest" });
    });
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      launchAbortRef.current?.abort();
      clearLaunchStageTimers();
    };
  }, []);

  const urlHintId = `${baseId}-url-hint`;
  const manualPanelId = `${baseId}-manual-panel`;
  const caHintId = `${baseId}-ca-hint`;

  function applyBlueprint(bp: WizardBlueprint) {
    setBlueprint(bp);
    setThemesText((bp.currentAffairsConfig.themes || []).join(", "));
    setPublicationsText((bp.currentAffairsConfig.publications || []).join(", "));
    setActiveStageIdx(0);
    setExpandedGateStage(null);
  }

  function applyCatalogEntry(entry: ExamCatalogEntry | null, rawQuery: string) {
    setError(null);
    setScoutDatesMessage(null);
    setScoutBundle(null);
    setScoutError(null);
    setIntakeResults([]);
    if (!entry) {
      setSelectedCatalogSlug(null);
      setSelectedCatalogEntry(null);
      setIsCatalogHydrated(false);
      setCustomNodesDraft([]);
      setCustomEdgesDraft([]);
      setExamName(rawQuery);
      return;
    }

    setSelectedCatalogSlug(entry.slug);
    setSelectedCatalogEntry(entry);
    setIsCatalogHydrated(true);
    setCustomNodesDraft(entry.nodes);
    setCustomEdgesDraft(entry.edges);
    setExamName(entry.name);
    setSourceUrl(entry.official_urls.join("\n"));
    setManualDailyMinutes(entry.default_daily_minutes || 120);
    setManualIncludeCa(Boolean(entry.include_current_affairs));
    setManualStageCount(Math.max(1, Math.min(6, entry.stages.length)));
    const hydrated = buildBlueprintFromCatalogEntry(entry);
    setManualTargetDate(hydrated.targetDate || "");
    applyBlueprint(hydrated);
    setDraftNote(
      `Loaded "${entry.name}" (${entry.country} · ${entry.primary_portal_domain}): ${entry.stages.length} ${entry.stages.length === 1 ? "stage" : "stages"}, ${entry.nodes.length} syllabus ${entry.nodes.length === 1 ? "node" : "nodes"}. Edit any field or launch directly.`
    );
  }

  async function handleScoutLatestOfficialDates(forceRefresh = false) {
    const resolvedName = examName.trim() || selectedCatalogEntry?.name || "";
    if (!resolvedName && !sourceUrl.trim() && !brochureText.trim()) {
      setScoutDatesMessage(
        "Select an exam or add at least one official URL / brochure snippet to scout live dates."
      );
      return;
    }

    setScoutingDates(true);
    setScoutDatesMessage(null);
    setScoutError(null);
    setError(null);
    try {
      const urlList = sourceUrl
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch("/api/exam-catalog/scout-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          examName: resolvedName || "Exam Track",
          catalogSlug: selectedCatalogSlug,
          officialUrls: urlList,
          brochureText: brochureText.trim(),
          forceRefresh,
        }),
      });
      let data: { bundle?: ExamScoutBundle; error?: string } | null = null;
      try {
        data = (await res.json()) as {
          bundle?: ExamScoutBundle;
          error?: string;
        };
      } catch {
        data = null;
      }
      if (!res.ok || !data?.bundle) {
        const msg =
          data?.error ||
          `Official portal scout returned HTTP ${res.status}; catalog defaults remain ready.`;
        setScoutError(msg);
        setScoutDatesMessage(msg);
        reportClientError({
          source: "ui_error",
          statusCode: res.status,
          feature: "exam_scout",
          endpoint: "/api/exam-catalog/scout-preview",
          message: msg,
        });
        return;
      }

      setScoutBundle(data.bundle);
      setScoutDatesMessage(
        data.bundle.fromCache
          ? `Loaded verified official dates (${data.bundle.targetDate ?? "pending"}) from 7-day scout cache.`
          : `Scouted ${data.bundle.officialUrls.length} official ${data.bundle.officialUrls.length === 1 ? "URL" : "URLs"} — click "Apply All to Wizard" to hydrate Wizard fields.`
      );
    } catch {
      const msg =
        "Offline / portal unreachable — catalog defaults remain intact and editable.";
      setScoutError(msg);
      setScoutDatesMessage(msg);
      reportClientError({
        source: "ui_error",
        feature: "exam_scout",
        endpoint: "/api/exam-catalog/scout-preview",
        message: msg,
      });
    } finally {
      setScoutingDates(false);
    }
  }

  function handleApplyScoutBundle(bundle: ExamScoutBundle) {
    if (bundle.officialUrls.length > 0) {
      setSourceUrl(bundle.officialUrls.join("\n"));
    }
    if (bundle.targetDate) {
      setManualTargetDate(bundle.targetDate);
    }

    const mappedStages: WizardStageDraft[] = bundle.stages.map((st) => ({
      stage_key: st.stageKey,
      title: st.title,
      stage_kind: st.stageKind,
      stage_date: st.stageDate ?? bundle.targetDate ?? null,
      duration_minutes: st.durationMinutes ?? null,
      timer_mode: st.timerMode,
      gate_rules: {
        shortlist_ratio: st.shortlistRatio ?? null,
        qualifying_min_percent: st.qualifyingMinPercent ?? null,
        counts_toward_merit: true,
        exemption_threshold: null,
      },
      sections: st.sections.map((sec) => ({
        section_key: sec.sectionKey,
        title: sec.title,
        modalities:
          sec.modalities.length > 0 ? [...sec.modalities] : ["mcq_single"],
        question_count: sec.questionCount ?? null,
        marks_weight: sec.marksWeight ?? null,
        section_duration_minutes: sec.sectionDurationMinutes ?? null,
        scoring_rules: {
          correct_marks: sec.correctMarks,
          wrong_penalty: sec.wrongPenalty,
          blank_penalty: sec.blankPenalty,
          partial_credit_rule: "all_or_nothing",
          scale_transform: "raw",
          is_qualifying_only: sec.isQualifyingOnly,
          sectional_cutoff: sec.sectionalCutoff ?? null,
        },
        is_optional: false,
        is_exempt: false,
        subject_mapping: {
          mode: "create",
          existing_subject_id: null,
          new_subject_title: sec.title,
          new_subject_objective: `Master ${sec.title} for ${bundle.examName}.`,
          domain_category: "other",
          is_current_affairs: /current affairs/i.test(sec.title),
          syllabus_excerpt: sec.syllabusExcerpt ?? "",
        },
      })),
    }));

    const mappedMilestones: WizardMilestoneDraft[] = bundle.dates.map((d) => ({
      title: d.label,
      event_date: d.date,
      date_end: null,
      badge_type: d.verified ? "official" : "expected",
      stage_index:
        d.stageKey
          ? Math.max(
              0,
              bundle.stages.findIndex((s) => s.stageKey === d.stageKey)
            )
          : 0,
    }));

    setBlueprint((prev) => {
      if (!prev) {
        const name = bundle.examName || examName.trim() || "Exam Track";
        return {
          examName: name,
          objectiveStatement: `Master all stages and official cut-offs for ${name}.`,
          targetDate: bundle.targetDate,
          dailyMinutes: manualDailyMinutes,
          includeCurrentAffairs: manualIncludeCa,
          currentAffairsConfig: {
            window_start: manualIncludeCa
              ? anchorIsoNow.slice(0, 10)
              : null,
            window_end: manualIncludeCa ? bundle.targetDate : null,
            themes: manualIncludeCa
              ? ["Constitutional & Governance", "Economy", "Global Affairs"]
              : [],
            publications: manualIncludeCa ? ["The Hindu", "PIB"] : [],
            cadence: "daily",
          },
          stages:
            mappedStages.length > 0
              ? mappedStages
              : [createEmptyStage(name, 0)],
          milestones: mappedMilestones,
          extractedNotes: bundle.detectedNotes,
          sourceSummary: {
            sourceUrl: bundle.officialUrls[0] ?? null,
            extractedChars: bundle.detectedNotes.join(" ").length,
            parserMode: bundle.portalStatus === "grounded" ? "ai" : "deterministic",
          },
        };
      }

      const nextStages = prev.stages.map((existingSt, idx) => {
        const scoutSt =
          bundle.stages.find((s) => s.stageKey === existingSt.stage_key) ??
          bundle.stages[idx];
        if (!scoutSt) return existingSt;
        return {
          ...existingSt,
          stage_date: scoutSt.stageDate ?? bundle.targetDate ?? existingSt.stage_date,
          duration_minutes:
            scoutSt.durationMinutes ?? existingSt.duration_minutes,
          sections: existingSt.sections.map((sec, secIdx) => {
            if (
              isCatalogHydrated &&
              selectedCatalogEntry &&
              bundle.portalStatus !== "grounded"
            ) {
              return sec;
            }
            const scoutSec =
              scoutSt.sections.find((s) => s.sectionKey === sec.section_key) ??
              scoutSt.sections[secIdx];
            if (!scoutSec) return sec;
            const isSubjectiveOnly =
              sec.modalities.length > 0 &&
              sec.modalities.every(
                (m) =>
                  m === "written_short" ||
                  m === "written_essay" ||
                  m === "oral_interview_viva" ||
                  m === "speaking_recorded"
              );
            return {
              ...sec,
              question_count: scoutSec.questionCount ?? sec.question_count,
              marks_weight: scoutSec.marksWeight ?? sec.marks_weight,
              scoring_rules: isSubjectiveOnly
                ? sec.scoring_rules
                : {
                    ...sec.scoring_rules,
                    correct_marks: scoutSec.correctMarks,
                    wrong_penalty: scoutSec.wrongPenalty,
                    blank_penalty: scoutSec.blankPenalty,
                  },
            };
          }),
        };
      });

      const mergedMs = [...prev.milestones];
      for (const m of mappedMilestones) {
        const dup = mergedMs.some(
          (ex) =>
            ex.title.toLowerCase() === m.title.toLowerCase() &&
            ex.event_date === m.event_date
        );
        if (!dup) mergedMs.push(m);
      }

      return {
        ...prev,
        targetDate: bundle.targetDate || prev.targetDate,
        stages: nextStages,
        milestones: mergedMs,
        sourceSummary: {
          sourceUrl: bundle.officialUrls[0] ?? prev.sourceSummary?.sourceUrl ?? null,
          extractedChars: prev.sourceSummary?.extractedChars ?? 0,
          parserMode: bundle.portalStatus === "grounded" ? "ai" : "deterministic",
        },
      };
    });

    setScoutDatesMessage(
      `Applied scouted target date (${bundle.targetDate ?? "unchanged"}) & ${bundle.officialUrls.length} official ${bundle.officialUrls.length === 1 ? "URL" : "URLs"} to Wizard.`
    );
  }

  function mergeIntakeNodes(
    baseNodes: ExamCatalogNode[],
    results: MultimodalIntakeResult[]
  ): ExamCatalogNode[] {
    const byKey = new Map<string, ExamCatalogNode>();
    const titleToKey = new Map<string, string>();
    for (const n of baseNodes) {
      byKey.set(n.node_key, n);
      titleToKey.set(n.title.trim().toLowerCase(), n.node_key);
    }
    let nextOrder = baseNodes.reduce(
      (max, n) => Math.max(max, Number.isFinite(n.order_index) ? n.order_index : 0),
      0
    );
    for (const res of results) {
      for (const node of res.syllabusNodes) {
        const normTitle = node.title.trim().toLowerCase();
        if (!normTitle || titleToKey.has(normTitle) || byKey.has(node.node_key)) {
          continue;
        }
        nextOrder += 10;
        const cleanParent =
          node.parent_key && byKey.has(node.parent_key) ? node.parent_key : null;
        const added: ExamCatalogNode = {
          ...node,
          parent_key: cleanParent,
          order_index: nextOrder,
        };
        byKey.set(added.node_key, added);
        titleToKey.set(normTitle, added.node_key);
      }
    }
    const boosts = results.flatMap((r) => r.topicWeightBoosts ?? []);
    return applyPastPaperWeightBoosts(Array.from(byKey.values()), boosts);
  }

  function handleIntakeParsed(result: MultimodalIntakeResult) {
    const nextResults = [...intakeResults, result];
    setIntakeResults(nextResults);

    const baseNodes = selectedCatalogEntry?.nodes ?? customNodesDraft;
    const mergedNodes = mergeIntakeNodes(baseNodes, nextResults);
    setCustomNodesDraft(mergedNodes);

    const incomingDates = [
      ...result.milestones.map((m) => ({
        title: m.title,
        event_date: m.eventDate,
        date_end: null,
        badge_type: m.badgeType as MilestoneBadgeType,
        stage_index: 0,
      })),
      ...result.detectedDates.map((d) => ({
        title: d.label,
        event_date: d.date,
        date_end: null,
        badge_type: (d.verified ? "official" : "expected") as MilestoneBadgeType,
        stage_index: 0,
      })),
    ];

    const firstDate = incomingDates[0]?.event_date ?? null;
    if (firstDate && !manualTargetDate) {
      setManualTargetDate(firstDate);
    }

    setBlueprint((prev) => {
      if (!prev) {
        const name = examName.trim() || selectedCatalogEntry?.name || "Custom Study Track";
        const target = manualTargetDate || firstDate || anchorIsoNow.slice(0, 10);
        return {
          examName: name,
          objectiveStatement: `Complete uploaded syllabus units and milestones for ${name}.`,
          targetDate: target,
          dailyMinutes: manualDailyMinutes,
          includeCurrentAffairs: manualIncludeCa,
          currentAffairsConfig: {
            window_start: manualIncludeCa ? anchorIsoNow.slice(0, 10) : null,
            window_end: manualIncludeCa ? target : null,
            themes: [],
            publications: [],
            cadence: "daily",
          },
          stages: [createEmptyStage(name, 0)],
          milestones: incomingDates,
          extractedNotes: [result.summary],
        };
      }

      const mergedMs = [...prev.milestones];
      for (const m of incomingDates) {
        if (
          !mergedMs.some(
            (ex) =>
              ex.title.toLowerCase() === m.title.toLowerCase() &&
              ex.event_date === m.event_date
          )
        ) {
          mergedMs.push(m);
        }
      }

      return {
        ...prev,
        targetDate: prev.targetDate || firstDate,
        milestones: mergedMs,
        extractedNotes: [...prev.extractedNotes, result.summary],
      };
    });
  }

  function handleRemoveIntakeResult(index: number) {
    const nextResults = intakeResults.filter((_, idx) => idx !== index);
    setIntakeResults(nextResults);
    const baseNodes = selectedCatalogEntry?.nodes ?? [];
    setCustomNodesDraft(mergeIntakeNodes(baseNodes, nextResults));
  }

  const allTopicBoosts = useMemo<TopicWeightBoost[]>(
    () => intakeResults.flatMap((r) => r.topicWeightBoosts ?? []),
    [intakeResults]
  );

  const prioritizedNodes = useMemo(
    () =>
      applyPastPaperWeightBoosts(
        customNodesDraft.length > 0
          ? customNodesDraft
          : selectedCatalogEntry?.nodes ?? [],
        allTopicBoosts
      ),
    [customNodesDraft, selectedCatalogEntry?.nodes, allTopicBoosts]
  );

  const step4RetentionPlan = useMemo<RetentionBlueprintPlan>(
    () =>
      buildHorizonRetentionPlan({
        anchorIsoNow,
        timezone: resolveEffectiveTimezone(clockPrefs.timezone),
        targetDate: blueprint?.targetDate ?? (manualTargetDate || null),
        stages: (blueprint?.stages ?? []).map((st) => ({
          title: st.title,
          stageDate: st.stage_date,
          stageKind: st.stage_kind,
        })),
        milestones: (blueprint?.milestones ?? []).map((m) => ({
          title: m.title,
          eventDate: m.event_date,
        })),
        nodes: prioritizedNodes.map((n) => ({
          title: n.title,
          weight: n.weight,
          nodeKey: n.node_key,
        })),
        topicWeightBoosts: allTopicBoosts,
        category: selectedCatalogEntry?.category,
        catalogSlug: selectedCatalogSlug,
      }),
    [
      anchorIsoNow,
      clockPrefs.timezone,
      blueprint?.targetDate,
      blueprint?.stages,
      blueprint?.milestones,
      manualTargetDate,
      prioritizedNodes,
      allTopicBoosts,
      selectedCatalogEntry?.category,
      selectedCatalogSlug,
    ]
  );

  const wizardExtractionDiagnostics = useMemo<ScoutExtractionDiagnostic[]>(() => {
    const out: ScoutExtractionDiagnostic[] = [
      ...(scoutBundle?.extractionDiagnostics ?? []),
    ];
    for (const res of intakeResults) {
      const targetUrl =
        res.sourceUrl ||
        res.fileName ||
        `intake://${res.intakeKind}/${res.sourceType}`;
      if (!out.some((d) => d.url === targetUrl)) {
        out.push({
          url: targetUrl,
          kind:
            res.sourceType === "pdf"
              ? "pdf"
              : res.sourceType === "url"
                ? "html"
                : "text",
          charCount: res.summary.length,
          ocrUsed: res.sourceType === "image",
          ocrModel: res.modelUsed === "gemini-helium" ? "gemini-helium" : null,
          warning: res.warnings[0] ?? null,
        });
      }
    }
    return out;
  }, [scoutBundle?.extractionDiagnostics, intakeResults]);

  const wizardAuditInput = useMemo<WizardAuditInput>(() => {
    const urls = sourceUrl
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const themes = themesText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const publications = publicationsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      activeStep: step,
      selectedCatalogSlug,
      catalogBaseline: selectedCatalogEntry,
      examName: blueprint?.examName ?? examName,
      objectiveStatement: blueprint?.objectiveStatement ?? "",
      targetDate: blueprint?.targetDate ?? (manualTargetDate || null),
      dailyMins: blueprint?.dailyMinutes ?? manualDailyMinutes,
      urls,
      pastedTextLength: brochureText.trim().length,
      selectedFileName: selectedFile?.name ?? null,
      includeCurrentAffairs: blueprint?.includeCurrentAffairs ?? manualIncludeCa,
      currentAffairsConfig: blueprint
        ? {
            ...blueprint.currentAffairsConfig,
            themes,
            publications,
          }
        : undefined,
      stages: blueprint?.stages ?? [],
      milestones: blueprint?.milestones ?? [],
      extractedNotes: blueprint?.extractedNotes ?? [],
      retentionPlan: blueprint ? step4RetentionPlan : null,
      prioritizedNodes,
      topicWeightBoostsCount: allTopicBoosts.length,
      scoutBundle,
      intakeUploads: intakeResults,
      extractionDiagnostics: wizardExtractionDiagnostics,
      existingSubjects: subjectsList.map((s) => ({ id: s.id, title: s.title })),
    };
  }, [
    step,
    selectedCatalogSlug,
    selectedCatalogEntry,
    blueprint,
    examName,
    manualTargetDate,
    manualDailyMinutes,
    sourceUrl,
    brochureText,
    selectedFile?.name,
    manualIncludeCa,
    themesText,
    publicationsText,
    step4RetentionPlan,
    prioritizedNodes,
    allTopicBoosts.length,
    scoutBundle,
    intakeResults,
    wizardExtractionDiagnostics,
    subjectsList,
  ]);

  async function handleDraftBlueprint(useAi = true) {
    if (isCatalogHydrated && selectedCatalogEntry && blueprint) {
      const totalSections = blueprint.stages.reduce(
        (sum, st) => sum + st.sections.length,
        0
      );
      setDraftNote(
        `Preserved verified "${selectedCatalogEntry.name}" catalog blueprint (${blueprint.stages.length} ${blueprint.stages.length === 1 ? "stage" : "stages"}, ${totalSections} verified ${totalSections === 1 ? "section" : "sections"}, ${prioritizedNodes.length} syllabus ${prioritizedNodes.length === 1 ? "node" : "nodes"}).`
      );
      setStep(2);
      return;
    }

    if (
      selectedCatalogEntry &&
      blueprint &&
      !useAi &&
      !selectedFile &&
      !brochureText.trim()
    ) {
      // Preserve verified catalog multi-stage & marking structure while respecting manual overrides
      const baseBp = buildBlueprintFromCatalogEntry(selectedCatalogEntry);
      if (showManualOverrides) {
        baseBp.includeCurrentAffairs = manualIncludeCa;
      }
      if (manualTargetDate) {
        baseBp.targetDate = manualTargetDate;
      }
      baseBp.dailyMinutes = manualDailyMinutes;
      applyBlueprint(baseBp);
      setDraftNote(
        `Prepared catalog blueprint for "${selectedCatalogEntry.name}" (${baseBp.stages.length} ${baseBp.stages.length === 1 ? "stage" : "stages"}, ${selectedCatalogEntry.nodes.length} syllabus ${selectedCatalogEntry.nodes.length === 1 ? "node" : "nodes"}).`
      );
      setStep(2);
      return;
    }

    if (
      !examName.trim() &&
      !sourceUrl.trim() &&
      !brochureText.trim() &&
      !selectedFile &&
      !showManualOverrides
    ) {
      setError(
        "Enter an exam/goal name, official URL, brochure text/PDF, or open manual settings."
      );
      return;
    }

    setDrafting(true);
    setError(null);
    setDraftNote(null);

    try {
      const manualConfig = {
        ...(showManualOverrides
          ? {
              stageCount: manualStageCount,
              timerMode: manualTimerMode,
              includeCurrentAffairs: manualIncludeCa,
              defaultScoring: {
                correct_marks: manualCorrectMarks,
                wrong_penalty: manualWrongPenalty,
                blank_penalty: 0,
              },
            }
          : {}),
        ...(manualTargetDate ? { targetDate: manualTargetDate } : {}),
        dailyMinutes: manualDailyMinutes,
      };

      let res: Response;
      if (selectedFile) {
        const fd = new FormData();
        fd.set("examName", examName.trim());
        fd.set("sourceUrl", sourceUrl.trim());
        fd.set("brochureText", brochureText.trim());
        fd.set("manualConfig", JSON.stringify(manualConfig));
        fd.set("useAi", useAi ? "true" : "false");
        fd.set("file", selectedFile);
        res = await fetch("/api/tracks/exam-blueprint", {
          method: "POST",
          body: fd,
        });
      } else {
        res = await fetch("/api/tracks/exam-blueprint", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            examName: examName.trim(),
            sourceUrl: sourceUrl.trim(),
            brochureText: brochureText.trim(),
            manualConfig,
            useAi,
          }),
        });
      }

      const data = (await res.json()) as {
        blueprint?: WizardBlueprint;
        usedAi?: boolean;
        error?: string;
      };
      if (!res.ok || !data.blueprint) {
        throw new Error(data.error || "Failed to synthesize exam blueprint.");
      }

      applyBlueprint(data.blueprint);
      const firstNotice = data.blueprint.extractedNotes?.[0];
      const baseNote = data.usedAi
        ? "Synthesized adaptive blueprint with AI — customize any stage, scoring formula, or subject below."
        : "Generated editable deterministic blueprint — customize any stage, scoring formula, or subject below.";
      setDraftNote(
        firstNotice && /scanned|url fetch|ocr|first 5/i.test(firstNotice)
          ? `${baseNote} (${firstNotice})`
          : baseNote
      );
      setStep(2);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to draft blueprint."
      );
    } finally {
      setDrafting(false);
    }
  }

  function handleStartBlankManual() {
    setError(null);
    setSelectedCatalogSlug(null);
    setSelectedCatalogEntry(null);
    setIsCatalogHydrated(false);
    setCustomNodesDraft([]);
    setCustomEdgesDraft([]);
    const name = examName.trim() || "Custom Exam Track";
    const today = new Date().toISOString().slice(0, 10);
    const target = manualTargetDate || today;
    const stages = Array.from(
      { length: Math.max(1, Math.min(6, manualStageCount)) },
      (_, idx) => ({
        ...createEmptyStage(name, idx),
        timer_mode: manualTimerMode,
      })
    );
    applyBlueprint({
      examName: name,
      objectiveStatement: `Complete all stages and reach verified mastery for ${name}.`,
      targetDate: target,
      dailyMinutes: manualDailyMinutes,
      includeCurrentAffairs: manualIncludeCa,
      currentAffairsConfig: {
        window_start: manualIncludeCa ? today : null,
        window_end: manualIncludeCa ? target : null,
        themes: manualIncludeCa
          ? ["Policy & Governance", "Economy", "Science & Tech"]
          : [],
        publications: manualIncludeCa ? ["Primary Daily"] : [],
        cadence: "daily",
      },
      stages,
      milestones: [
        {
          title: `${name} Target Assessment`,
          event_date: target,
          date_end: null,
          badge_type: "expected",
          stage_index: 0,
        },
      ],
      extractedNotes: ["Created from clean manual primitive builder."],
    });
    setStep(2);
  }

  function updateStage(
    stageIdx: number,
    updater: (s: WizardStageDraft) => WizardStageDraft
  ) {
    setBlueprint((prev) => {
      if (!prev) return prev;
      const stages = prev.stages.map((st, idx) =>
        idx === stageIdx ? updater(st) : st
      );
      return { ...prev, stages };
    });
  }

  function moveStage(stageIdx: number, dir: -1 | 1) {
    setBlueprint((prev) => {
      if (!prev) return prev;
      const target = stageIdx + dir;
      if (target < 0 || target >= prev.stages.length) return prev;
      const stages = [...prev.stages];
      const [moved] = stages.splice(stageIdx, 1);
      stages.splice(target, 0, moved);
      return { ...prev, stages };
    });
  }

  function updateSection(
    stageIdx: number,
    secIdx: number,
    updater: (sec: WizardSectionDraft) => WizardSectionDraft
  ) {
    updateStage(stageIdx, (st) => ({
      ...st,
      sections: st.sections.map((sec, idx) =>
        idx === secIdx ? updater(sec) : sec
      ),
    }));
  }

  async function handleLaunchTrack() {
    if (!blueprint || launchingRef.current) return;
    if (!blueprint.examName.trim()) {
      setError("Exam track title is required.");
      revealLaunchError();
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setError(
        "You appear to be offline. Reconnect to the internet and try launching your exam track again."
      );
      revealLaunchError();
      return;
    }

    clearLaunchStageTimers();
    launchingRef.current = true;
    setLaunching(true);
    setLaunchStage("creating_track");
    setLaunchSlow(false);
    setError(null);

    const controller = new AbortController();
    launchAbortRef.current = controller;
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 45_000);
    const seedStageTimerId = window.setTimeout(() => {
      if (
        mountedRef.current &&
        launchAbortRef.current === controller &&
        !controller.signal.aborted
      ) {
        setLaunchStage("seeding_subjects");
      }
    }, 1_600);
    const slowNoticeTimerId = window.setTimeout(() => {
      if (
        mountedRef.current &&
        launchAbortRef.current === controller &&
        !controller.signal.aborted
      ) {
        setLaunchSlow(true);
      }
    }, 12_000);
    launchStageTimersRef.current = [seedStageTimerId, slowNoticeTimerId];

    try {
      const themes = themesText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const publications = publicationsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const officialUrls = sourceUrl
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const payload = {
        track_type: "exam" as const,
        title: blueprint.examName.trim(),
        objective_statement: blueprint.objectiveStatement.trim(),
        target_date: blueprint.targetDate || null,
        daily_minutes: blueprint.dailyMinutes,
        catalogSlug: selectedCatalogSlug || undefined,
        catalogEntry: selectedCatalogEntry || undefined,
        customNodes: prioritizedNodes.length > 0 ? prioritizedNodes : undefined,
        customEdges: !selectedCatalogEntry && customEdgesDraft.length > 0 ? customEdgesDraft : undefined,
        intakeUploadIds: intakeResults
          .map((r) => r.intakeId)
          .filter((id): id is string => Boolean(id)),
        intakeResults,
        topicWeightBoosts: allTopicBoosts,
        pastPaperLinks: scoutBundle?.paperLinks ?? [],
        retentionPlan: step4RetentionPlan,
        config: {
          catalogSlug: selectedCatalogSlug,
          officialUrls,
          cutoffBaselines: selectedCatalogEntry?.cutoff_baselines ?? [],
          subjectiveTemplates: selectedCatalogEntry?.subjective_templates ?? [],
          includeCurrentAffairs: blueprint.includeCurrentAffairs,
          currentAffairs: {
            ...blueprint.currentAffairsConfig,
            themes,
            publications,
          },
          sourceSummary: blueprint.sourceSummary ?? null,
          retentionPlan: step4RetentionPlan,
          pastPaperLinks: scoutBundle?.paperLinks ?? [],
          topicWeightBoosts: allTopicBoosts,
        },
        stages: blueprint.stages.map((st, idx) => ({
          ...st,
          order_index: idx,
          sections: st.sections.map((sec, secIdx) => ({
            ...sec,
            order_index: secIdx,
          })),
        })),
        milestones: blueprint.milestones.map((m, idx) => ({
          ...m,
          order_index: idx,
        })),
      };

      const res = await fetch("/api/tracks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const rawText = await res.text();
      let data: { track?: GoalTrack; error?: string } = {};
      if (rawText.trim().startsWith("{")) {
        try {
          data = JSON.parse(rawText) as { track?: GoalTrack; error?: string };
        } catch {
          data = {};
        }
      }

      if (!res.ok || !data.track) {
        if (res.status === 413) {
          throw new Error(
            "Track setup payload is too large. Remove extra intake items and try again."
          );
        }
        throw new Error(
          data.error ||
            `Failed to create exam track (HTTP ${res.status}). Please try again.`
        );
      }

      const createdTrack = data.track;
      clearLaunchStageTimers();
      setLaunchSlow(false);
      setLaunchStage("opening_workspace");
      onClose();
      if (onCreated) {
        onCreated(createdTrack);
      } else {
        router.push(`/tracks/${createdTrack.id}`);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof Error && err.name === "AbortError") {
        if (timedOut) {
          setError(
            "Creating your exam track took too long and timed out. Check your connection and try again."
          );
          revealLaunchError();
        }
        return;
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setError(
          "Network connection lost before the track could be saved. Reconnect and try again."
        );
        revealLaunchError();
        return;
      }
      if (err instanceof TypeError && /failed to fetch/i.test(err.message)) {
        setError(
          "Could not reach the server to save your exam track. Please check your connection and try again."
        );
        revealLaunchError();
        return;
      }
      setError(
        err instanceof Error ? err.message : "Failed to launch exam track."
      );
      revealLaunchError();
    } finally {
      window.clearTimeout(timeoutId);
      clearLaunchStageTimers();
      if (launchAbortRef.current === controller) {
        launchAbortRef.current = null;
      }
      launchingRef.current = false;
      if (mountedRef.current) {
        setLaunching(false);
        setLaunchStage("idle");
        setLaunchSlow(false);
      }
    }
  }

  const stepTitles: { num: 1 | 2 | 3 | 4; label: string }[] = [
    { num: 1, label: "Source & Draft" },
    { num: 2, label: "Stages & CA" },
    { num: 3, label: "Scoring & Subjects" },
    { num: 4, label: "Review & Launch" },
  ];

  const currentStage =
    blueprint && blueprint.stages[activeStageIdx]
      ? blueprint.stages[activeStageIdx]
      : blueprint?.stages[0] ?? null;
  const resolvedActiveStageIdx =
    blueprint && blueprint.stages[activeStageIdx] ? activeStageIdx : 0;

  return (
    <div className="space-y-4">
      <WizardBlueprintExporter input={wizardAuditInput} />

      {/* Stepper bar */}
      <nav aria-label="Exam wizard steps" className="grid grid-cols-4 gap-1.5">
        {stepTitles.map((s) => {
          const isCurrent = step === s.num;
          const isAccessible = s.num === 1 || blueprint !== null;
          return (
            <button
              key={s.num}
              type="button"
              disabled={!isAccessible}
              aria-current={isCurrent ? "step" : undefined}
              onClick={() => isAccessible && setStep(s.num)}
              className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium transition-none disabled:opacity-45 ${
                isCurrent
                  ? "border-[var(--accent)] bg-[#fff7ed] text-[#9a3412] ring-1 ring-[var(--accent)]/35"
                  : step > s.num
                    ? "border-teal-200 bg-teal-50/70 text-[#0f766e]"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
              }`}
            >
              <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[#e5dfd5] bg-white text-[10px] font-bold text-[#1c1917]">
                {s.num}
              </span>
              <span className="hidden truncate sm:inline">{s.label}</span>
            </button>
          );
        })}
      </nav>

      {draftNote && (
        <div
          role="status"
          className="rounded-lg border border-teal-200 bg-teal-50/80 px-3 py-2 text-xs text-[#0f766e]"
        >
          {draftNote}
        </div>
      )}

      {step !== 4 && error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {error}
        </div>
      )}

      {/* STEP 1 */}
      {step === 1 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5">
            <span className="text-[11px] font-semibold text-[#57534e]">
              Step 1 · Source, Dates &amp; Intake
              {isCatalogHydrated && selectedCatalogEntry
                ? ` · Verified Catalog Guard Active (${selectedCatalogEntry.name})`
                : ""}
            </span>
            <WizardSliceExportButtons
              slice={{ kind: "step", step: 1, input: wizardAuditInput }}
              compact
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={`${baseId}-exam-name`}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Exam / Certification Name
              </label>
              <ExamCatalogAutocomplete
                inputId={`${baseId}-exam-name`}
                value={examName}
                selectedSlug={selectedCatalogSlug}
                onChange={(val) => {
                  setExamName(val);
                  if (
                    selectedCatalogEntry &&
                    val.trim().toLowerCase() !==
                      selectedCatalogEntry.name.toLowerCase()
                  ) {
                    setSelectedCatalogSlug(null);
                    setSelectedCatalogEntry(null);
                    setIsCatalogHydrated(false);
                  }
                }}
                onSelectCatalogEntry={applyCatalogEntry}
                placeholder="e.g., IAS, JEE, SAT, Bar"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor={`${baseId}-target-date`}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Target Date
                </label>
                <input
                  id={`${baseId}-target-date`}
                  type="date"
                  value={manualTargetDate}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setManualTargetDate(nextVal);
                    setBlueprint((prev) => {
                      if (!prev) return prev;
                      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextVal)) {
                        return { ...prev, targetDate: nextVal || null };
                      }
                      const anchorIso = anchorIsoNow.slice(0, 10);
                      const anchorMs = Date.parse(`${anchorIso}T00:00:00Z`);
                      const targetMs = Date.parse(`${nextVal}T00:00:00Z`);
                      const totalSpanDays = Math.max(
                        0,
                        Math.round((targetMs - anchorMs) / 86_400_000)
                      );
                      const stageCount = prev.stages.length;
                      const hasLaterAutoStage = prev.stages.some(
                        (s) => Boolean(s.stage_date && s.stage_date > nextVal)
                      );
                      const nextStages =
                        stageCount <= 1 || hasLaterAutoStage
                          ? prev.stages.map((st, sIdx) => {
                              if (stageCount <= 1) {
                                return { ...st, stage_date: nextVal };
                              }
                              const frac = (sIdx + 1) / stageCount;
                              const offset = Math.round(totalSpanDays * frac);
                              const scaledIso = new Date(
                                anchorMs + offset * 86_400_000
                              )
                                .toISOString()
                                .slice(0, 10);
                              return {
                                ...st,
                                stage_date:
                                  sIdx === stageCount - 1 ? nextVal : scaledIso,
                              };
                            })
                          : prev.stages;
                      const nextMilestones =
                        stageCount <= 1 || hasLaterAutoStage
                          ? prev.milestones.map((m) => {
                              if (
                                m.stage_index != null &&
                                nextStages[m.stage_index]?.stage_date
                              ) {
                                return {
                                  ...m,
                                  event_date:
                                    nextStages[m.stage_index].stage_date!,
                                };
                              }
                              if (
                                m.event_date > nextVal &&
                                !/deadline/i.test(m.title)
                              ) {
                                return { ...m, event_date: nextVal };
                              }
                              return m;
                            })
                          : prev.milestones;
                      return {
                        ...prev,
                        targetDate: nextVal,
                        stages: nextStages,
                        milestones: nextMilestones,
                      };
                    });
                  }}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor={`${baseId}-daily-mins`}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Daily Mins
                </label>
                <input
                  id={`${baseId}-daily-mins`}
                  type="number"
                  min={15}
                  max={720}
                  value={manualDailyMinutes}
                  onChange={(e) => {
                    const mins = Number(e.target.value) || 120;
                    setManualDailyMinutes(mins);
                    setBlueprint((prev) =>
                      prev ? { ...prev, dailyMinutes: mins } : prev
                    );
                  }}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor={`${baseId}-source-url`}
              className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]"
            >
              <Globe className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              Official Notification / Brochure URLs (Optional)
            </label>
            <textarea
              id={`${baseId}-source-url`}
              rows={2}
              aria-describedby={urlHintId}
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder={"https://example.org/exam-notification\nhttps://example.org/syllabus"}
              className="w-full resize-y rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[var(--muted-foreground)] focus:border-[var(--accent)] focus:outline-none"
            />
            <p id={urlHintId} className="mt-1 text-[11px] text-[#57534e]">
              Enter one or up to 5 public URLs (newline or comma separated) — safely extracted server-side to infer stages, timers, negative marking, and subjects.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={
                  scoutingDates ||
                  (!examName.trim() &&
                    !selectedCatalogEntry &&
                    !sourceUrl.trim() &&
                    !brochureText.trim())
                }
                onClick={() => void handleScoutLatestOfficialDates(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5] disabled:opacity-50"
              >
                {scoutingDates ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin [animation-duration:650ms] text-[#9a3412]" />
                ) : (
                  <Globe className="h-3.5 w-3.5 text-[#0f766e]" />
                )}
                Scout Latest Official Dates
              </button>
              {selectedCatalogEntry && (
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-semibold text-[#0f766e] transition-none hover:border-[var(--verified)] hover:bg-white"
                >
                  Customize {selectedCatalogEntry.stages.length} Catalog{" "}
                  {selectedCatalogEntry.stages.length === 1 ? "Stage" : "Stages"}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {scoutDatesMessage && (
              <p className="mt-1.5 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-[11px] text-[#57534e]">
                {scoutDatesMessage}
              </p>
            )}
            {(scoutBundle || scoutingDates || scoutError) && (
              <div className="mt-2.5">
                <ScoutPreviewCard
                  bundle={scoutBundle}
                  loading={scoutingDates}
                  error={scoutError}
                  onRefreshLive={() => void handleScoutLatestOfficialDates(true)}
                  onApplyAll={handleApplyScoutBundle}
                />
              </div>
            )}
          </div>

          {selectedCatalogEntry && (
            <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[#0f766e]">
                  Verified Catalog Entry · {selectedCatalogEntry.name}
                </div>
                <span className="rounded-full border border-teal-200 bg-white px-2 py-0.5 text-[10px] font-medium text-[#0f766e]">
                  {selectedCatalogEntry.country} · {selectedCatalogEntry.primary_portal_domain}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-[#57534e]">
                {selectedCatalogEntry.conducting_body} — {selectedCatalogEntry.stages.length}{" "}
                {selectedCatalogEntry.stages.length === 1 ? "stage" : "stages"},{" "}
                {selectedCatalogEntry.nodes.length} official syllabus/competency{" "}
                {selectedCatalogEntry.nodes.length === 1 ? "node" : "nodes"},{" "}
                {selectedCatalogEntry.edges.length}{" "}
                {selectedCatalogEntry.edges.length === 1 ? "edge" : "edges"} ready to hydrate.
              </p>
            </div>
          )}

          <div className="space-y-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={`${baseId}-brochure-text`}
                className="text-xs font-semibold text-[#1c1917]"
              >
                Brochure / Exam Pattern / Syllabus Text or File
              </label>

              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  id={`${baseId}-brochure-file`}
                  type="file"
                  accept=".pdf,.docx,.txt,.md,.markdown"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setSelectedFile(f);
                  }}
                  className="hidden"
                  tabIndex={-1}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                >
                  <FileUp className="h-3.5 w-3.5 text-[#9a3412]" />
                  {selectedFile ? selectedFile.name : "Upload PDF / DOCX / TXT"}
                </button>
                {selectedFile && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFile(null);
                      if (fileInputRef.current) fileInputRef.current.value = "";
                    }}
                    className="rounded-md px-2 py-1 text-xs text-[#57534e] hover:bg-rose-50 hover:text-rose-700"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>

            <textarea
              id={`${baseId}-brochure-text`}
              rows={4}
              value={brochureText}
              onChange={(e) => setBrochureText(e.target.value)}
              placeholder="Paste exam stages, section weights, negative marking rules, qualifying cutoffs, adaptive modules, oral viva, or current affairs notes..."
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[var(--muted-foreground)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <MultimodalIntakeDropzone
            examName={blueprint?.examName || examName}
            uploadedResults={intakeResults}
            onIntakeParsed={handleIntakeParsed}
            onRemoveResult={handleRemoveIntakeResult}
          />

          <div className="rounded-xl border border-[#e5dfd5] bg-white">
            <button
              type="button"
              aria-expanded={showManualOverrides}
              aria-controls={manualPanelId}
              onClick={() => setShowManualOverrides((v) => !v)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-[#1c1917] hover:bg-[#faf8f5]"
            >
              <span className="inline-flex items-center gap-2">
                <Sliders className="h-3.5 w-3.5 text-[#9a3412]" />
                Manual Pattern Overrides (Optional)
              </span>
              {showManualOverrides ? (
                <ChevronUp className="h-4 w-4 text-[#57534e]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#57534e]" />
              )}
            </button>
            {showManualOverrides && (
              <div
                id={manualPanelId}
                className="grid grid-cols-1 gap-3 border-t border-[#e5dfd5] p-3.5 sm:grid-cols-2"
              >
                <div>
                  <label
                    htmlFor={`${baseId}-manual-stages`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Number of Stages
                  </label>
                  <input
                    id={`${baseId}-manual-stages`}
                    type="number"
                    min={1}
                    max={6}
                    value={manualStageCount}
                    onChange={(e) =>
                      setManualStageCount(
                        Math.max(1, Math.min(6, Number(e.target.value) || 1))
                      )
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-manual-timer`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Default Timer Mode
                  </label>
                  <select
                    id={`${baseId}-manual-timer`}
                    value={manualTimerMode}
                    onChange={(e) =>
                      setManualTimerMode(e.target.value as TimerMode)
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                  >
                    {TIMER_MODES.map((tm) => (
                      <option key={tm.value} value={tm.value}>
                        {tm.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-manual-correct`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Correct Marks
                  </label>
                  <input
                    id={`${baseId}-manual-correct`}
                    type="number"
                    step="0.25"
                    value={manualCorrectMarks}
                    onChange={(e) =>
                      setManualCorrectMarks(Number(e.target.value) || 1)
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-manual-wrong`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Wrong Penalty
                  </label>
                  <input
                    id={`${baseId}-manual-wrong`}
                    type="number"
                    min={0}
                    step="0.05"
                    value={manualWrongPenalty}
                    onChange={(e) =>
                      setManualWrongPenalty(Math.max(0, Number(e.target.value) || 0))
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                  />
                </div>
                <div className="flex items-center gap-2 sm:col-span-2">
                  <input
                    id={`${baseId}-manual-ca`}
                    type="checkbox"
                    checked={manualIncludeCa}
                    onChange={(e) => setManualIncludeCa(e.target.checked)}
                    className="h-4 w-4 rounded border-[#d6cbbd] accent-[#9a3412]"
                  />
                  <label
                    htmlFor={`${baseId}-manual-ca`}
                    className="text-xs font-medium text-[#1c1917]"
                  >
                    Include temporal Current Affairs Calendar stream
                  </label>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={handleStartBlankManual}
              className="rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              Start Blank Manual Structure
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={drafting}
                onClick={() => handleDraftBlueprint(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs font-semibold text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
              >
                <Layers className="h-3.5 w-3.5 text-[#9a3412]" />
                Deterministic Draft
              </button>
              <button
                type="button"
                disabled={drafting}
                onClick={() => handleDraftBlueprint(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--foreground)] px-4 py-2 text-xs font-semibold text-[var(--background)] transition-none hover:opacity-90 disabled:opacity-50"
              >
                {drafting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin [animation-duration:650ms]" />
                ) : (
                  <Sparkles
                    className="h-3.5 w-3.5"
                    style={{ color: "light-dark(#fcd34d, #c2410c)" }}
                  />
                )}
                {isCatalogHydrated && selectedCatalogEntry
                  ? "Continue with Verified Catalog →"
                  : "Draft Blueprint"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2 */}
      {step === 2 && blueprint && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5">
            <span className="text-[11px] font-semibold text-[#57534e]">
              Step 2 · Stages, Gates, CA &amp; Milestones
            </span>
            <WizardSliceExportButtons
              slice={{
                kind: "step",
                step: 2,
                input: wizardAuditInput,
                stageIndex: resolvedActiveStageIdx,
              }}
              compact
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor={`${baseId}-bp-title`}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Track Title
              </label>
              <input
                id={`${baseId}-bp-title`}
                type="text"
                value={blueprint.examName}
                onChange={(e) =>
                  setBlueprint({ ...blueprint, examName: e.target.value })
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-sm text-[#1c1917]"
              />
            </div>
            <div>
              <label
                htmlFor={`${baseId}-bp-target`}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Target Date
              </label>
              <input
                id={`${baseId}-bp-target`}
                type="date"
                value={blueprint.targetDate || ""}
                onChange={(e) =>
                  setBlueprint({
                    ...blueprint,
                    targetDate: e.target.value || null,
                  })
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor={`${baseId}-bp-obj`}
              className="mb-1 block text-xs font-semibold text-[#1c1917]"
            >
              Concrete Goal Statement
            </label>
            <textarea
              id={`${baseId}-bp-obj`}
              rows={2}
              value={blueprint.objectiveStatement}
              onChange={(e) =>
                setBlueprint({
                  ...blueprint,
                  objectiveStatement: e.target.value,
                })
              }
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs text-[#1c1917]"
            />
          </div>

          {/* Stages Editor */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#78716c]">
                Stage Pipeline ({blueprint.stages.length})
              </h2>
              <button
                type="button"
                onClick={() =>
                  setBlueprint((prev) =>
                    prev
                      ? {
                          ...prev,
                          stages: [
                            ...prev.stages,
                            createEmptyStage(prev.examName, prev.stages.length),
                          ],
                        }
                      : prev
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
              >
                <Plus className="h-3 w-3" />
                Add Stage
              </button>
            </div>

            {blueprint.stages.map((st, sIdx) => {
              const gateOpen = expandedGateStage === sIdx;
              const gatePanelId = `${baseId}-gate-${sIdx}`;
              return (
                <div
                  key={`stage-${sIdx}`}
                  className="space-y-2.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#9a3412]">
                      Stage {sIdx + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={sIdx === 0}
                        onClick={() => moveStage(sIdx, -1)}
                        aria-label={`Move stage ${sIdx + 1} up`}
                        className="rounded p-1 text-[#57534e] hover:bg-white disabled:opacity-40"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={sIdx === blueprint.stages.length - 1}
                        onClick={() => moveStage(sIdx, 1)}
                        aria-label={`Move stage ${sIdx + 1} down`}
                        className="rounded p-1 text-[#57534e] hover:bg-white disabled:opacity-40"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      {blueprint.stages.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setBlueprint((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    stages: prev.stages.filter(
                                      (_, i) => i !== sIdx
                                    ),
                                  }
                                : prev
                            )
                          }
                          aria-label={`Remove stage ${sIdx + 1}`}
                          className="rounded p-1 text-[#57534e] hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`${baseId}-st-title-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Stage Title
                      </label>
                      <input
                        id={`${baseId}-st-title-${sIdx}`}
                        type="text"
                        value={st.title}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            title: e.target.value,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-st-kind-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Stage Kind
                      </label>
                      <select
                        id={`${baseId}-st-kind-${sIdx}`}
                        value={st.stage_kind}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            stage_kind: e.target.value as StageKind,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#1c1917]"
                      >
                        {STAGE_KINDS.map((k) => (
                          <option key={k.value} value={k.value}>
                            {k.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-st-timer-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Timer Mode
                      </label>
                      <select
                        id={`${baseId}-st-timer-${sIdx}`}
                        value={st.timer_mode}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            timer_mode: e.target.value as TimerMode,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#1c1917]"
                      >
                        {TIMER_MODES.map((tm) => (
                          <option key={tm.value} value={tm.value}>
                            {tm.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-st-date-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Stage Date
                      </label>
                      <input
                        id={`${baseId}-st-date-${sIdx}`}
                        type="date"
                        value={st.stage_date || ""}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            stage_date: e.target.value || null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#1c1917]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-st-dur-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Duration (min)
                      </label>
                      <input
                        id={`${baseId}-st-dur-${sIdx}`}
                        type="number"
                        min={5}
                        value={st.duration_minutes ?? ""}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            duration_minutes: e.target.value
                              ? Number(e.target.value)
                              : null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#1c1917]"
                      />
                    </div>
                    <div className="flex items-end sm:col-span-2">
                      <button
                        type="button"
                        aria-expanded={gateOpen}
                        aria-controls={gatePanelId}
                        onClick={() =>
                          setExpandedGateStage(gateOpen ? null : sIdx)
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                      >
                        {gateOpen ? "Hide Gate Rules" : "Configure Gate Rules"}
                        {gateOpen ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {gateOpen && (
                    <div
                      id={gatePanelId}
                      className="grid grid-cols-1 gap-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5 sm:grid-cols-4"
                    >
                      <div>
                        <label
                          htmlFor={`${baseId}-gate-qual-${sIdx}`}
                          className="mb-1 block text-[11px] text-[#57534e]"
                        >
                          Qualifying Min %
                        </label>
                        <input
                          id={`${baseId}-gate-qual-${sIdx}`}
                          type="number"
                          min={0}
                          max={100}
                          value={st.gate_rules.qualifying_min_percent ?? ""}
                          onChange={(e) =>
                            updateStage(sIdx, (cur) => ({
                              ...cur,
                              gate_rules: {
                                ...cur.gate_rules,
                                qualifying_min_percent: e.target.value
                                  ? Number(e.target.value)
                                  : null,
                              },
                            }))
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-gate-short-${sIdx}`}
                          className="mb-1 block text-[11px] text-[#57534e]"
                        >
                          Shortlist Ratio (x)
                        </label>
                        <input
                          id={`${baseId}-gate-short-${sIdx}`}
                          type="number"
                          step="0.5"
                          min={0}
                          value={st.gate_rules.shortlist_ratio ?? ""}
                          onChange={(e) =>
                            updateStage(sIdx, (cur) => ({
                              ...cur,
                              gate_rules: {
                                ...cur.gate_rules,
                                shortlist_ratio: e.target.value
                                  ? Number(e.target.value)
                                  : null,
                              },
                            }))
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-gate-ex-${sIdx}`}
                          className="mb-1 block text-[11px] text-[#57534e]"
                        >
                          Exemption Threshold
                        </label>
                        <input
                          id={`${baseId}-gate-ex-${sIdx}`}
                          type="number"
                          min={0}
                          value={st.gate_rules.exemption_threshold ?? ""}
                          onChange={(e) =>
                            updateStage(sIdx, (cur) => ({
                              ...cur,
                              gate_rules: {
                                ...cur.gate_rules,
                                exemption_threshold: e.target.value
                                  ? Number(e.target.value)
                                  : null,
                              },
                            }))
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div className="flex items-center gap-2 pt-4">
                        <input
                          id={`${baseId}-gate-merit-${sIdx}`}
                          type="checkbox"
                          checked={st.gate_rules.counts_toward_merit !== false}
                          onChange={(e) =>
                            updateStage(sIdx, (cur) => ({
                              ...cur,
                              gate_rules: {
                                ...cur.gate_rules,
                                counts_toward_merit: e.target.checked,
                              },
                            }))
                          }
                          className="h-4 w-4 accent-[#9a3412]"
                        />
                        <label
                          htmlFor={`${baseId}-gate-merit-${sIdx}`}
                          className="text-xs text-[#1c1917]"
                        >
                          Counts to Merit
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Current Affairs Stream Config */}
          <div className="space-y-2.5 rounded-xl border border-[#e5dfd5] bg-white p-3.5">
            <div className="flex items-center gap-2">
              <input
                id={`${baseId}-ca-toggle`}
                type="checkbox"
                aria-describedby={caHintId}
                checked={blueprint.includeCurrentAffairs}
                onChange={(e) =>
                  setBlueprint({
                    ...blueprint,
                    includeCurrentAffairs: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-[#d6cbbd] accent-[#0f766e]"
              />
              <label
                htmlFor={`${baseId}-ca-toggle`}
                className="text-xs font-semibold text-[#1c1917]"
              >
                Enable Temporal Current Affairs Calendar Stream
              </label>
            </div>
            <p id={caHintId} className="text-[11px] text-[#57534e]">
              Attaches a calendar-driven newspaper/digest Subject (`subject_mode: current_affairs`) with date-range testing and issue threads.
            </p>

            {blueprint.includeCurrentAffairs && (
              <div className="grid grid-cols-1 gap-2 border-t border-[#f3efe9] pt-2.5 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor={`${baseId}-ca-start`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Coverage Window Start
                  </label>
                  <input
                    id={`${baseId}-ca-start`}
                    type="date"
                    value={blueprint.currentAffairsConfig.window_start || ""}
                    onChange={(e) =>
                      setBlueprint({
                        ...blueprint,
                        currentAffairsConfig: {
                          ...blueprint.currentAffairsConfig,
                          window_start: e.target.value || null,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] px-2 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-ca-end`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Coverage Window End
                  </label>
                  <input
                    id={`${baseId}-ca-end`}
                    type="date"
                    value={blueprint.currentAffairsConfig.window_end || ""}
                    onChange={(e) =>
                      setBlueprint({
                        ...blueprint,
                        currentAffairsConfig: {
                          ...blueprint.currentAffairsConfig,
                          window_end: e.target.value || null,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] px-2 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-ca-cadence`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Digest Cadence
                  </label>
                  <select
                    id={`${baseId}-ca-cadence`}
                    value={blueprint.currentAffairsConfig.cadence}
                    onChange={(e) =>
                      setBlueprint({
                        ...blueprint,
                        currentAffairsConfig: {
                          ...blueprint.currentAffairsConfig,
                          cadence: e.target.value as
                            | "daily"
                            | "weekly"
                            | "monthly",
                        },
                      })
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] px-2 py-1.5 text-xs"
                  >
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label
                    htmlFor={`${baseId}-ca-themes`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Custom Themes (comma-separated)
                  </label>
                  <input
                    id={`${baseId}-ca-themes`}
                    type="text"
                    value={themesText}
                    onChange={(e) => setThemesText(e.target.value)}
                    placeholder="Policy, Economy, Science & Tech, Environment"
                    className="w-full rounded-lg border border-[#d6cbbd] px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-ca-pubs`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Publications (comma-separated)
                  </label>
                  <input
                    id={`${baseId}-ca-pubs`}
                    type="text"
                    value={publicationsText}
                    onChange={(e) => setPublicationsText(e.target.value)}
                    placeholder="Primary Daily, Digest"
                    className="w-full rounded-lg border border-[#d6cbbd] px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Timeline Milestones */}
          <div className="space-y-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#1c1917]">
              <Calendar className="h-3.5 w-3.5 text-[#9a3412]" />
              Timeline Milestones ({blueprint.milestones.length})
            </div>
            <div className="space-y-1.5">
              {blueprint.milestones.map((m, idx) => (
                <div
                  key={`ms-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-[#faf8f5] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[#9a3412]">
                      {m.badge_type}
                    </span>
                    <span className="font-medium text-[#1c1917]">
                      {m.title}
                    </span>
                    <span className="text-[#57534e]">{m.event_date}</span>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove milestone ${m.title}`}
                    onClick={() =>
                      setBlueprint({
                        ...blueprint,
                        milestones: blueprint.milestones.filter(
                          (_, i) => i !== idx
                        ),
                      })
                    }
                    className="rounded p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-4">
              <div className="sm:col-span-2">
                <label
                  htmlFor={`${baseId}-ms-title`}
                  className="sr-only"
                >
                  New milestone title
                </label>
                <input
                  id={`${baseId}-ms-title`}
                  type="text"
                  value={newMilestoneTitle}
                  onChange={(e) => setNewMilestoneTitle(e.target.value)}
                  placeholder="Milestone title (e.g., Form deadline)"
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor={`${baseId}-ms-date`} className="sr-only">
                  Milestone date
                </label>
                <input
                  id={`${baseId}-ms-date`}
                  type="date"
                  value={newMilestoneDate}
                  onChange={(e) => setNewMilestoneDate(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                />
              </div>
              <div className="flex gap-1.5">
                <select
                  aria-label="Milestone badge type"
                  value={newMilestoneBadge}
                  onChange={(e) =>
                    setNewMilestoneBadge(e.target.value as MilestoneBadgeType)
                  }
                  className="flex-1 rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                >
                  {MILESTONE_BADGES.map((b) => (
                    <option key={b.value} value={b.value}>
                      {b.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    if (!newMilestoneTitle.trim() || !newMilestoneDate) return;
                    setBlueprint({
                      ...blueprint,
                      milestones: [
                        ...blueprint.milestones,
                        {
                          title: newMilestoneTitle.trim(),
                          event_date: newMilestoneDate,
                          date_end: null,
                          badge_type: newMilestoneBadge,
                          stage_index: null,
                        },
                      ],
                    });
                    setNewMilestoneTitle("");
                    setNewMilestoneDate("");
                  }}
                  className="rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-between border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--foreground)] px-4 py-2 text-xs font-semibold text-[var(--background)] transition-none hover:opacity-90"
            >
              Sections &amp; Scoring
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 3 */}
      {step === 3 && blueprint && currentStage && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {blueprint.stages.map((st, idx) => (
                <button
                  key={`tab-st-${idx}`}
                  type="button"
                  aria-pressed={resolvedActiveStageIdx === idx}
                  onClick={() => setActiveStageIdx(idx)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-none ${
                    resolvedActiveStageIdx === idx
                      ? "border-[var(--accent)] bg-[#fff7ed] text-[#9a3412]"
                      : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917]"
                  }`}
                >
                  {idx + 1}. {st.title} ({st.sections.length})
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <WizardSliceExportButtons
                slice={{
                  kind: "step",
                  step: 3,
                  input: wizardAuditInput,
                  stageIndex: resolvedActiveStageIdx,
                }}
                compact
              />
              <button
                type="button"
                onClick={() =>
                  updateStage(resolvedActiveStageIdx, (st) => ({
                    ...st,
                    sections: [
                      ...st.sections,
                      createEmptySection(blueprint.examName, st.sections.length),
                    ],
                  }))
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
              >
                <Plus className="h-3 w-3" />
                Add Section
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {currentStage.sections.map((sec, secIdx) => {
              const sr = sec.scoring_rules;
              const map = sec.subject_mapping;
              return (
                <div
                  key={`sec-${resolvedActiveStageIdx}-${secIdx}`}
                  className="space-y-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#1c1917]">
                      Section {secIdx + 1}: {sec.title}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <WizardSliceExportButtons
                        slice={{
                          kind: "section",
                          stageIndex: resolvedActiveStageIdx,
                          sectionIndex: secIdx,
                          stage: currentStage,
                          section: sec,
                          examName: blueprint.examName,
                          catalogSlug: selectedCatalogSlug,
                          input: wizardAuditInput,
                        }}
                        compact
                      />
                      {currentStage.sections.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Remove section ${sec.title}`}
                          onClick={() =>
                            updateStage(resolvedActiveStageIdx, (st) => ({
                              ...st,
                              sections: st.sections.filter((_, i) => i !== secIdx),
                            }))
                          }
                          className="rounded p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`${baseId}-sec-t-${secIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Section Title
                      </label>
                      <input
                        id={`${baseId}-sec-t-${secIdx}`}
                        type="text"
                        value={sec.title}
                        onChange={(e) =>
                          updateSection(resolvedActiveStageIdx, secIdx, (c) => ({
                            ...c,
                            title: e.target.value,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-sec-q-${secIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Questions
                      </label>
                      <input
                        id={`${baseId}-sec-q-${secIdx}`}
                        type="number"
                        min={1}
                        value={sec.question_count ?? ""}
                        onChange={(e) =>
                          updateSection(resolvedActiveStageIdx, secIdx, (c) => ({
                            ...c,
                            question_count: e.target.value
                              ? Number(e.target.value)
                              : null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-sec-w-${secIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Max Marks / Weight
                      </label>
                      <input
                        id={`${baseId}-sec-w-${secIdx}`}
                        type="number"
                        step="0.5"
                        value={sec.marks_weight ?? ""}
                        onChange={(e) =>
                          updateSection(resolvedActiveStageIdx, secIdx, (c) => ({
                            ...c,
                            marks_weight: e.target.value
                              ? Number(e.target.value)
                              : null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                      />
                    </div>
                  </div>

                  {/* 10 Modalities */}
                  <fieldset className="space-y-1.5">
                    <legend className="text-[11px] font-semibold text-[#57534e]">
                      Question Modalities
                    </legend>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {MODALITIES.map((mod) => {
                        const checked = sec.modalities.includes(mod.value);
                        const modId = `${baseId}-mod-${secIdx}-${mod.value}`;
                        return (
                          <div
                            key={mod.value}
                            className="flex items-center gap-1.5 rounded border border-[#e5dfd5] bg-white px-2 py-1"
                          >
                            <input
                              id={modId}
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...sec.modalities, mod.value]
                                  : sec.modalities.filter(
                                      (m) => m !== mod.value
                                    );
                                updateSection(
                                  resolvedActiveStageIdx,
                                  secIdx,
                                  (c) => ({
                                    ...c,
                                    modalities:
                                      next.length > 0 ? next : ["mcq_single"],
                                  })
                                );
                              }}
                              className="h-3.5 w-3.5 accent-[#9a3412]"
                            />
                            <label
                              htmlFor={modId}
                              className="text-[11px] text-[#1c1917]"
                            >
                              {mod.label}
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </fieldset>

                  {/* Algebraic Scoring Formula */}
                  <div className="space-y-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5">
                    <div className="text-[11px] font-semibold text-[#9a3412]">
                      Algebraic Scoring &amp; Gate Rules
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-cor-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Correct Marks (+)
                        </label>
                        <input
                          id={`${baseId}-sc-cor-${secIdx}`}
                          type="number"
                          step="0.25"
                          value={sr.correct_marks}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  correct_marks: Number(e.target.value) || 0,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-wrg-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Wrong Penalty (-)
                        </label>
                        <input
                          id={`${baseId}-sc-wrg-${secIdx}`}
                          type="number"
                          min={0}
                          step="0.05"
                          value={sr.wrong_penalty}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  wrong_penalty: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-blk-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Blank Penalty (-)
                        </label>
                        <input
                          id={`${baseId}-sc-blk-${secIdx}`}
                          type="number"
                          min={0}
                          step="0.05"
                          value={sr.blank_penalty}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  blank_penalty: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-part-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Partial Credit Rule
                        </label>
                        <select
                          id={`${baseId}-sc-part-${secIdx}`}
                          value={sr.partial_credit_rule || "all_or_nothing"}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  partial_credit_rule: e.target
                                    .value as PartialCreditRule,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-1.5 py-1 text-xs"
                        >
                          {PARTIAL_CREDIT_RULES.map((p) => (
                            <option key={p.value} value={p.value}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-scale-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Scale Transform
                        </label>
                        <select
                          id={`${baseId}-sc-scale-${secIdx}`}
                          value={sr.scale_transform || "raw"}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  scale_transform: e.target
                                    .value as ScaleTransform,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-1.5 py-1 text-xs"
                        >
                          {SCALE_TRANSFORMS.map((st) => (
                            <option key={st.value} value={st.value}>
                              {st.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-cut-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Sectional Cutoff
                        </label>
                        <input
                          id={`${baseId}-sc-cut-${secIdx}`}
                          type="number"
                          step="0.5"
                          value={sr.sectional_cutoff ?? ""}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  sectional_cutoff: e.target.value
                                    ? Number(e.target.value)
                                    : null,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-ex-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Exemption Threshold
                        </label>
                        <input
                          id={`${baseId}-sc-ex-${secIdx}`}
                          type="number"
                          step="0.5"
                          value={sr.exemption_threshold ?? ""}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  exemption_threshold: e.target.value
                                    ? Number(e.target.value)
                                    : null,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div className="flex flex-col justify-center gap-1 pt-2">
                        <div className="flex items-center gap-1.5">
                          <input
                            id={`${baseId}-sc-qual-${secIdx}`}
                            type="checkbox"
                            checked={Boolean(sr.is_qualifying_only)}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  scoring_rules: {
                                    ...c.scoring_rules,
                                    is_qualifying_only: e.target.checked,
                                  },
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[#9a3412]"
                          />
                          <label
                            htmlFor={`${baseId}-sc-qual-${secIdx}`}
                            className="text-[11px] text-[#1c1917]"
                          >
                            Qualifying Only
                          </label>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            id={`${baseId}-sc-exempt-${secIdx}`}
                            type="checkbox"
                            checked={sec.is_exempt}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  is_exempt: e.target.checked,
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[#0f766e]"
                          />
                          <label
                            htmlFor={`${baseId}-sc-exempt-${secIdx}`}
                            className="text-[11px] text-[#1c1917]"
                          >
                            Pre-Exempt
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Subject Mapping */}
                  <div className="space-y-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[#0f766e]">
                        Subject Workspace Mapping
                      </span>
                      <div className="flex items-center gap-1.5">
                        {(["create", "link", "none"] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            aria-pressed={map.mode === m}
                            onClick={() =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    mode: m,
                                    existing_subject_id:
                                      m === "link"
                                        ? c.subject_mapping.existing_subject_id ||
                                          subjectsList[0]?.id ||
                                          null
                                        : null,
                                  },
                                })
                              )
                            }
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize transition-none ${
                              map.mode === m
                                ? "border-[var(--verified)] bg-teal-50 text-[#0f766e]"
                                : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                            }`}
                          >
                            {m === "create"
                              ? "Create New"
                              : m === "link"
                                ? "Link Existing"
                                : "None"}
                          </button>
                        ))}
                      </div>
                    </div>

                    {map.mode === "create" && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor={`${baseId}-sub-title-${secIdx}`}
                            className="mb-0.5 block text-[10px] text-[#57534e]"
                          >
                            New Subject Title
                          </label>
                          <input
                            id={`${baseId}-sub-title-${secIdx}`}
                            type="text"
                            value={map.new_subject_title}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    new_subject_title: e.target.value,
                                  },
                                })
                              )
                            }
                            className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`${baseId}-sub-dom-${secIdx}`}
                            className="mb-0.5 block text-[10px] text-[#57534e]"
                          >
                            Domain Lens
                          </label>
                          <select
                            id={`${baseId}-sub-dom-${secIdx}`}
                            value={map.domain_category}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    domain_category: e.target
                                      .value as DomainCategory,
                                  },
                                })
                              )
                            }
                            className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                          >
                            {STUDY_DOMAINS.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="flex items-center gap-2 sm:col-span-2">
                          <input
                            id={`${baseId}-sub-ca-${secIdx}`}
                            type="checkbox"
                            checked={map.is_current_affairs}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    is_current_affairs: e.target.checked,
                                  },
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[#0f766e]"
                          />
                          <label
                            htmlFor={`${baseId}-sub-ca-${secIdx}`}
                            className="text-[11px] font-medium text-[#1c1917]"
                          >
                            Current Affairs Calendar Stream (subject_mode: current_affairs)
                          </label>
                        </div>
                      </div>
                    )}

                    {map.mode === "link" && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${baseId}-sub-exist-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Choose Existing Subject
                        </label>
                        <select
                          id={`${baseId}-sub-exist-${secIdx}`}
                          value={map.existing_subject_id || ""}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                subject_mapping: {
                                  ...c.subject_mapping,
                                  existing_subject_id: e.target.value || null,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        >
                          <option value="">-- Select a Subject --</option>
                          {subjectsList.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.title} ({s.domain_category})
                              {s.subject_mode === "current_affairs"
                                ? " · Current Affairs"
                                : ""}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-2">
                          <input
                            id={`${baseId}-sub-link-ca-${secIdx}`}
                            type="checkbox"
                            checked={map.is_current_affairs}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    is_current_affairs: e.target.checked,
                                  },
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[#0f766e]"
                          />
                          <label
                            htmlFor={`${baseId}-sub-link-ca-${secIdx}`}
                            className="text-[11px] text-[#1c1917]"
                          >
                            Mark linked subject as Current Affairs Calendar stream
                          </label>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-between border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <button
              type="button"
              onClick={() => setStep(4)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--foreground)] px-4 py-2 text-xs font-semibold text-[var(--background)] transition-none hover:opacity-90"
            >
              Review &amp; Launch
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 4 */}
      {step === 4 && blueprint && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5">
            <span className="text-[11px] font-semibold text-[#57534e]">
              Step 4 · Review &amp; Launch Readiness Audit
            </span>
            <WizardSliceExportButtons
              slice={{
                kind: "step",
                step: 4,
                input: wizardAuditInput,
                stageIndex: resolvedActiveStageIdx,
              }}
              compact
            />
          </div>

          <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="font-serif text-lg font-semibold text-[#1c1917]">
                  {blueprint.examName}
                </h2>
                <p className="mt-0.5 text-xs text-[#57534e]">
                  {blueprint.objectiveStatement}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                <span className="rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 font-medium text-[#1c1917]">
                  {blueprint.dailyMinutes} min/day
                </span>
                {blueprint.includeCurrentAffairs && (
                  <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 font-semibold text-[#0f766e]">
                    Current Affairs Calendar Enabled
                  </span>
                )}
                {selectedCatalogEntry && (
                  <span className="rounded-full border border-amber-200 bg-[#fff7ed] px-2.5 py-0.5 font-semibold text-[#9a3412]">
                    {selectedCatalogEntry.nodes.length} Official Syllabus{" "}
                    {selectedCatalogEntry.nodes.length === 1 ? "Node" : "Nodes"}
                  </span>
                )}
              </div>
            </div>
          </div>

          <ExamTimelineStrip
            stages={blueprint.stages}
            milestones={blueprint.milestones.map((m) => ({
              ...m,
              is_completed: false,
            }))}
            targetDate={blueprint.targetDate}
          />

          <RetentionBlueprintPreview
            plan={step4RetentionPlan}
            prioritizedTopics={prioritizedNodes.slice(0, 8).map((n) => ({
              title: n.title,
              weight: n.weight,
            }))}
          />

          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#78716c]">
              Sections, Scoring &amp; Linked Workspaces
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {blueprint.stages.flatMap((st, sIdx) =>
                st.sections.map((sec, secIdx) => (
                  <div
                    key={`rev-${sIdx}-${secIdx}`}
                    className="rounded-xl border border-[#e5dfd5] bg-white p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[10px] font-medium text-[#78716c]">
                          {st.title}
                        </div>
                        <div className="font-semibold text-[#1c1917]">
                          {sec.title}
                        </div>
                      </div>
                      <span className="rounded bg-[#fff7ed] px-1.5 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                        +{sec.scoring_rules.correct_marks} / -
                        {sec.scoring_rules.wrong_penalty}
                        {sec.scoring_rules.blank_penalty > 0
                          ? ` / -${sec.scoring_rules.blank_penalty} blank`
                          : ""}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-[#57534e]">
                      <span>{sec.modalities.join(", ")}</span>
                      <span>·</span>
                      <span>{sec.scoring_rules.scale_transform || "raw"}</span>
                      {sec.scoring_rules.is_qualifying_only && (
                        <span className="font-semibold text-[#0f766e]">
                          · Qualifying
                        </span>
                      )}
                      {sec.is_exempt && (
                        <span className="font-semibold text-[#0f766e]">
                          · Exempt
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1 text-[11px] text-[#0f766e]">
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      {sec.subject_mapping.mode === "create"
                        ? `New Subject: ${sec.subject_mapping.new_subject_title}${sec.subject_mapping.is_current_affairs ? " (CA Stream)" : ""}`
                        : sec.subject_mapping.mode === "link"
                          ? `Link Existing Subject`
                          : "No subject workspace linked"}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-3 border-t border-[#e5dfd5] pt-3">
            {launching && (
              <div
                role="status"
                aria-live="polite"
                className="space-y-2 rounded-xl border border-amber-200 bg-[#fff7ed] px-3.5 py-2.5 text-xs text-[#1c1917]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#9a3412]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin [animation-duration:650ms]" />
                    {launchStage === "creating_track"
                      ? "Step 1 of 3 · Creating exam track…"
                      : launchStage === "seeding_subjects"
                        ? "Step 2 of 3 · Seeding subjects & syllabus…"
                        : "Step 3 of 3 · Opening workspace…"}
                  </span>
                  <span className="text-[11px] text-[#57534e]">
                    {launchSlow
                      ? "Still working — syncing syllabus graph & milestones."
                      : "Please keep this dialog open."}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                  {(
                    [
                      { id: "creating_track", label: "1. Create track" },
                      {
                        id: "seeding_subjects",
                        label: "2. Seed subjects & syllabus",
                      },
                      { id: "opening_workspace", label: "3. Open workspace" },
                    ] as const
                  ).map((item, idx) => {
                    const activeIdx =
                      launchStage === "creating_track"
                        ? 0
                        : launchStage === "seeding_subjects"
                          ? 1
                          : launchStage === "opening_workspace"
                            ? 2
                            : -1;
                    const isDone = activeIdx > idx;
                    const isActive = activeIdx === idx;
                    return (
                      <div
                        key={item.id}
                        className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium ${
                          isDone
                            ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                            : isActive
                              ? "border-[var(--accent)] bg-white text-[#9a3412]"
                              : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                        }`}
                      >
                        {isDone ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : isActive ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin [animation-duration:650ms]" />
                        ) : (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--border-strong)]" />
                        )}
                        <span className="truncate">{item.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {error && (
              <div
                ref={launchErrorRef}
                role="alert"
                className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-rose-700"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="font-semibold text-rose-950">
                      Could not launch exam track
                    </p>
                    <p className="mt-0.5 break-words text-rose-800">{error}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={launching}
                    onClick={() => void handleLaunchTrack()}
                    className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-800 transition-none hover:bg-rose-100 disabled:opacity-50"
                  >
                    Retry Launch
                  </button>
                  <button
                    type="button"
                    onClick={() => setError(null)}
                    className="rounded-lg px-2 py-1 text-[11px] font-medium text-rose-700 transition-none hover:bg-rose-100"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={launching}
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917] disabled:opacity-50"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back
              </button>
              <button
                type="button"
                disabled={launching}
                onClick={handleLaunchTrack}
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--accent)] bg-[#9a3412] px-5 py-2 text-xs font-semibold text-white transition-none hover:bg-[#7c2d12] disabled:opacity-60"
              >
                {launching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin [animation-duration:650ms]" />
                ) : (
                  <Rocket className="h-3.5 w-3.5" />
                )}
                {launching
                  ? launchStage === "creating_track"
                    ? "Creating Track…"
                    : launchStage === "seeding_subjects"
                      ? "Seeding Subjects…"
                      : "Opening Workspace…"
                  : "Launch Exam Command Center"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ExamPrepWizardModal({
  open,
  onClose,
  existingSubjects,
  onCreated,
}: ExamPrepWizardModalProps) {
  const [hasOpened, setHasOpened] = useState(open);
  const [sessionKey, setSessionKey] = useState(0);

  if (open && !hasOpened) {
    setHasOpened(true);
  }

  function handleCreated(track: GoalTrack) {
    setHasOpened(false);
    setSessionKey((k) => k + 1);
    onCreated?.(track);
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      closeOnBackdrop={false}
      title="Universal Exam Preparation Wizard"
      subtitle="Compose any exam dynamically from stages, gates, timers, 10 question modalities, algebraic scoring, and optional Current Affairs."
      maxWidthClass="max-w-3xl"
    >
      {hasOpened && (
        <ExamPrepWizardInner
          key={sessionKey}
          onClose={onClose}
          existingSubjects={existingSubjects}
          onCreated={onCreated ? handleCreated : undefined}
        />
      )}
    </ModalDialog>
  );
}
