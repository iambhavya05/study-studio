"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  Circle,
  Edit3,
  FlaskConical,
  Link2,
  Loader2,
  Mic,
  Plus,
  Send,
  Sparkles,
  Table2,
  Trash2,
  Unlink,
  Volume2,
} from "lucide-react";
import { DOMAIN_MAP, STUDY_DOMAINS, SIMULATION_PERSONAS, defaultSimulationRoleForDomain } from "@/lib/domains";
import { MarkdownView } from "./MarkdownView";
import { ModalDialog } from "./ModalDialog";
import { TrackVaultPanel } from "./TrackVaultPanel";
import type {
  BloomLevel,
  DomainCategory,
  EvaluationDifficulty,
  LiveSession,
  LiveTurn,
  SimulationRole,
  Subject,
} from "@/lib/types";
import type {
  GoalTrack,
  ResearchApproach,
  ResearchApproachStatus,
  TrackMilestone,
  TrackSubjectLink,
  TrackVaultFile,
} from "@/types/study-studio-v6";

export interface ResearchTrackViewProps {
  track: GoalTrack;
  milestones: TrackMilestone[];
  subjectLinks: TrackSubjectLink[];
  subjects: Subject[];
  approaches: ResearchApproach[];
  vaultFiles: TrackVaultFile[];
  onTrackUpdated?: () => void | Promise<void>;
}

const PHD_STAGES: ReadonlyArray<{
  key: string;
  label: string;
  description: string;
}> = [
  {
    key: "literature_review",
    label: "Literature Review",
    description: "Survey prior work, upload papers to the Vault, and isolate gaps.",
  },
  {
    key: "problem_formulation",
    label: "Problem Formulation",
    description: "Sharpen the core research question, assumptions, and falsifiable hypotheses.",
  },
  {
    key: "approaches_experiments",
    label: "Approaches & Experiments",
    description: "Compare competing methodologies, run experiments, and log empirical findings.",
  },
  {
    key: "synthesis_writing",
    label: "Synthesis & Writing",
    description: "Distill validated findings, refute dead ends, and draft thesis artifacts.",
  },
  {
    key: "defense_viva",
    label: "Defense Viva",
    description: "Stress-test every underlying theoretical claim under oral cross-examination.",
  },
];

const APPROACH_STATUS_META: Record<
  ResearchApproachStatus,
  { label: string; badgeClass: string }
