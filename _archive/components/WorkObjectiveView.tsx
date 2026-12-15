"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Briefcase,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Edit3,
  Layers,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Unlink,
} from "lucide-react";
import { DOMAIN_MAP } from "@/lib/domains";
import { ModalDialog } from "./ModalDialog";
import type { DomainCategory, Subject } from "@/lib/types";
import type {
  GoalTrack,
  TrackMilestone,
  TrackSubjectLink,
  WorkDeliverable,
  WorkDeliverableStatus,
} from "@/types/study-studio-v6";

export interface WorkObjectiveViewProps {
  track: GoalTrack;
  milestones: TrackMilestone[];
  subjectLinks: TrackSubjectLink[];
  subjects: Subject[];
  deliverables: WorkDeliverable[];
  onTrackUpdated?: () => void | Promise<void>;
}

interface SubjectReadinessInfo {
  subject_id: string;
  title: string;
  domain_category: DomainCategory;
  study_percent: number;
  verified_percent: number;
  total_chunks: number;
  verified_chunks: number;
  needs_review_chunks: number;
  open_gaps_count: number;
  is_blocking: boolean;
  blocking_reasons: string[];
}

interface EnrichedDeliverable extends WorkDeliverable {
  required_subject_ids: string[];
  blocked_by_theory: boolean;
  effective_status: WorkDeliverableStatus;
  theory_readiness_percent: number;
  study_readiness_percent: number;
  open_gaps_total: number;
  blocking_reasons: string[];
  subject_readiness: SubjectReadinessInfo[];
}

interface ProposedModule {
  title: string;
  objective: string;
  domain_category: DomainCategory;
  role_label: string;
  weight: number;
  matched_existing_subject_id: string | null;
  matched_existing_subject_title: string | null;
  match_reason: string | null;
  action: "link_existing" | "create_new";
  included?: boolean;
}

interface ProposedDeliverable {
  title: string;
  description: string;
  required_module_titles: string[];
  required_subject_ids: string[];
  due_date: string | null;
}

const DELIVERABLE_STATUS_META: Record<
  WorkDeliverableStatus,
  { label: string; badgeClass: string }
