"use client";

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  AlertTriangle,
  Award,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderTree,
  GitBranch,
  Layers,
  Search,
  Settings2,
  Sparkles,
  Target,
  Zap,
} from "lucide-react";
import type {
  ExamConfig,
  ExamProfile,
  FSRSNodeState,
  LearningNode,
  NodeEdge,
} from "@/lib/exam/types";
import {
  MATURITY_LEVEL_LABELS,
  type MaturityLevel,
  type SyllabusNodeWithRelations,
} from "@/types/study-studio-v6-5";

export interface ExamSidebarProps {
  profile: ExamProfile | null;
  nodes: LearningNode[];
  edges?: NodeEdge[];
  activeNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  onStartTestOut: (node: LearningNode) => void;
  timeByNode?: Record<string, number>;
  sourcesSlot?: ReactNode;
  onOpenBlueprintSetup?: () => void;
  trackId?: string | null;
  syllabusNodes?: SyllabusNodeWithRelations[];
}

type SidebarTab = "competencies" | "syllabus" | "sources";
type StateFilter = "all" | FSRSNodeState;

const FSRS_META: Record<
  FSRSNodeState,
  {
    label: string;
    dotClass: string;
    pillClass: string;
  }
> = {
  untested: {
    label: "Untested",
    dotClass: "bg-stone-400 border border-stone-500/40",
    pillClass: "border-stone-200 bg-stone-100 text-stone-700",
  },
  shaky: {
    label: "Shaky",
    dotClass: "bg-rose-500 ring-2 ring-amber-300/60",
    pillClass: "border-rose-200 bg-rose-50 text-rose-800",
  },
  exam_ready: {
    label: "Exam-Ready",
    dotClass: "bg-[#0f766e]",
    pillClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  review_due: {
    label: "Review Due",
    dotClass: "animate-pulse bg-amber-500 ring-2 ring-indigo-500/70",
    pillClass: "border-indigo-200 bg-indigo-50 text-indigo-800",
  },
};

function resolveExamConfig(profile: ExamProfile | null): ExamConfig | null {
  if (!profile) return null;
  if (profile.config) return profile.config;
  if (!profile.config_json) return null;
  try {
    return JSON.parse(profile.config_json) as ExamConfig;
  } catch {
    return null;
  }
}

function getCountdownInfo(dateStr: string | null | undefined): {
  label: string;
  urgent: boolean;
} {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    return { label: "Date TBD", urgent: false };
  }
  const target = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  const now = new Date();
  const todayUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  const diffDays = Math.round((target.getTime() - todayUtc) / 86_400_000);
  if (diffDays === 0) return { label: "Exam Today", urgent: true };
  if (diffDays > 0) {
    return { label: `${diffDays}d left`, urgent: diffDays <= 14 };
  }
  return { label: `${Math.abs(diffDays)}d ago`, urgent: false };
}

