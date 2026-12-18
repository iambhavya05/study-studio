"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BookOpen,
  CalendarDays,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Edit3,
  FilePlus2,
  FileText,
  GraduationCap,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Lightbulb,
  Loader2,
  Maximize2,
  MessageCircleQuestion,
  Mic,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  RotateCcw,
  Scale,
  ScanText,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
} from "lucide-react";
import { TopBar } from "./TopBar";
import { SettingsModal } from "./SettingsModal";
import { SearchModal } from "./SearchModal";
import { SubjectModal } from "./SubjectModal";
import { IngestModal } from "./IngestModal";
import { MarkdownView } from "./MarkdownView";
import { VisualPlayer } from "./VisualPlayer";
import { EvaluateTab } from "./EvaluateTab";
import { SubjectDashboard } from "./SubjectDashboard";
import { ChunkAudioBar } from "./ChunkAudioBar";
import { LiveVoiceDrawer } from "./LiveVoiceDrawer";
import { InterviewSimulator } from "./InterviewSimulator";
import { SidebarSourceGroups } from "./SidebarSourceGroups";
import { StudyMaterialManagerDrawer } from "./StudyMaterialManagerDrawer";
import { YouTubeStudyPlayer } from "./YouTubeStudyPlayer";
import { JourneyPlannerView } from "./JourneyPlannerView";
import { MediaGalleryPanel } from "./MediaGalleryPanel";
import { StudioContentManager } from "./StudioContentManager";
import { ChunkDwellTracker } from "./ChunkDwellTracker";
import { SocraticTutorDrawer } from "./SocraticTutorDrawer";
import { LiveLectureRecorder } from "./LiveLectureRecorder";
import { CurrentAffairsCalendarView } from "./CurrentAffairsCalendarView";
import { CaTestGeneratorModal } from "./CaTestGeneratorModal";
import { computeSubjectProgress } from "@/lib/progress";
import {
  VisualizeSplitButton,
  type VisualizeRunParams,
} from "./VisualizeSplitButton";
import { VisualRegenerateBar } from "./VisualRegenerateBar";
import { VibgyorHighlightToolbar } from "./VibgyorHighlightToolbar";
import { HighlightPopover } from "./HighlightPopover";
import { HighlightsBrowser } from "./HighlightsBrowser";
import { ExamSidebar } from "./exam/ExamSidebar";
import { ProvenanceReader } from "./exam/ProvenanceReader";
import { RightExamTools } from "./exam/RightExamTools";
import { NextBestActionBar } from "./exam/NextBestActionBar";
import { NlsatMockRunner } from "./exam/NlsatMockRunner";
import { ExamAnalyticsDashboard } from "./exam/ExamAnalyticsDashboard";
import { BlueprintSetupModal } from "./exam/BlueprintSetupModal";
import { useActiveTimeTracker } from "@/hooks/useActiveTimeTracker";
import { useLayoutPrefs } from "@/hooks/useLayoutPrefs";
import type {
  ConfidenceLevel,
  ErrorCategory,
  ExamProfile,
  LearningNode,
  NextBestAction,
  NextBestActionItem,
  NodeEdge,
  ProvenanceBlock,
  TimeActivityType,
  VerifiedMCQDraft,
} from "@/lib/exam/types";
import {
  applyHighlightsToDom,
  createHighlightAnchorFromRange,
  type HighlightAnchorData,
} from "@/lib/highlights/anchor";
import { DOMAIN_MAP, LANGUAGE_MODES, LANGUAGE_MODE_MAP } from "@/lib/domains";
import type {
  Anomaly,
  AppSettings,
  BloomLevel,
  Chunk,
  ChunkStatus,
  DoubtMessage,
  Evaluation,
  Explanation,
  LanguageMode,
  Note,
  Source,
  Subject,
  SubjectDashboardData,
  VisualExplanation,
} from "@/lib/types";
import type {
  HighlightRecord,
  StudyMaterial,
  VibgyorColor,
  VisualizePreset,
} from "@/types/study-studio-v4";
import type { LinkedTrackBreadcrumb } from "@/lib/tracks/queries";
import type {
  KnowledgeGap,
  ObjectiveWithMetrics,
  UserProfile,
  VideoBookmark,
  VideoWatchState,
} from "@/types/study-studio-v5";
import type { CaTestFilter } from "@/types/study-studio-v6";

type CompanionTab =
  | "explanations"
  | "visuals"
  | "media"
  | "doubts"
  | "notes"
  | "anomalies";
type MainView =
  | "reader"
  | "mock_simulator"
  | "mistake_notebook"
  | "analytics_time"
  | "calendar"
  | "journey"
  | "studio"
  | "evaluate"
  | "dashboard"
  | "subject_anomalies"
  | "subject_notes"
  | "subject_highlights";
type MobilePane = "outline" | "reader" | "companion";

interface StudyWorkspaceProps {
  initialSubject: Subject;
  initialSources: Source[];
  initialChunks: Chunk[];
  initialAnomalies: Anomaly[];
  initialNotes: Note[];
  initialEvaluations: Evaluation[];
  initialDashboard: SubjectDashboardData;
  initialSettings: AppSettings;
  initialMaterials?: StudyMaterial[];
  initialHighlights?: HighlightRecord[];
  initialVideoStates?: VideoWatchState[];
  initialVideoBookmarks?: VideoBookmark[];
  initialObjectives?: ObjectiveWithMetrics[];
  initialLinkedTracks?: LinkedTrackBreadcrumb[];
  requestedChunkId?: string;
  initialUser?: UserProfile | null;
  userCount?: number;
}

