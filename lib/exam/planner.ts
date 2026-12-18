import { getDbClient } from "@/lib/db/client";
import { syncDueReviewStates } from "@/lib/exam/fsrs";
import type {
  DeadlineMode,
  ExamConfig,
  ExamProfile,
  FSRSNodeState,
  FSRSRecord,
  LearningNode,
  LeisureChallengeSuggestion,
  NextBestAction,
  NextBestActionItem,
  NodeEdge,
} from "@/lib/exam/types";

const DAY_MS = 86_400_000;
const DEFAULT_DAILY_TARGET_MINUTES = 90;
const MAX_QUEUE_ITEMS = 6;

interface ExamProfileRow {
  id: string;
  slug: string;
  name: string;
  conducting_body: string;
  cycle_year: number;
  exam_date: string | null;
  application_deadline: string | null;
  is_recurring: number;
  status: "draft" | "verified";
  config_json: string;
  created_at: string;
  updated_at: string;
}

interface NodeWithMasteryRow {
  id: string;
  exam_profile_id: string;
  parent_id: string | null;
  kind: "knowledge" | "competency";
  section_key: string;
  title: string;
  description: string;
  exam_weightage: number;
  required_bloom_level: string;
  estimated_minutes: number;
  sort_order: number;
  fsrs_state: FSRSNodeState | null;
  fsrs_stability: number | null;
  fsrs_difficulty: number | null;
  fsrs_elapsed_days: number | null;
  fsrs_scheduled_days: number | null;
  fsrs_reps: number | null;
  fsrs_lapses: number | null;
  fsrs_last_review_at: string | null;
  fsrs_next_review_at: string | null;
  fsrs_evidence_count: number | null;
  linked_chunk_count: number;
  conflict_count: number;
}

export function parseExamConfig(raw: string | null | undefined): ExamConfig {
  const defaults: ExamConfig = {
    delivery_mode: "offline_pen_paper",
    duration_minutes: 150,
    total_marks: 150,
    correct_marks: 1,
    wrong_penalty: 0.25,
    unanswered_penalty: 0.25,
    daily_target_minutes: DEFAULT_DAILY_TARGET_MINUTES,
    sections: [],
  };

  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<ExamConfig>;
    return {
      ...defaults,
      ...parsed,
      sections: Array.isArray(parsed.sections) ? parsed.sections : [],
      subjective_templates: Array.isArray(parsed.subjective_templates)
        ? parsed.subjective_templates
        : defaults.subjective_templates,
    };
  } catch {
    return defaults;
  }
}

export async function resolveExamProfile(
  examProfileId?: string | null
): Promise<(ExamProfile & { config: ExamConfig }) | null> {
  const db = await getDbClient();
  const trimmed = (examProfileId || "").trim();

  const row = trimmed
    ? ((await db.queryOne<ExamProfileRow>(
        "SELECT * FROM exam_profiles WHERE id = ? LIMIT 1",
        [trimmed]
      )) ?? undefined)
    : ((await db.queryOne<ExamProfileRow>(
        "SELECT * FROM exam_profiles WHERE slug = 'nlsat-llb-2027' LIMIT 1"
      )) ??
      (await db.queryOne<ExamProfileRow>(
        `SELECT * FROM exam_profiles
         ORDER BY CASE WHEN status = 'verified' THEN 0 ELSE 1 END,
                  created_at ASC
         LIMIT 1`
      )) ??
      undefined);

  if (!row) return null;

  const config = parseExamConfig(row.config_json);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    conducting_body: row.conducting_body,
    cycle_year: Number(row.cycle_year),
    exam_date: row.exam_date ?? null,
    application_deadline: row.application_deadline ?? null,
    is_recurring: Boolean(row.is_recurring),
    status: row.status,
    config_json: row.config_json,
    config,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Computes days remaining until the exam and maps to the calibrated deadline mode.
 */
export function computeDeadlineMode(
  examDate: string | null | undefined,
  nowDate?: Date
): { daysRemaining: number | null; mode: DeadlineMode } {
  const trimmed = (examDate || "").trim();
  if (!trimmed) {
    return { daysRemaining: null, mode: "normal" };
  }

  const now = nowDate ?? new Date();
  let rawDays: number;

  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const examUtcMidnight = Date.UTC(year, month - 1, day);
    const nowUtcMidnight = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate()
    );
    rawDays = Math.round((examUtcMidnight - nowUtcMidnight) / DAY_MS);
  } else {
    const targetMs = Date.parse(trimmed);
    if (!Number.isFinite(targetMs)) {
      return { daysRemaining: null, mode: "normal" };
    }
    rawDays = Math.ceil((targetMs - now.getTime()) / DAY_MS);
  }

  const daysRemaining = Math.max(0, rawDays);

  let mode: DeadlineMode;
  if (daysRemaining <= 1) {
    mode = "last_24_hours";
  } else if (daysRemaining <= 7) {
    mode = "last_7_days";
  } else if (daysRemaining <= 14) {
    mode = "final_revision";
  } else if (daysRemaining <= 60) {
    mode = "intensive";
  } else {
    mode = "normal";
  }

  return { daysRemaining, mode };
}

