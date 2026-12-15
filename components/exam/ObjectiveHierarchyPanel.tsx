"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  GitBranch,
  History,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  TrendingUp,
} from "lucide-react";
import { ModalDialog } from "@/components/ModalDialog";
import {
  FAIR_REVIEW_FACTOR_META,
  type FairReviewFactors,
  type FairReviewFactorValue,
  type ObjectiveLifecycleState,
  type ObjectiveRecord,
  type ObjectiveRevision,
  type ObjectiveRevisionImpactSummary,
  type ObjectiveVersion,
  type ObjectiveWithHierarchy,
} from "@/types/study-studio-v6-6";

export interface ObjectiveHierarchyPanelProps {
  trackId: string;
  refreshNonce?: number;
  onOpenPivot?: () => void;
  onObjectivesLoaded?: (objectives: ObjectiveWithHierarchy[]) => void;
}

const LIFECYCLE_META: Record<
  ObjectiveLifecycleState,
  { label: string; pillClass: string }
> = {
  draft: {
    label: "Draft",
    pillClass: "border-stone-200 bg-stone-100 text-stone-700",
  },
  defined: {
    label: "Defined",
    pillClass: "border-amber-200 bg-amber-50 text-amber-900",
  },
  awaiting_agreement: {
    label: "Awaiting Agreement",
    pillClass: "border-orange-200 bg-[#fff7ed] text-[#9a3412]",
  },
  active: {
    label: "Active",
    pillClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  under_review: {
    label: "Under Review",
    pillClass: "border-amber-300 bg-amber-50 text-[#9a3412]",
  },
  revision_proposed: {
    label: "Revision Proposed",
    pillClass: "border-orange-300 bg-[#fff7ed] text-[#9a3412]",
  },
  closed: {
    label: "Closed",
    pillClass: "border-stone-300 bg-stone-200/70 text-[#57534e]",
  },
};

const CLIENT_LIFECYCLE_TRANSITIONS: Record<
  ObjectiveLifecycleState,
  readonly ObjectiveLifecycleState[]
> = {
  draft: ["defined"],
  defined: ["awaiting_agreement", "active"],
  awaiting_agreement: ["active"],
  active: ["under_review", "closed"],
  under_review: ["revision_proposed", "active", "closed"],
  revision_proposed: ["under_review", "active", "closed"],
  closed: [],
};

interface ObjectiveRevisionsPayload {
  objective: ObjectiveRecord;
  versions: ObjectiveVersion[];
  revisions: ObjectiveRevision[];
}

function formatScore(val: number | null | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  return Number.isInteger(val) ? String(val) : val.toFixed(1);
}

function safeParseRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseFairReviewFactors(raw: string): Partial<FairReviewFactors> {
  return safeParseRecord(raw) as Partial<FairReviewFactors>;
}

function parseImpactSummary(raw: string): Partial<ObjectiveRevisionImpactSummary> {
  return safeParseRecord(raw) as Partial<ObjectiveRevisionImpactSummary>;
}

function isFactorSelected(val: FairReviewFactorValue | undefined): {
  selected: boolean;
  score?: number;
  note?: string;
} {
  if (typeof val === "boolean") {
    return { selected: val };
  }
  if (val && typeof val === "object") {
    return {
      selected: Boolean(val.selected),
      score: typeof val.score === "number" ? val.score : undefined,
      note: typeof val.note === "string" ? val.note : undefined,
    };
  }
  return { selected: false };
}

function flattenObjectivesTree(
  roots: ObjectiveWithHierarchy[]
): ObjectiveWithHierarchy[] {
  const out: ObjectiveWithHierarchy[] = [];
  const walk = (list: ObjectiveWithHierarchy[]) => {
    for (const item of list) {
      out.push(item);
      if (item.children.length > 0) {
        walk(item.children);
      }
    }
  };
  walk(roots);
  return out;
}

export function ObjectiveHierarchyPanel({
  trackId,
  refreshNonce = 0,
  onOpenPivot,
  onObjectivesLoaded,
}: ObjectiveHierarchyPanelProps) {
  const [objectives, setObjectives] = useState<ObjectiveWithHierarchy[]>([]);
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [manualRefreshCount, setManualRefreshCount] = useState(0);
  const [collapsedById, setCollapsedById] = useState<Record<string, boolean>>(
    {}
  );
  const [busyTransitionId, setBusyTransitionId] = useState<string | null>(null);

  // Add Sub-Objective inline form state
  const [addFormParentId, setAddFormParentId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newIntent, setNewIntent] = useState("");
  const [newStageId, setNewStageId] = useState("");
  const [newCutoff, setNewCutoff] = useState("");
  const [newBuffer, setNewBuffer] = useState("15");
  const [newWeekdayMin, setNewWeekdayMin] = useState("90");
  const [newWeekendMin, setNewWeekendMin] = useState("150");
  const [newTargetDate, setNewTargetDate] = useState("");
  const [creatingSubObj, setCreatingSubObj] = useState(false);

  // Revision History & Fair Review modal state
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [historyObjective, setHistoryObjective] =
    useState<ObjectiveWithHierarchy | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyData, setHistoryData] =
    useState<ObjectiveRevisionsPayload | null>(null);

  const onObjectivesLoadedRef = useRef(onObjectivesLoaded);
  useEffect(() => {
    onObjectivesLoadedRef.current = onObjectivesLoaded;
  }, [onObjectivesLoaded]);

  const requestKey = `${trackId}:${refreshNonce}:${manualRefreshCount}`;
  const loading = loadedRequestKey !== requestKey;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    fetch(`/api/tracks/${encodeURIComponent(trackId)}/objectives`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            payload?.error || `Failed to load objectives (${res.status})`
          );
        }
        return (await res.json()) as {
          objectives?: ObjectiveWithHierarchy[];
        };
      })
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data.objectives) ? data.objectives : [];
        setObjectives(list);
        setErrorMsg(null);
        setLoadedRequestKey(requestKey);
        onObjectivesLoadedRef.current?.(list);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Could not load objective hierarchy."
        );
        setLoadedRequestKey(requestKey);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [trackId, requestKey]);

  const flatObjectives = useMemo(
    () => flattenObjectivesTree(objectives),
    [objectives]
  );

  const stageOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const obj of flatObjectives) {
      if (obj.stage_id && !seen.has(obj.stage_id)) {
        seen.set(obj.stage_id, obj.stage_title || obj.title);
      }
    }
    return Array.from(seen.entries()).map(([id, title]) => ({ id, title }));
  }, [flatObjectives]);

  const primaryRoot = useMemo(
    () =>
      objectives.find((o) => o.parent_objective_id === null) ??
      objectives[0] ??
      null,
    [objectives]
  );

  const openAddFormFor = (parent: ObjectiveWithHierarchy | null) => {
    const targetParent = parent ?? primaryRoot;
    setAddFormParentId(targetParent?.id ?? null);
    setNewStageId(targetParent?.stage_id ?? "");
    setNewWeekdayMin(
      String(targetParent?.active_version?.daily_minutes_weekday ?? 90)
    );
    setNewWeekendMin(
      String(targetParent?.active_version?.daily_minutes_weekend ?? 150)
    );
    setNewTargetDate(targetParent?.active_version?.target_date ?? "");
    setShowAddForm(true);
    setErrorMsg(null);
  };

  const handleCreateSubObjective = async (e: FormEvent) => {
    e.preventDefault();
    const cleanedTitle = newTitle.trim();
    if (!cleanedTitle) return;

    setCreatingSubObj(true);
    setErrorMsg(null);
    try {
      const parsedCutoff =
        newCutoff.trim() !== "" && Number.isFinite(Number(newCutoff))
          ? Number(newCutoff)
          : null;
      const parsedBuffer =
        newBuffer.trim() !== "" && Number.isFinite(Number(newBuffer))
          ? Number(newBuffer)
          : 15;

      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/objectives`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            parentObjectiveId: addFormParentId ?? primaryRoot?.id ?? null,
            stageId: newStageId || null,
            title: cleanedTitle,
            intent: newIntent.trim() || null,
            historicalCutoff: parsedCutoff,
            safetyBuffer: parsedBuffer,
            dailyMinutesWeekday: Number(newWeekdayMin) || undefined,
            dailyMinutesWeekend: Number(newWeekendMin) || undefined,
            targetDate: newTargetDate || undefined,
          }),
        }
      );

      const data = (await res.json().catch(() => null)) as {
        objectives?: ObjectiveWithHierarchy[];
        error?: string;
      } | null;

      if (!res.ok) {
        throw new Error(
          data?.error || `Failed to create sub-objective (${res.status})`
        );
      }

      if (Array.isArray(data?.objectives)) {
        setObjectives(data.objectives);
        onObjectivesLoadedRef.current?.(data.objectives);
      } else {
        setManualRefreshCount((c) => c + 1);
      }

      setNewTitle("");
      setNewIntent("");
      setNewCutoff("");
      setShowAddForm(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not add sub-objective."
      );
    } finally {
      setCreatingSubObj(false);
    }
  };

  const handleTransitionState = async (
    objectiveId: string,
    nextState: ObjectiveLifecycleState
  ) => {
    setBusyTransitionId(objectiveId);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/objectives`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "transition",
            objectiveId,
            nextState,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        objectives?: ObjectiveWithHierarchy[];
        error?: string;
      } | null;

      if (!res.ok) {
        throw new Error(
          data?.error || `Failed to transition objective (${res.status})`
        );
      }
      if (Array.isArray(data?.objectives)) {
        setObjectives(data.objectives);
        onObjectivesLoadedRef.current?.(data.objectives);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not transition objective state."
      );
    } finally {
      setBusyTransitionId(null);
    }
  };

  const handleOpenHistoryModal = async (obj: ObjectiveWithHierarchy) => {
    setHistoryObjective(obj);
    setHistoryData(null);
    setHistoryError(null);
    setHistoryLoading(true);
    setHistoryModalOpen(true);

    try {
      const res = await fetch(
        `/api/objectives/${encodeURIComponent(obj.id)}/revisions`,
        { cache: "no-store" }
      );
      const data = (await res.json().catch(() => null)) as
        | (ObjectiveRevisionsPayload & { error?: string })
        | null;
      if (!res.ok || !data?.objective) {
        throw new Error(
          data?.error || `Failed to load revision history (${res.status})`
        );
      }
      setHistoryData({
        objective: data.objective,
        versions: Array.isArray(data.versions) ? data.versions : [],
        revisions: Array.isArray(data.revisions) ? data.revisions : [],
      });
    } catch (err) {
      setHistoryError(
        err instanceof Error
          ? err.message
          : "Could not load objective revision history."
      );
    } finally {
      setHistoryLoading(false);
    }
  };

  const renderObjectiveCard = (obj: ObjectiveWithHierarchy, depth = 0) => {
    const isRoot = obj.parent_objective_id === null;
    const hasChildren = obj.children.length > 0;
    const isCollapsed = Boolean(collapsedById[obj.id]);
    const lifecycle = LIFECYCLE_META[obj.lifecycle_state] ?? LIFECYCLE_META.active;
    const allowedTransitions =
      CLIENT_LIFECYCLE_TRANSITIONS[obj.lifecycle_state] ?? [];

    const activeVer = obj.active_version;
    const measurementRules = safeParseRecord(
      activeVer?.measurement_rules_json
    );
    const maxScore =
      typeof measurementRules.maxScore === "number" &&
      measurementRules.maxScore > 0
        ? measurementRules.maxScore
        : obj.target_score && obj.target_score > 0
          ? Math.max(obj.target_score * 1.15, 100)
          : 100;

    const targetScore = obj.target_score;
    const projectedScore = obj.current_projected_score ?? 0;
    const margin =
      targetScore !== null
        ? Math.round((projectedScore - targetScore) * 10) / 10
        : null;
    const progressPct =
      targetScore !== null && targetScore > 0
        ? Math.min(100, Math.max(0, Math.round((projectedScore / targetScore) * 100)))
        : 0;
    const cutoffMarkerPct =
      obj.historical_cutoff !== null && targetScore !== null && targetScore > 0
        ? Math.min(
            100,
            Math.max(0, Math.round((obj.historical_cutoff / targetScore) * 100))
          )
        : null;

    return (
      <div
        key={obj.id}
        className={depth > 0 ? "mt-2.5 border-l-2 border-[#e5dfd5] pl-3.5" : ""}
      >
        <article
          className={`rounded-xl border p-3.5 transition-colors ${
            isRoot
              ? "border-[#d6cfc4] bg-[#fff7ed]/60"
              : "border-[#e5dfd5] bg-white"
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="flex min-w-[min(100%,280px)] flex-1 items-start gap-2">
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedById((prev) => ({
                      ...prev,
                      [obj.id]: !prev[obj.id],
                    }))
                  }
                  aria-label={
                    isCollapsed ? "Expand child objectives" : "Collapse child objectives"
                  }
                  className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : (
                <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-[#e5dfd5] bg-[#faf8f5] text-[#9a3412]">
                  <Target className="h-3 w-3" aria-hidden="true" />
                </span>
              )}

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    className={`min-w-0 font-semibold text-[#1c1917] break-words ${
                      isRoot ? "font-serif text-base" : "text-sm"
                    }`}
                  >
                    {obj.title}
                  </h3>

                  <span
                    className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${lifecycle.pillClass}`}
                  >
                    {lifecycle.label}
                  </span>

                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#1c1917]">
                    v{activeVer?.version_number ?? 1}
                  </span>

                  {obj.stage_title && (
                    <span className="inline-flex max-w-full shrink-0 items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
                      <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">{obj.stage_title}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {allowedTransitions.length > 0 && (
                <select
                  aria-label={`Transition ${obj.title} lifecycle state`}
                  disabled={busyTransitionId === obj.id}
                  value=""
                  onChange={(e) => {
                    const next = e.target.value as ObjectiveLifecycleState;
                    if (next) {
                      void handleTransitionState(obj.id, next);
                    }
                  }}
                  className="shrink-0 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#57534e] transition-colors hover:border-[#9a3412] hover:text-[#1c1917] disabled:opacity-50"
                >
                  <option value="">State…</option>
                  {allowedTransitions.map((st) => (
                    <option key={st} value={st}>
                      Move → {LIFECYCLE_META[st].label}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => openAddFormFor(obj)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1c1917] transition-colors hover:bg-[#faf8f5]"
              >
                <Plus className="h-3 w-3 shrink-0 text-[#9a3412]" aria-hidden="true" />
                Add Sub-Objective
              </button>

              <button
                type="button"
                onClick={() => void handleOpenHistoryModal(obj)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-semibold text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
              >
                <History className="h-3 w-3 shrink-0 text-[#0f766e]" aria-hidden="true" />
                History &amp; Fair Review ({obj.revisions_count})
              </button>
            </div>
          </div>

          {obj.intent && (
            <p className="mt-2 text-xs leading-relaxed text-[#57534e]">
              {obj.intent}
            </p>
          )}

          {/* Time & Bandwidth Row */}
          {activeVer && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#57534e]">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 shrink-0 text-[#9a3412]" aria-hidden="true" />
                <strong className="font-semibold text-[#1c1917]">
                  {activeVer.daily_minutes_weekday}m
                </strong>{" "}
                wkday ·{" "}
                <strong className="font-semibold text-[#1c1917]">
                  {activeVer.daily_minutes_weekend}m
                </strong>{" "}
                wkend
              </span>
              <span className="inline-flex items-center gap-1">
                <Calendar className="h-3 w-3 shrink-0 text-[#0f766e]" aria-hidden="true" />
                Target{" "}
                <span className="font-mono font-medium text-[#1c1917]">
                  {activeVer.target_date}
                </span>
              </span>
              <span className="text-[10px] uppercase tracking-wide text-[#57534e]">
                Owner: {obj.owner_role}
              </span>
            </div>
          )}

          {/* Cut-Off vs Target vs Projected Bar */}
          {(targetScore !== null || obj.historical_cutoff !== null) && (
            <div className="mt-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:flex-nowrap">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[#57534e]">
                  <span className="inline-flex items-center gap-1 font-medium text-[#1c1917]">
                    <TrendingUp
                      className="h-3.5 w-3.5 shrink-0 text-[#0f766e]"
                      aria-hidden="true"
                    />
                    Projected:{" "}
                    <span className="font-mono font-semibold">
                      {formatScore(projectedScore)}
                    </span>
                    <span className="text-[11px] text-[#57534e]">
                      / {formatScore(maxScore)}
                    </span>
                  </span>

                  <span className="text-[#d6cfc4]">|</span>

                  <span>
                    Historical Cut-Off{" "}
                    <strong className="font-mono text-[#1c1917]">
                      {formatScore(obj.historical_cutoff)}
                    </strong>{" "}
                    + Buffer{" "}
                    <strong className="font-mono text-[#1c1917]">
                      {formatScore(obj.safety_buffer)}
                    </strong>{" "}
                    = Target{" "}
                    <strong className="font-mono text-[#9a3412]">
                      {formatScore(targetScore)}
                    </strong>
                  </span>
                </div>

                {margin !== null && (
                  <span
                    className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                      margin >= 0
                        ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                        : "border-orange-200 bg-[#fff7ed] text-[#9a3412]"
                    }`}
                  >
                    {margin >= 0 ? `+${formatScore(margin)} cushion` : `${formatScore(margin)} vs target`}
                  </span>
                )}
              </div>

              {targetScore !== null && targetScore > 0 && (
                <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-[#e5dfd5]">
                  <div
                    className={`h-full rounded-full transition-all ${
                      margin !== null && margin >= 0
                        ? "bg-[#0f766e]"
                        : "bg-[#9a3412]"
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                  {cutoffMarkerPct !== null && cutoffMarkerPct > 0 && cutoffMarkerPct < 100 && (
                    <div
                      title={`Historical Cut-Off (${formatScore(obj.historical_cutoff)})`}
                      className="absolute top-0 bottom-0 w-0.5 bg-[#1c1917]/60"
                      style={{ left: `${cutoffMarkerPct}%` }}
                    />
                  )}
                </div>
              )}
            </div>
          )}
        </article>

        {hasChildren && !isCollapsed && (
          <div className="mt-1">
            {obj.children.map((child) => renderObjectiveCard(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <section
      aria-label="Goal and Stage Accountability Hierarchy"
      className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917]"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-3">
        <div className="min-w-[min(100%,300px)] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <GitBranch className="h-4 w-4 shrink-0 text-[#9a3412]" aria-hidden="true" />
            <h2 className="min-w-0 font-serif text-base font-semibold text-[#1c1917]">
              Objective Accountability Tree
            </h2>
            {!loading && (
              <span className="shrink-0 rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
                {flatObjectives.length}{" "}
                {flatObjectives.length === 1 ? "objective" : "objectives"}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[#57534e]">
            Goal &amp; stage cut-off targets with safety buffers, immutable
            versioning, and 6-Factor Fair Reviews.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openAddFormFor(primaryRoot)}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
          >
            <Plus className="h-3.5 w-3.5 shrink-0 text-[#9a3412]" aria-hidden="true" />
            + Add Sub-Objective
          </button>

          {onOpenPivot && (
            <button
              type="button"
              onClick={onOpenPivot}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Propose Dynamic Pivot
            </button>
          )}

          <button
            type="button"
            onClick={() => setManualRefreshCount((c) => c + 1)}
            disabled={loading}
            aria-label="Refresh objectives"
            className="inline-flex shrink-0 items-center justify-center rounded-lg border border-[#e5dfd5] bg-white p-1.5 text-[#57534e] transition-colors hover:text-[#1c1917] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Inline + Add Sub-Objective Quick Form */}
      {showAddForm && (
        <form
          onSubmit={(e) => void handleCreateSubObjective(e)}
          className="mt-3 rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="min-w-0 flex-1 text-xs font-semibold uppercase tracking-wide text-[#9a3412]">
              New Sub-Objective
              {addFormParentId
                ? ` under ${
                    flatObjectives.find((o) => o.id === addFormParentId)?.title ??
                    "Parent"
                  }`
                : ""}
            </h3>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="shrink-0 text-xs text-[#57534e] hover:text-[#1c1917]"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">Title *</span>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g., Clear Part A Reading Comprehension 20+/25"
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              />
            </label>

            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">Linked Stage</span>
              <select
                value={newStageId}
                onChange={(e) => setNewStageId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              >
                <option value="">General / Cross-Stage</option>
                {stageOptions.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.title}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block text-xs">
            <span className="font-medium text-[#1c1917]">Intent / Why</span>
            <input
              type="text"
              value={newIntent}
              onChange={(e) => setNewIntent(e.target.value)}
              placeholder="Optional accountability statement or gate rationale"
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
            />
          </label>

          <div className="grid gap-2.5 sm:grid-cols-5">
            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">Cut-Off</span>
              <input
                type="number"
                step="0.5"
                value={newCutoff}
                onChange={(e) => setNewCutoff(e.target.value)}
                placeholder="e.g. 52"
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              />
            </label>
            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">Buffer</span>
              <input
                type="number"
                step="0.5"
                value={newBuffer}
                onChange={(e) => setNewBuffer(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              />
            </label>
            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">Wkday (min)</span>
              <input
                type="number"
                min={5}
                max={1440}
                value={newWeekdayMin}
                onChange={(e) => setNewWeekdayMin(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              />
            </label>
            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">Wkend (min)</span>
              <input
                type="number"
                min={5}
                max={1440}
                value={newWeekendMin}
                onChange={(e) => setNewWeekendMin(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              />
            </label>
            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">Target Date</span>
              <input
                type="date"
                value={newTargetDate}
                onChange={(e) => setNewTargetDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              />
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#57534e] hover:text-[#1c1917]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingSubObj || !newTitle.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#0d5f59] disabled:opacity-50"
            >
              {creatingSubObj && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create Sub-Objective
            </button>
          </div>
        </form>
      )}

      {/* Hierarchy Tree */}
      <div className="mt-3 space-y-3">
        {loading && objectives.length === 0 ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border border-[#e5dfd5] bg-white py-8 text-xs text-[#57534e]">
            <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
            Loading accountability objectives…
          </div>
        ) : objectives.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#d6cfc4] bg-white px-4 py-6 text-center text-xs text-[#57534e]">
            No objectives seeded yet for this track.
          </div>
        ) : (
          objectives.map((root) => renderObjectiveCard(root, 0))
        )}
      </div>

      {/* History & 6-Factor Fair Review Modal */}
      <ModalDialog
        open={historyModalOpen}
        onClose={() => setHistoryModalOpen(false)}
        title={
          historyObjective
            ? `Version History & Fair Review — ${historyObjective.title}`
            : "Objective Version History"
        }
        subtitle="Immutable version snapshots and 6-Factor Fair Review audit log"
        maxWidthClass="max-w-2xl"
      >
        {historyLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#57534e]">
            <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
            Loading immutable versions and fair reviews…
          </div>
        ) : historyError ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
          >
            {historyError}
          </div>
        ) : historyData ? (
          <div className="space-y-5 text-[#1c1917]">
            {/* Versions Snapshot List */}
            <section className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                <h4 className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#9a3412]">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0">
                    Immutable Version Snapshots ({historyData.versions.length})
                  </span>
                </h4>
                {onOpenPivot && (
                  <button
                    type="button"
                    onClick={() => {
                      setHistoryModalOpen(false);
                      onOpenPivot();
                    }}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-semibold text-[#9a3412] hover:bg-[#fff7ed]"
                  >
                    <SlidersHorizontal className="h-3 w-3 shrink-0" />
                    Propose New Revision
                  </button>
                )}
              </div>

              <div className="space-y-2">
                {historyData.versions.map((ver) => {
                  const isActive =
                    ver.id === historyData.objective.active_version_id;
                  return (
                    <div
                      key={ver.id}
                      className={`rounded-lg border px-3 py-2.5 text-xs ${
                        isActive
                          ? "border-teal-300 bg-teal-50/40"
                          : "border-[#e5dfd5] bg-[#faf8f5]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                          <span className="shrink-0 rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 font-mono text-[11px] font-semibold">
                            v{ver.version_number}
                          </span>
                          {isActive && (
                            <span className="shrink-0 rounded-full bg-[#0f766e] px-2 py-0.5 text-[10px] font-semibold text-white">
                              Active
                            </span>
                          )}
                          <span className="font-mono text-[11px] text-[#57534e]">
                            {ver.start_date} → {ver.target_date}
                          </span>
                        </div>
                        <span className="shrink-0 whitespace-nowrap text-[11px] text-[#57534e]">
                          {ver.daily_minutes_weekday}m wkday ·{" "}
                          {ver.daily_minutes_weekend}m wkend
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Revisions + 6-Factor Fair Review Log */}
            <section className="space-y-2.5">
              <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#0f766e]">
                <History className="h-3.5 w-3.5" aria-hidden="true" />
                Revision Audit &amp; 6-Factor Fair Review (
                {historyData.revisions.length})
              </h4>

              {historyData.revisions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5] px-3 py-4 text-center text-xs text-[#57534e]">
                  No revisions logged yet — baseline v1 is currently active.
                </div>
              ) : (
                <div className="space-y-3">
                  {historyData.revisions.map((rev) => {
                    const factors = parseFairReviewFactors(
                      rev.fair_review_factors_json
                    );
                    const impact = parseImpactSummary(rev.impact_summary_json);

                    return (
                      <div
                        key={rev.id}
                        className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                            <span className="shrink-0 rounded border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[11px] font-semibold">
                              v{rev.from_version_number ?? "?"} → v
                              {rev.to_version_number ?? "?"}
                            </span>
                            <span className="shrink-0 rounded-full border border-orange-200 bg-[#fff7ed] px-2 py-0.5 text-[10px] font-semibold uppercase text-[#9a3412]">
                              {rev.revision_type}
                            </span>
                            <span className="shrink-0 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold uppercase text-[#0f766e]">
                              {rev.pivot_strategy}
                            </span>
                          </div>
                          <span className="shrink-0 whitespace-nowrap text-[11px] text-[#57534e]">
                            {rev.approved_at.slice(0, 10)}
                          </span>
                        </div>

                        <p className="text-xs font-medium text-[#1c1917]">
                          {rev.trigger_reason}
                        </p>

                        {(impact.cascadeCount !== undefined ||
                          impact.hoursReallocated !== undefined ||
                          impact.projectedMarginDelta !== undefined) && (
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#57534e]">
                            {typeof impact.cascadeCount === "number" && (
                              <span className="rounded bg-[#faf8f5] px-2 py-0.5">
                                Cascaded to {impact.cascadeCount} child{" "}
                                {impact.cascadeCount === 1
                                  ? "objective"
                                  : "objectives"}
                              </span>
                            )}
                            {typeof impact.hoursReallocated === "number" && (
                              <span className="rounded bg-[#faf8f5] px-2 py-0.5">
                                {impact.hoursReallocated}h reallocated
                              </span>
                            )}
                            {typeof impact.projectedMarginDelta === "number" && (
                              <span className="rounded bg-teal-50 px-2 py-0.5 text-[#0f766e]">
                                Margin{" "}
                                {impact.projectedMarginDelta >= 0 ? "+" : ""}
                                {impact.projectedMarginDelta}
                              </span>
                            )}
                          </div>
                        )}

                        <div className="border-t border-[#e5dfd5] pt-2">
                          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#57534e]">
                            6-Factor Fair Review Attribution
                          </p>
                          <div className="grid gap-1.5 sm:grid-cols-2">
                            {FAIR_REVIEW_FACTOR_META.map((meta) => {
                              const parsed = isFactorSelected(
                                factors[meta.key]
                              );
                              return (
                                <div
                                  key={meta.key}
                                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                                    parsed.selected
                                      ? "border-[#9a3412]/40 bg-[#fff7ed] text-[#1c1917]"
                                      : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]/75"
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-1.5 font-medium">
                                    <span className="min-w-0 flex-1">{meta.label}</span>
                                    <span
                                      className={`shrink-0 text-[10px] font-semibold ${
                                        parsed.selected
                                          ? "text-[#9a3412]"
                                          : "text-[#57534e]"
                                      }`}
                                    >
                                      {parsed.selected ? "Flagged" : "Clear"}
                                    </span>
                                  </div>
                                  {parsed.note && (
                                    <p className="mt-0.5 text-[10px] text-[#57534e]">
                                      {parsed.note}
                                    </p>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          {typeof factors.summary === "string" &&
                            factors.summary.trim() && (
                              <p className="mt-2 rounded bg-[#faf8f5] px-2.5 py-1.5 text-[11px] italic text-[#57534e]">
                                “{factors.summary}”
                              </p>
                            )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        ) : null}
      </ModalDialog>
    </section>
  );
}