export function StudyWorkspace({
  initialSubject,
  initialSources,
  initialChunks,
  initialAnomalies,
  initialNotes,
  initialEvaluations,
  initialDashboard,
  initialSettings,
  initialMaterials = [],
  initialHighlights = [],
  initialVideoStates = [],
  initialVideoBookmarks = [],
  initialObjectives = [],
  initialLinkedTracks = [],
  requestedChunkId,
  initialUser,
  userCount,
}: StudyWorkspaceProps) {
  const router = useRouter();

  const [subject, setSubject] = useState<Subject>(initialSubject);
  const [sources, setSources] = useState<Source[]>(initialSources);
  const [chunks, setChunks] = useState<Chunk[]>(initialChunks);
  const [materials, setMaterials] =
    useState<StudyMaterial[]>(initialMaterials);
  const [highlights, setHighlights] =
    useState<HighlightRecord[]>(initialHighlights);
  const [videoStates, setVideoStates] =
    useState<VideoWatchState[]>(initialVideoStates);
  const [videoBookmarks, setVideoBookmarks] =
    useState<VideoBookmark[]>(initialVideoBookmarks);
  const [objectives, setObjectives] =
    useState<ObjectiveWithMetrics[]>(initialObjectives);
  const [linkedTracks, setLinkedTracks] =
    useState<LinkedTrackBreadcrumb[]>(initialLinkedTracks);
  const [videoSeekRequest, setVideoSeekRequest] = useState<{
    seconds: number;
    nonce: number;
  } | null>(null);
  const [videoPlayerCollapsed, setVideoPlayerCollapsed] = useState(false);
  const [videoSuggestedChunkId, setVideoSuggestedChunkId] = useState<
    string | null
  >(null);
  const [evaluatePrefill, setEvaluatePrefill] = useState<{
    chunkIds: string[];
    bloomLevels: BloomLevel[];
    title?: string;
    nonce: number;
  } | null>(null);
  const [interviewPrefill, setInterviewPrefill] = useState<{
    chunkIds: string[];
    bloomLevels: BloomLevel[];
    nonce: number;
  } | null>(null);
  const [subjectAnomalies, setSubjectAnomalies] =
    useState<Anomaly[]>(initialAnomalies);
  const [subjectNotes, setSubjectNotes] = useState<Note[]>(initialNotes);
  const [evaluations, setEvaluations] =
    useState<Evaluation[]>(initialEvaluations);
  const [dashboard, setDashboard] =
    useState<SubjectDashboardData>(initialDashboard);
  const [selectedEvaluationId, setSelectedEvaluationId] = useState<
    string | null
  >(null);
  const [evaluateSubMode, setEvaluateSubMode] = useState<
    "written" | "interview"
  >("written");
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    null
  );
  const [liveVoiceOpen, setLiveVoiceOpen] = useState(false);
  const [activeTtsParaIdx, setActiveTtsParaIdx] = useState<number | null>(null);
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [mediaRefreshNonce, setMediaRefreshNonce] = useState(0);
  const [companionRefreshNonce, setCompanionRefreshNonce] = useState(0);
  const [showDwellHeatmap, setShowDwellHeatmap] = useState(true);
  const [tutorOpen, setTutorOpen] = useState(false);
  const [tutorInitialPrompt, setTutorInitialPrompt] = useState<string | null>(
    null
  );
  const [lectureRecorderOpen, setLectureRecorderOpen] = useState(false);
  const [gapRefreshNonce, setGapRefreshNonce] = useState(0);

  // Active chunk selection
  const initialActiveId = useMemo(() => {
    if (
      requestedChunkId &&
      initialChunks.some((c) => c.id === requestedChunkId)
    ) {
      return requestedChunkId;
    }
    if (
      initialSubject.active_chunk_id &&
      initialChunks.some((c) => c.id === initialSubject.active_chunk_id)
    ) {
      return initialSubject.active_chunk_id;
    }
    return initialChunks[0]?.id || null;
  }, [requestedChunkId, initialChunks, initialSubject.active_chunk_id]);

  const [activeChunkId, setActiveChunkId] = useState<string | null>(
    initialActiveId
  );

  // Per-chunk companion data
  const [explanations, setExplanations] = useState<Explanation[]>([]);
  const [visuals, setVisuals] = useState<VisualExplanation[]>([]);
  const [doubts, setDoubts] = useState<DoubtMessage[]>([]);
  const [chunkAnomalies, setChunkAnomalies] = useState<Anomaly[]>([]);
  const [chunkNotes, setChunkNotes] = useState<Note[]>([]);
  const [loadingChunkData, setLoadingChunkData] = useState(false);

  // Layout & modals
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mainView, setMainView] = useState<MainView>(
    !requestedChunkId && initialSubject.subject_mode === "current_affairs"
      ? "calendar"
      : "reader"
  );
  const [caCalendarNonce, setCaCalendarNonce] = useState(0);
  const [caTestOpen, setCaTestOpen] = useState(false);
  const [caTestPrefill, setCaTestPrefill] =
    useState<Partial<CaTestFilter> | null>(null);
  const [companionTab, setCompanionTab] =
    useState<CompanionTab>("explanations");
  const [mobilePane, setMobilePane] = useState<MobilePane>("reader");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [editSubjectOpen, setEditSubjectOpen] = useState(false);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [materialManagerOpen, setMaterialManagerOpen] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);

  // Chunk inline editing
  const [editingChunk, setEditingChunk] = useState(false);
  const [editChapterTitle, setEditChapterTitle] = useState("");
  const [editTopicTitle, setEditTopicTitle] = useState("");
  const [editContentMd, setEditContentMd] = useState("");
  const [savingChunkEdit, setSavingChunkEdit] = useState(false);

  // Text selection & highlight popover state
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const readerProseRef = useRef<HTMLDivElement>(null);
  const pendingScrollHighlightIdRef = useRef<string | null>(null);
  const [selectionState, setSelectionState] = useState<{
    text: string;
    top: number;
    left: number;
    mode: "actions" | "anomaly_form";
    anchor: HighlightAnchorData | null;
  } | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(
    null
  );
  const [selectedHighlightPopover, setSelectedHighlightPopover] = useState<{
    highlightId: string;
    anchorRect: { top: number; left: number };
  } | null>(null);
  const [savingHighlight, setSavingHighlight] = useState(false);
  const [explainLang, setExplainLang] = useState<LanguageMode>(
    initialSettings.defaultLanguage || "english"
  );

  // Objective-First Exam OS state
  const [examProfile, setExamProfile] = useState<ExamProfile | null>(null);
  const [examNodes, setExamNodes] = useState<LearningNode[]>([]);
  const [examEdges, setExamEdges] = useState<NodeEdge[]>([]);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [nodeProvenanceBlocks, setNodeProvenanceBlocks] = useState<ProvenanceBlock[]>([]);
  const [nextBestPlan, setNextBestPlan] = useState<NextBestAction | null>(null);
  const [timeByNode, setTimeByNode] = useState<Record<string, number>>({});
  const [blueprintSetupOpen, setBlueprintSetupOpen] = useState(false);
  const [layoutPrefs, updateLayoutPrefs] = useLayoutPrefs();
  const [showNodeProvenance, setShowNodeProvenance] = useState(false);
  const [voicePreset, setVoicePreset] = useState<"standard" | "teach_to_master">(
    "standard"
  );
  const [testOutLoadingNode, setTestOutLoadingNode] = useState<LearningNode | null>(
    null
  );
  const [testOutSession, setTestOutSession] = useState<{
    evaluationId: string;
    node: LearningNode;
    questions: Array<VerifiedMCQDraft & { questionId: string }>;
    selectedOptions: Record<string, number>;
    confidenceByQ: Record<string, ConfidenceLevel>;
    errorByQ: Record<string, ErrorCategory>;
    questionStartedMs: number;
    submitting: boolean;
    result: null | {
      passedTestOut: boolean;
      scorePct: number;
      dangerousMisconceptions: number;
      fsrsState: string;
    };
  } | null>(null);

  // Sync state when server props update under Next.js <Activity>
  const [prevInitialProps, setPrevInitialProps] = useState({
    initialSubject,
    initialSources,
    initialChunks,
    initialAnomalies,
    initialNotes,
    initialEvaluations,
    initialDashboard,
    initialSettings,
    initialMaterials,
    initialHighlights,
    initialVideoStates,
    initialVideoBookmarks,
    initialObjectives,
    requestedChunkId,
  });

  if (
    prevInitialProps.initialSubject !== initialSubject ||
    prevInitialProps.initialSources !== initialSources ||
    prevInitialProps.initialChunks !== initialChunks ||
    prevInitialProps.initialAnomalies !== initialAnomalies ||
    prevInitialProps.initialNotes !== initialNotes ||
    prevInitialProps.initialEvaluations !== initialEvaluations ||
    prevInitialProps.initialDashboard !== initialDashboard ||
    prevInitialProps.initialSettings !== initialSettings ||
    prevInitialProps.initialMaterials !== initialMaterials ||
    prevInitialProps.initialHighlights !== initialHighlights ||
    prevInitialProps.initialVideoStates !== initialVideoStates ||
    prevInitialProps.initialVideoBookmarks !== initialVideoBookmarks ||
    prevInitialProps.initialObjectives !== initialObjectives ||
    prevInitialProps.requestedChunkId !== requestedChunkId
  ) {
    setPrevInitialProps({
      initialSubject,
      initialSources,
      initialChunks,
      initialAnomalies,
      initialNotes,
      initialEvaluations,
      initialDashboard,
      initialSettings,
      initialMaterials,
      initialHighlights,
      initialVideoStates,
      initialVideoBookmarks,
      initialObjectives,
      requestedChunkId,
    });
    if (prevInitialProps.initialSubject !== initialSubject) {
      setSubject(initialSubject);
    }
    if (prevInitialProps.initialSources !== initialSources) {
      setSources(initialSources);
    }
    if (prevInitialProps.initialMaterials !== initialMaterials) {
      setMaterials(initialMaterials);
    }
    if (prevInitialProps.initialHighlights !== initialHighlights) {
      setHighlights(initialHighlights);
    }
    if (prevInitialProps.initialVideoStates !== initialVideoStates) {
      setVideoStates(initialVideoStates);
    }
    if (prevInitialProps.initialVideoBookmarks !== initialVideoBookmarks) {
      setVideoBookmarks(initialVideoBookmarks);
    }
    if (prevInitialProps.initialObjectives !== initialObjectives) {
      setObjectives(initialObjectives);
    }
    if (prevInitialProps.initialChunks !== initialChunks) {
      setChunks(initialChunks);
      setActiveChunkId((curr) => {
        if (
          requestedChunkId &&
          initialChunks.some((c) => c.id === requestedChunkId)
        ) {
          return requestedChunkId;
        }
        if (curr && initialChunks.some((c) => c.id === curr)) return curr;
        return initialSubject.active_chunk_id || initialChunks[0]?.id || null;
      });
    } else if (
      prevInitialProps.requestedChunkId !== requestedChunkId &&
      requestedChunkId &&
      initialChunks.some((c) => c.id === requestedChunkId)
    ) {
      setActiveChunkId(requestedChunkId);
      setSelectionState(null);
    }
    if (prevInitialProps.initialAnomalies !== initialAnomalies) {
      setSubjectAnomalies(initialAnomalies);
    }
    if (prevInitialProps.initialNotes !== initialNotes) {
      setSubjectNotes(initialNotes);
    }
    if (prevInitialProps.initialEvaluations !== initialEvaluations) {
      setEvaluations(initialEvaluations);
    }
    if (prevInitialProps.initialDashboard !== initialDashboard) {
      setDashboard(initialDashboard);
    }
    if (prevInitialProps.initialSettings !== initialSettings) {
      setSettings(initialSettings);
      setExplainLang(initialSettings.defaultLanguage || "english");
    }
  }
  const [explaining, setExplaining] = useState(false);
  const [activeVisualizePreset, setActiveVisualizePreset] = useState<
    VisualizePreset | undefined
  >(undefined);
  const [visualizing, setVisualizing] = useState(false);
  const [anomalyReason, setAnomalyReason] = useState("");
  const [savingAnomaly, setSavingAnomaly] = useState(false);

  // Doubt chat state
  const [doubtInput, setDoubtInput] = useState("");
  const [sendingDoubt, setSendingDoubt] = useState(false);
  const doubtTextareaRef = useRef<HTMLTextAreaElement>(null);

  // Notes state (debounced autosave for primary manual note)
  const [manualNoteId, setManualNoteId] = useState<string | null>(null);
  const [manualNoteDraft, setManualNoteDraft] = useState("");
  const [noteSaveState, setNoteSaveState] = useState<
    "idle" | "saving" | "saved"
  >("idle");
  const [generatingAiNotes, setGeneratingAiNotes] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [ocrLoadingId, setOcrLoadingId] = useState<string | null>(null);
  const handwrittenInputRef = useRef<HTMLInputElement>(null);
  const manualAutosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const lastSavedNoteRef = useRef<{ chunkId: string | null; text: string }>({
    chunkId: null,
    text: "",
  });

  // Subject-level manual note quick add
  const [subjectNoteDraft, setSubjectNoteDraft] = useState("");
  const [addingSubjectNote, setAddingSubjectNote] = useState(false);

  const activeChunk = useMemo(
    () => chunks.find((c) => c.id === activeChunkId) || null,
    [chunks, activeChunkId]
  );

  const activeChunkIndex = useMemo(
    () => chunks.findIndex((c) => c.id === activeChunkId),
    [chunks, activeChunkId]
  );

  const materialMap = useMemo(() => {
    const map: Record<string, StudyMaterial> = {};
    for (const m of materials) {
      map[m.id] = m;
    }
    return map;
  }, [materials]);

  const chunksById = useMemo(() => {
    const map: Record<string, { topic_title: string; chapter_title: string }> =
      {};
    for (const c of chunks) {
      map[c.id] = {
        topic_title: c.topic_title,
        chapter_title: c.chapter_title,
      };
    }
    return map;
  }, [chunks]);

  const activeChunkMaterial = useMemo(() => {
    if (!activeChunk) return undefined;
    const matId = activeChunk.material_id || activeChunk.source_id;
    return matId ? materialMap[matId] : undefined;
  }, [activeChunk, materialMap]);

  const videoStateMap = useMemo(() => {
    const map: Record<string, VideoWatchState> = {};
    for (const vs of videoStates) {
      map[vs.material_id] = vs;
    }
    return map;
  }, [videoStates]);

  const activeVideoMaterialId = useMemo(() => {
    if (!activeChunk || activeChunk.source_type !== "youtube") return null;
    return activeChunk.material_id || activeChunk.source_id;
  }, [activeChunk]);

  const activeVideoState = useMemo(() => {
    if (!activeVideoMaterialId) return null;
    return (
      videoStateMap[activeVideoMaterialId] ||
      activeChunkMaterial?.video_progress ||
      null
    );
  }, [activeVideoMaterialId, videoStateMap, activeChunkMaterial]);

  const activeVideoUrl = useMemo(() => {
    if (!activeChunk || activeChunk.source_type !== "youtube") return "";
    const src = sources.find((s) => s.id === activeChunk.source_id);
    return (
      activeVideoState?.video_url ||
      activeChunkMaterial?.source_ref ||
      src?.original_ref ||
      ""
    );
  }, [activeChunk, activeVideoState, activeChunkMaterial, sources]);

  const activeVideoBookmarks = useMemo(() => {
    if (!activeVideoMaterialId) return [];
    return videoBookmarks.filter(
      (bm) => bm.material_id === activeVideoMaterialId
    );
  }, [videoBookmarks, activeVideoMaterialId]);

  const videoSuggestedChunk = useMemo(() => {
    if (!videoSuggestedChunkId || videoSuggestedChunkId === activeChunkId) {
      return null;
    }
    return chunks.find((c) => c.id === videoSuggestedChunkId) || null;
  }, [videoSuggestedChunkId, activeChunkId, chunks]);

  const isActiveChunkMaterialEnabled = activeChunkMaterial
    ? activeChunkMaterial.is_active
    : true;

  const activeChunkHighlights = useMemo(
    () =>
      activeChunkId
        ? highlights.filter((h) => h.chunk_id === activeChunkId)
        : [],
    [highlights, activeChunkId]
  );

  const activePopoverHighlight = useMemo(() => {
    if (!selectedHighlightPopover) return null;
    return (
      highlights.find((h) => h.id === selectedHighlightPopover.highlightId) ??
      null
    );
  }, [highlights, selectedHighlightPopover]);

  const subjectProgress = useMemo(
    () => computeSubjectProgress(chunks, materials, videoStates),
    [chunks, materials, videoStates]
  );

  const progressStats = useMemo(() => {
    return {
      total: subjectProgress.totalChunks,
      consumed:
        subjectProgress.consumedChunks + subjectProgress.verifiedChunks,
      verified: subjectProgress.verifiedChunks,
      pct: subjectProgress.studyPercent,
    };
  }, [subjectProgress]);

  const domain = DOMAIN_MAP[subject.domain_category] || DOMAIN_MAP.other;

  const liveDashboard = useMemo<SubjectDashboardData>(() => {
    const counts = {
      total: chunks.length,
      unopened: 0,
      in_progress: 0,
      supposedly_consumed: 0,
      needs_review: 0,
      verified: 0,
    };
    for (const c of chunks) {
      counts[c.status] += 1;
    }
    return {
      ...dashboard,
      counts,
      needsReviewChunks: chunks.filter((c) => c.status === "needs_review"),
      openAnomaliesCount: subjectAnomalies.filter((a) => a.status === "open")
        .length,
    };
  }, [dashboard, chunks, subjectAnomalies]);

  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeChunkIdRef = useRef<string | null>(activeChunkId);
  useEffect(() => {
    activeChunkIdRef.current = activeChunkId;
  }, [activeChunkId]);

  const showError = useCallback((msg: string) => {
    setToastError(msg);
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => {
      setToastError((curr) => (curr === msg ? null : curr));
    }, 5500);
  }, []);

  const switchMainView = useCallback(
    (nextView: MainView, nextPane?: MobilePane) => {
      setSelectionState(null);
      setSelectedHighlightPopover(null);
      setMainView(nextView);
      if (nextView === "mock_simulator") {
        updateLayoutPrefs({ studyPulseOpen: false });
      }
      if (nextPane) setMobilePane(nextPane);
    },
    [updateLayoutPrefs]
  );

  const handleToggleFocusMode = useCallback(() => {
    updateLayoutPrefs((prev) => ({ focusMode: !prev.focusMode }));
  }, [updateLayoutPrefs]);

  const handleMockRunningChange = useCallback(
    (running: boolean) => {
      if (running) {
        updateLayoutPrefs({ studyPulseOpen: false });
      }
    },
    [updateLayoutPrefs]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "f"
      ) {
        e.preventDefault();
        handleToggleFocusMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleToggleFocusMode]);

  const refreshSubjectWorkspace = useCallback(async () => {
    const [res, dashRes] = await Promise.all([
      fetch(`/api/subjects/${subject.id}`),
      fetch(`/api/subjects/${subject.id}/dashboard`),
    ]);
    if (res.ok) {
      const data = (await res.json()) as {
        subject: Subject;
        sources: Source[];
        chunks: Chunk[];
        anomalies: Anomaly[];
        notes: Note[];
        materials?: StudyMaterial[];
        highlights?: HighlightRecord[];
        videoStates?: VideoWatchState[];
        videoBookmarks?: VideoBookmark[];
        objectives?: ObjectiveWithMetrics[];
        linkedTracks?: LinkedTrackBreadcrumb[];
      };
      setSubject(data.subject);
      setSources(data.sources);
      setChunks(data.chunks);
      setSubjectAnomalies(data.anomalies);
      setSubjectNotes(data.notes);
      if (data.materials) setMaterials(data.materials);
      if (data.highlights) setHighlights(data.highlights);
      if (data.videoStates) setVideoStates(data.videoStates);
      if (data.videoBookmarks) setVideoBookmarks(data.videoBookmarks);
      if (data.objectives) setObjectives(data.objectives);
      if (data.linkedTracks) setLinkedTracks(data.linkedTracks);
      setActiveChunkId((curr) => {
        if (curr && data.chunks.some((c) => c.id === curr)) return curr;
        return data.subject.active_chunk_id || data.chunks[0]?.id || null;
      });
    }
    if (dashRes.ok) {
      const dashData = (await dashRes.json()) as {
        subject: Subject;
        dashboard: SubjectDashboardData;
      };
      setDashboard(dashData.dashboard);
      setEvaluations(dashData.dashboard.evaluations);
    }
  }, [subject.id]);

  useEffect(() => {
    if (!activeChunkId) return;
    let cancelled = false;
    fetch(`/api/chunks/${activeChunkId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            chunk: Chunk;
            explanations: Explanation[];
            visuals: VisualExplanation[];
            doubts: DoubtMessage[];
            anomalies: Anomaly[];
            notes: Note[];
          } | null
        ) => {
          if (cancelled || !data) return;
          setExplanations(data.explanations);
          setVisuals(data.visuals || []);
          setDoubts(data.doubts);
          setChunkAnomalies(data.anomalies);
          setChunkNotes(data.notes);
          const primaryManual = data.notes.find((n) => n.note_type === "manual");
          setManualNoteId(primaryManual?.id || null);
          const initialNoteText = primaryManual?.content_markdown || "";
          setManualNoteDraft(initialNoteText);
          lastSavedNoteRef.current = {
            chunkId: activeChunkId,
            text: initialNoteText,
          };
          setNoteSaveState("idle");
          setLoadingChunkData(false);
        }
      )
      .catch(() => {
        if (!cancelled) setLoadingChunkData(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeChunkId, companionRefreshNonce]);

  // Sync active TTS paragraph highlight inside reader
  useEffect(() => {
    const article = readerProseRef.current;
    if (!article) return;
    const blocks = article.querySelectorAll("p, blockquote, ul, ol, pre");
    blocks.forEach((el, idx) => {
      if (activeTtsParaIdx !== null && idx === activeTtsParaIdx) {
        el.classList.add("tts-active-para");
      } else {
        el.classList.remove("tts-active-para");
      }
    });
  }, [activeTtsParaIdx, activeChunkId, mainView]);

  // Apply persistent VIBGYOR highlights to rendered chunk prose
  useEffect(() => {
    const proseEl = readerProseRef.current;
    if (!proseEl || mainView !== "reader" || editingChunk || !activeChunk) {
      return;
    }
    return applyHighlightsToDom(proseEl, activeChunkHighlights, activeHighlightId);
  }, [
    activeChunk,
    activeChunkHighlights,
    activeHighlightId,
    mainView,
    editingChunk,
  ]);

  // Scroll jumped highlight mark into view after DOM highlights are applied
  useEffect(() => {
    const targetId = pendingScrollHighlightIdRef.current;
    if (!targetId || mainView !== "reader" || editingChunk) return;
    const proseEl = readerProseRef.current;
    if (!proseEl) return;
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(targetId)
        : targetId.replace(/["\\]/g, "\\$&");
    const markEl = proseEl.querySelector<HTMLElement>(
      `mark[data-highlight-id="${escaped}"]`
    );
    if (markEl) {
      pendingScrollHighlightIdRef.current = null;
      markEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeChunkId, activeChunkHighlights, mainView, editingChunk]);

  // Restore scroll progress when switching chunk
  useEffect(() => {
    const container = readerContainerRef.current;
    if (!container || !activeChunk) return;
    requestAnimationFrame(() => {
      const maxScroll = container.scrollHeight - container.clientHeight;
      if (maxScroll > 0 && activeChunk.scroll_progress > 0) {
        container.scrollTop = Math.round(maxScroll * activeChunk.scroll_progress);
      } else {
        container.scrollTop = 0;
      }
    });
  }, [activeChunkId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Select & persist active chunk
  const selectChunk = useCallback(
    async (chunkId: string) => {
      setSelectionState(null);
      setSelectedHighlightPopover(null);
      setEditingChunk(false);
      setLoadingChunkData(true);
      setMainView("reader");
      setMobilePane("reader");
      setActiveChunkId(chunkId);

      const target = chunks.find((c) => c.id === chunkId);
      const nextStatus: ChunkStatus | undefined =
        target && target.status === "unopened" ? "in_progress" : undefined;

      if (nextStatus) {
        setChunks((prev) =>
          prev.map((c) =>
            c.id === chunkId ? { ...c, status: nextStatus } : c
          )
        );
      }

      await fetch(`/api/chunks/${chunkId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          setAsActive: true,
          ...(nextStatus ? { status: nextStatus } : {}),
        }),
      });
    },
    [chunks]
  );

  const handleVideoStateUpdated = useCallback((next: VideoWatchState) => {
    setVideoStates((prev) => {
      const idx = prev.findIndex((v) => v.material_id === next.material_id);
      if (idx === -1) return [next, ...prev];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
    setMaterials((prev) =>
      prev.map((m) =>
        m.id === next.material_id ? { ...m, video_progress: next } : m
      )
    );
  }, []);

  const handleVideoTimeTick = useCallback(
    (currentSec: number) => {
      if (!activeVideoMaterialId) return;
      const matchingChunk = chunks.find((c) => {
        const matId = c.material_id || c.source_id;
        if (matId !== activeVideoMaterialId) return false;
        if (
          typeof c.media_start_sec === "number" &&
          typeof c.media_end_sec === "number" &&
          c.media_end_sec > c.media_start_sec
        ) {
          return (
            currentSec >= c.media_start_sec && currentSec < c.media_end_sec
          );
        }
        return false;
      });
      if (matchingChunk && matchingChunk.id !== activeChunkId) {
        setVideoSuggestedChunkId(matchingChunk.id);
      } else {
        setVideoSuggestedChunkId(null);
      }
    },
    [activeVideoMaterialId, chunks, activeChunkId]
  );

  const handleSetActiveObjective = useCallback(
    async (objectiveId: string | null) => {
      setSubject((prev) => ({ ...prev, active_objective_id: objectiveId }));
      const res = await fetch(`/api/subjects/${subject.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active_objective_id: objectiveId }),
      });
      if (res.ok) {
        const data = (await res.json()) as { subject: Subject };
        setSubject(data.subject);
      }
    },
    [subject.id]
  );

  const handleTestObjective = useCallback(
    (chunkIds: string[], bloomLevel: BloomLevel, title: string) => {
      setEvaluatePrefill({
        chunkIds,
        bloomLevels: [bloomLevel],
        title: `${title} — Assessment`,
        nonce: Date.now(),
      });
      setEvaluateSubMode("written");
      setSelectedEvaluationId(null);
      switchMainView("evaluate", "reader");
    },
    [switchMainView]
  );

  const handleSimulateObjective = useCallback(
    (chunkIds: string[], bloomLevel: BloomLevel) => {
      setInterviewPrefill({
        chunkIds,
        bloomLevels: [bloomLevel],
        nonce: Date.now(),
      });
      setEvaluateSubMode("interview");
      setSelectedSessionId(null);
      switchMainView("evaluate", "reader");
    },
    [switchMainView]
  );

  const jumpToChunkAndSeek = useCallback(
    (chunkId: string, seekSec?: number) => {
      setVideoSuggestedChunkId(null);
      void selectChunk(chunkId);
      if (typeof seekSec === "number" && Number.isFinite(seekSec) && seekSec >= 0) {
        setVideoSeekRequest({ seconds: seekSec, nonce: Date.now() });
      }
    },
    [selectChunk]
  );

  const handleLaunchTutorForGap = useCallback(
    (gap: KnowledgeGap) => {
      if (gap.chunk_id) {
        void selectChunk(gap.chunk_id);
      }
      setTutorInitialPrompt(
        `Let's practice and diagnose this knowledge gap: ${gap.concept_label}`
      );
      setTutorOpen(true);
    },
    [selectChunk]
  );

  const handleMiniQuizForGap = useCallback(
    (gap: KnowledgeGap) => {
      const targetIds = gap.chunk_id
        ? [gap.chunk_id]
        : chunks.slice(0, 3).map((c) => c.id);
      if (targetIds.length === 0) {
        showError("Ingest or enable a chunk before launching a mini-quiz.");
        return;
      }
      handleTestObjective(targetIds, "apply", gap.concept_label);
    },
    [chunks, handleTestObjective, showError]
  );

  const handleExplainGap = useCallback(
    (gap: KnowledgeGap) => {
      const cid = gap.chunk_id || activeChunkId;
      if (!cid) {
        showError("No chunk linked to this knowledge gap.");
        return;
      }
      void selectChunk(cid);
      void fetch(`/api/chunks/${cid}/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selected_text: gap.concept_label,
          language_mode: explainLang,
        }),
      })
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok) {
            if (data.code === "MISSING_API_KEY") {
              setSettingsOpen(true);
              return;
            }
            throw new Error(data.error || "Failed to explain gap.");
          }
          setCompanionRefreshNonce((n) => n + 1);
          setCompanionTab("explanations");
          setMobilePane("companion");
        })
        .catch((err) => {
          showError(err instanceof Error ? err.message : "Failed to explain gap.");
        });
    },
    [activeChunkId, explainLang, selectChunk, showError]
  );

  // Continuous debounced scroll progress autosave
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
      if (manualAutosaveTimerRef.current)
        clearTimeout(manualAutosaveTimerRef.current);
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    };
  }, []);

  function handleReaderScroll() {
    setSelectionState((prev) => (prev ? null : prev));
    const container = readerContainerRef.current;
    if (!container || !activeChunkId) return;
    const maxScroll = container.scrollHeight - container.clientHeight;
    const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, container.scrollTop / maxScroll)) : 0;

    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    const chunkIdSnapshot = activeChunkId;
    scrollTimerRef.current = setTimeout(() => {
      setChunks((prev) =>
        prev.map((c) =>
          c.id === chunkIdSnapshot ? { ...c, scroll_progress: ratio } : c
        )
      );
      fetch(`/api/chunks/${chunkIdSnapshot}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scroll_progress: ratio, setAsActive: true }),
      }).catch(() => {});
    }, 500);
  }

  // Status toggle ("Mark as Supposedly Consumed" / "Verified")
  async function updateChunkStatus(chunkId: string, status: ChunkStatus) {
    setChunks((prev) =>
      prev.map((c) => (c.id === chunkId ? { ...c, status } : c))
    );
    const res = await fetch(`/api/chunks/${chunkId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) {
      showError("Failed to save chunk status.");
    }
  }

  // Inline chunk editing
  function startEditingChunk() {
    if (!activeChunk) return;
    setEditChapterTitle(activeChunk.chapter_title);
    setEditTopicTitle(activeChunk.topic_title);
    setEditContentMd(activeChunk.content_markdown);
    setEditingChunk(true);
  }

  async function saveChunkEdits(e: React.FormEvent) {
    e.preventDefault();
    if (!activeChunk) return;
    setSavingChunkEdit(true);
    try {
      const res = await fetch(`/api/chunks/${activeChunk.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chapter_title: editChapterTitle.trim() || activeChunk.chapter_title,
          topic_title: editTopicTitle.trim() || activeChunk.topic_title,
          content_markdown: editContentMd,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update chunk.");
      setChunks((prev) =>
        prev.map((c) => (c.id === activeChunk.id ? data.chunk : c))
      );
      setEditingChunk(false);
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to save edit.");
    } finally {
      setSavingChunkEdit(false);
    }
  }

  // Text selection popover detection
  function handleTextSelection() {
    if (editingChunk) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      setSelectionState(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2) {
      setSelectionState(null);
      return;
    }
    const article = readerProseRef.current;
    if (!article || !sel.anchorNode || !article.contains(sel.anchorNode)) {
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return;

    const anchor = createHighlightAnchorFromRange(article, range);
    const left = Math.min(
      Math.max(rect.left + rect.width / 2, 175),
      window.innerWidth - 175
    );
    const top = rect.top > 130 ? rect.top - 10 : rect.bottom + 10;

    setSelectedHighlightPopover(null);
    setActiveHighlightId(null);
    setExplainLang(settings.defaultLanguage || "english");
    setAnomalyReason("");
    setSelectionState({
      text,
      top,
      left,
      mode: "actions",
      anchor,
    });
  }

  function openHighlightPopoverFromMark(markEl: HTMLElement) {
    const highlightId = markEl.getAttribute("data-highlight-id");
    if (!highlightId) return;
    const hl = highlights.find((h) => h.id === highlightId);
    if (!hl) return;
    const rect = markEl.getBoundingClientRect();
    setSelectionState(null);
    setActiveHighlightId(highlightId);
    setSelectedHighlightPopover({
      highlightId,
      anchorRect: {
        top: rect.top,
        left: rect.left + rect.width / 2,
      },
    });
  }

  function handleReaderProseClick(e: React.MouseEvent<HTMLDivElement>) {
    if (editingChunk) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
      return;
    }
    const target = e.target as HTMLElement | null;
    const markEl = target?.closest<HTMLElement>("mark[data-highlight-id]");
    if (!markEl) return;
    openHighlightPopoverFromMark(markEl);
  }

  function handleReaderProseKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (editingChunk) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = e.target as HTMLElement | null;
    const markEl = target?.closest<HTMLElement>("mark[data-highlight-id]");
    if (!markEl) return;
    e.preventDefault();
    openHighlightPopoverFromMark(markEl);
  }

  async function handleCreateHighlight(color: VibgyorColor) {
    if (!activeChunk || !selectionState?.anchor || savingHighlight) return;
    setSavingHighlight(true);
    try {
      const anchor = selectionState.anchor;
      const res = await fetch(`/api/subjects/${subject.id}/highlights`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chunk_id: activeChunk.id,
          color,
          exact_text: anchor.exactText,
          prefix_context: anchor.prefixContext,
          suffix_context: anchor.suffixContext,
          start_offset: anchor.startOffset,
          end_offset: anchor.endOffset,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save highlight.");
      }
      setHighlights((prev) => [data.highlight, ...prev]);
      setActiveHighlightId(data.highlight.id);
      setSelectionState(null);
      window.getSelection()?.removeAllRanges();
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to save highlight."
      );
    } finally {
      setSavingHighlight(false);
    }
  }

  async function handleUpdateHighlight(
    highlightId: string,
    patch: { color?: VibgyorColor; note?: string | null }
  ) {
    setSavingHighlight(true);
    try {
      const res = await fetch(`/api/highlights/${highlightId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update highlight.");
      }
      setHighlights((prev) =>
        prev.map((h) => (h.id === highlightId ? data.highlight : h))
      );
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to update highlight."
      );
    } finally {
      setSavingHighlight(false);
    }
  }

  async function handleDeleteHighlight(highlightId: string) {
    setSavingHighlight(true);
    try {
      const res = await fetch(`/api/highlights/${highlightId}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete highlight.");
      }
      setHighlights((prev) => prev.filter((h) => h.id !== highlightId));
      if (selectedHighlightPopover?.highlightId === highlightId) {
        setSelectedHighlightPopover(null);
      }
      if (activeHighlightId === highlightId) {
        setActiveHighlightId(null);
      }
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to delete highlight."
      );
    } finally {
      setSavingHighlight(false);
    }
  }

  // Highlight -> Explain Simply
  async function handleExplainText(
    chunkId: string,
    selectedText: string,
    overrideLang?: LanguageMode,
    customPrompt?: string
  ) {
    setExplaining(true);
    try {
      const res = await fetch(`/api/chunks/${chunkId}/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selected_text: selectedText,
          language_mode: overrideLang || explainLang,
          ...(customPrompt ? { custom_prompt: customPrompt } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          setSelectionState(null);
          setSelectedHighlightPopover(null);
          setSettingsOpen(true);
          return;
        }
        throw new Error(data.error || "Failed to generate explanation.");
      }
      setExplanations((prev) => [data.explanation, ...prev]);
      setCompanionTab("explanations");
      setMobilePane("companion");
      setSelectionState(null);
      setSelectedHighlightPopover(null);
      window.getSelection()?.removeAllRanges();
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to explain selection."
      );
    } finally {
      setExplaining(false);
    }
  }

  async function handleExplainSelection() {
    if (!activeChunk || !selectionState) return;
    await handleExplainText(activeChunk.id, selectionState.text);
  }

  // One-click or Preset/Custom -> Generate Progressive Visual Explanation
  async function handleRunVisualize(
    params: VisualizeRunParams,
    overrideText?: string
  ) {
    if (!activeChunk || visualizing) return;
    const targetText =
      overrideText ??
      selectionState?.text ??
      activeChunk.content_markdown.slice(0, 1200);

    setActiveVisualizePreset(params.preset);
    setCompanionTab("visuals");
    setMobilePane("companion");
    setSelectionState(null);
    setSelectedHighlightPopover(null);
    window.getSelection()?.removeAllRanges();
    setVisualizing(true);

    try {
      const res = await fetch(`/api/chunks/${activeChunk.id}/visualize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: params.mode,
          preset: params.preset,
          customPrompt: params.customPrompt,
          selectedText: targetText,
          languageMode: explainLang,
          chunkId: activeChunk.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          setSettingsOpen(true);
          return;
        }
        throw new Error(data.error || "Failed to generate visual.");
      }
      setVisuals((prev) => [data.visual, ...prev]);
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to generate visual."
      );
    } finally {
      setVisualizing(false);
    }
  }

  const activeExamNode = useMemo(
    () => examNodes.find((n) => n.id === activeNodeId) ?? null,
    [examNodes, activeNodeId]
  );

  const loadProvenanceBlocks = useCallback(async (nodeId: string | null) => {
    if (!nodeId) {
      setNodeProvenanceBlocks([]);
      return;
    }
    try {
      const res = await fetch(
        `/api/exam/ingest-map?nodeId=${encodeURIComponent(nodeId)}`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const data = (await res.json()) as { blocks?: ProvenanceBlock[] };
        setNodeProvenanceBlocks(data.blocks ?? []);
      }
    } catch {
      // ignore non-critical provenance fetch error
    }
  }, []);

  const refreshExamData = useCallback(
    async (profileIdOverride?: string) => {
      try {
        const bpRes = await fetch("/api/exam/blueprint", { cache: "no-store" });
        if (!bpRes.ok) return;
        const bpData = (await bpRes.json()) as {
          activeProfile?: ExamProfile | null;
          profiles?: ExamProfile[];
        };
        const chosenProfile =
          (profileIdOverride
            ? bpData.profiles?.find((p) => p.id === profileIdOverride)
            : null) ||
          bpData.activeProfile ||
          bpData.profiles?.[0] ||
          null;
        if (!chosenProfile) return;
        setExamProfile(chosenProfile);

        const [nodesRes, plannerRes, timeRes] = await Promise.all([
          fetch(
            `/api/exam/nodes?examProfileId=${encodeURIComponent(chosenProfile.id)}`,
            { cache: "no-store" }
          ),
          fetch(
            `/api/exam/planner?examProfileId=${encodeURIComponent(chosenProfile.id)}`,
            { cache: "no-store" }
          ),
          fetch(
            `/api/exam/time?examProfileId=${encodeURIComponent(chosenProfile.id)}`,
            { cache: "no-store" }
          ),
        ]);

        let nextNodes: LearningNode[] = [];
        if (nodesRes.ok) {
          const nData = (await nodesRes.json()) as {
            nodes?: LearningNode[];
            edges?: NodeEdge[];
          };
          nextNodes = nData.nodes ?? [];
          setExamNodes(nextNodes);
          setExamEdges(nData.edges ?? []);
        }

        let suggestedNodeId: string | null = null;
        if (plannerRes.ok) {
          const pData = (await plannerRes.json()) as NextBestAction;
          setNextBestPlan(pData);
          suggestedNodeId = pData.primary_action?.node?.id ?? null;
        }

        if (timeRes.ok) {
          const tData = (await timeRes.json()) as {
            by_node_minutes?: Record<string, number>;
            byNodeMinutes?: Record<string, number>;
          };
          const nodeMins = tData.by_node_minutes ?? tData.byNodeMinutes;
          if (nodeMins) {
            setTimeByNode(nodeMins);
          }
        }

        const resolvedActiveId =
          activeNodeId && nextNodes.some((n) => n.id === activeNodeId)
            ? activeNodeId
            : suggestedNodeId && nextNodes.some((n) => n.id === suggestedNodeId)
              ? suggestedNodeId
              : nextNodes[0]?.id ?? null;

        if (resolvedActiveId && resolvedActiveId !== activeNodeId) {
          setActiveNodeId(resolvedActiveId);
        }
        await loadProvenanceBlocks(resolvedActiveId);
      } catch {
        // non-blocking bootstrap
      }
    },
    [activeNodeId, loadProvenanceBlocks]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void refreshExamData();
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject.id]);

  const trackedActivity: TimeActivityType =
    liveVoiceOpen || (mainView === "evaluate" && evaluateSubMode === "interview")
      ? "voice"
      : mainView === "evaluate" ||
          mainView === "mock_simulator" ||
          testOutSession !== null
        ? "test"
        : explaining || visualizing || tutorOpen
          ? "ai_assist"
          : mainView === "mistake_notebook" ||
              mainView === "subject_highlights" ||
              mainView === "dashboard"
            ? "revise"
            : "read";

  const activeTime = useActiveTimeTracker({
    examProfileId: examProfile?.id ?? null,
    nodeId: activeNodeId,
    activityType: trackedActivity,
    enabled: Boolean(examProfile?.id),
  });

  async function handleSelectExamNode(nodeId: string) {
    setActiveNodeId(nodeId);
    setTestOutSession(null);
    setShowNodeProvenance(true);
    switchMainView("reader", "reader");
    await loadProvenanceBlocks(nodeId);
  }

  async function handleStartTestOut(node: LearningNode) {
    if (!examProfile) return;
    updateLayoutPrefs({ studyPulseOpen: false });
    setActiveNodeId(node.id);
    setTestOutSession(null);
    setTestOutLoadingNode(node);
    switchMainView("reader", "reader");
    try {
      const res = await fetch("/api/exam/test-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start",
          examProfileId: examProfile.id,
          nodeId: node.id,
          count: 4,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        evaluationId: string;
        node: LearningNode;
        questions: Array<VerifiedMCQDraft & { questionId: string }>;
      };
      if (!res.ok) {
        throw new Error(data.error || "Unable to generate Test-Out diagnostic.");
      }
      const initConf: Record<string, ConfidenceLevel> = {};
      for (const q of data.questions) {
        initConf[q.questionId] = "medium";
      }
      setTestOutSession({
        evaluationId: data.evaluationId,
        node: data.node,
        questions: data.questions,
        selectedOptions: {},
        confidenceByQ: initConf,
        errorByQ: {},
        questionStartedMs: Date.now(),
        submitting: false,
        result: null,
      });
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to start Test-Out diagnostic."
      );
    } finally {
      setTestOutLoadingNode(null);
    }
  }

  async function handleSubmitTestOut() {
    if (!testOutSession || !examProfile || testOutSession.submitting) return;
    setTestOutSession((prev) => (prev ? { ...prev, submitting: true } : prev));
    const perQMs = Math.max(
      1000,
      Math.round(
        (Date.now() - testOutSession.questionStartedMs) /
          Math.max(1, testOutSession.questions.length)
      )
    );
    try {
      const res = await fetch("/api/exam/test-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit",
          evaluationId: testOutSession.evaluationId,
          examProfileId: examProfile.id,
          nodeId: testOutSession.node.id,
          responses: testOutSession.questions.map((q) => ({
            questionId: q.questionId,
            stem: q.question_stem,
            passage: q.passage,
            options: q.options,
            selectedIndex:
              testOutSession.selectedOptions[q.questionId] ?? null,
            correctIndex: q.correct_index,
            questionOrigin: q.question_origin,
            verificationStatus: q.verification_status,
            confidenceLevel: testOutSession.confidenceByQ[q.questionId] ?? "medium",
            errorCategory: testOutSession.errorByQ[q.questionId] ?? null,
            timeSpentMs: perQMs,
          })),
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        passedTestOut: boolean;
        scorePct: number;
        dangerousMisconceptions: number;
        fsrsState: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to grade Test-Out diagnostic.");
      }
      setTestOutSession((prev) =>
        prev
          ? {
              ...prev,
              submitting: false,
              result: {
                passedTestOut: data.passedTestOut,
                scorePct: data.scorePct,
                dangerousMisconceptions: data.dangerousMisconceptions,
                fsrsState: data.fsrsState,
              },
            }
          : prev
      );
      await refreshExamData();
    } catch (err) {
      setTestOutSession((prev) =>
        prev ? { ...prev, submitting: false } : prev
      );
      showError(
        err instanceof Error ? err.message : "Failed to submit Test-Out."
      );
    }
  }

  async function handleExamAwareExplain(
    langMode: LanguageMode,
    customPrompt?: string
  ) {
    setExplainLang(langMode);
    const targetChunk =
      activeChunk ||
      (nodeProvenanceBlocks[0]
        ? chunks.find((c) => c.id === nodeProvenanceBlocks[0].chunk_id) ?? null
        : null) ||
      chunks[0] ||
      null;
    if (!targetChunk) {
      showError("Ingest or select at least one study chunk to generate explanations.");
      return;
    }
    const targetText =
      selectionState?.text?.trim() ||
      activeExamNode?.title ||
      targetChunk.topic_title;
    await handleExplainText(targetChunk.id, targetText, langMode, customPrompt);
  }

  async function handleWhyMattersExam(node: LearningNode) {
    const promptText = `Explain specifically why "${node.title}" matters for ${examProfile?.name || "this target exam"} (Section: ${node.section_key}, Weightage: ${node.exam_weightage}%, Required Bloom Level: ${node.required_bloom_level}). Include common exam traps, scoring relevance, and how examiners frame questions on it.`;
    await handleExamAwareExplain(explainLang, promptText);
  }

  async function handleExecuteNextBestAction(item: NextBestActionItem) {
    if (
      item.recommended_activity === "remediate_prerequisite" &&
      item.prerequisite_node
    ) {
      await handleSelectExamNode(item.prerequisite_node.id);
      return;
    }
    if (
      item.recommended_activity === "test_out" ||
      item.recommended_activity === "quick_drill"
    ) {
      await handleStartTestOut(item.node);
      return;
    }
    await handleSelectExamNode(item.node.id);
  }

  // Highlight -> Ask Doubt
  function handleAskDoubtFromSelection() {
    if (!selectionState) return;
    setDoubtInput(`Regarding: "${selectionState.text}"\n\n`);
    setCompanionTab("doubts");
    setMobilePane("companion");
    setSelectionState(null);
    window.getSelection()?.removeAllRanges();
    setTimeout(() => {
      doubtTextareaRef.current?.focus();
    }, 50);
  }

  // Highlight -> Flag Anomaly
  async function handleSubmitAnomaly(e: React.FormEvent) {
    e.preventDefault();
    if (!activeChunk || !selectionState || !anomalyReason.trim()) return;
    setSavingAnomaly(true);
    try {
      const res = await fetch(`/api/chunks/${activeChunk.id}/anomalies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quoted_text: selectionState.text,
          user_note: anomalyReason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to flag anomaly.");
      setChunkAnomalies((prev) => [data.anomaly, ...prev]);
      setSubjectAnomalies((prev) => [data.anomaly, ...prev]);
      setCompanionTab("anomalies");
      setMobilePane("companion");
      setSelectionState(null);
      setAnomalyReason("");
      window.getSelection()?.removeAllRanges();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to flag anomaly.");
    } finally {
      setSavingAnomaly(false);
    }
  }

  async function toggleAnomalyStatus(anomaly: Anomaly) {
    const next = anomaly.status === "open" ? "resolved" : "open";
    const res = await fetch(`/api/anomalies/${anomaly.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: next }),
    });
    if (res.ok) {
      const { anomaly: updated } = (await res.json()) as { anomaly: Anomaly };
      setChunkAnomalies((prev) =>
        prev.map((a) => (a.id === updated.id ? updated : a))
      );
      setSubjectAnomalies((prev) =>
        prev.map((a) => (a.id === updated.id ? updated : a))
      );
    }
  }

  // Doubt chat submit
  async function handleSendDoubt(e?: React.FormEvent) {
    e?.preventDefault();
    if (!activeChunk || !doubtInput.trim() || sendingDoubt) return;
    const message = doubtInput.trim();
    setSendingDoubt(true);
    try {
      const res = await fetch(`/api/chunks/${activeChunk.id}/doubts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          setSettingsOpen(true);
          return;
        }
        throw new Error(data.error || "Failed to get answer.");
      }
      setDoubts((prev) => [...prev, data.userMessage, data.assistantMessage]);
      setDoubtInput("");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to send doubt.");
    } finally {
      setSendingDoubt(false);
    }
  }

  async function handleClearDoubts() {
    if (!activeChunk) return;
    const res = await fetch(`/api/chunks/${activeChunk.id}/doubts`, {
      method: "DELETE",
    });
    if (res.ok) {
      setDoubts([]);
    }
  }

  // Debounced autosave for manual chunk notes
  function handleManualNoteChange(nextText: string) {
    setManualNoteDraft(nextText);
    if (!activeChunkId) return;
    if (manualAutosaveTimerRef.current) {
      clearTimeout(manualAutosaveTimerRef.current);
    }

    const chunkIdSnapshot = activeChunkId;
    const existingNoteId = manualNoteId;
    setNoteSaveState("saving");

    manualAutosaveTimerRef.current = setTimeout(async () => {
      if (
        lastSavedNoteRef.current.chunkId === chunkIdSnapshot &&
        lastSavedNoteRef.current.text === nextText
      ) {
        setNoteSaveState("saved");
        return;
      }

      try {
        if (existingNoteId) {
          const res = await fetch(`/api/notes/${existingNoteId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content_markdown: nextText }),
          });
          if (res.ok) {
            const { note } = (await res.json()) as { note: Note };
            if (activeChunkIdRef.current === chunkIdSnapshot) {
              lastSavedNoteRef.current = {
                chunkId: chunkIdSnapshot,
                text: nextText,
              };
              setChunkNotes((prev) =>
                prev.map((n) => (n.id === note.id ? note : n))
              );
              setNoteSaveState("saved");
            }
            setSubjectNotes((prev) =>
              prev.map((n) => (n.id === note.id ? note : n))
            );
          }
        } else if (nextText.trim().length > 0) {
          const res = await fetch(`/api/chunks/${chunkIdSnapshot}/notes`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              note_type: "manual",
              content_markdown: nextText,
            }),
          });
          if (res.ok) {
            const { note } = (await res.json()) as { note: Note };
            if (activeChunkIdRef.current === chunkIdSnapshot) {
              setManualNoteId(note.id);
              lastSavedNoteRef.current = {
                chunkId: chunkIdSnapshot,
                text: nextText,
              };
              setChunkNotes((prev) => [note, ...prev]);
              setNoteSaveState("saved");
            }
            setSubjectNotes((prev) => [note, ...prev]);
          }
        } else {
          if (activeChunkIdRef.current === chunkIdSnapshot) {
            setNoteSaveState("idle");
          }
        }
      } catch {
        if (activeChunkIdRef.current === chunkIdSnapshot) {
          setNoteSaveState("idle");
        }
      }
    }, 700);
  }

  async function handleGenerateAiNotes() {
    if (!activeChunk) return;
    setGeneratingAiNotes(true);
    try {
      const res = await fetch(`/api/chunks/${activeChunk.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note_type: "ai_generated" }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          setSettingsOpen(true);
          return;
        }
        throw new Error(data.error || "Failed to generate notes.");
      }
      setChunkNotes((prev) => [data.note, ...prev]);
      setSubjectNotes((prev) => [data.note, ...prev]);
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to generate AI notes."
      );
    } finally {
      setGeneratingAiNotes(false);
    }
  }

  async function handleHandwrittenPhotoSelected(
    e: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !activeChunk) return;

    setUploadingPhoto(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("runOcr", "false");
      const res = await fetch(`/api/chunks/${activeChunk.id}/notes`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to upload photo.");
      setChunkNotes((prev) => [data.note, ...prev]);
      setSubjectNotes((prev) => [data.note, ...prev]);
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to upload photo.");
    } finally {
      setUploadingPhoto(false);
    }
  }

  async function handleOcrHandwrittenNote(noteId: string) {
    setOcrLoadingId(noteId);
    try {
      const res = await fetch(`/api/notes/${noteId}/ocr`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "MISSING_API_KEY") {
          setSettingsOpen(true);
          return;
        }
        throw new Error(data.error || "Failed to OCR handwritten note.");
      }
      setChunkNotes((prev) =>
        prev.map((n) => (n.id === noteId ? data.note : n))
      );
      setSubjectNotes((prev) =>
        prev.map((n) => (n.id === noteId ? data.note : n))
      );
    } catch (err) {
      showError(
        err instanceof Error ? err.message : "Failed to OCR handwritten note."
      );
    } finally {
      setOcrLoadingId(null);
    }
  }

  async function handleDeleteNote(noteId: string) {
    const res = await fetch(`/api/notes/${noteId}`, { method: "DELETE" });
    if (res.ok) {
      if (noteId === manualNoteId) {
        setManualNoteId(null);
        setManualNoteDraft("");
      }
      setChunkNotes((prev) => prev.filter((n) => n.id !== noteId));
      setSubjectNotes((prev) => prev.filter((n) => n.id !== noteId));
    }
  }

  async function handleAddSubjectNote(e: React.FormEvent) {
    e.preventDefault();
    if (!subjectNoteDraft.trim()) return;
    setAddingSubjectNote(true);
    try {
      const res = await fetch(`/api/subjects/${subject.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content_markdown: subjectNoteDraft.trim() }),
      });
      const data = await res.json();
      if (res.ok) {
        setSubjectNotes((prev) => [data.note, ...prev]);
        setSubjectNoteDraft("");
      }
    } finally {
      setAddingSubjectNote(false);
    }
  }

  const prevChunk = activeChunkIndex > 0 ? chunks[activeChunkIndex - 1] : null;
  const nextChunk =
    activeChunkIndex >= 0 && activeChunkIndex < chunks.length - 1
      ? chunks[activeChunkIndex + 1]
      : null;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#faf8f5]">
      <TopBar
        settings={settings}
        initialUser={initialUser}
        userCount={userCount}
        collapsed={layoutPrefs.focusMode}
        compact
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenSearch={() => setSearchOpen(true)}
        onBulkLinksCommitted={() => {
          void refreshSubjectWorkspace();
        }}
        breadcrumb={{
          subjectTitle: subject.title,
          domainLabel: domain.label,
          domainBadgeClass: domain.badgeClass,
        }}
      />

      {layoutPrefs.focusMode && !(mainView === "mock_simulator" && examProfile) && (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center">
          <button
            type="button"
            onClick={() => updateLayoutPrefs({ focusMode: false })}
            title="Show Navigation (Alt+F)"
            aria-label="Show Navigation"
            className="pointer-events-auto inline-flex items-center gap-1 rounded-b-lg border border-t-0 border-[#d6cbbd] bg-white/95 px-3 py-0.5 text-[11px] font-medium text-[#57534e] shadow-sm backdrop-blur transition-colors hover:bg-[#faf8f5] hover:text-[#1c1917]"
          >
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Show Navigation</span>
          </button>
        </div>
      )}

      {/* Primary Exam OS Mode Switcher & Collapsible Study Pulse Pill */}
      {!layoutPrefs.focusMode && (
        <div className="relative z-30 border-b border-[#e5dfd5] bg-white px-3 py-1 sm:px-5">
          <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-2">
            <nav
              aria-label="Exam OS primary navigation"
              className="flex min-w-0 items-center gap-1.5 overflow-x-auto"
            >
              <button
                type="button"
                onClick={() => switchMainView("reader", "reader")}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  mainView === "reader"
                    ? "border-[#1c1917] bg-[#1c1917] text-white"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0" />
                <span>Workspace (3-Pane)</span>
              </button>
              <button
                type="button"
                onClick={() => switchMainView("mock_simulator", "reader")}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  mainView === "mock_simulator"
                    ? "border-[#9a3412] bg-[#9a3412] text-white"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                <GraduationCap className="h-3.5 w-3.5 shrink-0" />
                <span>Mock Simulator</span>
              </button>
              <button
                type="button"
                onClick={() => switchMainView("mistake_notebook", "reader")}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  mainView === "mistake_notebook"
                    ? "border-[#9a3412] bg-[#9a3412] text-white"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>Mistake Notebook</span>
              </button>
              <button
                type="button"
                onClick={() => switchMainView("analytics_time", "reader")}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  mainView === "analytics_time"
                    ? "border-[#0f766e] bg-[#0f766e] text-white"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5 shrink-0" />
                <span>Analytics &amp; Time</span>
              </button>
            </nav>

            <div className="flex shrink-0 items-center gap-1.5">
              {examProfile && (
                <NextBestActionBar
                  variant="pill"
                  drawerOpen={layoutPrefs.studyPulseOpen}
                  onDrawerOpenChange={(open) =>
                    updateLayoutPrefs({ studyPulseOpen: open })
                  }
                  plan={nextBestPlan}
                  activeSessionSeconds={activeTime.activeSeconds}
                  isPaused={activeTime.isPaused}
                  pauseReason={activeTime.pauseReason}
                  onExecuteAction={(item) =>
                    void handleExecuteNextBestAction(item)
                  }
                  onLaunchLeisureChallenge={(challenge) => {
                    const targetNode =
                      examNodes.find(
                        (n) => n.id === challenge.recommended_node_id
                      ) ||
                      activeExamNode ||
                      examNodes[0];
                    if (targetNode) {
                      void handleStartTestOut(targetNode);
                    }
                  }}
                  onRefresh={() => void refreshExamData()}
                />
              )}

              <button
                type="button"
                onClick={() => setBlueprintSetupOpen(true)}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
              >
                <Settings2 className="h-3.5 w-3.5 shrink-0 text-[#9a3412]" />
                <span>Exam Blueprint Setup</span>
              </button>

              <button
                type="button"
                onClick={handleToggleFocusMode}
                aria-pressed={layoutPrefs.focusMode}
                title="Focus Mode (Alt+F)"
                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2 text-xs font-medium text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
              >
                {layoutPrefs.focusMode ? (
                  <Minimize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>Focus</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {toastError && (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-50 max-w-sm rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-900 shadow-lg"
        >
          {toastError}
        </div>
      )}

      {/* Mobile / tablet pane switcher */}
      <div
        role="tablist"
        aria-label="Study workspace panes"
        className="flex border-b border-[#e5dfd5] bg-white xl:hidden"
      >
        {(
          [
            { id: "outline", label: "Outline" },
            { id: "reader", label: "Reader" },
            { id: "companion", label: "Companion" },
          ] as { id: MobilePane; label: string }[]
        ).map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={mobilePane === p.id}
            onClick={() => {
              setSelectionState(null);
              setMobilePane(p.id);
            }}
            className="flex-1 py-2.5 text-xs font-medium text-[#57534e]"
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Main 3-pane workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT SIDEBAR: Outline & Subject Navigation */}
        <aside
          className={`${
            mobilePane === "outline" ? "flex" : "hidden"
          } min-h-0 w-full flex-col overflow-y-auto border-r border-[#e5dfd5] bg-[#f3efe9]/65 xl:flex ${
            sidebarOpen
              ? "xl:w-72 2xl:w-80"
              : "xl:w-0 xl:overflow-hidden xl:border-r-0"
          } shrink-0 transition-all`}
        >
          <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[#e5dfd5] px-3.5 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-medium ${domain.badgeClass}`}
                >
                  {domain.label}
                </span>
                <button
                  type="button"
                  onClick={() => setEditSubjectOpen(true)}
                  className="text-[11px] text-[#78716c] underline-offset-2 hover:text-[#1c1917] hover:underline"
                >
                  Edit
                </button>
              </div>
              <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[#57534e]">
                {subject.objective}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              aria-label="Collapse outline sidebar"
              className="hidden rounded p-1 text-[#78716c] hover:bg-[#e5dfd5]/60 hover:text-[#1c1917] xl:inline-flex"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </div>

          {/* Mastery Stats & Ingest CTA */}
          <div className="shrink-0 space-y-2.5 border-b border-[#e5dfd5] px-3.5 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-[#57534e]">
              <span>
                {progressStats.verified}/{progressStats.total} verified units
              </span>
              <span className="rounded bg-[#f3efe9] px-1.5 py-0.5 font-medium text-[#1c1917]">
                {chunks.filter((c) => c.status === "needs_review").length} due
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => setIngestOpen(true)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#292524]"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                Add Study Material ({sources.length})
              </button>

              <button
                type="button"
                onClick={() => setMaterialManagerOpen(true)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#faf8f5]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#9a3412]" />
                Manage Materials ({materials.length})
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {subject.subject_mode === "current_affairs" && (
                <button
                  type="button"
                  onClick={() => switchMainView("calendar", "reader")}
                  className={`col-span-2 inline-flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                    mainView === "calendar"
                      ? "border-[#9a3412] bg-[#9a3412] text-white"
                      : "border-orange-200 bg-[#fff7ed] text-[#9a3412] hover:bg-[#ffedd5]"
                  }`}
                >
                  <CalendarDays className="h-3.5 w-3.5" />
                  Current Affairs Calendar
                </button>
              )}
              <button
                type="button"
                onClick={() => switchMainView("reader", "reader")}
                className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  mainView === "reader"
                    ? "border-[#1c1917] bg-[#1c1917] text-white"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <BookOpen className="h-3 w-3" />
                Study
              </button>
              <button
                type="button"
                onClick={() => switchMainView("journey", "reader")}
                className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  mainView === "journey"
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <Compass className="h-3 w-3" />
                Journey ({objectives.length})
              </button>
              <button
                type="button"
                onClick={() => switchMainView("evaluate", "reader")}
                className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  mainView === "evaluate"
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <GraduationCap className="h-3 w-3" />
                Evaluate
              </button>
              <button
                type="button"
                onClick={() => switchMainView("dashboard", "reader")}
                className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  mainView === "dashboard"
                    ? "border-teal-300 bg-teal-50 text-teal-900"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <BarChart3 className="h-3 w-3" />
                Mastery
              </button>
              <button
                type="button"
                onClick={() => switchMainView("studio", "reader")}
                className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  mainView === "studio"
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <Sparkles className="h-3 w-3" />
                AI Studio
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => switchMainView("subject_anomalies", "reader")}
                className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  mainView === "subject_anomalies"
                    ? "border-amber-300 bg-amber-50 text-amber-900"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <AlertTriangle className="h-3 w-3" />
                Anomalies ({subjectAnomalies.filter((a) => a.status === "open").length})
              </button>
              <button
                type="button"
                onClick={() => switchMainView("subject_notes", "reader")}
                className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  mainView === "subject_notes"
                    ? "border-teal-300 bg-teal-50 text-teal-900"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <FileText className="h-3 w-3" />
                All Notes ({subjectNotes.length})
              </button>
              <button
                type="button"
                onClick={() => switchMainView("subject_highlights", "reader")}
                className={`col-span-2 inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  mainView === "subject_highlights"
                    ? "border-amber-300 bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <Highlighter className="h-3 w-3" />
                Highlights ({highlights.length})
              </button>
            </div>
          </div>

          {/* Exam Competency & Material Sidebar */}
          <div className="min-h-[480px] flex-1">
            <ExamSidebar
              profile={examProfile}
              nodes={examNodes}
              edges={examEdges}
              activeNodeId={activeNodeId}
              onSelectNode={(nid) => void handleSelectExamNode(nid)}
              onStartTestOut={(node) => void handleStartTestOut(node)}
              timeByNode={timeByNode}
              onOpenBlueprintSetup={() => setBlueprintSetupOpen(true)}
              sourcesSlot={
                <SidebarSourceGroups
                  materials={materials}
                  chunks={chunks}
                  activeChunkId={activeChunkId}
                  onSelectChunk={(cid) => {
                    setShowNodeProvenance(false);
                    setTestOutSession(null);
                    void selectChunk(cid);
                  }}
                  onOpenMaterialManager={() => setMaterialManagerOpen(true)}
                  isReaderView={mainView === "reader"}
                  materialProgressMap={subjectProgress.perMaterial}
                />
              }
            />
          </div>
        </aside>

        {/* CENTER READER / SUBJECT VIEWS */}
        <section
          className={`${
            mobilePane === "reader" ? "flex" : "hidden"
          } min-w-0 flex-1 flex-col bg-white xl:flex`}
        >
          {/* Reader Sub-Header (omitted in mock_simulator, which renders its own merged <=44px toolbar) */}
          {mainView !== "mock_simulator" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] bg-[#faf8f5]/70 px-4 py-2 sm:px-5">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {!sidebarOpen && (
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                    aria-label="Expand outline sidebar"
                    className="hidden rounded p-1.5 text-[#57534e] hover:bg-[#e5dfd5]/60 hover:text-[#1c1917] xl:inline-flex"
                  >
                    <PanelLeftOpen className="h-4 w-4" />
                  </button>
                )}

                {mainView === "mistake_notebook" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <AlertTriangle className="h-4 w-4 text-[#9a3412]" />
                  Mistake Notebook &amp; Confidence Matrix
                </div>
              ) : mainView === "analytics_time" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <BarChart3 className="h-4 w-4 text-[#0f766e]" />
                  Exam Analytics &amp; Active Time Reports
                </div>
              ) : mainView === "calendar" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <CalendarDays className="h-4 w-4 text-[#9a3412]" />
                  Current Affairs Calendar
                </div>
              ) : mainView === "reader" ? (
                activeExamNode && showNodeProvenance ? (
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] text-[#78716c]">
                        <span className="truncate uppercase">
                          {activeExamNode.section_key}
                        </span>
                        <span>·</span>
                        <span>{Math.round(activeExamNode.exam_weightage)}% Weightage</span>
                      </div>
                      <div className="truncate text-sm font-semibold text-[#1c1917]">
                        {activeExamNode.title}
                      </div>
                    </div>
                    {activeChunk && (
                      <button
                        type="button"
                        onClick={() => setShowNodeProvenance(false)}
                        className="shrink-0 rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] font-medium text-[#57534e] hover:text-[#1c1917]"
                      >
                        Chunk Reader
                      </button>
                    )}
                  </div>
                ) : activeChunk ? (
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] text-[#78716c]">
                        <span className="truncate">{activeChunk.chapter_title}</span>
                        <span>·</span>
                        <span className="uppercase">{activeChunk.source_type}</span>
                        {!isActiveChunkMaterialEnabled && (
                          <span className="rounded border border-stone-200 bg-stone-100 px-1.5 py-0.2 text-[10px] font-medium text-stone-600">
                            Inactive in AI context
                          </span>
                        )}
                      </div>
                      <div className="truncate text-sm font-semibold text-[#1c1917]">
                        {activeChunk.topic_title}
                      </div>
                    </div>
                    {activeExamNode && (
                      <button
                        type="button"
                        onClick={() => setShowNodeProvenance(true)}
                        className="shrink-0 rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] font-medium text-[#9a3412] hover:bg-[#fff7ed]"
                      >
                        Node Provenance ({nodeProvenanceBlocks.length})
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                    <BookOpen className="h-4 w-4 text-[#9a3412]" />
                    Study Reader
                  </div>
                )
              ) : mainView === "journey" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <Compass className="h-4 w-4 text-[#9a3412]" />
                  Knowledge Journey &amp; Objectives
                </div>
              ) : mainView === "studio" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <Sparkles className="h-4 w-4 text-[#9a3412]" />
                  AI Studio &amp; Saved Content
                </div>
              ) : mainView === "evaluate" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <GraduationCap className="h-4 w-4 text-[#9a3412]" />
                  Bloom&apos;s Taxonomy Evaluation
                </div>
              ) : mainView === "dashboard" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <BarChart3 className="h-4 w-4 text-[#0f766e]" />
                  Mastery &amp; Honesty Dashboard
                </div>
              ) : mainView === "subject_anomalies" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <AlertTriangle className="h-4 w-4 text-amber-700" />
                  Subject Anomaly Log
                </div>
              ) : mainView === "subject_highlights" ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <Highlighter className="h-4 w-4 text-[#9a3412]" />
                  VIBGYOR Highlights ({highlights.length})
                </div>
              ) : (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                  <FileText className="h-4 w-4 text-[#0f766e]" />
                  All Subject Notes
                </div>
              )}

              {linkedTracks.length > 0 && (
                <div className="hidden flex-wrap items-center gap-1.5 sm:flex">
                  {linkedTracks.map((tr) => (
                    <Link
                      key={tr.id}
                      href={`/tracks/${tr.id}`}
                      className="inline-flex items-center gap-1 rounded-full border border-[#d6cbbd] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
                    >
                      <ArrowLeft className="h-3 w-3 text-[#9a3412]" />
                      <span className="max-w-[180px] truncate">{tr.title}</span>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {mainView === "reader" ? (
              activeChunk ? (
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTutorInitialPrompt(null);
                      setTutorOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-[#fff7ed] px-2.5 py-1.5 text-xs font-medium text-[#9a3412] hover:bg-[#ffedd5]"
                  >
                    <GraduationCap className="h-3.5 w-3.5" />
                    Socratic Tutor
                  </button>

                  <button
                    type="button"
                    onClick={() => setLectureRecorderOpen(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                  >
                    <Radio className="h-3.5 w-3.5 text-rose-700" />
                    Record Lecture
                  </button>

                  <button
                    type="button"
                    onClick={() => setLiveVoiceOpen(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-teal-300 bg-teal-50 px-2.5 py-1.5 text-xs font-medium text-teal-900 hover:bg-teal-100/80"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    Live Voice
                  </button>

                  <VisualizeSplitButton
                    chunkId={activeChunk.id}
                    selectedText={selectionState?.text}
                    loading={visualizing}
                    hasSelection={Boolean(selectionState?.text)}
                    onRunVisualize={(params) =>
                      handleRunVisualize(params, activeChunk.content_markdown)
                    }
                  />

                  <button
                    type="button"
                    onClick={startEditingChunk}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917]"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      updateChunkStatus(
                        activeChunk.id,
                        activeChunk.status === "supposedly_consumed"
                          ? "in_progress"
                          : "supposedly_consumed"
                      )
                    }
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      activeChunk.status === "supposedly_consumed"
                        ? "border-amber-300 bg-amber-50 text-amber-900"
                        : "border-[#d6cbbd] bg-white text-[#1c1917] hover:bg-[#faf8f5]"
                    }`}
                  >
                    <Check className="h-3.5 w-3.5" />
                    {activeChunk.status === "supposedly_consumed"
                      ? "Supposedly Consumed"
                      : "Mark as Supposedly Consumed"}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      updateChunkStatus(
                        activeChunk.id,
                        activeChunk.status === "verified"
                          ? "supposedly_consumed"
                          : "verified"
                      )
                    }
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      activeChunk.status === "verified"
                        ? "border-teal-300 bg-teal-50 text-teal-900"
                        : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                    }`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Verified
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setIngestOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  Add Study Material
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => switchMainView("reader")}
                className="rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#faf8f5]"
              >
                Back to Reader
              </button>
            )}
            </div>
          )}

          {/* Center Body */}
          <div
            ref={readerContainerRef}
            onScroll={handleReaderScroll}
            className={`flex-1 overflow-y-auto ${
              mainView === "mock_simulator"
                ? "p-0"
                : mainView === "mistake_notebook" ||
                    mainView === "analytics_time"
                  ? "px-3 py-3 sm:px-5 sm:py-4"
                  : "px-5 py-6 sm:px-8"
            }`}
          >
            {mainView === "mock_simulator" ? (
              examProfile ? (
                <NlsatMockRunner
                  profile={examProfile}
                  nodes={examNodes}
                  subjectId={subject.id}
                  linkedTracks={linkedTracks}
                  onBackToReader={() => switchMainView("reader")}
                  onOpenBlueprintSetup={() => setBlueprintSetupOpen(true)}
                  paletteOpen={layoutPrefs.paletteOpen}
                  onPaletteOpenChange={(open) =>
                    updateLayoutPrefs({ paletteOpen: open })
                  }
                  focusMode={layoutPrefs.focusMode}
                  onToggleFocusMode={handleToggleFocusMode}
                  onMockRunningChange={handleMockRunningChange}
                  sidebarOpen={sidebarOpen}
                  onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
                  onAttemptCompleted={() => void refreshExamData()}
                  onOpenSettings={() => setSettingsOpen(true)}
                />
              ) : (
                <div className="flex items-center justify-center p-12 text-xs text-[#57534e]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Loading exam profile…
                </div>
              )
            ) : mainView === "mistake_notebook" ? (
              examProfile ? (
                <ExamAnalyticsDashboard
                  key={`mistakes-${examProfile.id}`}
                  examProfileId={examProfile.id}
                  examName={examProfile.name}
                  initialTab="performance"
                />
              ) : (
                <div className="flex items-center justify-center p-12 text-xs text-[#57534e]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Loading Mistake Notebook…
                </div>
              )
            ) : mainView === "analytics_time" ? (
              examProfile ? (
                <ExamAnalyticsDashboard
                  key={`analytics-${examProfile.id}`}
                  examProfileId={examProfile.id}
                  examName={examProfile.name}
                  initialTab="knowledge"
                />
              ) : (
                <div className="flex items-center justify-center p-12 text-xs text-[#57534e]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Loading Exam Analytics…
                </div>
              )
            ) : mainView === "calendar" ? (
              <CurrentAffairsCalendarView
                key={`${subject.id}-${caCalendarNonce}`}
                subject={subject}
                onJumpToChunk={(cid) => void selectChunk(cid)}
                onOpenTestGenerator={(prefill) => {
                  setCaTestPrefill(prefill || null);
                  setCaTestOpen(true);
                }}
                onError={showError}
              />
            ) : mainView === "journey" ? (
              <JourneyPlannerView
                subject={subject}
                objectives={objectives}
                materials={materials}
                chunks={chunks}
                videoStates={videoStates}
                onObjectivesChanged={setObjectives}
                onJumpToChunk={jumpToChunkAndSeek}
                gapRefreshNonce={gapRefreshNonce}
                onSetActiveObjective={handleSetActiveObjective}
                onTestObjective={handleTestObjective}
                onSimulateObjective={handleSimulateObjective}
                onExplainGap={handleExplainGap}
                onLaunchTutor={handleLaunchTutorForGap}
                onLaunchMiniQuiz={handleMiniQuizForGap}
                onError={showError}
              />
            ) : mainView === "studio" ? (
              <StudioContentManager
                subjectId={subject.id}
                activeChunkId={activeChunkId}
                activeChunkTitle={activeChunk?.topic_title ?? null}
                hasAiKey={settings.hasApiKey}
                onContentChanged={() => {
                  setCompanionRefreshNonce((n) => n + 1);
                  void refreshSubjectWorkspace();
                }}
                onJumpToChunk={(cid) => void selectChunk(cid)}
              />
            ) : mainView === "evaluate" ? (
              <div className="space-y-6">
                <div className="mx-auto flex max-w-3xl gap-2 border-b border-[#e5dfd5] pb-3">
                  <button
                    type="button"
                    onClick={() => setEvaluateSubMode("written")}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
                      evaluateSubMode === "written"
                        ? "border-[#1c1917] bg-[#1c1917] text-white"
                        : "border-[#d6cbbd] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                    }`}
                  >
                    <GraduationCap className="h-3.5 w-3.5" />
                    Written Bloom&apos;s Test
                  </button>
                  <button
                    type="button"
                    onClick={() => setEvaluateSubMode("interview")}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
                      evaluateSubMode === "interview"
                        ? "border-[#9a3412] bg-[#9a3412] text-white"
                        : "border-[#d6cbbd] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                    }`}
                  >
                    <Scale className="h-3.5 w-3.5" />
                    Interview &amp; Simulation
                  </button>
                </div>

                {evaluateSubMode === "written" ? (
                  <EvaluateTab
                    subjectId={subject.id}
                    chunks={chunks}
                    materials={materials}
                    evaluations={evaluations}
                    selectedEvaluationId={selectedEvaluationId}
                    onSelectEvaluationId={setSelectedEvaluationId}
                    onWorkspaceRefresh={refreshSubjectWorkspace}
                    onJumpToChunk={(cid) => selectChunk(cid)}
                    onMissingApiKey={() => setSettingsOpen(true)}
                    onError={showError}
                    prefill={evaluatePrefill}
                  />
                ) : (
                  <InterviewSimulator
                    subjectId={subject.id}
                    subjectTitle={subject.title}
                    domain={subject.domain_category}
                    chunks={chunks}
                    materials={materials}
                    settings={settings}
                    liveSessions={dashboard.liveSessions}
                    selectedSessionId={selectedSessionId}
                    onSelectSessionId={setSelectedSessionId}
                    onWorkspaceRefresh={refreshSubjectWorkspace}
                    onMissingApiKey={() => setSettingsOpen(true)}
                    onOpenSettings={() => setSettingsOpen(true)}
                    onError={showError}
                    prefill={interviewPrefill}
                  />
                )}
              </div>
            ) : mainView === "dashboard" ? (
              <SubjectDashboard
                subjectId={subject.id}
                subjectTitle={subject.title}
                syllabusMetaJson={subject.syllabus_meta_json}
                dashboard={liveDashboard}
                objectives={objectives}
                gapRefreshNonce={gapRefreshNonce}
                onJumpToChunk={jumpToChunkAndSeek}
                onOpenAnomalies={() => switchMainView("subject_anomalies")}
                onOpenJourney={() => switchMainView("journey")}
                onTestObjective={handleTestObjective}
                onExplainGap={handleExplainGap}
                onLaunchTutor={handleLaunchTutorForGap}
                onLaunchMiniQuiz={handleMiniQuizForGap}
                onOpenEvaluation={(evId) => {
                  setEvaluateSubMode("written");
                  setSelectedEvaluationId(evId);
                  switchMainView("evaluate");
                }}
                onOpenSimulation={(sid) => {
                  setEvaluateSubMode("interview");
                  setSelectedSessionId(sid);
                  switchMainView("evaluate");
                }}
              />
            ) : mainView === "subject_anomalies" ? (
              <div className="mx-auto max-w-3xl space-y-4">
                <p className="text-sm text-[#57534e]">
                  Every passage you flagged as contradictory, inaccurate, or
                  worth verifying across <strong>{subject.title}</strong>.
                </p>
                {subjectAnomalies.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#d6cbbd] p-8 text-center text-sm text-[#78716c]">
                    No anomalies flagged yet. Highlight any passage in the
                    reader and click &ldquo;Flag Anomaly&rdquo;.
                  </div>
                ) : (
                  subjectAnomalies.map((a) => (
                    <div
                      key={a.id}
                      className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/60 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => selectChunk(a.chunk_id)}
                          className="text-xs font-semibold text-[#9a3412] hover:underline"
                        >
                          {a.chapter_title} · {a.topic_title} →
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleAnomalyStatus(a)}
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                            a.status === "open"
                              ? "border-amber-300 bg-amber-50 text-amber-900"
                              : "border-teal-300 bg-teal-50 text-teal-900"
                          }`}
                        >
                          {a.status === "open" ? "Open — Mark Resolved" : "Resolved"}
                        </button>
                      </div>
                      <blockquote className="mt-2 border-l-2 border-amber-400 pl-3 text-xs italic text-[#57534e]">
                        &ldquo;{a.quoted_text}&rdquo;
                      </blockquote>
                      <p className="mt-2 text-sm text-[#1c1917]">{a.user_note}</p>
                    </div>
                  ))
                )}
              </div>
            ) : mainView === "subject_notes" ? (
              <div className="mx-auto max-w-3xl space-y-6">
                <form
                  onSubmit={handleAddSubjectNote}
                  className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4"
                >
                  <label
                    htmlFor="subject-level-note"
                    className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-[#57534e]"
                  >
                    Add Subject-Level Synthesis Note
                  </label>
                  <textarea
                    id="subject-level-note"
                    rows={3}
                    value={subjectNoteDraft}
                    onChange={(e) => setSubjectNoteDraft(e.target.value)}
                    placeholder="Capture cross-chapter insights or high-level mental models…"
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white p-2.5 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  />
                  <div className="mt-2 flex justify-end">
                    <button
                      type="submit"
                      disabled={addingSubjectNote || !subjectNoteDraft.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Save Subject Note
                    </button>
                  </div>
                </form>

                {subjectNotes.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#d6cbbd] p-8 text-center text-sm text-[#78716c]">
                    No notes yet. Add notes inside any chunk or create a
                    subject-level note above.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {subjectNotes.map((n) => (
                      <article
                        key={n.id}
                        className="rounded-xl border border-[#e5dfd5] bg-white p-4"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs text-[#78716c]">
                          <div className="flex items-center gap-2">
                            <span className="rounded border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-medium capitalize text-[#57534e]">
                              {n.note_type.replace("_", " ")}
                            </span>
                            {n.chunk_id ? (
                              <button
                                type="button"
                                onClick={() => selectChunk(n.chunk_id!)}
                                className="font-medium text-[#9a3412] hover:underline"
                              >
                                {n.topic_title} →
                              </button>
                            ) : (
                              <span>Subject-level note</span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteNote(n.id)}
                            aria-label="Delete note"
                            className="rounded p-1 text-[#a8a29e] hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {n.image_path && (
                          <div className="mt-3">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={`/api/uploads/${n.image_path}`}
                              alt="Handwritten study note"
                              className="max-h-72 rounded-lg border border-[#e5dfd5] object-contain"
                            />
                            {!n.content_markdown && (
                              <button
                                type="button"
                                onClick={() => handleOcrHandwrittenNote(n.id)}
                                disabled={ocrLoadingId === n.id}
                                className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                              >
                                {ocrLoadingId === n.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <ScanText className="h-3.5 w-3.5" />
                                )}
                                Extract Text (OCR)
                              </button>
                            )}
                          </div>
                        )}

                        {n.content_markdown && (
                          <div className="mt-3">
                            <MarkdownView
                              content={n.content_markdown}
                              variant="companion"
                            />
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </div>
            ) : mainView === "subject_highlights" ? (
              <HighlightsBrowser
                highlights={highlights}
                chunksById={chunksById}
                onJumpToChunk={(cid, hid) => {
                  pendingScrollHighlightIdRef.current = hid;
                  setActiveHighlightId(hid);
                  void selectChunk(cid);
                }}
                onUpdateHighlight={(id, patch) =>
                  handleUpdateHighlight(id, patch)
                }
                onDeleteHighlight={(id) => handleDeleteHighlight(id)}
              />
            ) : testOutLoadingNode ? (
              <div className="mx-auto max-w-2xl rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] p-6 text-center space-y-3">
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-[#9a3412]">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </div>
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[10px] font-semibold uppercase text-[#9a3412]">
                  Preparing Test-Out Diagnostic · {testOutLoadingNode.required_bloom_level}
                </span>
                <h2 className="font-serif text-xl font-medium text-[#1c1917]">
                  {testOutLoadingNode.title}
                </h2>
                <p className="text-xs text-[#57534e]">
                  Running 2-pass adversarial MCQ generation and blind verification. This usually takes 20–45 seconds.
                </p>
              </div>
            ) : testOutSession ? (
              <div className="mx-auto max-w-3xl space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] pb-3">
                  <div>
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold uppercase text-[#9a3412]">
                      <Target className="h-3 w-3" />
                      Test-Out Bypass Diagnostic · {testOutSession.node.required_bloom_level}
                    </span>
                    <h2 className="mt-1 font-serif text-xl font-medium text-[#1c1917]">
                      {testOutSession.node.title}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTestOutSession(null)}
                    className="rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#57534e] hover:text-[#1c1917]"
                  >
                    Close Diagnostic
                  </button>
                </div>

                {testOutSession.result && (
                  <div
                    className={`rounded-xl border p-4 text-xs ${
                      testOutSession.result.passedTestOut
                        ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                        : "border-amber-200 bg-amber-50 text-[#9a3412]"
                    }`}
                  >
                    <p className="text-sm font-semibold">
                      {testOutSession.result.passedTestOut
                        ? `Passed (${testOutSession.result.scorePct}%) — Node promoted to Exam-Ready!`
                        : `Score ${testOutSession.result.scorePct}% (${testOutSession.result.dangerousMisconceptions} dangerous misconceptions) — Node set to ${testOutSession.result.fsrsState}.`}
                    </p>
                  </div>
                )}

                <div className="space-y-4">
                  {testOutSession.questions.map((q, qIdx) => {
                    const selectedIdx =
                      testOutSession.selectedOptions[q.questionId] ?? null;
                    const conf =
                      testOutSession.confidenceByQ[q.questionId] ?? "medium";
                    const isGraded = Boolean(testOutSession.result);
                    return (
                      <div
                        key={q.questionId}
                        className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-[#1c1917]">
                            Question {qIdx + 1} of {testOutSession.questions.length}
                          </span>
                          <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                            {q.question_origin} · {q.verification_status}
                          </span>
                        </div>
                        {q.passage && (
                          <div className="rounded-lg border border-[#e5dfd5] bg-white p-3 text-xs leading-relaxed text-[#57534e]">
                            {q.passage}
                          </div>
                        )}
                        <p className="text-sm font-medium text-[#1c1917]">
                          {q.question_stem}
                        </p>
                        <div className="space-y-1.5">
                          {q.options.map((opt, optIdx) => {
                            const picked = selectedIdx === optIdx;
                            const isCorrectOpt = q.correct_index === optIdx;
                            return (
                              <button
                                key={optIdx}
                                type="button"
                                disabled={isGraded}
                                onClick={() =>
                                  setTestOutSession((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          selectedOptions: {
                                            ...prev.selectedOptions,
                                            [q.questionId]: optIdx,
                                          },
                                        }
                                      : prev
                                  )
                                }
                                className={`w-full rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                                  isGraded && isCorrectOpt
                                    ? "border-teal-400 bg-teal-50 text-[#0f766e] font-semibold"
                                    : isGraded && picked && !isCorrectOpt
                                      ? "border-rose-300 bg-rose-50 text-rose-900"
                                      : picked
                                        ? "border-[#1c1917] bg-[#1c1917] text-white"
                                        : "border-[#e5dfd5] bg-white text-[#1c1917] hover:bg-[#f3efe9]"
                                }`}
                              >
                                <span className="mr-2 font-mono font-semibold">
                                  {String.fromCharCode(65 + optIdx)}.
                                </span>
                                {opt}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                          <span className="font-medium text-[#57534e]">Confidence:</span>
                          {(["low", "medium", "high"] as ConfidenceLevel[]).map(
                            (level) => (
                              <button
                                key={level}
                                type="button"
                                disabled={isGraded}
                                onClick={() =>
                                  setTestOutSession((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          confidenceByQ: {
                                            ...prev.confidenceByQ,
                                            [q.questionId]: level,
                                          },
                                        }
                                      : prev
                                  )
                                }
                                className={`rounded-full border px-2 py-0.5 capitalize ${
                                  conf === level
                                    ? "border-[#9a3412] bg-[#9a3412] text-white"
                                    : "border-[#d6cbbd] bg-white text-[#57534e]"
                                }`}
                              >
                                {level}
                              </button>
                            )
                          )}
                        </div>
                        {isGraded && (
                          <div className="rounded-lg border border-[#e5dfd5] bg-white p-2.5 text-xs text-[#57534e]">
                            <strong className="text-[#1c1917]">Rationale:</strong>{" "}
                            {q.rationale}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {!testOutSession.result && (
                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      disabled={testOutSession.submitting}
                      onClick={() => void handleSubmitTestOut()}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-50"
                    >
                      {testOutSession.submitting && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      Submit Diagnostic &amp; Update FSRS Mastery
                    </button>
                  </div>
                )}
              </div>
            ) : activeExamNode && showNodeProvenance ? (
              <ProvenanceReader
                node={activeExamNode}
                blocks={nodeProvenanceBlocks}
                conflictCount={activeExamNode.conflict_count}
                onResolvedConflict={() => void refreshExamData()}
                highlights={highlights}
                subjectId={subject.id}
                fallbackReaderSlot={
                  activeChunk ? (
                    <div className="mx-auto w-full min-w-0 max-w-[65ch]">
                      <h2 className="font-serif text-xl font-medium text-[#1c1917]">
                        {activeChunk.topic_title}
                      </h2>
                      <div className="mt-4">
                        <MarkdownView
                          content={activeChunk.content_markdown}
                          variant="editorial"
                        />
                      </div>
                    </div>
                  ) : null
                }
              />
            ) : !activeChunk ? (
              <div className="mx-auto max-w-lg py-16 text-center">
                <BookOpen className="mx-auto h-10 w-10 text-[#a8a29e]" />
                <h2 className="mt-3 font-serif text-2xl font-medium text-[#1c1917]">
                  Ready to ingest your study material
                </h2>
                <p className="mt-2 text-sm text-[#57534e]">
                  Upload PDFs, DOCX files, book page images, YouTube lectures,
                  web articles, or paste Markdown. Study Studio will split them
                  into calm, bite-sized chunks.
                </p>
                <button
                  type="button"
                  onClick={() => setIngestOpen(true)}
                  className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#292524]"
                >
                  <FilePlus2 className="h-4 w-4" />
                  Add Study Material
                </button>
              </div>
            ) : editingChunk ? (
              <form
                onSubmit={saveChunkEdits}
                className="mx-auto max-w-[65ch] space-y-4"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="edit-chapter"
                      className="mb-1 block text-xs font-medium text-[#57534e]"
                    >
                      Chapter Title
                    </label>
                    <input
                      id="edit-chapter"
                      type="text"
                      value={editChapterTitle}
                      onChange={(e) => setEditChapterTitle(e.target.value)}
                      className="w-full rounded-lg border border-[#d6cbbd] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="edit-topic"
                      className="mb-1 block text-xs font-medium text-[#57534e]"
                    >
                      Topic Title
                    </label>
                    <input
                      id="edit-topic"
                      type="text"
                      value={editTopicTitle}
                      onChange={(e) => setEditTopicTitle(e.target.value)}
                      className="w-full rounded-lg border border-[#d6cbbd] px-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label
                    htmlFor="edit-chunk-md"
                    className="mb-1 block text-xs font-medium text-[#57534e]"
                  >
                    Chunk Content (Markdown)
                  </label>
                  <textarea
                    id="edit-chunk-md"
                    rows={16}
                    value={editContentMd}
                    onChange={(e) => setEditContentMd(e.target.value)}
                    className="w-full rounded-lg border border-[#d6cbbd] p-3 font-mono text-xs leading-relaxed"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingChunk(false)}
                    className="rounded-lg px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingChunkEdit}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-medium text-white"
                  >
                    {savingChunkEdit && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    Save Chunk
                  </button>
                </div>
              </form>
            ) : (
              <div className="mx-auto w-full min-w-0 max-w-[65ch]">
                <div className="mb-6 border-b border-[#f3efe9] pb-4">
                  <p className="text-xs font-medium uppercase tracking-wider text-[#9a3412]">
                    {activeChunk.chapter_title}
                  </p>
                  <h1
                    className="mt-1 font-serif text-2xl font-medium tracking-tight text-[#1c1917] sm:text-3xl"
                    style={{ textWrap: "balance" }}
                  >
                    {activeChunk.topic_title}
                  </h1>
                  <p className="mt-2 text-xs text-[#78716c]">
                    Highlight any sentence below to Explain Simply (4 languages),
                    Ask a Doubt, or Flag an Anomaly.
                  </p>
                </div>

                {activeChunk.source_type === "youtube" && activeVideoMaterialId && (
                  <div className="mb-5 space-y-2">
                    <YouTubeStudyPlayer
                      materialId={activeVideoMaterialId}
                      materialTitle={
                        activeChunkMaterial?.title ||
                        activeChunk.source_title ||
                        activeChunk.topic_title
                      }
                      videoUrl={activeVideoUrl}
                      initialWatchState={activeVideoState}
                      initialBookmarks={activeVideoBookmarks}
                      activeChunkId={activeChunk.id}
                      seekRequest={videoSeekRequest}
                      collapsed={videoPlayerCollapsed}
                      onToggleCollapse={() =>
                        setVideoPlayerCollapsed((prev) => !prev)
                      }
                      onTimeTick={handleVideoTimeTick}
                      onWatchStateUpdated={handleVideoStateUpdated}
                      onChunkStatusUpdated={(cid, nextStatus) => {
                        setChunks((prev) =>
                          prev.map((c) =>
                            c.id === cid ? { ...c, status: nextStatus } : c
                          )
                        );
                      }}
                      onBookmarksUpdated={(matId, nextList) => {
                        setVideoBookmarks((prev) => [
                          ...prev.filter((b) => b.material_id !== matId),
                          ...nextList,
                        ]);
                      }}
                      onFrameCaptured={() => {
                        setMediaRefreshNonce((n) => n + 1);
                        setCompanionTab("media");
                      }}
                    />
                    {videoSuggestedChunk && (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-[#fff7ed] px-3 py-1.5 text-xs text-[#9a3412]">
                        <span className="truncate">
                          Video reached section:{" "}
                          <strong>{videoSuggestedChunk.topic_title}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const cid = videoSuggestedChunk.id;
                            setVideoSuggestedChunkId(null);
                            void selectChunk(cid);
                          }}
                          className="shrink-0 font-semibold underline-offset-2 hover:underline"
                        >
                          Switch Chunk →
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <ChunkAudioBar
                  key={activeChunk.id}
                  chunkId={activeChunk.id}
                  topicTitle={activeChunk.topic_title}
                  contentMarkdown={activeChunk.content_markdown}
                  onActiveParagraphChange={setActiveTtsParaIdx}
                />

                <div className="mb-3">
                  <ChunkDwellTracker
                    chunkId={activeChunk.id}
                    containerRef={readerProseRef}
                    contentKey={activeChunk.content_markdown}
                    showHeatmap={showDwellHeatmap}
                    onToggleHeatmap={() => setShowDwellHeatmap((v) => !v)}
                    onDwellFlushed={() => setGapRefreshNonce((n) => n + 1)}
                  />
                </div>

                <div
                  ref={readerProseRef}
                  onMouseUp={handleTextSelection}
                  onKeyUp={handleTextSelection}
                  onClick={handleReaderProseClick}
                  onKeyDown={handleReaderProseKeyDown}
                >
                  <MarkdownView
                    content={activeChunk.content_markdown}
                    variant="editorial"
                    onSeekTimestamp={
                      activeChunk.source_type === "youtube"
                        ? (sec) =>
                            setVideoSeekRequest({
                              seconds: sec,
                              nonce: Date.now(),
                            })
                        : undefined
                    }
                  />
                </div>
              </div>
            )}
          </div>

          {/* Reader Footer Navigation */}
          {mainView === "reader" && activeChunk && (
            <div className="flex items-center justify-between border-t border-[#e5dfd5] bg-[#faf8f5]/80 px-4 py-2.5 sm:px-6">
              <button
                type="button"
                disabled={!prevChunk}
                onClick={() => prevChunk && selectChunk(prevChunk.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Previous
              </button>

              <span className="text-xs text-[#57534e]">
                Chunk {activeChunkIndex + 1} of {chunks.length}
              </span>

              <button
                type="button"
                disabled={!nextChunk}
                onClick={() => nextChunk && selectChunk(nextChunk.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </section>

        {/* RIGHT COMPANION PANEL */}
        <aside
          className={`${
            mainView === "mock_simulator" ||
            mainView === "mistake_notebook" ||
            mainView === "analytics_time" ||
            mainView === "calendar" ||
            mainView === "evaluate" ||
            mainView === "dashboard" ||
            mainView === "journey" ||
            mainView === "studio"
              ? "hidden"
              : mobilePane === "companion"
                ? "flex xl:flex"
                : "hidden xl:flex"
          } w-full shrink-0 flex-col border-l border-[#e5dfd5] bg-[#faf8f5] xl:w-[420px]`}
        >
          <RightExamTools
            activeNode={activeExamNode}
            examProfile={examProfile}
            selectedText={selectionState?.text}
            hasApiKey={settings.hasApiKey}
            isExplaining={explaining}
            onExplain={(mode, customPrompt) =>
              void handleExamAwareExplain(mode, customPrompt)
            }
            onGenerateVisual={(presetOrCustom) => {
              const trimmed = (presetOrCustom || "").trim();
              const isPreset =
                trimmed === "step_flowchart" ||
                trimmed === "comparison_table" ||
                trimmed === "mind_map" ||
                trimmed === "storyboard_frames";
              void handleRunVisualize(
                {
                  mode: isPreset || !trimmed ? "preset" : "custom",
                  preset: isPreset ? trimmed : "auto_best_fit",
                  customPrompt: !isPreset && trimmed ? trimmed : undefined,
                },
                selectionState?.text || activeExamNode?.title
              );
            }}
            onGenerateTargetedDrills={(node) => void handleStartTestOut(node)}
            onWhyMattersExam={(node) => void handleWhyMattersExam(node)}
            existingCompanionSlot={
              <div className="flex flex-col border-t border-[#e5dfd5]">
                {activeChunk && (
                  <div className="flex items-center justify-between border-b border-[#e5dfd5] bg-white/80 px-3 py-2">
                    <span className="text-[11px] font-medium text-[#57534e]">
                      Live Voice Defense
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setVoicePreset("teach_to_master");
                        setLiveVoiceOpen(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[#0f766e]/40 bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-[#0f766e] hover:bg-teal-100"
                    >
                      <Mic className="h-3 w-3" />
                      Teach-to-Master (2m)
                    </button>
                  </div>
                )}
          <div
            role="tablist"
            aria-label="Study companion tools"
            className="flex flex-wrap items-center border-b border-[#e5dfd5] bg-white px-1.5"
          >
            {(
              [
                {
                  id: "explanations",
                  label: `Explain (${explanations.length})`,
                  Icon: Lightbulb,
                },
                {
                  id: "visuals",
                  label: `Visuals (${visuals.length})`,
                  Icon: Layers,
                },
                {
                  id: "media",
                  label: "Media",
                  Icon: ImageIcon,
                },
                {
                  id: "doubts",
                  label: `Doubts (${doubts.length})`,
                  Icon: MessageCircleQuestion,
                },
                {
                  id: "notes",
                  label: `Notes (${chunkNotes.length})`,
                  Icon: FileText,
                },
                {
                  id: "anomalies",
                  label: `Anomalies (${chunkAnomalies.length})`,
                  Icon: AlertTriangle,
                },
              ] as {
                id: CompanionTab;
                label: string;
                Icon: typeof Lightbulb;
              }[]
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`companion-tab-${id}`}
                aria-selected={companionTab === id}
                onClick={() => setCompanionTab(id)}
                className="inline-flex items-center gap-1 px-2 py-2.5 text-[11px] font-medium text-[#57534e] transition-colors hover:text-[#1c1917]"
              >
                <Icon className="h-3 w-3 shrink-0" />
                <span className="whitespace-nowrap">{label}</span>
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {companionTab === "media" ? (
              <div
                role="tabpanel"
                aria-labelledby="companion-tab-media"
                className="p-3"
              >
                <MediaGalleryPanel
                  subjectId={subject.id}
                  activeChunkId={activeChunkId}
                  refreshTrigger={mediaRefreshNonce}
                  onInsertMarkdown={(md) => {
                    if (!activeChunkId) {
                      showError("Select a chunk first to insert an image into its note.");
                      return;
                    }
                    handleManualNoteChange(
                      manualNoteDraft ? `${manualNoteDraft}\n\n${md}` : md
                    );
                    setCompanionTab("notes");
                    setMobilePane("companion");
                  }}
                />
              </div>
            ) : !activeChunk ? (
              <div className="p-6 text-center text-xs text-[#78716c]">
                Select or ingest a study chunk to view explanations, doubts,
                notes, and anomalies.
              </div>
            ) : loadingChunkData ? (
              <div className="flex items-center gap-2 p-6 text-xs text-[#57534e]">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading chunk study data…
              </div>
            ) : (
              <>
                {/* TAB 1: EXPLANATIONS */}
                <div
                  role="tabpanel"
                  aria-labelledby="companion-tab-explanations"
                  hidden={companionTab !== "explanations"}
                >
                  <div className="space-y-3 p-4">
                    {explanations.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white/70 p-5 text-center text-xs leading-relaxed text-[#57534e]">
                        Highlight any text inside the reader and click{" "}
                        <strong>Explain Simply</strong> in English, हिन्दी,
                        Hindi (Latin), or Hinglish.
                      </div>
                    ) : (
                      explanations.map((exp) => (
                        <article
                          key={exp.id}
                          className="rounded-xl border border-[#e5dfd5] bg-white p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-800">
                              {LANGUAGE_MODE_MAP[exp.language_mode]?.label ||
                                exp.language_mode}
                            </span>
                            <span className="text-[10px] text-[#a8a29e]">
                              {String(exp.created_at || "").slice(11, 16) ||
                                String(exp.created_at || "").slice(0, 10)}
                            </span>
                          </div>
                          <blockquote className="mt-2 border-l-2 border-[#9a3412]/50 pl-2.5 text-xs italic text-[#57534e]">
                            &ldquo;{exp.selected_text}&rdquo;
                          </blockquote>
                          <div className="mt-2.5">
                            <MarkdownView
                              content={exp.explanation_markdown}
                              variant="companion"
                            />
                          </div>
                        </article>
                      ))
                    )}
                  </div>
                </div>

                {/* TAB 1B: PROGRESSIVE VISUALS */}
                <div
                  role="tabpanel"
                  aria-labelledby="companion-tab-visuals"
                  hidden={companionTab !== "visuals"}
                >
                  <div className="space-y-3 p-4">
                    <VisualRegenerateBar
                      onRegenerate={(params) =>
                        handleRunVisualize(
                          params,
                          visuals[0]?.selected_text ||
                            activeChunk.content_markdown
                        )
                      }
                      loading={visualizing}
                      activePreset={activeVisualizePreset}
                      selectedText={visuals[0]?.selected_text}
                    />

                    {visualizing && (
                      <div
                        role="status"
                        aria-live="polite"
                        className="animate-pulse space-y-2.5 rounded-xl border border-amber-200 bg-white p-4"
                      >
                        <div className="flex items-center gap-2 text-xs font-medium text-[#9a3412]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Generating progressive visual…
                        </div>
                        <div className="h-32 w-full rounded-lg bg-[#f3efe9]" />
                        <div className="h-3 w-3/4 rounded bg-[#f3efe9]" />
                      </div>
                    )}

                    {!visualizing && visuals.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white/70 p-5 text-center text-xs leading-relaxed text-[#57534e]">
                        Click <strong>Visualize</strong> in the reader or
                        highlight any passage to build a progressive diagram,
                        flowchart, mind map, or storyboard.
                      </div>
                    ) : (
                      visuals.map((v) => (
                        <VisualPlayer key={v.id} visual={v} />
                      ))
                    )}

                    <div className="flex justify-end pt-1">
                      <button
                        type="button"
                        onClick={() => switchMainView("studio", "reader")}
                        className="text-xs font-medium text-[#9a3412] hover:underline"
                      >
                        Manage &amp; Create in AI Studio →
                      </button>
                    </div>
                  </div>
                </div>

                {/* TAB 2: DOUBTS & CROSS-QUESTIONING */}
                <div
                  role="tabpanel"
                  aria-labelledby="companion-tab-doubts"
                  hidden={companionTab !== "doubts"}
                >
                  <div className="flex min-h-[calc(100vh-11rem)] flex-col justify-between p-4">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <p className="text-[11px] text-[#57534e]">
                          Challenge assumptions, ask &ldquo;why&rdquo;, or test
                          edge cases on this chunk.
                        </p>
                        {doubts.length > 0 && (
                          <button
                            type="button"
                            onClick={handleClearDoubts}
                            className="inline-flex items-center gap-1 text-[11px] text-[#78716c] hover:text-rose-700"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Clear
                          </button>
                        )}
                      </div>

                      {doubts.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white/70 p-4 text-xs leading-relaxed text-[#57534e]">
                          Ask a question below or highlight any passage and click{" "}
                          <strong>Ask Doubt</strong>.
                        </div>
                      ) : (
                        doubts.map((msg) => (
                          <div
                            key={msg.id}
                            className={`rounded-xl border p-3 text-xs ${
                              msg.role === "user"
                                ? "ml-6 border-[#d6cbbd] bg-[#f3efe9]"
                                : "mr-2 border-[#e5dfd5] bg-white"
                            }`}
                          >
                            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#78716c]">
                              {msg.role === "user" ? "You" : "Study Tutor"}
                            </div>
                            <MarkdownView
                              content={msg.message_markdown}
                              variant="companion"
                            />
                          </div>
                        ))
                      )}
                    </div>

                    <form
                      onSubmit={handleSendDoubt}
                      className="mt-4 space-y-2 border-t border-[#e5dfd5] pt-3"
                    >
                      <label htmlFor="doubt-chat-input" className="sr-only">
                        Ask a doubt about this chunk
                      </label>
                      <textarea
                        ref={doubtTextareaRef}
                        id="doubt-chat-input"
                        rows={3}
                        value={doubtInput}
                        onChange={(e) => setDoubtInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            if (e.nativeEvent.isComposing || e.keyCode === 229) {
                              return;
                            }
                            handleSendDoubt();
                          }
                        }}
                        placeholder="Cross-question this passage… (Enter to send, Shift+Enter for newline)"
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white p-2.5 text-xs leading-relaxed text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
                      />
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={sendingDoubt || !doubtInput.trim()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
                        >
                          {sendingDoubt ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          Ask Doubt
                        </button>
                      </div>
                    </form>
                  </div>
                </div>

                {/* TAB 3: HYBRID NOTES */}
                <div
                  role="tabpanel"
                  aria-labelledby="companion-tab-notes"
                  hidden={companionTab !== "notes"}
                >
                  <div className="space-y-4 p-4">
                    {/* Manual Note Autosave Editor */}
                    <div className="rounded-xl border border-[#e5dfd5] bg-white p-3">
                      <div className="mb-1.5 flex items-center justify-between">
                        <label
                          htmlFor="chunk-manual-note"
                          className="text-xs font-semibold text-[#1c1917]"
                        >
                          Manual Study Note (Markdown)
                        </label>
                        <span className="text-[11px] text-[#78716c]">
                          {noteSaveState === "saving"
                            ? "Autosaving…"
                            : noteSaveState === "saved"
                              ? "Saved"
                              : "Autosaves on type"}
                        </span>
                      </div>
                      <textarea
                        id="chunk-manual-note"
                        rows={5}
                        value={manualNoteDraft}
                        onChange={(e) => handleManualNoteChange(e.target.value)}
                        placeholder="Write your own synthesis, mnemonics, or summary in Markdown…"
                        className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5 font-mono text-xs leading-relaxed text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                      />
                    </div>

                    {/* Action buttons: AI Notes + Handwritten Photo */}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={handleGenerateAiNotes}
                        disabled={generatingAiNotes}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
                      >
                        {generatingAiNotes ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5 text-[#9a3412]" />
                        )}
                        Auto-Generate Notes
                      </button>

                      <button
                        type="button"
                        onClick={() => handwrittenInputRef.current?.click()}
                        disabled={uploadingPhoto}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
                      >
                        {uploadingPhoto ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Camera className="h-3.5 w-3.5 text-[#0f766e]" />
                        )}
                        Add Handwritten Note Photo
                      </button>
                      <input
                        ref={handwrittenInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={handleHandwrittenPhotoSelected}
                        className="hidden"
                      />
                    </div>

                    {/* AI & Handwritten notes list */}
                    <div className="space-y-3">
                      {chunkNotes
                        .filter((n) => n.id !== manualNoteId)
                        .map((n) => (
                          <article
                            key={n.id}
                            className="rounded-xl border border-[#e5dfd5] bg-white p-3.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                  n.note_type === "ai_generated"
                                    ? "border-amber-200 bg-amber-50 text-amber-900"
                                    : n.note_type === "handwritten_image"
                                      ? "border-teal-200 bg-teal-50 text-teal-900"
                                      : "border-stone-200 bg-stone-100 text-stone-700"
                                }`}
                              >
                                {n.note_type === "ai_generated"
                                  ? "AI Generated"
                                  : n.note_type === "handwritten_image"
                                    ? "Handwritten Photo"
                                    : "Manual Note"}
                              </span>

                              <button
                                type="button"
                                onClick={() => handleDeleteNote(n.id)}
                                aria-label="Delete note"
                                className="rounded p-1 text-[#a8a29e] hover:bg-rose-50 hover:text-rose-700"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>

                            {n.image_path && (
                              <div className="mt-2.5">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={`/api/uploads/${n.image_path}`}
                                  alt="Handwritten study note"
                                  className="max-h-60 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] object-contain"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleOcrHandwrittenNote(n.id)}
                                  disabled={ocrLoadingId === n.id}
                                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
                                >
                                  {ocrLoadingId === n.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <ScanText className="h-3.5 w-3.5" />
                                  )}
                                  {n.content_markdown
                                    ? "Re-run OCR"
                                    : "Extract Text (OCR)"}
                                </button>
                              </div>
                            )}

                            {n.content_markdown && (
                              <div className="mt-2.5">
                                <MarkdownView
                                  content={n.content_markdown}
                                  variant="companion"
                                />
                              </div>
                            )}
                          </article>
                        ))}
                    </div>
                  </div>
                </div>

                {/* TAB 4: ANOMALIES */}
                <div
                  role="tabpanel"
                  aria-labelledby="companion-tab-anomalies"
                  hidden={companionTab !== "anomalies"}
                >
                  <div className="space-y-3 p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[#57534e]">
                        Chunk anomalies
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          switchMainView("subject_anomalies", "reader")
                        }
                        className="text-xs font-medium text-[#9a3412] hover:underline"
                      >
                        View Subject Anomaly Log →
                      </button>
                    </div>

                    {chunkAnomalies.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white/70 p-5 text-center text-xs leading-relaxed text-[#57534e]">
                        Spot something contradictory, outdated, or suspicious?
                        Highlight the text in the reader and click{" "}
                        <strong>Flag Anomaly</strong>.
                      </div>
                    ) : (
                      chunkAnomalies.map((a) => (
                        <article
                          key={a.id}
                          className="rounded-xl border border-[#e5dfd5] bg-white p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => toggleAnomalyStatus(a)}
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                a.status === "open"
                                  ? "border-amber-300 bg-amber-50 text-amber-900"
                                  : "border-teal-300 bg-teal-50 text-teal-900"
                              }`}
                            >
                              {a.status === "open" ? "Open · Resolve" : "Resolved"}
                            </button>
                            <span className="text-[10px] text-[#a8a29e]">
                              {String(a.created_at || "").slice(0, 10)}
                            </span>
                          </div>
                          <blockquote className="mt-2 border-l-2 border-amber-400 pl-2.5 text-xs italic text-[#57534e]">
                            &ldquo;{a.quoted_text}&rdquo;
                          </blockquote>
                          <p className="mt-2 text-xs leading-relaxed text-[#1c1917]">
                            {a.user_note}
                          </p>
                        </article>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
              </div>
            }
          />
        </aside>
      </div>

      {/* FLOATING TEXT SELECTION POPOVER */}
      {selectionState && (
        <div
          style={{
            position: "fixed",
            top: selectionState.top,
            left: selectionState.left,
            transform:
              selectionState.top > 120
                ? "translate(-50%, -100%)"
                : "translate(-50%, 0)",
          }}
          className="z-40 w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-[#d6cbbd] bg-[#1c1917] p-2.5 text-white shadow-xl"
        >
          {selectionState.mode === "actions" ? (
            <div className="space-y-2">
              {selectionState.anchor && (
                <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2">
                  <span className="text-[10px] font-medium text-stone-300">
                    Highlight
                  </span>
                  <VibgyorHighlightToolbar
                    size="sm"
                    busy={savingHighlight}
                    onSelectColor={(color) => void handleCreateHighlight(color)}
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1">
                {LANGUAGE_MODES.map((lang) => (
                  <button
                    key={lang.id}
                    type="button"
                    onClick={() => setExplainLang(lang.id)}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                      explainLang === lang.id
                        ? "bg-[#9a3412] text-white"
                        : "bg-white/10 text-stone-200 hover:bg-white/20"
                    }`}
                  >
                    {lang.shortLabel}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleExplainSelection}
                  disabled={explaining}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-[#1c1917] hover:bg-stone-100 disabled:opacity-60"
                >
                  {explaining ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Lightbulb className="h-3.5 w-3.5 text-[#9a3412]" />
                  )}
                  Explain
                </button>

                <VisualizeSplitButton
                  chunkId={activeChunk?.id}
                  selectedText={selectionState.text}
                  loading={visualizing}
                  hasSelection
                  compact
                  onRunVisualize={(params) =>
                    handleRunVisualize(params, selectionState.text)
                  }
                />

                <button
                  type="button"
                  onClick={handleAskDoubtFromSelection}
                  className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-white/25"
                >
                  <MessageCircleQuestion className="h-3.5 w-3.5" />
                  Doubt
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setSelectionState((prev) =>
                      prev ? { ...prev, mode: "anomaly_form" } : null
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 px-2.5 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/30"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Flag
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmitAnomaly} className="space-y-2">
              <div className="flex items-center justify-between text-[11px] text-amber-200">
                <span className="font-medium">Flag Anomaly on Excerpt</span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectionState((prev) =>
                      prev ? { ...prev, mode: "actions" } : null
                    )
                  }
                  className="text-stone-300 hover:text-white"
                >
                  Back
                </button>
              </div>
              <label htmlFor="quick-anomaly-note" className="sr-only">
                Why does this passage seem contradictory or inaccurate?
              </label>
              <textarea
                id="quick-anomaly-note"
                rows={2}
                autoFocus
                required
                value={anomalyReason}
                onChange={(e) => setAnomalyReason(e.target.value)}
                placeholder="Why is this contradictory, inaccurate, or suspicious?"
                className="w-full rounded-lg border border-stone-700 bg-stone-900 p-2 text-xs text-white placeholder:text-stone-400 focus:border-amber-400 focus:outline-none"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectionState(null)}
                  className="rounded px-2 py-1 text-[11px] text-stone-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAnomaly || !anomalyReason.trim()}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-stone-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {savingAnomaly && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  Save Anomaly
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* CLICKED HIGHLIGHT POPOVER */}
      {activePopoverHighlight && selectedHighlightPopover && (
        <HighlightPopover
          highlight={activePopoverHighlight}
          anchorRect={selectedHighlightPopover.anchorRect}
          busy={savingHighlight}
          onChangeColor={(id, color) => handleUpdateHighlight(id, { color })}
          onSaveNote={(id, note) => handleUpdateHighlight(id, { note })}
          onExplain={(hl) => void handleExplainText(hl.chunk_id, hl.exact_text)}
          onVisualize={(hl) =>
            void handleRunVisualize(
              { mode: "auto", preset: "auto_best_fit" },
              hl.exact_text
            )
          }
          onDelete={(id) => handleDeleteHighlight(id)}
          onClose={() => {
            setSelectedHighlightPopover(null);
            setActiveHighlightId(null);
          }}
        />
      )}

      {/* MODALS & DRAWERS */}
      <StudyMaterialManagerDrawer
        open={materialManagerOpen}
        onClose={() => setMaterialManagerOpen(false)}
        subjectId={subject.id}
        materials={materials}
        onMaterialsChanged={refreshSubjectWorkspace}
        onAddMaterial={() => setIngestOpen(true)}
        onMissingApiKey={() => setSettingsOpen(true)}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onSaved={(next) => {
          setSettings(next);
          setExplainLang(next.defaultLanguage);
        }}
      />

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        currentSubjectId={subject.id}
        onJumpToChunk={(chunkId, hit) => {
          selectChunk(chunkId);
          if (hit.entity_type === "note") setCompanionTab("notes");
          else if (hit.entity_type === "explanation")
            setCompanionTab("explanations");
          else if (hit.entity_type === "anomaly") setCompanionTab("anomalies");
        }}
      />

      <SubjectModal
        open={editSubjectOpen}
        onClose={() => setEditSubjectOpen(false)}
        initialSubject={subject}
        onSaved={(updated) => {
          setSubject(updated);
          void refreshSubjectWorkspace();
          router.refresh();
        }}
      />

      <IngestModal
        open={ingestOpen}
        onClose={() => setIngestOpen(false)}
        subjectId={subject.id}
        onIngested={refreshSubjectWorkspace}
        onMissingApiKey={() => setSettingsOpen(true)}
      />

      {liveVoiceOpen && activeChunk && (
        <LiveVoiceDrawer
          open={liveVoiceOpen}
          onClose={() => {
            setLiveVoiceOpen(false);
            setVoicePreset("standard");
          }}
          subjectId={subject.id}
          chunk={activeChunk}
          defaultLanguage={settings.defaultLanguage}
          activeNode={activeExamNode}
          examName={examProfile?.name}
          initialPreset={voicePreset}
          onTeachToMasterEvaluated={() => void refreshExamData()}
          onMissingApiKey={() => {
            setLiveVoiceOpen(false);
            setSettingsOpen(true);
          }}
        />
      )}

      <BlueprintSetupModal
        open={blueprintSetupOpen}
        onClose={() => setBlueprintSetupOpen(false)}
        activeProfile={examProfile}
        onSaved={(savedProfile) => {
          setExamProfile(savedProfile);
          setBlueprintSetupOpen(false);
          void refreshExamData(savedProfile.id);
        }}
      />

      <SocraticTutorDrawer
        open={tutorOpen}
        onClose={() => setTutorOpen(false)}
        subjectId={subject.id}
        activeChunkId={activeChunkId}
        activeChunkTitle={activeChunk?.topic_title ?? null}
        initialConceptPrompt={tutorInitialPrompt}
        hasAiKey={settings.hasApiKey}
        onGapLogged={() => setGapRefreshNonce((n) => n + 1)}
        onArtifactSaved={() => setCompanionRefreshNonce((n) => n + 1)}
      />

      <LiveLectureRecorder
        open={lectureRecorderOpen}
        onClose={() => setLectureRecorderOpen(false)}
        subjectId={subject.id}
        defaultLanguage={settings.defaultLanguage}
        onLectureIngested={() => {
          setCompanionRefreshNonce((n) => n + 1);
          void refreshSubjectWorkspace();
        }}
      />

      <CaTestGeneratorModal
        subjectId={subject.id}
        subjectTitle={subject.title}
        open={caTestOpen}
        onClose={() => setCaTestOpen(false)}
        initialFilter={caTestPrefill || undefined}
        onEntriesUpdated={() => {
          setCaCalendarNonce((n) => n + 1);
          void refreshSubjectWorkspace();
        }}
      />
    </div>
  );
}
