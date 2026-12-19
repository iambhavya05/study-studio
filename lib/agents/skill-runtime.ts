import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { hasConfiguredApiKey } from "@/lib/ai/provider";
import { resolveGeminiApiKey } from "@/lib/ai/quota";
import { getSetting, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { computeCutoffRoiSummary } from "@/lib/exam/cutoff-roi";
import { proposeDynamicPivots } from "@/lib/exam/dynamic-pivot";
import { evaluateCriticalRisks } from "@/lib/exam/effort-ledger";
import { getTrackPrepOverview } from "@/lib/exam/prep-planner";
import type { FairReviewFactors, PivotStrategy } from "@/types/study-studio-v6-6";
import {
  COACHING_SKILL_META,
  COACHING_SKILL_SLUGS,
  ERROR_BUCKET_META,
  type CoachingSkillActionItem,
  type CoachingSkillManifest,
  type CoachingSkillOutput,
  type CoachingSkillRunRecord,
  type CoachingSkillSlug,
  type ErrorBucket,
} from "@/types/study-studio-v6-7";

const FAST_GEMINI_MODEL = "gemini-helium";
const REASONING_GEMINI_MODEL = "gemini-4-carbon";

const VALID_SLUGS = new Set<CoachingSkillSlug>(COACHING_SKILL_SLUGS);
const VALID_PRIORITIES = new Set<CoachingSkillActionItem["priority"]>([
  "high",
  "medium",
  "low",
]);

export class CoachingSkillError extends Error {
  status: number;
  code: string;

  constructor(
    message: string,
    status = 400,
    code = "COACHING_SKILL_ERROR"
  ) {
    super(message);
    this.name = "CoachingSkillError";
    this.status = status;
    this.code = code;
  }
}

export function isCoachingSkillSlug(val: unknown): val is CoachingSkillSlug {
  return (
    typeof val === "string" && VALID_SLUGS.has(val as CoachingSkillSlug)
  );
}

function resolveSkillsDirectory(): string {
  const cwdCandidate = path.join(process.cwd(), "lib", "agents", "skills");
  if (fs.existsSync(cwdCandidate)) {
    return cwdCandidate;
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir, "skills");
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseYamlPrimitive(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "null" || trimmed === "~") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return unquoteYamlScalar(trimmed);
    }
  }
  return unquoteYamlScalar(trimmed);
}

interface FrontmatterLine {
  indent: number;
  text: string;
}

function parseYamlBlock(
  lines: FrontmatterLine[],
  startIndex: number,
  minIndent: number
): { value: unknown; nextIndex: number } {
  let i = startIndex;
  while (i < lines.length && !lines[i].text.trim()) {
    i += 1;
  }
  if (i >= lines.length || lines[i].indent < minIndent) {
    return { value: {}, nextIndex: i };
  }

  const first = lines[i];
  if (first.text.trimStart().startsWith("- ")) {
    const arr: unknown[] = [];
    const listIndent = first.indent;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.text.trim()) {
        i += 1;
        continue;
      }
      if (line.indent < listIndent) break;
      const trimmed = line.text.trimStart();
      if (!trimmed.startsWith("- ")) break;
      const afterDash = trimmed.slice(2).trim();
      if (!afterDash) {
        const nested = parseYamlBlock(lines, i + 1, listIndent + 1);
        arr.push(nested.value);
        i = nested.nextIndex;
        continue;
      }
      const colonIdx = afterDash.indexOf(":");
      if (colonIdx > 0 && !afterDash.startsWith("{") && !afterDash.startsWith("[")) {
        const obj: Record<string, unknown> = {};
        const key = unquoteYamlScalar(afterDash.slice(0, colonIdx));
        const rest = afterDash.slice(colonIdx + 1).trim();
        if (rest) {
          obj[key] = parseYamlPrimitive(rest);
          i += 1;
        } else {
          const nested = parseYamlBlock(lines, i + 1, listIndent + 2);
          obj[key] = nested.value;
          i = nested.nextIndex;
        }
        while (i < lines.length) {
          const sub = lines[i];
          if (!sub.text.trim()) {
            i += 1;
            continue;
          }
          if (sub.indent <= listIndent) break;
          const subTrimmed = sub.text.trim();
          const subColon = subTrimmed.indexOf(":");
          if (subColon <= 0) break;
          const subKey = unquoteYamlScalar(subTrimmed.slice(0, subColon));
          const subRest = subTrimmed.slice(subColon + 1).trim();
          if (subRest) {
            obj[subKey] = parseYamlPrimitive(subRest);
            i += 1;
          } else {
            const nested = parseYamlBlock(lines, i + 1, sub.indent + 1);
            obj[subKey] = nested.value;
            i = nested.nextIndex;
          }
        }
        arr.push(obj);
      } else {
        arr.push(parseYamlPrimitive(afterDash));
        i += 1;
      }
    }
    return { value: arr, nextIndex: i };
  }

  const obj: Record<string, unknown> = {};
  const mapIndent = first.indent;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.text.trim()) {
      i += 1;
      continue;
    }
    if (line.indent < mapIndent) break;
    const trimmed = line.text.trim();
    if (trimmed.startsWith("#")) {
      i += 1;
      continue;
    }
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) {
      i += 1;
      continue;
    }
    const key = unquoteYamlScalar(trimmed.slice(0, colonIdx));
    const rest = trimmed.slice(colonIdx + 1).trim();
    if (rest === "|" || rest === ">") {
      const blockLines: string[] = [];
      const contentStart = i + 1;
      let j = contentStart;
      let contentIndent: number | null = null;
      while (j < lines.length) {
        const sub = lines[j];
        if (!sub.text.trim()) {
          blockLines.push("");
          j += 1;
          continue;
        }
        if (sub.indent <= mapIndent) break;
        if (contentIndent === null) contentIndent = sub.indent;
        blockLines.push(sub.text.slice(Math.min(contentIndent, sub.indent)));
        j += 1;
      }
      obj[key] =
        rest === ">"
          ? blockLines.join(" ").replace(/\s+/g, " ").trim()
          : blockLines.join("\n").trim();
      i = j;
    } else if (rest) {
      // Check if value starts a multi-line JSON snippet
      if (
        (rest.startsWith("{") && !rest.endsWith("}")) ||
        (rest.startsWith("[") && !rest.endsWith("]"))
      ) {
        const jsonBuf = [rest];
        let j = i + 1;
        while (j < lines.length) {
          const sub = lines[j];
          if (sub.indent <= mapIndent && !sub.text.trim().startsWith("}") && !sub.text.trim().startsWith("]")) {
            break;
          }
          jsonBuf.push(sub.text.trim());
          j += 1;
          const joined = jsonBuf.join("\n");
          try {
            obj[key] = JSON.parse(joined);
            i = j;
            break;
          } catch {
            // continue accumulating lines
          }
        }
        if (!(key in obj)) {
          obj[key] = parseYamlPrimitive(rest);
          i += 1;
        }
      } else {
        obj[key] = parseYamlPrimitive(rest);
        i += 1;
      }
    } else {
      const nested = parseYamlBlock(lines, i + 1, mapIndent + 1);
      obj[key] = nested.value;
      i = nested.nextIndex;
    }
  }
  return { value: obj, nextIndex: i };
}

function parseSkillMarkdown(
  rawMarkdown: string,
  expectedSlug: CoachingSkillSlug,
  filePath: string
): CoachingSkillManifest {
  const normalized = rawMarkdown.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    throw new CoachingSkillError(
      `Skill playbook "${expectedSlug}" is missing valid YAML frontmatter.`,
      500,
      "INVALID_SKILL_FRONTMATTER"
    );
  }

  const frontmatterRaw = match[1];
  const bodyMarkdown = match[2].trim();

  const lines: FrontmatterLine[] = frontmatterRaw
    .split("\n")
    .filter((l) => !l.trim().startsWith("#"))
    .map((l) => ({
      indent: l.length - l.trimStart().length,
      text: l,
    }));

  const parsedRoot = parseYamlBlock(lines, 0, 0).value;
  if (!parsedRoot || typeof parsedRoot !== "object" || Array.isArray(parsedRoot)) {
    throw new CoachingSkillError(
      `Skill playbook "${expectedSlug}" frontmatter did not parse to an object.`,
      500,
      "INVALID_SKILL_FRONTMATTER"
    );
  }

  const fm = parsedRoot as Record<string, unknown>;
  const slugRaw = typeof fm.slug === "string" ? fm.slug.trim() : expectedSlug;
  if (!isCoachingSkillSlug(slugRaw) || slugRaw !== expectedSlug) {
    throw new CoachingSkillError(
      `Skill playbook "${expectedSlug}" has mismatched slug "${slugRaw}".`,
      500,
      "INVALID_SKILL_SLUG"
    );
  }

  const meta = COACHING_SKILL_META[expectedSlug];
  const name =
    typeof fm.name === "string" && fm.name.trim()
      ? fm.name.trim()
      : meta.name;
  const triggerBoundary =
    typeof fm.trigger_boundary === "string" && fm.trigger_boundary.trim()
      ? fm.trigger_boundary.trim()
      : meta.roleSummary;
  const modelTierRaw =
    typeof fm.model_tier === "string" ? fm.model_tier.trim() : meta.modelTier;
  const model_tier: "fast" | "reasoning" =
    modelTierRaw === "reasoning" ? "reasoning" : "fast";

  const output_schema =
    fm.output_schema &&
    typeof fm.output_schema === "object" &&
    !Array.isArray(fm.output_schema)
      ? (fm.output_schema as Record<string, unknown>)
      : {};

  return {
    slug: expectedSlug,
    name,
    trigger_boundary: triggerBoundary,
    model_tier,
    output_schema,
    bodyMarkdown,
    filePath: filePath.replace(/\\/g, "/"),
  };
}

export function loadCoachingSkillManifest(
  slug: CoachingSkillSlug
): CoachingSkillManifest {
  if (!isCoachingSkillSlug(slug)) {
    throw new CoachingSkillError(
      `Unknown coaching skill slug "${String(slug)}".`,
      400,
      "INVALID_SKILL_SLUG"
    );
  }
  const skillsDir = resolveSkillsDirectory();
  const absPath = path.join(skillsDir, `${slug}.md`);
  if (!fs.existsSync(absPath)) {
    throw new CoachingSkillError(
      `Coaching skill playbook "${slug}.md" not found.`,
      404,
      "SKILL_PLAYBOOK_NOT_FOUND"
    );
  }
  const raw = fs.readFileSync(absPath, "utf-8");
  const relPath = path.relative(process.cwd(), absPath) || absPath;
  return parseSkillMarkdown(raw, slug, relPath);
}

