"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

const emptySubscribe = () => () => {};
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileSpreadsheet,
  Layers,
  Loader2,
  Play,
  Plus,
  Save,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import { ExamTimelineStrip } from "./ExamTimelineStrip";
import { IngestModal } from "./IngestModal";
import { AttemptWindowsManager } from "./exam/AttemptWindowsManager";
import { CadenceWorkbench } from "./exam/CadenceWorkbench";
import { CoachingSkillsDock } from "./exam/CoachingSkillsDock";
import { CorrectiveActionsBoard } from "./exam/CorrectiveActionsBoard";
import { DynamicPivotModal } from "./exam/DynamicPivotModal";
import {
  NextBestActionBar,
  type Phase66NextActionContext,
} from "./exam/NextBestActionBar";
import { ObjectiveHierarchyPanel } from "./exam/ObjectiveHierarchyPanel";
import { OfficialNoticeDiffBanner } from "./exam/OfficialNoticeDiffBanner";
import { PaperCraftAutopsyPanel } from "./exam/PaperCraftAutopsyPanel";
import { PrepPhaseTimeline } from "./exam/PrepPhaseTimeline";
import { ProvenanceDiffDrawer } from "./exam/ProvenanceDiffDrawer";
import { RedSheetStudioModal } from "./exam/RedSheetStudioModal";
import { SourceConflictBanner } from "./exam/SourceConflictBanner";
import { SyllabusSupplyGapTree } from "./exam/SyllabusSupplyGapTree";
import { useActiveTimeTracker } from "@/hooks/useActiveTimeTracker";
import { DOMAIN_MAP } from "@/lib/domains";
import type {
  OfficialNoticeDiff,
  ProvenanceLayer,
  SourceConflictItem,
  SyllabusNodeWithRelations,
  SyllabusReadinessSummary,
} from "@/types/study-studio-v6-5";
import type {
  CadenceBlock,
  CriticalRiskItem,
  CutoffTrajectorySummary,
  DeadlineMode,
  EffortBucket,
  EffortToYieldReport,
} from "@/types/study-studio-v6-6";
import type {
  AttemptConfidenceTier,
  LeisureChallengeOffer,
  PaperCraftTelemetry,
  QuestionOriginBadge,
} from "@/types/study-studio-v6-7";
import {
  parseGateRules,
  type ErrorCauseTag,
  type MockErrorLogEntry,
} from "@/lib/exams/scoring";
import type { Subject } from "@/lib/types";
import type {
  ExamMockAttempt,
  ExamMockMode,
  ExamSection,
  ExamStage,
  GoalTrack,
  MilestoneBadgeType,
  QuestionModality,
  ScaleTransform,
  ScoringRules,
  TrackMilestone,
  TrackSubjectLink,
} from "@/types/study-studio-v6";

export interface ExamDashboardViewProps {
  track: GoalTrack;
  stages: ExamStage[];
  sections: ExamSection[];
  milestones: TrackMilestone[];
  subjectLinks: TrackSubjectLink[];
  subjects: Subject[];
  attempts: ExamMockAttempt[];
  onTrackUpdated?: () => void | Promise<void>;
  onLaunchMock?: (stageId: string | null, mode: ExamMockAttempt["mode"]) => void;
}

interface ParsedTrackConfig {
  includeCurrentAffairs?: boolean;
  officialUrls?: string[];
  catalogSlug?: string | null;
  sourceSummary?: {
    sourceUrl?: string | null;
  } | null;
  targetScoresBySectionId?: Record<string, number>;
  currentAffairs?: {
    window_start?: string | null;
    window_end?: string | null;
    themes?: string[];
    publications?: string[];
    cadence?: string;
  };
}

interface ParsedAttemptBreakdown {
  scaleTransform?: ScaleTransform;
  scaledScore?: number;
  rawScore?: number;
  maxScore?: number;
  percentage?: number;
  qualified?: boolean;
  adaptiveRoute?: string | null;
  qualifyingReasons?: string[];
  sectionTimeSec?: Record<string, number>;
  timeSplitTargetsMin?: Record<string, number>;
  errorLogs?: MockErrorLogEntry[];
  sectionResults?: Array<{
    sectionId: string;
    title: string;
    rawScore: number;
    maxScore: number;
  }>;
}

const CAUSE_DISPLAY: Record<
  ErrorCauseTag,
  { label: string; badgeClass: string }
> = {
  conceptual_gap: {
    label: "Conceptual Gap",
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
  },
  misread_rule: {
    label: "Misread Rule / Passage",
    badgeClass: "border-amber-200 bg-amber-50 text-amber-900",
  },
  time_pressure: {
    label: "Time Pressure",
    badgeClass: "border-orange-200 bg-orange-50 text-orange-900",
  },
  silly_slip: {
    label: "Silly Slip",
    badgeClass: "border-stone-300 bg-stone-100 text-stone-800",
  },
  left_blank: {
    label: "Left Blank",
    badgeClass: "border-red-300 bg-red-50 text-red-900",
  },
};

interface QuickMockQuestion {
  id: string;
  sectionId?: string;
  modality: QuestionModality;
  promptMarkdown: string;
  options?: string[];
  passageMarkdown?: string;
  audioTranscript?: string;
  citation?: string | null;
  questionOrigin?: QuestionOriginBadge;
  syllabusNodeId?: string | null;
}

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

const MODALITY_LABELS: Record<QuestionModality, string> = {
  mcq_single: "MCQ Single",
  mcq_multi_partial: "MCQ Multi",
  numerical_tolerance: "Numerical",
  passage_case_set: "Passage Set",
  matrix_match: "Matrix Match",
  written_short: "Short Answer",
  written_essay: "Essay",
  listening_audio: "Listening",
  speaking_recorded: "Speaking",
  oral_interview_viva: "Oral / Viva",
};

const SCALE_LABELS: Record<ScaleTransform, string> = {
  raw: "Raw Marks",
  scaled_band: "Scaled Band",
  composite: "Composite",
  percentile: "Percentile",
  stanine: "Stanine",
};

const BADGE_PILL_CLASSES: Record<MilestoneBadgeType, string> = {
  official: "border-rose-200 bg-rose-50 text-rose-800",
  expected: "border-amber-200 bg-amber-50 text-[#9a3412]",
  milestone: "border-teal-200 bg-teal-50 text-[#0f766e]",
  deliverable: "border-sky-200 bg-sky-50 text-sky-800",
  personal: "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]",
};

function parseConfig(raw: string): ParsedTrackConfig {
  try {
    return (JSON.parse(raw || "{}") as ParsedTrackConfig) || {};
  } catch {
    return {};
  }
}

function parseScoring(raw: string): ScoringRules {
  try {
    const p = JSON.parse(raw || "{}") as Partial<ScoringRules>;
    return {
      correct_marks: typeof p.correct_marks === "number" ? p.correct_marks : 1,
      wrong_penalty: typeof p.wrong_penalty === "number" ? p.wrong_penalty : 0,
      blank_penalty: typeof p.blank_penalty === "number" ? p.blank_penalty : 0,
      partial_credit_rule: p.partial_credit_rule ?? "all_or_nothing",
      numerical_tolerance: p.numerical_tolerance ?? 0,
      is_qualifying_only: Boolean(p.is_qualifying_only),
      sectional_cutoff: p.sectional_cutoff ?? null,
      exemption_threshold: p.exemption_threshold ?? null,
      scale_transform: p.scale_transform ?? "raw",
      scale_min: p.scale_min ?? null,
      scale_max: p.scale_max ?? null,
      adaptive_routing: p.adaptive_routing ?? null,
    };
  } catch {
    return {
      correct_marks: 1,
      wrong_penalty: 0,
      blank_penalty: 0,
      scale_transform: "raw",
    };
  }
}

function parseModalities(raw: string): QuestionModality[] {
  try {
    const p = JSON.parse(raw || "[]");
    return Array.isArray(p) && p.length > 0
      ? (p as QuestionModality[])
      : ["mcq_single"];
  } catch {
    return ["mcq_single"];
  }
}

function parseAttemptBreakdown(raw: string): ParsedAttemptBreakdown {
  try {
    return (JSON.parse(raw || "{}") as ParsedAttemptBreakdown) || {};
  } catch {
    return {};
  }
}

function computeCountdownDays(
  targetDate: string | null | undefined
): number | null {
  if (!targetDate || !/^\d{4}-\d{2}-\d{2}/.test(targetDate)) {
    return null;
  }
  const target = new Date(`${targetDate.slice(0, 10)}T00:00:00Z`);
  const now = new Date();
  const todayUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  return Math.round((target.getTime() - todayUtc) / 86_400_000);
}

function formatDaysLeft(targetDate: string | null | undefined): string {
  const diff = computeCountdownDays(targetDate);
  if (diff === null) return "No target date";
  if (diff === 0) return "Exam Day Today";
  if (diff > 0) return `${diff} days remaining`;
  return `${Math.abs(diff)} days past target`;
}

function formatDaysShort(targetDate: string | null | undefined): string {
  const diff = computeCountdownDays(targetDate);
  if (diff === null) return "Scheduled";
  if (diff === 0) return "Today";
  if (diff > 0) return `${diff}d left`;
  return `${Math.abs(diff)}d past`;
}

function formatShortlistLabel(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "Shortlist Filter";
  if (ratio < 1) {
    const pct = Math.round(ratio * 100);
    const denom = Math.max(1, Math.round(1 / ratio));
    return `Top ${pct}% (1:${denom} Shortlist)`;
  }
  return `Shortlist 1:${Math.round(ratio * 10) / 10}`;
}

function flattenSyllabusNodes(
  nodes: SyllabusNodeWithRelations[]
): SyllabusNodeWithRelations[] {
  const out: SyllabusNodeWithRelations[] = [];
  const walk = (items: SyllabusNodeWithRelations[]) => {
    for (const item of items) {
      out.push(item);
      if (item.children && item.children.length > 0) {
        walk(item.children);
      }
    }
  };
  walk(nodes);
  return out;
}

type DashboardTabKey = "today" | "syllabus" | "practice" | "plan";
type PracticeSubTabKey = "actions" | "autopsy" | "trends";