function formatNodeMinutes(seconds: number | undefined): string | null {
  if (!seconds || seconds <= 0) return null;
  if (seconds < 60) return "<1m";
  const mins = Math.round(seconds / 60);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${mins}m`;
}

function getNodeState(node: LearningNode): FSRSNodeState {
  return node.mastery?.state ?? "untested";
}

const emptySubscribe = () => () => {};

export function ExamSidebar({
  profile,
  nodes,
  edges = [],
  activeNodeId,
  onSelectNode,
  onStartTestOut,
  timeByNode,
  sourcesSlot,
  onOpenBlueprintSetup,
  trackId = null,
  syllabusNodes,
}: ExamSidebarProps) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const [activeTab, setActiveTab] = useState<SidebarTab>("competencies");
  const [searchQuery, setSearchQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [collapsedSections, setCollapsedSections] = useState<
    Record<string, boolean>
  >({});
  const [collapsedNodes, setCollapsedNodes] = useState<Record<string, boolean>>(
    {}
  );
  const [fetchedSyllabusNodes, setFetchedSyllabusNodes] = useState<
    SyllabusNodeWithRelations[]
  >([]);

  useEffect(() => {
    if (syllabusNodes || !trackId) {
      return;
    }
    const controller = new AbortController();
    fetch(`/api/tracks/${encodeURIComponent(trackId)}/syllabus`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { flatNodes?: SyllabusNodeWithRelations[] } | null) => {
        if (Array.isArray(data?.flatNodes)) {
          setFetchedSyllabusNodes(data.flatNodes);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [syllabusNodes, trackId]);

  const resolvedSyllabusNodes = useMemo(
    () => (syllabusNodes && syllabusNodes.length > 0 ? syllabusNodes : fetchedSyllabusNodes),
    [syllabusNodes, fetchedSyllabusNodes]
  );

  const syllabusLookup = useMemo(() => {
    const map = new Map<string, SyllabusNodeWithRelations>();
    for (const sNode of resolvedSyllabusNodes) {
      map.set(sNode.id, sNode);
      if (sNode.title) {
        map.set(sNode.title.trim().toLowerCase(), sNode);
      }
    }
    return map;
  }, [resolvedSyllabusNodes]);

  const config = useMemo(() => resolveExamConfig(profile), [profile]);

  const sectionLabelMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const sec of config?.sections ?? []) {
      map[sec.section_key] = sec.label;
    }
    return map;
  }, [config]);

  const nodeTitleMap = useMemo(() => {
    const map = new Map<string, LearningNode>();
    for (const n of nodes) map.set(n.id, n);
    return map;
  }, [nodes]);

  const prerequisitesByNode = useMemo(() => {
    const map = new Map<string, LearningNode[]>();
    for (const edge of edges) {
      if (edge.relation_type !== "prerequisite") continue;
      const prereq = nodeTitleMap.get(edge.from_node_id);
      if (!prereq) continue;
      const list = map.get(edge.to_node_id) ?? [];
      list.push(prereq);
      map.set(edge.to_node_id, list);
    }
    return map;
  }, [edges, nodeTitleMap]);

  const stats = useMemo(() => {
    const counts: Record<FSRSNodeState, number> = {
      untested: 0,
      shaky: 0,
      exam_ready: 0,
      review_due: 0,
    };
    let readyWeight = 0;
    let totalWeight = 0;
    for (const n of nodes) {
      const st = getNodeState(n);
      counts[st] += 1;
      totalWeight += n.exam_weightage || 0;
      if (st === "exam_ready") {
        readyWeight += n.exam_weightage || 0;
      }
    }
    const readinessPct =
      totalWeight > 0
        ? Math.round((readyWeight / totalWeight) * 100)
        : nodes.length > 0
          ? Math.round((counts.exam_ready / nodes.length) * 100)
          : 0;
    return { counts, readinessPct };
  }, [nodes]);

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return nodes
      .filter((n) => {
        if (stateFilter !== "all" && getNodeState(n) !== stateFilter) {
          return false;
        }
        if (!q) return true;
        const secLabel = sectionLabelMap[n.section_key] ?? n.section_key;
        return (
          n.title.toLowerCase().includes(q) ||
          n.description.toLowerCase().includes(q) ||
          secLabel.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.sort_order - b.sort_order);
  }, [nodes, stateFilter, searchQuery, sectionLabelMap]);

  const competencyGroups = useMemo(() => {
    const grouped = new Map<string, LearningNode[]>();
    // Put competency nodes before knowledge nodes within each section
    const sorted = [...filteredNodes].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "competency" ? -1 : 1;
      if (b.exam_weightage !== a.exam_weightage) {
        return b.exam_weightage - a.exam_weightage;
      }
      return a.sort_order - b.sort_order;
    });
    for (const node of sorted) {
      const key = node.section_key || "general";
      const list = grouped.get(key) ?? [];
      list.push(node);
      grouped.set(key, list);
    }
    return Array.from(grouped.entries());
  }, [filteredNodes]);

  const treeBySection = useMemo(() => {
    const visibleIds = new Set(filteredNodes.map((n) => n.id));
    const childrenMap = new Map<string, LearningNode[]>();
    const rootsBySection = new Map<string, LearningNode[]>();

    for (const node of filteredNodes) {
      if (node.parent_id && visibleIds.has(node.parent_id)) {
        const list = childrenMap.get(node.parent_id) ?? [];
        list.push(node);
        childrenMap.set(node.parent_id, list);
      } else {
        const key = node.section_key || "general";
        const roots = rootsBySection.get(key) ?? [];
        roots.push(node);
        rootsBySection.set(key, roots);
      }
    }

    return {
      sections: Array.from(rootsBySection.entries()),
      childrenMap,
    };
  }, [filteredNodes]);

  const countdown = mounted
    ? getCountdownInfo(profile?.exam_date)
    : {
        label: profile?.exam_date ? profile.exam_date.slice(0, 10) : "Scheduled",
        urgent: false,
      };

  function toggleSection(secKey: string) {
    setCollapsedSections((prev) => ({ ...prev, [secKey]: !prev[secKey] }));
  }

  function toggleNodeExpand(nodeId: string) {
    setCollapsedNodes((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
  }

  function renderNodeCard(node: LearningNode, depth = 0, hasChildren = false) {
    const state = getNodeState(node);
    const meta = FSRS_META[state];
    const isActive = activeNodeId === node.id;
    const activeTimeLabel = formatNodeMinutes(timeByNode?.[node.id]);
    const matchedSyllabus =
      syllabusLookup.get(node.id) ??
      syllabusLookup.get(node.title.trim().toLowerCase());
    const prereqs = prerequisitesByNode.get(node.id) ?? [];
    const incompletePrereqCount =
      prereqs.filter((p) => {
        const st = getNodeState(p);
        return st === "untested" || st === "shaky";
      }).length + (matchedSyllabus?.blocked_by?.length ?? 0);
    const fallbackMaturity: MaturityLevel =
      state === "exam_ready"
        ? 4
        : state === "review_due" || state === "shaky"
          ? 2
          : (node.linked_chunk_count ?? 0) > 0
            ? 1
            : 0;
    const maturityLevel: MaturityLevel =
      matchedSyllabus?.maturity_level ?? fallbackMaturity;
    const maturityMeta = MATURITY_LEVEL_LABELS[maturityLevel];
    const supplyCount =
      matchedSyllabus !== undefined
        ? matchedSyllabus.source_count
        : node.linked_chunk_count;
    const isNodeCollapsed = Boolean(collapsedNodes[node.id]);

    return (
      <div
        key={node.id}
        style={depth > 0 ? { marginInlineStart: `${Math.min(depth, 3) * 14}px` } : undefined}
        className={`group rounded-lg border transition-colors ${
          isActive
            ? "border-[#9a3412]/50 bg-[#fff7ed] shadow-xs"
            : "border-[#e5dfd5] bg-white hover:border-[#d6cbbd] hover:bg-[#faf8f5]"
        }`}
      >
        <div className="p-2.5">
          <div className="flex items-start gap-2">
            {hasChildren && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleNodeExpand(node.id);
                }}
                aria-label={isNodeCollapsed ? "Expand subtopics" : "Collapse subtopics"}
                className="mt-0.5 rounded p-0.5 text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
              >
                {isNodeCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => onSelectNode(node.id)}
              className="flex min-w-0 flex-1 items-start gap-2 text-left focus-visible:outline-none"
            >
              <span
                title={meta.label}
                aria-label={`Status: ${meta.label}`}
                className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${meta.dotClass}`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-1.5">
                  <span className="text-[13px] font-medium leading-snug text-[#1c1917]">
                    {node.title}
                  </span>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${meta.pillClass}`}
                  >
                    {meta.label}
                  </span>

                  <span
                    title={`Maturity ${maturityMeta.code}: ${maturityMeta.label}`}
                    className={`inline-flex items-center rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                      maturityLevel >= 4
                        ? "border-teal-300 bg-teal-50 text-[#0f766e]"
                        : maturityLevel >= 2
                          ? "border-amber-200 bg-[#fff7ed] text-[#9a3412]"
                          : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                    }`}
                  >
                    {maturityMeta.code}
                  </span>

                  {typeof supplyCount === "number" && (
                    <span
                      title={
                        supplyCount === 0
                          ? "Material Supply Gap (0 sources linked)"
                          : `${supplyCount} source item(s) linked`
                      }
                      className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                        supplyCount === 0
                          ? "border-rose-200 bg-rose-50 text-rose-800"
                          : "border-teal-200 bg-teal-50/70 text-[#0f766e]"
                      }`}
                    >
                      {supplyCount === 0 ? "0 src · Gap" : `${supplyCount} src`}
                    </span>
                  )}

                  {node.exam_weightage > 0 && (
                    <span className="inline-flex items-center gap-0.5 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 text-[10px] font-medium text-[#57534e]">
                      <Target className="h-2.5 w-2.5 text-[#9a3412]" aria-hidden="true" />
                      {Math.round(node.exam_weightage)}%
                    </span>
                  )}

                  {activeTimeLabel && (
                    <span className="inline-flex items-center gap-0.5 rounded-full border border-teal-200 bg-teal-50/70 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#0f766e]">
                      <Clock className="h-2.5 w-2.5" aria-hidden="true" />
                      {activeTimeLabel}
                    </span>
                  )}

                  {node.kind === "competency" && (
                    <span className="rounded bg-[#f3efe9] px-1.5 py-0.5 text-[10px] font-medium text-[#57534e]">
                      Skill
                    </span>
                  )}

                  {(node.conflict_count ?? 0) > 0 && (
                    <span
                      title={`${node.conflict_count} source conflict(s) detected`}
                      className="inline-flex items-center gap-0.5 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#9a3412]"
                    >
                      <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                      {node.conflict_count}
                    </span>
                  )}
                </div>

                {incompletePrereqCount > 0 && (
                  <p className="mt-1 flex items-center gap-1 text-[10px] text-[#9a3412]">
                    <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span>
                      {incompletePrereqCount} prerequisite
                      {incompletePrereqCount > 1 ? "s" : ""} recommended first
                    </span>
                  </p>
                )}
              </div>
            </button>

            {state === "untested" ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onStartTestOut(node);
                }}
                className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[#9a3412]/30 bg-[#9a3412] px-2 py-1 text-[11px] font-semibold text-white shadow-xs transition-colors hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
              >
                <Zap className="h-3 w-3" aria-hidden="true" />
                Test Out
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onStartTestOut(node);
                }}
                title="Run quick diagnostic drill"
                className="shrink-0 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[10px] font-medium text-[#57534e] opacity-0 transition-opacity hover:border-[#9a3412]/40 hover:text-[#9a3412] group-hover:opacity-100 focus-visible:opacity-100"
              >
                Drill
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  function renderTreeBranch(node: LearningNode, depth = 0): ReactNode {
    const children = treeBySection.childrenMap.get(node.id) ?? [];
    const isCollapsed = Boolean(collapsedNodes[node.id]);
    return (
      <div key={node.id} className="space-y-1.5">
        {renderNodeCard(node, depth, children.length > 0)}
        {children.length > 0 && !isCollapsed && (
          <div className="space-y-1.5">
            {children.map((child) => renderTreeBranch(child, depth + 1))}
          </div>
        )}
      </div>
    );
  }

  return (
    <aside
      aria-label="Exam blueprint and syllabus navigator"
      className="flex h-full flex-col border-r border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917]"
    >
      {/* Active Exam Header */}
      <div className="shrink-0 border-b border-[#e5dfd5] bg-white px-3.5 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <Award className="h-3.5 w-3.5 shrink-0 text-[#9a3412]" aria-hidden="true" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#9a3412]">
                Active Exam Objective
              </span>
            </div>
            <h2 className="mt-0.5 truncate font-serif text-base font-semibold text-[#1c1917]">
              {profile?.name ?? "Select Exam Blueprint"}
            </h2>
            <p className="truncate text-xs text-[#57534e]">
              {profile
                ? `${profile.conducting_body || "Blueprint"} · ${profile.cycle_year}`
                : "No active exam profile loaded"}
            </p>
          </div>

          {onOpenBlueprintSetup && (
            <button
              type="button"
              onClick={onOpenBlueprintSetup}
              aria-label="Configure exam blueprint"
              title="Configure exam blueprint & Part B templates"
              className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-1.5 text-[#57534e] transition-colors hover:border-[#9a3412]/40 hover:text-[#1c1917]"
            >
              <Settings2 className="h-4 w-4" />
            </button>
          )}
        </div>

        {profile && (
          <div className="mt-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${
                  countdown.urgent
                    ? "border-rose-200 bg-rose-50 text-[#9a3412]"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                }`}
              >
                <Calendar className="h-3 w-3" aria-hidden="true" />
                {countdown.label}
              </span>
              <span className="font-medium text-[#0f766e]">
                {stats.readinessPct}% Exam-Ready ({stats.counts.exam_ready}/{nodes.length})
              </span>
            </div>

            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-[#f3efe9]"
              role="progressbar"
              aria-valuenow={stats.readinessPct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Exam readiness"
            >
              <div
                className="h-full rounded-full bg-[#0f766e] transition-all duration-300"
                style={{ width: `${stats.readinessPct}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Mode Switcher Tabs */}
      <div
        role="tablist"
        aria-label="Sidebar view mode"
        className="grid shrink-0 grid-cols-[minmax(0,1.35fr)_minmax(0,0.85fr)_minmax(0,0.8fr)] border-b border-[#e5dfd5] bg-[#faf8f5] px-1.5 pt-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "competencies"}
          onClick={() => setActiveTab("competencies")}
          className={`flex min-w-0 items-center justify-center gap-1 border-b-2 px-1 py-2 text-[11px] font-medium transition-colors ${
            activeTab === "competencies"
              ? "border-[#9a3412] text-[#1c1917]"
              : "border-transparent text-[#57534e] hover:text-[#1c1917]"
          }`}
        >
          <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">Competencies</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "syllabus"}
          title="Syllabus Tree"
          onClick={() => setActiveTab("syllabus")}
          className={`flex min-w-0 items-center justify-center gap-1 border-b-2 px-1 py-2 text-[11px] font-medium transition-colors ${
            activeTab === "syllabus"
              ? "border-[#9a3412] text-[#1c1917]"
              : "border-transparent text-[#57534e] hover:text-[#1c1917]"
          }`}
        >
          <FolderTree className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">Syllabus</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "sources"}
          onClick={() => setActiveTab("sources")}
          className={`flex min-w-0 items-center justify-center gap-1 border-b-2 px-1 py-2 text-[11px] font-medium transition-colors ${
            activeTab === "sources"
              ? "border-[#9a3412] text-[#1c1917]"
              : "border-transparent text-[#57534e] hover:text-[#1c1917]"
          }`}
        >
          <BookOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">Sources</span>
        </button>
      </div>

      {/* Search & Filter (shown in Competencies & Syllabus Tree) */}
      {activeTab !== "sources" && (
        <div className="shrink-0 space-y-2 border-b border-[#e5dfd5] bg-[#faf8f5] p-2.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#57534e]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter competencies or sections..."
              aria-label="Filter learning nodes"
              className="w-full rounded-lg border border-[#e5dfd5] bg-white py-1.5 pl-8 pr-2.5 text-xs text-[#1c1917] placeholder:text-[#57534e]/70 focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: "all", label: `All (${nodes.length})` },
                { id: "review_due", label: `Due (${stats.counts.review_due})` },
                { id: "shaky", label: `Shaky (${stats.counts.shaky})` },
                { id: "untested", label: `Untested (${stats.counts.untested})` },
                { id: "exam_ready", label: `Ready (${stats.counts.exam_ready})` },
              ] as Array<{ id: StateFilter; label: string }>
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStateFilter(f.id)}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  stateFilter === f.id
                    ? "border-[#1c1917] bg-[#1c1917] text-white"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Tab Content */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {activeTab === "sources" ? (
          sourcesSlot ? (
            <div className="space-y-2">{sourcesSlot}</div>
          ) : (
            <div className="rounded-xl border border-dashed border-[#e5dfd5] bg-white p-5 text-center text-xs text-[#57534e]">
              <Layers className="mx-auto mb-2 h-5 w-5 text-[#57534e]/60" />
              No source material groups mounted yet.
            </div>
          )
        ) : filteredNodes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#e5dfd5] bg-white p-5 text-center text-xs text-[#57534e]">
            {nodes.length === 0
              ? "No nodes in this exam blueprint yet. Open Setup to draft or add nodes."
              : "No nodes match your current filter."}
          </div>
        ) : activeTab === "competencies" ? (
          <div className="space-y-3" role="tabpanel">
            {competencyGroups.map(([secKey, secNodes]) => {
              const isCollapsed = Boolean(collapsedSections[secKey]);
              const label = sectionLabelMap[secKey] || secKey.replace(/[-_]/g, " ");
              const readyCount = secNodes.filter(
                (n) => getNodeState(n) === "exam_ready"
              ).length;
              return (
                <section key={secKey} className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => toggleSection(secKey)}
                    className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                  >
                    <span className="flex min-w-0 items-center gap-1 truncate">
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="ml-2 shrink-0 font-mono text-[10px] text-[#0f766e]">
                      {readyCount}/{secNodes.length}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="space-y-1.5">
                      {secNodes.map((n) => renderNodeCard(n, 0, false))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        ) : (
          <div className="space-y-3" role="tabpanel">
            {treeBySection.sections.map(([secKey, rootNodes]) => {
              const isCollapsed = Boolean(collapsedSections[secKey]);
              const label = sectionLabelMap[secKey] || secKey.replace(/[-_]/g, " ");
              return (
                <section key={secKey} className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => toggleSection(secKey)}
                    className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                  >
                    <span className="flex min-w-0 items-center gap-1 truncate">
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="ml-2 shrink-0 font-mono text-[10px]">
                      {rootNodes.length}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="space-y-1.5">
                      {rootNodes.map((root) => renderTreeBranch(root, 0))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