function mapNodeRow(row: NodeWithMasteryRow): LearningNode & {
  mastery: FSRSRecord;
} {
  const mastery: FSRSRecord = {
    node_id: row.id,
    state: row.fsrs_state ?? "untested",
    stability: Number(row.fsrs_stability ?? 0),
    difficulty: Number(row.fsrs_difficulty ?? 0),
    elapsed_days: Number(row.fsrs_elapsed_days ?? 0),
    scheduled_days: Number(row.fsrs_scheduled_days ?? 0),
    reps: Number(row.fsrs_reps ?? 0),
    lapses: Number(row.fsrs_lapses ?? 0),
    last_review_at: row.fsrs_last_review_at ?? null,
    next_review_at: row.fsrs_next_review_at ?? null,
    evidence_count: Number(row.fsrs_evidence_count ?? 0),
  };

  return {
    id: row.id,
    exam_profile_id: row.exam_profile_id,
    parent_id: row.parent_id,
    kind: row.kind,
    section_key: row.section_key,
    title: row.title,
    description: row.description,
    exam_weightage: Number(row.exam_weightage ?? 0),
    required_bloom_level: row.required_bloom_level,
    estimated_minutes: Math.max(5, Number(row.estimated_minutes ?? 30)),
    sort_order: Number(row.sort_order ?? 0),
    mastery,
    linked_chunk_count: Number(row.linked_chunk_count ?? 0),
    conflict_count: Number(row.conflict_count ?? 0),
  };
}

function parseStringArrayJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [];
  } catch {
    return [];
  }
}

export function isQuestionRowIncorrect(row: {
  is_correct?: unknown;
  ai_score: number | null;
  question_type?: string | null;
}): boolean | null {
  if (typeof row.is_correct === "number") {
    return row.is_correct === 0;
  }
  if (typeof row.is_correct === "boolean") {
    return !row.is_correct;
  }
  if (row.ai_score === null || row.ai_score === undefined) {
    return null;
  }
  const score = Number(row.ai_score);
  if (!Number.isFinite(score)) return null;
  if (score <= 0) return true;
  if (row.question_type !== "mcq" && score > 1 && score < 50) {
    return true;
  }
  return false;
}