export function ExamDashboardView({
  track: initialTrack,
  stages: initialStages,
  sections: initialSections,
  milestones: initialMilestones,
  subjectLinks: initialLinks,
  subjects: initialSubjects,
  attempts: initialAttempts,
  onTrackUpdated,
  onLaunchMock,
}: ExamDashboardViewProps) {
  const router = useRouter();
  const baseId = useId();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const [track, setTrack] = useState<GoalTrack>(initialTrack);
  const [stages, setStages] = useState<ExamStage[]>(initialStages);
  const [sections, setSections] = useState<ExamSection[]>(initialSections);
  const [milestones, setMilestones] =
    useState<TrackMilestone[]>(initialMilestones);
  const [subjectLinks, setSubjectLinks] =
    useState<TrackSubjectLink[]>(initialLinks);
  const [subjects, setSubjects] = useState<Subject[]>(initialSubjects);
  const [attempts, setAttempts] = useState<ExamMockAttempt[]>(initialAttempts);
  const [phase66RefreshNonce, setPhase66RefreshNonce] = useState(0);
  const [phase67RefreshNonce, setPhase67RefreshNonce] = useState(0);

  const [prevProps, setPrevProps] = useState({
    initialTrack,
    initialStages,
    initialSections,
    initialMilestones,
    initialLinks,
    initialSubjects,
    initialAttempts,
  });

  if (
    prevProps.initialTrack !== initialTrack ||
    prevProps.initialStages !== initialStages ||
    prevProps.initialSections !== initialSections ||
    prevProps.initialMilestones !== initialMilestones ||
    prevProps.initialLinks !== initialLinks ||
    prevProps.initialSubjects !== initialSubjects ||
    prevProps.initialAttempts !== initialAttempts
  ) {
    const attemptsChanged = prevProps.initialAttempts !== initialAttempts;
    setPrevProps({
      initialTrack,
      initialStages,
      initialSections,
      initialMilestones,
      initialLinks,
      initialSubjects,
      initialAttempts,
    });
    setTrack(initialTrack);
    setStages(initialStages);
    setSections(initialSections);
    setMilestones(initialMilestones);
    setSubjectLinks(initialLinks);
    setSubjects(initialSubjects);
    setAttempts(initialAttempts);
    if (attemptsChanged) {
      setPhase66RefreshNonce((n) => n + 1);
      setPhase67RefreshNonce((n) => n + 1);
    }
  }

  const [selectedStageId, setSelectedStageId] = useState<string | null>(
    initialStages[0]?.id ?? null
  );
  const [activeTab, setActiveTab] = useState<DashboardTabKey>("today");
  const [practiceSubTab, setPracticeSubTab] =
    useState<PracticeSubTabKey>("actions");
  const [expandedSectionTopics, setExpandedSectionTopics] = useState<
    Record<string, boolean>
  >({});
  const [syllabusSummary, setSyllabusSummary] =
    useState<SyllabusReadinessSummary | null>(null);
  const [syllabusTree, setSyllabusTree] = useState<
    SyllabusNodeWithRelations[]
  >([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  // Add Milestone form
  const [showAddMilestone, setShowAddMilestone] = useState(false);
  const [msTitle, setMsTitle] = useState("");
  const [msDate, setMsDate] = useState("");
  const [msBadge, setMsBadge] = useState<MilestoneBadgeType>("personal");

  // Built-in Quick Mock Runner fallback (when onLaunchMock is omitted)
  const [fallbackMockOpen, setFallbackMockOpen] = useState(false);
  const [fallbackMockMode, setFallbackMockMode] =
    useState<ExamMockMode>("full_stage");
  const [fallbackMockStageId, setFallbackMockStageId] = useState<string | null>(
    null
  );
  const [fallbackLoading, setFallbackLoading] = useState(false);
  const [fallbackSubmitting, setFallbackSubmitting] = useState(false);
  const [fallbackQuestionsBySec, setFallbackQuestionsBySec] = useState<
    Record<string, QuickMockQuestion[]>
  >({});
  const [fallbackAnswers, setFallbackAnswers] = useState<
    Record<string, Record<string, string>>
  >({});
  const [fallbackStartedAt, setFallbackStartedAt] = useState<number>(0);
  const [fallbackConfidenceMap, setFallbackConfidenceMap] = useState<
    Record<string, AttemptConfidenceTier>
  >({});
  const [fallbackActivePass, setFallbackActivePass] = useState<1 | 2 | 3>(1);
  const [fallbackPassSeconds, setFallbackPassSeconds] = useState<{
    1: number;
    2: number;
    3: number;
  }>({ 1: 0, 2: 0, 3: 0 });
  const fallbackPassEnterAtRef = useRef<number | null>(null);
  const [fallbackResultAttempt, setFallbackResultAttempt] =
    useState<ExamMockAttempt | null>(null);
  const [fallbackPaperCraftSession, setFallbackPaperCraftSession] =
    useState<PaperCraftTelemetry | null>(null);

  const trackConfig = useMemo(
    () => parseConfig(track.config_json),
    [track.config_json]
  );

  const [targetScoreDrafts, setTargetScoreDrafts] = useState<
    Record<string, number>
  >({});
  const [errorCauseFilter, setErrorCauseFilter] = useState<
    ErrorCauseTag | "all"
  >("all");

  // Phase 6.5: Official Notice Diffs, Source Conflicts, Syllabus Graph & Auto-Mapping
  const [noticeDiffs, setNoticeDiffs] = useState<OfficialNoticeDiff[]>([]);
  const [scoutingNotice, setScoutingNotice] = useState(false);
  const [scoutPortalStatus, setScoutPortalStatus] = useState<
    "ok" | "portal_unreachable" | "offline_brochure_only" | null
  >(null);
  const [scoutWarnings, setScoutWarnings] = useState<string[]>([]);
  const [trackConflicts, setTrackConflicts] = useState<SourceConflictItem[]>([]);
  const [mappingSources, setMappingSources] = useState(false);
  const [syllabusRefreshNonce, setSyllabusRefreshNonce] = useState(0);
  const [ingestTargetSubjectId, setIngestTargetSubjectId] = useState<string | null>(
    null
  );
  const [ingestTargetNodeTitle, setIngestTargetNodeTitle] = useState<string | null>(
    null
  );
  const [provenanceDrawer, setProvenanceDrawer] = useState<{
    open: boolean;
    title: string;
    rawText: string;
    cleanedText: string;
    sourcePageRef: string | null;
    provenanceLayer: ProvenanceLayer;
    provenanceType: string;
    isVerified: boolean;
  }>({
    open: false,
    title: "",
    rawText: "",
    cleanedText: "",
    sourcePageRef: null,
    provenanceLayer: "ai_cleaned",
    provenanceType: "verbatim",
    isVerified: false,
  });

  // Phase 6.6 / 6.7: Accountability Objectives, Prep Phases, Cut-Off ROI, Risk Register, Red Sheet & Pivot
  const [pivotModalOpen, setPivotModalOpen] = useState(false);
  const [redSheetModalOpen, setRedSheetModalOpen] = useState(false);
  const [phase67LeisureOffer, setPhase67LeisureOffer] =
    useState<LeisureChallengeOffer | null>(null);
  const [activeFocusNodeId, setActiveFocusNodeId] = useState<string | null>(null);
  const [activeCadenceBlockId, setActiveCadenceBlockId] = useState<string | null>(
    null
  );
  const [activeEffortBucket, setActiveEffortBucket] =
    useState<EffortBucket>("acquire");
  const [phase66PrepOverview, setPhase66PrepOverview] = useState<{
    activePhaseTitle: string | null;
    deadlineMode: DeadlineMode;
    daysRemaining: number | null;
  } | null>(null);
  const [phase66RoiSummary, setPhase66RoiSummary] =
    useState<CutoffTrajectorySummary | null>(null);
  const [phase66Risks, setPhase66Risks] = useState<CriticalRiskItem[]>([]);
  const [phase66DailyBlocks, setPhase66DailyBlocks] = useState<CadenceBlock[]>(
    []
  );
  const [phase66EffortReport, setPhase66EffortReport] =
    useState<EffortToYieldReport | null>(null);

  const trackedActivity =
    activeEffortBucket === "verify"
      ? "test"
      : activeEffortBucket === "consolidate"
        ? "revise"
        : activeEffortBucket === "sharpen"
          ? "ai_assist"
          : "read";

  const activeTime = useActiveTimeTracker({
    examProfileId: null,
    trackId: track.id,
    syllabusNodeId: activeFocusNodeId,
    cadenceBlockId: activeCadenceBlockId,
    effortBucket: activeEffortBucket,
    nodeId: activeFocusNodeId,
    activityType: trackedActivity,
    enabled: true,
  });

  const handleInspectNodeProvenance = useCallback(
    async (
      node: SyllabusNodeWithRelations,
      link?: SyllabusNodeWithRelations["links"][number]
    ) => {
      const targetLink =
        link ??
        node.links.find(
          (l) => l.link_type === "chunk" || l.link_type === "video_segment"
        ) ??
        node.links[0];
      if (!targetLink) return;

      const drawerTitle = targetLink.target_title
        ? `${node.title} — ${targetLink.target_title}`
        : node.title;
      const fallbackRaw = targetLink.raw_excerpt ?? "";
      const fallbackCleaned = targetLink.cleaned_excerpt ?? fallbackRaw;

      setProvenanceDrawer({
        open: true,
        title: drawerTitle,
        rawText: fallbackRaw,
        cleanedText: fallbackCleaned,
        sourcePageRef: targetLink.source_page_ref ?? null,
        provenanceLayer: targetLink.provenance_layer,
        provenanceType: targetLink.link_type,
        isVerified: false,
      });

      if (
        targetLink.link_type === "chunk" ||
        targetLink.link_type === "video_segment"
      ) {
        try {
          const res = await fetch(
            `/api/chunks/${encodeURIComponent(targetLink.target_id)}`,
            { cache: "no-store" }
          );
          if (!res.ok) return;
          const payload = (await res.json()) as {
            chunk?: {
              raw_text?: string | null;
              cleaned_text?: string | null;
              content_markdown?: string | null;
              source_page_ref?: string | null;
              provenance_type?: string | null;
              is_verified?: number | boolean | null;
            };
          };
          const chunk = payload.chunk;
          if (!chunk) return;
          const fullRaw = chunk.raw_text ?? chunk.content_markdown ?? fallbackRaw;
          const fullCleaned = chunk.cleaned_text ?? fullRaw;
          setProvenanceDrawer((prev) =>
            prev.open && prev.title === drawerTitle
              ? {
                  ...prev,
                  rawText: fullRaw,
                  cleanedText: fullCleaned,
                  sourcePageRef:
                    chunk.source_page_ref ?? prev.sourcePageRef,
                  provenanceType:
                    chunk.provenance_type ?? prev.provenanceType,
                  isVerified: Boolean(chunk.is_verified),
                }
              : prev
          );
        } catch {
          // keep excerpt fallback
        }
      }
    },
    []
  );

  const handleSelectTab = useCallback((nextTab: DashboardTabKey) => {
    setActiveTab(nextTab);
    if (typeof window !== "undefined") {
      try {
        window.history.replaceState(null, "", `#${nextTab}`);
      } catch {
        // ignore
      }
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncFromHash = () => {
      const h = window.location.hash.replace(/^#/, "");
      if (h === "today" || h === "syllabus" || h === "practice" || h === "plan") {
        setActiveTab(h);
      }
    };
    const timer = window.setTimeout(syncFromHash, 0);
    window.addEventListener("hashchange", syncFromHash);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("hashchange", syncFromHash);
    };
  }, []);

  const loadPhase65Feeds = useCallback(async () => {
    try {
      const [diffRes, confRes, sylRes] = await Promise.all([
        fetch(`/api/tracks/${track.id}/scout-official?status=pending`, {
          cache: "no-store",
        }),
        fetch(`/api/tracks/${track.id}/conflicts`, { cache: "no-store" }),
        fetch(`/api/tracks/${track.id}/syllabus`, { cache: "no-store" }),
      ]);
      if (diffRes.ok) {
        const dJson = (await diffRes.json()) as {
          diffs?: OfficialNoticeDiff[];
        };
        if (Array.isArray(dJson.diffs)) {
          setNoticeDiffs(dJson.diffs);
        }
      }
      if (confRes.ok) {
        const cJson = (await confRes.json()) as {
          conflicts?: SourceConflictItem[];
        };
        if (Array.isArray(cJson.conflicts)) {
          setTrackConflicts(cJson.conflicts);
        }
      }
      if (sylRes.ok) {
        const sJson = (await sylRes.json()) as {
          tree?: SyllabusNodeWithRelations[];
          summary?: SyllabusReadinessSummary;
        };
        if (Array.isArray(sJson.tree)) setSyllabusTree(sJson.tree);
        if (sJson.summary) setSyllabusSummary(sJson.summary);
      }
    } catch {
      // ignore non-fatal background feed errors
    }
  }, [track.id]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    Promise.all([
      fetch(`/api/tracks/${track.id}/scout-official?status=pending`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tracks/${track.id}/conflicts`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tracks/${track.id}/prep-phases`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tracks/${track.id}/cutoff-roi`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tracks/${track.id}/cadence?horizon=daily`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tracks/${track.id}/effort-ledger`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tracks/${track.id}/leisure-challenge`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tracks/${track.id}/syllabus`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]).then(([dJson, cJson, prepJson, roiJson, cadJson, effJson, leisureJson, sylJson]) => {
      if (!active) return;
      if (Array.isArray((dJson as { diffs?: OfficialNoticeDiff[] } | null)?.diffs)) {
        setNoticeDiffs((dJson as { diffs: OfficialNoticeDiff[] }).diffs);
      }
      if (Array.isArray((cJson as { conflicts?: SourceConflictItem[] } | null)?.conflicts)) {
        setTrackConflicts((cJson as { conflicts: SourceConflictItem[] }).conflicts);
      }
      if (prepJson && typeof prepJson === "object") {
        const p = prepJson as {
          activePhase?: { title?: string } | null;
          deadlineMode?: DeadlineMode;
          daysRemaining?: number | null;
        };
        setPhase66PrepOverview({
          activePhaseTitle: p.activePhase?.title ?? null,
          deadlineMode: p.deadlineMode ?? "normal",
          daysRemaining:
            typeof p.daysRemaining === "number" ? p.daysRemaining : null,
        });
      }
      if (roiJson && typeof roiJson === "object") {
        const r = roiJson as {
          summary?: CutoffTrajectorySummary;
          criticalRisks?: CriticalRiskItem[];
        };
        if (r.summary) setPhase66RoiSummary(r.summary);
        if (Array.isArray(r.criticalRisks)) setPhase66Risks(r.criticalRisks);
      }
      if (Array.isArray((cadJson as { blocks?: CadenceBlock[] } | null)?.blocks)) {
        setPhase66DailyBlocks(
          (cadJson as { blocks: CadenceBlock[] }).blocks
        );
      }
      if (effJson && typeof effJson === "object") {
        const e = effJson as { report?: EffortToYieldReport };
        if (e.report) setPhase66EffortReport(e.report);
      }
      if (leisureJson && typeof leisureJson === "object") {
        const lObj = leisureJson as { offer?: LeisureChallengeOffer } & LeisureChallengeOffer;
        setPhase67LeisureOffer(lObj.offer ?? lObj);
      }
      if (sylJson && typeof sylJson === "object") {
        const sObj = sylJson as {
          tree?: SyllabusNodeWithRelations[];
          summary?: SyllabusReadinessSummary;
        };
        if (Array.isArray(sObj.tree)) setSyllabusTree(sObj.tree);
        if (sObj.summary) setSyllabusSummary(sObj.summary);
      }
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [track.id, phase66RefreshNonce, phase67RefreshNonce, syllabusRefreshNonce]);

  const syllabusLeafNodesBySubjectId = useMemo(() => {
    const all = flattenSyllabusNodes(syllabusTree);
    const map = new Map<string, SyllabusNodeWithRelations[]>();
    for (const node of all) {
      const hasChildren = Boolean(node.children && node.children.length > 0);
      if (hasChildren || !node.subject_id) continue;
      const list = map.get(node.subject_id) ?? [];
      list.push(node);
      map.set(node.subject_id, list);
    }
    return map;
  }, [syllabusTree]);

  const phase66NextActionContext = useMemo<Phase66NextActionContext>(() => {
    const severityRank: Record<string, number> = {
      critical: 0,
      high: 1,
      medium: 2,
    };
    const openRisks = [...phase66Risks]
      .filter((r) => r.status === "open")
      .sort(
        (a, b) =>
          (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3)
      );
    const highestRisk = openRisks[0] ?? null;

    const pendingDaily =
      phase66DailyBlocks.find(
        (b) => b.status === "pending" || b.status === "in_progress"
      ) ?? phase66DailyBlocks[0];
    const topRoi = phase66RoiSummary?.topRoiNodes?.[0] ?? null;

    const resolvedTopBlock = pendingDaily
      ? {
          blockId: pendingDaily.id,
          title:
            pendingDaily.node_titles?.[0] ||
            topRoi?.title ||
            pendingDaily.block_kind.replace(/_/g, " "),
          effortBucket: pendingDaily.effort_bucket,
          plannedMinutes: pendingDaily.planned_minutes,
          nodeId:
            pendingDaily.syllabus_node_ids?.[0] ?? topRoi?.nodeId ?? null,
          expectedMarksGain: topRoi?.expectedMarksGain ?? null,
          roiScore: topRoi?.roiScore ?? null,
        }
      : topRoi
        ? {
            title: topRoi.title,
            effortBucket: "acquire" as EffortBucket,
            plannedMinutes: 45,
            nodeId: topRoi.nodeId,
            expectedMarksGain: topRoi.expectedMarksGain,
            roiScore: topRoi.roiScore,
          }
        : null;

    return {
      trackId: track.id,
      activePhaseTitle: phase66PrepOverview?.activePhaseTitle ?? null,
      deadlineMode: phase66PrepOverview?.deadlineMode ?? "normal",
      daysRemaining: phase66PrepOverview?.daysRemaining ?? null,
      dailyTargetMinutes: track.daily_minutes || 120,
      todayActiveMinutes: Math.round(
        (phase66EffortReport?.totalActiveSeconds ?? 0) / 60
      ),
      topRoiBlock: resolvedTopBlock,
      highestRisk,
      leisureOffer: phase67LeisureOffer,
      onLaunchLeisureOffer: (offer) => {
        if (offer.recommendedNodeId) {
          setActiveFocusNodeId(offer.recommendedNodeId);
        }
        setActiveEffortBucket("sharpen");
        setBannerNotice(
          `Leisure Stretch unlocked (${offer.targetBloomLevel}): ${offer.title}`
        );
      },
      onLaunchBlock: (blockId, nodeId, effortBucket) => {
        setActiveCadenceBlockId(blockId ?? null);
        setActiveFocusNodeId(nodeId ?? null);
        setActiveEffortBucket(effortBucket);
        setBannerNotice(
          `Active timer locked on ${resolvedTopBlock?.title ?? "focus block"} (${effortBucket} bucket).`
        );
      },
    };
  }, [
    track.id,
    track.daily_minutes,
    phase66PrepOverview,
    phase66RoiSummary,
    phase66Risks,
    phase66DailyBlocks,
    phase66EffortReport,
    phase67LeisureOffer,
  ]);

  const officialUrls = useMemo(() => {
    const urls = new Set<string>();
    if (Array.isArray(trackConfig.officialUrls)) {
      for (const u of trackConfig.officialUrls) {
        if (typeof u === "string" && u.trim()) urls.add(u.trim());
      }
    }
    if (trackConfig.sourceSummary?.sourceUrl?.trim()) {
      urls.add(trackConfig.sourceSummary.sourceUrl.trim());
    }
    return Array.from(urls);
  }, [trackConfig]);

  const handleScoutNow = useCallback(async () => {
    setScoutingNotice(true);
    setBannerError(null);
    try {
      const res = await fetch(`/api/tracks/${track.id}/scout-official`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          officialUrls: officialUrls.length > 0 ? officialUrls : undefined,
        }),
      });
      const data = (await res.json()) as {
        portalStatus?: "ok" | "portal_unreachable" | "offline_brochure_only";
        warnings?: string[];
        pendingDiffs?: OfficialNoticeDiff[];
        detectedDiffs?: OfficialNoticeDiff[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Official Exam Scout check failed.");
      }
      setScoutPortalStatus(data.portalStatus ?? null);
      setScoutWarnings(data.warnings ?? []);
      if (Array.isArray(data.pendingDiffs)) {
        setNoticeDiffs(data.pendingDiffs);
      }
      setBannerNotice(
        data.detectedDiffs && data.detectedDiffs.length > 0
          ? `Official Scout detected ${data.detectedDiffs.length} candidate notice update(s) for confirmation.`
          : data.portalStatus === "portal_unreachable"
            ? "Official portal blocked bots or was unreachable — existing dates preserved."
            : "Official portals checked — no new date/pattern changes detected."
      );
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Failed to run Official Exam Scout."
      );
    } finally {
      setScoutingNotice(false);
    }
  }, [officialUrls, track.id]);

  const handleMapSourcesToSyllabus = useCallback(
    async (subjectIdsOverride?: string[]) => {
      setMappingSources(true);
      try {
        const res = await fetch(`/api/tracks/${track.id}/syllabus/map-sources`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            subjectIdsOverride && subjectIdsOverride.length > 0
              ? { subjectIds: subjectIdsOverride }
              : {}
          ),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            mappedLinks?: number;
            skippedDuplicates?: number;
            flaggedConflicts?: number;
          };
          setBannerNotice(
            `Syllabus Mapper synced: ${data.mappedLinks ?? 0} linked · ${data.skippedDuplicates ?? 0} duplicates skipped · ${data.flaggedConflicts ?? 0} conflict(s) flagged.`
          );
          setSyllabusRefreshNonce((n) => n + 1);
          await loadPhase65Feeds();
        }
      } catch {
        // non-blocking auto-map
      } finally {
        setMappingSources(false);
      }
    },
    [loadPhase65Feeds, track.id]
  );

  const resolvedTargetScores = useMemo(() => {
    const saved = trackConfig.targetScoresBySectionId || {};
    const out: Record<string, number> = {};
    for (const sec of sections) {
      if (sec.is_exempt) continue;
      if (
        typeof targetScoreDrafts[sec.id] === "number" &&
        Number.isFinite(targetScoreDrafts[sec.id])
      ) {
        out[sec.id] = targetScoreDrafts[sec.id];
      } else if (
        typeof saved[sec.id] === "number" &&
        Number.isFinite(saved[sec.id])
      ) {
        out[sec.id] = saved[sec.id];
      } else {
        const sr = parseScoring(sec.scoring_rules_json);
        const estMax =
          sec.marks_weight && sec.marks_weight > 0
            ? sec.marks_weight
            : (sec.question_count || 10) * (sr.correct_marks || 1);
        out[sec.id] = Math.round(estMax * 0.65);
      }
    }
    return out;
  }, [sections, targetScoreDrafts, trackConfig.targetScoresBySectionId]);

  const subjectById = useMemo(
    () => new Map(subjects.map((s) => [s.id, s])),
    [subjects]
  );

  const caSubjects = useMemo(
    () => subjects.filter((s) => s.subject_mode === "current_affairs"),
    [subjects]
  );

  const activeStage = useMemo(() => {
    if (stages.length === 0) return null;
    return stages.find((s) => s.id === selectedStageId) ?? stages[0];
  }, [stages, selectedStageId]);

  const activeGateRules = useMemo(
    () => (activeStage ? parseGateRules(activeStage.gate_rules_json) : null),
    [activeStage]
  );

  const visibleSections = useMemo(() => {
    if (!activeStage) return sections;
    return sections.filter((s) => s.stage_id === activeStage.id);
  }, [sections, activeStage]);

  const latestSectionScores = useMemo(() => {
    const map = new Map<string, { rawScore: number; maxScore: number }>();
    for (const att of attempts) {
      if (activeStage && att.stage_id && att.stage_id !== activeStage.id) {
        continue;
      }
      const bd = parseAttemptBreakdown(att.section_breakdown_json);
      if (Array.isArray(bd.sectionResults)) {
        for (const sr of bd.sectionResults) {
          if (!map.has(sr.sectionId)) {
            map.set(sr.sectionId, {
              rawScore: sr.rawScore,
              maxScore: sr.maxScore,
            });
          }
        }
        break;
      }
    }
    return map;
  }, [attempts, activeStage]);

  const allLoggedErrors = useMemo(() => {
    const items: Array<
      MockErrorLogEntry & { attemptId: string; attemptCreatedAt: string }
    > = [];
    for (const att of attempts) {
      const bd = parseAttemptBreakdown(att.section_breakdown_json);
      if (!Array.isArray(bd.errorLogs)) continue;
      for (const err of bd.errorLogs) {
        items.push({
          ...err,
          attemptId: att.id,
          attemptCreatedAt: att.created_at,
        });
      }
    }
    return items;
  }, [attempts]);

  async function handleSaveTargetScores() {
    setBusyId("save-targets");
    setBannerError(null);
    setBannerNotice(null);
    try {
      const res = await fetch(`/api/tracks/${track.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          config: {
            targetScoresBySectionId: resolvedTargetScores,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save target score benchmarks.");
      }
      setTrack((prev) => ({
        ...prev,
        config_json: data.track?.config_json ?? prev.config_json,
      }));
      setBannerNotice("Saved target score split benchmarks for this track.");
      await onTrackUpdated?.();
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Failed to save target scores."
      );
    } finally {
      setBusyId(null);
    }
  }

  const stageById = useMemo(
    () => new Map(stages.map((s) => [s.id, s])),
    [stages]
  );

  const sectionsByStageId = useMemo(() => {
    const map = new Map<string, ExamSection[]>();
    for (const sec of sections) {
      const list = map.get(sec.stage_id) ?? [];
      list.push(sec);
      map.set(sec.stage_id, list);
    }
    return map;
  }, [sections]);

  // Compute overall readiness across linked subjects
  const readinessStats = useMemo(() => {
    if (subjects.length === 0) {
      return { avgStudy: 0, avgVerified: 0, totalSubjects: 0 };
    }
    const studySum = subjects.reduce(
      (sum, s) => sum + (s.study_percent ?? 0),
      0
    );
    const verifiedSum = subjects.reduce(
      (sum, s) => sum + (s.verified_percent ?? 0),
      0
    );
    return {
      avgStudy: Math.round(studySum / subjects.length),
      avgVerified: Math.round(verifiedSum / subjects.length),
      totalSubjects: subjects.length,
    };
  }, [subjects]);

  // Scale-aware score trend points (chronological)
  const trendEntries = useMemo(() => {
    const chronological = [...attempts].reverse();
    return chronological.map((att, idx) => {
      const bd = parseAttemptBreakdown(att.section_breakdown_json);
      const stageSecs = att.stage_id
        ? (sectionsByStageId.get(att.stage_id) ?? [])
        : sections;
      const primaryScale =
        bd.scaleTransform ||
        parseScoring(stageSecs[0]?.scoring_rules_json || "{}").scale_transform ||
        "raw";

      const displayScore =
        att.scaled_score ?? bd.scaledScore ?? att.raw_score ?? bd.rawScore ?? 0;

      let normPercent = 0;
      if (primaryScale === "percentile") {
        normPercent = Math.max(0, Math.min(100, displayScore));
      } else if (primaryScale === "stanine") {
        normPercent = Math.max(0, Math.min(100, ((displayScore - 1) / 8) * 100));
      } else if (att.max_score && att.max_score > 0 && primaryScale === "raw") {
        normPercent = Math.max(
          0,
          Math.min(100, ((att.raw_score ?? 0) / att.max_score) * 100)
        );
      } else if (typeof bd.percentage === "number") {
        normPercent = Math.max(0, Math.min(100, bd.percentage));
      } else {
        normPercent = Math.max(0, Math.min(100, displayScore));
      }

      return {
        idx,
        attempt: att,
        stageTitle:
          (att.stage_id ? stageById.get(att.stage_id)?.title : null) ||
          "Stage Mock",
        scaleTransform: primaryScale,
        scaleLabel: SCALE_LABELS[primaryScale] || "Raw Marks",
        displayScore,
        normPercent,
        adaptiveRoute: bd.adaptiveRoute ?? null,
      };
    });
  }, [attempts, sections, sectionsByStageId, stageById]);

  const trendSummary = useMemo(() => {
    if (trendEntries.length === 0) {
      return {
        bestPct: null as number | null,
        last5AvgPct: null as number | null,
      };
    }
    const best = Math.max(...trendEntries.map((pt) => pt.normPercent));
    const recent5 = trendEntries.slice(-5);
    const avg =
      recent5.reduce((sum, pt) => sum + pt.normPercent, 0) / recent5.length;
    return {
      bestPct: Math.round(best * 10) / 10,
      last5AvgPct: Math.round(avg * 10) / 10,
    };
  }, [trendEntries]);

  const targetSplitSummary = useMemo(() => {
    const nonExemptVisible = visibleSections.filter((s) => !s.is_exempt);
    if (nonExemptVisible.length === 0) {
      return {
        sumTarget: 0,
        sumMax: 0,
        recent5AvgTotal: null as number | null,
      };
    }
    const sectionMaxMap = new Map<string, number>();
    let sumTarget = 0;
    let sumMax = 0;
    for (const sec of nonExemptVisible) {
      const sr = parseScoring(sec.scoring_rules_json);
      const maxMarks =
        sec.marks_weight && sec.marks_weight > 0
          ? sec.marks_weight
          : (sec.question_count || 10) * (sr.correct_marks || 1);
      sectionMaxMap.set(sec.id, maxMarks);
      sumMax += maxMarks;
      sumTarget += resolvedTargetScores[sec.id] ?? 0;
    }

    const matchingAttempts = attempts
      .filter(
        (att) =>
          !activeStage || !att.stage_id || att.stage_id === activeStage.id
      )
      .slice(0, 5);

    const scaledTotals: number[] = [];
    for (const att of matchingAttempts) {
      const bd = parseAttemptBreakdown(att.section_breakdown_json);
      if (Array.isArray(bd.sectionResults) && bd.sectionResults.length > 0) {
        let attScaled = 0;
        let matchedAny = false;
        for (const sr of bd.sectionResults) {
          const maxMarks = sectionMaxMap.get(sr.sectionId);
          if (maxMarks !== undefined && sr.maxScore > 0) {
            attScaled += (sr.rawScore / sr.maxScore) * maxMarks;
            matchedAny = true;
          }
        }
        if (matchedAny) {
          scaledTotals.push(attScaled);
          continue;
        }
      }
      if (att.max_score && att.max_score > 0 && sumMax > 0) {
        scaledTotals.push(((att.raw_score ?? 0) / att.max_score) * sumMax);
      }
    }

    const recent5AvgTotal =
      scaledTotals.length > 0
        ? Math.round(
            (scaledTotals.reduce((a, b) => a + b, 0) / scaledTotals.length) * 10
          ) / 10
        : null;

    return {
      sumTarget: Math.round(sumTarget * 10) / 10,
      sumMax: Math.round(sumMax * 10) / 10,
      recent5AvgTotal,
    };
  }, [visibleSections, resolvedTargetScores, attempts, activeStage]);

  const commandFocusCue = useMemo(() => {
    const daysLeft = mounted ? computeCountdownDays(track.target_date) : null;
    let phaseLabel = "Active Prep (Concepts & Practice)";
    if (daysLeft !== null) {
      if (daysLeft < 0) {
        phaseLabel = "Post-Target Review & Consolidation";
      } else if (daysLeft <= 14) {
        phaseLabel = "Final Taper (Mocks, Error Log & Light Review)";
      } else if (daysLeft <= 45) {
        phaseLabel = "Peak Conversion (Full Mocks & Weak-Spot Drills)";
      } else if (daysLeft <= 90) {
        phaseLabel = "Build (Foundation & Timed Sets)";
      } else {
        phaseLabel = "Foundation (Core Concepts & Daily Habits)";
      }
    }

    const sectionPerf = new Map<
      string,
      { title: string; pctSum: number; count: number }
    >();
    const nonExemptMap = new Map(
      sections.filter((s) => !s.is_exempt).map((s) => [s.id, s])
    );
    for (const att of attempts) {
      const bd = parseAttemptBreakdown(att.section_breakdown_json);
      if (!Array.isArray(bd.sectionResults)) continue;
      for (const sr of bd.sectionResults) {
        if (!nonExemptMap.has(sr.sectionId) || sr.maxScore <= 0) continue;
        const pct = Math.max(0, Math.min(100, (sr.rawScore / sr.maxScore) * 100));
        const prev = sectionPerf.get(sr.sectionId);
        if (prev) {
          prev.pctSum += pct;
          prev.count += 1;
        } else {
          sectionPerf.set(sr.sectionId, {
            title: nonExemptMap.get(sr.sectionId)!.title || sr.title,
            pctSum: pct,
            count: 1,
          });
        }
      }
    }

    let weakSectionTitle: string | null = null;
    let weakSectionPct: number | null = null;
    let lowestAvg = Number.POSITIVE_INFINITY;
    for (const entry of sectionPerf.values()) {
      const avg = entry.pctSum / entry.count;
      if (avg < lowestAvg) {
        lowestAvg = avg;
        weakSectionTitle = entry.title;
        weakSectionPct = Math.round(avg);
      }
    }

    return { phaseLabel, weakSectionTitle, weakSectionPct };
  }, [track.target_date, sections, attempts, mounted]);

  async function applyTrackPatch(
    patchBody: Record<string, unknown>,
    notice?: string
  ) {
    setBannerError(null);
    setBannerNotice(null);
    const res = await fetch(`/api/tracks/${track.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patchBody),
    });
    const data = (await res.json()) as {
      track?: GoalTrack;
      stages?: ExamStage[];
      sections?: ExamSection[];
      milestones?: TrackMilestone[];
      subjectLinks?: TrackSubjectLink[];
      subjects?: Subject[];
      attempts?: ExamMockAttempt[];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || "Failed to update exam track.");
    }
    if (data.track) setTrack(data.track);
    if (Array.isArray(data.stages)) setStages(data.stages);
    if (Array.isArray(data.sections)) setSections(data.sections);
    if (Array.isArray(data.milestones)) setMilestones(data.milestones);
    if (Array.isArray(data.subjectLinks)) setSubjectLinks(data.subjectLinks);
    if (Array.isArray(data.subjects)) setSubjects(data.subjects);
    if (Array.isArray(data.attempts)) setAttempts(data.attempts);
    if (notice) setBannerNotice(notice);
    await onTrackUpdated?.();
  }

  async function handleToggleExemption(section: ExamSection) {
    const nextExempt = !section.is_exempt;
    setBusyId(`exempt-${section.id}`);
    setSections((prev) =>
      prev.map((s) =>
        s.id === section.id ? { ...s, is_exempt: nextExempt } : s
      )
    );
    try {
      await applyTrackPatch(
        {
          toggleSectionExemption: {
            section_id: section.id,
            is_exempt: nextExempt,
          },
        },
        `${section.title} marked as ${nextExempt ? "Exempt (Carried Forward)" : "Active for Sitting"}.`
      );
    } catch (err) {
      setSections((prev) =>
        prev.map((s) =>
          s.id === section.id ? { ...s, is_exempt: !nextExempt } : s
        )
      );
      setBannerError(
        err instanceof Error ? err.message : "Failed to toggle exemption."
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleMilestone(ms: TrackMilestone) {
    const nextDone = !ms.is_completed;
    setBusyId(`ms-${ms.id}`);
    setMilestones((prev) =>
      prev.map((m) => (m.id === ms.id ? { ...m, is_completed: nextDone } : m))
    );
    try {
      await applyTrackPatch({
        toggleMilestone: { id: ms.id, is_completed: nextDone },
      });
    } catch (err) {
      setMilestones((prev) =>
        prev.map((m) =>
          m.id === ms.id ? { ...m, is_completed: !nextDone } : m
        )
      );
      setBannerError(
        err instanceof Error ? err.message : "Failed to update milestone."
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleAddMilestone(e: React.FormEvent) {
    e.preventDefault();
    if (!msTitle.trim() || !msDate) return;
    setBusyId("add-ms");
    try {
      await applyTrackPatch(
        {
          addMilestone: {
            title: msTitle.trim(),
            event_date: msDate,
            badge_type: msBadge,
            stage_id: activeStage?.id ?? null,
          },
        },
        `Added milestone "${msTitle.trim()}".`
      );
      setMsTitle("");
      setMsDate("");
      setShowAddMilestone(false);
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Failed to add milestone."
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteMilestone(msId: string) {
    setBusyId(`del-ms-${msId}`);
    try {
      await applyTrackPatch({ deleteMilestoneId: msId });
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Failed to delete milestone."
      );
    } finally {
      setBusyId(null);
    }
  }

  async function triggerMock(stageId: string | null, mode: ExamMockMode) {
    if (onLaunchMock) {
      onLaunchMock(stageId, mode);
      return;
    }

    // Self-contained fallback mock runner when onLaunchMock is omitted
    const resolvedStageId = stageId ?? activeStage?.id ?? stages[0]?.id ?? null;
    setFallbackMockMode(mode);
    setFallbackMockStageId(resolvedStageId);
    setFallbackMockOpen(true);
    setFallbackLoading(true);
    setFallbackQuestionsBySec({});
    setFallbackAnswers({});
    setFallbackConfidenceMap({});
    setFallbackActivePass(1);
    setFallbackPassSeconds({ 1: 0, 2: 0, 3: 0 });
    fallbackPassEnterAtRef.current = Date.now();
    setFallbackResultAttempt(null);
    setFallbackPaperCraftSession(null);
    setBannerError(null);

    try {
      const res = await fetch(`/api/tracks/${track.id}/mock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate",
          stageId: resolvedStageId,
          mode,
          questionCountPerSection: 3,
        }),
      });
      const data = (await res.json()) as {
        questionsBySectionId?: Record<string, QuickMockQuestion[]>;
        error?: string;
      };
      if (!res.ok || !data.questionsBySectionId) {
        throw new Error(data.error || "Unable to generate mock simulation.");
      }
      setFallbackQuestionsBySec(data.questionsBySectionId);
      setFallbackStartedAt(Date.now());
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Failed to start mock simulation."
      );
      setFallbackMockOpen(false);
    } finally {
      setFallbackLoading(false);
    }
  }

  const switchFallbackPass = useCallback(
    (nextPass: 1 | 2 | 3) => {
      const now = Date.now();
      const delta =
        fallbackPassEnterAtRef.current !== null
          ? Math.max(0, Math.round((now - fallbackPassEnterAtRef.current) / 1000))
          : 0;
      const current = fallbackActivePass;
      setFallbackPassSeconds((prev) => ({
        ...prev,
        [current]: prev[current] + delta,
      }));
      fallbackPassEnterAtRef.current = now;
      setFallbackActivePass(nextPass);
    },
    [fallbackActivePass]
  );

  async function handleSubmitFallbackMock() {
    setFallbackSubmitting(true);
    setBannerError(null);
    try {
      const nowMs = Date.now();
      const tailPassDelta =
        fallbackPassEnterAtRef.current !== null
          ? Math.max(0, Math.round((nowMs - fallbackPassEnterAtRef.current) / 1000))
          : 0;
      const finalPassSeconds = {
        1: fallbackPassSeconds[1] + (fallbackActivePass === 1 ? tailPassDelta : 0),
        2: fallbackPassSeconds[2] + (fallbackActivePass === 2 ? tailPassDelta : 0),
        3: fallbackPassSeconds[3] + (fallbackActivePass === 3 ? tailPassDelta : 0),
      };
      setFallbackPassSeconds(finalPassSeconds);

      const responsesBySectionId: Record<
        string,
        Record<string, { questionId: string; answerText?: string; numericalValue?: number }>
      > = {};

      for (const [secId, qs] of Object.entries(fallbackQuestionsBySec)) {
        responsesBySectionId[secId] = {};
        for (const q of qs) {
          const val = fallbackAnswers[secId]?.[q.id] ?? "";
          if (q.modality === "numerical_tolerance") {
            const num = val.trim() ? Number(val) : undefined;
            responsesBySectionId[secId][q.id] = {
              questionId: q.id,
              answerText: val,
              ...(typeof num === "number" && Number.isFinite(num)
                ? { numericalValue: num }
                : {}),
            };
          } else {
            responsesBySectionId[secId][q.id] = {
              questionId: q.id,
              answerText: val,
            };
          }
        }
      }

      const durationUsedSec = Math.max(
        1,
        Math.round((Date.now() - fallbackStartedAt) / 1000)
      );

      const res = await fetch(`/api/tracks/${track.id}/mock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit",
          stageId: fallbackMockStageId,
          mode: fallbackMockMode,
          durationUsedSec,
          questionsBySectionId: fallbackQuestionsBySec,
          responsesBySectionId,
        }),
      });
      const data = (await res.json()) as {
        attempt?: ExamMockAttempt;
        stageResult?: {
          sectionResults?: Array<{
            sectionId: string;
            questionResults?: Array<{
              questionId: string;
              outcome: "correct" | "partial" | "wrong" | "blank";
            }>;
          }>;
        };
        error?: string;
      };
      if (!res.ok || !data.attempt) {
        throw new Error(data.error || "Failed to score mock attempt.");
      }
      setAttempts((prev) => [data.attempt!, ...prev]);
      setFallbackResultAttempt(data.attempt);

      // Build Paper-Craft Telemetry & auto-open Corrective Actions for Dangerous Misconceptions / wrong clusters
      const outcomeByQId = new Map<string, "correct" | "partial" | "wrong" | "blank">();
      for (const sr of data.stageResult?.sectionResults ?? []) {
        for (const qr of sr.questionResults ?? []) {
          outcomeByQId.set(qr.questionId, qr.outcome);
        }
      }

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

      const totalQs = Object.values(fallbackQuestionsBySec).reduce(
        (sum, arr) => sum + arr.length,
        0
      );
      const perQSec = totalQs > 0 ? Math.max(1, Math.round(durationUsedSec / totalQs)) : 30;
      const defaultNodeId =
        activeFocusNodeId ?? phase66RoiSummary?.topRoiNodes?.[0]?.nodeId ?? null;

      for (const [secId, qs] of Object.entries(fallbackQuestionsBySec)) {
        const sec = sections.find((s) => s.id === secId);
        const rules = sec ? parseScoring(sec.scoring_rules_json) : null;
        const cMarks = rules?.correct_marks ?? 1;
        const wPen = Math.abs(rules?.wrong_penalty ?? 0);
        const bPen = Math.abs(rules?.blank_penalty ?? 0);

        for (const q of qs) {
          const outcome = outcomeByQId.get(q.id);
          const rawAns = fallbackAnswers[secId]?.[q.id] ?? "";
          const isBlank =
            outcome === "blank" || (!outcome && !rawAns.trim());
          const isCorrect =
            isBlank ? null : outcome === "correct" || outcome === "partial";
          const conf = fallbackConfidenceMap[q.id] ?? "fifty_fifty";
          const qOrigin: QuestionOriginBadge = q.questionOrigin ?? "ai_generated";

          if (!isBlank && isCorrect === false && conf === "sure_shot") {
            dangerousCount += 1;
          }
          if (isBlank && bPen > 0) {
            blankTrapCount += 1;
          }

          craftResponses.push({
            isCorrect,
            isBlank,
            confidence: conf,
            elapsedSec: perQSec,
            questionOrigin: qOrigin,
            correctMarks: cMarks,
            wrongPenalty: wPen,
            blankPenalty: bPen,
            syllabusNodeId: q.syllabusNodeId ?? defaultNodeId,
          });
        }
      }

      try {
        const craftRes = await fetch(`/api/tracks/${track.id}/paper-craft`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stageId: fallbackMockStageId,
            mockAttemptId: data.attempt.id,
            pass1Seconds: finalPassSeconds[1],
            pass2Seconds: finalPassSeconds[2],
            pass3Seconds: finalPassSeconds[3],
            responses: craftResponses,
          }),
        });
        if (craftRes.ok) {
          const craftJson = (await craftRes.json()) as {
            session?: PaperCraftTelemetry;
          };
          if (craftJson.session) {
            setFallbackPaperCraftSession(craftJson.session);
          }
        }

        if (dangerousCount > 0) {
          await fetch(`/api/tracks/${track.id}/corrective-actions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              stageId: fallbackMockStageId,
              syllabusNodeId: defaultNodeId,
              sourceAttemptId: data.attempt.id,
              errorBucket: "concept_decay",
              rootCauseNote: `${dangerousCount} Sure-Shot + Incorrect Dangerous Misconception(s) flagged in ${fallbackMockMode.replace(/_/g, " ")} mock.`,
            }),
          });
        } else if (blankTrapCount > 0) {
          await fetch(`/api/tracks/${track.id}/corrective-actions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              stageId: fallbackMockStageId,
              syllabusNodeId: defaultNodeId,
              sourceAttemptId: data.attempt.id,
              errorBucket: "strategy_time_trap",
              rootCauseNote: `${blankTrapCount} blank penalty item(s) lost marks in ${fallbackMockMode.replace(/_/g, " ")} mock.`,
            }),
          });
        }
      } catch {
        // non-blocking paper-craft / corrective hook
      }

      setPhase67RefreshNonce((n) => n + 1);
      setBannerNotice(
        `Mock attempt scored: ${data.attempt.raw_score ?? 0}${
          data.attempt.max_score ? ` / ${data.attempt.max_score}` : ""
        }`
      );
      await onTrackUpdated?.();
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Failed to submit mock attempt."
      );
    } finally {
      setFallbackSubmitting(false);
    }
  }

  const addMsPanelId = `${baseId}-add-ms-panel`;
  const hasAdaptiveStage = stages.some(
    (s) => s.stage_kind === "adaptive" || s.timer_mode === "per_module_adaptive"
  );

  const completedMilestones = milestones.filter((m) => m.is_completed).length;
  const openRisksAll = phase66Risks.filter((r) => r.status === "open");
  const isSupplyGapRiskItem = (r: CriticalRiskItem): boolean =>
    String(r.risk_kind || "").toLowerCase().includes("supply_gap") ||
    String(r.risk_kind || "").toLowerCase() === "zero_source" ||
    /0[- ]*sources?|supply\s*gap|need\s*study\s*material/i.test(
      `${r.risk_kind ?? ""} ${r.title ?? ""}`
    );
  const openSupplyRiskCount = openRisksAll.filter(isSupplyGapRiskItem).length;
  const effectiveSupplyGapCount =
    syllabusSummary?.supplyGapCount ?? openSupplyRiskCount;
  const openOtherRisks = openRisksAll.filter((r) => !isSupplyGapRiskItem(r));
  const projectedMarks =
    typeof phase66RoiSummary?.overallProjectedScore === "number"
      ? Math.round(phase66RoiSummary.overallProjectedScore * 10) / 10
      : 0;

  return (
    <div className="space-y-4">
      {/* Compact Command Header (Always Visible) */}
      <section className="rounded-2xl border border-[#e5dfd5] bg-white px-4 py-3.5 sm:px-5">
        <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="rounded-full border border-amber-200 bg-[#fff7ed] px-2 py-0.5 font-semibold uppercase tracking-wider text-[#9a3412]">
                Exam Track
              </span>
              <span
                title={mounted ? formatDaysLeft(track.target_date) : track.target_date || "Exam Scheduled"}
                className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-semibold text-[#1c1917]"
              >
                {mounted
                  ? formatDaysShort(track.target_date)
                  : track.target_date || "Scheduled"}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-medium text-[#57534e]">
                <Clock className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                {track.daily_minutes}m/day
              </span>
              <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 font-mono font-semibold text-[#0f766e]">
                Projected {projectedMarks} / Target {targetSplitSummary.sumTarget}
              </span>
            </div>

            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h1 className="font-serif text-xl font-medium tracking-tight text-[#1c1917] sm:text-2xl">
                {track.title}
              </h1>
              <span className="text-xs text-[#57534e]">
                {commandFocusCue.phaseLabel}
                {commandFocusCue.weakSectionTitle && (
                  <>
                    {" · "}Focus:{" "}
                    <strong className="text-[#9a3412]">
                      {commandFocusCue.weakSectionTitle}
                      {commandFocusCue.weakSectionPct !== null
                        ? ` (${commandFocusCue.weakSectionPct}%)`
                        : ""}
                    </strong>
                  </>
                )}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => triggerMock(activeStage?.id ?? null, "full_stage")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12]"
            >
              <Play className="h-3.5 w-3.5" />
              Launch Stage Mock
            </button>
            <button
              type="button"
              onClick={() => setRedSheetModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-2.5 py-1.5 text-xs font-semibold text-[#0f766e] hover:bg-teal-100"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
              Red Sheet &amp; Audio
            </button>
            <button
              type="button"
              onClick={() => setPivotModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-[#fff7ed] px-2.5 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-amber-100"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Calibrate / Pivot
            </button>
            <button
              type="button"
              disabled={scoutingNotice}
              onClick={() => void handleScoutNow()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#1c1917] hover:bg-[#faf8f5] disabled:opacity-50"
            >
              {scoutingNotice && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Scout Dates
            </button>
          </div>
        </div>

        {/* Compact 4-Tile KPI Strip */}
        <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#f3efe9] pt-2.5 sm:grid-cols-4">
          <div className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5">
            <span className="text-[11px] font-medium text-[#78716c]">
              Study Coverage
            </span>
            <span className="font-mono text-sm font-bold text-[#9a3412]">
              {readinessStats.avgStudy}%
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5">
            <span className="text-[11px] font-medium text-[#78716c]">
              Verified Mastery
            </span>
            <span className="font-mono text-sm font-bold text-[#0f766e]">
              {readinessStats.avgVerified}%
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5">
            <span className="text-[11px] font-medium text-[#78716c]">
              Supply Coverage
            </span>
            <span className="font-mono text-sm font-bold text-[#1c1917]">
              {syllabusSummary
                ? `${syllabusSummary.suppliedNodes}/${syllabusSummary.leafNodes}`
                : "--"}
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5">
            <span className="text-[11px] font-medium text-[#78716c]">
              Mocks / Milestones
            </span>
            <span className="font-mono text-sm font-bold text-[#1c1917]">
              {attempts.length} / {completedMilestones}/{milestones.length}
            </span>
          </div>
        </div>

        {/* 4-Tab Navigation Strip */}
        <nav
          role="tablist"
          aria-label="Exam Command Center views"
          className="mt-3 flex flex-wrap gap-1.5 border-t border-[#f3efe9] pt-2.5"
        >
          {(
            [
              { key: "today", label: "Today" },
              {
                key: "syllabus",
                label: "Syllabus & Materials",
                badge:
                  effectiveSupplyGapCount > 0
                    ? `${effectiveSupplyGapCount} gaps`
                    : undefined,
              },
              {
                key: "practice",
                label: "Practice & Mocks",
                badge: attempts.length > 0 ? `${attempts.length}` : undefined,
              },
              { key: "plan", label: "Plan & Settings" },
            ] as Array<{ key: DashboardTabKey; label: string; badge?: string }>
          ).map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                id={`tab-${tab.key}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`panel-${tab.key}`}
                onClick={() => handleSelectTab(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? "border-[#9a3412] bg-[#9a3412] text-white"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:border-[#d6cbbd] hover:bg-white hover:text-[#1c1917]"
                }`}
              >
                <span>{tab.label}</span>
                {tab.badge && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                      active
                        ? "bg-white/20 text-white"
                        : "border border-[#e5dfd5] bg-white text-[#9a3412]"
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </section>

      {bannerError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800"
        >
          {bannerError}
        </div>
      )}
      {bannerNotice && (
        <div
          role="status"
          className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-2.5 text-xs text-[#0f766e]"
        >
          {bannerNotice}
        </div>
      )}

      {/* Official Exam Scout Diff Confirmation Banner (auto-hidden when empty) */}
      <OfficialNoticeDiffBanner
        trackId={track.id}
        diffs={noticeDiffs}
        scouting={scoutingNotice}
        portalStatus={scoutPortalStatus}
        warnings={scoutWarnings}
        onScoutNow={handleScoutNow}
        onResolved={async () => {
          await loadPhase65Feeds();
          await onTrackUpdated?.();
        }}
        onTrackUpdated={onTrackUpdated}
      />

      {/* Source Conflict Resolution Banner (auto-hidden when empty) */}
      {trackConflicts.length > 0 && (
        <SourceConflictBanner
          trackId={track.id}
          conflicts={trackConflicts}
          onResolved={() => {
            setSyllabusRefreshNonce((n) => n + 1);
            void loadPhase65Feeds();
          }}
        />
      )}

      {/* TAB 1: TODAY */}
      {activeTab === "today" && (
        <div
          id="panel-today"
          role="tabpanel"
          aria-labelledby="tab-today"
          className="space-y-4"
        >
          <div className="overflow-hidden rounded-2xl border border-[#e5dfd5] bg-[#faf8f5]">
            <NextBestActionBar
              plan={null}
              phase66Context={phase66NextActionContext}
              activeSessionSeconds={activeTime.activeSeconds}
              isPaused={activeTime.isPaused}
              pauseReason={activeTime.pauseReason}
              onRefresh={() => {
                setPhase66RefreshNonce((n) => n + 1);
                setPhase67RefreshNonce((n) => n + 1);
              }}
            />
          </div>

          {/* Compact Risk & Supply Alert Bar */}
          {(effectiveSupplyGapCount > 0 ||
            openOtherRisks.length > 0 ||
            caSubjects.length > 0) && (
            <section
              aria-label="Supply and cadence alert summary"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/90 bg-[#fffaf3] px-3.5 py-2.5 text-xs"
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <AlertTriangle
                  className="h-3.5 w-3.5 shrink-0 text-[#9a3412]"
                  aria-hidden="true"
                />
                {effectiveSupplyGapCount > 0 && (
                  <span className="font-medium text-[#1c1917]">
                    {effectiveSupplyGapCount} high-weight syllabus{" "}
                    {effectiveSupplyGapCount === 1
                      ? "topic needs"
                      : "topics need"}{" "}
                    study material (0 sources)
                  </span>
                )}
                {openOtherRisks.map((risk) => (
                  <span
                    key={risk.id}
                    className="rounded-full border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-medium text-[#9a3412]"
                  >
                    {risk.title}
                  </span>
                ))}
                {caSubjects.length > 0 && (
                  <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-[#0f766e]">
                    Current Affairs active
                  </span>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {effectiveSupplyGapCount > 0 && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab("syllabus")}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#9a3412] hover:bg-[#fff7ed]"
                  >
                    Syllabus &amp; Materials
                    <ArrowRight className="h-3 w-3" />
                  </button>
                )}
                {caSubjects.map((caSubj) => (
                  <Link
                    key={caSubj.id}
                    href={`/subjects/${caSubj.id}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0f766e] hover:bg-teal-50"
                  >
                    <Calendar className="h-3 w-3" />
                    CA Calendar
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* Focused Daily Execution Cadence & Effort Strip */}
          <CadenceWorkbench
            trackId={track.id}
            refreshNonce={phase66RefreshNonce}
            onLaunchNode={(nodeId, effortBucket, blockId) => {
              setActiveFocusNodeId(nodeId || null);
              setActiveCadenceBlockId(blockId ?? null);
              setActiveEffortBucket(effortBucket);
              setBannerNotice(
                `Timer & 4-bucket effort ledger synced (${effortBucket} mode).`
              );
            }}
            onOpenPivot={() => setPivotModalOpen(true)}
            onJumpToSyllabus={() => handleSelectTab("syllabus")}
          />
        </div>
      )}

      {/* TAB 2: SYLLABUS & MATERIALS */}
      {activeTab === "syllabus" && (
        <div
          id="panel-syllabus"
          role="tabpanel"
          aria-labelledby="tab-syllabus"
          className="space-y-4"
        >
          {/* Top Action Row & Optional Current Affairs Controls */}
          <section className="flex flex-col gap-3 rounded-2xl border border-[#e5dfd5] bg-white p-4">
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                  Syllabus &amp; Study Workspaces
                </h2>
                <span className="shrink-0 whitespace-nowrap rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
                  {visibleSections.length} {visibleSections.length === 1 ? "section" : "sections"} · {subjectLinks.length} linked
                </span>
              </div>
              {(caSubjects.length > 0 || trackConfig.includeCurrentAffairs) && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#57534e]">
                  <span className="shrink-0 font-medium text-[#0f766e]">
                    {trackConfig.currentAffairs?.window_start ||
                    trackConfig.currentAffairs?.window_end
                      ? `CA Window: ${trackConfig.currentAffairs.window_start || "Start"} → ${trackConfig.currentAffairs.window_end || "Exam"}`
                      : "Daily Current Affairs tracking enabled"}
                  </span>
                  {Array.isArray(trackConfig.currentAffairs?.themes) &&
                    trackConfig.currentAffairs.themes.slice(0, 6).map((theme) => (
                      <span
                        key={theme}
                        className="rounded-full border border-teal-200 bg-teal-50/70 px-2 py-0.5 text-[10px] font-medium text-[#0f766e]"
                      >
                        {theme}
                      </span>
                    ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-[#f3efe9] pt-3">
              {subjects.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setIngestTargetSubjectId(subjects[0].id);
                    setIngestTargetNodeTitle(null);
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0 text-[#9a3412]" />
                  Add Material to Track
                </button>
              )}
              <button
                type="button"
                disabled={mappingSources}
                onClick={() => void handleMapSourcesToSyllabus()}
                className="bg-ink-cta inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
              >
                {mappingSources ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                )}
                Sync Sources to Syllabus
              </button>
              {caSubjects.map((caSubj) => (
                <Link
                  key={caSubj.id}
                  href={`/subjects/${caSubj.id}`}
                  title={`Open ${caSubj.title} Calendar`}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#115e59] sm:max-w-[280px]"
                >
                  <Calendar className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Open {caSubj.title}</span>
                  <span className="shrink-0">Calendar</span>
                </Link>
              ))}
            </div>
          </section>

          {/* Unified Section & Mastery Cards (merged from Linked Workspaces + Sections) */}
          <section className="space-y-3">
            {stages.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {stages.map((st, idx) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setSelectedStageId(st.id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                      activeStage?.id === st.id
                        ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                        : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                    }`}
                  >
                    {idx + 1}. {st.title}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              {visibleSections.map((sec) => {
                const sr = parseScoring(sec.scoring_rules_json);
                const mods = parseModalities(sec.modalities_json);
                const subj = sec.subject_id
                  ? subjectById.get(sec.subject_id)
                  : undefined;
                const studyPct = subj?.study_percent ?? 0;
                const verifiedPct = subj?.verified_percent ?? 0;
                const extraStudyPct = Math.max(0, studyPct - verifiedPct);
                const domain = subj
                  ? DOMAIN_MAP[subj.domain_category] || DOMAIN_MAP.other
                  : null;
                const exemptCheckId = `${baseId}-exempt-${sec.id}`;
                const sectionNodes = sec.subject_id
                  ? syllabusLeafNodesBySubjectId.get(sec.subject_id) ?? []
                  : [];
                const topicsExpanded = Boolean(expandedSectionTopics[sec.id]);
                const avgMaturityNum =
                  sectionNodes.length > 0
                    ? Math.round(
                        (sectionNodes.reduce(
                          (sum, n) => sum + (n.maturity_level ?? 0),
                          0
                        ) /
                          sectionNodes.length) *
                          10
                      ) / 10
                    : 0;

                return (
                  <article
                    key={sec.id}
                    className={`flex flex-col justify-between rounded-2xl border p-4 transition-colors ${
                      sec.is_exempt
                        ? "border-teal-200 bg-teal-50/30"
                        : "border-[#e5dfd5] bg-white"
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="text-sm font-semibold text-[#1c1917] sm:text-base">
                              {sec.title}
                            </h3>
                            {sec.is_exempt && (
                              <span className="rounded-full border border-teal-300 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                                Exempted
                              </span>
                            )}
                            {sr.is_qualifying_only && (
                              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                                Qualifying Only
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-[#57534e]">
                            {sec.question_count && (
                              <span>{sec.question_count} Qs</span>
                            )}
                            {sec.marks_weight && (
                              <span>· {sec.marks_weight} Marks</span>
                            )}
                            {sec.section_duration_minutes && (
                              <span>· {sec.section_duration_minutes}m lock</span>
                            )}
                            <span>· M{avgMaturityNum} avg</span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1">
                          <input
                            id={exemptCheckId}
                            type="checkbox"
                            checked={sec.is_exempt}
                            disabled={busyId === `exempt-${sec.id}`}
                            onChange={() => handleToggleExemption(sec)}
                            className="h-3.5 w-3.5 accent-[#0f766e]"
                          />
                          <label
                            htmlFor={exemptCheckId}
                            className="cursor-pointer text-[11px] font-medium text-[#1c1917]"
                          >
                            Exempt
                          </label>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1.5 text-[10px]">
                        {mods.map((m) => (
                          <span
                            key={m}
                            className="rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 font-medium text-[#1c1917]"
                          >
                            {MODALITY_LABELS[m] || m}
                          </span>
                        ))}
                        <span className="rounded border border-amber-200 bg-[#fff7ed] px-1.5 py-0.5 font-semibold text-[#9a3412]">
                          +{sr.correct_marks} / -{sr.wrong_penalty}
                          {sr.blank_penalty > 0
                            ? ` / -${sr.blank_penalty} blank`
                            : ""}
                        </span>
                        <span className="rounded border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[#57534e]">
                          {SCALE_LABELS[sr.scale_transform || "raw"]}
                        </span>
                      </div>

                      {subj ? (
                        <div className="space-y-2 rounded-xl border border-[#f3efe9] bg-[#faf8f5] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <BookOpen
                                className="h-3.5 w-3.5 shrink-0 text-[#9a3412]"
                                aria-hidden="true"
                              />
                              <span className="truncate text-xs font-semibold text-[#1c1917]">
                                {subj.title}
                              </span>
                              {domain && (
                                <span
                                  className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] ${domain.badgeClass}`}
                                >
                                  {domain.label}
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 text-[11px] font-medium text-[#57534e]">
                              {studyPct}% studied ·{" "}
                              <strong className="text-[#0f766e]">
                                {verifiedPct}% verified
                              </strong>
                            </span>
                          </div>

                          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]">
                            {verifiedPct > 0 && (
                              <div
                                className="h-full bg-[#0f766e]"
                                style={{ width: `${verifiedPct}%` }}
                              />
                            )}
                            {extraStudyPct > 0 && (
                              <div
                                className="h-full bg-amber-500"
                                style={{ width: `${extraStudyPct}%` }}
                              />
                            )}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                            <span className="text-[11px] text-[#57534e]">
                              {subj.total_chunks ?? 0} chunks ·{" "}
                              {subj.needs_review_chunks ?? 0} review
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setIngestTargetSubjectId(subj.id);
                                  setIngestTargetNodeTitle(sec.title);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                              >
                                <Upload className="h-3 w-3 text-[#9a3412]" />
                                + Upload Material
                              </button>
                              {subj.subject_mode === "current_affairs" && (
                                <Link
                                  href={`/subjects/${subj.id}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 py-1 text-[11px] font-semibold text-[#0f766e] hover:bg-teal-100"
                                >
                                  <Calendar className="h-3 w-3" />
                                  CA Calendar
                                </Link>
                              )}
                              <Link
                                href={`/subjects/${subj.id}`}
                                className="inline-flex items-center gap-1 rounded-md bg-[#1c1917] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#292524]"
                              >
                                Open Subject
                                <ArrowRight className="h-3 w-3" />
                              </Link>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-[#faf8f5]/60 px-3 py-2 text-xs text-[#57534e]">
                          No subject workspace linked to this section yet.
                        </div>
                      )}

                      {sectionNodes.length > 0 && (
                        <div>
                          <button
                            type="button"
                            aria-expanded={topicsExpanded}
                            onClick={() =>
                              setExpandedSectionTopics((prev) => ({
                                ...prev,
                                [sec.id]: !prev[sec.id],
                              }))
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:border-[#d6cbbd] hover:bg-white"
                          >
                            {topicsExpanded ? (
                              <ChevronUp className="h-3 w-3 text-[#9a3412]" />
                            ) : (
                              <ChevronDown className="h-3 w-3 text-[#9a3412]" />
                            )}
                            Expand Topics ({sectionNodes.length})
                          </button>

                          {topicsExpanded && (
                            <ul className="mt-2 space-y-1.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-2.5">
                              {sectionNodes.map((n) => (
                                <li
                                  key={n.id}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-medium text-[#1c1917]">
                                        {n.title}
                                      </span>
                                      <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#57534e]">
                                        M{n.maturity_level}
                                      </span>
                                      <span
                                        className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                                          (n.source_count ?? 0) === 0
                                            ? "border-amber-200 bg-amber-50 text-[#9a3412]"
                                            : "border-teal-200 bg-teal-50 text-[#0f766e]"
                                        }`}
                                      >
                                        {(n.source_count ?? 0) === 0
                                          ? "0 sources · Supply Gap"
                                          : `${n.source_count} sources`}
                                      </span>
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const targetSubjId =
                                        n.subject_id ||
                                        sec.subject_id ||
                                        subjects[0]?.id;
                                      if (targetSubjId) {
                                        setIngestTargetSubjectId(targetSubjId);
                                        setIngestTargetNodeTitle(n.title);
                                      }
                                    }}
                                    className="shrink-0 rounded border border-[#d6cbbd] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-semibold text-[#1c1917] hover:bg-[#f3efe9]"
                                  >
                                    + Upload
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          {/* Collapsible Official Syllabus Graph (collapsed by default) */}
          <SyllabusSupplyGapTree
            trackId={track.id}
            stages={stages.map((s) => ({ id: s.id, title: s.title }))}
            refreshNonce={syllabusRefreshNonce}
            onSelectNodeForStudy={(node: SyllabusNodeWithRelations) => {
              const targetSubjId = node.subject_id || subjects[0]?.id;
              if (targetSubjId) {
                router.push(`/subjects/${targetSubjId}`);
              }
            }}
            onUploadForNode={(node: SyllabusNodeWithRelations) => {
              const targetSubjId = node.subject_id || subjects[0]?.id;
              if (targetSubjId) {
                setIngestTargetSubjectId(targetSubjId);
                setIngestTargetNodeTitle(node.title);
              } else {
                setBannerError("No study subject linked to this track yet.");
              }
            }}
            onInspectNodeProvenance={(node, link) => {
              void handleInspectNodeProvenance(node, link);
            }}
          />
        </div>
      )}

      {/* TAB 3: PRACTICE & MOCKS */}
      {activeTab === "practice" && (
        <div
          id="panel-practice"
          role="tabpanel"
          aria-labelledby="tab-practice"
          className="space-y-4"
        >
          {/* Mock & Drill Launch Bar */}
          <section className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#e5dfd5] bg-white p-4">
            <div>
              <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                Practice, Mocks &amp; Revision Studio
              </h2>
              <p className="text-xs text-[#57534e]">
                Launch full timed stages, targeted sectional sets, or compile a 1-page rapid revision Red Sheet.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => triggerMock(activeStage?.id ?? null, "full_stage")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12]"
              >
                <Play className="h-3.5 w-3.5" />
                Launch Stage Mock
              </button>
              <button
                type="button"
                onClick={() => triggerMock(activeStage?.id ?? null, "sectional")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-semibold text-[#1c1917] hover:bg-[#faf8f5]"
              >
                <Layers className="h-3.5 w-3.5 text-[#9a3412]" />
                Sectional Drill
              </button>
              {hasAdaptiveStage && (
                <button
                  type="button"
                  onClick={() =>
                    triggerMock(activeStage?.id ?? null, "adaptive_sim")
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-amber-100"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Adaptive Sim
                </button>
              )}
              {caSubjects.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    triggerMock(activeStage?.id ?? null, "ca_date_range")
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-[#0f766e] hover:bg-teal-100"
                >
                  <Calendar className="h-3.5 w-3.5" />
                  CA Date-Range Mock
                </button>
              )}
              <button
                type="button"
                onClick={() => setRedSheetModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-[#0f766e] hover:bg-teal-100"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                Red Sheet &amp; Audio Studio
              </button>
            </div>
          </section>

          {/* Unified Performance & Autopsy Card with Sub-Tabs */}
          <section className="space-y-4 rounded-2xl border border-[#e5dfd5] bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f3efe9] pb-3">
              <div className="flex items-center gap-2">
                <BarChart3
                  className="h-4 w-4 text-[#9a3412]"
                  aria-hidden="true"
                />
                <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                  Performance &amp; Autopsy
                </h2>
              </div>

              <div
                role="tablist"
                aria-label="Performance and autopsy views"
                className="flex flex-wrap gap-1.5"
              >
                {(
                  [
                    { key: "actions", label: "Corrective Actions" },
                    { key: "autopsy", label: "Paper-Craft Autopsy" },
                    {
                      key: "trends",
                      label: `Score Trends & Error Log (${allLoggedErrors.length})`,
                    },
                  ] as Array<{ key: PracticeSubTabKey; label: string }>
                ).map((sub) => {
                  const active = practiceSubTab === sub.key;
                  return (
                    <button
                      key={sub.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setPracticeSubTab(sub.key)}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                        active
                          ? "border-[#1c1917] bg-[#1c1917] text-white"
                          : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:bg-white hover:text-[#1c1917]"
                      }`}
                    >
                      {sub.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {practiceSubTab === "actions" && (
              <CorrectiveActionsBoard
                trackId={track.id}
                refreshNonce={phase67RefreshNonce}
                onActionVerified={() => {
                  setPhase66RefreshNonce((n) => n + 1);
                  setPhase67RefreshNonce((n) => n + 1);
                  setSyllabusRefreshNonce((n) => n + 1);
                }}
              />
            )}

            {practiceSubTab === "autopsy" && (
              <PaperCraftAutopsyPanel
                key={`craft-summary-${phase67RefreshNonce}`}
                trackId={track.id}
                compact
              />
            )}

            {practiceSubTab === "trends" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {trendSummary.bestPct !== null && (
                      <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                        Best Score: {trendSummary.bestPct}%
                      </span>
                    )}
                    {trendSummary.last5AvgPct !== null && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                        Last-5 Avg: {trendSummary.last5AvgPct}%
                      </span>
                    )}
                    <span className="text-[11px] text-[#57534e]">
                      {attempts.length} recorded{" "}
                      {attempts.length === 1 ? "attempt" : "attempts"}
                    </span>
                  </div>

                  {allLoggedErrors.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setErrorCauseFilter("all")}
                        className={`rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
                          errorCauseFilter === "all"
                            ? "border-[#1c1917] bg-[#1c1917] text-white"
                            : "border-[#d6cbbd] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                        }`}
                      >
                        All Errors ({allLoggedErrors.length})
                      </button>
                      {(Object.keys(CAUSE_DISPLAY) as ErrorCauseTag[]).map(
                        (causeKey) => {
                          const count = allLoggedErrors.filter(
                            (e) => e.cause === causeKey
                          ).length;
                          if (count === 0) return null;
                          const active = errorCauseFilter === causeKey;
                          return (
                            <button
                              key={causeKey}
                              type="button"
                              onClick={() => setErrorCauseFilter(causeKey)}
                              className={`rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
                                active
                                  ? "border-[#9a3412] bg-[#9a3412] text-white"
                                  : "border-[#d6cbbd] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                              }`}
                            >
                              {CAUSE_DISPLAY[causeKey].label} ({count})
                            </button>
                          );
                        }
                      )}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* Scale-Aware Score Trajectory */}
                  <div className="space-y-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/50 p-3.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                      Scale-Aware Score Trends
                    </h3>
                    {trendEntries.length === 0 ? (
                      <p className="py-4 text-center text-xs text-[#57534e]">
                        Run your first Stage Mock or Sectional Drill to chart score trajectories.
                      </p>
                    ) : (
                      <>
                        <div className="rounded-lg border border-[#e5dfd5] bg-white p-2.5">
                          <svg
                            viewBox="0 0 420 110"
                            role="img"
                            aria-label="Mock attempt score trajectory"
                            className="h-24 w-full"
                          >
                            <line
                              x1="16"
                              y1="92"
                              x2="404"
                              y2="92"
                              stroke="#d6cbbd"
                              strokeWidth="1"
                            />
                            <line
                              x1="16"
                              y1="20"
                              x2="404"
                              y2="20"
                              stroke="#e5dfd5"
                              strokeDasharray="3 3"
                              strokeWidth="1"
                            />
                            {trendEntries.length > 1 && (
                              <polyline
                                fill="none"
                                stroke="#9a3412"
                                strokeWidth="2.5"
                                points={trendEntries
                                  .map((pt, i) => {
                                    const x =
                                      16 +
                                      (i / Math.max(1, trendEntries.length - 1)) *
                                        388;
                                    const y = 92 - (pt.normPercent / 100) * 72;
                                    return `${x},${y}`;
                                  })
                                  .join(" ")}
                              />
                            )}
                            {trendEntries.map((pt, i) => {
                              const x =
                                trendEntries.length === 1
                                  ? 210
                                  : 16 + (i / (trendEntries.length - 1)) * 388;
                              const y = 92 - (pt.normPercent / 100) * 72;
                              return (
                                <g key={pt.attempt.id}>
                                  <circle
                                    cx={x}
                                    cy={y}
                                    r="4.5"
                                    fill={
                                      pt.attempt.qualified === false
                                        ? "#be123c"
                                        : "#0f766e"
                                    }
                                    stroke="#ffffff"
                                    strokeWidth="1.5"
                                  />
                                  <text
                                    x={x}
                                    y={Math.max(12, y - 8)}
                                    textAnchor="middle"
                                    fontSize="9"
                                    fill="#1c1917"
                                    fontWeight="600"
                                  >
                                    {pt.displayScore}
                                  </text>
                                </g>
                              );
                            })}
                          </svg>
                        </div>

                        <div className="space-y-1.5">
                          {attempts.slice(0, 5).map((att) => {
                            const bd = parseAttemptBreakdown(
                              att.section_breakdown_json
                            );
                            const stageSecs = att.stage_id
                              ? (sectionsByStageId.get(att.stage_id) ?? [])
                              : sections;
                            const scale: ScaleTransform =
                              bd.scaleTransform ||
                              parseScoring(
                                stageSecs[0]?.scoring_rules_json || "{}"
                              ).scale_transform ||
                              "raw";
                            const stageName =
                              (att.stage_id
                                ? stageById.get(att.stage_id)?.title
                                : null) || "Mock Attempt";

                            return (
                              <div
                                key={att.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                              >
                                <div>
                                  <span className="font-semibold text-[#1c1917]">
                                    {stageName}
                                  </span>
                                  <span className="ml-1.5 text-[11px] text-[#57534e]">
                                    {att.created_at.slice(0, 10)} ·{" "}
                                    {att.raw_score ?? 0}
                                    {att.max_score !== null
                                      ? `/${att.max_score}`
                                      : ""}
                                    {att.scaled_score !== null
                                      ? ` (${SCALE_LABELS[scale]}: ${att.scaled_score})`
                                      : ""}
                                  </span>
                                </div>
                                {att.qualified !== null && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                      att.qualified
                                        ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                                        : "border-rose-200 bg-rose-50 text-rose-800"
                                    }`}
                                  >
                                    {att.qualified ? (
                                      <CheckCircle2 className="h-3 w-3" />
                                    ) : (
                                      <XCircle className="h-3 w-3" />
                                    )}
                                    {att.qualified ? "Qualified" : "Below Cutoff"}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Post-Mock Error Log */}
                  <div className="space-y-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/50 p-3.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                      Post-Mock Error Log ({allLoggedErrors.length})
                    </h3>
                    {allLoggedErrors.length === 0 ? (
                      <p className="py-4 text-center text-xs text-[#57534e]">
                        Tag missed or blank items after any mock (&quot;Conceptual Gap&quot;, &quot;Misread Rule&quot;, &quot;Time Pressure&quot;, &quot;Left Blank&quot;) to review weak spots here.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {allLoggedErrors
                          .filter(
                            (entry) =>
                              errorCauseFilter === "all" ||
                              entry.cause === errorCauseFilter
                          )
                          .slice(0, 10)
                          .map((entry) => {
                            const meta = CAUSE_DISPLAY[entry.cause];
                            return (
                              <div
                                key={`${entry.attemptId}-${entry.sectionId}-${entry.questionId}`}
                                className="rounded-lg border border-[#e5dfd5] bg-white p-2.5 text-xs"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-semibold text-[#1c1917]">
                                    {entry.sectionTitle}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${meta.badgeClass}`}
                                    >
                                      {meta.label}
                                    </span>
                                    <span className="text-[10px] text-[#78716c]">
                                      {entry.attemptCreatedAt.slice(0, 10)}
                                    </span>
                                  </div>
                                </div>
                                {entry.promptExcerpt && (
                                  <p className="mt-1 text-[11px] italic text-[#57534e]">
                                    {entry.promptExcerpt}
                                  </p>
                                )}
                                {entry.note && (
                                  <p className="mt-1 font-medium text-[#1c1917]">
                                    Fix / Rule: {entry.note}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Compact 2x3 Coaching Skills Grid */}
          <CoachingSkillsDock
            trackId={track.id}
            refreshNonce={phase67RefreshNonce}
          />
        </div>
      )}

      {/* TAB 4: PLAN & SETTINGS */}
      {activeTab === "plan" && (
        <div
          id="panel-plan"
          role="tabpanel"
          aria-labelledby="tab-plan"
          className="space-y-5"
        >
          {/* Backward Prep Cycle & Stage Pipeline */}
          <div className="space-y-4">
            <PrepPhaseTimeline
              trackId={track.id}
              refreshNonce={phase66RefreshNonce}
            />
            <ExamTimelineStrip
              stages={stages}
              milestones={milestones}
              targetDate={track.target_date}
              selectedStageId={activeStage?.id ?? null}
              onSelectStage={(sid) => setSelectedStageId(sid)}
            />
          </div>

          {/* Objective Accountability Tree */}
          <ObjectiveHierarchyPanel
            trackId={track.id}
            refreshNonce={phase66RefreshNonce}
            onOpenPivot={() => setPivotModalOpen(true)}
          />

          {/* Target Score Split & Selection Gatekeeper */}
          {visibleSections.some((s) => !s.is_exempt) && (
            <section className="rounded-2xl border border-[#e5dfd5] bg-white p-5">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Target
                      className="h-4 w-4 text-[#9a3412]"
                      aria-hidden="true"
                    />
                    <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                      Target Score Split &amp; Selection Gatekeeper
                    </h2>
                    {activeGateRules?.shortlist_ratio && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                        {formatShortlistLabel(activeGateRules.shortlist_ratio)}
                      </span>
                    )}
                    {activeGateRules?.qualifying_min_percent !== null &&
                      activeGateRules?.qualifying_min_percent !== undefined && (
                        <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                          Min Qualifying: {activeGateRules.qualifying_min_percent}%
                        </span>
                      )}
                    {activeGateRules && (
                      <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                        {activeGateRules.counts_toward_merit
                          ? "Counts Toward Final Merit"
                          : "Qualifying Filter Only"}
                      </span>
                    )}
                    <span className="rounded-full border border-[#d6cbbd] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-semibold text-[#1c1917]">
                      Target Total: {targetSplitSummary.sumTarget} /{" "}
                      {targetSplitSummary.sumMax}
                    </span>
                    <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                      Recent-5 Avg:{" "}
                      {targetSplitSummary.recent5AvgTotal !== null
                        ? `${targetSplitSummary.recent5AvgTotal} / ${targetSplitSummary.sumMax}`
                        : "--"}
                    </span>
                  </div>
                  <p className="text-xs text-[#57534e]">
                    Set per-section mark targets and track where recent mocks land against each benchmark.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busyId === "save-targets"}
                  onClick={() => void handleSaveTargetScores()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
                >
                  {busyId === "save-targets" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Save Target Benchmarks
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {visibleSections
                  .filter((s) => !s.is_exempt)
                  .map((sec) => {
                    const sr = parseScoring(sec.scoring_rules_json);
                    const maxMarks =
                      sec.marks_weight && sec.marks_weight > 0
                        ? sec.marks_weight
                        : (sec.question_count || 10) * (sr.correct_marks || 1);
                    const targetVal = resolvedTargetScores[sec.id] ?? 0;
                    const latest = latestSectionScores.get(sec.id);
                    const latestScaled =
                      latest && latest.maxScore > 0
                        ? Math.round(
                            (latest.rawScore / latest.maxScore) * maxMarks * 10
                          ) / 10
                        : null;
                    const delta =
                      latestScaled !== null
                        ? Math.round((latestScaled - targetVal) * 10) / 10
                        : null;
                    const inputId = `${baseId}-target-${sec.id}`;

                    return (
                      <div
                        key={sec.id}
                        className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3.5 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <label
                            htmlFor={inputId}
                            className="font-semibold text-[#1c1917]"
                          >
                            {sec.title}
                          </label>
                          <span className="text-[11px] text-[#78716c]">
                            Max {maxMarks}
                          </span>
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[#57534e]">
                            Target marks
                          </span>
                          <input
                            id={inputId}
                            type="number"
                            min={0}
                            max={Math.max(1000, maxMarks * 2)}
                            step={0.5}
                            value={targetVal}
                            onChange={(e) => {
                              const val = Math.max(
                                0,
                                Number(e.target.value) || 0
                              );
                              setTargetScoreDrafts((prev) => ({
                                ...prev,
                                [sec.id]: val,
                              }));
                            }}
                            className="w-20 rounded-lg border border-[#d6cbbd] bg-white px-2 py-1 text-right font-mono text-xs font-semibold text-[#1c1917]"
                          />
                        </div>
                        <div className="mt-2 flex items-center justify-between text-[11px]">
                          <span className="text-[#57534e]">
                            Latest mock scaled:
                          </span>
                          {latestScaled !== null ? (
                            <span
                              className={`font-semibold ${
                                delta !== null && delta >= 0
                                  ? "text-[#0f766e]"
                                  : "text-[#9a3412]"
                              }`}
                            >
                              {latestScaled}/{maxMarks} (
                              {delta !== null && delta >= 0
                                ? `+${delta}`
                                : delta}
                              )
                            </span>
                          ) : (
                            <span className="text-[#78716c]">No attempt yet</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            </section>
          )}

          {/* Multi-Session Attempt Windows & Timeline Milestones */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <AttemptWindowsManager
              trackId={track.id}
              stages={stages.map((s) => ({ id: s.id, title: s.title }))}
              refreshNonce={phase66RefreshNonce}
              onUpdated={() => {
                setPhase66RefreshNonce((n) => n + 1);
                void onTrackUpdated?.();
              }}
            />

            <section className="space-y-3 rounded-2xl border border-[#e5dfd5] bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Target
                    className="h-4 w-4 text-[#0f766e]"
                    aria-hidden="true"
                  />
                  <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                    Timeline Milestones &amp; Checkpoints
                  </h2>
                </div>
                <button
                  type="button"
                  aria-expanded={showAddMilestone}
                  aria-controls={addMsPanelId}
                  onClick={() => setShowAddMilestone((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Milestone
                </button>
              </div>

              {showAddMilestone && (
                <form
                  id={addMsPanelId}
                  onSubmit={handleAddMilestone}
                  className="grid grid-cols-1 gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3 sm:grid-cols-3"
                >
                  <div className="sm:col-span-3">
                    <label
                      htmlFor={`${baseId}-new-ms-title`}
                      className="mb-1 block text-[11px] font-medium text-[#57534e]"
                    >
                      Milestone Title
                    </label>
                    <input
                      id={`${baseId}-new-ms-title`}
                      type="text"
                      required
                      value={msTitle}
                      onChange={(e) => setMsTitle(e.target.value)}
                      placeholder="e.g., Complete full-length timed mock #3"
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${baseId}-new-ms-date`}
                      className="mb-1 block text-[11px] font-medium text-[#57534e]"
                    >
                      Date
                    </label>
                    <input
                      id={`${baseId}-new-ms-date`}
                      type="date"
                      required
                      value={msDate}
                      onChange={(e) => setMsDate(e.target.value)}
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${baseId}-new-ms-badge`}
                      className="mb-1 block text-[11px] font-medium text-[#57534e]"
                    >
                      Badge
                    </label>
                    <select
                      id={`${baseId}-new-ms-badge`}
                      value={msBadge}
                      onChange={(e) =>
                        setMsBadge(e.target.value as MilestoneBadgeType)
                      }
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                    >
                      <option value="personal">Personal</option>
                      <option value="milestone">Milestone</option>
                      <option value="official">Official</option>
                      <option value="expected">Expected</option>
                    </select>
                  </div>
                  <div className="flex items-end justify-end">
                    <button
                      type="submit"
                      disabled={busyId === "add-ms"}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
                    >
                      {busyId === "add-ms" && (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      )}
                      Save
                    </button>
                  </div>
                </form>
              )}

              {milestones.length === 0 ? (
                <p className="text-xs text-[#57534e]">
                  No timeline milestones added yet.
                </p>
              ) : (
                <ul className="space-y-2">
                  {milestones.map((m) => {
                    const checkId = `${baseId}-ms-check-${m.id}`;
                    return (
                      <li
                        key={m.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/60 px-3 py-2"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <input
                            id={checkId}
                            type="checkbox"
                            checked={m.is_completed}
                            disabled={busyId === `ms-${m.id}`}
                            onChange={() => handleToggleMilestone(m)}
                            className="h-4 w-4 shrink-0 rounded border-[#d6cbbd] accent-[#0f766e]"
                          />
                          <label
                            htmlFor={checkId}
                            className={`cursor-pointer truncate text-xs font-medium ${
                              m.is_completed
                                ? "text-[#78716c] line-through"
                                : "text-[#1c1917]"
                            }`}
                          >
                            {m.title}
                          </label>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${
                              BADGE_PILL_CLASSES[m.badge_type] ||
                              BADGE_PILL_CLASSES.milestone
                            }`}
                          >
                            {m.badge_type}
                          </span>
                          <span className="text-[11px] text-[#57534e]">
                            {m.event_date}
                          </span>
                          <button
                            type="button"
                            aria-label={`Delete milestone ${m.title}`}
                            onClick={() => handleDeleteMilestone(m.id)}
                            className="rounded p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}

      {/* Built-in Fallback Quick Mock Modal (used when onLaunchMock prop is omitted) */}
      <ModalDialog
        open={fallbackMockOpen}
        onClose={() => setFallbackMockOpen(false)}
        title={`Mock Simulation — ${fallbackMockMode.replace(/_/g, " ")}`}
        subtitle="Pass 1/2/3 pacing, Confidence calibration, Origin provenance & instant Paper-Craft Autopsy."
        maxWidthClass="max-w-3xl"
      >
        {fallbackLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#57534e]">
            <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
            Generating stage questions from linked study materials…
          </div>
        ) : fallbackResultAttempt && fallbackPaperCraftSession ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-3 text-xs">
              <div>
                <div className="font-semibold text-[#0f766e]">
                  Mock Scored: {fallbackResultAttempt.raw_score ?? 0}
                  {fallbackResultAttempt.max_score
                    ? ` / ${fallbackResultAttempt.max_score}`
                    : ""}
                </div>
                <p className="text-[11px] text-[#57534e]">
                  Paper-craft telemetry saved and Dangerous Misconceptions synced to Corrective Actions.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFallbackMockOpen(false)}
                className="rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292524]"
              >
                Done &amp; Return to Dashboard
              </button>
            </div>
            <PaperCraftAutopsyPanel
              trackId={track.id}
              session={fallbackPaperCraftSession}
            />
          </div>
        ) : (
          <div className="space-y-4">
            {/* Pass 1 / Pass 2 / Pass 3 Pacing Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs">
              <span className="font-semibold text-[#57534e]">
                Pass Pacing Mode:
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { pass: 1 as const, label: "Pass 1: Sure-Shot Sweep" },
                    { pass: 2 as const, label: "Pass 2: 50-50 Elimination" },
                    { pass: 3 as const, label: "Pass 3: Final Verification" },
                  ]
                ).map((item) => (
                  <button
                    key={item.pass}
                    type="button"
                    onClick={() => switchFallbackPass(item.pass)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      fallbackActivePass === item.pass
                        ? "border-[#9a3412] bg-[#9a3412] text-white"
                        : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {Object.entries(fallbackQuestionsBySec).map(([secId, qs]) => {
              const secTitle =
                sections.find((s) => s.id === secId)?.title || "Section";
              return (
                <div key={secId} className="space-y-3">
                  <h3 className="border-b border-[#e5dfd5] pb-1 text-xs font-semibold uppercase tracking-wide text-[#9a3412]">
                    {secTitle} ({qs.length})
                  </h3>
                  {qs.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      Section exempted or no questions generated.
                    </p>
                  ) : (
                    qs.map((q, qIdx) => {
                      const qOrigin: QuestionOriginBadge =
                        q.questionOrigin ?? "ai_generated";
                      const originMeta = ORIGIN_BADGE_DISPLAY[qOrigin];
                      const chosenConf = fallbackConfidenceMap[q.id];
                      return (
                        <div
                          key={q.id}
                          className="space-y-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-[11px] font-bold text-[#9a3412]">
                              Q{qIdx + 1} · {MODALITY_LABELS[q.modality] ?? q.modality}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${originMeta.className}`}
                            >
                              {originMeta.label}
                            </span>
                          </div>
                          {q.passageMarkdown && (
                            <div className="rounded-lg border border-[#e5dfd5] bg-white p-2 text-[11px] text-[#57534e]">
                              {q.passageMarkdown}
                            </div>
                          )}
                          <div className="font-medium text-[#1c1917]">
                            {qIdx + 1}. {q.promptMarkdown}
                          </div>
                          {Array.isArray(q.options) && q.options.length > 0 ? (
                            <div className="space-y-1">
                              {q.options.map((opt, oIdx) => {
                                const optId = `${baseId}-fq-${q.id}-${oIdx}`;
                                return (
                                  <div
                                    key={optId}
                                    className="flex items-center gap-2"
                                  >
                                    <input
                                      id={optId}
                                      type="radio"
                                      name={`fq-${q.id}`}
                                      value={opt}
                                      checked={
                                        fallbackAnswers[secId]?.[q.id] === opt
                                      }
                                      onChange={() =>
                                        setFallbackAnswers((prev) => ({
                                          ...prev,
                                          [secId]: {
                                            ...(prev[secId] ?? {}),
                                            [q.id]: opt,
                                          },
                                        }))
                                      }
                                      className="h-3.5 w-3.5 accent-[#9a3412]"
                                    />
                                    <label
                                      htmlFor={optId}
                                      className="text-xs text-[#1c1917]"
                                    >
                                      {opt}
                                    </label>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <div>
                              <label
                                htmlFor={`${baseId}-fq-txt-${q.id}`}
                                className="sr-only"
                              >
                                Response for question {qIdx + 1}
                              </label>
                              <textarea
                                id={`${baseId}-fq-txt-${q.id}`}
                                rows={2}
                                value={fallbackAnswers[secId]?.[q.id] ?? ""}
                                onChange={(e) =>
                                  setFallbackAnswers((prev) => ({
                                    ...prev,
                                    [secId]: {
                                      ...(prev[secId] ?? {}),
                                      [q.id]: e.target.value,
                                    },
                                  }))
                                }
                                placeholder="Type your response..."
                                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs"
                              />
                            </div>
                          )}

                          {/* 1-Tap Confidence Selector */}
                          <div className="flex flex-wrap items-center gap-1.5 border-t border-[#e5dfd5] pt-2">
                            <span className="text-[11px] font-medium text-[#57534e]">
                              Confidence:
                            </span>
                            {CONFIDENCE_TIER_OPTIONS.map((opt) => {
                              const active = chosenConf === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() =>
                                    setFallbackConfidenceMap((prev) => ({
                                      ...prev,
                                      [q.id]: opt.value,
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
                        </div>
                      );
                    })
                  )}
                </div>
              );
            })}

            <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-3">
              <button
                type="button"
                onClick={() => setFallbackMockOpen(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={fallbackSubmitting}
                onClick={handleSubmitFallbackMock}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-50"
              >
                {fallbackSubmitting && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Submit &amp; Score Mock
              </button>
            </div>
          </div>
        )}
      </ModalDialog>

      {ingestTargetSubjectId && (
        <IngestModal
          open={Boolean(ingestTargetSubjectId)}
          onClose={() => {
            setIngestTargetSubjectId(null);
            setIngestTargetNodeTitle(null);
          }}
          subjectId={ingestTargetSubjectId}
          onIngested={() => {
            const subId = ingestTargetSubjectId;
            setIngestTargetSubjectId(null);
            setIngestTargetNodeTitle(null);
            // Non-blocking auto-mapping of newly ingested material to official syllabus_nodes
            void handleMapSourcesToSyllabus(subId ? [subId] : undefined);
            void onTrackUpdated?.();
          }}
          onMissingApiKey={() => {
            setBannerError(
              ingestTargetNodeTitle
                ? `Add an AI key in Settings if using Vision OCR for "${ingestTargetNodeTitle}" (manual/text/standard PDF works offline).`
                : "Add an AI key in Settings to use AI ingestion tools."
            );
          }}
        />
      )}

      <ProvenanceDiffDrawer
        open={provenanceDrawer.open}
        onClose={() =>
          setProvenanceDrawer((prev) => ({ ...prev, open: false }))
        }
        title={provenanceDrawer.title}
        rawText={provenanceDrawer.rawText}
        cleanedText={provenanceDrawer.cleanedText}
        sourcePageRef={provenanceDrawer.sourcePageRef}
        provenanceLayer={provenanceDrawer.provenanceLayer}
        provenanceType={provenanceDrawer.provenanceType}
        isVerified={provenanceDrawer.isVerified}
      />

      <DynamicPivotModal
        open={pivotModalOpen}
        onClose={() => setPivotModalOpen(false)}
        trackId={track.id}
        onApplied={() => {
          setPhase66RefreshNonce((n) => n + 1);
          setPhase67RefreshNonce((n) => n + 1);
          setSyllabusRefreshNonce((n) => n + 1);
          setBannerNotice(
            "Dynamic pivot revision applied — new objective version created non-destructively."
          );
          void onTrackUpdated?.();
        }}
      />

      <RedSheetStudioModal
        open={redSheetModalOpen}
        onClose={() => setRedSheetModalOpen(false)}
        trackId={track.id}
        trackTitle={track.title}
        initialNodeId={activeFocusNodeId}
      />
    </div>
  );
}