export function listCoachingSkillManifests(): CoachingSkillManifest[] {
  return COACHING_SKILL_SLUGS.map((slug) => loadCoachingSkillManifest(slug));
}

interface GoalTrackRow {
  id: string;
  title: string;
  objective_statement: string;
  target_date: string | null;
  daily_minutes: number;
  config_json: string;
}

interface SyllabusNodeRow {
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

interface ExamStageRow {
  id: string;
  title: string;
  stage_kind: string;
  stage_date: string | null;
  duration_minutes: number | null;
  gate_rules_json: string;
  order_index: number;
}

interface ExamSectionRow {
  id: string;
  stage_id: string;
  subject_id: string | null;
  title: string;
  modalities_json: string;
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes: number | null;
  scoring_rules_json: string;
  is_optional: number;
  is_exempt: number;
  order_index: number;
}

interface PaperCraftRow {
  id: string;
  stage_id: string | null;
  mock_attempt_id: string | null;
  pass1_seconds: number;
  pass2_seconds: number;
  pass3_seconds: number;
  sure_shot_count: number;
  sure_shot_correct: number;
  fifty_fifty_count: number;
  fifty_fifty_correct: number;
  wild_guess_count: number;
  wild_guess_correct: number;
  blank_count: number;
  blank_penalty_marks_lost: number;
  negative_marks_lost: number;
  ev_delta_fifty_fifty: number;
  dangerous_misconceptions_count: number;
  avg_sec_per_q: number;
  exam_benchmark_sec_per_q: number;
  created_at: string;
}

interface CorrectiveActionRow {
  id: string;
  track_id: string;
  stage_id: string | null;
  syllabus_node_id: string | null;
  source_attempt_id: string | null;
  error_bucket: string;
  root_cause_note: string;
  remediation_plan_json: string;
  deadline_date: string | null;
  status: string;
  verification_evidence_id: string | null;
  created_at: string;
  closed_at: string | null;
  node_title?: string | null;
}

interface CaEntryRow {
  id: string;
  subject_id: string;
  issue_thread_id: string | null;
  event_date: string;
  publication_name: string;
  headline: string;
  theme: string;
  summary_markdown: string;
  relevance: string;
  status: string;
}

interface CaThreadRow {
  id: string;
  subject_id: string;
  title: string;
  theme: string;
  first_date: string;
  latest_date: string;
  entry_count: number;
}

interface CadenceBlockRow {
  id: string;
  horizon: string;
  block_kind: string;
  effort_bucket: string;
  scheduled_date: string;
  planned_minutes: number;
  actual_minutes: number;
  syllabus_node_ids_json: string;
  status: string;
  yield_delta_json: string;
}

interface FsrsJoinedRow {
  node_id: string;
  title: string;
  state: string;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  last_review_at: string | null;
  next_review_at: string | null;
}

interface MockAttemptRow {
  id: string;
  stage_id: string | null;
  mode: string;
  raw_score: number | null;
  scaled_score: number | null;
  max_score: number | null;
  qualified: number | null;
  section_breakdown_json: string;
  duration_used_sec: number | null;
  created_at: string;
}

function round2(n: number): number {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) || r === 0 ? 0 : r;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  const arr = safeJsonParse<unknown[]>(raw, []);
  return Array.isArray(arr)
    ? arr.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
}

async function loadTrackOrThrow(trackId: string): Promise<GoalTrackRow> {
  const cleanId = (trackId || "").trim();
  if (!cleanId) {
    throw new CoachingSkillError("trackId is required.", 400, "MISSING_TRACK_ID");
  }
  const db = await getDbClient();
  const track = await db.queryOne<GoalTrackRow>(
    "SELECT * FROM goal_tracks WHERE id = ? LIMIT 1",
    [cleanId]
  );
  if (!track) {
    throw new CoachingSkillError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }
  return track;
}

async function getTrackSubjectIds(trackId: string): Promise<string[]> {
  const db = await getDbClient();
  const rows = await db.query<{ subject_id: string }>(
    `SELECT DISTINCT subject_id FROM (
        SELECT subject_id FROM track_subjects WHERE track_id = ?
        UNION
        SELECT subject_id FROM exam_sections WHERE track_id = ? AND subject_id IS NOT NULL
        UNION
        SELECT subject_id FROM syllabus_nodes WHERE track_id = ? AND subject_id IS NOT NULL
      )`,
    [trackId, trackId, trackId]
  );
  return rows.map((r) => r.subject_id).filter(Boolean);
}

function buildLeafNodes(allNodes: SyllabusNodeRow[]): {
  leafNodes: SyllabusNodeRow[];
  nodeById: Map<string, SyllabusNodeRow>;
} {
  const parentIds = new Set<string>();
  const nodeById = new Map<string, SyllabusNodeRow>();
  for (const n of allNodes) {
    nodeById.set(n.id, n);
    if (n.parent_id && n.parent_id !== n.id) {
      parentIds.add(n.parent_id);
    }
  }
  const leafNodes = allNodes.filter((n) => !parentIds.has(n.id));
  return { leafNodes: leafNodes.length > 0 ? leafNodes : allNodes, nodeById };
}

async function runCutoffNavigatorDeterministic(
  track: GoalTrackRow,
  manifest: CoachingSkillManifest,
  overrides: Record<string, unknown>
): Promise<{ output: CoachingSkillOutput; snapshot: Record<string, unknown> }> {
  const focusStageId =
    typeof overrides.focusStageId === "string" && overrides.focusStageId.trim()
      ? overrides.focusStageId.trim()
      : null;
  const asOfDate =
    typeof overrides.asOfDate === "string" && overrides.asOfDate.trim()
      ? overrides.asOfDate.trim()
      : undefined;

  const [summary, risks] = await Promise.all([
    computeCutoffRoiSummary(track.id, {
      focusStageId,
      asOfDate,
    }),
    evaluateCriticalRisks(track.id, { asOfDate }),
  ]);
  const openRisks = risks.filter((r) => r.status === "open");
  const openRiskByNodeId = new Map<string, string[]>();
  for (const risk of openRisks) {
    if (risk.syllabus_node_id) {
      const list = openRiskByNodeId.get(risk.syllabus_node_id) ?? [];
      list.push(risk.title);
      openRiskByNodeId.set(risk.syllabus_node_id, list);
    }
  }

  // Pick 2-3 subjects/nodes unlocking fastest +15 marks toward Cut-Off + Buffer
  const targetGainGoal =
    summary.overallMargin !== null && summary.overallMargin < 0
      ? Math.max(15, Math.min(35, Math.ceil(Math.abs(summary.overallMargin))))
      : 15;

  const candidates = summary.topRoiNodes.filter(
    (n) => n.effectiveStageMaturity < 4 || openRiskByNodeId.has(n.nodeId)
  );
  const pool = candidates.length > 0 ? candidates : summary.topRoiNodes;

  const selected: typeof pool = [];
  let cumulativeGain = 0;
  for (const node of pool) {
    if (selected.length >= 3) break;
    selected.push(node);
    cumulativeGain = round2(cumulativeGain + Math.max(0, node.expectedMarksGain));
    if (selected.length >= 2 && cumulativeGain >= targetGainGoal) {
      break;
    }
  }

  const recommendations: CoachingSkillActionItem[] = selected.map((node, idx) => {
    const nodeRisks = openRiskByNodeId.get(node.nodeId) ?? [];
    const supplyNote =
      node.sourceCount === 0
        ? " Supply gap detected (0 linked sources): attach 1 concise source before drilling."
        : "";
    const prereqNote =
      node.promotedForPrerequisiteOfNodeIds.length > 0
        ? ` Unblocks ${node.promotedForPrerequisiteOfNodeIds.length} downstream topic(s).`
        : "";
    const riskNote =
      nodeRisks.length > 0 ? ` Mitigates risk: ${nodeRisks[0]}.` : "";

    return {
      title: `${node.parentTitle ? `${node.parentTitle} -> ` : ""}${node.title}`,
      rationale: `Maturity M${node.effectiveStageMaturity}/4, weight ${node.weight}, ROI ${node.roiScore}.${prereqNote}${riskNote}${supplyNote}`.trim(),
      priority: idx === 0 ? "high" : idx === 1 ? "high" : "medium",
      nodeId: node.nodeId,
      estimatedMinutes: Math.max(30, Math.round(node.estimatedHours * 60)),
      expectedMarksGain: node.expectedMarksGain,
    };
  });

  if (recommendations.length === 0) {
    recommendations.push({
      title: "Add or Hydrate Syllabus Nodes",
      rationale:
        "No syllabus leaf nodes were found on this track yet. Hydrate an exam catalog or add topic weights to compute ROI pathways.",
      priority: "high",
      nodeId: null,
      estimatedMinutes: 20,
      expectedMarksGain: 0,
    });
  }

  const qualifyingRisk = openRisks.find(
    (r) => r.risk_kind === "qualifying_gate_floor"
  );
  const marginLabel =
    summary.overallMargin === null
      ? "target uncalibrated"
      : summary.overallMargin >= 0
        ? `+${summary.overallMargin} pts above buffer`
        : `${summary.overallMargin} pts vs target + buffer`;

  const headline =
    selected.length > 0
      ? `Unlock +${round2(cumulativeGain)} marks via ${selected.length} high-ROI ${selected.length === 1 ? "node" : "nodes"} (${marginLabel})`
      : `Calibrate syllabus nodes to map your +15 mark cut-off path`;

  const summaryText = [
    `Projected ${summary.overallProjectedScore}${summary.overallTargetScore !== null ? ` / ${summary.overallTargetScore}` : ""} (${marginLabel}).`,
    selected.length > 0
      ? `Focusing strictly on ${selected.map((s) => `"${s.title}"`).join(", ")} gives the steepest marks-per-hour return (~+${round2(cumulativeGain)} potential marks).`
      : "No scored leaf nodes exist yet on this track.",
    qualifyingRisk
      ? `Important gate check: ${qualifyingRisk.title} — secure the qualifying floor early alongside merit topics.`
      : openRisks.length > 0
        ? `${openRisks.length} open critical risk(s) factored into this shortlist without adding extra workload.`
        : "Zero open qualifying risks — steady execution keeps you ahead of the curve.",
  ].join(" ");

  const nextSteps = selected.map((node, i) => {
    const mins = Math.max(30, Math.round(node.estimatedHours * 60));
    if (node.sourceCount === 0) {
      return `Step ${i + 1}: Ingest 1 authoritative source for "${node.title}", then run a ${Math.min(45, mins)}-min active recall + verification drill (+${node.expectedMarksGain} est. marks).`;
    }
    return `Step ${i + 1}: Run a ${Math.min(60, mins)}-min targeted consolidation + drill block on "${node.title}" to lift M${node.effectiveStageMaturity} -> M${Math.min(4, node.effectiveStageMaturity + 1)} (+${node.expectedMarksGain} est. marks).`;
  });
  if (nextSteps.length === 0) {
    nextSteps.push(
      "Import your target exam syllabus or add 3–5 weighted topics to activate Cut-Off ROI tracking."
    );
  }

  const output: CoachingSkillOutput = {
    skillSlug: "cutoff-navigator",
    skillName: manifest.name,
    headline,
    summary: summaryText,
    recommendations,
    metricsSnapshot: {
      overallProjectedScore: summary.overallProjectedScore,
      overallTargetScore: summary.overallTargetScore,
      overallMargin: summary.overallMargin,
      targetBufferGain: round2(cumulativeGain),
      selectedSubjectsCount: selected.length,
      openCriticalRisksCount: openRisks.length,
    },
    nextSteps,
    modelUsed: "deterministic",
    mode: "deterministic",
    generatedAt: nowIso(),
  };

  return {
    output,
    snapshot: {
      overallProjectedScore: summary.overallProjectedScore,
      overallTargetScore: summary.overallTargetScore,
      overallMargin: summary.overallMargin,
      topNodeIds: selected.map((n) => n.nodeId),
      openRisksCount: openRisks.length,
    },
  };
}

