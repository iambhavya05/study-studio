"use client";

import { useId, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Calendar,
  CheckCircle2,
  Clock,
  Compass,
  Edit3,
  FileText,
  GraduationCap,
  Layers,
  Link2,
  Loader2,
  Mic,
  Play,
  Plus,
  Scale,
  Sparkles,
  Target,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { BLOOM_LEVELS, BLOOM_MAP } from "@/lib/domains";
import { KnowledgeGapsPanel } from "./KnowledgeGapsPanel";
import type {
  BloomLevel,
  Chunk,
  ChunkStatus,
  Subject,
  SyllabusBlueprint,
  SyllabusQuestionFormat,
} from "@/lib/types";
import type { StudyMaterial } from "@/types/study-studio-v4";
import type {
  KnowledgeGap,
  ObjectiveItem,
  ObjectiveItemType,
  ObjectiveStatus,
  ObjectiveWithMetrics,
  VideoWatchState,
} from "@/types/study-studio-v5";

export interface JourneyPlannerViewProps {
  subject: Subject;
  objectives: ObjectiveWithMetrics[];
  materials: StudyMaterial[];
  chunks: Chunk[];
  videoStates: VideoWatchState[];
  gapRefreshNonce?: number;
  onObjectivesChanged: (next: ObjectiveWithMetrics[]) => void;
  onJumpToChunk: (chunkId: string, seekSec?: number) => void;
  onSetActiveObjective: (objectiveId: string | null) => Promise<void> | void;
  onTestObjective: (
    chunkIds: string[],
    bloomLevel: BloomLevel,
    title: string
  ) => void;
  onSimulateObjective: (chunkIds: string[], bloomLevel: BloomLevel) => void;
  onExplainGap?: (gap: KnowledgeGap) => void;
  onLaunchTutor?: (gap: KnowledgeGap) => void;
  onLaunchMiniQuiz?: (gap: KnowledgeGap) => void;
  onError: (msg: string) => void;
}

const OBJECTIVE_STATUS_OPTIONS: {
  value: ObjectiveStatus;
  label: string;
  badgeClass: string;
}[] = [
  {
    value: "planned",
    label: "Planned",
    badgeClass: "border-stone-200 bg-stone-100 text-stone-700",
  },
  {
    value: "in_progress",
    label: "In Progress",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  {
    value: "mastered",
    label: "Mastered",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  {
    value: "needs_revisit",
    label: "Needs Revisit",
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
  },
];

const CHUNK_STATUS_BADGE: Record<
  ChunkStatus,
  { label: string; className: string }
> = {
  unopened: {
    label: "Unopened",
    className: "border-stone-200 bg-stone-100 text-stone-600",
  },
  in_progress: {
    label: "In Progress",
    className: "border-sky-200 bg-sky-50 text-sky-800",
  },
  supposedly_consumed: {
    label: "Consumed",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  },
  needs_review: {
    label: "Needs Review",
    className: "border-rose-200 bg-rose-50 text-rose-800",
  },
  verified: {
    label: "Verified",
    className: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
};

function formatTimestamp(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) {
    return "00:00";
  }
  const rounded = Math.floor(sec);
  const hours = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  const remSec = rounded % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(remSec).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(remSec).padStart(2, "0")}`;
}

function parseTimeInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const parts = trimmed.split(":").map((p) => p.trim());
  if (parts.length === 2 || parts.length === 3) {
    if (parts.some((p) => !/^\d+(?:\.\d+)?$/.test(p))) return null;
    const nums = parts.map(Number);
    if (parts.length === 2) {
      const [m, s] = nums;
      return m * 60 + s;
    }
    const [h, m, s] = nums;
    return h * 3600 + m * 60 + s;
  }
  return null;
}

function intervalsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean {
  if (aEnd > aStart && bEnd > bStart) {
    return aStart < bEnd && aEnd > bStart;
  }
  return aStart <= bEnd && aEnd >= bStart;
}

function resolveObjectiveChunkIds(
  obj: ObjectiveWithMetrics,
  chunks: Chunk[]
): string[] {
  const seen = new Set<string>();
  const resolved: string[] = [];
  const chunksById = new Map(chunks.map((c) => [c.id, c]));

  const addChunk = (chunk: Chunk | undefined) => {
    if (!chunk || seen.has(chunk.id)) return;
    seen.add(chunk.id);
    resolved.push(chunk.id);
  };

  for (const item of obj.items) {
    if (item.item_type === "chunk" && item.chunk_id) {
      addChunk(chunksById.get(item.chunk_id));
    } else if (item.item_type === "material" && item.material_id) {
      for (const c of chunks) {
        if ((c.material_id || c.source_id) === item.material_id) {
          addChunk(c);
        }
      }
    } else if (item.item_type === "video_segment" && item.material_id) {
      const matChunks = chunks.filter(
        (c) => (c.material_id || c.source_id) === item.material_id
      );
      const segStart = Math.max(0, item.start_sec ?? 0);
      const segEnd =
        item.end_sec !== null && item.end_sec > segStart
          ? item.end_sec
          : Number.POSITIVE_INFINITY;
      const matches = matChunks.filter((c) => {
        if (c.media_start_sec == null && c.media_end_sec == null) return false;
        const cStart = c.media_start_sec ?? 0;
        const cEnd = c.media_end_sec ?? cStart;
        return intervalsOverlap(cStart, cEnd, segStart, segEnd);
      });
      for (const c of matches.length > 0 ? matches : matChunks) {
        addChunk(c);
      }
    }
  }
  return resolved;
}

function getJumpTargetForItemHelper(
  item: ObjectiveItem,
  chunks: Chunk[],
  chunksById: Map<string, Chunk>,
  videoStatesByMaterial: Map<string, VideoWatchState>
): { chunkId: string; seekSec?: number } | null {
  if (item.item_type === "chunk" && item.chunk_id) {
    const c = chunksById.get(item.chunk_id);
    if (!c) return null;
    const matId = c.material_id || c.source_id;
    const ws = matId ? videoStatesByMaterial.get(matId) : undefined;
    let seekSec: number | undefined;
    if (c.media_start_sec != null) {
      const cStart = Math.max(0, c.media_start_sec);
      const cEnd = c.media_end_sec ?? Number.POSITIVE_INFINITY;
      if (ws && ws.last_position_sec >= cStart && ws.last_position_sec < cEnd) {
        seekSec = Math.floor(ws.last_position_sec);
      } else {
        seekSec = Math.floor(cStart);
      }
    } else if (ws && ws.last_position_sec > 0) {
      seekSec = Math.floor(ws.last_position_sec);
    }
    return { chunkId: c.id, seekSec };
  }

  if (item.item_type === "material" && item.material_id) {
    const matChunks = chunks.filter(
      (c) => (c.material_id || c.source_id) === item.material_id
    );
    const first = matChunks[0];
    if (!first) return null;
    const ws = videoStatesByMaterial.get(item.material_id);
    const seekSec =
      ws && ws.last_position_sec > 0
        ? Math.floor(ws.last_position_sec)
        : first.media_start_sec != null
          ? Math.floor(first.media_start_sec)
          : undefined;
    return { chunkId: first.id, seekSec };
  }

  if (item.item_type === "video_segment" && item.material_id) {
    const matChunks = chunks.filter(
      (c) => (c.material_id || c.source_id) === item.material_id
    );
    if (matChunks.length === 0) return null;
    const segStart = Math.max(0, item.start_sec ?? 0);
    const segEnd =
      item.end_sec !== null && item.end_sec > segStart
        ? item.end_sec
        : Number.POSITIVE_INFINITY;
    const match =
      matChunks.find((c) => {
        if (c.media_start_sec == null && c.media_end_sec == null) return false;
        const cStart = c.media_start_sec ?? 0;
        const cEnd = c.media_end_sec ?? cStart;
        return intervalsOverlap(cStart, cEnd, segStart, segEnd);
      }) ?? matChunks[0];

    const ws = videoStatesByMaterial.get(item.material_id);
    const seekSec =
      ws &&
      ws.last_position_sec >= segStart &&
      ws.last_position_sec < segEnd
        ? Math.floor(ws.last_position_sec)
        : Math.floor(segStart);
    return { chunkId: match.id, seekSec };
  }

  return null;
}

function getJumpTargetForObjectiveHelper(
  obj: ObjectiveWithMetrics,
  chunks: Chunk[],
  chunksById: Map<string, Chunk>,
  videoStatesByMaterial: Map<string, VideoWatchState>
): { chunkId: string; seekSec?: number } | null {
  if (obj.nextChunkId && chunksById.has(obj.nextChunkId)) {
    return {
      chunkId: obj.nextChunkId,
      seekSec:
        obj.nextVideoTimestampSec !== null
          ? obj.nextVideoTimestampSec
          : undefined,
    };
  }
  if (obj.nextMaterialId) {
    const matChunk = chunks.find(
      (c) => (c.material_id || c.source_id) === obj.nextMaterialId
    );
    if (matChunk) {
      return {
        chunkId: matChunk.id,
        seekSec:
          obj.nextVideoTimestampSec !== null
            ? obj.nextVideoTimestampSec
            : undefined,
      };
    }
  }
  for (const item of obj.items) {
    const target = getJumpTargetForItemHelper(
      item,
      chunks,
      chunksById,
      videoStatesByMaterial
    );
    if (target) return target;
  }
  return null;
}

export function JourneyPlannerView({
  subject,
  objectives,
  materials,
  chunks,
  videoStates,
  gapRefreshNonce,
  onObjectivesChanged,
  onJumpToChunk,
  onSetActiveObjective,
  onTestObjective,
  onSimulateObjective,
  onExplainGap,
  onLaunchTutor,
  onLaunchMiniQuiz,
  onError,
}: JourneyPlannerViewProps) {
  const baseId = useId();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Add Objective expandable form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createBloom, setCreateBloom] = useState<BloomLevel>("apply");
  const [createParentId, setCreateParentId] = useState<string>("");
  const [createTargetDate, setCreateTargetDate] = useState<string>("");
  const [createTitleError, setCreateTitleError] = useState<string | null>(null);

  // Auto-draft option
  const [replaceOnDraft, setReplaceOnDraft] = useState(false);

  // Inline Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editBloom, setEditBloom] = useState<BloomLevel>("apply");
  const [editParentId, setEditParentId] = useState<string>("");
  const [editTargetDate, setEditTargetDate] = useState<string>("");
  const [editTitleError, setEditTitleError] = useState<string | null>(null);

  // Inline Delete confirm state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Inline Link Item state
  const [linkingObjectiveId, setLinkingObjectiveId] = useState<string | null>(
    null
  );
  const [linkItemType, setLinkItemType] =
    useState<ObjectiveItemType>("chunk");
  const [linkChunkId, setLinkChunkId] = useState<string>("");
  const [linkMaterialId, setLinkMaterialId] = useState<string>("");
  const [linkStartTime, setLinkStartTime] = useState<string>("00:00");
  const [linkEndTime, setLinkEndTime] = useState<string>("03:00");
  const [linkFormError, setLinkFormError] = useState<string | null>(null);

  const materialsById = useMemo(
    () => new Map(materials.map((m) => [m.id, m])),
    [materials]
  );

  const chunksById = useMemo(
    () => new Map(chunks.map((c) => [c.id, c])),
    [chunks]
  );

  const videoStatesByMaterial = useMemo(
    () => new Map(videoStates.map((vs) => [vs.material_id, vs])),
    [videoStates]
  );

  const objectiveTitleMap = useMemo(
    () => new Map(objectives.map((o) => [o.id, o.title])),
    [objectives]
  );

  const syllabusBlueprint = useMemo<SyllabusBlueprint | null>(() => {
    if (!subject.syllabus_meta_json) return null;
    try {
      const parsed = JSON.parse(subject.syllabus_meta_json) as SyllabusBlueprint;
      return parsed && Array.isArray(parsed.parts) ? parsed : null;
    } catch {
      return null;
    }
  }, [subject.syllabus_meta_json]);

  const videoMaterials = useMemo(
    () => materials.filter((m) => m.source_type === "youtube"),
    [materials]
  );

  const activeObjective = useMemo(() => {
    if (objectives.length === 0) return null;
    if (subject.active_objective_id) {
      const explicit = objectives.find(
        (o) => o.id === subject.active_objective_id
      );
      if (explicit) return explicit;
    }
    return (
      objectives.find(
        (o) => o.status !== "mastered" || o.nextChunkId !== null
      ) ?? objectives[0]
    );
  }, [objectives, subject.active_objective_id]);

  const activeReadingChunk = useMemo(() => {
    if (chunks.length === 0) return null;
    if (subject.active_chunk_id) {
      const explicit = chunksById.get(subject.active_chunk_id);
      if (explicit) return explicit;
    }
    if (activeObjective?.nextChunkId) {
      const next = chunksById.get(activeObjective.nextChunkId);
      if (next) return next;
    }
    const readSorted = chunks
      .filter((c) => Boolean(c.last_read_at))
      .sort(
        (a, b) =>
          new Date(b.last_read_at!).getTime() -
          new Date(a.last_read_at!).getTime()
      );
    return readSorted[0] ?? chunks[0] ?? null;
  }, [chunks, chunksById, subject.active_chunk_id, activeObjective]);

  const latestVideoState = useMemo(() => {
    if (videoStates.length === 0) return null;
    const sorted = [...videoStates].sort((a, b) => {
      const aWatch = a.last_watched_at ? new Date(a.last_watched_at).getTime() : 0;
      const bWatch = b.last_watched_at ? new Date(b.last_watched_at).getTime() : 0;
      if (bWatch !== aWatch) return bWatch - aWatch;
      if (b.last_position_sec !== a.last_position_sec) {
        return b.last_position_sec - a.last_position_sec;
      }
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });
    return sorted[0] ?? null;
  }, [videoStates]);

  const needsReviewChunks = useMemo(
    () => chunks.filter((c) => c.status === "needs_review"),
    [chunks]
  );

  const primaryContinueTarget = useMemo(() => {
    if (activeObjective) {
      const objTarget = getJumpTargetForObjectiveHelper(
        activeObjective,
        chunks,
        chunksById,
        videoStatesByMaterial
      );
      if (objTarget) return objTarget;
    }
    if (activeReadingChunk) {
      const matId = activeReadingChunk.material_id || activeReadingChunk.source_id;
      const ws = matId ? videoStatesByMaterial.get(matId) : undefined;
      const seekSec =
        ws && ws.last_position_sec > 0
          ? Math.floor(ws.last_position_sec)
          : activeReadingChunk.media_start_sec != null
            ? Math.floor(activeReadingChunk.media_start_sec)
            : undefined;
      return { chunkId: activeReadingChunk.id, seekSec };
    }
    if (latestVideoState) {
      const matChunk = chunks.find(
        (c) => (c.material_id || c.source_id) === latestVideoState.material_id
      );
      if (matChunk) {
        return {
          chunkId: matChunk.id,
          seekSec:
            latestVideoState.last_position_sec > 0
              ? Math.floor(latestVideoState.last_position_sec)
              : undefined,
        };
      }
    }
    if (chunks[0]) {
      return { chunkId: chunks[0].id };
    }
    return null;
  }, [
    activeObjective,
    activeReadingChunk,
    latestVideoState,
    chunks,
    chunksById,
    videoStatesByMaterial,
  ]);

  const masteredCount = useMemo(
    () => objectives.filter((o) => o.status === "mastered").length,
    [objectives]
  );

  async function refreshObjectives() {
    const res = await fetch(`/api/subjects/${subject.id}/objectives`);
    const data = (await res.json()) as {
      objectives?: ObjectiveWithMetrics[];
      error?: string;
    };
    if (!res.ok || !data.objectives) {
      throw new Error(data.error || "Failed to refresh objectives.");
    }
    onObjectivesChanged(data.objectives);
  }

  async function handleCreateObjective(e: React.FormEvent) {
    e.preventDefault();
    setCreateTitleError(null);
    const trimmedTitle = createTitle.trim();
    if (!trimmedTitle) {
      setCreateTitleError("Please enter a milestone title.");
      return;
    }

    setBusyKey("create");
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/subjects/${subject.id}/objectives`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: trimmedTitle,
          description: createDescription.trim(),
          target_bloom_level: createBloom,
          parent_id: createParentId || null,
          target_date: createTargetDate || null,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to create objective.");
      }

      setCreateTitle("");
      setCreateDescription("");
      setCreateBloom("apply");
      setCreateParentId("");
      setCreateTargetDate("");
      setShowCreateForm(false);
      await refreshObjectives();
      setStatusNotice(`Added milestone "${trimmedTitle}".`);
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Failed to create objective."
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleAutoDraft(source?: "syllabus" | "auto") {
    setBusyKey("draft");
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/subjects/${subject.id}/objectives/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          replaceExisting: objectives.length > 0 ? replaceOnDraft : false,
          ...(source === "syllabus" ? { source: "syllabus" } : {}),
        }),
      });
      const data = (await res.json()) as {
        objectives?: ObjectiveWithMetrics[];
        usedAi?: boolean;
        fromSyllabus?: boolean;
        error?: string;
      };
      if (!res.ok || !data.objectives) {
        throw new Error(data.error || "Failed to draft journey milestones.");
      }
      onObjectivesChanged(data.objectives);
      setStatusNotice(
        data.fromSyllabus
          ? "Generated Part-wise & Topic-wise roadmap from your syllabus blueprint."
          : data.usedAi
            ? "Drafted learning milestones with AI."
            : "Drafted sequential milestones from your active study materials."
      );
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : "Failed to draft journey milestones."
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMoveObjective(index: number, direction: -1 | 1) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= objectives.length) return;

    const ordered = objectives.map((o) => o.id);
    const [moved] = ordered.splice(index, 1);
    ordered.splice(targetIdx, 0, moved);

    setBusyKey(`reorder-${moved}`);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/subjects/${subject.id}/objectives`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds: ordered }),
      });
      const data = (await res.json()) as {
        objectives?: ObjectiveWithMetrics[];
        error?: string;
      };
      if (!res.ok || !data.objectives) {
        throw new Error(data.error || "Failed to reorder objectives.");
      }
      onObjectivesChanged(data.objectives);
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Failed to reorder objectives."
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleStatusChange(
    objectiveId: string,
    nextStatus: ObjectiveStatus
  ) {
    setBusyKey(`status-${objectiveId}`);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/objectives/${objectiveId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to update objective status.");
      }
      await refreshObjectives();
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : "Failed to update objective status."
      );
    } finally {
      setBusyKey(null);
    }
  }

  function startEditing(obj: ObjectiveWithMetrics) {
    setConfirmDeleteId(null);
    setLinkingObjectiveId(null);
    setEditTitleError(null);
    setEditingId(obj.id);
    setEditTitle(obj.title);
    setEditDescription(obj.description);
    setEditBloom(obj.target_bloom_level);
    setEditParentId(obj.parent_id ?? "");
    setEditTargetDate(obj.target_date ?? "");
  }

  async function handleSaveEdit(e: React.FormEvent, objectiveId: string) {
    e.preventDefault();
    setEditTitleError(null);
    const trimmed = editTitle.trim();
    if (!trimmed) {
      setEditTitleError("Objective title cannot be empty.");
      return;
    }

    setBusyKey(`edit-${objectiveId}`);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/objectives/${objectiveId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: trimmed,
          description: editDescription.trim(),
          target_bloom_level: editBloom,
          parent_id: editParentId || null,
          target_date: editTargetDate || null,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to save objective.");
      }
      setEditingId(null);
      await refreshObjectives();
      setStatusNotice(`Updated milestone "${trimmed}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save objective.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteObjective(objectiveId: string) {
    setBusyKey(`delete-${objectiveId}`);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/objectives/${objectiveId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete objective.");
      }
      setConfirmDeleteId(null);
      if (editingId === objectiveId) setEditingId(null);
      if (linkingObjectiveId === objectiveId) setLinkingObjectiveId(null);
      await refreshObjectives();
      setStatusNotice("Milestone removed.");
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Failed to delete objective."
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSetActive(objectiveId: string | null) {
    setBusyKey(`active-${objectiveId ?? "clear"}`);
    try {
      await onSetActiveObjective(objectiveId);
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Failed to update active objective."
      );
    } finally {
      setBusyKey(null);
    }
  }

  function openLinkForm(objectiveId: string) {
    setEditingId(null);
    setConfirmDeleteId(null);
    setLinkFormError(null);
    setLinkingObjectiveId((prev) =>
      prev === objectiveId ? null : objectiveId
    );
    const defaultType: ObjectiveItemType =
      chunks.length > 0
        ? "chunk"
        : videoMaterials.length > 0
          ? "video_segment"
          : "material";
    setLinkItemType(defaultType);
    setLinkChunkId(chunks[0]?.id ?? "");
    setLinkMaterialId(
      (defaultType === "video_segment"
        ? videoMaterials[0]?.id
        : materials[0]?.id) ?? ""
    );
    setLinkStartTime("00:00");
    setLinkEndTime("03:00");
  }

  async function handleAddItem(e: React.FormEvent, objectiveId: string) {
    e.preventDefault();
    setLinkFormError(null);

    let payload: Record<string, unknown>;
    if (linkItemType === "chunk") {
      if (!linkChunkId) {
        setLinkFormError("Select a chunk to link.");
        return;
      }
      payload = { item_type: "chunk", chunk_id: linkChunkId };
    } else if (linkItemType === "material") {
      if (!linkMaterialId) {
        setLinkFormError("Select a study material to link.");
        return;
      }
      payload = { item_type: "material", material_id: linkMaterialId };
    } else {
      const targetMatId = linkMaterialId || videoMaterials[0]?.id || materials[0]?.id;
      if (!targetMatId) {
        setLinkFormError("Select a material for this video slice.");
        return;
      }
      const startSec = parseTimeInput(linkStartTime);
      if (startSec === null || startSec < 0) {
        setLinkFormError("Enter a valid start time (e.g. 01:30 or 90).");
        return;
      }
      const endSec = linkEndTime.trim() ? parseTimeInput(linkEndTime) : null;
      if (linkEndTime.trim() && (endSec === null || endSec <= startSec)) {
        setLinkFormError(
          "End time must be strictly greater than start time (e.g. 04:00 or 240)."
        );
        return;
      }
      payload = {
        item_type: "video_segment",
        material_id: targetMatId,
        start_sec: startSec,
        end_sec: endSec,
      };
    }

    setBusyKey(`link-${objectiveId}`);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/objectives/${objectiveId}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to link item.");
      }
      setLinkingObjectiveId(null);
      await refreshObjectives();
      setStatusNotice("Linked study item to milestone.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to link item.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUnlinkItem(itemId: string) {
    setBusyKey(`unlink-${itemId}`);
    setStatusNotice(null);
    try {
      const res = await fetch(`/api/objective-items/${itemId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to unlink item.");
      }
      await refreshObjectives();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to unlink item.");
    } finally {
      setBusyKey(null);
    }
  }

  const createFormId = `${baseId}-create-form`;
  const createHeadingId = `${baseId}-create-heading`;
  const createTitleId = `${baseId}-create-title`;
  const createTitleErrId = `${baseId}-create-title-err`;
  const createDescId = `${baseId}-create-desc`;
  const createBloomId = `${baseId}-create-bloom`;
  const createParentIdField = `${baseId}-create-parent`;
  const createDateId = `${baseId}-create-date`;
  const replaceDraftId = `${baseId}-replace-draft`;

  const latestVideoMaterial = latestVideoState
    ? materialsById.get(latestVideoState.material_id)
    : undefined;
  const latestVideoChunk = latestVideoState
    ? chunks.find(
        (c) => (c.material_id || c.source_id) === latestVideoState.material_id
      )
    : undefined;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {/* Header & Toolbar */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
            Knowledge Journey Planner
          </p>
          <h2 className="font-serif text-2xl font-medium text-[#1c1917]">
            {subject.title}
          </h2>
          <p className="mt-0.5 text-xs text-[#57534e]">
            Sequence your study milestones across chapters, documents, and
            video segments. {masteredCount}/{objectives.length} mastered.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {objectives.length > 0 && (
            <label
              htmlFor={replaceDraftId}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#57534e]"
            >
              <input
                id={replaceDraftId}
                type="checkbox"
                checked={replaceOnDraft}
                onChange={(e) => setReplaceOnDraft(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[#d6cbbd] accent-[#9a3412]"
              />
              <span>Replace existing</span>
            </label>
          )}
          <button
            type="button"
            disabled={busyKey === "draft"}
            onClick={() => handleAutoDraft("auto")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3.5 py-2 text-xs font-semibold text-[#1c1917] transition-colors hover:bg-[#faf8f5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
          >
            {busyKey === "draft" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9a3412]" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#9a3412]" />
            )}
            Auto-Draft Journey
          </button>
          <button
            type="button"
            aria-expanded={showCreateForm}
            aria-controls={createFormId}
            onClick={() => {
              setCreateTitleError(null);
              setShowCreateForm((v) => !v);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#292524] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
          >
            <Plus className="h-3.5 w-3.5" />
            + Add Objective
          </button>
        </div>
      </div>

      {/* Live status feedback */}
      <div aria-live="polite" className="min-h-0">
        {statusNotice && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3.5 py-2 text-xs text-[#0f766e]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              {statusNotice}
            </span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              aria-label="Dismiss status notification"
              className="rounded p-0.5 text-[#0f766e] hover:bg-teal-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Syllabus Blueprint Summary (when syllabus is attached) */}
      {(syllabusBlueprint || subject.syllabus_text) && (
        <details
          open
          className="rounded-xl border border-[#d6cbbd] bg-white p-4 shadow-xs"
        >
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#1c1917]">
            <span className="inline-flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#9a3412]" />
              <span>
                {syllabusBlueprint?.examName || subject.title} — Syllabus &amp;
                Exam Blueprint
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
              {syllabusBlueprint?.durationMinutes && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-0.5 text-[#57534e]">
                  <Clock className="h-3 w-3 text-[#9a3412]" />
                  {syllabusBlueprint.durationMinutes} min
                </span>
              )}
              {syllabusBlueprint?.totalMarks && (
                <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 font-semibold text-[#0f766e]">
                  {syllabusBlueprint.totalMarks} Total Marks
                </span>
              )}
            </span>
          </summary>

          <div className="mt-3 space-y-2.5 border-t border-[#f3efe9] pt-3 text-xs">
            {syllabusBlueprint && syllabusBlueprint.parts.length > 0 && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {syllabusBlueprint.parts.map((part, pIdx) => (
                  <div
                    key={`${part.title}-${pIdx}`}
                    className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5]/70 px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 font-semibold text-[#1c1917]">
                      <span>{part.title}</span>
                      {part.marks !== null && part.marks !== undefined && (
                        <span className="rounded border border-[#d6cbbd] bg-white px-1.5 py-0.5 text-[10px]">
                          {part.marks} Marks
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1.5 text-[10px] text-[#57534e]">
                      {part.questionCount && (
                        <span>{part.questionCount} questions</span>
                      )}
                      {part.negativeMarkingPerWrong !== null &&
                        part.negativeMarkingPerWrong !== undefined && (
                          <span className="font-medium text-rose-700">
                            · -{part.negativeMarkingPerWrong} wrong
                            {part.negativeMarkingUnanswered
                              ? ` / -${part.negativeMarkingUnanswered} skip`
                              : ""}
                          </span>
                        )}
                      {part.isTieBreaker && (
                        <span className="font-medium text-[#9a3412]">
                          · Tie-Breaker
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {syllabusBlueprint?.tieBreakerRule && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-950">
                <Scale className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9a3412]" />
                <span>
                  <strong>Tie-Breaker:</strong> {syllabusBlueprint.tieBreakerRule}
                </span>
              </div>
            )}

            {syllabusBlueprint?.eligibilityOrPolicyNotes &&
              syllabusBlueprint.eligibilityOrPolicyNotes.length > 0 && (
                <div className="space-y-1 text-[11px] text-[#57534e]">
                  {syllabusBlueprint.eligibilityOrPolicyNotes.map((note, idx) => (
                    <p key={idx}>• {note}</p>
                  ))}
                </div>
              )}

            {subject.syllabus_text && (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={busyKey === "draft"}
                  onClick={() => handleAutoDraft("syllabus")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-1.5 text-[11px] font-semibold text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3 text-[#9a3412]" />
                  Sync Part &amp; Topic Milestones from Syllabus
                </button>
              </div>
            )}
          </div>
        </details>
      )}

      {/* 1. Continue Your Knowledge Journey Hero Card */}
      <section
        aria-labelledby={`${baseId}-hero-heading`}
        className="rounded-xl border border-[#e5dfd5] bg-white p-5 shadow-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
              <Compass className="h-3.5 w-3.5" />
              <span>Resume State</span>
            </div>
            <h3
              id={`${baseId}-hero-heading`}
              className="font-serif text-xl font-medium text-[#1c1917]"
            >
              Continue Your Knowledge Journey
            </h3>
            <p className="text-xs text-[#57534e]">
              {subject.objective
                ? `Goal: ${subject.objective}`
                : "Pick up right where you paused across readings, videos, and milestones."}
            </p>
          </div>

          <button
            type="button"
            disabled={!primaryContinueTarget}
            onClick={() => {
              if (primaryContinueTarget) {
                onJumpToChunk(
                  primaryContinueTarget.chunkId,
                  primaryContinueTarget.seekSec
                );
              }
            }}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-[#9a3412] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Continue Studying
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {/* Active Objective Summary */}
          <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#57534e]">
              <Target className="h-3.5 w-3.5 text-[#9a3412]" />
              <span>Active Objective</span>
            </div>
            {activeObjective ? (
              <div className="mt-1.5 space-y-1">
                <div className="truncate text-xs font-semibold text-[#1c1917]">
                  {activeObjective.title}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#57534e]">
                  <span>{activeObjective.studyPercent}% studied</span>
                  <span>·</span>
                  <span className="font-medium text-[#0f766e]">
                    {activeObjective.verifiedPercent}% verified
                  </span>
                </div>
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-[#78716c]">
                No milestones yet — add one or click Auto-Draft Journey.
              </p>
            )}
          </div>

          {/* Active Reading Chunk Summary */}
          <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#57534e]">
              <FileText className="h-3.5 w-3.5 text-[#0f766e]" />
              <span>Active Reading Chunk</span>
            </div>
            {activeReadingChunk ? (
              <div className="mt-1.5 space-y-1">
                <div className="truncate text-xs font-semibold text-[#1c1917]">
                  {activeReadingChunk.topic_title}
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#57534e]">
                  <span className="truncate">
                    {activeReadingChunk.chapter_title}
                  </span>
                  <span className="shrink-0 font-semibold text-[#1c1917]">
                    {Math.round((activeReadingChunk.scroll_progress || 0) * 100)}
                    %
                  </span>
                </div>
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-[#78716c]">
                No study chunks ingested yet.
              </p>
            )}
          </div>

          {/* Most Recently Watched YouTube Material */}
          <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#57534e]">
              <Video className="h-3.5 w-3.5 text-[#9a3412]" />
              <span>Recent Video Progress</span>
            </div>
            {latestVideoState ? (
              <div className="mt-1.5 space-y-1">
                <div className="truncate text-xs font-semibold text-[#1c1917]">
                  {latestVideoMaterial?.title || "YouTube Video"}
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#57534e]">
                  <span>
                    {formatTimestamp(latestVideoState.last_position_sec)} /{" "}
                    {latestVideoState.duration_sec > 0
                      ? formatTimestamp(latestVideoState.duration_sec)
                      : "--:--"}{" "}
                    ({Math.round(latestVideoState.watch_percent)}%)
                  </span>
                  {latestVideoChunk && (
                    <button
                      type="button"
                      onClick={() =>
                        onJumpToChunk(
                          latestVideoChunk.id,
                          Math.floor(latestVideoState.last_position_sec)
                        )
                      }
                      className="shrink-0 font-semibold text-[#9a3412] hover:underline"
                    >
                      Seek →
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-[#78716c]">
                No YouTube video watch history yet.
              </p>
            )}
          </div>
        </div>

        {/* Needs Review Alert */}
        {needsReviewChunks.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3.5 py-2.5 text-xs">
            <span className="inline-flex items-center gap-2 font-medium text-rose-950">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-700" />
              {needsReviewChunks.length}{" "}
              {needsReviewChunks.length === 1 ? "chunk is" : "chunks are"} flagged{" "}
              <strong>Needs Review</strong> ({needsReviewChunks[0].topic_title})
            </span>
            <button
              type="button"
              onClick={() => onJumpToChunk(needsReviewChunks[0].id)}
              className="inline-flex items-center gap-1 font-semibold text-rose-900 hover:underline"
            >
              Review Next <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* 2. Expandable Create Objective Form */}
      {showCreateForm && (
        <section className="rounded-xl border border-[#d6cbbd] bg-white p-5 shadow-xs">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h3
              id={createHeadingId}
              className="text-sm font-semibold text-[#1c1917]"
            >
              Create New Learning Objective
            </h3>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              aria-label="Close new objective form"
              className="rounded-md p-1 text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form
            id={createFormId}
            aria-labelledby={createHeadingId}
            onSubmit={handleCreateObjective}
            noValidate
            className="space-y-4"
          >
            <div>
              <label
                htmlFor={createTitleId}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Title <span aria-hidden="true">*</span>
              </label>
              <input
                id={createTitleId}
                name="title"
                type="text"
                required
                value={createTitle}
                aria-invalid={createTitleError ? "true" : undefined}
                aria-describedby={createTitleError ? createTitleErrId : undefined}
                onChange={(e) => {
                  setCreateTitle(e.target.value);
                  if (createTitleError) setCreateTitleError(null);
                }}
                placeholder="e.g., Master Contract Formation & Consideration Rules"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#9a3412]"
              />
              {createTitleError && (
                <p
                  id={createTitleErrId}
                  role="alert"
                  className="mt-1 text-xs font-medium text-rose-700"
                >
                  {createTitleError}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor={createDescId}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Description
              </label>
              <textarea
                id={createDescId}
                name="description"
                rows={2}
                value={createDescription}
                onChange={(e) => setCreateDescription(e.target.value)}
                placeholder="Key concepts, outcomes, or pass criteria for this milestone..."
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#9a3412]"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor={createBloomId}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Target Bloom Level
                </label>
                <select
                  id={createBloomId}
                  name="target_bloom_level"
                  value={createBloom}
                  onChange={(e) => setCreateBloom(e.target.value as BloomLevel)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#9a3412]"
                >
                  {BLOOM_LEVELS.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label} — {b.description}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor={createParentIdField}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Parent Objective (Optional)
                </label>
                <select
                  id={createParentIdField}
                  name="parent_id"
                  value={createParentId}
                  onChange={(e) => setCreateParentId(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#9a3412]"
                >
                  <option value="">None (Top-level milestone)</option>
                  {objectives.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.title}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor={createDateId}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Target Date (Optional)
                </label>
                <input
                  id={createDateId}
                  name="target_date"
                  type="date"
                  value={createTargetDate}
                  onChange={(e) => setCreateTargetDate(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#9a3412]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="rounded-lg border border-[#e5dfd5] bg-white px-3.5 py-2 text-xs font-medium text-[#57534e] hover:bg-[#faf8f5]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyKey === "create"}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
              >
                {busyKey === "create" && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Create Objective
              </button>
            </div>
          </form>
        </section>
      )}

      {/* 3. Ordered Objective Roadmap Cards */}
      <section aria-labelledby={`${baseId}-roadmap-heading`} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3
            id={`${baseId}-roadmap-heading`}
            className="text-sm font-semibold text-[#1c1917]"
          >
            Ordered Objective Roadmap ({objectives.length})
          </h3>
        </div>

        {objectives.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white p-8 text-center">
            <Target className="mx-auto h-8 w-8 text-[#a8a29e]" />
            <h4 className="mt-3 text-sm font-semibold text-[#1c1917]">
              No learning objectives planned yet
            </h4>
            <p className="mx-auto mt-1 max-w-md text-xs text-[#57534e]">
              Create milestones manually with &ldquo;+ Add Objective&rdquo; or
              let Study Studio organize your active materials into an ordered
              journey with &ldquo;Auto-Draft Journey&rdquo;.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                disabled={busyKey === "draft"}
                onClick={() => handleAutoDraft("auto")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3.5 py-2 text-xs font-semibold text-[#1c1917] hover:bg-[#faf8f5] disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#9a3412]" />
                Auto-Draft Journey
              </button>
              <button
                type="button"
                onClick={() => setShowCreateForm(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#292524]"
              >
                <Plus className="h-3.5 w-3.5" />
                + Add Objective
              </button>
            </div>
          </div>
        ) : (
          <ol role="list" className="space-y-4">
            {objectives.map((obj, index) => {
              const isActiveObj = subject.active_objective_id === obj.id;
              const bloomMeta = BLOOM_MAP[obj.target_bloom_level] || BLOOM_MAP.apply;
              const parentTitle = obj.parent_id
                ? objectiveTitleMap.get(obj.parent_id)
                : undefined;
              const resolvedChunkIds = resolveObjectiveChunkIds(obj, chunks);
              const studyJumpTarget = getJumpTargetForObjectiveHelper(
                obj,
                chunks,
                chunksById,
                videoStatesByMaterial
              );
              const isEditing = editingId === obj.id;
              const isLinking = linkingObjectiveId === obj.id;
              const isConfirmingDelete = confirmDeleteId === obj.id;

              const statusSelectId = `${baseId}-status-${obj.id}`;
              const editHeadingId = `${baseId}-edit-heading-${obj.id}`;
              const editTitleId = `${baseId}-edit-title-${obj.id}`;
              const editTitleErrId = `${baseId}-edit-title-err-${obj.id}`;
              const editDescId = `${baseId}-edit-desc-${obj.id}`;
              const editBloomId = `${baseId}-edit-bloom-${obj.id}`;
              const editParentFieldId = `${baseId}-edit-parent-${obj.id}`;
              const editDateId = `${baseId}-edit-date-${obj.id}`;

              const linkHeadingId = `${baseId}-link-heading-${obj.id}`;
              const linkTypeId = `${baseId}-link-type-${obj.id}`;
              const linkChunkFieldId = `${baseId}-link-chunk-${obj.id}`;
              const linkMatFieldId = `${baseId}-link-mat-${obj.id}`;
              const linkStartFieldId = `${baseId}-link-start-${obj.id}`;
              const linkEndFieldId = `${baseId}-link-end-${obj.id}`;

              return (
                <li
                  key={obj.id}
                  className={`rounded-xl border p-5 transition-colors ${
                    obj.isGroupParent
                      ? "bg-[#faf8f5]/45"
                      : "bg-white"
                  } ${
                    isActiveObj
                      ? "border-[#0f766e] ring-1 ring-[#0f766e]/25"
                      : obj.isGroupParent
                        ? "border-[#d6cbbd]"
                        : "border-[#e5dfd5]"
                  } ${
                    obj.parent_id
                      ? "sm:ml-6 border-l-4 border-l-[#0f766e]/40"
                      : ""
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-[#1c1917] px-2 text-[11px] font-bold text-white">
                          #{index + 1}
                        </span>
                        {obj.isGroupParent && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[#d6cbbd] bg-[#f3efe9] px-2 py-0.5 text-[11px] font-semibold text-[#1c1917]">
                            Part / Section · {obj.completedChildCount ?? 0}/
                            {obj.childObjectiveCount ?? 0} Topics
                          </span>
                        )}
                        {obj.weight_marks !== null &&
                          obj.weight_marks !== undefined && (
                            <span className="inline-flex items-center rounded-full border border-[#d6cbbd] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#1c1917]">
                              {obj.parent_id ? "~" : ""}
                              {obj.weight_marks} Marks
                            </span>
                          )}
                        {obj.question_format && (
                          <span className="inline-flex items-center rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] text-[#57534e]">
                            {
                              (
                                {
                                  mcq: "MCQ",
                                  subjective_short: "Short Subjective",
                                  essay: "Essay",
                                  mixed: "Mixed Subjective",
                                  practical: "Practical",
                                } satisfies Record<SyllabusQuestionFormat, string>
                              )[obj.question_format]
                            }
                          </span>
                        )}
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${bloomMeta.badgeClass}`}
                        >
                          {bloomMeta.label}
                        </span>
                        {isActiveObj && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                            <Target className="h-3 w-3" />
                            Active Focus
                          </span>
                        )}
                        {parentTitle && (
                          <span className="inline-flex items-center rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] text-[#57534e]">
                            Topic of: {parentTitle}
                          </span>
                        )}
                        {obj.target_date && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] text-[#57534e]">
                            <Calendar className="h-3 w-3 text-[#9a3412]" />
                            {obj.target_date}
                          </span>
                        )}
                      </div>

                      <h4 className="font-serif text-lg font-medium text-[#1c1917]">
                        {obj.title}
                      </h4>
                      {obj.description && (
                        <p className="text-xs leading-relaxed text-[#57534e]">
                          {obj.description}
                        </p>
                      )}
                    </div>

                    {/* Status Selector & Reorder */}
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <div>
                        <label
                          htmlFor={statusSelectId}
                          className="sr-only"
                        >
                          Status for {obj.title}
                        </label>
                        <select
                          id={statusSelectId}
                          name="status"
                          value={obj.status}
                          disabled={busyKey === `status-${obj.id}`}
                          onChange={(e) =>
                            handleStatusChange(
                              obj.id,
                              e.target.value as ObjectiveStatus
                            )
                          }
                          className="rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1.5 text-xs font-semibold text-[#1c1917] focus:border-[#9a3412] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#9a3412]"
                        >
                          {OBJECTIVE_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={
                            index === 0 || busyKey === `reorder-${obj.id}`
                          }
                          onClick={() => handleMoveObjective(index, -1)}
                          aria-label={`Move ${obj.title} up`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={
                            index === objectives.length - 1 ||
                            busyKey === `reorder-${obj.id}`
                          }
                          onClick={() => handleMoveObjective(index, 1)}
                          aria-label={`Move ${obj.title} down`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Progress & Mastery Badges */}
                  <div className="mt-4 rounded-lg border border-[#f3efe9] bg-[#faf8f5] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#1c1917]">
                        Study Progress:{" "}
                        <strong className="text-[#9a3412]">
                          {obj.studyPercent}%
                        </strong>
                      </span>

                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                          <CheckCircle2 className="h-3 w-3" />
                          {obj.verifiedPercent}% Verified ({obj.verifiedChunkCount}
                          /{obj.linkedChunkCount} chunks)
                        </span>
                        <span className="inline-flex items-center rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#44403c]">
                          Avg Eval:{" "}
                          {obj.avgEvaluationScore !== null
                            ? `${obj.avgEvaluationScore}%`
                            : "Untested"}
                        </span>
                        {obj.needsReviewChunkCount > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                            <AlertTriangle className="h-3 w-3" />
                            {obj.needsReviewChunkCount} needs review
                          </span>
                        )}
                      </div>
                    </div>

                    <progress
                      aria-label={`Study progress for ${obj.title}`}
                      max={100}
                      value={obj.studyPercent}
                      className="mt-2 h-2 w-full accent-[#0f766e]"
                    />
                  </div>

                  {/* Linked Items List */}
                  <div className="mt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
                        Linked Materials &amp; Slices ({obj.items.length})
                      </span>
                      <button
                        type="button"
                        aria-expanded={isLinking}
                        onClick={() => openLinkForm(obj.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1c1917] hover:bg-[#faf8f5]"
                      >
                        <Link2 className="h-3 w-3 text-[#9a3412]" />
                        + Link Chunk / Material / Video Slice
                      </button>
                    </div>

                    {obj.items.length === 0 ? (
                      <p className="mt-2 rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5]/60 px-3 py-2 text-xs text-[#78716c]">
                        No study items linked to this milestone yet.
                      </p>
                    ) : (
                      <ul role="list" className="mt-2 space-y-1.5">
                        {obj.items.map((item) => {
                          const itemTarget = getJumpTargetForItemHelper(
                            item,
                            chunks,
                            chunksById,
                            videoStatesByMaterial
                          );
                          const chunkBadge = item.chunk_status
                            ? CHUNK_STATUS_BADGE[item.chunk_status]
                            : null;
                          const itemTitle =
                            item.item_type === "chunk"
                              ? item.chunk_topic_title || "Study Chunk"
                              : item.item_type === "video_segment"
                                ? `${item.material_title || "Video"} (${formatTimestamp(item.start_sec)}–${
                                    item.end_sec !== null
                                      ? formatTimestamp(item.end_sec)
                                      : "End"
                                  })`
                                : item.material_title || "Study Material";

                          return (
                            <li
                              key={item.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5]/70 px-3 py-2 text-xs"
                            >
                              <button
                                type="button"
                                disabled={!itemTarget}
                                onClick={() => {
                                  if (itemTarget) {
                                    onJumpToChunk(
                                      itemTarget.chunkId,
                                      itemTarget.seekSec
                                    );
                                  }
                                }}
                                className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-[#9a3412] disabled:cursor-default disabled:hover:text-[#1c1917]"
                              >
                                {item.item_type === "video_segment" ? (
                                  <Video className="h-3.5 w-3.5 shrink-0 text-[#9a3412]" />
                                ) : (
                                  <FileText className="h-3.5 w-3.5 shrink-0 text-[#0f766e]" />
                                )}
                                <span className="min-w-0 flex-1 truncate font-medium text-[#1c1917]">
                                  {itemTitle}
                                </span>
                                {item.item_type === "chunk" &&
                                  item.chunk_chapter_title && (
                                    <span className="hidden truncate text-[11px] text-[#78716c] sm:inline">
                                      {item.chunk_chapter_title}
                                    </span>
                                  )}
                                {item.item_type === "material" &&
                                  item.material_source_type && (
                                    <span className="rounded border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[10px] uppercase text-[#57534e]">
                                      {item.material_source_type}
                                    </span>
                                  )}
                                {item.item_type === "video_segment" && (
                                  <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                    {formatTimestamp(item.start_sec)}–
                                    {item.end_sec !== null
                                      ? formatTimestamp(item.end_sec)
                                      : "End"}
                                  </span>
                                )}
                                {chunkBadge && (
                                  <span
                                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${chunkBadge.className}`}
                                  >
                                    {chunkBadge.label}
                                  </span>
                                )}
                              </button>

                              <button
                                type="button"
                                disabled={busyKey === `unlink-${item.id}`}
                                onClick={() => handleUnlinkItem(item.id)}
                                aria-label={`Unlink ${itemTitle} from ${obj.title}`}
                                className="rounded p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    {/* Inline Link Item Picker */}
                    {isLinking && (
                      <form
                        aria-labelledby={linkHeadingId}
                        onSubmit={(e) => handleAddItem(e, obj.id)}
                        noValidate
                        className="mt-3 space-y-3 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            id={linkHeadingId}
                            className="text-xs font-semibold text-[#1c1917]"
                          >
                            Link Study Item to &ldquo;{obj.title}&rdquo;
                          </span>
                          <button
                            type="button"
                            onClick={() => setLinkingObjectiveId(null)}
                            aria-label="Close link item picker"
                            className="rounded p-0.5 text-[#57534e] hover:text-[#1c1917]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor={linkTypeId}
                              className="mb-1 block text-[11px] font-semibold text-[#57534e]"
                            >
                              Item Type
                            </label>
                            <select
                              id={linkTypeId}
                              name="item_type"
                              value={linkItemType}
                              onChange={(e) => {
                                const nextType = e.target
                                  .value as ObjectiveItemType;
                                setLinkItemType(nextType);
                                setLinkFormError(null);
                                if (nextType === "video_segment") {
                                  setLinkMaterialId(
                                    videoMaterials[0]?.id ??
                                      materials[0]?.id ??
                                      ""
                                  );
                                } else if (nextType === "material") {
                                  setLinkMaterialId(materials[0]?.id ?? "");
                                }
                              }}
                              className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                            >
                              <option value="chunk">Study Chunk</option>
                              <option value="material">Full Material</option>
                              <option value="video_segment">
                                Video Time Slice
                              </option>
                            </select>
                          </div>

                          {linkItemType === "chunk" && (
                            <div>
                              <label
                                htmlFor={linkChunkFieldId}
                                className="mb-1 block text-[11px] font-semibold text-[#57534e]"
                              >
                                Select Chunk
                              </label>
                              <select
                                id={linkChunkFieldId}
                                name="chunk_id"
                                value={linkChunkId}
                                onChange={(e) => setLinkChunkId(e.target.value)}
                                className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                              >
                                {chunks.length === 0 ? (
                                  <option value="">No chunks available</option>
                                ) : (
                                  chunks.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.chapter_title} — {c.topic_title}
                                    </option>
                                  ))
                                )}
                              </select>
                            </div>
                          )}

                          {(linkItemType === "material" ||
                            linkItemType === "video_segment") && (
                            <div>
                              <label
                                htmlFor={linkMatFieldId}
                                className="mb-1 block text-[11px] font-semibold text-[#57534e]"
                              >
                                {linkItemType === "video_segment"
                                  ? "Select Video / Material"
                                  : "Select Material"}
                              </label>
                              <select
                                id={linkMatFieldId}
                                name="material_id"
                                value={linkMaterialId}
                                onChange={(e) =>
                                  setLinkMaterialId(e.target.value)
                                }
                                className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                              >
                                {(linkItemType === "video_segment" &&
                                videoMaterials.length > 0
                                  ? videoMaterials
                                  : materials
                                ).length === 0 ? (
                                  <option value="">
                                    No materials available
                                  </option>
                                ) : (
                                  (linkItemType === "video_segment" &&
                                  videoMaterials.length > 0
                                    ? videoMaterials
                                    : materials
                                  ).map((m) => (
                                    <option key={m.id} value={m.id}>
                                      {m.title} ({m.source_type})
                                    </option>
                                  ))
                                )}
                              </select>
                            </div>
                          )}
                        </div>

                        {linkItemType === "video_segment" && (
                          <div className="grid grid-cols-2 gap-2.5">
                            <div>
                              <label
                                htmlFor={linkStartFieldId}
                                className="mb-1 block text-[11px] font-semibold text-[#57534e]"
                              >
                                Start Time (mm:ss or sec)
                              </label>
                              <input
                                id={linkStartFieldId}
                                name="start_sec"
                                type="text"
                                value={linkStartTime}
                                onChange={(e) =>
                                  setLinkStartTime(e.target.value)
                                }
                                placeholder="00:00"
                                className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={linkEndFieldId}
                                className="mb-1 block text-[11px] font-semibold text-[#57534e]"
                              >
                                End Time (mm:ss or sec)
                              </label>
                              <input
                                id={linkEndFieldId}
                                name="end_sec"
                                type="text"
                                value={linkEndTime}
                                onChange={(e) => setLinkEndTime(e.target.value)}
                                placeholder="03:00"
                                className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                              />
                            </div>
                          </div>
                        )}

                        {linkFormError && (
                          <p
                            role="alert"
                            className="text-xs font-medium text-rose-700"
                          >
                            {linkFormError}
                          </p>
                        )}

                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setLinkingObjectiveId(null)}
                            className="rounded-md px-2.5 py-1 text-xs font-medium text-[#57534e] hover:bg-[#e5dfd5]/60"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={busyKey === `link-${obj.id}`}
                            className="inline-flex items-center gap-1 rounded-md bg-[#1c1917] px-3 py-1 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
                          >
                            {busyKey === `link-${obj.id}` && (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            )}
                            Link Item
                          </button>
                        </div>
                      </form>
                    )}
                  </div>

                  {/* Card Footer Action Row */}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#f3efe9] pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!studyJumpTarget}
                        onClick={() => {
                          if (studyJumpTarget) {
                            onJumpToChunk(
                              studyJumpTarget.chunkId,
                              studyJumpTarget.seekSec
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <Play className="h-3 w-3 fill-current" />
                        Study Next
                        <span className="sr-only"> for {obj.title}</span>
                      </button>

                      <button
                        type="button"
                        disabled={resolvedChunkIds.length === 0}
                        onClick={() =>
                          onTestObjective(
                            resolvedChunkIds,
                            obj.target_bloom_level,
                            obj.title
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <GraduationCap className="h-3.5 w-3.5" />
                        Test This Objective
                        <span className="sr-only"> for {obj.title}</span>
                      </button>

                      <button
                        type="button"
                        disabled={resolvedChunkIds.length === 0}
                        onClick={() =>
                          onSimulateObjective(
                            resolvedChunkIds,
                            obj.target_bloom_level
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-semibold text-[#1c1917] hover:bg-[#faf8f5] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <Mic className="h-3.5 w-3.5 text-[#9a3412]" />
                        Simulate Viva
                        <span className="sr-only"> for {obj.title}</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={
                          busyKey === `active-${obj.id}` ||
                          busyKey === "active-clear"
                        }
                        onClick={() =>
                          handleSetActive(isActiveObj ? null : obj.id)
                        }
                        className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                          isActiveObj
                            ? "border-[#0f766e] bg-teal-50 text-[#0f766e]"
                            : "border-[#e5dfd5] bg-white text-[#44403c] hover:bg-[#faf8f5]"
                        }`}
                      >
                        <Target className="h-3 w-3" />
                        {isActiveObj ? "Active" : "Set Active"}
                        <span className="sr-only"> milestone {obj.title}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          isEditing ? setEditingId(null) : startEditing(obj)
                        }
                        aria-expanded={isEditing}
                        className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-[#44403c] hover:bg-[#faf8f5]"
                      >
                        <Edit3 className="h-3 w-3" />
                        Edit
                        <span className="sr-only"> {obj.title}</span>
                      </button>

                      {isConfirmingDelete ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busyKey === `delete-${obj.id}`}
                            onClick={() => handleDeleteObjective(obj.id)}
                            className="inline-flex items-center gap-1 rounded-md bg-rose-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
                          >
                            Confirm Delete
                            <span className="sr-only"> {obj.title}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md px-2 py-1 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(obj.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                          <span className="sr-only"> {obj.title}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Inline Edit Form */}
                  {isEditing && (
                    <form
                      aria-labelledby={editHeadingId}
                      onSubmit={(e) => handleSaveEdit(e, obj.id)}
                      noValidate
                      className="mt-4 space-y-3 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] p-4"
                    >
                      <h5
                        id={editHeadingId}
                        className="text-xs font-semibold text-[#1c1917]"
                      >
                        Edit Objective
                      </h5>

                      <div>
                        <label
                          htmlFor={editTitleId}
                          className="mb-1 block text-xs font-semibold text-[#1c1917]"
                        >
                          Title <span aria-hidden="true">*</span>
                        </label>
                        <input
                          id={editTitleId}
                          name="title"
                          type="text"
                          required
                          value={editTitle}
                          aria-invalid={editTitleError ? "true" : undefined}
                          aria-describedby={
                            editTitleError ? editTitleErrId : undefined
                          }
                          onChange={(e) => {
                            setEditTitle(e.target.value);
                            if (editTitleError) setEditTitleError(null);
                          }}
                          className="w-full rounded-md border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                        />
                        {editTitleError && (
                          <p
                            id={editTitleErrId}
                            role="alert"
                            className="mt-1 text-xs font-medium text-rose-700"
                          >
                            {editTitleError}
                          </p>
                        )}
                      </div>

                      <div>
                        <label
                          htmlFor={editDescId}
                          className="mb-1 block text-xs font-semibold text-[#1c1917]"
                        >
                          Description
                        </label>
                        <textarea
                          id={editDescId}
                          name="description"
                          rows={2}
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                          className="w-full rounded-md border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <div>
                          <label
                            htmlFor={editBloomId}
                            className="mb-1 block text-xs font-semibold text-[#1c1917]"
                          >
                            Target Bloom Level
                          </label>
                          <select
                            id={editBloomId}
                            name="target_bloom_level"
                            value={editBloom}
                            onChange={(e) =>
                              setEditBloom(e.target.value as BloomLevel)
                            }
                            className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                          >
                            {BLOOM_LEVELS.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label
                            htmlFor={editParentFieldId}
                            className="mb-1 block text-xs font-semibold text-[#1c1917]"
                          >
                            Parent Objective
                          </label>
                          <select
                            id={editParentFieldId}
                            name="parent_id"
                            value={editParentId}
                            onChange={(e) => setEditParentId(e.target.value)}
                            className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                          >
                            <option value="">None (Top-level)</option>
                            {objectives
                              .filter((candidate) => candidate.id !== obj.id)
                              .map((candidate) => (
                                <option key={candidate.id} value={candidate.id}>
                                  {candidate.title}
                                </option>
                              ))}
                          </select>
                        </div>

                        <div>
                          <label
                            htmlFor={editDateId}
                            className="mb-1 block text-xs font-semibold text-[#1c1917]"
                          >
                            Target Date
                          </label>
                          <input
                            id={editDateId}
                            name="target_date"
                            type="date"
                            value={editTargetDate}
                            onChange={(e) => setEditTargetDate(e.target.value)}
                            className="w-full rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412]"
                          />
                        </div>
                      </div>

                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded-md px-3 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#e5dfd5]/60"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={busyKey === `edit-${obj.id}`}
                          className="inline-flex items-center gap-1 rounded-md bg-[#1c1917] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
                        >
                          {busyKey === `edit-${obj.id}` && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          Save Changes
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="rounded-xl border border-[#e5dfd5] bg-white p-5">
        <KnowledgeGapsPanel
          subjectId={subject.id}
          compact
          refreshNonce={gapRefreshNonce}
          onExplainGap={onExplainGap}
          onLaunchTutor={onLaunchTutor}
          onLaunchMiniQuiz={onLaunchMiniQuiz}
          onJumpToChunk={(cid) => onJumpToChunk(cid)}
        />
      </section>
    </div>
  );
}
