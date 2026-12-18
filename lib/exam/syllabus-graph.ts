import { getDbClient, type DbClient } from "@/lib/db/client";
import { newId, nowIso } from "@/lib/db";
import type { StageKind } from "@/types/study-studio-v6";
import type {
  ExamCatalogEdge,
  ExamCatalogEntry,
  ExamCatalogNode,
  MaturityLevel,
  PrerequisiteBlockerItem,
  ProvenanceLayer,
  StageNodeTarget,
  StageReadinessSummary,
  SyllabusLinkType,
  SyllabusNodeEdge,
  SyllabusNodeKind,
  SyllabusNodeLink,
  SyllabusNodeWithRelations,
  SyllabusReadinessSummary,
  SyllabusRelationType,
  SyllabusSupplyGapItem,
} from "@/types/study-studio-v6-5";

export class SyllabusGraphError extends Error {
  status: number;
  code: string;

  constructor(
    message: string,
    status = 400,
    code = "SYLLABUS_GRAPH_ERROR"
  ) {
    super(message);
    this.name = "SyllabusGraphError";
    this.status = status;
    this.code = code;
  }
}

export interface HydrateCatalogSyllabusParams {
  trackId: string;
  catalogEntry?: ExamCatalogEntry;
  customNodes?: ExamCatalogNode[];
  customEdges?: ExamCatalogEdge[];
  stageIdByKey?: Record<string, string>;
  subjectIdBySectionKey?: Record<string, string>;
}

export interface HydrateCatalogSyllabusResult {
  trackId: string;
  createdNodes: number;
  createdEdges: number;
  createdStageTargets: number;
  nodeIdByKey: Record<string, string>;
}

export interface TrackSyllabusGraphResponse {
  tree: SyllabusNodeWithRelations[];
  flatNodes: SyllabusNodeWithRelations[];
  edges: SyllabusNodeEdge[];
  stageTargets: StageNodeTarget[];
  summary: SyllabusReadinessSummary;
}

export interface CreateSyllabusNodeInput {
  kind: "node";
  trackId: string;
  title: string;
  description?: string | null;
  node_kind?: SyllabusNodeKind | string;
  parent_id?: string | null;
  subject_id?: string | null;
  weight?: number;
  estimated_minutes?: number;
  order_index?: number;
  maturity_level?: MaturityLevel | number;
  stage_targets?: Array<{
    stage_id: string;
    required_modality?: string;
    target_bloom_level?: string;
    stage_maturity_level?: MaturityLevel | number;
    stage_verified_percent?: number;
  }>;
}

export interface CreateSyllabusEdgeInput {
  kind: "edge";
  trackId: string;
  from_node_id: string;
  to_node_id: string;
  relation_type?: SyllabusRelationType | string;
}

export type CreateSyllabusNodeOrEdgeInput =
  | CreateSyllabusNodeInput
  | CreateSyllabusEdgeInput;

export interface UpdateSyllabusNodeOrStageTargetInput {
  trackId: string;
  nodeId: string;
  title?: string;
  description?: string | null;
  node_kind?: SyllabusNodeKind | string;
  parent_id?: string | null;
  subject_id?: string | null;
  weight?: number;
  estimated_minutes?: number;
  order_index?: number;
  maturity_level?: MaturityLevel | number;
  study_percent?: number;
  drill_reps?: number;
  accuracy_percent?: number;
  avg_sec_per_q?: number;
  stageTarget?: {
    stageId: string;
    stage_maturity_level?: MaturityLevel | number;
    stage_verified_percent?: number;
    required_modality?: string;
    target_bloom_level?: string;
  };
}

interface RawSyllabusNodeRow {
  id: string;
  track_id: string;
  subject_id: string | null;
  parent_id: string | null;
  title: string;
  description: string | null;
  node_kind: string;
  weight: number;
  estimated_minutes: number;
  order_index: number;
  source_count: number;
  maturity_level: number;
  study_percent: number;
  drill_reps: number;
  accuracy_percent: number;
  avg_sec_per_q: number;
  updated_at: string;
}

interface RawEdgeRow {
  id: string;
  track_id: string;
  from_node_id: string;
  to_node_id: string;
  relation_type: string;
}

interface RawStageRow {
  id: string;
  track_id: string;
  title: string;
  stage_kind: StageKind;
  order_index: number;
}

interface RawStageTargetRow {
  id: string;
  stage_id: string;
  syllabus_node_id: string;
  required_modality: string;
  target_bloom_level: string;
  stage_maturity_level: number;
  stage_verified_percent: number;
  last_verified_at: string | null;
  stage_title?: string;
}

interface RawNodeLinkRow {
  id: string;
  syllabus_node_id: string;
  link_type: string;
  target_id: string;
  provenance_layer: string;
  relevance_score: number;
  dedup_hash: string | null;
  conflict_flag: number;
  conflict_note: string | null;
  conflict_resolved_at: string | null;
  created_at: string;
}

const VALID_NODE_KINDS = new Set<SyllabusNodeKind>([
  "knowledge_topic",
  "skill_competency",
]);

const VALID_RELATION_TYPES = new Set<SyllabusRelationType>([
  "prerequisite",
  "maps_to",
  "related",
]);

function clampMaturityLevel(val: unknown, fallback: MaturityLevel = 0): MaturityLevel {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  if (rounded <= 0) return 0;
  if (rounded >= 4) return 4;
  return rounded as MaturityLevel;
}

function parseStrictMaturityLevel(val: unknown, fieldName: string): MaturityLevel {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0 || n > 4) {
    throw new SyllabusGraphError(
      `${fieldName} must be an integer between 0 and 4.`,
      400,
      "INVALID_MATURITY_LEVEL"
    );
  }
  return Math.round(n) as MaturityLevel;
}

function clampPercent(val: unknown, fieldName: string): number {
  const n = Number(val);
  if (!Number.isFinite(n)) {
    throw new SyllabusGraphError(
      `${fieldName} must be a valid finite number.`,
      400,
      "INVALID_PERCENT"
    );
  }
  return Math.min(100, Math.max(0, Math.round(n * 100) / 100));
}

function normalizeNodeKind(val: unknown): SyllabusNodeKind {
  if (typeof val === "string" && VALID_NODE_KINDS.has(val as SyllabusNodeKind)) {
    return val as SyllabusNodeKind;
  }
  return "knowledge_topic";
}

function normalizeRelationType(val: unknown): SyllabusRelationType {
  if (
    typeof val === "string" &&
    VALID_RELATION_TYPES.has(val as SyllabusRelationType)
  ) {
    return val as SyllabusRelationType;
  }
  return "prerequisite";
}

function normalizeProvenanceLayer(val: unknown): ProvenanceLayer {
  if (val === "verbatim" || val === "ai_cleaned" || val === "ai_generated") {
    return val;
  }
  return "ai_cleaned";
}

function normalizeLinkType(val: unknown): SyllabusLinkType {
  if (
    val === "material" ||
    val === "chunk" ||
    val === "ca_entry" ||
    val === "video_segment"
  ) {
    return val;
  }
  return "chunk";
}

async function assertTrackExists(db: DbClient, trackId: string): Promise<void> {
  const cleanId = (trackId || "").trim();
  if (!cleanId) {
    throw new SyllabusGraphError("trackId is required.", 400, "MISSING_TRACK_ID");
  }
  const row = await db.queryOne<{ id: string }>(
    "SELECT id FROM goal_tracks WHERE id = ? LIMIT 1",
    [cleanId]
  );
  if (!row) {
    throw new SyllabusGraphError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }
}

