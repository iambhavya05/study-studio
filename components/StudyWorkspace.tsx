"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Camera,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  FilePlus2,
  FileText,
  GraduationCap,
  Highlighter,
  Layers,
  Lightbulb,
  Loader2,
  MessageCircleQuestion,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RotateCcw,
  Scale,
  ScanText,
  Send,
  SlidersHorizontal,
  Sparkles,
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
import {
  VisualizeSplitButton,
  type VisualizeRunParams,
} from "./VisualizeSplitButton";
import { VisualRegenerateBar } from "./VisualRegenerateBar";
import { VibgyorHighlightToolbar } from "./VibgyorHighlightToolbar";
import { HighlightPopover } from "./HighlightPopover";
import { HighlightsBrowser } from "./HighlightsBrowser";
import {
  applyHighlightsToDom,
  createHighlightAnchorFromRange,
  type HighlightAnchorData,
} from "@/lib/highlights/anchor";
import { DOMAIN_MAP, LANGUAGE_MODES, LANGUAGE_MODE_MAP } from "@/lib/domains";
import type {
  Anomaly,
  AppSettings,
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

type CompanionTab =
  | "explanations"
  | "visuals"
  | "doubts"
  | "notes"
  | "anomalies";
type MainView =
  | "reader"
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
  requestedChunkId?: string;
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
  requestedChunkId,
}: StudyWorkspaceProps) {
  const router = useRouter();

  const [subject, setSubject] = useState<Subject>(initialSubject);
  const [sources, setSources] = useState<Source[]>(initialSources);
  const [chunks, setChunks] = useState<Chunk[]>(initialChunks);
  const [materials, setMaterials] =
    useState<StudyMaterial[]>(initialMaterials);
  const [highlights, setHighlights] =
    useState<HighlightRecord[]>(initialHighlights);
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
  const [mainView, setMainView] = useState<MainView>("reader");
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

  const progressStats = useMemo(() => {
    const total = chunks.length;
    const consumed = chunks.filter(
      (c) => c.status === "supposedly_consumed" || c.status === "verified"
    ).length;
    const verified = chunks.filter((c) => c.status === "verified").length;
    const pct = total > 0 ? Math.round((consumed / total) * 100) : 0;
    return { total, consumed, verified, pct };
  }, [chunks]);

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
      if (nextPane) setMobilePane(nextPane);
    },
    []
  );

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
      };
      setSubject(data.subject);
      setSources(data.sources);
      setChunks(data.chunks);
      setSubjectAnomalies(data.anomalies);
      setSubjectNotes(data.notes);
      if (data.materials) setMaterials(data.materials);
      if (data.highlights) setHighlights(data.highlights);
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
  }, [activeChunkId]);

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
  async function handleExplainText(chunkId: string, selectedText: string) {
    setExplaining(true);
    try {
      const res = await fetch(`/api/chunks/${chunkId}/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selected_text: selectedText,
          language_mode: explainLang,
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
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenSearch={() => setSearchOpen(true)}
        breadcrumb={{
          subjectTitle: subject.title,
          domainLabel: domain.label,
          domainBadgeClass: domain.badgeClass,
        }}
      />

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
          } w-full flex-col border-r border-[#e5dfd5] bg-[#f3efe9]/65 xl:flex ${
            sidebarOpen
              ? "xl:w-72 2xl:w-80"
              : "xl:w-0 xl:overflow-hidden xl:border-r-0"
          } shrink-0 transition-all`}
        >
          <div className="flex items-start justify-between gap-2 border-b border-[#e5dfd5] p-4">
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

          {/* Progress & Ingest CTA */}
          <div className="space-y-3 border-b border-[#e5dfd5] px-4 py-3">
            <div>
              <div className="flex items-center justify-between text-[11px] text-[#57534e]">
                <span>
                  {progressStats.consumed}/{progressStats.total} consumed
                </span>
                <span className="font-semibold text-[#1c1917]">
                  {progressStats.pct}%
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]">
                <div
                  className="h-full rounded-full bg-[#9a3412] transition-all"
                  style={{ width: `${progressStats.pct}%` }}
                />
              </div>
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

            <div className="grid grid-cols-3 gap-1.5">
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

          {/* Material-Grouped Outline */}
          <SidebarSourceGroups
            materials={materials}
            chunks={chunks}
            activeChunkId={activeChunkId}
            onSelectChunk={(cid) => void selectChunk(cid)}
            onOpenMaterialManager={() => setMaterialManagerOpen(true)}
            isReaderView={mainView === "reader"}
          />
        </aside>

        {/* CENTER READER / SUBJECT VIEWS */}
        <section
          className={`${
            mobilePane === "reader" ? "flex" : "hidden"
          } min-w-0 flex-1 flex-col bg-white xl:flex`}
        >
          {/* Reader Sub-Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] bg-[#faf8f5]/70 px-4 py-2.5 sm:px-6">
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

              {mainView === "reader" ? (
                activeChunk ? (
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
                ) : (
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#1c1917]">
                    <BookOpen className="h-4 w-4 text-[#9a3412]" />
                    Study Reader
                  </div>
                )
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
            </div>

            {mainView === "reader" ? (
              activeChunk ? (
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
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

          {/* Center Body */}
          <div
            ref={readerContainerRef}
            onScroll={handleReaderScroll}
            className="flex-1 overflow-y-auto px-5 py-8 sm:px-10"
          >
            {mainView === "evaluate" ? (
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
                  />
                )}
              </div>
            ) : mainView === "dashboard" ? (
              <SubjectDashboard
                subjectTitle={subject.title}
                dashboard={liveDashboard}
                onJumpToChunk={(cid) => selectChunk(cid)}
                onOpenAnomalies={() => switchMainView("subject_anomalies")}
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

                <ChunkAudioBar
                  key={activeChunk.id}
                  chunkId={activeChunk.id}
                  topicTitle={activeChunk.topic_title}
                  contentMarkdown={activeChunk.content_markdown}
                  onActiveParagraphChange={setActiveTtsParaIdx}
                />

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
            mainView === "evaluate" || mainView === "dashboard"
              ? "hidden"
              : mobilePane === "companion"
                ? "flex xl:flex"
                : "hidden xl:flex"
          } w-full shrink-0 flex-col border-l border-[#e5dfd5] bg-[#faf8f5] xl:w-[420px]`}
        >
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
            {!activeChunk ? (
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
                              {new Date(exp.created_at).toLocaleTimeString([], {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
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
                              {new Date(a.created_at).toLocaleDateString()}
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
          onClose={() => setLiveVoiceOpen(false)}
          subjectId={subject.id}
          chunk={activeChunk}
          defaultLanguage={settings.defaultLanguage}
          onMissingApiKey={() => {
            setLiveVoiceOpen(false);
            setSettingsOpen(true);
          }}
        />
      )}
    </div>
  );
}