> = {
  exploring: {
    label: "Exploring",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  active: {
    label: "Active",
    badgeClass: "border-amber-200 bg-amber-50 text-[#9a3412]",
  },
  validated: {
    label: "Validated",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  parked: {
    label: "Parked",
    badgeClass: "border-stone-200 bg-stone-100 text-stone-700",
  },
  refuted: {
    label: "Refuted",
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
  },
};

function parseConfig(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function resolveStageIndex(config: Record<string, unknown>): number {
  const raw =
    typeof config.researchStage === "string"
      ? config.researchStage.trim().toLowerCase()
      : "";
  if (!raw) return 0;
  const idx = PHD_STAGES.findIndex(
    (s) => s.label.toLowerCase() === raw || s.key.toLowerCase() === raw
  );
  return idx >= 0 ? idx : 0;
}

function parseAssumptions(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function ResearchTrackView({
  track,
  milestones,
  subjectLinks,
  subjects,
  approaches,
  vaultFiles,
  onTrackUpdated,
}: ResearchTrackViewProps) {
  const uid = useId();

  // Prop-synced local state
  const [localTrack, setLocalTrack] = useState<GoalTrack>(track);
  const [prevTrack, setPrevTrack] = useState<GoalTrack>(track);
  if (prevTrack !== track) {
    setPrevTrack(track);
    setLocalTrack(track);
  }

  const [localMilestones, setLocalMilestones] =
    useState<TrackMilestone[]>(milestones);
  const [prevMilestones, setPrevMilestones] =
    useState<TrackMilestone[]>(milestones);
  if (prevMilestones !== milestones) {
    setPrevMilestones(milestones);
    setLocalMilestones(milestones);
  }

  const [localLinks, setLocalLinks] =
    useState<TrackSubjectLink[]>(subjectLinks);
  const [prevLinks, setPrevLinks] = useState<TrackSubjectLink[]>(subjectLinks);
  if (prevLinks !== subjectLinks) {
    setPrevLinks(subjectLinks);
    setLocalLinks(subjectLinks);
  }

  const [localSubjects, setLocalSubjects] = useState<Subject[]>(subjects);
  const [prevSubjects, setPrevSubjects] = useState<Subject[]>(subjects);
  if (prevSubjects !== subjects) {
    setPrevSubjects(subjects);
    setLocalSubjects(subjects);
  }

  const [localApproaches, setLocalApproaches] =
    useState<ResearchApproach[]>(approaches);
  const [prevApproaches, setPrevApproaches] =
    useState<ResearchApproach[]>(approaches);
  if (prevApproaches !== approaches) {
    setPrevApproaches(approaches);
    setLocalApproaches(approaches);
  }

  const [localVaultFiles, setLocalVaultFiles] =
    useState<TrackVaultFile[]>(vaultFiles);
  const [prevVaultFiles, setPrevVaultFiles] =
    useState<TrackVaultFile[]>(vaultFiles);
  if (prevVaultFiles !== vaultFiles) {
    setPrevVaultFiles(vaultFiles);
    setLocalVaultFiles(vaultFiles);
  }

  // Problem statement & track settings
  const [editingProblem, setEditingProblem] = useState(false);
  const [problemDraft, setProblemDraft] = useState(
    track.objective_statement || ""
  );
  const [savingStage, setSavingStage] = useState(false);
  const [savingProblem, setSavingProblem] = useState(false);

  // Milestones inline add
  const [newMilestoneTitle, setNewMilestoneTitle] = useState("");
  const [newMilestoneDate, setNewMilestoneDate] = useState(
    track.target_date || new Date().toISOString().slice(0, 10)
  );
  const [savingMilestone, setSavingMilestone] = useState(false);

  // Approaches state
  const [approachFilter, setApproachFilter] = useState<
    "all" | ResearchApproachStatus
  >("all");
  const [approachViewMode, setApproachViewMode] = useState<"matrix" | "cards">(
    "matrix"
  );
  const [approachModalOpen, setApproachModalOpen] = useState(false);
  const [editingApproach, setEditingApproach] =
    useState<ResearchApproach | null>(null);
  const [apTitle, setApTitle] = useState("");
  const [apHypothesis, setApHypothesis] = useState("");
  const [apMethodology, setApMethodology] = useState("");
  const [apFindings, setApFindings] = useState("");
  const [apAssumptionsText, setApAssumptionsText] = useState("");
  const [apStatus, setApStatus] = useState<ResearchApproachStatus>("exploring");
  const [savingApproach, setSavingApproach] = useState(false);

  // Subject linking modal
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [allAvailableSubjects, setAllAvailableSubjects] = useState<Subject[]>(
    subjects
  );
  const [loadingAllSubjects, setLoadingAllSubjects] = useState(false);
  const [linkMode, setLinkMode] = useState<"existing" | "create">("existing");
  const [selectedSubjectId, setSelectedSubjectId] = useState("");
  const [linkRoleLabel, setLinkRoleLabel] = useState("Theory Foundation");
  const [newSubjTitle, setNewSubjTitle] = useState("");
  const [newSubjObjective, setNewSubjObjective] = useState("");
  const [newSubjDomain, setNewSubjDomain] = useState<DomainCategory>("infra");
  const [savingSubjectLink, setSavingSubjectLink] = useState(false);

  // Quick Mock Defense Viva modal
  const [vivaSubject, setVivaSubject] = useState<Subject | null>(null);
  const [vivaRole, setVivaRole] =
    useState<SimulationRole>("general_interviewer");
  const [vivaDifficulty, setVivaDifficulty] =
    useState<EvaluationDifficulty>("hard");
  const [vivaMinutes, setVivaMinutes] = useState(5);
  const [vivaSession, setVivaSession] = useState<LiveSession | null>(null);
  const [vivaTurns, setVivaTurns] = useState<LiveTurn[]>([]);
  const [vivaUserText, setVivaUserText] = useState("");
  const [vivaStarting, setVivaStarting] = useState(false);
  const [vivaSending, setVivaSending] = useState(false);
  const [vivaCompleting, setVivaCompleting] = useState(false);
  const [vivaAudioUrl, setVivaAudioUrl] = useState<string | null>(null);
  const vivaAudioRef = useRef<HTMLAudioElement | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const parsedConfig = useMemo(
    () => parseConfig(localTrack.config_json),
    [localTrack.config_json]
  );
  const currentStageIndex = resolveStageIndex(parsedConfig);
  const currentStage = PHD_STAGES[currentStageIndex];

  const subjectById = useMemo(
    () => new Map(localSubjects.map((s) => [s.id, s])),
    [localSubjects]
  );

  const vaultCountByApproach = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of localVaultFiles) {
      if (f.approach_id) {
        map.set(f.approach_id, (map.get(f.approach_id) || 0) + 1);
      }
    }
    return map;
  }, [localVaultFiles]);

  const filteredApproaches = useMemo(() => {
    if (approachFilter === "all") return localApproaches;
    return localApproaches.filter((a) => a.status === approachFilter);
  }, [localApproaches, approachFilter]);

  useEffect(() => {
    if (vivaAudioUrl && vivaAudioRef.current) {
      void vivaAudioRef.current.play().catch(() => {});
    }
  }, [vivaAudioUrl]);

  function applyTrackBundle(bundle: {
    track?: GoalTrack;
    milestones?: TrackMilestone[];
    subjectLinks?: TrackSubjectLink[];
    subjects?: Subject[];
    approaches?: ResearchApproach[];
    vaultFiles?: TrackVaultFile[];
  }) {
    if (bundle.track) setLocalTrack(bundle.track);
    if (Array.isArray(bundle.milestones)) setLocalMilestones(bundle.milestones);
    if (Array.isArray(bundle.subjectLinks)) setLocalLinks(bundle.subjectLinks);
    if (Array.isArray(bundle.subjects)) setLocalSubjects(bundle.subjects);
    if (Array.isArray(bundle.approaches)) setLocalApproaches(bundle.approaches);
    if (Array.isArray(bundle.vaultFiles)) setLocalVaultFiles(bundle.vaultFiles);
  }

  async function handleStageSelect(stageLabel: string) {
    setSavingStage(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            config: { researchStage: stageLabel },
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update PhD research stage.");
      }
      applyTrackBundle(data);
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update stage."
      );
    } finally {
      setSavingStage(false);
    }
  }

  async function handleSaveProblemStatement(e: React.FormEvent) {
    e.preventDefault();
    setSavingProblem(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            objective_statement: problemDraft.trim(),
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save problem statement.");
      }
      applyTrackBundle(data);
      setEditingProblem(false);
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save problem statement."
      );
    } finally {
      setSavingProblem(false);
    }
  }

  async function handleToggleMilestone(m: TrackMilestone) {
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            toggleMilestone: { id: m.id, is_completed: !m.is_completed },
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to toggle milestone.");
      applyTrackBundle(data);
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to toggle milestone."
      );
    }
  }

  async function handleAddMilestone(e: React.FormEvent) {
    e.preventDefault();
    if (!newMilestoneTitle.trim() || !newMilestoneDate.trim()) return;
    setSavingMilestone(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            addMilestone: {
              title: newMilestoneTitle.trim(),
              event_date: newMilestoneDate.trim(),
              badge_type: "milestone",
            },
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to add milestone.");
      applyTrackBundle(data);
      setNewMilestoneTitle("");
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to add milestone."
      );
    } finally {
      setSavingMilestone(false);
    }
  }

  function openNewApproachModal() {
    setEditingApproach(null);
    setApTitle("");
    setApHypothesis("");
    setApMethodology("");
    setApFindings("");
    setApAssumptionsText("");
    setApStatus("exploring");
    setApproachModalOpen(true);
  }

  function openEditApproachModal(ap: ResearchApproach) {
    setEditingApproach(ap);
    setApTitle(ap.title);
    setApHypothesis(ap.hypothesis);
    setApMethodology(ap.methodology_markdown);
    setApFindings(ap.findings_markdown);
    setApAssumptionsText(parseAssumptions(ap.assumptions_json).join("\n"));
    setApStatus(ap.status);
    setApproachModalOpen(true);
  }

  async function handleSaveApproach(e: React.FormEvent) {
    e.preventDefault();
    if (!apTitle.trim()) return;
    setSavingApproach(true);
    setErrorMsg(null);

    const assumptions = apAssumptionsText
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean);

    try {
      const url = `/api/tracks/${encodeURIComponent(localTrack.id)}/approaches`;
      const res = await fetch(url, {
        method: editingApproach ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(editingApproach ? { approachId: editingApproach.id } : {}),
          title: apTitle.trim(),
          hypothesis: apHypothesis.trim(),
          methodology_markdown: apMethodology,
          findings_markdown: apFindings,
          assumptions,
          status: apStatus,
        }),
      });
      const data = (await res.json()) as {
        approach?: ResearchApproach;
        error?: string;
      };
      if (!res.ok || !data.approach) {
        throw new Error(data.error || "Failed to save research approach.");
      }
      if (editingApproach) {
        setLocalApproaches((prev) =>
          prev.map((a) => (a.id === data.approach!.id ? data.approach! : a))
        );
      } else {
        setLocalApproaches((prev) => [...prev, data.approach!]);
      }
      setApproachModalOpen(false);
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save approach."
      );
    } finally {
      setSavingApproach(false);
    }
  }

  async function handleQuickStatusChange(
    ap: ResearchApproach,
    nextStatus: ResearchApproachStatus
  ) {
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}/approaches`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ approachId: ap.id, status: nextStatus }),
        }
      );
      const data = (await res.json()) as {
        approach?: ResearchApproach;
        error?: string;
      };
      if (!res.ok || !data.approach) {
        throw new Error(data.error || "Failed to update approach status.");
      }
      setLocalApproaches((prev) =>
        prev.map((a) => (a.id === data.approach!.id ? data.approach! : a))
      );
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update status."
      );
    }
  }

  async function handleDeleteApproach(ap: ResearchApproach) {
    if (!window.confirm(`Delete competing approach "${ap.title}"?`)) return;
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}/approaches?approachId=${encodeURIComponent(ap.id)}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete approach.");
      }
      setLocalApproaches((prev) => prev.filter((a) => a.id !== ap.id));
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to delete approach."
      );
    }
  }

  async function openLinkSubjectModal() {
    setLinkModalOpen(true);
    setLoadingAllSubjects(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/subjects");
      if (res.ok) {
        const data = (await res.json()) as { subjects?: Subject[] };
        if (Array.isArray(data.subjects)) {
          setAllAvailableSubjects(data.subjects);
          const linkedIds = new Set(localLinks.map((l) => l.subject_id));
          const firstUnlinked = data.subjects.find((s) => !linkedIds.has(s.id));
          setSelectedSubjectId(firstUnlinked?.id || "");
        }
      }
    } finally {
      setLoadingAllSubjects(false);
    }
  }

  async function handleSubmitSubjectLink(e: React.FormEvent) {
    e.preventDefault();
    setSavingSubjectLink(true);
    setErrorMsg(null);
    try {
      const payload =
        linkMode === "existing"
          ? {
              linkSubject: {
                subject_id: selectedSubjectId,
                role_label: linkRoleLabel.trim() || "Theory Foundation",
              },
            }
          : {
              createAndLinkSubject: {
                title: newSubjTitle.trim(),
                objective: newSubjObjective.trim(),
                domain_category: newSubjDomain,
                role_label: linkRoleLabel.trim() || "Theory Foundation",
              },
            };

      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to link subject.");
      applyTrackBundle(data);
      setLinkModalOpen(false);
      setNewSubjTitle("");
      setNewSubjObjective("");
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to link subject."
      );
    } finally {
      setSavingSubjectLink(false);
    }
  }

  async function handleUnlinkSubject(subjectId: string) {
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ unlinkSubjectId: subjectId }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to unlink subject.");
      applyTrackBundle(data);
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to unlink subject."
      );
    }
  }

  function openDefenseViva(subject: Subject) {
    setVivaSubject(subject);
    setVivaRole(defaultSimulationRoleForDomain(subject.domain_category));
    setVivaDifficulty("hard");
    setVivaMinutes(5);
    setVivaSession(null);
    setVivaTurns([]);
    setVivaUserText("");
    setVivaAudioUrl(null);
    setErrorMsg(null);
  }

  async function handleStartVivaSession() {
    if (!vivaSubject) return;
    setVivaStarting(true);
    setErrorMsg(null);
    try {
      const blooms: BloomLevel[] = ["understand", "analyze", "evaluate", "create"];
      const res = await fetch("/api/live/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject_id: vivaSubject.id,
          session_type: "simulation",
          simulation_role: vivaRole,
          bloom_levels: blooms,
          difficulty: vivaDifficulty,
          planned_duration_min: vivaMinutes,
        }),
      });
      const data = (await res.json()) as {
        session?: LiveSession;
        error?: string;
      };
      if (!res.ok || !data.session) {
        throw new Error(data.error || "Could not start Defense Viva session.");
      }
      setVivaSession(data.session);

      // Trigger opening examiner question
      const openRes = await fetch(
        `/api/live/sessions/${encodeURIComponent(data.session.id)}/turn`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "ptt",
            user_text: `Begin the oral defense viva on "${vivaSubject.title}" in the context of my research problem: "${localTrack.objective_statement || localTrack.title}". Ask your first probing question.`,
            timestamp_sec: 0,
            tts: true,
          }),
        }
      );
      if (openRes.ok) {
        const turnData = (await openRes.json()) as {
          aiTurn?: LiveTurn;
          audioUrl?: string | null;
        };
        if (turnData.aiTurn) setVivaTurns([turnData.aiTurn]);
        if (turnData.audioUrl) setVivaAudioUrl(turnData.audioUrl);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to start Defense Viva."
      );
    } finally {
      setVivaStarting(false);
    }
  }

  async function handleSendVivaTurn(e: React.FormEvent) {
    e.preventDefault();
    if (!vivaSession || !vivaUserText.trim()) return;
    setVivaSending(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/live/sessions/${encodeURIComponent(vivaSession.id)}/turn`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "ptt",
            user_text: vivaUserText.trim(),
            timestamp_sec: vivaTurns.length * 30,
            tts: true,
          }),
        }
      );
      const data = (await res.json()) as {
        userTurn?: LiveTurn;
        aiTurn?: LiveTurn;
        audioUrl?: string | null;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to send viva response.");
      }
      setVivaUserText("");
      const nextTurns: LiveTurn[] = [];
      if (data.userTurn) nextTurns.push(data.userTurn);
      if (data.aiTurn) nextTurns.push(data.aiTurn);
      if (nextTurns.length > 0) {
        setVivaTurns((prev) => [...prev, ...nextTurns]);
      }
      if (data.audioUrl) setVivaAudioUrl(data.audioUrl);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to process viva turn."
      );
    } finally {
      setVivaSending(false);
    }
  }

  async function handleCompleteVivaSession() {
    if (!vivaSession) return;
    setVivaCompleting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/live/sessions/${encodeURIComponent(vivaSession.id)}/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            actual_duration_sec: Math.max(60, vivaTurns.length * 35),
          }),
        }
      );
      const data = (await res.json()) as {
        session?: LiveSession;
        error?: string;
      };
      if (!res.ok || !data.session) {
        throw new Error(data.error || "Failed to complete & grade viva.");
      }
      setVivaSession(data.session);
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to grade viva session."
      );
    } finally {
      setVivaCompleting(false);
    }
  }

  const linkedSubjectIdSet = new Set(localLinks.map((l) => l.subject_id));
  const unlinkedExistingSubjects = allAvailableSubjects.filter(
    (s) => !linkedSubjectIdSet.has(s.id)
  );

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
        >
          {errorMsg}
        </div>
      )}

      {/* Header + Problem Statement Editor */}
      <section className="rounded-xl border border-[#e5dfd5] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-[#fff7ed] px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[#9a3412]">
                <FlaskConical className="h-3 w-3" aria-hidden="true" />
                Research &amp; PhD Track
              </span>
              {localTrack.target_date && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-0.5 text-[11px] text-[#57534e]">
                  <Calendar className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                  Target: {localTrack.target_date}
                </span>
              )}
              <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[11px] font-medium text-[#0f766e]">
                Stage {currentStageIndex + 1}/5 · {currentStage.label}
              </span>
            </div>
            <h1 className="mt-2 font-serif text-2xl font-medium text-[#1c1917] sm:text-3xl">
              {localTrack.title}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => {
              setProblemDraft(localTrack.objective_statement || "");
              setEditingProblem((prev) => !prev);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
          >
            <Edit3 className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            {editingProblem ? "Cancel Edit" : "Edit Problem Statement"}
          </button>
        </div>

        {editingProblem ? (
          <form onSubmit={handleSaveProblemStatement} className="mt-4 space-y-2.5">
            <label
              htmlFor={`${uid}-problem-stmt`}
              className="block text-xs font-semibold text-[#1c1917]"
            >
              Core Problem Statement &amp; Research Question
            </label>
            <textarea
              id={`${uid}-problem-stmt`}
              rows={3}
              value={problemDraft}
              onChange={(e) => setProblemDraft(e.target.value)}
              placeholder="State the core research gap, falsifiable thesis, or experimental question..."
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingProblem(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingProblem}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
              >
                {savingProblem && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                )}
                Save Problem Statement
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-4 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
              Problem Statement
            </p>
            <p className="mt-1 text-sm leading-relaxed text-[#1c1917]">
              {localTrack.objective_statement ||
                "No research problem statement set yet. Click 'Edit Problem Statement' to define your thesis question."}
            </p>
          </div>
        )}

        {/* 5-Stage PhD Workflow Bar */}
        <div className="mt-5 border-t border-[#f3efe9] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              PhD Research Workflow
            </h2>
            {savingStage && (
              <span className="inline-flex items-center gap-1 text-xs text-[#9a3412]">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                Updating stage…
              </span>
            )}
          </div>

          <ol className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-5">
            {PHD_STAGES.map((stage, idx) => {
              const isActive = idx === currentStageIndex;
              const isCompleted = idx < currentStageIndex;
              return (
                <li key={stage.key}>
                  <button
                    type="button"
                    disabled={savingStage}
                    onClick={() => void handleStageSelect(stage.label)}
                    aria-current={isActive ? "step" : undefined}
                    className={`flex h-full w-full flex-col justify-between rounded-xl border p-3 text-left transition-colors ${
                      isActive
                        ? "border-[#9a3412] bg-[#fff7ed]"
                        : isCompleted
                          ? "border-teal-200 bg-teal-50/60 hover:bg-teal-50"
                          : "border-[#e5dfd5] bg-[#faf8f5]/60 hover:bg-[#faf8f5]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider ${
                          isActive
                            ? "text-[#9a3412]"
                            : isCompleted
                              ? "text-[#0f766e]"
                              : "text-[#78716c]"
                        }`}
                      >
                        Stage {idx + 1}
                      </span>
                      {isCompleted ? (
                        <CheckCircle2
                          className="h-3.5 w-3.5 text-[#0f766e]"
                          aria-hidden="true"
                        />
                      ) : (
                        <Circle
                          className={`h-3.5 w-3.5 ${
                            isActive ? "text-[#9a3412]" : "text-[#d6cbbd]"
                          }`}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <div className="mt-1.5 text-xs font-semibold text-[#1c1917]">
                      {stage.label}
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>

          <p className="mt-2.5 text-xs text-[#57534e]">
            <strong className="text-[#1c1917]">{currentStage.label}:</strong>{" "}
            {currentStage.description}
          </p>
        </div>

        {/* Milestones Strip */}
        <div className="mt-5 border-t border-[#f3efe9] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              Research Milestones ({localMilestones.filter((m) => m.is_completed).length}/{localMilestones.length})
            </h2>
          </div>

          {localMilestones.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {localMilestones.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void handleToggleMilestone(m)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors ${
                    m.is_completed
                      ? "border-teal-200 bg-teal-50 text-[#0f766e] line-through"
                      : "border-[#d6cbbd] bg-white text-[#1c1917] hover:bg-[#faf8f5]"
                  }`}
                >
                  <CheckCircle2
                    className={`h-3.5 w-3.5 ${
                      m.is_completed ? "text-[#0f766e]" : "text-[#a8a29e]"
                    }`}
                    aria-hidden="true"
                  />
                  <span>{m.title}</span>
                  <span className="text-[10px] opacity-75">{m.event_date}</span>
                </button>
              ))}
            </div>
          )}

          <form
            onSubmit={handleAddMilestone}
            className="mt-3 flex flex-wrap items-end gap-2"
          >
            <div className="min-w-[200px] flex-1">
              <label
                htmlFor={`${uid}-ms-title`}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Add Milestone
              </label>
              <input
                id={`${uid}-ms-title`}
                type="text"
                value={newMilestoneTitle}
                onChange={(e) => setNewMilestoneTitle(e.target.value)}
                placeholder="e.g., Literature synthesis freeze, IRB / Qualifying exam"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor={`${uid}-ms-date`}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Date
              </label>
              <input
                id={`${uid}-ms-date`}
                type="date"
                value={newMilestoneDate}
                onChange={(e) => setNewMilestoneDate(e.target.value)}
                className="rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={savingMilestone || !newMilestoneTitle.trim()}
              className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              Add
            </button>
          </form>
        </div>
      </section>

      {/* Multi-Approach Comparison Matrix */}
      <section
        aria-label="Competing Research Approaches"
        className="rounded-xl border border-[#e5dfd5] bg-white p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-4">
          <div>
            <h2 className="font-serif text-lg font-medium text-[#1c1917]">
              Competing Approaches &amp; Hypothesis Matrix
            </h2>
            <p className="text-xs text-[#57534e]">
              Track parallel paths to the same research problem—compare
              hypotheses, explicit assumptions, methodology, and empirical
              outcomes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5">
              <button
                type="button"
                onClick={() => setApproachViewMode("matrix")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                  approachViewMode === "matrix"
                    ? "bg-white text-[#1c1917] shadow-xs"
                    : "text-[#57534e]"
                }`}
              >
                <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                Matrix
              </button>
              <button
                type="button"
                onClick={() => setApproachViewMode("cards")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  approachViewMode === "cards"
                    ? "bg-white text-[#1c1917] shadow-xs"
                    : "text-[#57534e]"
                }`}
              >
                Detailed Cards
              </button>
            </div>
            <button
              type="button"
              onClick={openNewApproachModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New Approach
            </button>
          </div>
        </div>

        {/* Status Filter Pills */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {(["all", "exploring", "active", "validated", "parked", "refuted"] as const).map(
            (st) => {
              const count =
                st === "all"
                  ? localApproaches.length
                  : localApproaches.filter((a) => a.status === st).length;
              const active = approachFilter === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setApproachFilter(st)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                    active
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                  }`}
                >
                  <span>{st === "all" ? "All" : APPROACH_STATUS_META[st].label}</span>
                  <span className="tabular-nums opacity-75">{count}</span>
                </button>
              );
            }
          )}
        </div>

        {filteredApproaches.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-[#e5dfd5] bg-[#faf8f5]/70 p-8 text-center">
            <FlaskConical
              className="mx-auto h-7 w-7 text-[#a8a29e]"
              aria-hidden="true"
            />
            <p className="mt-2 text-sm font-medium text-[#1c1917]">
              {localApproaches.length === 0
                ? "No competing approaches logged yet"
                : "No approaches match this status"}
            </p>
            <p className="mt-1 text-xs text-[#57534e]">
              Add your primary hypothesis and alternative experimental routes to
              compare assumptions and evidence side by side.
            </p>
            {localApproaches.length === 0 && (
              <button
                type="button"
                onClick={openNewApproachModal}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#7c2d12]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add First Approach
              </button>
            )}
          </div>
        ) : approachViewMode === "matrix" ? (
          <div className="mt-4 overflow-x-auto rounded-xl border border-[#e5dfd5]">
            <table className="w-full min-w-[720px] border-collapse text-left text-xs">
              <thead className="bg-[#faf8f5] text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                <tr>
                  <th className="border-b border-[#e5dfd5] px-3.5 py-2.5">
                    Approach &amp; Status
                  </th>
                  <th className="border-b border-[#e5dfd5] px-3.5 py-2.5">
                    Hypothesis
                  </th>
                  <th className="border-b border-[#e5dfd5] px-3.5 py-2.5">
                    Key Assumptions
                  </th>
                  <th className="border-b border-[#e5dfd5] px-3.5 py-2.5">
                    Methodology &amp; Findings
                  </th>
                  <th className="border-b border-[#e5dfd5] px-3.5 py-2.5 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f3efe9] bg-white align-top">
                {filteredApproaches.map((ap) => {
                  const statusMeta = APPROACH_STATUS_META[ap.status];
                  const assumptions = parseAssumptions(ap.assumptions_json);
                  const vaultCount = vaultCountByApproach.get(ap.id) || 0;
                  return (
                    <tr key={ap.id} className="hover:bg-[#faf8f5]/60">
                      <td className="w-52 px-3.5 py-3">
                        <div className="font-semibold text-[#1c1917]">
                          {ap.title}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <label htmlFor={`${uid}-mat-status-${ap.id}`} className="sr-only">
                            Status for {ap.title}
                          </label>
                          <select
                            id={`${uid}-mat-status-${ap.id}`}
                            value={ap.status}
                            onChange={(e) =>
                              void handleQuickStatusChange(
                                ap,
                                e.target.value as ResearchApproachStatus
                              )
                            }
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusMeta.badgeClass}`}
                          >
                            <option value="exploring">Exploring</option>
                            <option value="active">Active</option>
                            <option value="validated">Validated</option>
                            <option value="parked">Parked</option>
                            <option value="refuted">Refuted</option>
                          </select>
                          {vaultCount > 0 && (
                            <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] text-[#57534e]">
                              {vaultCount} vault {vaultCount === 1 ? "file" : "files"}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3.5 py-3 text-[#44403c]">
                        {ap.hypothesis || (
                          <span className="italic text-[#a8a29e]">
                            No hypothesis recorded
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-3">
                        {assumptions.length === 0 ? (
                          <span className="italic text-[#a8a29e]">None listed</span>
                        ) : (
                          <ul className="list-disc space-y-0.5 pl-4 text-[#44403c]">
                            {assumptions.slice(0, 4).map((a, idx) => (
                              <li key={idx}>{a}</li>
                            ))}
                            {assumptions.length > 4 && (
                              <li className="text-[#78716c]">
                                +{assumptions.length - 4} more
                              </li>
                            )}
                          </ul>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-[#44403c]">
                        {ap.methodology_markdown && (
                          <p className="line-clamp-2 text-[11px] text-[#57534e]">
                            <strong className="text-[#1c1917]">Method:</strong>{" "}
                            {ap.methodology_markdown}
                          </p>
                        )}
                        {ap.findings_markdown && (
                          <p className="mt-1 line-clamp-2 text-[11px] text-[#0f766e]">
                            <strong>Findings:</strong> {ap.findings_markdown}
                          </p>
                        )}
                        {!ap.methodology_markdown && !ap.findings_markdown && (
                          <span className="italic text-[#a8a29e]">
                            Not documented yet
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditApproachModal(ap)}
                            className="rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteApproach(ap)}
                            aria-label={`Delete approach ${ap.title}`}
                            className="rounded-md border border-[#e5dfd5] bg-white p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {filteredApproaches.map((ap) => {
              const statusMeta = APPROACH_STATUS_META[ap.status];
              const assumptions = parseAssumptions(ap.assumptions_json);
              const vaultCount = vaultCountByApproach.get(ap.id) || 0;
              return (
                <article
                  key={ap.id}
                  className="flex flex-col justify-between rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/40 p-4"
                >
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-base font-semibold text-[#1c1917]">
                          {ap.title}
                        </h3>
                        <p className="mt-0.5 text-xs text-[#57534e]">
                          {vaultCount} linked Vault{" "}
                          {vaultCount === 1 ? "artifact" : "artifacts"}
                        </p>
                      </div>
                      <label htmlFor={`${uid}-card-status-${ap.id}`} className="sr-only">
                        Status for {ap.title}
                      </label>
                      <select
                        id={`${uid}-card-status-${ap.id}`}
                        value={ap.status}
                        onChange={(e) =>
                          void handleQuickStatusChange(
                            ap,
                            e.target.value as ResearchApproachStatus
                          )
                        }
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusMeta.badgeClass}`}
                      >
                        <option value="exploring">Exploring</option>
                        <option value="active">Active</option>
                        <option value="validated">Validated</option>
                        <option value="parked">Parked</option>
                        <option value="refuted">Refuted</option>
                      </select>
                    </div>

                    {ap.hypothesis && (
                      <div className="rounded-lg border border-[#e5dfd5] bg-white p-2.5 text-xs text-[#1c1917]">
                        <span className="font-semibold text-[#9a3412]">
                          Hypothesis:{" "}
                        </span>
                        {ap.hypothesis}
                      </div>
                    )}

                    {assumptions.length > 0 && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
                          Assumptions
                        </p>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-[#44403c]">
                          {assumptions.map((a, idx) => (
                            <li key={idx}>{a}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {ap.methodology_markdown && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
                          Methodology
                        </p>
                        <div className="mt-1 rounded-lg border border-[#e5dfd5] bg-white p-2.5">
                          <MarkdownView
                            content={ap.methodology_markdown}
                            variant="companion"
                          />
                        </div>
                      </div>
                    )}

                    {ap.findings_markdown && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0f766e]">
                          Findings &amp; Evidence
                        </p>
                        <div className="mt-1 rounded-lg border border-teal-200 bg-teal-50/40 p-2.5">
                          <MarkdownView
                            content={ap.findings_markdown}
                            variant="companion"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex items-center justify-end gap-2 border-t border-[#e5dfd5] pt-3">
                    <button
                      type="button"
                      onClick={() => openEditApproachModal(ap)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                    >
                      <Edit3 className="h-3 w-3" aria-hidden="true" />
                      Edit Approach
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteApproach(ap)}
                      aria-label={`Delete approach ${ap.title}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-[#57534e] hover:bg-rose-50 hover:text-rose-700"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      Delete
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Embedded Research Vault */}
      <TrackVaultPanel
        trackId={localTrack.id}
        vaultFiles={localVaultFiles}
        approaches={localApproaches}
        onFilesChanged={(next) => setLocalVaultFiles(next)}
        onTrackUpdated={onTrackUpdated}
      />

      {/* Linked Theory Study Subjects + Quick Mock Defense Viva */}
      <section
        aria-label="Linked Theory Study Subjects"
        className="rounded-xl border border-[#e5dfd5] bg-white p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-4">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-[#0f766e]">
              <BookOpen className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                Linked Theory Study Subjects &amp; Defense Viva
              </h2>
              <p className="text-xs text-[#57534e]">
                Connect prerequisite Study Studio subjects and stress-test your
                theoretical foundations with a live Mock Defense Viva.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void openLinkSubjectModal()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs font-semibold text-[#1c1917] hover:bg-[#f3efe9]"
          >
            <Link2 className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Link Theory Subject
          </button>
        </div>

        {localLinks.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-[#e5dfd5] bg-[#faf8f5]/70 p-6 text-center">
            <p className="text-sm font-medium text-[#1c1917]">
              No Theory Study Subjects linked yet
            </p>
            <p className="mt-1 text-xs text-[#57534e]">
              Link foundational Study Subjects (math, domain literature,
              methods) to track mastery and run Defense Viva drills.
            </p>
            <button
              type="button"
              onClick={() => void openLinkSubjectModal()}
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Link Existing or New Subject
            </button>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            {localLinks.map((link) => {
              const subj = subjectById.get(link.subject_id);
              const title = subj?.title || link.subject_title || "Study Subject";
              const studyPct = Math.round(
                subj?.study_percent ?? link.study_percent ?? 0
              );
              const verifiedPct = Math.round(
                subj?.verified_percent ?? link.verified_percent ?? 0
              );
              const domainInfo = subj
                ? DOMAIN_MAP[subj.domain_category] || DOMAIN_MAP.other
                : DOMAIN_MAP.other;

              return (
                <article
                  key={link.id}
                  className="flex flex-col justify-between rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/45 p-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${domainInfo.badgeClass}`}
                        >
                          {domainInfo.label}
                        </span>
                        <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                          {link.role_label}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleUnlinkSubject(link.subject_id)}
                        aria-label={`Unlink ${title}`}
                        className="rounded p-1 text-[#a8a29e] hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <h3 className="mt-2 font-serif text-lg font-medium text-[#1c1917]">
                      {title}
                    </h3>
                    {subj?.objective && (
                      <p className="mt-1 line-clamp-2 text-xs text-[#57534e]">
                        {subj.objective}
                      </p>
                    )}

                    <div className="mt-3 space-y-1.5">
                      <div className="flex justify-between text-[11px] text-[#57534e]">
                        <span>Studied {studyPct}%</span>
                        <span className="font-semibold text-[#0f766e]">
                          Verified {verifiedPct}%
                        </span>
                      </div>
                      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]">
                        {verifiedPct > 0 && (
                          <div
                            className="h-full bg-[#0f766e]"
                            style={{ width: `${verifiedPct}%` }}
                          />
                        )}
                        {studyPct > verifiedPct && (
                          <div
                            className="h-full bg-amber-500"
                            style={{ width: `${studyPct - verifiedPct}%` }}
                          />
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#e5dfd5] pt-3">
                    <Link
                      href={`/subjects/${encodeURIComponent(link.subject_id)}`}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#1c1917] hover:text-[#9a3412]"
                    >
                      Open Subject
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>

                    {subj && (
                      <button
                        type="button"
                        onClick={() => openDefenseViva(subj)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412]/30 bg-[#fff7ed] px-3 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-[#ffedd5]"
                      >
                        <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                        Mock Defense Viva
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Create/Edit Research Approach Modal */}
      <ModalDialog
        open={approachModalOpen}
        onClose={() => setApproachModalOpen(false)}
        title={editingApproach ? "Edit Research Approach" : "New Competing Approach"}
        subtitle="Capture hypothesis, methodology, explicit assumptions, and empirical findings."
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleSaveApproach} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor={`${uid}-ap-title`}
                className="mb-1 block text-xs font-medium text-[#1c1917]"
              >
                Approach Title
              </label>
              <input
                id={`${uid}-ap-title`}
                type="text"
                required
                value={apTitle}
                onChange={(e) => setApTitle(e.target.value)}
                placeholder="e.g., Sparse Attention via Blockwise Routing"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor={`${uid}-ap-status`}
                className="mb-1 block text-xs font-medium text-[#1c1917]"
              >
                Status
              </label>
              <select
                id={`${uid}-ap-status`}
                value={apStatus}
                onChange={(e) =>
                  setApStatus(e.target.value as ResearchApproachStatus)
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              >
                <option value="exploring">Exploring</option>
                <option value="active">Active</option>
                <option value="validated">Validated</option>
                <option value="parked">Parked</option>
                <option value="refuted">Refuted</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor={`${uid}-ap-hyp`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Core Hypothesis
            </label>
            <textarea
              id={`${uid}-ap-hyp`}
              rows={2}
              value={apHypothesis}
              onChange={(e) => setApHypothesis(e.target.value)}
              placeholder="If X holds under constraint Y, then metric Z improves over baseline..."
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor={`${uid}-ap-assump`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Explicit Assumptions (one per line)
            </label>
            <textarea
              id={`${uid}-ap-assump`}
              rows={3}
              value={apAssumptionsText}
              onChange={(e) => setApAssumptionsText(e.target.value)}
              placeholder={"Stationary noise distribution\nBounded gradient norm < 1.0"}
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor={`${uid}-ap-method`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Methodology (Markdown)
            </label>
            <textarea
              id={`${uid}-ap-method`}
              rows={3}
              value={apMethodology}
              onChange={(e) => setApMethodology(e.target.value)}
              placeholder="Experimental setup, datasets, baselines, and ablation controls..."
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor={`${uid}-ap-findings`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Findings &amp; Evidence (Markdown)
            </label>
            <textarea
              id={`${uid}-ap-findings`}
              rows={3}
              value={apFindings}
              onChange={(e) => setApFindings(e.target.value)}
              placeholder="Observed metrics, counter-examples, or failure modes..."
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => setApproachModalOpen(false)}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingApproach}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {savingApproach && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              {editingApproach ? "Save Changes" : "Create Approach"}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Link Theory Subject Modal */}
      <ModalDialog
        open={linkModalOpen}
        onClose={() => setLinkModalOpen(false)}
        title="Link Theory Study Subject"
        subtitle="Connect an existing Study Subject or create a new foundational subject for this research track."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSubmitSubjectLink} className="space-y-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setLinkMode("existing")}
              className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold ${
                linkMode === "existing"
                  ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                  : "border-[#e5dfd5] bg-white text-[#57534e]"
              }`}
            >
              Link Existing Subject
            </button>
            <button
              type="button"
              onClick={() => setLinkMode("create")}
              className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold ${
                linkMode === "create"
                  ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                  : "border-[#e5dfd5] bg-white text-[#57534e]"
              }`}
            >
              Create &amp; Link New Subject
            </button>
          </div>

          <div>
            <label
              htmlFor={`${uid}-link-role`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Role in Research Track
            </label>
            <input
              id={`${uid}-link-role`}
              type="text"
              value={linkRoleLabel}
              onChange={(e) => setLinkRoleLabel(e.target.value)}
              placeholder="e.g., Core Math, Literature Foundation, Methods"
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          {linkMode === "existing" ? (
            <div>
              <label
                htmlFor={`${uid}-link-existing-select`}
                className="mb-1 block text-xs font-medium text-[#1c1917]"
              >
                Choose Subject
              </label>
              {loadingAllSubjects ? (
                <div className="flex items-center gap-2 py-2 text-xs text-[#57534e]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Loading subjects…
                </div>
              ) : unlinkedExistingSubjects.length === 0 ? (
                <p className="rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5] p-3 text-xs text-[#57534e]">
                  All existing subjects are already linked. Switch to
                  &ldquo;Create &amp; Link New Subject&rdquo; above.
                </p>
              ) : (
                <select
                  id={`${uid}-link-existing-select`}
                  required
                  value={selectedSubjectId}
                  onChange={(e) => setSelectedSubjectId(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                >
                  {unlinkedExistingSubjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} ({Math.round(s.verified_percent ?? 0)}% verified)
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor={`${uid}-new-subj-title`}
                  className="mb-1 block text-xs font-medium text-[#1c1917]"
                >
                  New Subject Title
                </label>
                <input
                  id={`${uid}-new-subj-title`}
                  type="text"
                  required
                  value={newSubjTitle}
                  onChange={(e) => setNewSubjTitle(e.target.value)}
                  placeholder="e.g., Convex Optimization & Duality"
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor={`${uid}-new-subj-obj`}
                  className="mb-1 block text-xs font-medium text-[#1c1917]"
                >
                  Study Objective
                </label>
                <textarea
                  id={`${uid}-new-subj-obj`}
                  rows={2}
                  value={newSubjObjective}
                  onChange={(e) => setNewSubjObjective(e.target.value)}
                  placeholder="What foundational theory must be mastered for this track?"
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor={`${uid}-new-subj-domain`}
                  className="mb-1 block text-xs font-medium text-[#1c1917]"
                >
                  Domain
                </label>
                <select
                  id={`${uid}-new-subj-domain`}
                  value={newSubjDomain}
                  onChange={(e) =>
                    setNewSubjDomain(e.target.value as DomainCategory)
                  }
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                >
                  {STUDY_DOMAINS.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => setLinkModalOpen(false)}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                savingSubjectLink ||
                (linkMode === "existing"
                  ? !selectedSubjectId
                  : !newSubjTitle.trim())
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {savingSubjectLink && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              Save Subject Link
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Quick Mock Defense Viva Modal */}
      <ModalDialog
        open={Boolean(vivaSubject)}
        onClose={() => {
          setVivaSubject(null);
          setVivaSession(null);
          setVivaAudioUrl(null);
        }}
        title={`Mock Defense Viva · ${vivaSubject?.title || ""}`}
        subtitle="Oral cross-examination against your linked Study Subject materials."
        maxWidthClass="max-w-2xl"
      >
        {vivaSubject && (
          <div className="space-y-4">
            {!vivaSession ? (
              <div className="space-y-4">
                {(vivaSubject.total_chunks ?? 0) === 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                    <strong>Note:</strong> This subject currently has 0
                    ingested study chunks. If starting fails,{" "}
                    <Link
                      href={`/subjects/${encodeURIComponent(vivaSubject.id)}`}
                      className="font-semibold underline"
                    >
                      open {vivaSubject.title}
                    </Link>{" "}
                    to ingest papers or notes first.
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor={`${uid}-viva-role`}
                      className="mb-1 block text-xs font-medium text-[#1c1917]"
                    >
                      Examiner Persona
                    </label>
                    <select
                      id={`${uid}-viva-role`}
                      value={vivaRole}
                      onChange={(e) =>
                        setVivaRole(e.target.value as SimulationRole)
                      }
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917]"
                    >
                      {SIMULATION_PERSONAS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={`${uid}-viva-diff`}
                      className="mb-1 block text-xs font-medium text-[#1c1917]"
                    >
                      Rigor Level
                    </label>
                    <select
                      id={`${uid}-viva-diff`}
                      value={vivaDifficulty}
                      onChange={(e) =>
                        setVivaDifficulty(e.target.value as EvaluationDifficulty)
                      }
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917]"
                    >
                      <option value="easy">Gentle Warm-up</option>
                      <option value="medium">Standard Committee</option>
                      <option value="hard">Adversarial Viva</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={`${uid}-viva-mins`}
                      className="mb-1 block text-xs font-medium text-[#1c1917]"
                    >
                      Duration (minutes)
                    </label>
                    <input
                      id={`${uid}-viva-mins`}
                      type="number"
                      min={2}
                      max={30}
                      value={vivaMinutes}
                      onChange={(e) =>
                        setVivaMinutes(Math.max(2, Number(e.target.value) || 5))
                      }
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e5dfd5] pt-3">
                  <Link
                    href={`/subjects/${encodeURIComponent(vivaSubject.id)}`}
                    className="text-xs font-medium text-[#57534e] underline hover:text-[#1c1917]"
                  >
                    Open Full Studio Workspace →
                  </Link>
                  <button
                    type="button"
                    disabled={vivaStarting}
                    onClick={() => void handleStartVivaSession()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-50"
                  >
                    {vivaStarting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    Start Defense Viva
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {vivaAudioUrl && (
                  <div className="flex items-center gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs">
                    <Volume2 className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
                    <audio
                      ref={vivaAudioRef}
                      controls
                      src={vivaAudioUrl}
                      className="h-8 flex-1"
                    />
                  </div>
                )}

                <div className="max-h-72 space-y-2.5 overflow-y-auto rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3">
                  {vivaTurns.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      Examiner ready — submit your opening statement or answer below.
                    </p>
                  ) : (
                    vivaTurns.map((t) => (
                      <div
                        key={t.id}
                        className={`rounded-lg border px-3 py-2 text-xs ${
                          t.speaker === "ai"
                            ? "border-[#e5dfd5] bg-white text-[#1c1917]"
                            : "border-amber-200 bg-[#fff7ed] text-[#1c1917]"
                        }`}
                      >
                        <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[#78716c]">
                          {t.speaker === "ai" ? "Viva Examiner" : "Candidate"}
                        </div>
                        <MarkdownView
                          content={t.transcript_text}
                          variant="companion"
                        />
                      </div>
                    ))
                  )}
                </div>

                {vivaSession.completed_at ? (
                  <div className="space-y-3 rounded-xl border border-teal-200 bg-teal-50/50 p-4">
                    <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
                      <span className="text-[#0f766e]">
                        Overall: {vivaSession.overall_rating ?? "—"}/100
                      </span>
                      <span className="text-[#1c1917]">
                        Mastery: {vivaSession.mastery_score ?? "—"}
                      </span>
                      <span className="text-[#1c1917]">
                        Clarity: {vivaSession.clarity_score ?? "—"}
                      </span>
                    </div>
                    {vivaSession.ai_debrief_markdown && (
                      <MarkdownView
                        content={vivaSession.ai_debrief_markdown}
                        variant="companion"
                      />
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleSendVivaTurn} className="space-y-2.5">
                    <label
                      htmlFor={`${uid}-viva-answer`}
                      className="block text-xs font-medium text-[#1c1917]"
                    >
                      Your Defense Response
                    </label>
                    <textarea
                      id={`${uid}-viva-answer`}
                      rows={3}
                      value={vivaUserText}
                      onChange={(e) => setVivaUserText(e.target.value)}
                      placeholder="Defend your assumption, cite mechanisms, or address the counter-example..."
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={vivaCompleting}
                        onClick={() => void handleCompleteVivaSession()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-[#0f766e] hover:bg-teal-100 disabled:opacity-50"
                      >
                        {vivaCompleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Finish &amp; Grade Viva
                      </button>

                      <button
                        type="submit"
                        disabled={vivaSending || !vivaUserText.trim()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
                      >
                        {vivaSending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Send className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Submit Turn
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