async function parseFairFactorsFromOverridesOrDb(
  trackId: string,
  overrides: Record<string, unknown>
): Promise<Partial<FairReviewFactors>> {
  if (
    overrides.fairReviewFactors &&
    typeof overrides.fairReviewFactors === "object" &&
    !Array.isArray(overrides.fairReviewFactors)
  ) {
    return overrides.fairReviewFactors as Partial<FairReviewFactors>;
  }
  const db = await getDbClient();
  const row = await db.queryOne<{ fair_review_factors_json: string }>(
    `SELECT orv.fair_review_factors_json
       FROM objective_revisions orv
       JOIN objectives obj ON obj.id = orv.objective_id
       WHERE obj.track_id = ?
       ORDER BY orv.approved_at DESC
       LIMIT 1`,
    [trackId]
  );
  return safeJsonParse<Partial<FairReviewFactors>>(
    row?.fair_review_factors_json,
    {}
  );
}

function isFactorFlagged(val: unknown): boolean {
  if (typeof val === "boolean") return val;
  if (val && typeof val === "object" && "selected" in val) {
    return Boolean((val as { selected?: unknown }).selected);
  }
  return false;
}

async function runDynamicPivotCoachDeterministic(
  track: GoalTrackRow,
  manifest: CoachingSkillManifest,
  overrides: Record<string, unknown>
): Promise<{ output: CoachingSkillOutput; snapshot: Record<string, unknown> }> {
  const triggerReason =
    typeof overrides.triggerReason === "string" ? overrides.triggerReason : undefined;
  const asOfDate =
    typeof overrides.asOfDate === "string" ? overrides.asOfDate : undefined;

  const [bundle, fairFactors] = await Promise.all([
    proposeDynamicPivots(track.id, { triggerReason, asOfDate }),
    parseFairFactorsFromOverridesOrDb(track.id, overrides),
  ]);
  const flaggedFactors = (
    [
      ["effort", "Effort & Consistency"],
      ["capability", "Skill / Concept Mastery"],
      ["resources", "Missing Sources"],
      ["externalDependencies", "External Dependencies"],
      ["objectiveClarity", "Scope Clarity"],
      ["changedCircumstances", "Changed Week / Schedule"],
    ] as const
  )
    .filter(([key]) => isFactorFlagged(fairFactors[key]))
    .map(([, label]) => label);

  const {
    weeklyCompletionRate,
    openCriticalRiskCount,
    overallMargin,
    pendingNoticeDiffCount,
    rolledOverCount,
  } = bundle.telemetrySnapshot;

  let recommendedStrategy: PivotStrategy = "reallocate";
  if (
    isFactorFlagged(fairFactors.changedCircumstances) ||
    isFactorFlagged(fairFactors.externalDependencies) ||
    rolledOverCount >= 3 ||
    pendingNoticeDiffCount > 0
  ) {
    recommendedStrategy = "re_sequence";
  } else if (
    weeklyCompletionRate < 0.8 ||
    isFactorFlagged(fairFactors.objectiveClarity) ||
    isFactorFlagged(fairFactors.effort)
  ) {
    recommendedStrategy = "compress";
  } else if (
    openCriticalRiskCount > 0 ||
    (overallMargin !== null && overallMargin < 0) ||
    isFactorFlagged(fairFactors.capability) ||
    isFactorFlagged(fairFactors.resources)
  ) {
    recommendedStrategy = "reallocate";
  }

  const bestOption =
    bundle.options.find((o) => o.strategy === recommendedStrategy) ??
    bundle.options[0];

  const recommendations: CoachingSkillActionItem[] = bundle.options.map((opt) => {
    const isBest = opt.strategy === bestOption.strategy;
    const labelMap: Record<PivotStrategy, string> = {
      compress: "Compress",
      reallocate: "Reallocate",
      re_sequence: "Re-Sequence",
    };
    const tradeOff =
      opt.strategy === "compress"
        ? `Saves ${opt.hoursSavedWeekly}h/wk (${opt.newDailyMinutesWeekday}m weekday / ${opt.newDailyMinutesWeekend}m weekend), focuses ${opt.nodesFocusedCount} core nodes, defers ${opt.nodesDeferredCount} tail nodes, preserves ${opt.targetDate}.`
        : opt.strategy === "reallocate"
          ? `Keeps ${opt.newDailyMinutesWeekday}m/${opt.newDailyMinutesWeekend}m budget & ${opt.targetDate}; shifts ${opt.hoursReallocatedWeekly}h/wk from M3+ donors into ${opt.nodesFocusedCount} risk/deficit nodes.`
          : `Saves ${opt.hoursSavedWeekly}h/wk (${opt.newDailyMinutesWeekday}m/${opt.newDailyMinutesWeekend}m) by moving ${opt.nodesDeferredCount} lower-weight blocks +14–28d (target ${opt.targetDate}).`;

    return {
      title: `${isBest ? "[Recommended] " : ""}${labelMap[opt.strategy]}: ${opt.title}`,
      rationale: `${tradeOff} Expected margin impact: +${opt.projectedCutoffMarginDelta} pts. ${opt.recommendedReason}`,
      priority: isBest ? "high" : "medium",
      nodeId: opt.affectedNodeIds[0] ?? null,
      estimatedMinutes: opt.newDailyMinutesWeekday,
      expectedMarksGain: opt.projectedCutoffMarginDelta,
    };
  });

  const weeklyPct = Math.round(weeklyCompletionRate * 100);
  const strategyLabel =
    bestOption.strategy === "re_sequence"
      ? "Re-Sequence"
      : bestOption.strategy === "compress"
        ? "Compress"
        : "Reallocate";

  const headline = bundle.shouldSuggestPivot
    ? `Recommend ${strategyLabel} (+${bestOption.projectedCutoffMarginDelta} pts margin, ${bestOption.hoursSavedWeekly > 0 ? `${bestOption.hoursSavedWeekly}h/wk relief` : `${bestOption.hoursReallocatedWeekly}h/wk shifted`})`
    : `Schedule is steady (${weeklyPct}% weekly adherence) — ${strategyLabel} ready if needed`;

  const factorClause =
    flaggedFactors.length > 0
      ? `Grounded in your 6-Factor Check-In (${flaggedFactors.join(", ")}), `
      : "Grounded in a zero-guilt 6-Factor Check-In, ";

  const summary = [
    `${factorClause}weekly completion is ${weeklyPct}% with ${openCriticalRiskCount} open risk(s) and ${rolledOverCount} rolled-over block(s).`,
    `Choosing ${strategyLabel} adjusts your plan cleanly without touching completed work (${bestOption.summary}).`,
  ].join(" ");

  const nextSteps = [
    `Compare Compress (${bundle.options[0]?.hoursSavedWeekly ?? 0}h/wk saved, +${bundle.options[0]?.projectedCutoffMarginDelta ?? 0} pts), Reallocate (${bundle.options[1]?.hoursReallocatedWeekly ?? 0}h/wk shifted, +${bundle.options[1]?.projectedCutoffMarginDelta ?? 0} pts), and Re-Sequence (${bundle.options[2]?.hoursSavedWeekly ?? 0}h/wk relief, +${bundle.options[2]?.projectedCutoffMarginDelta ?? 0} pts).`,
    `Apply "${strategyLabel}" inside Dynamic Calibration & Meso-Pivot to log an immutable Objective vN+1 revision.`,
    flaggedFactors.length > 0
      ? `Address flagged fair-review factor(s): ${flaggedFactors.join(", ")} in this week's daily blocks.`
      : "Keep daily momentum realistic—recalibration protects consistency.",
  ];

  const output: CoachingSkillOutput = {
    skillSlug: "dynamic-pivot-coach",
    skillName: manifest.name,
    headline,
    summary,
    recommendations,
    metricsSnapshot: {
      weeklyCompletionPct: weeklyPct,
      overallMargin,
      openCriticalRiskCount,
      rolledOverCount,
      recommendedStrategy: bestOption.strategy,
      recommendedMarginDelta: bestOption.projectedCutoffMarginDelta,
    },
    nextSteps,
    modelUsed: "deterministic",
    mode: "deterministic",
    generatedAt: nowIso(),
  };

  return {
    output,
    snapshot: {
      telemetrySnapshot: bundle.telemetrySnapshot,
      flaggedFactors,
      recommendedStrategy: bestOption.strategy,
    },
  };
}