function sortCatalogNodesTopologically(
  nodes: ExamCatalogNode[]
): ExamCatalogNode[] {
  if (nodes.length <= 1) return [...nodes];

  const byKey = new Map<string, ExamCatalogNode>();
  for (const n of nodes) {
    if (n.node_key) {
      byKey.set(n.node_key, n);
    }
  }

  const remaining = [...nodes].sort((a, b) => {
    const oa = Number.isFinite(a.order_index) ? a.order_index : 0;
    const ob = Number.isFinite(b.order_index) ? b.order_index : 0;
    if (oa !== ob) return oa - ob;
    return (a.title || "").localeCompare(b.title || "");
  });

  const inserted = new Set<string>();
  const ordered: ExamCatalogNode[] = [];

  while (remaining.length > 0) {
    let progressed = false;
    for (let i = 0; i < remaining.length; ) {
      const candidate = remaining[i];
      const pKey = candidate.parent_key;
      const parentInBatch = Boolean(pKey && byKey.has(pKey) && pKey !== candidate.node_key);
      if (!parentInBatch || (pKey && inserted.has(pKey))) {
        ordered.push(candidate);
        if (candidate.node_key) inserted.add(candidate.node_key);
        remaining.splice(i, 1);
        progressed = true;
      } else {
        i += 1;
      }
    }
    if (!progressed) {
      // Break any cycle by emitting the next lowest order_index node cleanly.
      const next = remaining.shift()!;
      ordered.push(next);
      if (next.node_key) inserted.add(next.node_key);
    }
  }

  return ordered;
}

/**
 * Hydrates an ExamCatalogEntry (and/or custom nodes & edges) into `syllabus_nodes`,
 * `syllabus_node_edges`, and `stage_node_targets` deterministically inside a DB tx.
 * Inserts parent nodes before children so `foreign_keys = ON` always succeeds.
 */
export async function hydrateCatalogSyllabusToTrack(
  db: DbClient,
  params: HydrateCatalogSyllabusParams
): Promise<HydrateCatalogSyllabusResult>;
export async function hydrateCatalogSyllabusToTrack(
  params: HydrateCatalogSyllabusParams
): Promise<HydrateCatalogSyllabusResult>;
export async function hydrateCatalogSyllabusToTrack(
  dbOrParams: DbClient | HydrateCatalogSyllabusParams,
  maybeParams?: HydrateCatalogSyllabusParams
): Promise<HydrateCatalogSyllabusResult> {
  const isDbFirst = maybeParams !== undefined;
  const db = isDbFirst ? (dbOrParams as DbClient) : await getDbClient();
  const params = isDbFirst
    ? maybeParams
    : (dbOrParams as HydrateCatalogSyllabusParams);

  const trackId = (params.trackId || "").trim();
  await assertTrackExists(db, trackId);

  return db.transaction(async (tx) => {
    const ts = nowIso();
    const catalog = params.catalogEntry;

    // Merge catalog nodes + customNodes (customNodes overrides matching node_key)
    const nodeMap = new Map<string, ExamCatalogNode>();
    for (const n of catalog?.nodes ?? []) {
      if (n?.node_key && n?.title?.trim()) {
        nodeMap.set(n.node_key, n);
      }
    }
    for (const n of params.customNodes ?? []) {
      if (n?.node_key && n?.title?.trim()) {
        nodeMap.set(n.node_key, n);
      }
    }
    const mergedNodes = sortCatalogNodesTopologically(Array.from(nodeMap.values()));

    // Merge edges deduplicated
    const rawEdges = [
      ...(catalog?.edges ?? []),
      ...(params.customEdges ?? []),
    ];
    const seenEdgeSpec = new Set<string>();
    const mergedEdges: ExamCatalogEdge[] = [];
    for (const e of rawEdges) {
      if (!e?.from_node_key || !e?.to_node_key || e.from_node_key === e.to_node_key) {
        continue;
      }
      const rel = normalizeRelationType(e.relation_type);
      const sig = `${e.from_node_key}::${e.to_node_key}::${rel}`;
      if (seenEdgeSpec.has(sig)) continue;
      seenEdgeSpec.add(sig);
      mergedEdges.push({
        from_node_key: e.from_node_key,
        to_node_key: e.to_node_key,
        relation_type: rel,
      });
    }

    // Load existing track stages, subjects, sections, and existing syllabus nodes
    const trackStages = await tx.query<RawStageRow>(
      "SELECT id, track_id, title, stage_kind, order_index FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC",
      [trackId]
    );
    const validStageIds = new Set(trackStages.map((s) => s.id));
    const defaultStageId = trackStages[0]?.id ?? null;

    const validSubjectIds = new Set(
      (await tx.query<{ id: string }>("SELECT id FROM subjects")).map(
        (r) => r.id
      )
    );

    const trackSections = await tx.query<{
      title: string;
      subject_id: string | null;
      stage_id: string;
    }>("SELECT title, subject_id, stage_id FROM exam_sections WHERE track_id = ?", [
      trackId,
    ]);

    const existingNodes = await tx.query<{
      id: string;
      parent_id: string | null;
      title: string;
    }>("SELECT id, parent_id, title FROM syllabus_nodes WHERE track_id = ?", [
      trackId,
    ]);
    const existingNodeIdSet = new Set(existingNodes.map((n) => n.id));
    const existingByParentTitle = new Map<string, string>();
    for (const n of existingNodes) {
      existingByParentTitle.set(
        `${n.parent_id ?? "__root__"}::${n.title.trim().toLowerCase()}`,
        n.id
      );
    }

    // Build catalog stage -> track stage resolution map
    const catalogStageIndexByKey = new Map<string, { idx: number; title: string }>();
    const sectionToCatalogStages = new Map<
      string,
      Array<{ stage_key: string; modality: string }>
    >();
    if (catalog?.stages) {
      catalog.stages.forEach((st, idx) => {
        catalogStageIndexByKey.set(st.stage_key, { idx, title: st.title });
        for (const sec of st.sections ?? []) {
          const list = sectionToCatalogStages.get(sec.section_key) ?? [];
          list.push({
            stage_key: st.stage_key,
            modality: sec.modalities?.[0] ?? "mcq_single",
          });
          sectionToCatalogStages.set(sec.section_key, list);
        }
      });
    }

    const resolveStageId = (stageKey: string | undefined): string | null => {
      if (trackStages.length === 0) return null;
      const cleanKey = (stageKey || "").trim();
      if (cleanKey && params.stageIdByKey?.[cleanKey]) {
        const mapped = params.stageIdByKey[cleanKey];
        if (validStageIds.has(mapped)) return mapped;
      }
      if (cleanKey && validStageIds.has(cleanKey)) {
        return cleanKey;
      }
      if (cleanKey) {
        const catInfo = catalogStageIndexByKey.get(cleanKey);
        if (catInfo) {
          const byTitle = trackStages.find(
            (s) => s.title.trim().toLowerCase() === catInfo.title.trim().toLowerCase()
          );
          if (byTitle) return byTitle.id;
          if (trackStages[catInfo.idx]) return trackStages[catInfo.idx].id;
        }
        const normalizedKey = cleanKey.toLowerCase().replace(/[-_]+/g, " ");
        const fuzzyStage = trackStages.find((s) =>
          s.title.toLowerCase().includes(normalizedKey)
        );
        if (fuzzyStage) return fuzzyStage.id;
      }
      return defaultStageId;
    };

    const resolveSubjectId = (node: ExamCatalogNode): string | null => {
      if (node.section_key && params.subjectIdBySectionKey?.[node.section_key]) {
        const sid = params.subjectIdBySectionKey[node.section_key];
        if (validSubjectIds.has(sid)) return sid;
      }
      if (node.subject_title && params.subjectIdBySectionKey?.[node.subject_title]) {
        const sid = params.subjectIdBySectionKey[node.subject_title];
        if (validSubjectIds.has(sid)) return sid;
      }
      if (node.section_key && catalog?.stages) {
        for (const st of catalog.stages) {
          const sec = st.sections?.find((s) => s.section_key === node.section_key);
          if (sec) {
            const matchedTrackSec = trackSections.find(
              (tsRow) =>
                tsRow.subject_id &&
                tsRow.title.trim().toLowerCase() === sec.title.trim().toLowerCase()
            );
            if (matchedTrackSec?.subject_id && validSubjectIds.has(matchedTrackSec.subject_id)) {
              return matchedTrackSec.subject_id;
            }
          }
        }
      }
      return null;
    };

    // Determine leaf node keys in this batch (for fallback default stage target when stage_targets omitted)
    const parentKeysInBatch = new Set<string>();
    for (const n of mergedNodes) {
      if (n.parent_key && nodeMap.has(n.parent_key)) {
        parentKeysInBatch.add(n.parent_key);
      }
    }

    const nodeIdByKey: Record<string, string> = {};
    let createdNodes = 0;
    let createdEdges = 0;
    let createdStageTargets = 0;

    for (let idx = 0; idx < mergedNodes.length; idx += 1) {
      const node = mergedNodes[idx];
      const cleanTitle = node.title.trim();
      let resolvedParentId: string | null = null;
      if (node.parent_key) {
        if (nodeIdByKey[node.parent_key]) {
          resolvedParentId = nodeIdByKey[node.parent_key];
        } else if (existingNodeIdSet.has(node.parent_key)) {
          resolvedParentId = node.parent_key;
        }
      }

      const existingMatchKey = `${resolvedParentId ?? "__root__"}::${cleanTitle.toLowerCase()}`;
      let nodeId = existingByParentTitle.get(existingMatchKey);
      if (!nodeId) {
        nodeId = newId();
        const subjectId = resolveSubjectId(node);
        const nodeKind = normalizeNodeKind(node.node_kind);
        const weight =
          typeof node.weight === "number" && Number.isFinite(node.weight) && node.weight >= 0
            ? node.weight
            : 1.0;
        const estimatedMinutes =
          typeof node.estimated_minutes === "number" &&
          Number.isFinite(node.estimated_minutes) &&
          node.estimated_minutes >= 1
            ? Math.round(node.estimated_minutes)
            : 60;
        const orderIndex =
          typeof node.order_index === "number" && Number.isFinite(node.order_index)
            ? Math.round(node.order_index)
            : idx * 10;

        await tx.execute(
          `INSERT INTO syllabus_nodes (
            id, track_id, subject_id, parent_id, title, description, node_kind,
            weight, estimated_minutes, order_index, source_count, maturity_level,
            study_percent, drill_reps, accuracy_percent, avg_sec_per_q, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, ?)`,
          [
            nodeId,
            trackId,
            subjectId,
            resolvedParentId,
            cleanTitle,
            node.description?.trim() || null,
            nodeKind,
            weight,
            estimatedMinutes,
            orderIndex,
            ts,
          ]
        );
        createdNodes += 1;
        existingByParentTitle.set(existingMatchKey, nodeId);
        existingNodeIdSet.add(nodeId);
      }

      nodeIdByKey[node.node_key] = nodeId;

      // Populate stage_node_targets safely (only when track has stages)
      if (trackStages.length > 0) {
        const seenStageForNode = new Set<string>();
        if (Array.isArray(node.stage_targets)) {
          for (const st of node.stage_targets) {
            const stageId = resolveStageId(st.stage_key);
            if (!stageId || seenStageForNode.has(stageId)) continue;
            seenStageForNode.add(stageId);
            const res = await tx.execute(
              `INSERT OR IGNORE INTO stage_node_targets (
                id, stage_id, syllabus_node_id, required_modality, target_bloom_level,
                stage_maturity_level, stage_verified_percent, last_verified_at
              ) VALUES (?, ?, ?, ?, ?, 0, 0, NULL)`,
              [
                newId(),
                stageId,
                nodeId,
                st.required_modality || "mcq_single",
                String(st.target_bloom_level || "apply"),
              ]
            );
            createdStageTargets += res.changes;
          }
        } else {
          // Infer from catalog section mapping, or fallback to default stage for leaf nodes
          const inferredTargets = node.section_key
            ? sectionToCatalogStages.get(node.section_key) ?? []
            : [];
          if (inferredTargets.length > 0) {
            for (const inf of inferredTargets) {
              const stageId = resolveStageId(inf.stage_key);
              if (!stageId || seenStageForNode.has(stageId)) continue;
              seenStageForNode.add(stageId);
              const res = await tx.execute(
                `INSERT OR IGNORE INTO stage_node_targets (
                  id, stage_id, syllabus_node_id, required_modality, target_bloom_level,
                  stage_maturity_level, stage_verified_percent, last_verified_at
                ) VALUES (?, ?, ?, ?, ?, 0, 0, NULL)`,
                [newId(), stageId, nodeId, inf.modality, "apply"]
              );
              createdStageTargets += res.changes;
            }
          } else if (!parentKeysInBatch.has(node.node_key) && defaultStageId) {
            seenStageForNode.add(defaultStageId);
            const res = await tx.execute(
              `INSERT OR IGNORE INTO stage_node_targets (
                id, stage_id, syllabus_node_id, required_modality, target_bloom_level,
                stage_maturity_level, stage_verified_percent, last_verified_at
              ) VALUES (?, ?, ?, ?, ?, 0, 0, NULL)`,
              [newId(), defaultStageId, nodeId, "mcq_single", "apply"]
            );
            createdStageTargets += res.changes;
          }
        }
      }
    }

    for (const edge of mergedEdges) {
      const fromId =
        nodeIdByKey[edge.from_node_key] ??
        (existingNodeIdSet.has(edge.from_node_key) ? edge.from_node_key : null);
      const toId =
        nodeIdByKey[edge.to_node_key] ??
        (existingNodeIdSet.has(edge.to_node_key) ? edge.to_node_key : null);
      if (!fromId || !toId || fromId === toId) continue;

      const res = await tx.execute(
        `INSERT OR IGNORE INTO syllabus_node_edges (
          id, track_id, from_node_id, to_node_id, relation_type
        ) VALUES (?, ?, ?, ?, ?)`,
        [
          newId(),
          trackId,
          fromId,
          toId,
          normalizeRelationType(edge.relation_type),
        ]
      );
      createdEdges += res.changes;
    }

    await recomputeTrackSupplyCountsAndRollupsInTx(tx, trackId);

    return {
      trackId,
      createdNodes,
      createdEdges,
      createdStageTargets,
      nodeIdByKey,
    };
  });
}

