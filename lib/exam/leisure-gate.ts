import type Database from "better-sqlite3";
import { getDb, nowIso } from "@/lib/db";
import type { LeisureChallengeOffer } from "@/types/study-studio-v6-7";

export class LeisureGateError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "LEISURE_GATE_ERROR") {
    super(message);
    this.name = "LeisureGateError";
    this.status = status;
    this.code = code;
  }
}

interface GoalTrackRow {
  id: string;
  title: string;
}

interface CadenceDailyRow {
  id: string;
  scheduled_date: string;
  planned_minutes: number;
  actual_minutes: number;
  syllabus_node_ids_json: string;
  status: string;
}

interface SyllabusNodeRow {
  id: string;
  parent_id: string | null;
  title: string;
  description: string | null;
  node_kind: string;
  weight: number;
  maturity_level: number;
  order_index: number;
  updated_at: string;
}

function normalizeIsoDateStrict(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new LeisureGateError(
      `Invalid asOfDate "${raw}". Expected YYYY-MM-DD.`,
      400,
      "INVALID_DATE"
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  if (
    !Number.isFinite(ms) ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    throw new LeisureGateError(
      `Invalid calendar date "${raw}".`,
      400,
      "INVALID_DATE"
    );
  }
  return trimmed;
}

function parseNodeIdsJson(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (id): id is string => typeof id === "string" && id.trim().length > 0
    );
  } catch {
    return [];
  }
}

function buildStretchPrompts(params: {
  trackTitle: string;
  nodeTitle: string | null;
  nodeDescription: string | null;
  secondaryTopicTitle: string | null;
}): string[] {
  const topic = params.nodeTitle ?? params.trackTitle;
  const secondary = params.secondaryTopicTitle
    ? ` and ${params.secondaryTopicTitle}`
    : "";
  const contextHint = params.nodeDescription
    ? ` (${params.nodeDescription.slice(0, 120).trim()})`
    : "";

  return [
    `Evaluate & Critique (Bloom Level 5): Identify the single sharpest edge case or competing exception in "${topic}"${contextHint} and justify where the baseline rule breaks down.`,
    `Cross-Topic Synthesis (Bloom Level 6): Design one original exam-caliber scenario combining "${topic}"${secondary} in ${params.trackTitle}, naming the decisive distractor trap most candidates miss.`,
    `90-Second Closed-Book Thesis (Bloom Level 5–6): Deliver a concise spoken or written synthesis of "${topic}" that states the core rule, handles one steelmanned counterargument, and closes with a verification boundary.`,
  ];
}

/**
 * Evaluates the 100% daily cadence completion gate before unlocking an optional,
 * non-coercive Bloom Level 5–6 stretch synthesis challenge.
 */