async function runPaperCraftStrategistDeterministic(
  track: GoalTrackRow,
  manifest: CoachingSkillManifest
): Promise<{ output: CoachingSkillOutput; snapshot: Record<string, unknown> }> {
  const db = await getDbClient();
  const [sessions, stages, sections] = await Promise.all([
    db.query<PaperCraftRow>(
      `SELECT * FROM paper_craft_sessions
       WHERE track_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 5`,
      [track.id]
    ),
    db.query<ExamStageRow>(
      `SELECT id, title, stage_kind, stage_date, duration_minutes, gate_rules_json, order_index
       FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC`,
      [track.id]
    ),
    db.query<ExamSectionRow>(
      `SELECT id, stage_id, subject_id, title, modalities_json, question_count,
              marks_weight, section_duration_minutes, scoring_rules_json,
              is_optional, is_exempt, order_index
       FROM exam_sections WHERE track_id = ? AND is_exempt = 0 ORDER BY order_index ASC`,
      [track.id]
    ),
  ]);

  let correctMarks = 1;
  let wrongPenalty = 0.25;
  let blankPenalty = 0;
  let totalDurationMin = stages[0]?.duration_minutes ?? 120;
  let totalQuestions = 0;
  let hasSubjective = stages.some(
    (s) => s.stage_kind === "subjective" || s.stage_kind === "hybrid"
  );
  const subjectiveSections: Array<{ title: string; marks: number; count: number }> = [];

  for (const sec of sections) {
    const modalities = safeParseStringArray(sec.modalities_json);
    if (
      modalities.includes("written_short") ||
      modalities.includes("written_essay")
    ) {
      hasSubjective = true;
      subjectiveSections.push({
        title: sec.title,
        marks: Number(sec.marks_weight ?? 50),
        count: Number(sec.question_count ?? 4),
      });
    } else {
      totalQuestions += Number(sec.question_count ?? 0);
    }

    const sr = safeJsonParse<Record<string, unknown>>(sec.scoring_rules_json, {});
    if (typeof sr.correct_marks === "number" && sr.correct_marks > 0) {
      correctMarks = sr.correct_marks;
    }
    if (typeof sr.wrong_penalty === "number" && sr.wrong_penalty >= 0) {
      wrongPenalty = sr.wrong_penalty;
    }
    if (typeof sr.blank_penalty === "number" && sr.blank_penalty >= 0) {
      blankPenalty = sr.blank_penalty;
    }
  }

  if (sections.length === 0) {
    const cfg = safeJsonParse<Record<string, unknown>>(track.config_json, {});
    if (typeof cfg.correct_marks === "number" && cfg.correct_marks > 0) {
      correctMarks = cfg.correct_marks;
    }
    if (typeof cfg.wrong_penalty === "number" && cfg.wrong_penalty >= 0) {
      wrongPenalty = cfg.wrong_penalty;
    }
    if (typeof cfg.blank_penalty === "number" && cfg.blank_penalty >= 0) {
      blankPenalty = cfg.blank_penalty;
    }
  }

  if (totalQuestions <= 0) totalQuestions = 100;
  if (!totalDurationMin || totalDurationMin <= 0) totalDurationMin = 120;

  const latest = sessions[0] ?? null;
  const benchmarkSecPerQ = latest
    ? round2(latest.exam_benchmark_sec_per_q || (totalDurationMin * 60) / totalQuestions)
    : round2((totalDurationMin * 60) / totalQuestions);
  const avgSecPerQ = latest ? round2(latest.avg_sec_per_q) : benchmarkSecPerQ;

  const evDenom = correctMarks + wrongPenalty;
  const breakevenAcc =
    evDenom > 0
      ? Math.max(0, Math.min(1, (wrongPenalty - blankPenalty) / evDenom))
      : 0;
  const breakevenPct = round2(breakevenAcc * 100);

  const p1Min = Math.round(totalDurationMin * 0.45);
  const p2Min = Math.round(totalDurationMin * 0.35);
  const p3Min = Math.max(5, totalDurationMin - p1Min - p2Min);

  const recommendations: CoachingSkillActionItem[] = [];

  if (latest) {
    const totalPassSec =
      latest.pass1_seconds + latest.pass2_seconds + latest.pass3_seconds;
    const p1Share =
      totalPassSec > 0 ? Math.round((latest.pass1_seconds / totalPassSec) * 100) : 45;
    const p2Share =
      totalPassSec > 0 ? Math.round((latest.pass2_seconds / totalPassSec) * 100) : 35;
    const p3Share = Math.max(0, 100 - p1Share - p2Share);

    recommendations.push({
      title: `Next-Mock 3-Pass Split (${p1Min}m / ${p2Min}m / ${p3Min}m)`,
      rationale: `Latest mock split was ${p1Share}% / ${p2Share}% / ${p3Share}% at ${avgSecPerQ}s/q vs ${benchmarkSecPerQ}s/q target. Lock Pass 1 (${p1Min}m) strictly for Sure-Shots, Pass 2 (${p2Min}m) for 50-50 eliminations, and Pass 3 (${p3Min}m) for salvage & review.`,
      priority: "high",
      nodeId: null,
      estimatedMinutes: totalDurationMin,
      expectedMarksGain: round2(
        Math.max(1, latest.blank_penalty_marks_lost + Math.abs(latest.negative_marks_lost) * 0.4)
      ),
    });

    const fiftyTotal = latest.fifty_fifty_count;
    const fiftyAcc =
      fiftyTotal > 0 ? round2((latest.fifty_fifty_correct / fiftyTotal) * 100) : 50;
    const fiftyVerdict =
      wrongPenalty === 0 || blankPenalty >= wrongPenalty
        ? `Blank penalty (${blankPenalty}) >= wrong penalty (${wrongPenalty}) or 0 negative — NEVER leave questions blank; attempt 100% of items.`
        : latest.ev_delta_fifty_fifty >= 0
          ? `Your 50-50 calls yielded +${round2(latest.ev_delta_fifty_fifty)} net marks (${fiftyAcc}% accuracy vs ${breakevenPct}% break-even). Keep taking disciplined 2-option splits.`
          : `Your 50-50 calls lost ${round2(latest.ev_delta_fifty_fifty)} marks (${fiftyAcc}% vs ${breakevenPct}% break-even). Require eliminating 2 clear distractors before marking in Pass 2.`;

    recommendations.push({
      title: `50-50 Elimination & Attempt Rule (Break-Even ${breakevenPct}%)`,
      rationale: `${fiftyVerdict} Wild guesses (${latest.wild_guess_count} attempts) and negative marks lost (${round2(latest.negative_marks_lost)}) stay strictly capped in Pass 3.`,
      priority: "high",
      nodeId: null,
      estimatedMinutes: p2Min,
      expectedMarksGain: round2(
        Math.max(0.5, latest.negative_marks_lost * 0.5 + latest.blank_penalty_marks_lost)
      ),
    });

    if (latest.dangerous_misconceptions_count > 0) {
      recommendations.push({
        title: `Eliminate ${latest.dangerous_misconceptions_count} Dangerous Misconception(s)`,
        rationale: `You missed ${latest.dangerous_misconceptions_count} Sure-Shot item(s) in the last mock (${latest.sure_shot_correct}/${latest.sure_shot_count} accurate). Route those topics to Error Autopsy before increasing mock volume.`,
        priority: "high",
        nodeId: null,
        estimatedMinutes: 30,
        expectedMarksGain: round2(
          latest.dangerous_misconceptions_count * (correctMarks + wrongPenalty)
        ),
      });
    }
  } else {
    recommendations.push({
      title: `Baseline 3-Pass Execution Script (${p1Min}m / ${p2Min}m / ${p3Min}m)`,
      rationale: `Target ${benchmarkSecPerQ}s/q across ${totalQuestions} items (${totalDurationMin}m). Pass 1 (${p1Min}m) harvests every Sure-Shot; Pass 2 (${p2Min}m) resolves 50-50 splits; Pass 3 (${p3Min}m) runs blank-rule checks.`,
      priority: "high",
      nodeId: null,
      estimatedMinutes: totalDurationMin,
      expectedMarksGain: 5,
    });
    recommendations.push({
      title: `Marking-Rule EV Calibration (+${correctMarks} / -${wrongPenalty} / Blank -${blankPenalty})`,
      rationale:
        wrongPenalty === 0 || blankPenalty >= wrongPenalty
          ? `Marking rule rewards attempting every item (0 wrong penalty or blank penalty -${blankPenalty}). Zero blanks in Pass 3!`
          : `Break-even accuracy for guessing is ${breakevenPct}%. Attempt all genuine 50-50 splits (~50% > ${breakevenPct}%), skip pure wild guesses.`,
      priority: "high",
      nodeId: null,
      estimatedMinutes: 15,
      expectedMarksGain: 4,
    });
  }

  if (hasSubjective) {
    const subjSummary =
      subjectiveSections.length > 0
        ? subjectiveSections
            .map((s) => `${s.title} (${s.count} Qs / ${s.marks} marks)`)
            .join(", ")
        : "Written / Judgment sections";
    recommendations.push({
      title: "Mains / Written & Judgment Pacing Script",
      rationale: `For ${subjSummary}: allocate 15% time to micro-outlining (issue-rule-analysis-conclusion), 75% to structured drafting proportional to question marks, and 10% final statutory/keyword sweep.`,
      priority: "medium",
      nodeId: null,
      estimatedMinutes: 45,
      expectedMarksGain: 6,
    });
  }

  const headline = latest
    ? `Next-mock script: ${p1Min}/${p2Min}/${p3Min}m passes · ${breakevenPct}% EV rule · ${latest.dangerous_misconceptions_count} high-confidence trap(s)`
    : `Next-mock blueprint: ${p1Min}/${p2Min}/${p3Min}m 3-Pass split (${breakevenPct}% EV break-even)`;

  const summary = latest
    ? `Analyzed ${sessions.length} paper-craft session(s). Pace is ${avgSecPerQ}s/q (benchmark ${benchmarkSecPerQ}s/q), 50-50 EV delta is ${latest.ev_delta_fifty_fifty >= 0 ? "+" : ""}${round2(latest.ev_delta_fifty_fifty)}, blank penalty lost ${round2(latest.blank_penalty_marks_lost)}, and negative marks lost ${round2(latest.negative_marks_lost)}.`
    : `No paper-craft telemetry logged yet—synthesized script directly from ${sections.length || 1} stage section marking rule(s) (+${correctMarks} / -${wrongPenalty} / blank -${blankPenalty}).`;

  const nextSteps = [
    `Pass 1 (${p1Min}m): Answer only Sure-Shot questions under ${benchmarkSecPerQ}s/q; flag 50-50s immediately.`,
    `Pass 2 (${p2Min}m): Work flagged 50-50 splits using the ${breakevenPct}% EV threshold.`,
    `Pass 3 (${p3Min}m): ${wrongPenalty === 0 || blankPenalty >= wrongPenalty ? "Fill every remaining item—never leave blanks." : "Audit Sure-Shot flags for negation traps and leave pure wild guesses blank."}`,
  ];

  const output: CoachingSkillOutput = {
    skillSlug: "paper-craft-strategist",
    skillName: manifest.name,
    headline,
    summary,
    recommendations: recommendations.slice(0, 4),
    metricsSnapshot: {
      sessionsAnalyzed: sessions.length,
      avgSecPerQ,
      examBenchmarkSecPerQ: benchmarkSecPerQ,
      evDeltaFiftyFifty: latest ? round2(latest.ev_delta_fifty_fifty) : 0,
      dangerousMisconceptionsCount: latest ? latest.dangerous_misconceptions_count : 0,
      blankPenaltyMarksLost: latest ? round2(latest.blank_penalty_marks_lost) : 0,
      negativeMarksLost: latest ? round2(latest.negative_marks_lost) : 0,
      breakevenFiftyFiftyAccuracyPct: breakevenPct,
    },
    nextSteps,
    modelUsed: "deterministic",
    mode: "deterministic",
    generatedAt: nowIso(),
  };

  return {
    output,
    snapshot: {
      sessionsAnalyzed: sessions.length,
      latestSessionId: latest?.id ?? null,
      correctMarks,
      wrongPenalty,
      blankPenalty,
      hasSubjective,
    },
  };
}