async function recomputeTrackSupplyCountsAndRollupsInTx(
  db: DbClient,
  trackId: string
): Promise<number> {
  const nodes = await db.query<RawSyllabusNodeRow>(
    `SELECT * FROM syllabus_nodes WHERE track_id = ? ORDER BY order_index ASC, title ASC`,
    [trackId]
  );

  if (nodes.length === 0) return 0;

  const linkCountsRaw = await db.query<{ node_id: string; cnt: number }>(
    `SELECT snl.syllabus_node_id AS node_id, COUNT(DISTINCT snl.id) AS cnt
     FROM syllabus_node_links snl
     JOIN syllabus_nodes sn ON sn.id = snl.syllabus_node_id
     WHERE sn.track_id = ?
     GROUP BY snl.syllabus_node_id`,
    [trackId]
  );

  const directSourceCountByNode = new Map<string, number>();
  for (const r of linkCountsRaw) {
    directSourceCountByNode.set(r.node_id, Number(r.cnt ?? 0));
  }

  const childrenByParent = new Map<string, RawSyllabusNodeRow[]>();
  const nodeById = new Map<string, RawSyllabusNodeRow>();
  for (const n of nodes) {
    nodeById.set(n.id, n);
  }
  for (const n of nodes) {
    if (n.parent_id && nodeById.has(n.parent_id) && n.parent_id !== n.id) {
      const list = childrenByParent.get(n.parent_id) ?? [];
      list.push(n);
      childrenByParent.set(n.parent_id, list);
    }
  }

  // Bottom-up post-order traversal to roll up parent maturity & study_percent
  const computedMaturity = new Map<string, MaturityLevel>();
  const computedStudyPct = new Map<string, number>();
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const computeRollup = (nodeId: string): { maturity: MaturityLevel; studyPct: number } => {
    if (visited.has(nodeId)) {
      return {
        maturity: computedMaturity.get(nodeId) ?? 0,
        studyPct: computedStudyPct.get(nodeId) ?? 0,
      };
    }
    const node = nodeById.get(nodeId)!;
    if (visiting.has(nodeId)) {
      const fallbackM = clampMaturityLevel(node.maturity_level, 0);
      const fallbackS = Number(node.study_percent ?? 0);
      return { maturity: fallbackM, studyPct: fallbackS };
    }
    visiting.add(nodeId);

    const children = childrenByParent.get(nodeId) ?? [];
    if (children.length === 0) {
      const m = clampMaturityLevel(node.maturity_level, 0);
      const s = Number(node.study_percent ?? 0);
      computedMaturity.set(nodeId, m);
      computedStudyPct.set(nodeId, s);
      visited.add(nodeId);
      visiting.delete(nodeId);
      return { maturity: m, studyPct: s };
    }

    let totalWeight = 0;
    let weightedM = 0;
    let weightedS = 0;
    for (const ch of children) {
      const childRoll = computeRollup(ch.id);
      const w = Number.isFinite(ch.weight) && ch.weight > 0 ? ch.weight : 0;
      totalWeight += w;
      weightedM += w * childRoll.maturity;
      weightedS += w * childRoll.studyPct;
    }

    let rolledM: MaturityLevel;
    let rolledS: number;
    if (totalWeight > 0) {
      rolledM = clampMaturityLevel(Math.round(weightedM / totalWeight), 0);
      rolledS = Math.round((weightedS / totalWeight) * 100) / 100;
    } else {
      const avgM =
        children.reduce((acc, ch) => acc + (computedMaturity.get(ch.id) ?? 0), 0) /
        children.length;
      const avgS =
        children.reduce((acc, ch) => acc + (computedStudyPct.get(ch.id) ?? 0), 0) /
        children.length;
      rolledM = clampMaturityLevel(Math.round(avgM), 0);
      rolledS = Math.round(avgS * 100) / 100;
    }

    computedMaturity.set(nodeId, rolledM);
    computedStudyPct.set(nodeId, rolledS);
    visited.add(nodeId);
    visiting.delete(nodeId);
    return { maturity: rolledM, studyPct: rolledS };
  };

  for (const n of nodes) {
    computeRollup(n.id);
  }

  const ts = nowIso();
  let updatedNodes = 0;
  for (const n of nodes) {
    const nextSourceCount = directSourceCountByNode.get(n.id) ?? 0;
    const isParent = (childrenByParent.get(n.id)?.length ?? 0) > 0;
    const nextMaturity = isParent
      ? computedMaturity.get(n.id) ?? clampMaturityLevel(n.maturity_level, 0)
      : clampMaturityLevel(n.maturity_level, 0);
    const nextStudyPct = isParent
      ? computedStudyPct.get(n.id) ?? Number(n.study_percent ?? 0)
      : Number(n.study_percent ?? 0);

    if (
      Number(n.source_count) !== nextSourceCount ||
      Number(n.maturity_level) !== nextMaturity ||
      Math.abs(Number(n.study_percent) - nextStudyPct) > 0.001
    ) {
      await db.execute(
        `UPDATE syllabus_nodes
         SET source_count = ?, maturity_level = ?, study_percent = ?, updated_at = ?
         WHERE id = ?`,
        [nextSourceCount, nextMaturity, nextStudyPct, ts, n.id]
      );
      updatedNodes += 1;
    }
  }

  return updatedNodes;
}