export function evaluateLeisureGate(
  trackId: string,
  opts?: { asOfDate?: string },
  dbOverride?: Database.Database
): LeisureChallengeOffer {
  const db = dbOverride ?? getDb();
  const cleanTrackId = (trackId || "").trim();
  if (!cleanTrackId) {
    throw new LeisureGateError("trackId is required.", 400, "MISSING_TRACK_ID");
  }

  const track = db
    .prepare("SELECT id, title FROM goal_tracks WHERE id = ? LIMIT 1")
    .get(cleanTrackId) as GoalTrackRow | undefined;
  if (!track) {
    throw new LeisureGateError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }

  const hasExplicitDate =
    typeof opts?.asOfDate === "string" && opts.asOfDate.trim().length > 0;
  const targetDate = hasExplicitDate
    ? normalizeIsoDateStrict(opts!.asOfDate!)
    : nowIso().slice(0, 10);

  let activeDailyRows = db
    .prepare(
      `SELECT id, scheduled_date, planned_minutes, actual_minutes, syllabus_node_ids_json, status
       FROM cadence_blocks
       WHERE track_id = ?
         AND horizon = 'daily'
         AND scheduled_date = ?
         AND status != 'rolled_over'
       ORDER BY rowid ASC`
    )
    .all(cleanTrackId, targetDate) as CadenceDailyRow[];

  if (activeDailyRows.length === 0 && !hasExplicitDate) {
    activeDailyRows = db
      .prepare(
        `SELECT id, scheduled_date, planned_minutes, actual_minutes, syllabus_node_ids_json, status
         FROM cadence_blocks
         WHERE track_id = ?
           AND horizon = 'daily'
           AND status != 'rolled_over'
         ORDER BY scheduled_date DESC, rowid ASC`
      )
      .all(cleanTrackId) as CadenceDailyRow[];
  }

  const dailyBlocksTotal = activeDailyRows.length;
  const dailyBlocksCompleted = activeDailyRows.filter(
    (b) => b.status === "completed"
  ).length;

  let plannedDailyMinutes = 0;
  let completedDailyMinutes = 0;
  let remainingMinutes = 0;
  const dailyNodeIds = new Set<string>();

  for (const block of activeDailyRows) {
    const planned = Math.max(0, Math.round(Number(block.planned_minutes) || 0));
    const actual = Math.max(0, Math.round(Number(block.actual_minutes) || 0));
    plannedDailyMinutes += planned;

    if (block.status === "completed") {
      completedDailyMinutes += actual > 0 ? actual : planned;
    } else {
      completedDailyMinutes += Math.min(planned, actual);
      remainingMinutes += Math.max(0, planned - actual);
    }

    for (const nid of parseNodeIdsJson(block.syllabus_node_ids_json)) {
      dailyNodeIds.add(nid);
    }
  }

  let completionPercent = 0;
  if (dailyBlocksTotal > 0) {
    if (dailyBlocksCompleted >= dailyBlocksTotal) {
      completionPercent = 100;
    } else {
      completionPercent = Math.min(
        99,
        Math.round((dailyBlocksCompleted / dailyBlocksTotal) * 100)
      );
    }
  }

  const unlocked =
    dailyBlocksTotal > 0 && dailyBlocksCompleted >= dailyBlocksTotal;

  // Select highest-weight leaf node (preferring recently studied / daily-block nodes on tie)
  const allNodes = db
    .prepare(
      `SELECT id, parent_id, title, description, node_kind, weight, maturity_level, order_index, updated_at
       FROM syllabus_nodes
       WHERE track_id = ?`
    )
    .all(cleanTrackId) as SyllabusNodeRow[];

  const parentIds = new Set<string>();
  for (const node of allNodes) {
    if (node.parent_id) {
      parentIds.add(node.parent_id);
    }
  }
  const leafNodes = allNodes.filter((node) => !parentIds.has(node.id));
  const candidateNodes = leafNodes.length > 0 ? leafNodes : allNodes;

  candidateNodes.sort((a, b) => {
    const wa = Number.isFinite(a.weight) ? a.weight : 0;
    const wb = Number.isFinite(b.weight) ? b.weight : 0;
    if (wb !== wa) return wb - wa;

    const aDaily = dailyNodeIds.has(a.id) ? 1 : 0;
    const bDaily = dailyNodeIds.has(b.id) ? 1 : 0;
    if (bDaily !== aDaily) return bDaily - aDaily;

    const ma = Number(a.maturity_level ?? 0) > 0 ? 1 : 0;
    const mb = Number(b.maturity_level ?? 0) > 0 ? 1 : 0;
    if (mb !== ma) return mb - ma;

    if (b.updated_at !== a.updated_at) {
      return b.updated_at.localeCompare(a.updated_at);
    }
    return Number(a.order_index ?? 0) - Number(b.order_index ?? 0);
  });

  const topNode = candidateNodes[0] ?? null;
  const secondaryNode = candidateNodes[1] ?? null;

  const title = topNode
    ? `Optional Synthesis Stretch: ${topNode.title}`
    : `Optional Synthesis Stretch: ${track.title}`;

  const description = unlocked
    ? "100% of today's planned cadence blocks are complete. Explore an optional Bloom Level 5–6 synthesis challenge — or take a guilt-free rest to consolidate memory."
    : dailyBlocksTotal === 0
      ? "Schedule or generate today's daily cadence blocks first. Completing 100% of your daily plan unlocks this optional Bloom Level 5–6 synthesis stretch with zero penalty if skipped."
      : "Complete all remaining daily cadence blocks to unlock this optional Bloom Level 5–6 synthesis stretch. Zero streaks or penalties — rest is always respected.";

  return {
    trackId: cleanTrackId,
    unlocked,
    dailyBlocksTotal,
    dailyBlocksCompleted,
    completionPercent,
    plannedDailyMinutes,
    completedDailyMinutes,
    remainingMinutes,
    title,
    description,
    targetBloomLevel: "Bloom Level 5–6 (Evaluate & Synthesize)",
    estimatedMinutes: 15,
    recommendedNodeId: topNode?.id ?? null,
    recommendedNodeTitle: topNode?.title ?? null,
    challengePrompts: buildStretchPrompts({
      trackTitle: track.title,
      nodeTitle: topNode?.title ?? null,
      nodeDescription: topNode?.description ?? null,
      secondaryTopicTitle: secondaryNode?.title ?? null,
    }),
  };
}