function tokenizeKeywords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4)
  );
}

async function runGrowingSyllabusCuratorDeterministic(
  track: GoalTrackRow,
  manifest: CoachingSkillManifest
): Promise<{ output: CoachingSkillOutput; snapshot: Record<string, unknown> }> {
  const db = await getDbClient();
  const [subjectIds, allNodes] = await Promise.all([
    getTrackSubjectIds(track.id),
    db.query<SyllabusNodeRow>(
      `SELECT * FROM syllabus_nodes WHERE track_id = ? ORDER BY weight DESC, order_index ASC`,
      [track.id]
    ),
  ]);
  const { leafNodes } = buildLeafNodes(allNodes);

  let entries: CaEntryRow[] = [];
  let threads: CaThreadRow[] = [];

  if (subjectIds.length > 0) {
    const ph = subjectIds.map(() => "?").join(",");
    [entries, threads] = await Promise.all([
      db.query<CaEntryRow>(
        `SELECT DISTINCT id, subject_id, issue_thread_id, event_date, publication_name,
                headline, theme, summary_markdown, relevance, status
         FROM ca_entries
         WHERE subject_id IN (${ph})
            OR id IN (
              SELECT snl.target_id FROM syllabus_node_links snl
              JOIN syllabus_nodes sn ON sn.id = snl.syllabus_node_id
              WHERE sn.track_id = ? AND snl.link_type = 'ca_entry'
            )
         ORDER BY event_date DESC
         LIMIT 60`,
        [...subjectIds, track.id]
      ),
      db.query<CaThreadRow>(
        `SELECT id, subject_id, title, theme, first_date, latest_date, entry_count
         FROM ca_issue_threads
         WHERE subject_id IN (${ph})
         ORDER BY latest_date DESC, entry_count DESC
         LIMIT 20`,
        subjectIds
      ),
    ]);
  } else {
    entries = await db.query<CaEntryRow>(
      `SELECT DISTINCT ce.id, ce.subject_id, ce.issue_thread_id, ce.event_date,
                ce.publication_name, ce.headline, ce.theme, ce.summary_markdown,
                ce.relevance, ce.status
         FROM ca_entries ce
         JOIN syllabus_node_links snl ON snl.target_id = ce.id AND snl.link_type = 'ca_entry'
         JOIN syllabus_nodes sn ON sn.id = snl.syllabus_node_id
         WHERE sn.track_id = ?
         ORDER BY ce.event_date DESC
         LIMIT 60`,
      [track.id]
    );
  }

  const linkRows = await db.query<{
    syllabus_node_id: string;
    target_id: string;
  }>(
    `SELECT snl.syllabus_node_id, snl.target_id
       FROM syllabus_node_links snl
       JOIN syllabus_nodes sn ON sn.id = snl.syllabus_node_id
       WHERE sn.track_id = ? AND snl.link_type = 'ca_entry'`,
    [track.id]
  );

  const linkedNodeIdsByEntry = new Map<string, string[]>();
  const linkedNodeSet = new Set<string>();
  for (const l of linkRows) {
    const arr = linkedNodeIdsByEntry.get(l.target_id) ?? [];
    arr.push(l.syllabus_node_id);
    linkedNodeIdsByEntry.set(l.target_id, arr);
    linkedNodeSet.add(l.syllabus_node_id);
  }

  const nodeKeywordCache = leafNodes.map((n) => ({
    node: n,
    tokens: tokenizeKeywords(`${n.title} ${n.description ?? ""}`),
  }));

  const findBestStaticNode = (text: string): SyllabusNodeRow | null => {
    const tokens = tokenizeKeywords(text);
    let best: SyllabusNodeRow | null = null;
    let bestScore = 0;
    for (const item of nodeKeywordCache) {
      let overlap = 0;
      for (const tok of tokens) {
        if (item.tokens.has(tok)) overlap += 1;
      }
      if (overlap > bestScore) {
        bestScore = overlap;
        best = item.node;
      }
    }
    return bestScore > 0 ? best : leafNodes[0] ?? null;
  };

  const highRelEntries = entries.filter((e) => e.relevance === "high");
  const unverifiedEntries = entries.filter((e) => e.status !== "verified");
  const unlinkedEntries = entries.filter((e) => !linkedNodeIdsByEntry.has(e.id));

  const recommendations: CoachingSkillActionItem[] = [];

  for (const thread of threads.slice(0, 2)) {
    const matchedNode = findBestStaticNode(`${thread.title} ${thread.theme}`);
    recommendations.push({
      title: `Thread: ${thread.title} (${thread.entry_count} updates)`,
      rationale: `Theme "${thread.theme}" (${thread.first_date} -> ${thread.latest_date}). Anchor under static node "${matchedNode?.title ?? "General Studies / Current Affairs"}" in your Monthly Consolidation Digest.`,
      priority: "high",
      nodeId: matchedNode?.id ?? null,
      estimatedMinutes: 25,
      expectedMarksGain: 3,
    });
  }

  for (const entry of (highRelEntries.length > 0 ? highRelEntries : entries).slice(0, 3)) {
    if (recommendations.length >= 4) break;
    const explicitNodeIds = linkedNodeIdsByEntry.get(entry.id) ?? [];
    const matchedNode =
      (explicitNodeIds[0]
        ? leafNodes.find((n) => n.id === explicitNodeIds[0])
        : null) ?? findBestStaticNode(`${entry.headline} ${entry.theme}`);

    recommendations.push({
      title: `[${entry.theme}] ${entry.headline}`,
      rationale: `${entry.event_date} (${entry.publication_name}) · Status: ${entry.status.replace(/_/g, " ")}. ${explicitNodeIds.length > 0 ? "Linked" : "Suggested static link"} -> "${matchedNode?.title ?? "Track Core"}".`,
      priority: entry.relevance === "high" ? "high" : "medium",
      nodeId: matchedNode?.id ?? null,
      estimatedMinutes: 15,
      expectedMarksGain: entry.relevance === "high" ? 2.5 : 1.5,
    });
  }

  if (recommendations.length === 0) {
    const growingNode =
      leafNodes.find((n) =>
        /current|case|amendment|gk|policy/i.test(n.title)
      ) ?? leafNodes[0] ?? null;
    recommendations.push({
      title: "Seed Current Affairs & Monthly Digest Workflow",
      rationale:
        "No Current Affairs entries are logged on this track yet. Upload a weekly/monthly digest or clip articles to automatically map amendments and case law to static syllabus nodes.",
      priority: "medium",
      nodeId: growingNode?.id ?? null,
      estimatedMinutes: 25,
      expectedMarksGain: 2,
    });
  }

  const themeCounts = new Map<string, number>();
  for (const e of entries) {
    themeCounts.set(e.theme, (themeCounts.get(e.theme) ?? 0) + 1);
  }
  const topThemes = Array.from(themeCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([t, c]) => `${t} (${c})`);

  const headline =
    entries.length > 0
      ? `Monthly Digest: ${entries.length} CA items across ${threads.length} thread(s) · ${unverifiedEntries.length} ready for verification`
      : `Growing-Syllabus Bridge ready: anchor updates onto ${leafNodes.length} static nodes`;

  const summary =
    entries.length > 0
      ? `Top active themes: ${topThemes.join(", ") || "General"}. ${linkedNodeSet.size} static node(s) already hold linked CA entries; ${unlinkedEntries.length} entry(ies) can be anchored into your Monthly Consolidation Digest.`
      : `Keep Current Affairs lean by linking every new amendment, verdict, or policy brief directly to one of your ${leafNodes.length} static syllabus nodes.`;

  const nextSteps = [
    unlinkedEntries.length > 0
      ? `Link ${Math.min(5, unlinkedEntries.length)} unlinked high-relevance CA entry(ies) to static syllabus nodes so they surface during Red-Sheet compilation.`
      : "Review linked static-plus-CA pairs inside your Monthly Consolidation Digest.",
    threads.length > 0
      ? `Consolidate "${threads[0].title}" from ${threads[0].first_date} to ${threads[0].latest_date} into a single 1-page timeline summary.`
      : "Group recurring developments into CA Issue Threads instead of isolated daily notes.",
    unverifiedEntries.length > 0
      ? `Take a 10-question CA verification drill to promote ${Math.min(10, unverifiedEntries.length)} unread/consumed items to "verified".`
      : "All logged CA entries are verified—schedule a quick monthly skim.",
  ];

  const output: CoachingSkillOutput = {
    skillSlug: "growing-syllabus-curator",
    skillName: manifest.name,
    headline,
    summary,
    recommendations,
    metricsSnapshot: {
      totalCaEntries: entries.length,
      highRelevanceCount: highRelEntries.length,
      unverifiedCaCount: unverifiedEntries.length,
      issueThreadsCount: threads.length,
      linkedNodesCount: linkedNodeSet.size,
      unlinkedEntriesCount: unlinkedEntries.length,
    },
    nextSteps,
    modelUsed: "deterministic",
    mode: "deterministic",
    generatedAt: nowIso(),
  };

  return {
    output,
    snapshot: {
      totalCaEntries: entries.length,
      threadsCount: threads.length,
      topThemes,
      unverifiedCount: unverifiedEntries.length,
    },
  };
}