> = {
  planned: {
    label: "Planned",
    badgeClass: "border-stone-200 bg-stone-100 text-stone-700",
  },
  in_progress: {
    label: "In Progress",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  blocked_by_theory: {
    label: "Blocked by Theory",
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
  },
  done: {
    label: "Done",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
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

function parseIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function computeClientFallbackDeliverables(
  deliverables: WorkDeliverable[],
  subjects: Subject[]
): EnrichedDeliverable[] {
  const subjMap = new Map(subjects.map((s) => [s.id, s]));
  return deliverables.map((d) => {
    const reqIds = parseIds(d.required_subject_ids_json);
    const subjectReadiness: SubjectReadinessInfo[] = [];
    for (const sid of reqIds) {
      const s = subjMap.get(sid);
      if (!s) continue;
      const studyPct = Math.round(s.study_percent ?? 0);
      const verifiedPct = Math.round(s.verified_percent ?? 0);
      const totalChunks = s.total_chunks ?? 0;
      const needsReview = s.needs_review_chunks ?? 0;
      const reasons: string[] = [];
      if (totalChunks === 0) {
        reasons.push("No study material ingested yet (0% verified)");
      } else if (verifiedPct < 60) {
        reasons.push(`Verified mastery ${verifiedPct}% (< 60% threshold)`);
      }
      if (needsReview > 0) {
        reasons.push(`${needsReview} chunk(s) need review`);
      }
      subjectReadiness.push({
        subject_id: sid,
        title: s.title,
        domain_category: s.domain_category,
        study_percent: studyPct,
        verified_percent: verifiedPct,
        total_chunks: totalChunks,
        verified_chunks: s.verified_chunks ?? 0,
        needs_review_chunks: needsReview,
        open_gaps_count: 0,
        is_blocking: reasons.length > 0,
        blocking_reasons: reasons,
      });
    }
    const blocking = subjectReadiness.filter((s) => s.is_blocking);
    const blockedByTheory =
      d.status !== "done" && subjectReadiness.length > 0 && blocking.length > 0;
    const theoryPct =
      subjectReadiness.length > 0
        ? Math.round(
            subjectReadiness.reduce((sum, s) => sum + s.verified_percent, 0) /
              subjectReadiness.length
          )
        : 100;
    const studyPct =
      subjectReadiness.length > 0
        ? Math.round(
            subjectReadiness.reduce((sum, s) => sum + s.study_percent, 0) /
              subjectReadiness.length
          )
        : 100;
    return {
      ...d,
      required_subject_ids: reqIds,
      blocked_by_theory: blockedByTheory,
      effective_status:
        d.status === "done"
          ? "done"
          : blockedByTheory
            ? "blocked_by_theory"
            : d.status === "blocked_by_theory"
              ? "planned"
              : d.status,
      theory_readiness_percent: theoryPct,
      study_readiness_percent: studyPct,
      open_gaps_total: 0,
      blocking_reasons: blocking.flatMap((s) =>
        s.blocking_reasons.map((r) => `${s.title}: ${r}`)
      ),
      subject_readiness: subjectReadiness,
    };
  });
}

async function loadDeliverablesPayload(
  trackId: string,
  signal?: AbortSignal
): Promise<EnrichedDeliverable[] | null> {
  const res = await fetch(
    `/api/tracks/${encodeURIComponent(trackId)}/deliverables`,
    { signal }
  );
  if (!res.ok) return null;
  const data = (await res.json()) as {
    deliverables?: EnrichedDeliverable[];
  };
  return Array.isArray(data.deliverables) ? data.deliverables : null;
}

export function WorkObjectiveView({
  track,
  milestones,
  subjectLinks,
  subjects,
  deliverables,
  onTrackUpdated,
}: WorkObjectiveViewProps) {
  const uid = useId();

  // Prop-synced states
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

  const [enrichedDeliverables, setEnrichedDeliverables] = useState<
    EnrichedDeliverable[]
  >(() => computeClientFallbackDeliverables(deliverables, subjects));
  const [prevRawDeliverables, setPrevRawDeliverables] =
    useState<WorkDeliverable[]>(deliverables);
  if (prevRawDeliverables !== deliverables) {
    setPrevRawDeliverables(deliverables);
    setEnrichedDeliverables(
      computeClientFallbackDeliverables(deliverables, localSubjects)
    );
  }

  // Objective & constraints editor
  const initialConstraints = useMemo(() => {
    const cfg = parseConfig(localTrack.config_json);
    return typeof cfg.constraints === "string" ? cfg.constraints : "";
  }, [localTrack.config_json]);

  const [editingObjective, setEditingObjective] = useState(false);
  const [objectiveDraft, setObjectiveDraft] = useState(
    track.objective_statement || ""
  );
  const [constraintsDraft, setConstraintsDraft] = useState(initialConstraints);
  const [targetDateDraft, setTargetDateDraft] = useState(
    track.target_date || ""
  );
  const [savingObjective, setSavingObjective] = useState(false);

  // Factoring state
  const [factorContext, setFactorContext] = useState("");
  const [previewingFactor, setPreviewingFactor] = useState(false);
  const [committingFactor, setCommittingFactor] = useState(false);
  const [factorSummary, setFactorSummary] = useState<string | null>(null);
  const [factorUsedAi, setFactorUsedAi] = useState<boolean | null>(null);
  const [proposedModules, setProposedModules] = useState<ProposedModule[]>([]);
  const [proposedDeliverables, setProposedDeliverables] = useState<
    ProposedDeliverable[]
  >([]);

  // Deliverables board controls
  const [statusFilter, setStatusFilter] = useState<
    "all" | WorkDeliverableStatus
  >("all");
  const [refreshingDeliverables, setRefreshingDeliverables] = useState(false);
  const [delivModalOpen, setDelivModalOpen] = useState(false);
  const [editingDeliverable, setEditingDeliverable] =
    useState<EnrichedDeliverable | null>(null);
  const [delivTitle, setDelivTitle] = useState("");
  const [delivDesc, setDelivDesc] = useState("");
  const [delivDueDate, setDelivDueDate] = useState(track.target_date || "");
  const [delivStatus, setDelivStatus] =
    useState<WorkDeliverableStatus>("planned");
  const [delivSubjectIds, setDelivSubjectIds] = useState<string[]>([]);
  const [savingDeliverable, setSavingDeliverable] = useState(false);

  // Manual link subject modal
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [allSubjects, setAllSubjects] = useState<Subject[]>(subjects);
  const [selectedLinkSubjectId, setSelectedLinkSubjectId] = useState("");
  const [linkRoleLabel, setLinkRoleLabel] = useState("Prerequisite Theory");
  const [linkingSubject, setLinkingSubject] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const fetchEnrichedDeliverables = useCallback(
    async (signal?: AbortSignal) => {
      const items = await loadDeliverablesPayload(localTrack.id, signal);
      if (items) {
        setEnrichedDeliverables(items);
      }
    },
    [localTrack.id]
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    loadDeliverablesPayload(localTrack.id, controller.signal)
      .then((items) => {
        if (!cancelled && items) {
          setEnrichedDeliverables(items);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [localTrack.id, deliverables]);

  async function handleRefreshReadiness() {
    setRefreshingDeliverables(true);
    try {
      await fetchEnrichedDeliverables();
      await onTrackUpdated?.();
    } finally {
      setRefreshingDeliverables(false);
    }
  }

  function applyTrackBundle(bundle: {
    track?: GoalTrack;
    milestones?: TrackMilestone[];
    subjectLinks?: TrackSubjectLink[];
    subjects?: Subject[];
  }) {
    if (bundle.track) setLocalTrack(bundle.track);
    if (Array.isArray(bundle.milestones)) setLocalMilestones(bundle.milestones);
    if (Array.isArray(bundle.subjectLinks)) setLocalLinks(bundle.subjectLinks);
    if (Array.isArray(bundle.subjects)) setLocalSubjects(bundle.subjects);
  }

  async function handleSaveObjectiveAndConstraints(e: React.FormEvent) {
    e.preventDefault();
    setSavingObjective(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            objective_statement: objectiveDraft.trim(),
            target_date: targetDateDraft.trim() || null,
            config: { constraints: constraintsDraft.trim() },
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save objective.");
      }
      applyTrackBundle(data);
      setEditingObjective(false);
      setStatusMsg("Updated work objective and constraints.");
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update objective."
      );
    } finally {
      setSavingObjective(false);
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
      if (!res.ok) throw new Error(data.error || "Failed to update milestone.");
      applyTrackBundle(data);
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update milestone."
      );
    }
  }

  async function handlePreviewFactoring() {
    setPreviewingFactor(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}/factor-subjects`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            objective_statement:
              (editingObjective
                ? objectiveDraft
                : localTrack.objective_statement) || localTrack.title,
            constraints: editingObjective ? constraintsDraft : initialConstraints,
            additional_context: factorContext.trim(),
            preview: true,
          }),
        }
      );
      const data = (await res.json()) as {
        summary?: string;
        used_ai?: boolean;
        proposed_modules?: ProposedModule[];
        proposed_deliverables?: ProposedDeliverable[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to preview subject factoring.");
      }
      setFactorSummary(data.summary || null);
      setFactorUsedAi(Boolean(data.used_ai));
      setProposedModules(
        (data.proposed_modules ?? []).map((m) => ({ ...m, included: true }))
      );
      setProposedDeliverables(data.proposed_deliverables ?? []);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to preview factoring."
      );
    } finally {
      setPreviewingFactor(false);
    }
  }

  async function handleCommitFactoring(fromPreview: boolean) {
    setCommittingFactor(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const includedModules = proposedModules.filter((m) => m.included !== false);
      const selectedExistingIds = fromPreview
        ? includedModules
            .map((m) => m.matched_existing_subject_id)
            .filter((id): id is string => Boolean(id))
        : [];
      const customModules = fromPreview
        ? includedModules.map((m) => ({
            title: m.title,
            objective: m.objective,
            domain_category: m.domain_category,
            weight: m.weight,
            role_label: m.role_label,
            matched_existing_subject_id: m.matched_existing_subject_id,
          }))
        : undefined;

      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}/factor-subjects`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            objective_statement:
              (editingObjective
                ? objectiveDraft
                : localTrack.objective_statement) || localTrack.title,
            constraints: editingObjective ? constraintsDraft : initialConstraints,
            additional_context: factorContext.trim(),
            auto_create_missing: true,
            ...(fromPreview
              ? {
                  selected_existing_ids: selectedExistingIds,
                  custom_modules: customModules,
                  proposed_deliverables: proposedDeliverables,
                }
              : {}),
          }),
        }
      );
      const data = (await res.json()) as {
        track?: GoalTrack;
        created_subjects?: Subject[];
        linked_subjects?: Subject[];
        subjectLinks?: TrackSubjectLink[];
        subjects?: Subject[];
        deliverables?: WorkDeliverable[];
        used_ai?: boolean;
        summary?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to factor subjects.");
      }

      if (data.track) setLocalTrack(data.track);
      if (Array.isArray(data.subjectLinks)) setLocalLinks(data.subjectLinks);
      if (Array.isArray(data.subjects)) setLocalSubjects(data.subjects);
      setProposedModules([]);
      setProposedDeliverables([]);
      setFactorSummary(null);
      setStatusMsg(
        `Factored objective: created ${data.created_subjects?.length ?? 0} new subject(s), linked ${data.linked_subjects?.length ?? 0} existing subject(s), and added ${data.deliverables?.length ?? 0} deliverable(s).`
      );
      await fetchEnrichedDeliverables();
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to factor objective."
      );
    } finally {
      setCommittingFactor(false);
    }
  }

  async function openLinkModal() {
    setLinkModalOpen(true);
    try {
      const res = await fetch("/api/subjects");
      if (res.ok) {
        const data = (await res.json()) as { subjects?: Subject[] };
        if (Array.isArray(data.subjects)) {
          setAllSubjects(data.subjects);
          const linked = new Set(localLinks.map((l) => l.subject_id));
          const first = data.subjects.find((s) => !linked.has(s.id));
          setSelectedLinkSubjectId(first?.id || "");
        }
      }
    } catch {
      // keep existing subjects
    }
  }

  async function handleLinkExistingSubject(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedLinkSubjectId) return;
    setLinkingSubject(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            linkSubject: {
              subject_id: selectedLinkSubjectId,
              role_label: linkRoleLabel.trim() || "Prerequisite Theory",
            },
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to link subject.");
      applyTrackBundle(data);
      setLinkModalOpen(false);
      await fetchEnrichedDeliverables();
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to link subject."
      );
    } finally {
      setLinkingSubject(false);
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
      await fetchEnrichedDeliverables();
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to unlink subject."
      );
    }
  }

  function openNewDeliverableModal() {
    setEditingDeliverable(null);
    setDelivTitle("");
    setDelivDesc("");
    setDelivDueDate(localTrack.target_date || "");
    setDelivStatus("planned");
    setDelivSubjectIds(localLinks.map((l) => l.subject_id));
    setDelivModalOpen(true);
  }

  function openEditDeliverableModal(d: EnrichedDeliverable) {
    setEditingDeliverable(d);
    setDelivTitle(d.title);
    setDelivDesc(d.description);
    setDelivDueDate(d.due_date || "");
    setDelivStatus(d.status);
    setDelivSubjectIds(d.required_subject_ids);
    setDelivModalOpen(true);
  }

  async function handleSaveDeliverable(e: React.FormEvent) {
    e.preventDefault();
    if (!delivTitle.trim()) return;
    setSavingDeliverable(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}/deliverables`,
        {
          method: editingDeliverable ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(editingDeliverable
              ? { deliverableId: editingDeliverable.id }
              : {}),
            title: delivTitle.trim(),
            description: delivDesc.trim(),
            due_date: delivDueDate.trim() || null,
            status: delivStatus,
            required_subject_ids: delivSubjectIds,
          }),
        }
      );
      const data = (await res.json()) as {
        deliverable?: EnrichedDeliverable;
        error?: string;
      };
      if (!res.ok || !data.deliverable) {
        throw new Error(data.error || "Failed to save deliverable.");
      }
      setDelivModalOpen(false);
      await fetchEnrichedDeliverables();
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save deliverable."
      );
    } finally {
      setSavingDeliverable(false);
    }
  }

  async function handleDeliverableStatusChange(
    d: EnrichedDeliverable,
    nextStatus: WorkDeliverableStatus
  ) {
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}/deliverables`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            deliverableId: d.id,
            status: nextStatus,
          }),
        }
      );
      const data = (await res.json()) as {
        deliverable?: EnrichedDeliverable;
        error?: string;
      };
      if (!res.ok || !data.deliverable) {
        throw new Error(data.error || "Failed to update deliverable status.");
      }
      setEnrichedDeliverables((prev) =>
        prev.map((item) =>
          item.id === data.deliverable!.id ? data.deliverable! : item
        )
      );
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update status."
      );
    }
  }

  async function handleDeleteDeliverable(d: EnrichedDeliverable) {
    if (!window.confirm(`Delete deliverable "${d.title}"?`)) return;
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(localTrack.id)}/deliverables?deliverableId=${encodeURIComponent(d.id)}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete deliverable.");
      }
      setEnrichedDeliverables((prev) => prev.filter((item) => item.id !== d.id));
      await onTrackUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to delete deliverable."
      );
    }
  }

  const subjectById = useMemo(
    () => new Map(localSubjects.map((s) => [s.id, s])),
    [localSubjects]
  );

  const linkedSubjectsList = useMemo(() => {
    return localLinks
      .map((l) => {
        const subj = subjectById.get(l.subject_id);
        return subj ? { link: l, subject: subj } : null;
      })
      .filter((x): x is { link: TrackSubjectLink; subject: Subject } => x !== null);
  }, [localLinks, subjectById]);

  const counts = useMemo(() => {
    let blocked = 0;
    let done = 0;
    let inProgress = 0;
    let planned = 0;
    for (const d of enrichedDeliverables) {
      if (d.effective_status === "done") done += 1;
      else if (d.blocked_by_theory || d.effective_status === "blocked_by_theory")
        blocked += 1;
      else if (d.effective_status === "in_progress") inProgress += 1;
      else planned += 1;
    }
    return {
      all: enrichedDeliverables.length,
      blocked_by_theory: blocked,
      planned,
      in_progress: inProgress,
      done,
    };
  }, [enrichedDeliverables]);

  const filteredDeliverables = useMemo(() => {
    if (statusFilter === "all") return enrichedDeliverables;
    if (statusFilter === "blocked_by_theory") {
      return enrichedDeliverables.filter(
        (d) =>
          d.blocked_by_theory || d.effective_status === "blocked_by_theory"
      );
    }
    return enrichedDeliverables.filter(
      (d) => d.effective_status === statusFilter
    );
  }, [enrichedDeliverables, statusFilter]);

  const linkedIdSet = new Set(localLinks.map((l) => l.subject_id));
  const unlinkedSubjects = allSubjects.filter((s) => !linkedIdSet.has(s.id));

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

      {statusMsg && (
        <div
          role="status"
          className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-xs text-[#0f766e]"
        >
          {statusMsg}
        </div>
      )}

      {/* Work Objective & Constraints Header */}
      <section className="rounded-xl border border-[#e5dfd5] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[#0f766e]">
                <Briefcase className="h-3 w-3" aria-hidden="true" />
                Work Objective &amp; Theory Execution
              </span>
              {localTrack.target_date && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-0.5 text-[11px] text-[#57534e]">
                  <Calendar className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                  Deadline: {localTrack.target_date}
                </span>
              )}
              {counts.blocked_by_theory > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-800">
                  <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                  {counts.blocked_by_theory} Blocked by Theory
                </span>
              )}
            </div>
            <h1 className="mt-2 font-serif text-2xl font-medium text-[#1c1917] sm:text-3xl">
              {localTrack.title}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => {
              setObjectiveDraft(localTrack.objective_statement || "");
              setConstraintsDraft(initialConstraints);
              setTargetDateDraft(localTrack.target_date || "");
              setEditingObjective((prev) => !prev);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
          >
            <Edit3 className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            {editingObjective ? "Cancel" : "Edit Objective & Constraints"}
          </button>
        </div>

        {editingObjective ? (
          <form
            onSubmit={handleSaveObjectiveAndConstraints}
            className="mt-4 space-y-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-4"
          >
            <div>
              <label
                htmlFor={`${uid}-obj-stmt`}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Work Objective Statement
              </label>
              <textarea
                id={`${uid}-obj-stmt`}
                rows={2}
                value={objectiveDraft}
                onChange={(e) => setObjectiveDraft(e.target.value)}
                placeholder="Describe the concrete project, system, or deliverable you must ship..."
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label
                  htmlFor={`${uid}-constraints`}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Hard Constraints &amp; Guardrails
                </label>
                <input
                  id={`${uid}-constraints`}
                  type="text"
                  value={constraintsDraft}
                  onChange={(e) => setConstraintsDraft(e.target.value)}
                  placeholder="e.g., < 50ms p99 latency, HIPAA audit trail, zero downtime migration"
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor={`${uid}-target-date`}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Target Deadline
                </label>
                <input
                  id={`${uid}-target-date`}
                  type="date"
                  value={targetDateDraft}
                  onChange={(e) => setTargetDateDraft(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingObjective(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingObjective}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
              >
                {savingObjective && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                )}
                Save Objective
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-4 py-3 md:col-span-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
                Work Objective
              </p>
              <p className="mt-1 text-sm leading-relaxed text-[#1c1917]">
                {localTrack.objective_statement ||
                  "No work objective statement set yet."}
              </p>
            </div>
            <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-4 py-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
                Constraints
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[#57534e]">
                {initialConstraints || "No constraints specified."}
              </p>
            </div>
          </div>
        )}

        {localMilestones.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#f3efe9] pt-3">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
              Milestones:
            </span>
            {localMilestones.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => void handleToggleMilestone(m)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${
                  m.is_completed
                    ? "border-teal-200 bg-teal-50 text-[#0f766e] line-through"
                    : "border-[#d6cbbd] bg-white text-[#1c1917] hover:bg-[#faf8f5]"
                }`}
              >
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                <span>{m.title}</span>
                <span className="text-[10px] opacity-75">{m.event_date}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Factor into Required Study Subjects Panel */}
      <section
        aria-label="Factor into Required Study Subjects"
        className="rounded-xl border border-[#e5dfd5] bg-white p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-4">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#fff7ed] text-[#9a3412]">
              <Layers className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                Factor into Required Study Subjects
              </h2>
              <p className="text-xs text-[#57534e]">
                Decompose this work objective into prerequisite Study Subjects
                (reusing matching subjects in your studio or creating missing
                ones in 1 click).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void openLinkModal()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              <Link2 className="h-3.5 w-3.5 text-[#57534e]" aria-hidden="true" />
              Link Existing Subject
            </button>
            <button
              type="button"
              disabled={previewingFactor || committingFactor}
              onClick={() => void handlePreviewFactoring()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412]/30 bg-[#fff7ed] px-3 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-[#ffedd5] disabled:opacity-50"
            >
              {previewingFactor ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Preview Decomposition
            </button>
            <button
              type="button"
              disabled={committingFactor || previewingFactor}
              onClick={() => void handleCommitFactoring(false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {committingFactor ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              1-Click Factor &amp; Link
            </button>
          </div>
        </div>

        <div className="mt-3">
          <label
            htmlFor={`${uid}-factor-ctx`}
            className="mb-1 block text-xs font-medium text-[#57534e]"
          >
            Additional Technical / Domain Context (optional)
          </label>
          <input
            id={`${uid}-factor-ctx`}
            type="text"
            value={factorContext}
            onChange={(e) => setFactorContext(e.target.value)}
            placeholder="e.g., Using Raft consensus, PostgreSQL partitioning, and HIPAA audit logging"
            className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5]/60 px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
        </div>

        {/* Interactive Factor Preview Drawer */}
        {proposedModules.length > 0 && (
          <div className="mt-4 space-y-3 rounded-xl border border-amber-200 bg-[#fff7ed]/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
                  Proposed Prerequisite Study Modules (
                  {factorUsedAi ? "AI Decomposed" : "Multi-Pillar Factoring"})
                </h3>
                {factorSummary && (
                  <p className="mt-0.5 text-xs text-[#57534e]">{factorSummary}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setProposedModules([]);
                    setProposedDeliverables([]);
                  }}
                  className="rounded-lg px-2.5 py-1 text-xs font-medium text-[#57534e] hover:bg-white"
                >
                  Dismiss
                </button>
                <button
                  type="button"
                  disabled={committingFactor}
                  onClick={() => void handleCommitFactoring(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#115e59] disabled:opacity-50"
                >
                  {committingFactor && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  )}
                  Commit Selected Modules &amp; Deliverables
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {proposedModules.map((mod, idx) => {
                const modCheckId = `${uid}-mod-chk-${idx}`;
                return (
                  <div
                    key={`${mod.title}-${idx}`}
                    className="rounded-xl border border-[#e5dfd5] bg-white p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <input
                          id={modCheckId}
                          type="checkbox"
                          checked={mod.included !== false}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setProposedModules((prev) =>
                              prev.map((m, i) =>
                                i === idx ? { ...m, included: checked } : m
                              )
                            );
                          }}
                          className="h-4 w-4 rounded border-[#d6cbbd] accent-[#9a3412]"
                        />
                        <label
                          htmlFor={modCheckId}
                          className="text-xs font-semibold text-[#1c1917]"
                        >
                          {mod.title}
                        </label>
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          mod.matched_existing_subject_id
                            ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                            : "border-amber-200 bg-amber-50 text-[#9a3412]"
                        }`}
                      >
                        {mod.matched_existing_subject_id
                          ? "Link Existing"
                          : "Create New"}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-[#57534e]">
                      {mod.objective}
                    </p>
                    {mod.match_reason && (
                      <p className="mt-1 text-[11px] font-medium text-[#0f766e]">
                        {mod.match_reason}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {proposedDeliverables.length > 0 && (
              <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                  Initial Theory-Gated Deliverables ({proposedDeliverables.length})
                </p>
                <ul className="mt-1.5 space-y-1 text-xs text-[#1c1917]">
                  {proposedDeliverables.map((d, idx) => (
                    <li key={idx} className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">• {d.title}</span>
                      {d.required_module_titles.length > 0 && (
                        <span className="text-[11px] text-[#57534e]">
                          (Requires: {d.required_module_titles.join(", ")})
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Currently Linked Prerequisite Theory Subjects */}
        <div className="mt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
            Linked Theory Subjects ({linkedSubjectsList.length})
          </h3>
          {linkedSubjectsList.length === 0 ? (
            <p className="mt-2 text-xs text-[#78716c]">
              No prerequisite Study Subjects linked yet. Click &ldquo;1-Click
              Factor &amp; Link&rdquo; above to decompose your objective into
              study pillars.
            </p>
          ) : (
            <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {linkedSubjectsList.map(({ link, subject }) => {
                const studyPct = Math.round(subject.study_percent ?? 0);
                const verifiedPct = Math.round(subject.verified_percent ?? 0);
                const domainInfo =
                  DOMAIN_MAP[subject.domain_category] || DOMAIN_MAP.other;
                return (
                  <div
                    key={link.id}
                    className="flex flex-col justify-between rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/45 p-3.5"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${domainInfo.badgeClass}`}
                        >
                          {domainInfo.label}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleUnlinkSubject(subject.id)}
                          aria-label={`Unlink ${subject.title}`}
                          className="rounded p-1 text-[#a8a29e] hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <h4 className="mt-2 text-sm font-semibold text-[#1c1917]">
                        {subject.title}
                      </h4>
                      <div className="mt-2 space-y-1">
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

                    <Link
                      href={`/subjects/${encodeURIComponent(subject.id)}`}
                      className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-[#9a3412] hover:underline"
                    >
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      Study &amp; Verify
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Deliverables Execution Board */}
      <section
        aria-label="Deliverables Execution Board"
        className="rounded-xl border border-[#e5dfd5] bg-white p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-4">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-[#0f766e]">
              <ClipboardList className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-serif text-lg font-medium text-[#1c1917]">
                Deliverables Execution Board
              </h2>
              <p className="text-xs text-[#57534e]">
                Live Theory Readiness &amp; Verified Mastery % per prerequisite
                subject — deliverables flag{" "}
                <strong className="text-rose-800">Blocked by Theory</strong>{" "}
                until open knowledge gaps are closed and mastery is verified.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshingDeliverables}
              onClick={() => void handleRefreshReadiness()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  refreshingDeliverables ? "animate-spin" : ""
                }`}
                aria-hidden="true"
              />
              Refresh Readiness
            </button>
            <button
              type="button"
              onClick={openNewDeliverableModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add Deliverable
            </button>
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "all", label: "All" },
              { id: "blocked_by_theory", label: "Blocked by Theory" },
              { id: "planned", label: "Planned" },
              { id: "in_progress", label: "In Progress" },
              { id: "done", label: "Done" },
            ] as const
          ).map((tab) => {
            const active = statusFilter === tab.id;
            const count = counts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                <span>{tab.label}</span>
                <span className="tabular-nums opacity-75">{count}</span>
              </button>
            );
          })}
        </div>

        {filteredDeliverables.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-[#e5dfd5] bg-[#faf8f5]/70 p-8 text-center">
            <ClipboardList
              className="mx-auto h-7 w-7 text-[#a8a29e]"
              aria-hidden="true"
            />
            <p className="mt-2 text-sm font-medium text-[#1c1917]">
              {enrichedDeliverables.length === 0
                ? "No work deliverables yet"
                : "No deliverables in this status"}
            </p>
            <p className="mt-1 text-xs text-[#57534e]">
              Use &ldquo;1-Click Factor &amp; Link&rdquo; above or click
              &ldquo;Add Deliverable&rdquo; to define deliverables gated by
              required Study Subjects.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {filteredDeliverables.map((d) => {
              const badgeMeta =
                DELIVERABLE_STATUS_META[d.effective_status] ||
                DELIVERABLE_STATUS_META.planned;

              return (
                <article
                  key={d.id}
                  className={`rounded-xl border p-4 transition-colors ${
                    d.blocked_by_theory
                      ? "border-rose-200 bg-rose-50/25"
                      : d.effective_status === "done"
                        ? "border-teal-200 bg-teal-50/25"
                        : "border-[#e5dfd5] bg-[#faf8f5]/35"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-[#1c1917]">
                          {d.title}
                        </h3>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badgeMeta.badgeClass}`}
                        >
                          {d.blocked_by_theory && (
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          )}
                          {badgeMeta.label}
                        </span>
                        {d.due_date && (
                          <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] text-[#57534e]">
                            Due {d.due_date}
                          </span>
                        )}
                      </div>
                      {d.description && (
                        <p className="mt-1 text-xs text-[#57534e]">
                          {d.description}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <label htmlFor={`${uid}-deliv-status-${d.id}`} className="sr-only">
                        Status for {d.title}
                      </label>
                      <select
                        id={`${uid}-deliv-status-${d.id}`}
                        value={d.status}
                        onChange={(e) =>
                          void handleDeliverableStatusChange(
                            d,
                            e.target.value as WorkDeliverableStatus
                          )
                        }
                        className="rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917]"
                      >
                        <option value="planned">Planned</option>
                        <option value="in_progress">In Progress</option>
                        <option value="blocked_by_theory">
                          Blocked by Theory
                        </option>
                        <option value="done">Done</option>
                      </select>

                      <button
                        type="button"
                        onClick={() => openEditDeliverableModal(d)}
                        aria-label={`Edit ${d.title}`}
                        className="rounded-lg border border-[#d6cbbd] bg-white p-1.5 text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteDeliverable(d)}
                        aria-label={`Delete ${d.title}`}
                        className="rounded-lg border border-[#e5dfd5] bg-white p-1.5 text-[#78716c] hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Aggregate Readiness + Blocked-by-Theory Warning */}
                  {d.subject_readiness.length > 0 && (
                    <div className="mt-3 space-y-3 border-t border-[#e5dfd5]/80 pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[#1c1917]">
                          Prerequisite Theory Readiness:{" "}
                          <span className="text-[#0f766e] tabular-nums">
                            {d.theory_readiness_percent}% Verified
                          </span>{" "}
                          ·{" "}
                          <span className="text-[#57534e] tabular-nums">
                            {d.study_readiness_percent}% Studied
                          </span>
                        </span>
                        {d.open_gaps_total > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                            {d.open_gaps_total} Open Knowledge{" "}
                            {d.open_gaps_total === 1 ? "Gap" : "Gaps"}
                          </span>
                        )}
                      </div>

                      {d.blocked_by_theory && d.blocking_reasons.length > 0 && (
                        <div className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs text-rose-900">
                          <span className="font-semibold">
                            blocked_by_theory:
                          </span>{" "}
                          {d.blocking_reasons.slice(0, 3).join(" · ")}
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {d.subject_readiness.map((sr) => (
                          <div
                            key={sr.subject_id}
                            className="rounded-lg border border-[#e5dfd5] bg-white p-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <Link
                                  href={`/subjects/${encodeURIComponent(sr.subject_id)}`}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#1c1917] hover:text-[#9a3412] hover:underline"
                                >
                                  <span className="truncate">{sr.title}</span>
                                  <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                                </Link>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                                  <span className="text-[#57534e] tabular-nums">
                                    Studied {sr.study_percent}%
                                  </span>
                                  <span className="font-semibold text-[#0f766e] tabular-nums">
                                    Verified {sr.verified_percent}%
                                  </span>
                                  {sr.open_gaps_count > 0 && (
                                    <span className="rounded bg-rose-50 px-1 py-0.5 font-semibold text-rose-700">
                                      {sr.open_gaps_count} gaps
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-[#f3efe9]">
                              {sr.verified_percent > 0 && (
                                <div
                                  className="h-full bg-[#0f766e]"
                                  style={{ width: `${sr.verified_percent}%` }}
                                />
                              )}
                              {sr.study_percent > sr.verified_percent && (
                                <div
                                  className="h-full bg-amber-500"
                                  style={{
                                    width: `${sr.study_percent - sr.verified_percent}%`,
                                  }}
                                />
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Add/Edit Deliverable Modal */}
      <ModalDialog
        open={delivModalOpen}
        onClose={() => setDelivModalOpen(false)}
        title={editingDeliverable ? "Edit Deliverable" : "New Work Deliverable"}
        subtitle="Link prerequisite Study Subjects so theory readiness gates execution cleanly."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSaveDeliverable} className="space-y-4">
          <div>
            <label
              htmlFor={`${uid}-deliv-title`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Deliverable Title
            </label>
            <input
              id={`${uid}-deliv-title`}
              type="text"
              required
              value={delivTitle}
              onChange={(e) => setDelivTitle(e.target.value)}
              placeholder="e.g., Implement Idempotent Payment Webhook Worker"
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor={`${uid}-deliv-desc`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Description / Definition of Done
            </label>
            <textarea
              id={`${uid}-deliv-desc`}
              rows={2}
              value={delivDesc}
              onChange={(e) => setDelivDesc(e.target.value)}
              placeholder="Acceptance criteria, edge cases, or verification checks..."
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={`${uid}-deliv-due`}
                className="mb-1 block text-xs font-medium text-[#1c1917]"
              >
                Due Date
              </label>
              <input
                id={`${uid}-deliv-due`}
                type="date"
                value={delivDueDate}
                onChange={(e) => setDelivDueDate(e.target.value)}
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor={`${uid}-deliv-status`}
                className="mb-1 block text-xs font-medium text-[#1c1917]"
              >
                Initial Status
              </label>
              <select
                id={`${uid}-deliv-status`}
                value={delivStatus}
                onChange={(e) =>
                  setDelivStatus(e.target.value as WorkDeliverableStatus)
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              >
                <option value="planned">Planned</option>
                <option value="in_progress">In Progress</option>
                <option value="blocked_by_theory">Blocked by Theory</option>
                <option value="done">Done</option>
              </select>
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-[#1c1917]">
              Required Prerequisite Study Subjects
            </legend>
            {localSubjects.length === 0 ? (
              <p className="text-xs text-[#78716c]">
                No linked subjects yet. Factor your objective or link subjects
                first.
              </p>
            ) : (
              <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5">
                {localSubjects.map((s) => {
                  const chkId = `${uid}-deliv-subj-${s.id}`;
                  const checked = delivSubjectIds.includes(s.id);
                  return (
                    <div key={s.id} className="flex items-center gap-2">
                      <input
                        id={chkId}
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setDelivSubjectIds((prev) => [...prev, s.id]);
                          } else {
                            setDelivSubjectIds((prev) =>
                              prev.filter((id) => id !== s.id)
                            );
                          }
                        }}
                        className="h-3.5 w-3.5 rounded border-[#d6cbbd] accent-[#9a3412]"
                      />
                      <label htmlFor={chkId} className="text-xs text-[#1c1917]">
                        {s.title}{" "}
                        <span className="text-[10px] text-[#0f766e]">
                          ({Math.round(s.verified_percent ?? 0)}% verified)
                        </span>
                      </label>
                    </div>
                  );
                })}
              </div>
            )}
          </fieldset>

          <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => setDelivModalOpen(false)}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingDeliverable}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {savingDeliverable && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              {editingDeliverable ? "Save Deliverable" : "Create Deliverable"}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Link Existing Subject Modal */}
      <ModalDialog
        open={linkModalOpen}
        onClose={() => setLinkModalOpen(false)}
        title="Link Existing Study Subject"
        subtitle="Attach a Study Subject from your library as prerequisite theory for this work objective."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleLinkExistingSubject} className="space-y-4">
          <div>
            <label
              htmlFor={`${uid}-work-link-role`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Role Label
            </label>
            <input
              id={`${uid}-work-link-role`}
              type="text"
              value={linkRoleLabel}
              onChange={(e) => setLinkRoleLabel(e.target.value)}
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917]"
            />
          </div>

          <div>
            <label
              htmlFor={`${uid}-work-link-select`}
              className="mb-1 block text-xs font-medium text-[#1c1917]"
            >
              Study Subject
            </label>
            {unlinkedSubjects.length === 0 ? (
              <p className="rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5] p-3 text-xs text-[#57534e]">
                All available Study Subjects are already linked to this track.
              </p>
            ) : (
              <select
                id={`${uid}-work-link-select`}
                required
                value={selectedLinkSubjectId}
                onChange={(e) => setSelectedLinkSubjectId(e.target.value)}
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917]"
              >
                {unlinkedSubjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} ({Math.round(s.verified_percent ?? 0)}% verified)
                  </option>
                ))}
              </select>
            )}
          </div>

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
              disabled={linkingSubject || !selectedLinkSubjectId}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-50"
            >
              {linkingSubject && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              Link Subject
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