/**
 * Recomputes direct `source_count` for every node in `trackId` and weighted parent
 * maturity rollups bottom-up, ensuring 1 uploaded PDF only satisfies linked node(s)
 * and never inflates unlinked leaf nodes.
 */
export async function recomputeTrackSupplyCountsAndRollups(
  trackId: string,
  dbOverride?: DbClient
): Promise<{ updatedNodes: number; summary: SyllabusReadinessSummary }> {
  const db = dbOverride ?? (await getDbClient());
  const cleanTrackId = (trackId || "").trim();
  await assertTrackExists(db, cleanTrackId);

  const updatedNodes = await db.transaction((tx) =>
    recomputeTrackSupplyCountsAndRollupsInTx(tx, cleanTrackId)
  );
  const graph = await getTrackSyllabusGraph(cleanTrackId, db);
  return { updatedNodes, summary: graph.summary };
}

async function loadLinkEnrichmentMaps(
  db: DbClient,
  links: RawNodeLinkRow[]
): Promise<{
  materialMap: Map<string, { title: string; file_name: string | null }>;
  chunkMap: Map<
    string,
    {
      topic_title: string;
      chapter_title: string;
      source_page_ref: string | null;
      raw_text: string | null;
      cleaned_text: string | null;
      content_markdown: string;
    }
  >;
  caMap: Map<
    string,
    {
      headline: string;
      publication_name: string;
      event_date: string;
      summary_markdown: string;
    }
  >;
}> {
  const materialIds = new Set<string>();
  const chunkIds = new Set<string>();
  const caIds = new Set<string>();

  for (const l of links) {
    if (l.link_type === "material") materialIds.add(l.target_id);
    else if (l.link_type === "chunk" || l.link_type === "video_segment") {
      chunkIds.add(l.target_id);
    } else if (l.link_type === "ca_entry") {
      caIds.add(l.target_id);
    }
  }

  const materialMap = new Map<string, { title: string; file_name: string | null }>();
  if (materialIds.size > 0) {
    const ids = Array.from(materialIds);
    const ph = ids.map(() => "?").join(",");
    const rows = await db.query<{
      id: string;
      title: string;
      file_name: string | null;
    }>(`SELECT id, title, file_name FROM study_materials WHERE id IN (${ph})`, ids);
    for (const r of rows) materialMap.set(r.id, r);
  }

  const chunkMap = new Map<
    string,
    {
      topic_title: string;
      chapter_title: string;
      source_page_ref: string | null;
      raw_text: string | null;
      cleaned_text: string | null;
      content_markdown: string;
    }
  >();
  if (chunkIds.size > 0) {
    const ids = Array.from(chunkIds);
    const ph = ids.map(() => "?").join(",");
    const rows = await db.query<{
      id: string;
      topic_title: string;
      chapter_title: string;
      source_page_ref: string | null;
      raw_text: string | null;
      cleaned_text: string | null;
      content_markdown: string;
    }>(
      `SELECT id, topic_title, chapter_title, source_page_ref, raw_text, cleaned_text, content_markdown
       FROM chunks WHERE id IN (${ph})`,
      ids
    );
    for (const r of rows) chunkMap.set(r.id, r);
  }

  const caMap = new Map<
    string,
    {
      headline: string;
      publication_name: string;
      event_date: string;
      summary_markdown: string;
    }
  >();
  if (caIds.size > 0) {
    const ids = Array.from(caIds);
    const ph = ids.map(() => "?").join(",");
    const rows = await db.query<{
      id: string;
      headline: string;
      publication_name: string;
      event_date: string;
      summary_markdown: string;
    }>(
      `SELECT id, headline, publication_name, event_date, summary_markdown
       FROM ca_entries WHERE id IN (${ph})`,
      ids
    );
    for (const r of rows) caMap.set(r.id, r);
  }

  return { materialMap, chunkMap, caMap };
}

/**
 * Loads the complete syllabus graph for a track, including hierarchical tree,
 * flat node list, edges, stage targets, and deterministic readiness summary.
 */