async function runSpacedRevisionArchitectDeterministic(
  track: GoalTrackRow,
  manifest: CoachingSkillManifest,
  overrides: Record<string, unknown>
): Promise<{ output: CoachingSkillOutput; snapshot: Record<string, unknown> }> {
  const db = await getDbClient();
  const asOfDate =
    typeof overrides.asOfDate === "string" && overrides.asOfDate.trim()
      ? overrides.asOfDate.trim()
      : undefined;

  const [prep, allNodes] = await Promise.all([
    getTrackPrepOverview(track.id, { asOfDate }),
    db.query<SyllabusNodeRow>(
      `SELECT * FROM syllabus_nodes WHERE track_id = ? ORDER BY weight DESC, order_index ASC`,
      [track.id]
    ),
  ]);
  const { leafNodes } = buildLeafNodes(allNodes);

  const trackCfg = safeJsonParse<Record<string, unknown>>(track.config_json, {});
  let profileId =
    typeof trackCfg.examProfileId === "string"
      ? trackCfg.examProfileId.trim()
      : typeof trackCfg.exam_profile_id === "string"
        ? trackCfg.exam_profile_id.trim()
        : "";

  if (!profileId) {
    const slugCandidate =
      typeof trackCfg.exam_catalog_slug === "string"
        ? trackCfg.exam_catalog_slug.trim()
        : typeof trackCfg.catalogSlug === "string"
          ? trackCfg.catalogSlug.trim()
          : "";
    if (slugCandidate) {
      const ep = await db.queryOne<{ id: string }>(
        "SELECT id FROM exam_profiles WHERE slug = ? LIMIT 1",
        [slugCandidate]
      );
      if (ep) profileId = ep.id;
    }
  }

  let fsrsRows: FsrsJoinedRow[] = [];
  if (profileId) {
    fsrsRows = await db.query<FsrsJoinedRow>(
      `SELECT nmf.node_id, ln.title, nmf.state, nmf.stability, nmf.difficulty,
                nmf.reps, nmf.lapses, nmf.last_review_at, nmf.next_review_at
         FROM node_mastery_fsrs nmf
         JOIN learning_nodes ln ON ln.id = nmf.node_id
         WHERE ln.exam_profile_id = ?
         ORDER BY nmf.lapses DESC, nmf.next_review_at ASC`,
      [profileId]
    );
  }

  const cadenceRows = await db.query<CadenceBlockRow>(
    `SELECT id, horizon, block_kind, effort_bucket, scheduled_date,
              planned_minutes, actual_minutes, syllabus_node_ids_json,
              status, yield_delta_json
       FROM cadence_blocks
       WHERE track_id = ?
       ORDER BY scheduled_date ASC`,
    [track.id]
  );

  const pendingRevisionBlocks = cadenceRows.filter(
    (b) =>
      (b.block_kind === "spaced_revision" || b.block_kind === "red_sheet_review") &&
      (b.status === "pending" || b.status === "in_progress")
  );

  const dueRows = fsrsRows.filter((r) => r.state === "review_due");
  const shakyRows = fsrsRows.filter((r) => r.state === "shaky");
  const nodeByTitle = new Map(
    leafNodes.map((n) => [n.title.trim().toLowerCase(), n])
  );

  const passNumber =
    prep.deadlineMode === "last_24_hours"
      ? 4
      : prep.deadlineMode === "last_7_days" || prep.deadlineMode === "final_revision"
        ? 3
        : prep.deadlineMode === "intensive"
          ? 2
          : 1;

  const recommendations: CoachingSkillActionItem[] = [];

  // 1d recall sweep (FSRS due/shaky or M1-M2 recently active nodes)
  const day1Pool =
    dueRows.length > 0 || shakyRows.length > 0
      ? [...dueRows, ...shakyRows].slice(0, 3)
      : leafNodes
          .filter((n) => n.maturity_level >= 1 && n.maturity_level <= 2)
          .slice(0, 3);

  const day1TitleList = day1Pool
    .map((x) => x.title)
    .filter(Boolean)
    .slice(0, 3);
  const firstDay1Node =
    day1Pool[0] && "id" in day1Pool[0]
      ? (day1Pool[0] as SyllabusNodeRow).id
      : day1Pool[0]
        ? nodeByTitle.get(day1Pool[0].title.trim().toLowerCase())?.id ?? null
        : leafNodes[0]?.id ?? null;

  recommendations.push({
    title: "1d Recall Sweep (Immediate Retention Lock)",
    rationale:
      day1TitleList.length > 0
        ? `Target ${day1TitleList.join(", ")} with a 25-min closed-book recall check (${dueRows.length} due, ${shakyRows.length} shaky in FSRS).`
        : "Run a 20-min end-of-day active recall recap on today's newly covered topic before sleep.",
    priority: "high",
    nodeId: firstDay1Node,
    estimatedMinutes: 25,
    expectedMarksGain: 3,
  });

  // 7d consolidation sweep
  const weekNodes = leafNodes
    .filter((n) => n.maturity_level >= 2)
    .slice(0, 3);
  recommendations.push({
    title: "7d Weekly Spaced Consolidation & Red-Sheet Sweep",
    rationale:
      weekNodes.length > 0
        ? `Re-verify ${weekNodes.map((n) => n.title).join(", ")} using 7-day FSRS retrieval + 5 mixed application questions.`
        : "Bundle all topics studied this week into one 40-min Sunday spaced-recall sweep.",
    priority: passNumber >= 2 ? "high" : "medium",
    nodeId: weekNodes[0]?.id ?? leafNodes[0]?.id ?? null,
    estimatedMinutes: 40,
    expectedMarksGain: 4,
  });

  // 30d & Final-Weeks Pass #2/#3/#4 calibration
  const passDescription =
    passNumber === 4
      ? "Pass #4 (T-24h Ultra-Light Flash): Review only Red Sheets, statutory formulas, and high-yield exceptions; protect sleep."
      : passNumber === 3
        ? "Pass #3 (T-14d to T-2d Rapid Sweep): Cover top-70% weightage nodes + Red Sheets in tight 45-min bursts; pause sprawling new theory."
        : passNumber === 2
          ? "Pass #2 (T-60d to T-15d Intensive Loop): Complete 30d cumulative recall cycles across high-weight subjects alongside timed sectionals."
          : "30d Cumulative Retention Loop: Schedule monthly cumulative synthesis across mastered M3+ nodes so stability stays above 7 days.";

  recommendations.push({
    title:
      passNumber >= 2
        ? `Final-Weeks Rapid Pass #${passNumber} (${prep.deadlineMode.replace(/_/g, " ")})`
        : "30d Cumulative Synthesis Pass",
    rationale: passDescription,
    priority: passNumber >= 3 ? "high" : "medium",
    nodeId: leafNodes[0]?.id ?? null,
    estimatedMinutes: passNumber === 4 ? 30 : 50,
    expectedMarksGain: 5,
  });

  const daysLabel =
    prep.daysRemaining !== null ? `T-${Math.max(0, prep.daysRemaining)}d` : "open timeline";
  const headline = `Revision Loop (${daysLabel} · ${prep.deadlineMode.replace(/_/g, " ")}): 1d/7d/30d + Pass #${passNumber}`;
  const summary = `Exam horizon is ${daysLabel} (${prep.deadlineMode} mode). FSRS shows ${dueRows.length} review-due and ${shakyRows.length} shaky node(s), alongside ${pendingRevisionBlocks.length} pending revision cadence block(s).`;

  const nextSteps = [
    `Today (1d): Complete a 25-min closed-book recall check on ${day1TitleList[0] ? `"${day1TitleList[0]}"` : "your newest studied node"}.`,
    `Day +7 (7d): Execute a 40-min weekly spaced-revision + Red-Sheet sweep before adding new backlog.`,
    passNumber >= 2
      ? `Execute Final-Weeks Pass #${passNumber} cadence blocks while keeping daily recall stress-free.`
      : `Schedule a 30d cumulative verification pass to raise FSRS stability past exam day.`,
  ];

  const output: CoachingSkillOutput = {
    skillSlug: "spaced-revision-architect",
    skillName: manifest.name,
    headline,
    summary,
    recommendations,
    metricsSnapshot: {
      deadlineMode: prep.deadlineMode,
      daysRemaining: prep.daysRemaining,
      fsrsDueCount: dueRows.length,
      fsrsShakyCount: shakyRows.length,
      pendingRevisionBlocks: pendingRevisionBlocks.length,
      recommendedPassNumber: passNumber,
    },
    nextSteps,
    modelUsed: "deterministic",
    mode: "deterministic",
    generatedAt: nowIso(),
  };

  return {
    output,
    snapshot: {
      deadlineMode: prep.deadlineMode,
      daysRemaining: prep.daysRemaining,
      fsrsTotal: fsrsRows.length,
      dueCount: dueRows.length,
      shakyCount: shakyRows.length,
      pendingRevisionBlocks: pendingRevisionBlocks.length,
    },
  };
}

