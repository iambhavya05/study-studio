"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderTree,
  GitBranch,
  GitCompare,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Target,
  TrendingUp,
  Upload,
  Zap,
} from "lucide-react";
import {
  MATURITY_LEVEL_LABELS,
  type MaturityLevel,
  type StageReadinessSummary,
  type SyllabusNodeEdge,
  type SyllabusNodeKind,
  type SyllabusNodeWithRelations,
  type SyllabusReadinessSummary,
} from "@/types/study-studio-v6-5";

export interface SyllabusGraphPayload {
  tree: SyllabusNodeWithRelations[];
  edges: SyllabusNodeEdge[];
  summary: SyllabusReadinessSummary;
}

export interface SyllabusSupplyGapTreeProps {
  trackId: string;
  stages?: Array<{ id: string; title: string }>;
  initialData?: SyllabusGraphPayload | null;
  initialExpanded?: boolean;
  sectionFilterStageId?: string | null;
  sectionFilterTitle?: string | null;
  onSelectNodeForStudy?: (node: SyllabusNodeWithRelations) => void;
  onStartTestOutNode?: (node: SyllabusNodeWithRelations) => void;
  onUploadForNode?: (node: SyllabusNodeWithRelations) => void;
  onInspectNodeProvenance?: (
    node: SyllabusNodeWithRelations,
    link?: SyllabusNodeWithRelations["links"][number]
  ) => void;
  refreshNonce?: number;
}

type FilterKey =
  | "all"
  | "supply_gaps"
  | "knowledge"
  | "skill"
  | "maturity_lt_3";

const MATURITY_LEVELS: MaturityLevel[] = [0, 1, 2, 3, 4];

const MATURITY_STYLES: Record<
  MaturityLevel,
  { badge: string; bar: string; activeBtn: string }
> = {
  0: {
    badge: "border-stone-200 bg-stone-100 text-stone-700",
    bar: "bg-stone-300",
    activeBtn: "border-stone-700 bg-stone-700 text-white",
  },
  1: {
    badge: "border-amber-200 bg-amber-50 text-amber-900",
    bar: "bg-amber-400",
    activeBtn: "border-amber-700 bg-amber-700 text-white",
  },
  2: {
    badge: "border-orange-200 bg-[#fff7ed] text-[#9a3412]",
    bar: "bg-[#c2410c]",
    activeBtn: "border-[#9a3412] bg-[#9a3412] text-white",
  },
  3: {
    badge: "border-teal-200 bg-teal-50 text-[#0f766e]",
    bar: "bg-teal-500",
    activeBtn: "border-[#0f766e] bg-[#0f766e] text-white",
  },
  4: {
    badge: "border-emerald-300 bg-emerald-50 text-emerald-900",
    bar: "bg-emerald-700",
    activeBtn: "border-emerald-800 bg-emerald-800 text-white",
  },
};