export async function getTrackSyllabusGraph(
  trackId: string,
  dbOverride?: DbClient
): Promise<TrackSyllabusGraphResponse> {
  const db = dbOverride ?? (await getDbClient());
  const cleanTrackId = (trackId || "").trim();
  await assertTrackExists(db, cleanTrackId);

  // Ensure counts & parent rollups are always consistent when reading
  await db.transaction((tx) =>
    recomputeTrackSupplyCountsAndRollupsInTx(tx, cleanTrackId)
  );

  const rawNodes = await db.query<RawSyllabusNodeRow>(
    `SELECT * FROM syllabus_nodes WHERE track_id = ? ORDER BY order_index ASC, title ASC`,
    [cleanTrackId]
  );

  const rawEdges = await db.query<RawEdgeRow>(
    `SELECT * FROM syllabus_node_edges WHERE track_id = ?`,
    [cleanTrackId]
  );

  const stages = await db.query<RawStageRow>(
    `SELECT id, track_id, title, stage_kind, order_index
     FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC`,
    [cleanTrackId]
  );

  const rawStageTargets = await db.query<RawStageTargetRow>(
    `SELECT snt.*, es.title AS stage_title
     FROM stage_node_targets snt
     JOIN syllabus_nodes sn ON sn.id = snt.syllabus_node_id
     JOIN exam_stages es ON es.id = snt.stage_id
     WHERE sn.track_id = ?
     ORDER BY es.order_index ASC`,
    [cleanTrackId]
  );

  const rawLinks = await db.query<RawNodeLinkRow>(
    `SELECT snl.*
     FROM syllabus_node_links snl
     JOIN syllabus_nodes sn ON sn.id = snl.syllabus_node_id
     WHERE sn.track_id = ?
     ORDER BY snl.created_at DESC`,
    [cleanTrackId]
  );

  const { materialMap, chunkMap, caMap } = await loadLinkEnrichmentMaps(
    db,
    rawLinks
  );

  const stageTargets: StageNodeTarget[] = rawStageTargets.map((st) => ({
    id: st.id,
    stage_id: st.stage_id,
    syllabus_node_id: st.syllabus_node_id,
    required_modality: st.required_modality,
    target_bloom_level: st.target_bloom_level,
    stage_maturity_level: clampMaturityLevel(st.stage_maturity_level, 0),
    stage_verified_percent: Number(st.stage_verified_percent ?? 0),
    last_verified_at: st.last_verified_at ?? null,
    stage_title: st.stage_title,
  }));

  const stageTargetsByNode = new Map<string, StageNodeTarget[]>();
  for (const st of stageTargets) {
    const arr = stageTargetsByNode.get(st.syllabus_node_id) ?? [];
    arr.push(st);
    stageTargetsByNode.set(st.syllabus_node_id, arr);
  }

  const linksByNode = new Map<string, SyllabusNodeLink[]>();
  for (const l of rawLinks) {
    const linkType = normalizeLinkType(l.link_type);
    let targetTitle: string | undefined;
    let sourcePageRef: string | null | undefined;
    let rawExcerpt: string | undefined;
    let cleanedExcerpt: string | null | undefined;

    if (linkType === "material") {
      const m = materialMap.get(l.target_id);
      if (m) {
        targetTitle = m.title;
        sourcePageRef = m.file_name;
      }
    } else if (linkType === "chunk" || linkType === "video_segment") {
      const c = chunkMap.get(l.target_id);
      if (c) {
        targetTitle = `${c.topic_title} (${c.chapter_title})`;
        sourcePageRef = c.source_page_ref;
        const raw = c.raw_text ?? c.content_markdown ?? "";
        rawExcerpt = raw.slice(0, 180);
        cleanedExcerpt = c.cleaned_text ? c.cleaned_text.slice(0, 180) : null;
      }
    } else if (linkType === "ca_entry") {
      const ca = caMap.get(l.target_id);
      if (ca) {
        targetTitle = `${ca.headline} · ${ca.publication_name}`;
        sourcePageRef = ca.event_date;
        rawExcerpt = (ca.summary_markdown || "").slice(0, 180);
      }
    }

    const enriched: SyllabusNodeLink = {
      id: l.id,
      syllabus_node_id: l.syllabus_node_id,
      link_type: linkType,
      target_id: l.target_id,
      provenance_layer: normalizeProvenanceLayer(l.provenance_layer),
      relevance_score: Number(l.relevance_score ?? 1),
      dedup_hash: l.dedup_hash ?? null,
      conflict_flag: l.conflict_flag ? 1 : 0,
      conflict_note: l.conflict_note ?? null,
      conflict_resolved_at: l.conflict_resolved_at ?? null,
      created_at: l.created_at,
      ...(targetTitle !== undefined ? { target_title: targetTitle } : {}),
      ...(sourcePageRef !== undefined ? { source_page_ref: sourcePageRef } : {}),
      ...(rawExcerpt !== undefined ? { raw_excerpt: rawExcerpt } : {}),
      ...(cleanedExcerpt !== undefined ? { cleaned_excerpt: cleanedExcerpt } : {}),
    };

    const arr = linksByNode.get(l.syllabus_node_id) ?? [];
    arr.push(enriched);
    linksByNode.set(l.syllabus_node_id, arr);
  }

  const nodeTitleById = new Map(rawNodes.map((n) => [n.id, n.title]));
  const edges: SyllabusNodeEdge[] = rawEdges.map((e) => ({
    id: e.id,
    track_id: e.track_id,
    from_node_id: e.from_node_id,
    to_node_id: e.to_node_id,
    relation_type: normalizeRelationType(e.relation_type),
    from_title: nodeTitleById.get(e.from_node_id),
    to_title: nodeTitleById.get(e.to_node_id),
  }));

  const flatNodes: SyllabusNodeWithRelations[] = rawNodes.map((r) => ({
    id: r.id,
    track_id: r.track_id,
    subject_id: r.subject_id ?? null,
    parent_id: r.parent_id ?? null,
    title: r.title,
    description: r.description ?? null,
    node_kind: normalizeNodeKind(r.node_kind),
    weight: Number(r.weight ?? 1),
    estimated_minutes: Number(r.estimated_minutes ?? 60),
    order_index: Number(r.order_index ?? 0),
    source_count: Number(r.source_count ?? 0),
    maturity_level: clampMaturityLevel(r.maturity_level, 0),
    study_percent: Number(r.study_percent ?? 0),
    drill_reps: Number(r.drill_reps ?? 0),
    accuracy_percent: Number(r.accuracy_percent ?? 0),
    avg_sec_per_q: Number(r.avg_sec_per_q ?? 0),
    updated_at: r.updated_at,
    stage_targets: stageTargetsByNode.get(r.id) ?? [],
    links: linksByNode.get(r.id) ?? [],
    blocked_by: [],
  }));

  const flatById = new Map(flatNodes.map((n) => [n.id, n]));

  // Populate prerequisite blockers (`from_node.maturity_level < 2` blocks `to_node`)
  const prerequisiteBlockers: PrerequisiteBlockerItem[] = [];
  const seenBlockerPair = new Set<string>();
  for (const edge of edges) {
    if (edge.relation_type !== "prerequisite") continue;
    const fromNode = flatById.get(edge.from_node_id);
    const toNode = flatById.get(edge.to_node_id);
    if (!fromNode || !toNode || fromNode.id === toNode.id) continue;

    if (fromNode.maturity_level < 2) {
      const pairKey = `${toNode.id}::${fromNode.id}`;
      if (seenBlockerPair.has(pairKey)) continue;
      seenBlockerPair.add(pairKey);

      toNode.blocked_by.push({
        from_node_id: fromNode.id,
        title: fromNode.title,
        maturity_level: fromNode.maturity_level,
        relation_type: edge.relation_type,
      });

      prerequisiteBlockers.push({
        nodeId: toNode.id,
        nodeTitle: toNode.title,
        weight: toNode.weight,
        blockedByNodeId: fromNode.id,
        blockedByTitle: fromNode.title,
        blockedByMaturity: fromNode.maturity_level,
        relationType: edge.relation_type,
      });
    }
  }

  prerequisiteBlockers.sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    return a.nodeTitle.localeCompare(b.nodeTitle);
  });

  // Build hierarchical tree safely (clone nodes for `tree` so `flatNodes` stays flat)
  const treeNodeById = new Map<string, SyllabusNodeWithRelations>();
  for (const n of flatNodes) {
    treeNodeById.set(n.id, {
      ...n,
      blocked_by: [...n.blocked_by],
      stage_targets: [...n.stage_targets],
      links: [...n.links],
      children: [],
    });
  }

  const hasChildrenSet = new Set<string>();
  const createsAncestorCycle = (nodeId: string, candidateParentId: string): boolean => {
    let cur: string | null = candidateParentId;
    const seen = new Set<string>([nodeId]);
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      const p: string | null = flatById.get(cur)?.parent_id ?? null;
      cur = p && flatById.has(p) ? p : null;
    }
    return false;
  };

  const tree: SyllabusNodeWithRelations[] = [];
  for (const n of flatNodes) {
    const treeNode = treeNodeById.get(n.id)!;
    if (
      n.parent_id &&
      n.parent_id !== n.id &&
      treeNodeById.has(n.parent_id) &&
      !createsAncestorCycle(n.id, n.parent_id)
    ) {
      treeNodeById.get(n.parent_id)!.children!.push(treeNode);
      hasChildrenSet.add(n.parent_id);
    } else {
      tree.push(treeNode);
    }
  }

  // Leaf nodes: all nodes that have no children (if flat track, all nodes are leaves)
  const leafNodesList = flatNodes.filter((n) => !hasChildrenSet.has(n.id));
  const suppliedLeafNodes = leafNodesList.filter((n) => n.source_count > 0);
  const gapLeafNodes = leafNodesList
    .filter((n) => n.source_count === 0)
    .sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      return a.order_index - b.order_index;
    });

  const supplyGaps: SyllabusSupplyGapItem[] = gapLeafNodes.map((n) => ({
    nodeId: n.id,
    title: n.title,
    nodeKind: n.node_kind,
    weight: n.weight,
    maturityLevel: n.maturity_level,
    parentTitle: n.parent_id ? flatById.get(n.parent_id)?.title ?? null : null,
    subjectId: n.subject_id,
  }));

  const leafCount = leafNodesList.length;
  const suppliedCount = suppliedLeafNodes.length;
  const supplyGapCount = gapLeafNodes.length;
  const supplyCoveragePercent =
    leafCount > 0 ? Math.round((suppliedCount / leafCount) * 100) : 0;

  // Weighted maturity & 0..4 distribution across all leaf nodes
  const maturityDistribution: Record<
    MaturityLevel,
    { count: number; weight: number; percent: number }
  > = {
    0: { count: 0, weight: 0, percent: 0 },
    1: { count: 0, weight: 0, percent: 0 },
    2: { count: 0, weight: 0, percent: 0 },
    3: { count: 0, weight: 0, percent: 0 },
    4: { count: 0, weight: 0, percent: 0 },
  };

  let totalLeafWeight = 0;
  let weightedMaturitySum = 0;
  for (const leaf of leafNodesList) {
    const w = Number.isFinite(leaf.weight) && leaf.weight >= 0 ? leaf.weight : 0;
    const m = leaf.maturity_level;
    maturityDistribution[m].count += 1;
    maturityDistribution[m].weight =
      Math.round((maturityDistribution[m].weight + w) * 100) / 100;
    totalLeafWeight += w;
    weightedMaturitySum += w * (m / 4);
  }

  const levels: MaturityLevel[] = [0, 1, 2, 3, 4];
  for (const lvl of levels) {
    if (totalLeafWeight > 0) {
      maturityDistribution[lvl].percent = Math.round(
        (maturityDistribution[lvl].weight / totalLeafWeight) * 100
      );
    } else if (leafCount > 0) {
      maturityDistribution[lvl].percent = Math.round(
        (maturityDistribution[lvl].count / leafCount) * 100
      );
    }
  }

  let weightedMaturityPercent = 0;
  if (leafCount > 0) {
    if (totalLeafWeight > 0) {
      weightedMaturityPercent = Math.round(
        (weightedMaturitySum / totalLeafWeight) * 100
      );
    } else {
      const equalSum = leafNodesList.reduce(
        (acc, l) => acc + l.maturity_level / 4,
        0
      );
      weightedMaturityPercent = Math.round((equalSum / leafCount) * 100);
    }
  }

  // Strictly stage-isolated per-stage readiness rollup from `stage_node_targets`
  const targetsByStage = new Map<string, StageNodeTarget[]>();
  for (const st of stageTargets) {
    const list = targetsByStage.get(st.stage_id) ?? [];
    list.push(st);
    targetsByStage.set(st.stage_id, list);
  }

  const perStageReadiness: StageReadinessSummary[] = stages.map((stage) => {
    const targets = targetsByStage.get(stage.id) ?? [];
    const targetCount = targets.length;
    const readyCount = targets.filter(
      (t) => t.stage_maturity_level >= 3
    ).length;
    const readinessPercent =
      targetCount > 0 ? Math.round((readyCount / targetCount) * 100) : 0;
    const avgMaturity =
      targetCount > 0
        ? Math.round(
            (targets.reduce((acc, t) => acc + t.stage_maturity_level, 0) /
              targetCount) *
              100
          ) / 100
        : 0;
    return {
      stageId: stage.id,
      stageTitle: stage.title,
      stageKind: stage.stage_kind,
      targetCount,
      readyCount,
      readinessPercent,
      avgMaturity,
    };
  });

  const summary: SyllabusReadinessSummary = {
    trackId: cleanTrackId,
    totalNodes: flatNodes.length,
    leafNodes: leafCount,
    suppliedNodes: suppliedCount,
    supplyGapCount,
    supplyCoveragePercent,
    supplyGaps,
    maturityDistribution,
    weightedMaturityPercent,
    perStageReadiness,
    prerequisiteBlockers,
  };

  return {
    tree,
    flatNodes,
    edges,
    stageTargets,
    summary,
  };
}