async function runErrorAutopsyMentorDeterministic(
  track: GoalTrackRow,
  manifest: CoachingSkillManifest
): Promise<{ output: CoachingSkillOutput; snapshot: Record<string, unknown> }> {
  const db = await getDbClient();

  const [actions, latestPaperCraft, recentMocks] = await Promise.all([
    db.query<CorrectiveActionRow>(
      `SELECT ca.*, sn.title AS node_title
       FROM corrective_actions ca
       LEFT JOIN syllabus_nodes sn ON sn.id = ca.syllabus_node_id
       WHERE ca.track_id = ?
       ORDER BY CASE ca.status
                  WHEN 'awaiting_verification' THEN 0
                  WHEN 'in_progress' THEN 1
                  WHEN 'open' THEN 2
                  ELSE 3
                END,
                ca.created_at DESC`,
      [track.id]
    ),
    db.queryOne<PaperCraftRow>(
      `SELECT * FROM paper_craft_sessions
       WHERE track_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
      [track.id]
    ),
    db.query<MockAttemptRow>(
      `SELECT id, stage_id, mode, raw_score, scaled_score, max_score,
              qualified, section_breakdown_json, duration_used_sec, created_at
       FROM exam_mock_attempts
       WHERE track_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 5`,
      [track.id]
    ),
  ]);

  const nonClosedActions = actions.filter((a) => a.status !== "verified_closed");
  const awaitingVerificationCount = actions.filter(
    (a) => a.status === "awaiting_verification"
  ).length;

  interface ParsedErrorLog {
    sectionTitle?: string;
    promptExcerpt?: string;
    cause?: string;
    note?: string;
    outcome?: string;
  }
  const mockErrorLogs: ParsedErrorLog[] = [];
  for (const mock of recentMocks) {
    const breakdown = safeJsonParse<{ errorLogs?: ParsedErrorLog[] }>(
      mock.section_breakdown_json,
      {}
    );
    if (Array.isArray(breakdown.errorLogs)) {
      for (const el of breakdown.errorLogs) {
        if (el && typeof el === "object") mockErrorLogs.push(el);
      }
    }
  }

  const bucketCounts: Record<ErrorBucket, number> = {
    supply_gap: 0,
    concept_decay: 0,
    silly_misread: 0,
    strategy_time_trap: 0,
  };
  for (const a of nonClosedActions) {
    if (a.error_bucket in bucketCounts) {
      bucketCounts[a.error_bucket as ErrorBucket] += 1;
    }
  }
  for (const el of mockErrorLogs) {
    if (el.cause === "conceptual_gap") bucketCounts.concept_decay += 1;
    else if (el.cause === "misread_rule") bucketCounts.silly_misread += 1;
    else if (el.cause === "time_pressure") bucketCounts.strategy_time_trap += 1;
    else if (el.cause === "guess_trap") bucketCounts.strategy_time_trap += 1;
  }

  let dominantBucket: ErrorBucket | "none" = "none";
  let topCount = 0;
  for (const [bucket, cnt] of Object.entries(bucketCounts) as Array<
    [ErrorBucket, number]
  >) {
    if (cnt > topCount) {
      topCount = cnt;
      dominantBucket = bucket;
    }
  }

  const primaryAction = nonClosedActions[0] ?? null;
  let targetChunkLabel = primaryAction?.node_title || "Weakest Mock Topic";
  let primaryNodeId = primaryAction?.syllabus_node_id ?? null;

  if (primaryNodeId) {
    const chunkRow = await db.queryOne<{
      topic_title: string;
      chapter_title: string;
    }>(
      `SELECT c.topic_title, c.chapter_title
         FROM syllabus_node_links snl
         JOIN chunks c ON c.id = snl.target_id
         WHERE snl.syllabus_node_id = ? AND snl.link_type = 'chunk'
         ORDER BY snl.relevance_score DESC
         LIMIT 1`,
      [primaryNodeId]
    );
    if (chunkRow) {
      targetChunkLabel = `${targetChunkLabel} (${chunkRow.chapter_title} — ${chunkRow.topic_title})`;
    }
  } else if (mockErrorLogs[0]?.promptExcerpt || mockErrorLogs[0]?.sectionTitle) {
    targetChunkLabel = `${mockErrorLogs[0].sectionTitle ?? "Mock Section"}: ${mockErrorLogs[0].promptExcerpt || "Error Log Item"}`;
  } else {
    const fallbackNode = await db.queryOne<{ id: string; title: string }>(
      `SELECT id, title FROM syllabus_nodes
         WHERE track_id = ?
         ORDER BY maturity_level ASC, weight DESC
         LIMIT 1`,
      [track.id]
    );
    if (fallbackNode) {
      primaryNodeId = fallbackNode.id;
      targetChunkLabel = fallbackNode.title;
    }
  }

  const planObj = safeJsonParse<{
    targetChunkHint?: string;
    drillQuestionCount?: number;
    passAccuracyThreshold?: number;
  }>(primaryAction?.remediation_plan_json, {});
  const drillCount = planObj.drillQuestionCount ?? 5;
  const passThreshold = planObj.passAccuracyThreshold ?? 80;
  const dangerousCount = latestPaperCraft?.dangerous_misconceptions_count ?? 0;
  const bucketLabel =
    dominantBucket !== "none"
      ? ERROR_BUCKET_META[dominantBucket].label
      : "Preventive Calibration";

  const recommendations: CoachingSkillActionItem[] = [
    {
      title: `1 Targeted Reading / Chunk: ${targetChunkLabel}`,
      rationale: primaryAction
        ? `Root cause (${ERROR_BUCKET_META[primaryAction.error_bucket as ErrorBucket]?.label ?? primaryAction.error_bucket}): ${primaryAction.root_cause_note}${planObj.targetChunkHint ? ` Hint: ${planObj.targetChunkHint}` : ""}`
        : `Spend 15 minutes reviewing "${targetChunkLabel}" with active-rule annotation before attempting drills.`,
      priority: "high",
      nodeId: primaryNodeId,
      estimatedMinutes: 15,
      expectedMarksGain: 2,
    },
    {
      title: `${drillCount} Timed Drill Questions (${bucketLabel})`,
      rationale: `Solve ${drillCount} focused questions at exam pace targeting ${bucketLabel.toLowerCase()}${dangerousCount > 0 ? ` and ${dangerousCount} Dangerous Misconception(s)` : ""}. Aim for >= ${passThreshold}% accuracy.`,
      priority: "high",
      nodeId: primaryNodeId,
      estimatedMinutes: 15,
      expectedMarksGain: 3,
    },
    {
      title: `1 Independent Verification Check (>= ${passThreshold}% Gate)`,
      rationale:
        primaryAction
          ? `Submit your ${drillCount}-Q verification drill (or 2-min Oral Defense >= 70%) to move action "${primaryAction.status}" -> "verified_closed".`
          : "Close tomorrow's loop with a 10-min closed-book verification check to cement M3+ stage readiness.",
      priority: nonClosedActions.length > 0 ? "high" : "medium",
      nodeId: primaryNodeId,
      estimatedMinutes: 10,
      expectedMarksGain: 2,
    },
  ];

  const queueMinutes = 40;
  const headline =
    nonClosedActions.length > 0 || dangerousCount > 0
      ? `Tomorrow's 1-5-1 Queue (40m): Clear ${nonClosedActions.length} open item(s) & ${dangerousCount} Dangerous Misconception(s)`
      : `Tomorrow's Preventive 1-5-1 Queue (40m): Sharpen "${targetChunkLabel}"`;

  const summary = [
    `Found ${nonClosedActions.length} non-closed corrective action(s) (${awaitingVerificationCount} awaiting verification), ${mockErrorLogs.length} logged mock error(s), and ${dangerousCount} Dangerous Misconception(s).`,
    `Primary focus bucket: ${bucketLabel}. Tomorrow's micro-remediation queue stays cleanly bounded to 40 minutes (1 reading chunk + ${drillCount} timed drills + 1 verification check).`,
  ].join(" ");

  const nextSteps = [
    `1. Read (15m): Review "${targetChunkLabel}" and write the 2-line rule/exception boundary.`,
    `2. Drill (15m): Complete ${drillCount} timed questions targeting ${bucketLabel.toLowerCase()}.`,
    `3. Verify (10m): Pass the independent verification check (>= ${passThreshold}%) to close the corrective action cleanly.`,
  ];

  const output: CoachingSkillOutput = {
    skillSlug: "error-autopsy-mentor",
    skillName: manifest.name,
    headline,
    summary,
    recommendations,
    metricsSnapshot: {
      openCorrectiveActions: nonClosedActions.length,
      awaitingVerificationCount,
      dangerousMisconceptionsCount: dangerousCount,
      mockErrorLogCount: mockErrorLogs.length,
      dominantErrorBucket: dominantBucket,
      tomorrowQueueMinutes: queueMinutes,
    },
    nextSteps,
    modelUsed: "deterministic",
    mode: "deterministic",
    generatedAt: nowIso(),
  };

  return {
    output,
    snapshot: {
      openCorrectiveActions: nonClosedActions.length,
      awaitingVerificationCount,
      dangerousMisconceptionsCount: dangerousCount,
      mockErrorLogCount: mockErrorLogs.length,
      dominantErrorBucket: dominantBucket,
    },
  };
}

async function maybeEnrichWithGemini(params: {
  manifest: CoachingSkillManifest;
  track: GoalTrackRow;
  baseline: CoachingSkillOutput;
  snapshot: Record<string, unknown>;
}): Promise<CoachingSkillOutput> {
  if (!(await hasConfiguredApiKey())) return params.baseline;
  const [resolvedGemini, rawActiveProvider] = await Promise.all([
    resolveGeminiApiKey(),
    getSetting("ai_provider"),
  ]);
  const geminiKey = resolvedGemini?.apiKey || "";
  const activeProvider = (rawActiveProvider || "gemini").trim();
  if (!geminiKey || activeProvider !== "gemini") return params.baseline;

  const targetModel =
    params.manifest.model_tier === "reasoning"
      ? REASONING_GEMINI_MODEL
      : FAST_GEMINI_MODEL;
  const thinkingLevel =
    params.manifest.model_tier === "reasoning"
      ? ThinkingLevel.MEDIUM
      : ThinkingLevel.LOW;

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { retryOptions: { attempts: 1 } },
    });

    const validNodeIds = new Set(
      params.baseline.recommendations
        .map((r) => r.nodeId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    );

    const prompt = [
      `Track: "${params.track.title}"`,
      `Skill: ${params.manifest.name} (${params.manifest.slug})`,
      `Deterministic Telemetry Snapshot:\n${JSON.stringify(params.snapshot, null, 2)}`,
      `Baseline Deterministic Output (refine prose & make recommendations crisp, positive, zero-guilt, preserving exact numbers & nodeIds):\n${JSON.stringify(params.baseline, null, 2)}`,
    ].join("\n\n");

    const res = await ai.models.generateContent({
      model: targetModel,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: {
        systemInstruction: [
          params.manifest.bodyMarkdown,
          "Refine the baseline deterministic coaching output into crisp, practical, zero-guilt mentoring JSON. Never invent metrics or nodeIds not present in the input.",
        ].join("\n\n"),
        temperature: 0.25,
        maxOutputTokens: 1600,
        thinkingConfig: { thinkingLevel },
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            headline: { type: Type.STRING },
            summary: { type: Type.STRING },
            recommendations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  rationale: { type: Type.STRING },
                  priority: { type: Type.STRING },
                  nodeId: { type: Type.STRING },
                  estimatedMinutes: { type: Type.NUMBER },
                  expectedMarksGain: { type: Type.NUMBER },
                },
                required: ["title", "rationale", "priority"],
              },
            },
            nextSteps: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ["headline", "summary", "recommendations", "nextSteps"],
        },
      },
    });

    const raw = (res.text || "").trim();
    if (!raw) return params.baseline;

    const parsed = JSON.parse(raw) as {
      headline?: unknown;
      summary?: unknown;
      recommendations?: Array<{
        title?: unknown;
        rationale?: unknown;
        priority?: unknown;
        nodeId?: unknown;
        estimatedMinutes?: unknown;
        expectedMarksGain?: unknown;
      }>;
      nextSteps?: unknown[];
    };

    const headline =
      typeof parsed.headline === "string" ? parsed.headline.trim() : "";
    const summary =
      typeof parsed.summary === "string" ? parsed.summary.trim() : "";
    if (!headline || !summary || !Array.isArray(parsed.recommendations)) {
      return params.baseline;
    }

    const recommendations: CoachingSkillActionItem[] = [];
    for (const item of parsed.recommendations) {
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const rationale =
        typeof item.rationale === "string" ? item.rationale.trim() : "";
      if (!title || !rationale) continue;
      const priority = VALID_PRIORITIES.has(
        item.priority as CoachingSkillActionItem["priority"]
      )
        ? (item.priority as CoachingSkillActionItem["priority"])
        : "medium";
      const candidateNodeId =
        typeof item.nodeId === "string" && validNodeIds.has(item.nodeId.trim())
          ? item.nodeId.trim()
          : null;
      const estMin =
        typeof item.estimatedMinutes === "number" &&
        Number.isFinite(item.estimatedMinutes) &&
        item.estimatedMinutes > 0
          ? Math.round(item.estimatedMinutes)
          : undefined;
      const expMarks =
        typeof item.expectedMarksGain === "number" &&
        Number.isFinite(item.expectedMarksGain) &&
        item.expectedMarksGain >= 0
          ? round2(item.expectedMarksGain)
          : undefined;

      recommendations.push({
        title,
        rationale,
        priority,
        nodeId: candidateNodeId,
        ...(estMin !== undefined ? { estimatedMinutes: estMin } : {}),
        ...(expMarks !== undefined ? { expectedMarksGain: expMarks } : {}),
      });
    }

    const nextSteps = Array.isArray(parsed.nextSteps)
      ? parsed.nextSteps
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s) => s.trim())
      : [];

    if (recommendations.length === 0 || nextSteps.length === 0) {
      return params.baseline;
    }

    return {
      ...params.baseline,
      headline,
      summary,
      recommendations,
      nextSteps,
      modelUsed: targetModel,
      mode: "ai_enriched",
      generatedAt: nowIso(),
    };
  } catch {
    return params.baseline;
  }
}