async function loadDangerousMisconceptionCounts(
  examProfileId: string
): Promise<Map<string, number>> {
  const db = await getDbClient();
  const counts = new Map<string, number>();

  let hasIsCorrect = false;
  if (db.dialect === "sqlite") {
    const cols = await db.query<{ name: string }>(
      "PRAGMA table_info(evaluation_questions)"
    );
    hasIsCorrect = cols.some((c) => c.name === "is_correct");
  } else {
    const col = await db.queryOne<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'evaluation_questions'
         AND column_name = 'is_correct'
       LIMIT 1`
    );
    hasIsCorrect = Boolean(col);
  }

  const seenQuestionIds = new Set<string>();
  const qRows = await db.query<{
    id: string;
    node_ids_json: string | null;
    ai_score: number | null;
    question_type: string | null;
    confidence_level: string | null;
    is_correct?: unknown;
  }>(
    `SELECT eq.id,
            eq.node_ids_json,
            eq.ai_score,
            eq.question_type,
            eq.confidence_level
            ${hasIsCorrect ? ", eq.is_correct" : ""}
     FROM evaluation_questions eq
     LEFT JOIN evaluations e ON e.id = eq.evaluation_id
     WHERE COALESCE(eq.exam_profile_id, e.exam_profile_id) = ?
       AND LOWER(COALESCE(eq.confidence_level, '')) = 'high'`,
    [examProfileId]
  );

  for (const row of qRows) {
    seenQuestionIds.add(row.id);
    const incorrect = isQuestionRowIncorrect(row);
    if (incorrect !== true) continue;
    for (const nodeId of parseStringArrayJson(row.node_ids_json)) {
      counts.set(nodeId, (counts.get(nodeId) ?? 0) + 1);
    }
  }

  // Fallback for mock attempts whose items are stored solely in responses_json.
  const mockRows = await db.query<{ responses_json: string }>(
    `SELECT responses_json
     FROM exam_mock_attempts
     WHERE exam_profile_id = ?`,
    [examProfileId]
  );

  for (const mock of mockRows) {
    try {
      const parsed = JSON.parse(mock.responses_json || "[]");
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const qid =
          typeof rec.question_id === "string"
            ? rec.question_id
            : typeof rec.id === "string"
              ? rec.id
              : "";
        if (qid && seenQuestionIds.has(qid)) continue;
        const conf =
          typeof rec.confidence_level === "string"
            ? rec.confidence_level.toLowerCase()
            : "";
        const isCorrect = rec.is_correct;
        if (conf === "high" && isCorrect === false) {
          const nodeIds = Array.isArray(rec.node_ids)
            ? rec.node_ids.filter((n): n is string => typeof n === "string")
            : typeof rec.node_id === "string"
              ? [rec.node_id]
              : [];
          for (const nodeId of nodeIds) {
            counts.set(nodeId, (counts.get(nodeId) ?? 0) + 1);
          }
        }
      }
    } catch {
      // Ignore malformed JSON payloads
    }
  }

  return counts;
}

function getDeadlineWeightFactor(mode: DeadlineMode): {
  weightFactor: number;
  timeFactor: number;
  label: string;
} {
  switch (mode) {
    case "last_24_hours":
      return { weightFactor: 2.0, timeFactor: 0.5, label: "Last 24 Hours" };
    case "last_7_days":
      return { weightFactor: 1.75, timeFactor: 0.65, label: "Last 7 Days" };
    case "final_revision":
      return { weightFactor: 1.5, timeFactor: 0.75, label: "Final Revision" };
    case "intensive":
      return { weightFactor: 1.25, timeFactor: 0.9, label: "Intensive" };
    default:
      return { weightFactor: 1.0, timeFactor: 1.0, label: "Normal" };
  }
}

/**
 * Finds the root-most weak ('shaky' or 'untested') prerequisite node via `node_edges`.
 */
function findBlockingPrerequisite(
  targetNodeId: string,
  nodeMap: Map<string, LearningNode & { mastery: FSRSRecord }>,
  prereqsByTarget: Map<string, string[]>
): (LearningNode & { mastery: FSRSRecord }) | null {
  const visited = new Set<string>([targetNodeId]);
  const queue: Array<{ nodeId: string; depth: number }> = [];

  for (const pid of prereqsByTarget.get(targetNodeId) ?? []) {
    if (!visited.has(pid)) {
      visited.add(pid);
      queue.push({ nodeId: pid, depth: 1 });
    }
  }

  const weakCandidates: Array<{
    node: LearningNode & { mastery: FSRSRecord };
    depth: number;
  }> = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const node = nodeMap.get(current.nodeId);
    if (!node) continue;

    if (node.mastery.state === "shaky" || node.mastery.state === "untested") {
      weakCandidates.push({ node, depth: current.depth });
    }

    for (const parentPrereqId of prereqsByTarget.get(current.nodeId) ?? []) {
      if (!visited.has(parentPrereqId)) {
        visited.add(parentPrereqId);
        queue.push({ nodeId: parentPrereqId, depth: current.depth + 1 });
      }
    }
  }

  if (weakCandidates.length === 0) return null;

  // Surface the deepest foundational gap first, then highest exam weightage.
  weakCandidates.sort((a, b) => {
    if (b.depth !== a.depth) return b.depth - a.depth;
    if (b.node.exam_weightage !== a.node.exam_weightage) {
      return b.node.exam_weightage - a.node.exam_weightage;
    }
    return a.node.sort_order - b.node.sort_order;
  });

  return weakCandidates[0].node;
}

function buildLeisureChallenge(
  dailyTargetMinutes: number,
  todayActiveMinutes: number,
  dailyGoalMet: boolean,
  nodes: Array<LearningNode & { mastery: FSRSRecord }>
): LeisureChallengeSuggestion {
  const stretchPool = nodes
    .filter(
      (n) => n.mastery.state === "exam_ready" || n.mastery.state === "shaky"
    )
    .sort((a, b) => {
      const aReady = a.mastery.state === "exam_ready" ? 1 : 0;
      const bReady = b.mastery.state === "exam_ready" ? 1 : 0;
      if (bReady !== aReady) return bReady - aReady;
      if (b.exam_weightage !== a.exam_weightage) {
        return b.exam_weightage - a.exam_weightage;
      }
      return a.sort_order - b.sort_order;
    });

  const target = stretchPool[0] ?? nodes[0] ?? null;

  if (!dailyGoalMet) {
    const remaining = Math.max(
      1,
      Math.ceil(dailyTargetMinutes - todayActiveMinutes)
    );
    return {
      unlocked: false,
      title: "Stretch Challenge Locked Until Daily Goal Met",
      description: `Log ${remaining} more active study minute${remaining === 1 ? "" : "s"} today (${Math.round(todayActiveMinutes)}/${dailyTargetMinutes} min) to unlock an optional above-exam-difficulty synthesis challenge.`,
      recommended_node_id: null,
      difficulty_tier: "stretch_challenge",
    };
  }

  return {
    unlocked: true,
    title: target
      ? `Stretch Synthesis Challenge: ${target.title}`
      : "Stretch Synthesis Challenge",
    description: target
      ? `Daily target (${dailyTargetMinutes} min) met! Optional above-exam-difficulty synthesis & edge-case drill on "${target.title}" (${target.exam_weightage}% weightage).`
      : `Daily target (${dailyTargetMinutes} min) met! Optional above-exam-difficulty synthesis challenge unlocked.`,
    recommended_node_id: target?.id ?? null,
    difficulty_tier: "stretch_challenge",
  };
}

/**
 * Generates today's calm, ROI-ranked Next Best Action plan with prerequisite backtracking,
 * zero-backlog rebalancing, and the leisure-time difficulty gate.
 */
export async function buildNextBestActionPlan(
  examProfileId: string,
  nowDate?: Date
): Promise<NextBestAction> {
  const now = nowDate ?? new Date();
  const profile = await resolveExamProfile(examProfileId);
  if (!profile) {
    throw new Error(`Exam profile "${examProfileId}" not found.`);
  }

  await syncDueReviewStates(profile.id, now);

  const db = await getDbClient();
  const config = profile.config;
  const dailyTargetMinutes =
    typeof config.daily_target_minutes === "number" &&
    Number.isFinite(config.daily_target_minutes) &&
    config.daily_target_minutes > 0
      ? Math.round(config.daily_target_minutes)
      : DEFAULT_DAILY_TARGET_MINUTES;

  const { daysRemaining, mode: deadlineMode } = computeDeadlineMode(
    profile.exam_date,
    now
  );
  const { weightFactor, timeFactor, label: modeLabel } =
    getDeadlineWeightFactor(deadlineMode);

  const todayUtcStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  ).toISOString();

  const timeRow = await db.queryOne<{ total_sec: number }>(
    `SELECT COALESCE(SUM(active_seconds), 0) AS total_sec
     FROM time_events
     WHERE exam_profile_id = ?
       AND started_at >= ?`,
    [profile.id, todayUtcStart]
  );

  const todayActiveMinutes =
    Math.round(((Number(timeRow?.total_sec ?? 0) / 60) * 10)) / 10;
  const dailyGoalMet = todayActiveMinutes >= dailyTargetMinutes;

  const nodeRows = await db.query<NodeWithMasteryRow>(
    `SELECT n.*,
            m.state AS fsrs_state,
            m.stability AS fsrs_stability,
            m.difficulty AS fsrs_difficulty,
            m.elapsed_days AS fsrs_elapsed_days,
            m.scheduled_days AS fsrs_scheduled_days,
            m.reps AS fsrs_reps,
            m.lapses AS fsrs_lapses,
            m.last_review_at AS fsrs_last_review_at,
            m.next_review_at AS fsrs_next_review_at,
            m.evidence_count AS fsrs_evidence_count,
            COALESCE(l.chunk_cnt, 0) AS linked_chunk_count,
            COALESCE(l.conflict_cnt, 0) AS conflict_count
     FROM learning_nodes n
     LEFT JOIN node_mastery_fsrs m ON m.node_id = n.id
     LEFT JOIN (
       SELECT node_id,
              COUNT(*) AS chunk_cnt,
              SUM(CASE WHEN conflict_flag = 1 THEN 1 ELSE 0 END) AS conflict_cnt
       FROM node_chunk_links
       GROUP BY node_id
     ) l ON l.node_id = n.id
     WHERE n.exam_profile_id = ?
     ORDER BY n.sort_order ASC`,
    [profile.id]
  );

  const nodes = nodeRows.map(mapNodeRow);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const edges = await db.query<NodeEdge>(
    `SELECT e.id, e.from_node_id, e.to_node_id, e.relation_type
     FROM node_edges e
     JOIN learning_nodes fn ON fn.id = e.from_node_id
     JOIN learning_nodes tn ON tn.id = e.to_node_id
     WHERE fn.exam_profile_id = ?
       AND tn.exam_profile_id = ?
       AND e.relation_type = 'prerequisite'`,
    [profile.id, profile.id]
  );

  const prereqsByTarget = new Map<string, string[]>();
  const downstreamCount = new Map<string, number>();
  for (const edge of edges) {
    const list = prereqsByTarget.get(edge.to_node_id) ?? [];
    list.push(edge.from_node_id);
    prereqsByTarget.set(edge.to_node_id, list);
    downstreamCount.set(
      edge.from_node_id,
      (downstreamCount.get(edge.from_node_id) ?? 0) + 1
    );
  }

  const dangerousCounts = await loadDangerousMisconceptionCounts(profile.id);

  const candidates: Array<Omit<NextBestActionItem, "rank">> = [];
  const queuedNodeIds = new Set<string>();

  // Priority 1: Overdue review_due nodes -> quick drill (never multiplied by missed days).
  const reviewDueNodes = nodes
    .filter((n) => n.mastery.state === "review_due")
    .sort((a, b) => {
      const scoreA =
        a.exam_weightage * weightFactor +
        (dangerousCounts.get(a.id) ?? 0) * 15 +
        (a.kind === "competency" ? 4 : 0) -
        Math.min(a.mastery.stability, 30) * 0.2;
      const scoreB =
        b.exam_weightage * weightFactor +
        (dangerousCounts.get(b.id) ?? 0) * 15 +
        (b.kind === "competency" ? 4 : 0) -
        Math.min(b.mastery.stability, 30) * 0.2;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.sort_order - b.sort_order;
    });

  for (const node of reviewDueNodes) {
    queuedNodeIds.add(node.id);
    const dangerCount = dangerousCounts.get(node.id) ?? 0;
    const estMinutes = Math.max(
      5,
      Math.min(20, Math.round(node.estimated_minutes * 0.4 * timeFactor))
    );
    candidates.push({
      priority_reason: "overdue_review",
      node,
      recommended_activity: "quick_drill",
      prerequisite_node: null,
      headline: `Quick Recall Drill: ${node.title}`,
      rationale: `Scheduled FSRS review is due (${node.exam_weightage}% exam weightage). A crisp ${estMinutes}-minute recall check keeps retention above 90%.`,
      estimated_minutes: estMinutes,
      dangerous_misconception_count: dangerCount,
    });
  }

  // Priority 2: High-weightage shaky or Dangerous Misconception nodes with prerequisite backtracking.
  const shakyOrMisconceptionNodes = nodes
    .filter((n) => {
      if (queuedNodeIds.has(n.id)) return false;
      const dangerCount = dangerousCounts.get(n.id) ?? 0;
      return n.mastery.state === "shaky" || dangerCount > 0;
    })
    .sort((a, b) => {
      const scoreA =
        a.exam_weightage * weightFactor +
        (dangerousCounts.get(a.id) ?? 0) * 20 +
        (downstreamCount.get(a.id) ?? 0) * 5;
      const scoreB =
        b.exam_weightage * weightFactor +
        (dangerousCounts.get(b.id) ?? 0) * 20 +
        (downstreamCount.get(b.id) ?? 0) * 5;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.sort_order - b.sort_order;
    });

  for (const node of shakyOrMisconceptionNodes) {
    const prereq = findBlockingPrerequisite(node.id, nodeMap, prereqsByTarget);
    if (prereq && !queuedNodeIds.has(prereq.id)) {
      queuedNodeIds.add(prereq.id);
      const prereqDanger = dangerousCounts.get(prereq.id) ?? 0;
      const prereqEst = Math.max(
        10,
        Math.min(30, Math.round(prereq.estimated_minutes * timeFactor))
      );
      candidates.push({
        priority_reason: "prerequisite_gap",
        node: prereq,
        recommended_activity: "remediate_prerequisite",
        prerequisite_node: prereq,
        headline: `Remediate Prerequisite: ${prereq.title}`,
        rationale: `Foundational prerequisite for "${node.title}" (${node.exam_weightage}% weightage). "${prereq.title}" is ${prereq.mastery.state} — lock this in before revisiting "${node.title}".`,
        estimated_minutes: prereqEst,
        dangerous_misconception_count: prereqDanger,
      });
    }

    if (!queuedNodeIds.has(node.id)) {
      queuedNodeIds.add(node.id);
      const dangerCount = dangerousCounts.get(node.id) ?? 0;
      const estMinutes = Math.max(
        10,
        Math.min(35, Math.round(node.estimated_minutes * timeFactor))
      );
      const activity =
        dangerCount > 0 || (node.linked_chunk_count ?? 0) > 0
          ? "revise_source"
          : "quick_drill";
      candidates.push({
        priority_reason: "shaky_or_misconception",
        node,
        recommended_activity: activity,
        prerequisite_node: prereq ?? null,
        headline:
          dangerCount > 0
            ? `Resolve Dangerous Misconception: ${node.title}`
            : `Strengthen Shaky Node: ${node.title}`,
        rationale:
          dangerCount > 0
            ? `${dangerCount} high-confidence incorrect response${dangerCount === 1 ? "" : "s"} detected (${node.exam_weightage}% exam weightage). Reconcile the exact principle before re-drilling.`
            : `Currently shaky with ${node.exam_weightage}% exam weightage. Focused practice converts this into reliable exam-ready marks.`,
        estimated_minutes: estMinutes,
        dangerous_misconception_count: dangerCount,
      });
    }
  }

  // Priority 3: High-weightage untested nodes -> suggest Test-Out first.
  const untestedNodes = nodes
    .filter((n) => !queuedNodeIds.has(n.id) && n.mastery.state === "untested")
    .sort((a, b) => {
      const scoreA =
        a.exam_weightage * weightFactor + (a.kind === "competency" ? 3 : 0);
      const scoreB =
        b.exam_weightage * weightFactor + (b.kind === "competency" ? 3 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.sort_order - b.sort_order;
    });

  for (const node of untestedNodes) {
    queuedNodeIds.add(node.id);
    const estMinutes = Math.max(
      8,
      Math.min(15, Math.round(node.estimated_minutes * 0.35 * timeFactor))
    );
    candidates.push({
      priority_reason: "untested_high_weightage",
      node,
      recommended_activity: "test_out",
      prerequisite_node: null,
      headline: `Test Out: ${node.title}`,
      rationale: `Untested topic (${node.exam_weightage}% weightage). Take a 3–5 question diagnostic first—skip redundant reading if you score >= 75%.`,
      estimated_minutes: estMinutes,
      dangerous_misconception_count: dangerousCounts.get(node.id) ?? 0,
    });
  }

  // Anti-Backlog Rule: keep today's queue calm and bounded to today's capacity.
  const selected: NextBestActionItem[] = [];
  let cumulativeMinutes = 0;

  for (const item of candidates) {
    if (selected.length >= MAX_QUEUE_ITEMS) break;
    if (
      selected.length > 0 &&
      cumulativeMinutes + item.estimated_minutes > dailyTargetMinutes
    ) {
      break;
    }
    cumulativeMinutes += item.estimated_minutes;
    selected.push({
      ...item,
      rank: selected.length + 1,
    });
  }

  let rebalancedNotice: string | null = null;
  if (
    candidates.length > selected.length ||
    reviewDueNodes.length > 2 ||
    deadlineMode !== "normal"
  ) {
    const remainingText =
      daysRemaining !== null
        ? `${daysRemaining} day${daysRemaining === 1 ? "" : "s"} remaining (${modeLabel})`
        : `${modeLabel} pace`;
    rebalancedNotice = `Calm ROI queue balanced for ${remainingText} within your ${dailyTargetMinutes}-min daily target — no punitive overdue backlog.`;
  }

  const leisureChallenge = buildLeisureChallenge(
    dailyTargetMinutes,
    todayActiveMinutes,
    dailyGoalMet,
    nodes
  );

  return {
    exam_profile_id: profile.id,
    exam_name: profile.name,
    exam_date: profile.exam_date,
    days_remaining: daysRemaining,
    deadline_mode: deadlineMode,
    daily_target_minutes: dailyTargetMinutes,
    today_active_minutes: todayActiveMinutes,
    daily_goal_met: dailyGoalMet,
    rebalanced_notice: rebalancedNotice,
    primary_action: selected[0] ?? null,
    queue: selected,
    leisure_challenge: leisureChallenge,
  };
}