/**
 * Creates a custom syllabus node (`knowledge_topic` / `skill_competency`) or an edge
 * (`prerequisite` / `maps_to` / `related`) while preventing direct self-loops.
 */
export async function createSyllabusNodeOrEdge(
  input: CreateSyllabusNodeOrEdgeInput,
  dbOverride?: DbClient
): Promise<{
  createdType: "node" | "edge";
  createdId: string;
  graph: TrackSyllabusGraphResponse;
}> {
  const db = dbOverride ?? (await getDbClient());
  const trackId = (input.trackId || "").trim();
  await assertTrackExists(db, trackId);

  if (input.kind === "edge") {
    const fromId = (input.from_node_id || "").trim();
    const toId = (input.to_node_id || "").trim();
    if (!fromId || !toId) {
      throw new SyllabusGraphError(
        "from_node_id and to_node_id are required.",
        400,
        "MISSING_EDGE_NODES"
      );
    }
    if (fromId === toId) {
      throw new SyllabusGraphError(
        "Self-loop edges (from_node_id === to_node_id) are not allowed.",
        400,
        "SELF_LOOP_FORBIDDEN"
      );
    }
    if (
      input.relation_type !== undefined &&
      !VALID_RELATION_TYPES.has(input.relation_type as SyllabusRelationType)
    ) {
      throw new SyllabusGraphError(
        "relation_type must be 'prerequisite', 'maps_to', or 'related'.",
        400,
        "INVALID_RELATION_TYPE"
      );
    }
    const relationType = normalizeRelationType(input.relation_type);

    const createdId = await db.transaction(async (tx) => {
      const fromNode = await tx.queryOne<{ id: string }>(
        "SELECT id FROM syllabus_nodes WHERE id = ? AND track_id = ?",
        [fromId, trackId]
      );
      const toNode = await tx.queryOne<{ id: string }>(
        "SELECT id FROM syllabus_nodes WHERE id = ? AND track_id = ?",
        [toId, trackId]
      );

      if (!fromNode || !toNode) {
        throw new SyllabusGraphError(
          "Both from_node_id and to_node_id must belong to this track.",
          404,
          "EDGE_NODE_NOT_FOUND"
        );
      }

      const existing = await tx.queryOne<{ id: string }>(
        `SELECT id FROM syllabus_node_edges
         WHERE from_node_id = ? AND to_node_id = ? AND relation_type = ?
         LIMIT 1`,
        [fromId, toId, relationType]
      );
      if (existing) return existing.id;

      const edgeId = newId();
      await tx.execute(
        `INSERT INTO syllabus_node_edges (id, track_id, from_node_id, to_node_id, relation_type)
         VALUES (?, ?, ?, ?, ?)`,
        [edgeId, trackId, fromId, toId, relationType]
      );
      return edgeId;
    });

    return {
      createdType: "edge",
      createdId,
      graph: await getTrackSyllabusGraph(trackId, db),
    };
  }

  // Creating a node
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    throw new SyllabusGraphError(
      "Node title is required.",
      400,
      "MISSING_NODE_TITLE"
    );
  }
  if (
    input.node_kind !== undefined &&
    !VALID_NODE_KINDS.has(input.node_kind as SyllabusNodeKind)
  ) {
    throw new SyllabusGraphError(
      "node_kind must be 'knowledge_topic' or 'skill_competency'.",
      400,
      "INVALID_NODE_KIND"
    );
  }
  const nodeKind = normalizeNodeKind(input.node_kind);

  const weight =
    input.weight !== undefined
      ? (() => {
          const n = Number(input.weight);
          if (!Number.isFinite(n) || n < 0) {
            throw new SyllabusGraphError(
              "weight must be a non-negative number.",
              400,
              "INVALID_WEIGHT"
            );
          }
          return n;
        })()
      : 1.0;

  const estimatedMinutes =
    input.estimated_minutes !== undefined
      ? (() => {
          const n = Number(input.estimated_minutes);
          if (!Number.isFinite(n) || n < 1) {
            throw new SyllabusGraphError(
              "estimated_minutes must be at least 1.",
              400,
              "INVALID_ESTIMATED_MINUTES"
            );
          }
          return Math.round(n);
        })()
      : 60;

  const maturityLevel =
    input.maturity_level !== undefined
      ? parseStrictMaturityLevel(input.maturity_level, "maturity_level")
      : 0;

  const parentId =
    typeof input.parent_id === "string" && input.parent_id.trim()
      ? input.parent_id.trim()
      : null;
  const subjectId =
    typeof input.subject_id === "string" && input.subject_id.trim()
      ? input.subject_id.trim()
      : null;

  const createdId = await db.transaction(async (tx) => {
    if (parentId) {
      const parentRow = await tx.queryOne<{ id: string }>(
        "SELECT id FROM syllabus_nodes WHERE id = ? AND track_id = ?",
        [parentId, trackId]
      );
      if (!parentRow) {
        throw new SyllabusGraphError(
          "parent_id does not belong to this track.",
          400,
          "INVALID_PARENT_ID"
        );
      }
    }

    if (subjectId) {
      const subjRow = await tx.queryOne<{ id: string }>(
        "SELECT id FROM subjects WHERE id = ?",
        [subjectId]
      );
      if (!subjRow) {
        throw new SyllabusGraphError(
          "Referenced subject_id was not found.",
          404,
          "SUBJECT_NOT_FOUND"
        );
      }
    }

    const orderIndex =
      input.order_index !== undefined && Number.isFinite(Number(input.order_index))
        ? Math.round(Number(input.order_index))
        : await (async () => {
            const maxRow = await tx.queryOne<{ max_ord: number }>(
              "SELECT COALESCE(MAX(order_index), -10) AS max_ord FROM syllabus_nodes WHERE track_id = ?",
              [trackId]
            );
            return Number(maxRow?.max_ord ?? -10) + 10;
          })();

    const nodeId = newId();
    const ts = nowIso();
    await tx.execute(
      `INSERT INTO syllabus_nodes (
        id, track_id, subject_id, parent_id, title, description, node_kind,
        weight, estimated_minutes, order_index, source_count, maturity_level,
        study_percent, drill_reps, accuracy_percent, avg_sec_per_q, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, 0, 0, ?)`,
      [
        nodeId,
        trackId,
        subjectId,
        parentId,
        title,
        typeof input.description === "string" && input.description.trim()
          ? input.description.trim()
          : null,
        nodeKind,
        weight,
        estimatedMinutes,
        orderIndex,
        maturityLevel,
        ts,
      ]
    );

    if (Array.isArray(input.stage_targets) && input.stage_targets.length > 0) {
      const validStageIds = new Set(
        (
          await tx.query<{ id: string }>(
            "SELECT id FROM exam_stages WHERE track_id = ?",
            [trackId]
          )
        ).map((s) => s.id)
      );
      for (const st of input.stage_targets) {
        if (!st?.stage_id || !validStageIds.has(st.stage_id)) continue;
        const stM =
          st.stage_maturity_level !== undefined
            ? parseStrictMaturityLevel(st.stage_maturity_level, "stage_maturity_level")
            : 0;
        const stV =
          st.stage_verified_percent !== undefined
            ? clampPercent(st.stage_verified_percent, "stage_verified_percent")
            : 0;
        await tx.execute(
          `INSERT OR IGNORE INTO stage_node_targets (
            id, stage_id, syllabus_node_id, required_modality, target_bloom_level,
            stage_maturity_level, stage_verified_percent, last_verified_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newId(),
            st.stage_id,
            nodeId,
            st.required_modality || "mcq_single",
            st.target_bloom_level || "apply",
            stM,
            stV,
            stM >= 3 || stV > 0 ? ts : null,
          ]
        );
      }
    }

    await recomputeTrackSupplyCountsAndRollupsInTx(tx, trackId);
    return nodeId;
  });

  return {
    createdType: "node",
    createdId,
    graph: await getTrackSyllabusGraph(trackId, db),
  };
}

/**
 * Updates a `syllabus_nodes` row (maturity 0-4, study/drill/accuracy metrics, weight, title,
 * parent, kind) and/or a specific stage-isolated `stage_node_targets` row.
 */
export async function updateSyllabusNodeOrStageTarget(
  input: UpdateSyllabusNodeOrStageTargetInput,
  dbOverride?: DbClient
): Promise<{
  updatedNodeId: string;
  updatedStageTargetId: string | null;
  graph: TrackSyllabusGraphResponse;
}> {
  const db = dbOverride ?? (await getDbClient());
  const trackId = (input.trackId || "").trim();
  const nodeId = (input.nodeId || "").trim();
  await assertTrackExists(db, trackId);

  if (!nodeId) {
    throw new SyllabusGraphError("nodeId is required.", 400, "MISSING_NODE_ID");
  }

  let updatedStageTargetId: string | null = null;

  await db.transaction(async (tx) => {
    const existing = await tx.queryOne<RawSyllabusNodeRow>(
      "SELECT * FROM syllabus_nodes WHERE id = ? AND track_id = ?",
      [nodeId, trackId]
    );
    if (!existing) {
      throw new SyllabusGraphError(
        "Syllabus node not found in this track.",
        404,
        "NODE_NOT_FOUND"
      );
    }

    const updates: string[] = [];
    const params: unknown[] = [];

    if (input.title !== undefined) {
      if (typeof input.title !== "string" || !input.title.trim()) {
        throw new SyllabusGraphError(
          "Node title must be a non-empty string.",
          400,
          "INVALID_NODE_TITLE"
        );
      }
      updates.push("title = ?");
      params.push(input.title.trim());
    }

    if (input.description !== undefined) {
      updates.push("description = ?");
      params.push(
        typeof input.description === "string" && input.description.trim()
          ? input.description.trim()
          : null
      );
    }

    if (input.node_kind !== undefined) {
      if (!VALID_NODE_KINDS.has(input.node_kind as SyllabusNodeKind)) {
        throw new SyllabusGraphError(
          "node_kind must be 'knowledge_topic' or 'skill_competency'.",
          400,
          "INVALID_NODE_KIND"
        );
      }
      updates.push("node_kind = ?");
      params.push(input.node_kind);
    }

    if (input.parent_id !== undefined) {
      const nextParent =
        typeof input.parent_id === "string" && input.parent_id.trim()
          ? input.parent_id.trim()
          : null;
      if (nextParent === nodeId) {
        throw new SyllabusGraphError(
          "A node cannot be its own parent.",
          400,
          "SELF_PARENT_FORBIDDEN"
        );
      }
      if (nextParent) {
        const parentRow = await tx.queryOne<{ id: string }>(
          "SELECT id FROM syllabus_nodes WHERE id = ? AND track_id = ?",
          [nextParent, trackId]
        );
        if (!parentRow) {
          throw new SyllabusGraphError(
            "parent_id does not belong to this track.",
            400,
            "INVALID_PARENT_ID"
          );
        }
        // Check descendant cycle
        const allParentRows = await tx.query<{
          id: string;
          parent_id: string | null;
        }>("SELECT id, parent_id FROM syllabus_nodes WHERE track_id = ?", [
          trackId,
        ]);
        const parentLookup = new Map(allParentRows.map((r) => [r.id, r.parent_id]));
        let cursor: string | null = nextParent;
        const visited = new Set<string>([nodeId]);
        while (cursor) {
          if (visited.has(cursor)) {
            throw new SyllabusGraphError(
              "Updating parent_id would introduce a cycle.",
              400,
              "PARENT_CYCLE_FORBIDDEN"
            );
          }
          visited.add(cursor);
          cursor = parentLookup.get(cursor) ?? null;
        }
      }
      updates.push("parent_id = ?");
      params.push(nextParent);
    }

    if (input.subject_id !== undefined) {
      const nextSubject =
        typeof input.subject_id === "string" && input.subject_id.trim()
          ? input.subject_id.trim()
          : null;
      if (nextSubject) {
        const subjRow = await tx.queryOne<{ id: string }>(
          "SELECT id FROM subjects WHERE id = ?",
          [nextSubject]
        );
        if (!subjRow) {
          throw new SyllabusGraphError(
            "Referenced subject_id was not found.",
            404,
            "SUBJECT_NOT_FOUND"
          );
        }
      }
      updates.push("subject_id = ?");
      params.push(nextSubject);
    }

    if (input.weight !== undefined) {
      const n = Number(input.weight);
      if (!Number.isFinite(n) || n < 0) {
        throw new SyllabusGraphError(
          "weight must be a non-negative finite number.",
          400,
          "INVALID_WEIGHT"
        );
      }
      updates.push("weight = ?");
      params.push(n);
    }

    if (input.estimated_minutes !== undefined) {
      const n = Number(input.estimated_minutes);
      if (!Number.isFinite(n) || n < 1) {
        throw new SyllabusGraphError(
          "estimated_minutes must be at least 1.",
          400,
          "INVALID_ESTIMATED_MINUTES"
        );
      }
      updates.push("estimated_minutes = ?");
      params.push(Math.round(n));
    }

    if (input.order_index !== undefined) {
      const n = Number(input.order_index);
      if (!Number.isFinite(n)) {
        throw new SyllabusGraphError(
          "order_index must be a finite number.",
          400,
          "INVALID_ORDER_INDEX"
        );
      }
      updates.push("order_index = ?");
      params.push(Math.round(n));
    }

    if (input.maturity_level !== undefined) {
      const m = parseStrictMaturityLevel(input.maturity_level, "maturity_level");
      updates.push("maturity_level = ?");
      params.push(m);
    }

    if (input.study_percent !== undefined) {
      updates.push("study_percent = ?");
      params.push(clampPercent(input.study_percent, "study_percent"));
    }

    if (input.drill_reps !== undefined) {
      const n = Number(input.drill_reps);
      if (!Number.isFinite(n) || n < 0) {
        throw new SyllabusGraphError(
          "drill_reps must be a non-negative integer.",
          400,
          "INVALID_DRILL_REPS"
        );
      }
      updates.push("drill_reps = ?");
      params.push(Math.round(n));
    }

    if (input.accuracy_percent !== undefined) {
      updates.push("accuracy_percent = ?");
      params.push(clampPercent(input.accuracy_percent, "accuracy_percent"));
    }

    if (input.avg_sec_per_q !== undefined) {
      const n = Number(input.avg_sec_per_q);
      if (!Number.isFinite(n) || n < 0) {
        throw new SyllabusGraphError(
          "avg_sec_per_q must be a non-negative number.",
          400,
          "INVALID_AVG_SEC"
        );
      }
      updates.push("avg_sec_per_q = ?");
      params.push(Math.round(n * 100) / 100);
    }

    const ts = nowIso();
    if (updates.length > 0) {
      updates.push("updated_at = ?");
      params.push(ts, nodeId, trackId);
      await tx.execute(
        `UPDATE syllabus_nodes SET ${updates.join(", ")} WHERE id = ? AND track_id = ?`,
        params
      );
    }

    // Update strictly isolated stage_node_targets row when stageTarget is supplied
    if (input.stageTarget) {
      const stageId = (input.stageTarget.stageId || "").trim();
      if (!stageId) {
        throw new SyllabusGraphError(
          "stageTarget.stageId is required.",
          400,
          "MISSING_STAGE_ID"
        );
      }
      const stageRow = await tx.queryOne<{ id: string }>(
        "SELECT id FROM exam_stages WHERE id = ? AND track_id = ?",
        [stageId, trackId]
      );
      if (!stageRow) {
        throw new SyllabusGraphError(
          "Referenced stageId does not belong to this track.",
          404,
          "STAGE_NOT_FOUND"
        );
      }

      const existingTarget = await tx.queryOne<RawStageTargetRow>(
        "SELECT * FROM stage_node_targets WHERE stage_id = ? AND syllabus_node_id = ?",
        [stageId, nodeId]
      );

      const nextStageMaturity =
        input.stageTarget.stage_maturity_level !== undefined
          ? parseStrictMaturityLevel(
              input.stageTarget.stage_maturity_level,
              "stage_maturity_level"
            )
          : clampMaturityLevel(existingTarget?.stage_maturity_level, 0);

      const nextVerifiedPercent =
        input.stageTarget.stage_verified_percent !== undefined
          ? clampPercent(
              input.stageTarget.stage_verified_percent,
              "stage_verified_percent"
            )
          : existingTarget
            ? Number(existingTarget.stage_verified_percent ?? 0)
            : 0;

      const nextModality =
        input.stageTarget.required_modality?.trim() ||
        existingTarget?.required_modality ||
        "mcq_single";
      const nextBloom =
        input.stageTarget.target_bloom_level?.trim() ||
        existingTarget?.target_bloom_level ||
        "apply";
      const nextVerifiedAt =
        nextStageMaturity >= 3 || nextVerifiedPercent > 0
          ? ts
          : existingTarget?.last_verified_at ?? null;

      if (existingTarget) {
        await tx.execute(
          `UPDATE stage_node_targets
           SET required_modality = ?, target_bloom_level = ?,
               stage_maturity_level = ?, stage_verified_percent = ?,
               last_verified_at = ?
           WHERE id = ?`,
          [
            nextModality,
            nextBloom,
            nextStageMaturity,
            nextVerifiedPercent,
            nextVerifiedAt,
            existingTarget.id,
          ]
        );
        updatedStageTargetId = existingTarget.id;
      } else {
        const newTargetId = newId();
        await tx.execute(
          `INSERT INTO stage_node_targets (
            id, stage_id, syllabus_node_id, required_modality, target_bloom_level,
            stage_maturity_level, stage_verified_percent, last_verified_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newTargetId,
            stageId,
            nodeId,
            nextModality,
            nextBloom,
            nextStageMaturity,
            nextVerifiedPercent,
            nextVerifiedAt,
          ]
        );
        updatedStageTargetId = newTargetId;
      }
    }

    if (updates.length === 0 && !input.stageTarget) {
      throw new SyllabusGraphError(
        "Provide at least one node field or stageTarget to update.",
        400,
        "EMPTY_UPDATE"
      );
    }

    await recomputeTrackSupplyCountsAndRollupsInTx(tx, trackId);
  });

  return {
    updatedNodeId: nodeId,
    updatedStageTargetId,
    graph: await getTrackSyllabusGraph(trackId, db),
  };
}