export async function runCoachingSkill(params: {
  trackId: string;
  slug: CoachingSkillSlug;
  triggerEvent?: string;
  useAi?: boolean;
  contextOverrides?: Record<string, unknown>;
}): Promise<CoachingSkillRunRecord & { output: CoachingSkillOutput }> {
  if (!isCoachingSkillSlug(params.slug)) {
    throw new CoachingSkillError(
      `Invalid coaching skill slug "${String(params.slug)}".`,
      400,
      "INVALID_SKILL_SLUG"
    );
  }

  const track = await loadTrackOrThrow(params.trackId);
  const manifest = loadCoachingSkillManifest(params.slug);
  const overrides = params.contextOverrides ?? {};

  let deterministic: {
    output: CoachingSkillOutput;
    snapshot: Record<string, unknown>;
  };

  switch (params.slug) {
    case "cutoff-navigator":
      deterministic = await runCutoffNavigatorDeterministic(track, manifest, overrides);
      break;
    case "dynamic-pivot-coach":
      deterministic = await runDynamicPivotCoachDeterministic(track, manifest, overrides);
      break;
    case "paper-craft-strategist":
      deterministic = await runPaperCraftStrategistDeterministic(track, manifest);
      break;
    case "growing-syllabus-curator":
      deterministic = await runGrowingSyllabusCuratorDeterministic(track, manifest);
      break;
    case "spaced-revision-architect":
      deterministic = await runSpacedRevisionArchitectDeterministic(
        track,
        manifest,
        overrides
      );
      break;
    case "error-autopsy-mentor":
      deterministic = await runErrorAutopsyMentorDeterministic(track, manifest);
      break;
  }

  const finalOutput =
    params.useAi !== false
      ? await maybeEnrichWithGemini({
          manifest,
          track,
          baseline: deterministic.output,
          snapshot: deterministic.snapshot,
        })
      : deterministic.output;

  const db = await getDbClient();
  const runId = newId();
  const triggerEvent =
    typeof params.triggerEvent === "string" && params.triggerEvent.trim()
      ? params.triggerEvent.trim().slice(0, 120)
      : "manual";
  const inputSnapshotJson = JSON.stringify(deterministic.snapshot);
  const outputJson = JSON.stringify(finalOutput);
  const createdAt = nowIso();

  await db.execute(
    `INSERT INTO coaching_skill_runs (
      id, track_id, skill_slug, trigger_event, input_snapshot_json,
      output_json, model_used, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      runId,
      track.id,
      params.slug,
      triggerEvent,
      inputSnapshotJson,
      outputJson,
      finalOutput.modelUsed,
      createdAt,
    ]
  );

  return {
    id: runId,
    track_id: track.id,
    skill_slug: params.slug,
    trigger_event: triggerEvent,
    input_snapshot_json: inputSnapshotJson,
    output_json: outputJson,
    model_used: finalOutput.modelUsed,
    created_at: createdAt,
    output: finalOutput,
  };
}

interface RawSkillRunRow {
  id: string;
  track_id: string;
  skill_slug: string;
  trigger_event: string;
  input_snapshot_json: string;
  output_json: string;
  model_used: string;
  created_at: string;
}

function hydrateSkillRunRow(row: RawSkillRunRow): CoachingSkillRunRecord {
  const slug = isCoachingSkillSlug(row.skill_slug)
    ? row.skill_slug
    : "cutoff-navigator";
  const parsedOutput = safeJsonParse<CoachingSkillOutput | undefined>(
    row.output_json,
    undefined
  );
  return {
    id: row.id,
    track_id: row.track_id,
    skill_slug: slug,
    trigger_event: row.trigger_event,
    input_snapshot_json: row.input_snapshot_json,
    output_json: row.output_json,
    model_used: row.model_used,
    created_at: row.created_at,
    ...(parsedOutput ? { output: parsedOutput } : {}),
  };
}

export async function listCoachingSkillRuns(
  trackId: string,
  opts?: { slug?: CoachingSkillSlug; limit?: number }
): Promise<{
  manifests: CoachingSkillManifest[];
  latestBySlug: Partial<Record<CoachingSkillSlug, CoachingSkillRunRecord>>;
  recentRuns: CoachingSkillRunRecord[];
}> {
  const track = await loadTrackOrThrow(trackId);
  if (opts?.slug !== undefined && !isCoachingSkillSlug(opts.slug)) {
    throw new CoachingSkillError(
      `Invalid coaching skill slug "${String(opts.slug)}".`,
      400,
      "INVALID_SKILL_SLUG"
    );
  }

  const limit =
    typeof opts?.limit === "number" && Number.isFinite(opts.limit)
      ? Math.min(100, Math.max(1, Math.round(opts.limit)))
      : 30;

  const db = await getDbClient();
  const rows = opts?.slug
    ? await db.query<RawSkillRunRow>(
        `SELECT * FROM coaching_skill_runs
             WHERE track_id = ? AND skill_slug = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?`,
        [track.id, opts.slug, limit]
      )
    : await db.query<RawSkillRunRow>(
        `SELECT * FROM coaching_skill_runs
             WHERE track_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?`,
        [track.id, limit]
      );

  const recentRuns = rows.map(hydrateSkillRunRow);

  // Also ensure latestBySlug captures the newest run per slug even if limit < total runs
  const latestRows = opts?.slug
    ? rows.slice(0, 1)
    : await db.query<RawSkillRunRow>(
        `SELECT r.*
             FROM coaching_skill_runs r
             WHERE r.track_id = ?
               AND r.rowid = (
                 SELECT r2.rowid
                 FROM coaching_skill_runs r2
                 WHERE r2.track_id = r.track_id AND r2.skill_slug = r.skill_slug
                 ORDER BY r2.created_at DESC, r2.rowid DESC
                 LIMIT 1
               )
             ORDER BY r.created_at DESC, r.rowid DESC`,
        [track.id]
      );

  const latestBySlug: Partial<Record<CoachingSkillSlug, CoachingSkillRunRecord>> = {};
  for (const row of latestRows) {
    const hydrated = hydrateSkillRunRow(row);
    latestBySlug[hydrated.skill_slug] = hydrated;
  }

  return {
    manifests: listCoachingSkillManifests(),
    latestBySlug,
    recentRuns,
  };
}