function flattenSyllabusTree(
  nodes: SyllabusNodeWithRelations[]
): SyllabusNodeWithRelations[] {
  const out: SyllabusNodeWithRelations[] = [];
  const walk = (list: SyllabusNodeWithRelations[]) => {
    for (const node of list) {
      out.push(node);
      if (node.children && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

function formatWeight(w: number): string {
  if (!Number.isFinite(w)) return "1";
  return Number.isInteger(w) ? String(w) : w.toFixed(1);
}

interface BranchStats {
  directChildren: number;
  leafCount: number;
  supplyGapCount: number;
  suppliedCount: number;
}

function computeBranchStats(node: SyllabusNodeWithRelations): BranchStats {
  const children = node.children ?? [];
  let leafCount = 0;
  let supplyGapCount = 0;
  let suppliedCount = 0;

  const walk = (items: SyllabusNodeWithRelations[]) => {
    for (const item of items) {
      if (item.children && item.children.length > 0) {
        walk(item.children);
      } else {
        leafCount += 1;
        if (item.source_count === 0) {
          supplyGapCount += 1;
        } else {
          suppliedCount += 1;
        }
      }
    }
  };
  walk(children);

  return {
    directChildren: children.length,
    leafCount,
    supplyGapCount,
    suppliedCount,
  };
}

function filterTreeBranch(
  nodes: SyllabusNodeWithRelations[],
  filter: FilterKey,
  query: string,
  sectionFilterStageId?: string | null,
  sectionFilterTitle?: string | null,
  inheritedSectionMatch = false,
  inheritedStageMatch = false
): SyllabusNodeWithRelations[] {
  const q = query.trim().toLowerCase();
  const stageFilter = sectionFilterStageId?.trim() || "";
  const sectionFilter = sectionFilterTitle?.trim().toLowerCase() || "";

  const matchesNodeSelf = (
    node: SyllabusNodeWithRelations,
    effectiveSectionMatch: boolean,
    effectiveStageMatch: boolean
  ): boolean => {
    if (!effectiveSectionMatch || !effectiveStageMatch) {
      return false;
    }
    const hasChildren = Boolean(node.children && node.children.length > 0);
    if (filter === "supply_gaps" && (hasChildren || node.source_count !== 0)) {
      return false;
    }
    if (filter === "knowledge" && node.node_kind !== "knowledge_topic") {
      return false;
    }
    if (filter === "skill" && node.node_kind !== "skill_competency") {
      return false;
    }
    if (filter === "maturity_lt_3" && node.maturity_level >= 3) {
      return false;
    }
    if (!q) return true;
    return (
      node.title.toLowerCase().includes(q) ||
      (node.description ?? "").toLowerCase().includes(q)
    );
  };

  const result: SyllabusNodeWithRelations[] = [];
  for (const node of nodes) {
    const nodeMatchesStageDirect =
      !stageFilter ||
      node.stage_targets.some((st) => st.stage_id === stageFilter);
    const effectiveStageMatch =
      nodeMatchesStageDirect ||
      (node.stage_targets.length === 0 && inheritedStageMatch);

    const nodeMatchesSectionDirect =
      !sectionFilter || node.title.toLowerCase().includes(sectionFilter);
    const effectiveSectionMatch =
      inheritedSectionMatch || nodeMatchesSectionDirect;

    const filteredChildren =
      node.children && node.children.length > 0
        ? filterTreeBranch(
            node.children,
            filter,
            query,
            sectionFilterStageId,
            sectionFilterTitle,
            effectiveSectionMatch,
            nodeMatchesStageDirect || inheritedStageMatch
          )
        : [];
    const selfMatched = matchesNodeSelf(
      node,
      effectiveSectionMatch,
      effectiveStageMatch
    );
    if (selfMatched || filteredChildren.length > 0) {
      result.push({
        ...node,
        children: filteredChildren,
      });
    }
  }
  return result;
}

export function SyllabusSupplyGapTree({
  trackId,
  stages = [],
  initialData = null,
  initialExpanded = false,
  sectionFilterStageId = null,
  sectionFilterTitle = null,
  onSelectNodeForStudy,
  onStartTestOutNode,
  onUploadForNode,
  onInspectNodeProvenance,
  refreshNonce,
}: SyllabusSupplyGapTreeProps) {
  const [graph, setGraph] = useState<SyllabusGraphPayload | null>(
    initialData ?? null
  );
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null);

  const [activeFilter, setActiveFilter] = useState<FilterKey>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedById, setExpandedById] = useState<Record<string, boolean>>({});
  const [collapsedInFilter, setCollapsedInFilter] = useState<
    Record<string, boolean>
  >({});

  // Add Node inline form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newKind, setNewKind] = useState<SyllabusNodeKind>("knowledge_topic");
  const [newParentId, setNewParentId] = useState("");
  const [newWeight, setNewWeight] = useState("1");
  const [newPrereqId, setNewPrereqId] = useState("");
  const [creatingNode, setCreatingNode] = useState(false);

  const prevTrackIdRef = useRef<string>(trackId);
  const prevNonceRef = useRef<number | undefined>(refreshNonce);
  const prevInitialDataRef = useRef<SyllabusGraphPayload | null | undefined>(
    initialData
  );

  const loadSyllabusGraph = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(
          `/api/tracks/${encodeURIComponent(trackId)}/syllabus`,
          { cache: "no-store", signal }
        );
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            payload?.error || `Failed to load syllabus (${res.status})`
          );
        }
        const data = (await res.json()) as SyllabusGraphPayload;
        setGraph(data);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Could not load syllabus graph."
        );
      } finally {
        setLoading(false);
      }
    },
    [trackId]
  );

  useEffect(() => {
    const trackChanged = prevTrackIdRef.current !== trackId;
    const nonceChanged = prevNonceRef.current !== refreshNonce;
    const initialDataChanged = prevInitialDataRef.current !== initialData;
    prevTrackIdRef.current = trackId;
    prevNonceRef.current = refreshNonce;
    prevInitialDataRef.current = initialData;

    if (
      initialData &&
      initialData.summary?.trackId === trackId &&
      !nonceChanged &&
      (initialDataChanged || !trackChanged)
    ) {
      if (initialDataChanged || trackChanged) {
        setGraph(initialData);
        setLoading(false);
        setErrorMsg(null);
      }
      return;
    }

    if (!initialData || nonceChanged || trackChanged) {
      const controller = new AbortController();
      void loadSyllabusGraph(controller.signal);
      return () => controller.abort();
    }
  }, [trackId, refreshNonce, initialData, loadSyllabusGraph]);

  const flatNodes = useMemo(
    () => (graph ? flattenSyllabusTree(graph.tree) : []),
    [graph]
  );

  const isFilterActive =
    activeFilter !== "all" ||
    searchQuery.trim().length > 0 ||
    Boolean(sectionFilterStageId && sectionFilterStageId.trim()) ||
    Boolean(sectionFilterTitle && sectionFilterTitle.trim());

  const filteredTree = useMemo(() => {
    if (!graph) return [];
    return filterTreeBranch(
      graph.tree,
      activeFilter,
      searchQuery,
      sectionFilterStageId,
      sectionFilterTitle
    );
  }, [graph, activeFilter, searchQuery, sectionFilterStageId, sectionFilterTitle]);

  const parentNodesInView = useMemo(
    () =>
      flattenSyllabusTree(filteredTree).filter(
        (n) => n.children && n.children.length > 0
      ),
    [filteredTree]
  );

  const stageDisplayOrder = useMemo(() => {
    const summaryStages = graph?.summary.perStageReadiness ?? [];
    if (summaryStages.length > 0) {
      return summaryStages;
    }
    return stages.map(
      (s): StageReadinessSummary => ({
        stageId: s.id,
        stageTitle: s.title,
        stageKind: "objective",
        targetCount: 0,
        readyCount: 0,
        readinessPercent: 0,
        avgMaturity: 0,
      })
    );
  }, [graph, stages]);

  const stageMetaById = useMemo(() => {
    const map = new Map<string, { index: number; title: string }>();
    stageDisplayOrder.forEach((st, idx) => {
      map.set(st.stageId, { index: idx, title: st.stageTitle });
    });
    stages.forEach((st, idx) => {
      if (!map.has(st.id)) {
        map.set(st.id, { index: idx, title: st.title });
      }
    });
    return map;
  }, [stageDisplayOrder, stages]);

  const filterCounts = useMemo(() => {
    const leaves = flatNodes.filter((n) => !n.children || n.children.length === 0);
    return {
      all: flatNodes.length,
      supplyGaps:
        graph?.summary.supplyGapCount ??
        leaves.filter((n) => n.source_count === 0).length,
      knowledge: flatNodes.filter((n) => n.node_kind === "knowledge_topic")
        .length,
      skill: flatNodes.filter((n) => n.node_kind === "skill_competency").length,
      maturityLt3: flatNodes.filter((n) => n.maturity_level < 3).length,
    };
  }, [flatNodes, graph]);

  async function handlePatchNode(
    nodeId: string,
    payload: {
      maturity_level?: MaturityLevel;
      stageTarget?: { stageId: string; stage_maturity_level: MaturityLevel };
    }
  ) {
    setBusyNodeId(nodeId);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/syllabus`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nodeId, ...payload }),
        }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(errBody?.error || `Update failed (${res.status})`);
      }
      const next = (await res.json()) as SyllabusGraphPayload;
      setGraph({
        tree: next.tree,
        edges: next.edges,
        summary: next.summary,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update syllabus node."
      );
    } finally {
      setBusyNodeId(null);
    }
  }

  async function handleAddNodeSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) return;

    setCreatingNode(true);
    setErrorMsg(null);
    try {
      const parsedWeight = Number(newWeight);
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/syllabus`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "node",
            title: trimmed,
            node_kind: newKind,
            parent_id: newParentId || null,
            weight:
              Number.isFinite(parsedWeight) && parsedWeight >= 0
                ? parsedWeight
                : 1,
          }),
        }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          errBody?.error || `Failed to create node (${res.status})`
        );
      }
      let nextData = (await res.json()) as SyllabusGraphPayload & {
        createdId?: string;
      };

      if (newPrereqId && nextData.createdId && newPrereqId !== nextData.createdId) {
        const edgeRes = await fetch(
          `/api/tracks/${encodeURIComponent(trackId)}/syllabus`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: "edge",
              from_node_id: newPrereqId,
              to_node_id: nextData.createdId,
              relation_type: "prerequisite",
            }),
          }
        );
        if (edgeRes.ok) {
          nextData = (await edgeRes.json()) as SyllabusGraphPayload & {
            createdId?: string;
          };
        }
      }

      setGraph({
        tree: nextData.tree,
        edges: nextData.edges,
        summary: nextData.summary,
      });
      setNewTitle("");
      setNewParentId("");
      setNewPrereqId("");
      setNewWeight("1");
      setShowAddForm(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not create syllabus node."
      );
    } finally {
      setCreatingNode(false);
    }
  }

  const isNodeExpanded = useCallback(
    (nodeId: string): boolean => {
      if (isFilterActive) {
        return collapsedInFilter[nodeId] === undefined
          ? true
          : !collapsedInFilter[nodeId];
      }
      if (expandedById[nodeId] !== undefined) {
        return expandedById[nodeId];
      }
      return Boolean(initialExpanded);
    },
    [collapsedInFilter, expandedById, initialExpanded, isFilterActive]
  );

  const expandedParentCount = useMemo(
    () => parentNodesInView.filter((n) => isNodeExpanded(n.id)).length,
    [isNodeExpanded, parentNodesInView]
  );
  const allParentsExpanded =
    parentNodesInView.length > 0 &&
    expandedParentCount === parentNodesInView.length;
  const allParentsCollapsed =
    parentNodesInView.length === 0 || expandedParentCount === 0;

  function toggleCollapse(nodeId: string) {
    const currentlyExpanded = isNodeExpanded(nodeId);
    if (isFilterActive) {
      setCollapsedInFilter((prev) => ({
        ...prev,
        [nodeId]: currentlyExpanded,
      }));
      return;
    }
    setExpandedById((prev) => ({
      ...prev,
      [nodeId]: !currentlyExpanded,
    }));
  }

  function setAllCollapsed(collapsed: boolean) {
    if (isFilterActive) {
      if (!collapsed) {
        setCollapsedInFilter({});
        return;
      }
      const next: Record<string, boolean> = {};
      for (const n of parentNodesInView) {
        next[n.id] = true;
      }
      setCollapsedInFilter(next);
      return;
    }
    if (collapsed) {
      if (!initialExpanded) {
        setExpandedById({});
        return;
      }
      const next: Record<string, boolean> = {};
      for (const n of flatNodes) {
        if (n.children && n.children.length > 0) {
          next[n.id] = false;
        }
      }
      setExpandedById(next);
      return;
    }
    const next: Record<string, boolean> = {};
    for (const n of flatNodes) {
      if (n.children && n.children.length > 0) {
        next[n.id] = true;
      }
    }
    setExpandedById(next);
  }

  function renderNodeBranch(
    node: SyllabusNodeWithRelations,
    depth = 0
  ): React.ReactNode {
    const children = node.children ?? [];
    const hasChildren = children.length > 0;
    const isExpanded = hasChildren ? isNodeExpanded(node.id) : true;
    const isCollapsed = hasChildren && !isExpanded;
    const isBusy = busyNodeId === node.id;
    const maturityMeta = MATURITY_LEVEL_LABELS[node.maturity_level];
    const maturityStyle = MATURITY_STYLES[node.maturity_level];
    const conflictCount = node.links.filter((l) => l.conflict_flag === 1).length;
    const isSupplyGap = !hasChildren && node.source_count === 0;
    const branchStats = hasChildren ? computeBranchStats(node) : null;

    return (
      <div
        key={node.id}
        className="space-y-2"
        style={
          depth > 0
            ? { marginInlineStart: `${Math.min(depth, 4) * 18}px` }
            : undefined
        }
      >
        <div
          className={`rounded-xl border transition-colors ${
            isSupplyGap
              ? "border-amber-300/80 bg-[#fffdf9] hover:border-amber-400"
              : "border-[#e5dfd5] bg-white hover:border-[#d6cbbd]"
          }`}
        >
          <div className={hasChildren && isCollapsed ? "p-3 space-y-2" : "p-3.5 space-y-2.5"}>
            {/* Top row: collapse toggle + node kind/title/weight + actions */}
            <div className="flex flex-wrap items-start justify-between gap-2.5">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                {hasChildren ? (
                  <button
                    type="button"
                    onClick={() => toggleCollapse(node.id)}
                    aria-expanded={isExpanded}
                    aria-label={
                      isCollapsed ? "Expand child topics" : "Collapse child topics"
                    }
                    className="mt-0.5 shrink-0 rounded-md border border-[#e5dfd5] bg-[#faf8f5] p-1 text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                ) : (
                  <span
                    className={`mt-2 h-2 w-2 shrink-0 rounded-full ${
                      isSupplyGap ? "bg-amber-500" : "bg-[#0f766e]"
                    }`}
                    aria-hidden="true"
                  />
                )}

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        node.node_kind === "skill_competency"
                          ? "border-orange-200 bg-[#fff7ed] text-[#9a3412]"
                          : "border-stone-200 bg-[#f3efe9] text-[#57534e]"
                      }`}
                    >
                      {node.node_kind === "skill_competency" ? (
                        <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                      ) : (
                        <BookOpen className="h-2.5 w-2.5" aria-hidden="true" />
                      )}
                      {node.node_kind === "skill_competency"
                        ? "Skill"
                        : "Knowledge"}
                    </span>

                    <h3 className="text-sm font-semibold text-[#1c1917] leading-snug">
                      {hasChildren ? (
                        <button
                          type="button"
                          onClick={() => toggleCollapse(node.id)}
                          className="text-left transition-colors hover:text-[#9a3412]"
                        >
                          {node.title}
                        </button>
                      ) : (
                        node.title
                      )}
                    </h3>

                    <span className="inline-flex items-center gap-0.5 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#57534e]">
                      <Target className="h-2.5 w-2.5 text-[#9a3412]" aria-hidden="true" />
                      wt {formatWeight(node.weight)}
                    </span>

                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${maturityStyle.badge}`}
                      title={maturityMeta.description}
                    >
                      {maturityMeta.code} · {maturityMeta.shortLabel}
                    </span>

                    {branchStats && (
                      <>
                        <span className="inline-flex items-center rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                          {branchStats.leafCount} topic
                          {branchStats.leafCount === 1 ? "" : "s"}
                        </span>
                        {branchStats.supplyGapCount > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                            {branchStats.supplyGapCount} gap
                            {branchStats.supplyGapCount === 1 ? "" : "s"} ·{" "}
                            {branchStats.suppliedCount}/{branchStats.leafCount} supplied
                          </span>
                        ) : branchStats.leafCount > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50/80 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                            <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
                            {branchStats.suppliedCount}/{branchStats.leafCount} supplied
                          </span>
                        ) : null}
                      </>
                    )}
                  </div>

                  {node.description && (!hasChildren || !isCollapsed) && (
                    <p className="text-xs text-[#57534e] leading-relaxed">
                      {node.description}
                    </p>
                  )}
                </div>
              </div>

              {/* Action buttons: Expand/Collapse indicator, Study, Test Out, Quick Maturity Increment */}
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {hasChildren && (
                  <button
                    type="button"
                    onClick={() => toggleCollapse(node.id)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      isCollapsed
                        ? "border-[#d6cbbd] bg-[#faf8f5] text-[#1c1917] hover:border-[#9a3412]/40 hover:bg-[#f3efe9]"
                        : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5] hover:text-[#1c1917]"
                    }`}
                  >
                    {isCollapsed ? (
                      <>
                        <ChevronRight className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                        Expand Topics ({children.length})
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3 w-3" aria-hidden="true" />
                        Collapse ({children.length})
                      </>
                    )}
                  </button>
                )}

                {!hasChildren && node.maturity_level < 4 && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void handlePatchNode(node.id, {
                        maturity_level: (node.maturity_level + 1) as MaturityLevel,
                      })
                    }
                    title={`Advance maturity to M${node.maturity_level + 1}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2 py-1 text-[11px] font-semibold text-[#0f766e] hover:bg-teal-100 disabled:opacity-50"
                  >
                    {isBusy ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <TrendingUp className="h-3 w-3" />
                    )}
                    +M{node.maturity_level + 1}
                  </button>
                )}

                {onSelectNodeForStudy && (
                  <button
                    type="button"
                    onClick={() => onSelectNodeForStudy(node)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-semibold text-[#1c1917] hover:border-[#9a3412]/40 hover:bg-[#f3efe9]"
                  >
                    <BookOpen className="h-3 w-3 text-[#57534e]" />
                    Study
                  </button>
                )}

                {onStartTestOutNode && (
                  <button
                    type="button"
                    onClick={() => onStartTestOutNode(node)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#9a3412]/30 bg-[#9a3412] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#7c2d12]"
                  >
                    <Zap className="h-3 w-3" />
                    Test Out
                  </button>
                )}
              </div>
            </div>

            {/* Second row: Supply Badge + 0-4 Maturity Ladder + Per-Stage Pills (hidden on collapsed parents for compactness) */}
            {(!hasChildren || !isCollapsed) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#f3efe9] pt-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {/* Source count / Supply Gap badge */}
                  {!hasChildren && node.source_count === 0 ? (
                    <div className="inline-flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-[#9a3412]">
                        <AlertTriangle className="h-3 w-3 text-rose-600" aria-hidden="true" />
                        0 sources · Supply Gap
                      </span>
                      {onUploadForNode && (
                        <button
                          type="button"
                          onClick={() => onUploadForNode(node)}
                          className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-[#9a3412] hover:bg-[#fff7ed]"
                        >
                          <Upload className="h-2.5 w-2.5" aria-hidden="true" />+
                          Upload Material
                        </button>
                      )}
                    </div>
                  ) : (
                    (node.source_count > 0 || node.links.length > 0) && (
                      <div className="inline-flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50/80 px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          {node.source_count}{" "}
                          {hasChildren ? "direct source" : "source"}
                          {node.source_count === 1 ? "" : "s"}
                        </span>
                        {onInspectNodeProvenance && node.links.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              onInspectNodeProvenance(
                                node,
                                node.links.find(
                                  (l) =>
                                    l.link_type === "chunk" ||
                                    l.link_type === "video_segment"
                                ) ?? node.links[0]
                              )
                            }
                            title="Compare Layer 1 immutable raw extract vs Layer 2 cleaned text"
                            className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#1c1917] hover:border-teal-300 hover:bg-teal-50/60"
                          >
                            <GitCompare
                              className="h-2.5 w-2.5 text-[#0f766e]"
                              aria-hidden="true"
                            />
                            Raw Diff
                          </button>
                        )}
                      </div>
                    )
                  )}

                  {conflictCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                      <AlertTriangle className="h-2.5 w-2.5" />
                      {conflictCount} conflict{conflictCount > 1 ? "s" : ""}
                    </span>
                  )}

                  {/* Per-Stage Isolated Verification Pills */}
                  {node.stage_targets.map((st) => {
                    const meta = stageMetaById.get(st.stage_id);
                    const stageNum = meta ? meta.index + 1 : 1;
                    const stageName = (
                      st.stage_title ||
                      meta?.title ||
                      `Stage ${stageNum}`
                    )
                      .split(/[\s(]+/)[0]
                      .slice(0, 12);
                    const stM = st.stage_maturity_level;
                    const pillTone =
                      stM >= 3
                        ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                        : stM >= 1
                          ? "border-amber-200 bg-amber-50 text-amber-900"
                          : "border-stone-200 bg-[#faf8f5] text-[#57534e]";

                    return (
                      <label
                        key={st.id}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${pillTone}`}
                      >
                        <span>
                          S{stageNum} {stageName}:
                        </span>
                        <select
                          aria-label={`S${stageNum} ${st.stage_title ?? stageName} maturity for ${node.title}`}
                          value={stM}
                          disabled={isBusy}
                          onChange={(e) => {
                            const nextVal = Number(e.target.value) as MaturityLevel;
                            void handlePatchNode(node.id, {
                              stageTarget: {
                                stageId: st.stage_id,
                                stage_maturity_level: nextVal,
                              },
                            });
                          }}
                          className="bg-transparent font-mono font-bold focus:outline-none cursor-pointer"
                        >
                          {MATURITY_LEVELS.map((lvl) => (
                            <option key={lvl} value={lvl}>
                              {MATURITY_LEVEL_LABELS[lvl].code}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>

                {/* 0–4 Maturity Ladder Selector */}
                <div className="flex items-center gap-1">
                  {hasChildren ? (
                    <span
                      className="text-[10px] font-medium text-[#57534e]"
                      title="Parent node maturity is weighted-averaged automatically from child topics."
                    >
                      Auto-rollup
                    </span>
                  ) : (
                    <div
                      role="group"
                      aria-label={`Maturity level for ${node.title}`}
                      className="inline-flex items-center rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5"
                    >
                      {MATURITY_LEVELS.map((lvl) => {
                        const active = node.maturity_level === lvl;
                        const lbl = MATURITY_LEVEL_LABELS[lvl];
                        return (
                          <button
                            key={lvl}
                            type="button"
                            disabled={isBusy}
                            aria-pressed={active}
                            title={`${lbl.code} ${lbl.label}: ${lbl.description}`}
                            onClick={() =>
                              void handlePatchNode(node.id, {
                                maturity_level: lvl,
                              })
                            }
                            className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                              active
                                ? MATURITY_STYLES[lvl].activeBtn
                                : "text-[#57534e] hover:bg-white hover:text-[#1c1917]"
                            }`}
                          >
                            {lbl.code}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Prerequisite Blocker Chip */}
            {node.blocked_by.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-[#9a3412]">
                <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="font-semibold">Prerequisite M &lt; 2:</span>
                <span>
                  {node.blocked_by
                    .map((b) => `${b.title} (M${b.maturity_level})`)
                    .join(", ")}
                </span>
              </div>
            )}
          </div>
        </div>

        {hasChildren && isExpanded && (
          <div className="space-y-2 border-s border-[#e5dfd5] ps-2.5">
            {children.map((child) => renderNodeBranch(child, depth + 1))}
          </div>
        )}
      </div>
    );
  }

  const summary = graph?.summary;

  return (
    <section
      aria-label="Syllabus Competency Graph and Material Supply Gaps"
      className="space-y-4 rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] p-4 sm:p-5 text-[#1c1917]"
    >
      {/* KPI Header Strip */}
      <div className="space-y-3 rounded-xl border border-[#e5dfd5] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#9a3412]">
              Unified Syllabus &amp; Supply Readiness
            </span>
            <h2 className="font-serif text-lg font-semibold text-[#1c1917]">
              Competency Graph &amp; Material Supply Gaps
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#9a3412]/30 bg-[#fff7ed] px-2.5 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-[#ffedd5]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Node
            </button>

            <button
              type="button"
              onClick={() => void loadSyllabusGraph()}
              disabled={loading}
              aria-label="Refresh syllabus graph"
              className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs font-medium text-[#57534e] hover:text-[#1c1917]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
          </div>
        </div>

        {/* 3 Core KPI Cards */}
        <div className="grid gap-3 sm:grid-cols-3">
          {/* Supply Coverage */}
          <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
              <span>Supply Coverage</span>
              <span className="font-mono text-[#0f766e]">
                {summary?.supplyCoveragePercent ?? 0}%
              </span>
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-[#1c1917]">
              {summary?.suppliedNodes ?? 0} / {summary?.leafNodes ?? 0}{" "}
              <span className="text-xs font-normal text-[#57534e]">
                nodes supplied
              </span>
            </div>
            <div
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]"
              role="progressbar"
              aria-valuenow={summary?.supplyCoveragePercent ?? 0}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Supply coverage percentage"
            >
              <div
                className="h-full rounded-full bg-[#0f766e] transition-all duration-300"
                style={{
                  width: `${Math.min(100, summary?.supplyCoveragePercent ?? 0)}%`,
                }}
              />
            </div>
          </div>

          {/* Supply Gaps */}
          <button
            type="button"
            onClick={() => {
              setActiveFilter((prev) =>
                prev === "supply_gaps" ? "all" : "supply_gaps"
              );
              setCollapsedInFilter({});
            }}
            className={`rounded-xl border p-3 text-left transition-colors ${
              (summary?.supplyGapCount ?? 0) > 0
                ? "border-amber-200 bg-amber-50/70 hover:border-amber-300"
                : "border-teal-200 bg-teal-50/60 hover:border-teal-300"
            }`}
          >
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
              <span>Supply Gaps (0 Sources)</span>
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-[#1c1917]">
              {summary?.supplyGapCount ?? 0}{" "}
              <span className="text-xs font-normal text-[#57534e]">
                unlinked leaf topics
              </span>
            </div>
            <p className="mt-1 text-[11px] text-[#57534e]">
              {(summary?.supplyGapCount ?? 0) > 0
                ? "Click to isolate unlinked syllabus gaps"
                : "Every leaf topic has at least 1 linked source"}
            </p>
          </button>

          {/* Weighted Maturity % */}
          <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
              <span>Weighted Maturity</span>
              <span className="font-mono text-[#9a3412]">
                {summary?.weightedMaturityPercent ?? 0}%
              </span>
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-[#1c1917]">
              {summary?.weightedMaturityPercent ?? 0}%{" "}
              <span className="text-xs font-normal text-[#57534e]">
                0–4 exam ladder
              </span>
            </div>
            {/* 0..4 Distribution Stacked Bar */}
            <div
              className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-[#e5dfd5]"
              title="Maturity distribution M0 to M4"
            >
              {summary &&
                MATURITY_LEVELS.map((lvl) => {
                  const pct = summary.maturityDistribution[lvl]?.percent ?? 0;
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={lvl}
                      className={MATURITY_STYLES[lvl].bar}
                      style={{ width: `${pct}%` }}
                      title={`${MATURITY_LEVEL_LABELS[lvl].code}: ${pct}%`}
                    />
                  );
                })}
            </div>
          </div>
        </div>

        {/* Stage Isolation Pills */}
        {stageDisplayOrder.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#57534e]">
              <Layers className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              Stage Isolation:
            </span>
            {stageDisplayOrder.map((st, idx) => (
              <span
                key={st.stageId}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                  st.readinessPercent >= 75
                    ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                    : st.readinessPercent > 0
                      ? "border-amber-200 bg-amber-50 text-amber-900"
                      : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                }`}
              >
                <span>
                  S{idx + 1} {st.stageTitle}:
                </span>
                <span className="font-mono">
                  {st.readinessPercent}% ({st.readyCount}/{st.targetCount} · avg M
                  {st.avgMaturity.toFixed(1)})
                </span>
              </span>
            ))}
          </div>
        )}

        {summary && summary.prerequisiteBlockers.length > 0 && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-[#9a3412]">
            <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              <strong>{summary.prerequisiteBlockers.length}</strong>{" "}
              prerequisite link{summary.prerequisiteBlockers.length > 1 ? "s" : ""}{" "}
              need M2+ before downstream topics unlock cleanly.
            </span>
          </div>
        )}
      </div>

      {/* Add Custom Node Form */}
      {showAddForm && (
        <form
          onSubmit={(e) => void handleAddNodeSubmit(e)}
          className="rounded-xl border border-[#d6cbbd] bg-white p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
              Add Custom Syllabus Node
            </h3>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="text-xs text-[#57534e] hover:text-[#1c1917]"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={`add-node-title-${trackId}`}
                className="block text-[11px] font-semibold text-[#57534e] mb-1"
              >
                Node Title
              </label>
              <input
                id={`add-node-title-${trackId}`}
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. Article 21 Jurisprudence or IRAC Application"
                className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor={`add-node-kind-${trackId}`}
                  className="block text-[11px] font-semibold text-[#57534e] mb-1"
                >
                  Kind
                </label>
                <select
                  id={`add-node-kind-${trackId}`}
                  value={newKind}
                  onChange={(e) =>
                    setNewKind(e.target.value as SyllabusNodeKind)
                  }
                  className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                >
                  <option value="knowledge_topic">Knowledge Topic</option>
                  <option value="skill_competency">Skill Drill</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor={`add-node-weight-${trackId}`}
                  className="block text-[11px] font-semibold text-[#57534e] mb-1"
                >
                  Weight
                </label>
                <input
                  id={`add-node-weight-${trackId}`}
                  type="number"
                  min={0}
                  step="0.5"
                  value={newWeight}
                  onChange={(e) => setNewWeight(e.target.value)}
                  className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor={`add-node-parent-${trackId}`}
                className="block text-[11px] font-semibold text-[#57534e] mb-1"
              >
                Parent Group (optional)
              </label>
              <select
                id={`add-node-parent-${trackId}`}
                value={newParentId}
                onChange={(e) => setNewParentId(e.target.value)}
                className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              >
                <option value="">Root (top-level)</option>
                {flatNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor={`add-node-prereq-${trackId}`}
                className="block text-[11px] font-semibold text-[#57534e] mb-1"
              >
                Prerequisite Node (optional)
              </label>
              <select
                id={`add-node-prereq-${trackId}`}
                value={newPrereqId}
                onChange={(e) => setNewPrereqId(e.target.value)}
                className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
              >
                <option value="">None</option>
                {flatNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creatingNode || !newTitle.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {creatingNode && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create Node
            </button>
          </div>
        </form>
      )}

      {/* Search Box + Filter Pills */}
      <div className="space-y-2.5 rounded-xl border border-[#e5dfd5] bg-white p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#57534e]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCollapsedInFilter({});
              }}
              placeholder="Search syllabus topics or competencies..."
              aria-label="Search syllabus nodes"
              className="w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] py-1.5 pl-8 pr-2.5 text-xs text-[#1c1917] placeholder:text-[#57534e]/70 focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div
            role="group"
            aria-label="Tree expansion controls"
            className="inline-flex items-center rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-[11px]"
          >
            <button
              type="button"
              aria-pressed={allParentsExpanded}
              onClick={() => setAllCollapsed(false)}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                allParentsExpanded
                  ? "bg-[#1c1917] text-white"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <ChevronDown className="h-3 w-3" aria-hidden="true" />
              Expand All
            </button>
            <button
              type="button"
              aria-pressed={allParentsCollapsed}
              onClick={() => setAllCollapsed(true)}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                allParentsCollapsed
                  ? "bg-[#1c1917] text-white"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <ChevronRight className="h-3 w-3" aria-hidden="true" />
              Collapse All
            </button>
          </div>
        </div>

        {(sectionFilterStageId || sectionFilterTitle) && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#57534e]">
            <span>Scoped view:</span>
            {sectionFilterStageId && (
              <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-medium text-[#1c1917]">
                Stage: {stageMetaById.get(sectionFilterStageId)?.title ?? sectionFilterStageId}
              </span>
            )}
            {sectionFilterTitle && (
              <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-medium text-[#1c1917]">
                Section: {sectionFilterTitle}
              </span>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: "all", label: `All (${filterCounts.all})` },
              {
                id: "supply_gaps",
                label: `Supply Gaps (0 Sources) · ${filterCounts.supplyGaps}`,
              },
              {
                id: "knowledge",
                label: `Knowledge Topics (${filterCounts.knowledge})`,
              },
              {
                id: "skill",
                label: `Skill Drills (${filterCounts.skill})`,
              },
              {
                id: "maturity_lt_3",
                label: `Maturity < 3 (${filterCounts.maturityLt3})`,
              },
            ] as Array<{ id: FilterKey; label: string }>
          ).map((pill) => {
            const active = activeFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setActiveFilter(pill.id);
                  setCollapsedInFilter({});
                }}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  active
                    ? "border-[#1c1917] bg-[#1c1917] text-white"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-700" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Collapsible Hierarchical Tree */}
      {loading && !graph ? (
        <div className="flex items-center justify-center rounded-xl border border-[#e5dfd5] bg-white py-12 text-xs text-[#57534e]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#9a3412]" />
          Loading syllabus competency graph...
        </div>
      ) : filteredTree.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#e5dfd5] bg-white p-8 text-center text-xs text-[#57534e]">
          <FolderTree className="mx-auto mb-2 h-5 w-5 text-[#57534e]/60" />
          {flatNodes.length === 0
            ? "No syllabus nodes hydrated on this track yet. Add a custom node or hydrate an exam catalog blueprint."
            : "No syllabus nodes match the active filter or search query."}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredTree.map((root) => renderNodeBranch(root, 0))}
        </div>
      )}
    </section>
  );
}