export async function deleteSyllabusNodeOrEdge(
  params: { trackId: string; nodeId?: string; edgeId?: string },
  dbOverride?: DbClient
): Promise<{ deleted: boolean; graph: TrackSyllabusGraphResponse }> {
  const db = dbOverride ?? (await getDbClient());
  const trackId = (params.trackId || "").trim();
  await assertTrackExists(db, trackId);

  const nodeId = (params.nodeId || "").trim();
  const edgeId = (params.edgeId || "").trim();
  if (!nodeId && !edgeId) {
    throw new SyllabusGraphError(
      "nodeId or edgeId is required.",
      400,
      "MISSING_DELETE_ID"
    );
  }

  const deleted = await db.transaction(async (tx) => {
    let changes = 0;
    if (nodeId) {
      const res = await tx.execute(
        "DELETE FROM syllabus_nodes WHERE id = ? AND track_id = ?",
        [nodeId, trackId]
      );
      changes = res.changes;
    } else if (edgeId) {
      const res = await tx.execute(
        "DELETE FROM syllabus_node_edges WHERE id = ? AND track_id = ?",
        [edgeId, trackId]
      );
      changes = res.changes;
    }
    if (changes > 0) {
      await recomputeTrackSupplyCountsAndRollupsInTx(tx, trackId);
    }
    return changes > 0;
  });

  if (!deleted) {
    throw new SyllabusGraphError(
      nodeId ? "Syllabus node not found." : "Syllabus edge not found.",
      404,
      "NOT_FOUND"
    );
  }

  return {
    deleted: true,
    graph: await getTrackSyllabusGraph(trackId, db),
  };
}
