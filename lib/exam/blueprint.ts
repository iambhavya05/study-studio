import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { getDbClient } from "@/lib/db/client";
import { newId, nowIso } from "@/lib/db";
import {
  buildNlsat2027Config,
  NLSAT_2027_SLUG,
  seedNlsat2027Profile,
} from "@/lib/exam/seeds/nlsat-2027";
import {
  extractDatesFromText,
  extractOfficialDateMilestones,
} from "@/lib/exams/blueprint-parser";
import { extractWebsiteToMarkdown } from "@/lib/ingestion/extractors";
import type {
  ExamConfig,
  ExamProfile,
  ExamProfileStatus,
  ExamSectionConfig,
  FieldProvenance,
  FSRSNodeState,
  FSRSRecord,
  LearningNode,
  LearningNodeKind,
  NodeEdge,
  NodeRelationType,
  SubjectiveRubricCriterion,
  SubjectiveTemplateDefault,
} from "@/lib/exam/types";

export class BlueprintError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "BLUEPRINT_ERROR") {
    super(message);
    this.name = "BlueprintError";
    this.status = status;
    this.code = code;
  }
}

export interface BlueprintGraphResult {
  profile: ExamProfile | null;
  nodes: LearningNode[];
  edges: NodeEdge[];
}

export interface DraftExamBlueprintInput {
  examName: string;
  notificationText?: string;
  sourceUrl?: string;
  cycleYear?: number;
}

export interface ExamBlueprintDraft {
  profile: ExamProfile;
  nodes: LearningNode[];
  edges: NodeEdge[];
  field_provenance: Record<string, FieldProvenance>;
  used_ai: boolean;
  source_excerpt?: string;
  notes?: string[];
}

export interface ConfirmBlueprintNodeInput {
  id?: string;
  parent_id?: string | null;
  kind?: LearningNodeKind | string;
  section_key?: string;
  title: string;
  description?: string;
  exam_weightage?: number;
  required_bloom_level?: string;
  estimated_minutes?: number;
  sort_order?: number;
}

export interface ConfirmBlueprintEdgeInput {
  id?: string;
  from_node_id: string;
  to_node_id: string;
  relation_type?: NodeRelationType | string;
}

export interface ConfirmBlueprintInput {
  profile: Partial<ExamProfile> & { name: string };
  nodes: ConfirmBlueprintNodeInput[];
  edges?: ConfirmBlueprintEdgeInput[];
}

export interface UpdateExamConfigPatch {
  config?: Partial<ExamConfig>;
  name?: string;
  conducting_body?: string;
  cycle_year?: number;
  exam_date?: string | null;
  application_deadline?: string | null;
  is_recurring?: boolean;
  status?: ExamProfileStatus;
}

interface ExamProfileDbRow {
  id: string;
  slug: string;
  name: string;
  conducting_body: string;
  cycle_year: number;
  exam_date: string | null;
  application_deadline: string | null;
  is_recurring: number;
  status: string;
  config_json: string;
  created_at: string;
  updated_at: string;
}

interface LearningNodeJoinRow {
  id: string;
  exam_profile_id: string;
  parent_id: string | null;
  kind: string;
  section_key: string;
  title: string;
  description: string;
  exam_weightage: number;
  required_bloom_level: string;
  estimated_minutes: number;
  sort_order: number;
  fsrs_state: string | null;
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

const VALID_DELIVERY_MODES = new Set([
  "offline_pen_paper",
  "cbt",
  "hybrid",
]);
const VALID_MODALITIES = new Set([
  "mcq",
  "subjective",
  "numerical",
  "hybrid",
]);
const VALID_BLOOM_LEVELS = new Set([
  "remember",
  "understand",
  "apply",
  "analyze",
  "evaluate",
  "create",
]);
const VALID_RELATIONS = new Set<NodeRelationType>([
  "prerequisite",
  "maps_to",
  "related",
]);

function parseConfigSafe(raw: string): ExamConfig | undefined {
  try {
    const parsed = JSON.parse(raw) as ExamConfig;
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function hydrateExamProfileRow(row: ExamProfileDbRow): ExamProfile {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    conducting_body: row.conducting_body,
    cycle_year: Number(row.cycle_year),
    exam_date: row.exam_date ?? null,
    application_deadline: row.application_deadline ?? null,
    is_recurring: Boolean(row.is_recurring),
    status: row.status === "verified" ? "verified" : "draft",
    config_json: row.config_json,
    config: parseConfigSafe(row.config_json),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function listExamProfiles(): Promise<ExamProfile[]> {
  const db = await getDbClient();
  const rows = await db.query<ExamProfileDbRow>(
    `SELECT * FROM exam_profiles
     ORDER BY CASE WHEN status = 'verified' THEN 0 ELSE 1 END,
              updated_at DESC,
              created_at DESC`
  );
  return rows.map(hydrateExamProfileRow);
}

export async function getExamProfileById(id: string): Promise<ExamProfile | null> {
  const cleanId = (id || "").trim();
  if (!cleanId) return null;
  const db = await getDbClient();
  const row = await db.queryOne<ExamProfileDbRow>(
    "SELECT * FROM exam_profiles WHERE id = ? LIMIT 1",
    [cleanId]
  );
  return row ? hydrateExamProfileRow(row) : null;
}

export async function getExamProfileBySlug(slug: string): Promise<ExamProfile | null> {
  const cleanSlug = (slug || "").trim();
  if (!cleanSlug) return null;
  const db = await getDbClient();
  const row = await db.queryOne<ExamProfileDbRow>(
    "SELECT * FROM exam_profiles WHERE slug = ? LIMIT 1",
    [cleanSlug]
  );
  return row ? hydrateExamProfileRow(row) : null;
}

export async function getActiveOrDefaultExamProfile(): Promise<ExamProfile> {
  const profiles = await listExamProfiles();
  if (profiles.length === 0) {
    return (await seedNlsat2027Profile()).profile;
  }
  return profiles[0];
}

const LEARNING_NODE_JOIN_SELECT = `SELECT
  ln.id,
  ln.exam_profile_id,
  ln.parent_id,
  ln.kind,
  ln.section_key,
  ln.title,
  ln.description,
  ln.exam_weightage,
  ln.required_bloom_level,
  ln.estimated_minutes,
  ln.sort_order,
  nmf.state AS fsrs_state,
  nmf.stability AS fsrs_stability,
  nmf.difficulty AS fsrs_difficulty,
  nmf.elapsed_days AS fsrs_elapsed_days,
  nmf.scheduled_days AS fsrs_scheduled_days,
  nmf.reps AS fsrs_reps,
  nmf.lapses AS fsrs_lapses,
  nmf.last_review_at AS fsrs_last_review_at,
  nmf.next_review_at AS fsrs_next_review_at,
  nmf.evidence_count AS fsrs_evidence_count,
  COALESCE(ncl_agg.linked_chunk_count, 0) AS linked_chunk_count,
  COALESCE(ncl_agg.conflict_count, 0) AS conflict_count
FROM learning_nodes ln
LEFT JOIN node_mastery_fsrs nmf ON nmf.node_id = ln.id
LEFT JOIN (
  SELECT node_id,
         COUNT(*) AS linked_chunk_count,
         COALESCE(SUM(conflict_flag), 0) AS conflict_count
  FROM node_chunk_links
  GROUP BY node_id
) ncl_agg ON ncl_agg.node_id = ln.id`;

function mapLearningNodeJoinRow(row: LearningNodeJoinRow): LearningNode {
  const mastery: FSRSRecord = row.fsrs_state
    ? {
        node_id: row.id,
        state: row.fsrs_state as FSRSNodeState,
        stability: Number(row.fsrs_stability ?? 0),
        difficulty: Number(row.fsrs_difficulty ?? 0),
        elapsed_days: Number(row.fsrs_elapsed_days ?? 0),
        scheduled_days: Number(row.fsrs_scheduled_days ?? 0),
        reps: Number(row.fsrs_reps ?? 0),
        lapses: Number(row.fsrs_lapses ?? 0),
        last_review_at: row.fsrs_last_review_at ?? null,
        next_review_at: row.fsrs_next_review_at ?? null,
        evidence_count: Number(row.fsrs_evidence_count ?? 0),
      }
    : {
        node_id: row.id,
        state: "untested",
        stability: 0,
        difficulty: 0,
        elapsed_days: 0,
        scheduled_days: 0,
        reps: 0,
        lapses: 0,
        last_review_at: null,
        next_review_at: null,
        evidence_count: 0,
      };

  return {
    id: row.id,
    exam_profile_id: row.exam_profile_id,
    parent_id: row.parent_id ?? null,
    kind: row.kind === "knowledge" ? "knowledge" : "competency",
    section_key: row.section_key,
    title: row.title,
    description: row.description,
    exam_weightage: Number(row.exam_weightage ?? 0),
    required_bloom_level: row.required_bloom_level,
    estimated_minutes: Number(row.estimated_minutes ?? 30),
    sort_order: Number(row.sort_order ?? 0),
    mastery,
    linked_chunk_count: Number(row.linked_chunk_count ?? 0),
    conflict_count: Number(row.conflict_count ?? 0),
  };
}

export async function getLearningNodeById(
  nodeId: string
): Promise<LearningNode | null> {
  const cleanId = (nodeId || "").trim();
  if (!cleanId) return null;
  const db = await getDbClient();
  const row = await db.queryOne<LearningNodeJoinRow>(
    `${LEARNING_NODE_JOIN_SELECT}
     WHERE ln.id = ?`,
    [cleanId]
  );
  return row ? mapLearningNodeJoinRow(row) : null;
}

export async function listLearningNodesWithMastery(
  examProfileId: string
): Promise<BlueprintGraphResult> {
  const profile = await getExamProfileById(examProfileId);
  if (!profile) {
    return { profile: null, nodes: [], edges: [] };
  }

  const db = await getDbClient();
  const nodeRows = await db.query<LearningNodeJoinRow>(
    `${LEARNING_NODE_JOIN_SELECT}
     WHERE ln.exam_profile_id = ?
     ORDER BY ln.sort_order ASC, ln.title ASC`,
    [profile.id]
  );

  const nodes: LearningNode[] = nodeRows.map(mapLearningNodeJoinRow);

  const edges = await db.query<NodeEdge>(
    `SELECT ne.id, ne.from_node_id, ne.to_node_id, ne.relation_type
     FROM node_edges ne
     JOIN learning_nodes fn ON fn.id = ne.from_node_id
     JOIN learning_nodes tn ON tn.id = ne.to_node_id
     WHERE fn.exam_profile_id = ? AND tn.exam_profile_id = ?`,
    [profile.id, profile.id]
  );

  return { profile, nodes, edges };
}

function slugify(raw: string): string {
  const s = (raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return s || "exam-blueprint";
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const num = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeIsoDate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  return null;
}

function normalizeRubricCriteria(
  raw: unknown,
  targetMarks: number
): SubjectiveRubricCriterion[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    const a = Math.max(1, Math.round(targetMarks * 0.25));
    const b = Math.max(1, Math.round(targetMarks * 0.45));
    const c = Math.max(1, targetMarks - a - b);
    return [
      {
        key: "conceptual_accuracy",
        label: "Conceptual & Statutory Accuracy",
        max_marks: a,
        description: "Defines governing principles and thresholds accurately.",
      },
      {
        key: "structured_application",
        label: "Structured Application & Analysis",
        max_marks: b,
        description: "Applies rules systematically to the facts or prompt.",
      },
      {
        key: "clarity_nuance",
        label: "Nuance, Counterarguments & Precision",
        max_marks: c,
        description: "Addresses exceptions, counter-views, and concise framing.",
      },
    ];
  }

  return raw.slice(0, 8).map((item, idx) => {
    const rec = (item && typeof item === "object" ? item : {}) as Record<
      string,
      unknown
    >;
    const label =
      typeof rec.label === "string" && rec.label.trim()
        ? rec.label.trim()
        : `Criterion ${idx + 1}`;
    const key =
      typeof rec.key === "string" && rec.key.trim()
        ? slugify(rec.key).replace(/-/g, "_")
        : slugify(label).replace(/-/g, "_");
    return {
      key,
      label,
      max_marks: clampNumber(rec.max_marks, 0.5, 100, 3),
      description:
        typeof rec.description === "string" ? rec.description.trim() : "",
    };
  });
}

function normalizeSubjectiveTemplates(
  raw: unknown
): SubjectiveTemplateDefault[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((item) => item && typeof item === "object")
    .slice(0, 10)
    .map((item, idx) => {
      const rec = item as Record<string, unknown>;
      const qCount = Math.max(1, Math.round(clampNumber(rec.question_count, 1, 100, 1)));
      const marksPerQ = clampNumber(rec.marks_per_question, 0.5, 250, 10);
      const totalMarks = Math.round(qCount * marksPerQ * 100) / 100;
      const partKey =
        typeof rec.part_key === "string" && rec.part_key.trim()
          ? rec.part_key.trim()
          : `part_b_${idx + 1}`;
      return {
        id:
          typeof rec.id === "string" && rec.id.trim()
            ? rec.id.trim()
            : `template-${partKey}-${idx + 1}`,
        title:
          typeof rec.title === "string" && rec.title.trim()
            ? rec.title.trim()
            : `Subjective Section ${idx + 1}`,
        part_key: partKey,
        question_count: qCount,
        marks_per_question: marksPerQ,
        total_marks: totalMarks,
        ...(typeof rec.word_limit === "number" && rec.word_limit > 0
          ? { word_limit: Math.round(rec.word_limit) }
          : {}),
        ...(typeof rec.no_prior_legal_knowledge === "boolean"
          ? { no_prior_legal_knowledge: rec.no_prior_legal_knowledge }
          : {}),
        editable: rec.editable === false ? false : true,
        rubric: normalizeRubricCriteria(rec.rubric, marksPerQ),
        provenance:
          rec.provenance === "official" ? "official" : "ai_inferred",
      };
    });
}

interface PresetNodeSpec {
  key: string;
  kind: LearningNodeKind;
  section_key: string;
  title: string;
  description: string;
  exam_weightage: number;
  required_bloom_level: string;
  estimated_minutes: number;
}

interface PresetEdgeSpec {
  fromKey: string;
  toKey: string;
  relation_type: NodeRelationType;
}

interface ExamPreset {
  name: string;
  conducting_body: string;
  is_recurring: boolean;
  config: ExamConfig;
  nodes: PresetNodeSpec[];
  edges: PresetEdgeSpec[];
}

function buildPresetNodes(
  profileId: string,
  specs: PresetNodeSpec[]
): { nodes: LearningNode[]; keyToId: Map<string, string> } {
  const keyToId = new Map<string, string>();
  const nodes: LearningNode[] = specs.map((spec, idx) => {
    const id = `draft-node-${idx + 1}-${spec.key}`;
    keyToId.set(spec.key, id);
    return {
      id,
      exam_profile_id: profileId,
      parent_id: null,
      kind: spec.kind,
      section_key: spec.section_key,
      title: spec.title,
      description: spec.description,
      exam_weightage: spec.exam_weightage,
      required_bloom_level: spec.required_bloom_level,
      estimated_minutes: spec.estimated_minutes,
      sort_order: (idx + 1) * 10,
      mastery: {
        node_id: id,
        state: "untested",
        stability: 0,
        difficulty: 0,
        elapsed_days: 0,
        scheduled_days: 0,
        reps: 0,
        lapses: 0,
        last_review_at: null,
        next_review_at: null,
        evidence_count: 0,
      },
      linked_chunk_count: 0,
      conflict_count: 0,
    };
  });
  return { nodes, keyToId };
}

function buildPresetEdges(
  specs: PresetEdgeSpec[],
  keyToId: Map<string, string>
): NodeEdge[] {
  const edges: NodeEdge[] = [];
  specs.forEach((edge, idx) => {
    const fromId = keyToId.get(edge.fromKey);
    const toId = keyToId.get(edge.toKey);
    if (fromId && toId && fromId !== toId) {
      edges.push({
        id: `draft-edge-${idx + 1}`,
        from_node_id: fromId,
        to_node_id: toId,
        relation_type: edge.relation_type,
      });
    }
  });
  return edges;
}

function resolveKnownExamPreset(
  examName: string,
  cycleYear: number
): ExamPreset | null {
  const lower = examName.toLowerCase();

  if (/\bnlsat\b/.test(lower)) {
    const nlsatCfg = buildNlsat2027Config();
    return {
      name: examName.trim(),
      conducting_body: "NLSIU Bengaluru",
      is_recurring: true,
      config: nlsatCfg,
      nodes: [
        {
          key: "rc-main",
          kind: "competency",
          section_key: "part-a-rc",
          title: "Central Thesis & Passage Architecture",
          description: "Identify main claim, structure, and argument arc across dense prose.",
          exam_weightage: 17,
          required_bloom_level: "understand",
          estimated_minutes: 35,
        },
        {
          key: "cr-premise",
          kind: "competency",
          section_key: "part-a-cr",
          title: "Premise & Conclusion Identification",
          description: "Decompose arguments into premises, assumptions, and conclusions.",
          exam_weightage: 9,
          required_bloom_level: "analyze",
          estimated_minutes: 35,
        },
        {
          key: "cr-assumptions",
          kind: "competency",
          section_key: "part-a-cr",
          title: "Hidden Assumptions & Strengthen / Weaken",
          description: "Surface necessary assumptions and test evidence relevance.",
          exam_weightage: 8,
          required_bloom_level: "evaluate",
          estimated_minutes: 40,
        },
        {
          key: "ca-rolling",
          kind: "knowledge",
          section_key: "part-a-ca",
          title: "Rolling 12-18M Constitutional & Policy Current Affairs",
          description: "Track courts, bills, governance, economy, and global affairs.",
          exam_weightage: 16,
          required_bloom_level: "understand",
          estimated_minutes: 45,
        },
        {
          key: "legal-rule",
          kind: "competency",
          section_key: "part-b-legal",
          title: "Rule Extraction (Statutory / Principle)",
          description: "Extract elements and provisos directly from unseen prompt rules.",
          exam_weightage: 20,
          required_bloom_level: "analyze",
          estimated_minutes: 45,
        },
        {
          key: "legal-irac",
          kind: "competency",
          section_key: "part-b-legal",
          title: "IRAC Structured Legal Reasoning",
          description: "Apply extracted rules to facts with counterarguments and exceptions.",
          exam_weightage: 20,
          required_bloom_level: "evaluate",
          estimated_minutes: 50,
        },
        {
          key: "essay-precision",
          kind: "competency",
          section_key: "part-b-essay",
          title: "500-Word Analytical Essay & Counter-Arguments",
          description: "Formulate thesis, balanced rebuttal, and crisp 500-word prose.",
          exam_weightage: 10,
          required_bloom_level: "create",
          estimated_minutes: 40,
        },
      ],
      edges: [
        { fromKey: "cr-premise", toKey: "cr-assumptions", relation_type: "prerequisite" },
        { fromKey: "cr-premise", toKey: "legal-rule", relation_type: "prerequisite" },
        { fromKey: "legal-rule", toKey: "legal-irac", relation_type: "prerequisite" },
        { fromKey: "cr-assumptions", toKey: "essay-precision", relation_type: "related" },
      ],
    };
  }

  if (/\b(?:upsc|civil\s+services|\bcse\b|\bias\b)\b/.test(lower)) {
    return {
      name: examName.trim() || `UPSC CSE ${cycleYear}`,
      conducting_body: "Union Public Service Commission (UPSC)",
      is_recurring: true,
      config: {
        delivery_mode: "offline_pen_paper",
        duration_minutes: 120,
        total_marks: 400,
        correct_marks: 2,
        wrong_penalty: 0.67,
        unanswered_penalty: 0,
        rolling_ca_window_months: 18,
        daily_target_minutes: 180,
        daily_target_nodes: 4,
        sections: [
          {
            section_key: "prelims-gs1",
            label: "Prelims General Studies I",
            part: "Prelims",
            modality: "mcq",
            question_count: 100,
            max_marks: 200,
            weightage_percent: 50,
            correct_marks: 2,
            wrong_penalty: 0.67,
            unanswered_penalty: 0,
            target_seconds_per_question: 65,
            notes: "Merit-determining prelims paper (+2 / -1/3rd negative marking).",
          },
          {
            section_key: "prelims-csat",
            label: "Prelims CSAT (Paper II - Qualifying)",
            part: "Prelims",
            modality: "mcq",
            question_count: 80,
            max_marks: 200,
            weightage_percent: 20,
            correct_marks: 2.5,
            wrong_penalty: 0.83,
            unanswered_penalty: 0,
            target_seconds_per_question: 80,
            notes: "Qualifying paper requiring minimum 33% (66/200).",
          },
          {
            section_key: "mains-gs-essay",
            label: "Mains GS & Analytical Essay",
            part: "Mains",
            modality: "subjective",
            question_count: 20,
            max_marks: 250,
            weightage_percent: 30,
            correct_marks: 12.5,
            wrong_penalty: 0,
            unanswered_penalty: 0,
            notes: "Editable Mains GS / Essay subjective answer-writing template.",
          },
        ],
        subjective_templates: [
          {
            id: "upsc-mains-gs-template",
            title: "UPSC Mains 10/15-Marker GS Answer Structure",
            part_key: "mains_gs_essay",
            question_count: 20,
            marks_per_question: 12.5,
            total_marks: 250,
            word_limit: 200,
            editable: true,
            provenance: "ai_inferred",
            rubric: [
              {
                key: "intro_context",
                label: "Contextual Introduction",
                max_marks: 2.5,
                description: "Anchors answer in constitutional article, committee, or current data.",
              },
              {
                key: "multi_dimensional_body",
                label: "Multi-Dimensional Analysis",
                max_marks: 6,
                description: "Addresses social, economic, legal, and administrative dimensions cleanly.",
              },
              {
                key: "way_forward",
                label: "Balanced Way Forward",
                max_marks: 4,
                description: "Proposes actionable institutional reforms and balanced conclusion.",
              },
            ],
          },
        ],
      },
      nodes: [
        {
          key: "polity-const",
          kind: "knowledge",
          section_key: "prelims-gs1",
          title: "Indian Constitution, Polity & Governance",
          description: "Fundamental Rights, Parliament, Federalism, Judiciary, and Constitutional Bodies.",
          exam_weightage: 18,
          required_bloom_level: "analyze",
          estimated_minutes: 60,
        },
        {
          key: "economy-macro",
          kind: "knowledge",
          section_key: "prelims-gs1",
          title: "Indian Economy, Fiscal & Monetary Policy",
          description: "GDP accounting, RBI policy instruments, Union Budget, and external sector.",
          exam_weightage: 16,
          required_bloom_level: "apply",
          estimated_minutes: 55,
        },
        {
          key: "history-culture",
          kind: "knowledge",
          section_key: "prelims-gs1",
          title: "Modern History, Freedom Struggle & Culture",
          description: "Chronology, socio-religious reforms, constitutional acts, and Indian heritage.",
          exam_weightage: 14,
          required_bloom_level: "understand",
          estimated_minutes: 50,
        },
        {
          key: "geo-env",
          kind: "knowledge",
          section_key: "prelims-gs1",
          title: "Geography, Climate & Biodiversity",
          description: "Monsoon systems, river basins, Protected Areas, and climate conventions.",
          exam_weightage: 14,
          required_bloom_level: "understand",
          estimated_minutes: 50,
        },
        {
          key: "csat-rc-quant",
          kind: "competency",
          section_key: "prelims-csat",
          title: "CSAT Inference, Quant & Data Sufficiency",
          description: "Passage inference, numeracy, permutations, and logical deduction for 33%+ safety.",
          exam_weightage: 14,
          required_bloom_level: "apply",
          estimated_minutes: 45,
        },
        {
          key: "mains-synthesis",
          kind: "competency",
          section_key: "mains-gs-essay",
          title: "Mains Directive Words & Inter-Disciplinary Synthesis",
          description: "Structure 'Critically Examine' and 'Discuss' answers within 150-250 words.",
          exam_weightage: 24,
          required_bloom_level: "evaluate",
          estimated_minutes: 55,
        },
      ],
      edges: [
        { fromKey: "polity-const", toKey: "mains-synthesis", relation_type: "prerequisite" },
        { fromKey: "economy-macro", toKey: "mains-synthesis", relation_type: "prerequisite" },
        { fromKey: "geo-env", toKey: "mains-synthesis", relation_type: "related" },
      ],
    };
  }

  if (/\b(?:rjs|rajasthan\s+judicial|judicial\s+service)\b/.test(lower)) {
    return {
      name: examName.trim() || `RJS ${cycleYear}`,
      conducting_body: "High Court of Judicature for Rajasthan",
      is_recurring: true,
      config: {
        delivery_mode: "offline_pen_paper",
        duration_minutes: 120,
        total_marks: 100,
        correct_marks: 1,
        wrong_penalty: 0,
        unanswered_penalty: 0,
        daily_target_minutes: 120,
        daily_target_nodes: 3,
        sections: [
          {
            section_key: "rjs-prelims-law",
            label: "Prelims Law (Civil & Criminal)",
            part: "Prelims",
            modality: "mcq",
            question_count: 70,
            max_marks: 70,
            weightage_percent: 50,
            correct_marks: 1,
            wrong_penalty: 0,
            unanswered_penalty: 0,
            target_seconds_per_question: 60,
          },
          {
            section_key: "rjs-prelims-lang",
            label: "Hindi & English Proficiency",
            part: "Prelims",
            modality: "mcq",
            question_count: 30,
            max_marks: 30,
            weightage_percent: 20,
            correct_marks: 1,
            wrong_penalty: 0,
            unanswered_penalty: 0,
            target_seconds_per_question: 50,
          },
          {
            section_key: "rjs-mains-judgment",
            label: "Mains Judgment Writing & Law Papers",
            part: "Mains",
            modality: "subjective",
            question_count: 6,
            max_marks: 100,
            weightage_percent: 30,
            correct_marks: 16.67,
            wrong_penalty: 0,
            unanswered_penalty: 0,
          },
        ],
        subjective_templates: [
          {
            id: "rjs-mains-judgment-template",
            title: "RJS Mains Judgment / Charge Framing & Essay",
            part_key: "rjs_mains_judgment",
            question_count: 4,
            marks_per_question: 25,
            total_marks: 100,
            editable: true,
            provenance: "ai_inferred",
            rubric: [
              {
                key: "statutory_provisions",
                label: "Statutory Bare-Act Precision",
                max_marks: 8,
                description: "Cites exact sections, ingredients, and procedural jurisdiction.",
              },
              {
                key: "issue_framing",
                label: "Issues / Charges & Appreciation of Evidence",
                max_marks: 10,
                description: "Frames distinct issues/charges and weighs burden of proof.",
              },
              {
                key: "operative_order",
                label: "Reasoned Operative Order",
                max_marks: 7,
                description: "States legally sound decree/sentence with procedural compliance.",
              },
            ],
          },
        ],
      },
      nodes: [
        {
          key: "rjs-civil-bare",
          kind: "knowledge",
          section_key: "rjs-prelims-law",
          title: "CPC, Contract, Specific Relief & Limitation",
          description: "Jurisdiction, pleadings, injunctions, breach remedies, and limitation periods.",
          exam_weightage: 25,
          required_bloom_level: "apply",
          estimated_minutes: 50,
        },
        {
          key: "rjs-criminal-bare",
          kind: "knowledge",
          section_key: "rjs-prelims-law",
          title: "Criminal Procedure (BNSS/CrPC), Substantive Law & Evidence",
          description: "Arrest, bail, cognizance, trial stages, admissibility, and burden of proof.",
          exam_weightage: 25,
          required_bloom_level: "apply",
          estimated_minutes: 55,
        },
        {
          key: "rjs-local-acts",
          kind: "knowledge",
          section_key: "rjs-prelims-law",
          title: "Constitution, Interpretation & Rajasthan Rent Control",
          description: "Constitutional remedies, interpretation principles, and state-specific rent provisions.",
          exam_weightage: 15,
          required_bloom_level: "understand",
          estimated_minutes: 40,
        },
        {
          key: "rjs-lang-prof",
          kind: "competency",
          section_key: "rjs-prelims-lang",
          title: "Hindi Vyakaran & English Legal Usage",
          description: "Sandhi, samas, idioms, precis, and precise judicial grammar.",
          exam_weightage: 15,
          required_bloom_level: "apply",
          estimated_minutes: 35,
        },
        {
          key: "rjs-judgment-writing",
          kind: "competency",
          section_key: "rjs-mains-judgment",
          title: "Civil & Criminal Judgment Writing",
          description: "Draft marshalling of evidence, issue-wise findings, and operative decrees.",
          exam_weightage: 20,
          required_bloom_level: "create",
          estimated_minutes: 60,
        },
      ],
      edges: [
        { fromKey: "rjs-civil-bare", toKey: "rjs-judgment-writing", relation_type: "prerequisite" },
        { fromKey: "rjs-criminal-bare", toKey: "rjs-judgment-writing", relation_type: "prerequisite" },
      ],
    };
  }

  if (/\bgate\b/.test(lower)) {
    return {
      name: examName.trim() || `GATE ${cycleYear}`,
      conducting_body: "IIT / IISc GATE Organizing Institute",
      is_recurring: true,
      config: {
        delivery_mode: "cbt",
        duration_minutes: 180,
        total_marks: 100,
        correct_marks: 1,
        wrong_penalty: 0.33,
        unanswered_penalty: 0,
        daily_target_minutes: 120,
        daily_target_nodes: 3,
        sections: [
          {
            section_key: "gate-ga",
            label: "General Aptitude",
            part: "Part A",
            modality: "mcq",
            question_count: 10,
            max_marks: 15,
            weightage_percent: 15,
            correct_marks: 1.5,
            wrong_penalty: 0.5,
            unanswered_penalty: 0,
            target_seconds_per_question: 90,
          },
          {
            section_key: "gate-eng-math",
            label: "Engineering Mathematics",
            part: "Part B",
            modality: "hybrid",
            question_count: 11,
            max_marks: 13,
            weightage_percent: 13,
            correct_marks: 1.18,
            wrong_penalty: 0.33,
            unanswered_penalty: 0,
            target_seconds_per_question: 150,
          },
          {
            section_key: "gate-core",
            label: "Core Subject (MCQ, MSQ & NAT)",
            part: "Part B",
            modality: "hybrid",
            question_count: 44,
            max_marks: 72,
            weightage_percent: 72,
            correct_marks: 1.64,
            wrong_penalty: 0.33,
            unanswered_penalty: 0,
            target_seconds_per_question: 175,
            notes: "Note: MSQ and NAT questions carry zero negative marking in GATE.",
          },
        ],
      },
      nodes: [
        {
          key: "gate-ga-quant",
          kind: "competency",
          section_key: "gate-ga",
          title: "Verbal, Quantitative & Spatial Aptitude",
          description: "Quick accuracy on probability, graphs, grammar, and spatial reasoning.",
          exam_weightage: 15,
          required_bloom_level: "apply",
          estimated_minutes: 35,
        },
        {
          key: "gate-math-found",
          kind: "knowledge",
          section_key: "gate-eng-math",
          title: "Linear Algebra, Calculus & Probability",
          description: "Eigenvalues, differential equations, random variables, and numerical methods.",
          exam_weightage: 15,
          required_bloom_level: "apply",
          estimated_minutes: 50,
        },
        {
          key: "gate-core-theory",
          kind: "knowledge",
          section_key: "gate-core",
          title: "Core Domain Foundations & Theorems",
          description: "Master first-principles definitions, invariants, and boundary conditions.",
          exam_weightage: 35,
          required_bloom_level: "understand",
          estimated_minutes: 60,
        },
        {
          key: "gate-nat-msq",
          kind: "competency",
          section_key: "gate-core",
          title: "Multi-Concept NAT & MSQ Verification",
          description: "Solve multi-step numerical problems cleanly without virtual-calculator errors.",
          exam_weightage: 35,
          required_bloom_level: "analyze",
          estimated_minutes: 55,
        },
      ],
      edges: [
        { fromKey: "gate-math-found", toKey: "gate-nat-msq", relation_type: "prerequisite" },
        { fromKey: "gate-core-theory", toKey: "gate-nat-msq", relation_type: "prerequisite" },
      ],
    };
  }

  if (/\bjee\b/.test(lower)) {
    const isAdv = /advanced/i.test(lower);
    return {
      name: examName.trim() || (isAdv ? `JEE Advanced ${cycleYear}` : `JEE Main ${cycleYear}`),
      conducting_body: isAdv ? "IIT (JAB)" : "National Testing Agency (NTA)",
      is_recurring: true,
      config: {
        delivery_mode: "cbt",
        duration_minutes: 180,
        total_marks: 300,
        correct_marks: 4,
        wrong_penalty: 1,
        unanswered_penalty: 0,
        daily_target_minutes: 180,
        daily_target_nodes: 3,
        sections: [
          {
            section_key: "jee-physics",
            label: "Physics",
            part: "Part A",
            modality: "hybrid",
            question_count: 25,
            max_marks: 100,
            weightage_percent: 33.33,
            correct_marks: 4,
            wrong_penalty: 1,
            unanswered_penalty: 0,
            target_seconds_per_question: 140,
          },
          {
            section_key: "jee-chemistry",
            label: "Chemistry",
            part: "Part A",
            modality: "hybrid",
            question_count: 25,
            max_marks: 100,
            weightage_percent: 33.33,
            correct_marks: 4,
            wrong_penalty: 1,
            unanswered_penalty: 0,
            target_seconds_per_question: 100,
          },
          {
            section_key: "jee-math",
            label: "Mathematics",
            part: "Part A",
            modality: "hybrid",
            question_count: 25,
            max_marks: 100,
            weightage_percent: 33.34,
            correct_marks: 4,
            wrong_penalty: 1,
            unanswered_penalty: 0,
            target_seconds_per_question: 180,
          },
        ],
      },
      nodes: [
        {
          key: "jee-mech-em",
          kind: "competency",
          section_key: "jee-physics",
          title: "Mechanics, Rotational Dynamics & Electromagnetism",
          description: "Free-body conservation laws, Gauss/Faraday applications, and circuit transients.",
          exam_weightage: 33,
          required_bloom_level: "analyze",
          estimated_minutes: 60,
        },
        {
          key: "jee-chem-core",
          kind: "knowledge",
          section_key: "jee-chemistry",
          title: "Physical Thermodynamics, Kinetics & Organic Mechanisms",
          description: "Equilibrium, electrochemistry, stereochemistry, and named reaction pathways.",
          exam_weightage: 33,
          required_bloom_level: "apply",
          estimated_minutes: 50,
        },
        {
          key: "jee-math-calc",
          kind: "competency",
          section_key: "jee-math",
          title: "Calculus, Vectors/3D & Coordinate Geometry",
          description: "Limits, definite integration, conic properties, and algebraic transformations.",
          exam_weightage: 34,
          required_bloom_level: "analyze",
          estimated_minutes: 60,
        },
      ],
      edges: [
        { fromKey: "jee-math-calc", toKey: "jee-mech-em", relation_type: "prerequisite" },
      ],
    };
  }

  if (/\bneet\b/.test(lower)) {
    return {
      name: examName.trim() || `NEET UG ${cycleYear}`,
      conducting_body: "National Testing Agency (NTA)",
      is_recurring: true,
      config: {
        delivery_mode: "offline_pen_paper",
        duration_minutes: 180,
        total_marks: 720,
        correct_marks: 4,
        wrong_penalty: 1,
        unanswered_penalty: 0,
        daily_target_minutes: 180,
        daily_target_nodes: 4,
        sections: [
          {
            section_key: "neet-physics",
            label: "Physics",
            part: "Part A",
            modality: "mcq",
            question_count: 45,
            max_marks: 180,
            weightage_percent: 25,
            correct_marks: 4,
            wrong_penalty: 1,
            unanswered_penalty: 0,
            target_seconds_per_question: 80,
          },
          {
            section_key: "neet-chemistry",
            label: "Chemistry",
            part: "Part A",
            modality: "mcq",
            question_count: 45,
            max_marks: 180,
            weightage_percent: 25,
            correct_marks: 4,
            wrong_penalty: 1,
            unanswered_penalty: 0,
            target_seconds_per_question: 60,
          },
          {
            section_key: "neet-biology",
            label: "Biology (Botany & Zoology)",
            part: "Part A",
            modality: "mcq",
            question_count: 90,
            max_marks: 360,
            weightage_percent: 50,
            correct_marks: 4,
            wrong_penalty: 1,
            unanswered_penalty: 0,
            target_seconds_per_question: 40,
          },
        ],
      },
      nodes: [
        {
          key: "neet-bio-phys",
          kind: "knowledge",
          section_key: "neet-biology",
          title: "Human Physiology, Genetics & Molecular Biology",
          description: "NCERT line-by-line mastery of organ systems, Mendelian crosses, and transcription.",
          exam_weightage: 30,
          required_bloom_level: "understand",
          estimated_minutes: 50,
        },
        {
          key: "neet-bio-botany",
          kind: "knowledge",
          section_key: "neet-biology",
          title: "Plant Physiology, Ecology & Cell Cycle",
          description: "Photosynthesis, respiration pathways, meiosis checkpoints, and ecosystems.",
          exam_weightage: 20,
          required_bloom_level: "remember",
          estimated_minutes: 45,
        },
        {
          key: "neet-chem",
          kind: "knowledge",
          section_key: "neet-chemistry",
          title: "NCERT Inorganic Trends, Equilibrium & Organic Reagents",
          description: "Periodic trends, coordination complexes, pH/Ksp, and reagent selectivity.",
          exam_weightage: 25,
          required_bloom_level: "apply",
          estimated_minutes: 50,
        },
        {
          key: "neet-phys",
          kind: "competency",
          section_key: "neet-physics",
          title: "Formula Fluency, Optics & Current Electricity",
          description: "Rapid dimensional checks and high-accuracy numerical shortcuts under OMR pacing.",
          exam_weightage: 25,
          required_bloom_level: "apply",
          estimated_minutes: 55,
        },
      ],
      edges: [
        { fromKey: "neet-bio-botany", toKey: "neet-bio-phys", relation_type: "related" },
      ],
    };
  }

  if (/\bcuet\b/.test(lower)) {
    return {
      name: examName.trim() || `CUET PG ${cycleYear}`,
      conducting_body: "National Testing Agency (NTA)",
      is_recurring: true,
      config: {
        delivery_mode: "cbt",
        duration_minutes: 90,
        total_marks: 300,
        correct_marks: 4,
        wrong_penalty: 1,
        unanswered_penalty: 0,
        daily_target_minutes: 90,
        daily_target_nodes: 3,
        sections: [
          {
            section_key: "cuet-domain-core",
            label: "Domain Knowledge & Core Concepts",
            part: "Part A",
            modality: "mcq",
            question_count: 50,
            max_marks: 200,
            weightage_percent: 66.67,
            correct_marks: 4,
            wrong_penalty: 1,
            unanswered_penalty: 0,
            target_seconds_per_question: 70,
          },
          {
            section_key: "cuet-analytical",
            label: "Analytical, Comprehension & General Aptitude",
            part: "Part A",
            modality: "mcq",
            question_count: 25,
            max_marks: 100,
            weightage_percent: 33.33,
            correct_marks: 4,
            wrong_penalty: 1,
            unanswered_penalty: 0,
            target_seconds_per_question: 75,
          },
        ],
      },
      nodes: [
        {
          key: "cuet-foundations",
          kind: "knowledge",
          section_key: "cuet-domain-core",
          title: "Undergraduate Core Syllabus Foundations",
          description: "Master core definitions, statutory/theoretical milestones, and primary authors.",
          exam_weightage: 40,
          required_bloom_level: "understand",
          estimated_minutes: 45,
        },
        {
          key: "cuet-applied",
          kind: "competency",
          section_key: "cuet-domain-core",
          title: "Domain Application & Assertion-Reason Accuracy",
          description: "Evaluate statement-based and assertion-reason MCQs under +4/-1 risk.",
          exam_weightage: 27,
          required_bloom_level: "analyze",
          estimated_minutes: 45,
        },
        {
          key: "cuet-aptitude",
          kind: "competency",
          section_key: "cuet-analytical",
          title: "Comprehension, Logical Reasoning & Verbal Precision",
          description: "Maintain high speed and eliminate negative-marking traps on analytical items.",
          exam_weightage: 33,
          required_bloom_level: "apply",
          estimated_minutes: 35,
        },
      ],
      edges: [
        { fromKey: "cuet-foundations", toKey: "cuet-applied", relation_type: "prerequisite" },
      ],
    };
  }

  return null;
}

function buildGenericDeterministicPreset(
  examName: string,
  cycleYear: number,
  sourceText: string
): ExamPreset {
  const durMatch = sourceText.match(
    /(?:duration|time\s+limit)\s*[:\-]?\s*(\d{2,3})\s*(?:minutes|mins?)/i
  );
  const marksMatch = sourceText.match(
    /(?:total\s+marks|maximum\s+marks)\s*[:\-]?\s*(\d{2,4})/i
  );
  const wrongMatch = sourceText.match(
    /(\d+(?:\.\d+)?)\s*marks?\s*(?:deducted|negative)[^.\n]{0,30}wrong/i
  );
  const unansweredMatch = sourceText.match(
    /(\d+(?:\.\d+)?)\s*marks?\s*(?:deducted|penalty)[^.\n]{0,30}(?:unanswered|unattempted|blank)/i
  );

  const duration = durMatch ? Number(durMatch[1]) : 120;
  const totalMarks = marksMatch ? Number(marksMatch[1]) : 100;
  const wrongPenalty = wrongMatch ? Number(wrongMatch[1]) : 0.25;
  const unansweredPenalty = unansweredMatch ? Number(unansweredMatch[1]) : 0;

  return {
    name: examName.trim(),
    conducting_body: "Official Examination Authority",
    is_recurring: true,
    config: {
      delivery_mode: /\bcbt|computer\s+based\b/i.test(sourceText)
        ? "cbt"
        : "offline_pen_paper",
      duration_minutes: duration,
      total_marks: totalMarks,
      correct_marks: 1,
      wrong_penalty: wrongPenalty,
      unanswered_penalty: unansweredPenalty,
      daily_target_minutes: 90,
      daily_target_nodes: 3,
      sections: [
        {
          section_key: "core-concepts",
          label: "Core Conceptual Foundations",
          part: "Part A",
          modality: "mcq",
          question_count: Math.max(20, Math.round(totalMarks * 0.6)),
          max_marks: Math.round(totalMarks * 0.6),
          weightage_percent: 60,
          correct_marks: 1,
          wrong_penalty: wrongPenalty,
          unanswered_penalty: unansweredPenalty,
          target_seconds_per_question: 60,
        },
        {
          section_key: "applied-analysis",
          label: "Applied Reasoning & Synthesis",
          part: "Part B",
          modality: /\bessay|subjective|descriptive\b/i.test(sourceText)
            ? "subjective"
            : "mcq",
          question_count: /\bessay|subjective|descriptive\b/i.test(sourceText)
            ? 4
            : Math.max(10, Math.round(totalMarks * 0.4)),
          max_marks: Math.round(totalMarks * 0.4),
          weightage_percent: 40,
          correct_marks: 1,
          wrong_penalty: wrongPenalty,
          unanswered_penalty: unansweredPenalty,
          target_seconds_per_question: 90,
        },
      ],
    },
    nodes: [
      {
        key: "foundations",
        kind: "knowledge",
        section_key: "core-concepts",
        title: `${examName.trim()} — Core Terminology & Framework`,
        description: "Master foundational definitions, primary principles, and core syllabus boundaries.",
        exam_weightage: 35,
        required_bloom_level: "understand",
        estimated_minutes: 40,
      },
      {
        key: "analytical",
        kind: "competency",
        section_key: "core-concepts",
        title: "Analytical Reasoning & Elimination Under Time Pressure",
        description: "Distinguish close distractors and calibrate confidence under negative marking.",
        exam_weightage: 25,
        required_bloom_level: "analyze",
        estimated_minutes: 40,
      },
      {
        key: "application",
        kind: "competency",
        section_key: "applied-analysis",
        title: "Applied Problem Solving & Case Synthesis",
        description: "Transfer core rules into unseen multi-variable exam scenarios.",
        exam_weightage: 40,
        required_bloom_level: "evaluate",
        estimated_minutes: 50,
      },
    ],
    edges: [
      { fromKey: "foundations", toKey: "analytical", relation_type: "prerequisite" },
      { fromKey: "analytical", toKey: "application", relation_type: "prerequisite" },
    ],
  };
}

function buildProvenanceFromContext(
  config: ExamConfig,
  examDate: string | null,
  deadline: string | null,
  sourceText: string
): Record<string, FieldProvenance> {
  const hasSource = sourceText.trim().length > 0;
  const officialMilestones = hasSource
    ? extractOfficialDateMilestones(sourceText)
    : [];
  const extractedDates = hasSource ? extractDatesFromText(sourceText) : [];

  const dateOfficial =
    Boolean(examDate) &&
    (extractedDates.includes(examDate!) ||
      officialMilestones.some((m) => m.event_date === examDate));
  const deadlineOfficial =
    Boolean(deadline) &&
    (extractedDates.includes(deadline!) ||
      officialMilestones.some((m) => m.event_date === deadline));

  const prov: Record<string, FieldProvenance> = {
    name: "official",
    conducting_body: hasSource ? "official" : "ai_inferred",
    cycle_year: "official",
    exam_date: dateOfficial ? "official" : "ai_inferred",
    application_deadline: deadlineOfficial ? "official" : "ai_inferred",
    delivery_mode:
      hasSource && /\b(?:pen|omr|offline|cbt|computer)\b/i.test(sourceText)
        ? "official"
        : "ai_inferred",
    duration_minutes:
      hasSource && /\b(?:duration|minutes|hours)\b/i.test(sourceText)
        ? "official"
        : "ai_inferred",
    total_marks:
      hasSource && /\b(?:total\s+marks|maximum\s+marks|marks)\b/i.test(sourceText)
        ? "official"
        : "ai_inferred",
    correct_marks:
      hasSource && /\b(?:correct|marks\s+awarded)\b/i.test(sourceText)
        ? "official"
        : "ai_inferred",
    wrong_penalty:
      hasSource && /\b(?:negative|deduct|wrong)\b/i.test(sourceText)
        ? "official"
        : "ai_inferred",
    unanswered_penalty:
      hasSource && /\b(?:unanswered|unattempted|blank)\b/i.test(sourceText)
        ? "official"
        : "ai_inferred",
    daily_target_minutes: "ai_inferred",
  };

  for (const sec of config.sections) {
    const labelHit =
      hasSource &&
      sec.label
        .toLowerCase()
        .split(/\s+/)
        .some((w) => w.length > 3 && sourceText.toLowerCase().includes(w));
    prov[`sections.${sec.section_key}`] = labelHit ? "official" : "ai_inferred";
  }

  for (const tpl of config.subjective_templates ?? []) {
    prov[`subjective_templates.${tpl.part_key}`] =
      tpl.provenance ?? "ai_inferred";
  }

  return prov;
}

function tryParseJsonObject<T>(raw: string): T | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeAiDraftResponse(
  raw: Record<string, unknown>,
  fallback: ExamBlueprintDraft,
  sourceText: string
): ExamBlueprintDraft {
  const rawProfile = (
    raw.profile && typeof raw.profile === "object" ? raw.profile : raw
  ) as Record<string, unknown>;
  const rawConfig = (
    raw.config && typeof raw.config === "object"
      ? raw.config
      : rawProfile.config && typeof rawProfile.config === "object"
        ? rawProfile.config
        : {}
  ) as Record<string, unknown>;

  const fbConfig = fallback.profile.config!;
  const rawSections = Array.isArray(rawConfig.sections) ? rawConfig.sections : [];
  const sections: ExamSectionConfig[] =
    rawSections.length > 0
      ? rawSections.slice(0, 12).map((s, idx) => {
          const rec = (s && typeof s === "object" ? s : {}) as Record<
            string,
            unknown
          >;
          const fbSec = fbConfig.sections[idx] ?? fbConfig.sections[0];
          const label =
            typeof rec.label === "string" && rec.label.trim()
              ? rec.label.trim()
              : fbSec.label;
          const sectionKey =
            typeof rec.section_key === "string" && rec.section_key.trim()
              ? slugify(rec.section_key)
              : slugify(label);
          const modality =
            typeof rec.modality === "string" && VALID_MODALITIES.has(rec.modality)
              ? (rec.modality as ExamSectionConfig["modality"])
              : fbSec.modality;
          return {
            section_key: sectionKey,
            label,
            part:
              typeof rec.part === "string" && rec.part.trim()
                ? rec.part.trim()
                : fbSec.part,
            modality,
            question_count: Math.max(
              1,
              Math.round(clampNumber(rec.question_count, 1, 500, fbSec.question_count))
            ),
            max_marks: clampNumber(rec.max_marks, 1, 2000, fbSec.max_marks),
            weightage_percent: clampNumber(
              rec.weightage_percent,
              1,
              100,
              fbSec.weightage_percent
            ),
            correct_marks: clampNumber(
              rec.correct_marks,
              0.25,
              100,
              fbSec.correct_marks
            ),
            wrong_penalty: clampNumber(
              rec.wrong_penalty,
              0,
              100,
              fbSec.wrong_penalty
            ),
            unanswered_penalty: clampNumber(
              rec.unanswered_penalty,
              0,
              100,
              fbSec.unanswered_penalty
            ),
            ...(typeof rec.target_seconds_per_question === "number" &&
            rec.target_seconds_per_question > 0
              ? {
                  target_seconds_per_question: Math.round(
                    rec.target_seconds_per_question
                  ),
                }
              : fbSec.target_seconds_per_question
                ? { target_seconds_per_question: fbSec.target_seconds_per_question }
                : {}),
            ...(typeof rec.notes === "string" && rec.notes.trim()
              ? { notes: rec.notes.trim() }
              : {}),
          };
        })
      : fbConfig.sections;

  const subjectiveTemplates =
    normalizeSubjectiveTemplates(rawConfig.subjective_templates) ??
    fbConfig.subjective_templates;

  const deliveryMode =
    typeof rawConfig.delivery_mode === "string" &&
    VALID_DELIVERY_MODES.has(rawConfig.delivery_mode)
      ? (rawConfig.delivery_mode as ExamConfig["delivery_mode"])
      : fbConfig.delivery_mode;

  const examDate =
    normalizeIsoDate(rawProfile.exam_date) ?? fallback.profile.exam_date;
  const applicationDeadline =
    normalizeIsoDate(rawProfile.application_deadline) ??
    fallback.profile.application_deadline;

  const config: ExamConfig = {
    delivery_mode: deliveryMode,
    duration_minutes: Math.round(
      clampNumber(rawConfig.duration_minutes, 15, 720, fbConfig.duration_minutes)
    ),
    total_marks: clampNumber(
      rawConfig.total_marks,
      1,
      5000,
      fbConfig.total_marks
    ),
    correct_marks: clampNumber(
      rawConfig.correct_marks,
      0.25,
      100,
      fbConfig.correct_marks
    ),
    wrong_penalty: clampNumber(
      rawConfig.wrong_penalty,
      0,
      100,
      fbConfig.wrong_penalty
    ),
    unanswered_penalty: clampNumber(
      rawConfig.unanswered_penalty,
      0,
      100,
      fbConfig.unanswered_penalty
    ),
    ...(typeof rawConfig.shortlist_ratio === "string" &&
    rawConfig.shortlist_ratio.trim()
      ? { shortlist_ratio: rawConfig.shortlist_ratio.trim() }
      : fbConfig.shortlist_ratio
        ? { shortlist_ratio: fbConfig.shortlist_ratio }
        : {}),
    ...(typeof rawConfig.no_prior_domain_knowledge_required === "boolean"
      ? {
          no_prior_domain_knowledge_required:
            rawConfig.no_prior_domain_knowledge_required,
        }
      : typeof fbConfig.no_prior_domain_knowledge_required === "boolean"
        ? {
            no_prior_domain_knowledge_required:
              fbConfig.no_prior_domain_knowledge_required,
          }
        : {}),
    ...(typeof rawConfig.rolling_ca_window_months === "number" &&
    rawConfig.rolling_ca_window_months > 0
      ? {
          rolling_ca_window_months: Math.round(
            rawConfig.rolling_ca_window_months
          ),
        }
      : fbConfig.rolling_ca_window_months
        ? { rolling_ca_window_months: fbConfig.rolling_ca_window_months }
        : {}),
    daily_target_minutes: Math.round(
      clampNumber(
        rawConfig.daily_target_minutes,
        15,
        720,
        fbConfig.daily_target_minutes ?? 90
      )
    ),
    daily_target_nodes: Math.round(
      clampNumber(
        rawConfig.daily_target_nodes,
        1,
        20,
        fbConfig.daily_target_nodes ?? 3
      )
    ),
    sections,
    ...(subjectiveTemplates && subjectiveTemplates.length > 0
      ? { subjective_templates: subjectiveTemplates }
      : {}),
  };

  // Reconcile field provenance honestly against provided sourceText
  const defaultProv = buildProvenanceFromContext(
    config,
    examDate,
    applicationDeadline,
    sourceText
  );
  const rawProvObj = (
    raw.field_provenance && typeof raw.field_provenance === "object"
      ? raw.field_provenance
      : rawConfig.field_provenance &&
          typeof rawConfig.field_provenance === "object"
        ? rawConfig.field_provenance
        : {}
  ) as Record<string, unknown>;

  const hasSource = sourceText.trim().length > 0;
  const fieldProvenance: Record<string, FieldProvenance> = { ...defaultProv };
  for (const [k, v] of Object.entries(rawProvObj)) {
    if (v === "official" || v === "ai_inferred") {
      if (
        !hasSource &&
        v === "official" &&
        (k === "exam_date" || k === "application_deadline")
      ) {
        fieldProvenance[k] = "ai_inferred";
      } else {
        fieldProvenance[k] = v;
      }
    }
  }
  config.field_provenance = fieldProvenance;

  const validSectionKeys = new Set(sections.map((s) => s.section_key));
  const fallbackSectionKey = sections[0]?.section_key ?? "core";

  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const profileId = fallback.profile.id;
  const keyOrIdToDraftId = new Map<string, string>();
  const nodes: LearningNode[] = [];

  if (rawNodes.length > 0) {
    rawNodes.slice(0, 32).forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const rec = item as Record<string, unknown>;
      const title =
        typeof rec.title === "string" ? rec.title.trim() : "";
      if (!title) return;
      const rawKey =
        typeof rec.key === "string" && rec.key.trim()
          ? rec.key.trim()
          : typeof rec.id === "string" && rec.id.trim()
            ? rec.id.trim()
            : `n-${idx + 1}`;
      const draftId = `draft-node-${idx + 1}-${slugify(rawKey).slice(0, 24)}`;
      keyOrIdToDraftId.set(rawKey, draftId);
      keyOrIdToDraftId.set(title.toLowerCase(), draftId);

      const rawSec =
        typeof rec.section_key === "string" ? rec.section_key.trim() : "";
      const resolvedSec = validSectionKeys.has(rawSec)
        ? rawSec
        : validSectionKeys.has(slugify(rawSec))
          ? slugify(rawSec)
          : fallbackSectionKey;

      const bloom =
        typeof rec.required_bloom_level === "string" &&
        VALID_BLOOM_LEVELS.has(rec.required_bloom_level.toLowerCase())
          ? rec.required_bloom_level.toLowerCase()
          : "understand";

      nodes.push({
        id: draftId,
        exam_profile_id: profileId,
        parent_id: null,
        kind: rec.kind === "knowledge" ? "knowledge" : "competency",
        section_key: resolvedSec,
        title,
        description:
          typeof rec.description === "string" ? rec.description.trim() : "",
        exam_weightage: clampNumber(rec.exam_weightage, 0, 100, 10),
        required_bloom_level: bloom,
        estimated_minutes: Math.round(
          clampNumber(rec.estimated_minutes, 5, 360, 35)
        ),
        sort_order: Math.round(
          clampNumber(rec.sort_order, 1, 10000, (idx + 1) * 10)
        ),
        mastery: {
          node_id: draftId,
          state: "untested",
          stability: 0,
          difficulty: 0,
          elapsed_days: 0,
          scheduled_days: 0,
          reps: 0,
          lapses: 0,
          last_review_at: null,
          next_review_at: null,
          evidence_count: 0,
        },
        linked_chunk_count: 0,
        conflict_count: 0,
      });
    });
  }

  const finalNodes = nodes.length > 0 ? nodes : fallback.nodes;
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  const edges: NodeEdge[] = [];
  const seenEdge = new Set<string>();

  if (nodes.length > 0 && rawEdges.length > 0) {
    rawEdges.slice(0, 60).forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const rec = item as Record<string, unknown>;
      const fromRef =
        typeof rec.from_node_id === "string"
          ? rec.from_node_id.trim()
          : typeof rec.from === "string"
            ? rec.from.trim()
            : "";
      const toRef =
        typeof rec.to_node_id === "string"
          ? rec.to_node_id.trim()
          : typeof rec.to === "string"
            ? rec.to.trim()
            : "";
      const fromId =
        keyOrIdToDraftId.get(fromRef) ??
        keyOrIdToDraftId.get(fromRef.toLowerCase());
      const toId =
        keyOrIdToDraftId.get(toRef) ??
        keyOrIdToDraftId.get(toRef.toLowerCase());
      if (!fromId || !toId || fromId === toId) return;
      const rel: NodeRelationType =
        typeof rec.relation_type === "string" &&
        VALID_RELATIONS.has(rec.relation_type as NodeRelationType)
          ? (rec.relation_type as NodeRelationType)
          : "prerequisite";
      const sig = `${fromId}::${toId}::${rel}`;
      if (seenEdge.has(sig)) return;
      seenEdge.add(sig);
      edges.push({
        id: `draft-edge-${idx + 1}`,
        from_node_id: fromId,
        to_node_id: toId,
        relation_type: rel,
      });
    });
  }

  const name =
    typeof rawProfile.name === "string" && rawProfile.name.trim()
      ? rawProfile.name.trim()
      : fallback.profile.name;
  const cycleYear = Math.round(
    clampNumber(
      rawProfile.cycle_year,
      2020,
      2099,
      fallback.profile.cycle_year
    )
  );
  const conductingBody =
    typeof rawProfile.conducting_body === "string" &&
    rawProfile.conducting_body.trim()
      ? rawProfile.conducting_body.trim()
      : fallback.profile.conducting_body;

  const profile: ExamProfile = {
    ...fallback.profile,
    name,
    slug: slugify(`${name}-${cycleYear}`),
    conducting_body: conductingBody,
    cycle_year: cycleYear,
    exam_date: examDate,
    application_deadline: applicationDeadline,
    is_recurring:
      typeof rawProfile.is_recurring === "boolean"
        ? rawProfile.is_recurring
        : fallback.profile.is_recurring,
    status: "draft",
    config_json: JSON.stringify(config),
    config,
  };

  return {
    profile,
    nodes: finalNodes,
    edges: nodes.length > 0 ? edges : fallback.edges,
    field_provenance: fieldProvenance,
    used_ai: true,
    source_excerpt: fallback.source_excerpt,
    notes: fallback.notes,
  };
}

/**
 * Drafts an exam profile, competency graph, prerequisite edges, and field-level
 * provenance ('official' vs 'ai_inferred') WITHOUT persisting to SQLite.
 */
export async function draftExamBlueprintFromPrompt(
  input: DraftExamBlueprintInput
): Promise<ExamBlueprintDraft> {
  const examName = (input.examName || "").trim();
  if (!examName) {
    throw new BlueprintError("Exam name is required to draft a blueprint.", 400);
  }

  const cycleYear =
    typeof input.cycleYear === "number" &&
    Number.isInteger(input.cycleYear) &&
    input.cycleYear >= 2020 &&
    input.cycleYear <= 2099
      ? input.cycleYear
      : new Date().getUTCFullYear() + 1;

  const notes: string[] = [];
  let fetchedText = "";
  const sourceUrl = (input.sourceUrl || "").trim();
  if (sourceUrl) {
    try {
      const page = await extractWebsiteToMarkdown(sourceUrl);
      if (page.markdown.trim()) {
        fetchedText = page.markdown.trim();
        notes.push(`Extracted ${fetchedText.length} characters from ${page.finalUrl}.`);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not fetch sourceUrl.";
      notes.push(`Source URL not fetched (${msg}); drafted from notification text & exam structure.`);
    }
  }

  const notificationText = (input.notificationText || "").trim();
  const combinedSource = [notificationText, fetchedText]
    .filter(Boolean)
    .join("\n\n---\n\n");

  const preset =
    resolveKnownExamPreset(examName, cycleYear) ??
    buildGenericDeterministicPreset(examName, cycleYear, combinedSource);

  const milestones = combinedSource
    ? extractOfficialDateMilestones(combinedSource)
    : [];
  const extractedDates = combinedSource
    ? extractDatesFromText(combinedSource)
    : [];

  const examDateMilestone = milestones.find(
    (m) => m.title === "Official Exam Date"
  );
  const deadlineMilestone = milestones.find(
    (m) => m.title === "Application Window Closes"
  );
  const examDate =
    examDateMilestone?.event_date ??
    (extractedDates.length > 0
      ? extractedDates[extractedDates.length - 1]
      : null);
  const applicationDeadline = deadlineMilestone?.event_date ?? null;

  const fieldProvenance = buildProvenanceFromContext(
    preset.config,
    examDate,
    applicationDeadline,
    combinedSource
  );
  const draftConfig: ExamConfig = {
    ...preset.config,
    field_provenance: fieldProvenance,
  };

  const ts = nowIso();
  const draftProfileId = `draft-${slugify(preset.name)}-${cycleYear}`;
  const { nodes: draftNodes, keyToId } = buildPresetNodes(
    draftProfileId,
    preset.nodes
  );
  const draftEdges = buildPresetEdges(preset.edges, keyToId);

  const deterministicDraft: ExamBlueprintDraft = {
    profile: {
      id: draftProfileId,
      slug: slugify(`${preset.name}-${cycleYear}`),
      name: preset.name,
      conducting_body: preset.conducting_body,
      cycle_year: cycleYear,
      exam_date: examDate,
      application_deadline: applicationDeadline,
      is_recurring: preset.is_recurring,
      status: "draft",
      config_json: JSON.stringify(draftConfig),
      config: draftConfig,
      created_at: ts,
      updated_at: ts,
    },
    nodes: draftNodes,
    edges: draftEdges,
    field_provenance: fieldProvenance,
    used_ai: false,
    ...(combinedSource ? { source_excerpt: combinedSource.slice(0, 600) } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };

  if (!(await hasConfiguredApiKey())) {
    return deterministicDraft;
  }

  try {
    const systemInstruction = `You are an Objective-First Exam Architect for Study Studio.
Draft a clean, accurate exam blueprint and competency graph for the requested exam (supporting UPSC, RJS, GATE, JEE, NEET, CUET PG, NLSAT, or any competitive exam).
Tag EVERY field in "field_provenance" strictly as "official" (if verified directly from provided notification/source text) or "ai_inferred" (if estimated or inferred from general exam knowledge).
Never invent exam dates as "official" when no notification text confirms them.
Build 6 to 16 atomic learning_nodes across knowledge & competency, with exam_weightage values summing near 100 and directed prerequisite edges in "edges" referencing node "key"s.`;

    const prompt = [
      `Exam Name: ${examName}`,
      `Target Cycle Year: ${cycleYear}`,
      sourceUrl ? `Source URL: ${sourceUrl}` : "",
      combinedSource
        ? `Official Notification / Brochure Text:\n${combinedSource.slice(0, 14000)}`
        : "No notification text was provided. Infer structure carefully and mark unconfirmed dates/details as ai_inferred.",
    ]
      .filter(Boolean)
      .join("\n\n");

    const rawJson = await completeStructuredJson({
      systemInstruction,
      prompt,
      temperature: 0.2,
      jsonDescription: `{
  "profile": {
    "name": "string",
    "conducting_body": "string",
    "cycle_year": number,
    "exam_date": "YYYY-MM-DD|null",
    "application_deadline": "YYYY-MM-DD|null",
    "is_recurring": boolean
  },
  "config": {
    "delivery_mode": "offline_pen_paper|cbt|hybrid",
    "duration_minutes": number,
    "total_marks": number,
    "correct_marks": number,
    "wrong_penalty": number,
    "unanswered_penalty": number,
    "shortlist_ratio": "string|undefined",
    "no_prior_domain_knowledge_required": boolean,
    "rolling_ca_window_months": number,
    "daily_target_minutes": number,
    "sections": [{
      "section_key": "string",
      "label": "string",
      "part": "string",
      "modality": "mcq|subjective|numerical|hybrid",
      "question_count": number,
      "max_marks": number,
      "weightage_percent": number,
      "correct_marks": number,
      "wrong_penalty": number,
      "unanswered_penalty": number,
      "target_seconds_per_question": number,
      "notes": "string"
    }],
    "subjective_templates": [{
      "id": "string",
      "title": "string",
      "part_key": "string",
      "question_count": number,
      "marks_per_question": number,
      "total_marks": number,
      "word_limit": number,
      "editable": true,
      "provenance": "official|ai_inferred",
      "rubric": [{
        "key": "string",
        "label": "string",
        "max_marks": number,
        "description": "string"
      }]
    }]
  },
  "field_provenance": {
    "name": "official|ai_inferred",
    "conducting_body": "official|ai_inferred",
    "exam_date": "official|ai_inferred",
    "application_deadline": "official|ai_inferred",
    "duration_minutes": "official|ai_inferred",
    "total_marks": "official|ai_inferred",
    "correct_marks": "official|ai_inferred",
    "wrong_penalty": "official|ai_inferred",
    "unanswered_penalty": "official|ai_inferred"
  },
  "nodes": [{
    "key": "string",
    "kind": "competency|knowledge",
    "section_key": "string",
    "title": "string",
    "description": "string",
    "exam_weightage": number,
    "required_bloom_level": "remember|understand|apply|analyze|evaluate|create",
    "estimated_minutes": number
  }],
  "edges": [{
    "from_node_id": "node key",
    "to_node_id": "node key",
    "relation_type": "prerequisite|maps_to|related"
  }]
}`,
    });

    const parsed = tryParseJsonObject<Record<string, unknown>>(rawJson);
    if (!parsed) {
      return {
        ...deterministicDraft,
        notes: [
          ...(deterministicDraft.notes ?? []),
          "AI returned unparseable JSON; fell back to structured exam draft.",
        ],
      };
    }

    return normalizeAiDraftResponse(parsed, deterministicDraft, combinedSource);
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "AI blueprint drafting failed.";
    return {
      ...deterministicDraft,
      notes: [
        ...(deterministicDraft.notes ?? []),
        `AI drafting unavailable (${msg}); fell back to deterministic exam draft.`,
      ],
    };
  }
}

async function ensureUniqueSlug(
  baseSlug: string,
  excludeProfileId?: string | null
): Promise<string> {
  const db = await getDbClient();
  const cleanBase = slugify(baseSlug);
  let candidate = cleanBase;
  let suffix = 2;

  while (true) {
    const row = await db.queryOne<{ id: string }>(
      "SELECT id FROM exam_profiles WHERE slug = ? LIMIT 1",
      [candidate]
    );
    if (!row || (excludeProfileId && row.id === excludeProfileId)) {
      return candidate;
    }
    candidate = `${cleanBase}-${suffix}`;
    suffix += 1;
  }
}

function buildConfigForSave(rawProfile: ConfirmBlueprintInput["profile"]): ExamConfig {
  let base: ExamConfig | undefined = rawProfile.config;
  if (!base && typeof rawProfile.config_json === "string") {
    base = parseConfigSafe(rawProfile.config_json);
  }

  const sections: ExamSectionConfig[] = Array.isArray(base?.sections)
    ? base.sections.map((s) => ({
        section_key: (s.section_key || slugify(s.label || "section")).trim(),
        label: (s.label || "General Section").trim(),
        part: (s.part || "Part A").trim(),
        modality: VALID_MODALITIES.has(s.modality) ? s.modality : "mcq",
        question_count: Math.max(1, Math.round(Number(s.question_count || 10))),
        max_marks: Number(s.max_marks || 10),
        weightage_percent: Number(s.weightage_percent || 100),
        correct_marks: Number(s.correct_marks ?? base?.correct_marks ?? 1),
        wrong_penalty: Math.max(0, Number(s.wrong_penalty ?? base?.wrong_penalty ?? 0)),
        unanswered_penalty: Math.max(
          0,
          Number(s.unanswered_penalty ?? base?.unanswered_penalty ?? 0)
        ),
        ...(typeof s.target_seconds_per_question === "number"
          ? { target_seconds_per_question: s.target_seconds_per_question }
          : {}),
        ...(s.notes ? { notes: s.notes } : {}),
      }))
    : [
        {
          section_key: "core",
          label: "Core Section",
          part: "Part A",
          modality: "mcq",
          question_count: 50,
          max_marks: 100,
          weightage_percent: 100,
          correct_marks: Number(base?.correct_marks ?? 1),
          wrong_penalty: Math.max(0, Number(base?.wrong_penalty ?? 0.25)),
          unanswered_penalty: Math.max(
            0,
            Number(base?.unanswered_penalty ?? 0)
          ),
        },
      ];

  const subjectiveTemplates = normalizeSubjectiveTemplates(
    base?.subjective_templates
  );

  return {
    delivery_mode:
      base?.delivery_mode && VALID_DELIVERY_MODES.has(base.delivery_mode)
        ? base.delivery_mode
        : "offline_pen_paper",
    duration_minutes: Math.max(
      10,
      Math.round(Number(base?.duration_minutes ?? 120))
    ),
    total_marks: Math.max(1, Number(base?.total_marks ?? 100)),
    correct_marks: Number(base?.correct_marks ?? 1),
    wrong_penalty: Math.max(0, Number(base?.wrong_penalty ?? 0.25)),
    unanswered_penalty: Math.max(0, Number(base?.unanswered_penalty ?? 0)),
    ...(base?.shortlist_ratio ? { shortlist_ratio: base.shortlist_ratio } : {}),
    ...(typeof base?.no_prior_domain_knowledge_required === "boolean"
      ? {
          no_prior_domain_knowledge_required:
            base.no_prior_domain_knowledge_required,
        }
      : {}),
    ...(typeof base?.rolling_ca_window_months === "number"
      ? { rolling_ca_window_months: base.rolling_ca_window_months }
      : {}),
    daily_target_minutes: Math.max(
      15,
      Math.round(Number(base?.daily_target_minutes ?? 90))
    ),
    ...(typeof base?.daily_target_nodes === "number"
      ? { daily_target_nodes: Math.max(1, Math.round(base.daily_target_nodes)) }
      : {}),
    sections,
    ...(subjectiveTemplates && subjectiveTemplates.length > 0
      ? { subjective_templates: subjectiveTemplates }
      : {}),
    ...(base?.field_provenance
      ? { field_provenance: base.field_provenance }
      : {}),
  };
}

/**
 * Human-in-the-Loop commit: persists a confirmed exam profile ('verified'),
 * its learning_nodes, node_edges, and initial 'untested' FSRS rows in one transaction.
 */
export async function saveConfirmedBlueprint(input: ConfirmBlueprintInput): Promise<{
  profile: ExamProfile;
  nodes: LearningNode[];
  edges: NodeEdge[];
}> {
  const name = (input.profile?.name || "").trim();
  if (!name) {
    throw new BlueprintError("Profile name is required to confirm blueprint.", 400);
  }
  if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
    throw new BlueprintError(
      "At least one learning node is required to confirm a blueprint.",
      400
    );
  }

  const db = await getDbClient();
  const ts = nowIso();
  const cycleYear = Math.round(
    clampNumber(
      input.profile.cycle_year,
      2020,
      2099,
      new Date().getUTCFullYear() + 1
    )
  );
  const config = buildConfigForSave(input.profile);
  const configJson = JSON.stringify(config);

  const requestedId =
    typeof input.profile.id === "string" && input.profile.id.trim()
      ? input.profile.id.trim()
      : "";
  const existingProfile = requestedId
    ? await getExamProfileById(requestedId)
    : null;
  const profileId = existingProfile
    ? existingProfile.id
    : requestedId && !requestedId.startsWith("draft-")
      ? requestedId
      : newId();

  const desiredSlug =
    typeof input.profile.slug === "string" && input.profile.slug.trim()
      ? input.profile.slug.trim()
      : `${name}-${cycleYear}`;
  const slug = await ensureUniqueSlug(desiredSlug, existingProfile?.id ?? null);

  await db.transaction(async (tx) => {
    if (existingProfile) {
      await tx.execute(
        `UPDATE exam_profiles
         SET slug = ?,
             name = ?,
             conducting_body = ?,
             cycle_year = ?,
             exam_date = ?,
             application_deadline = ?,
             is_recurring = ?,
             status = 'verified',
             config_json = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          slug,
          name,
          (input.profile.conducting_body || "").trim(),
          cycleYear,
          normalizeIsoDate(input.profile.exam_date),
          normalizeIsoDate(input.profile.application_deadline),
          input.profile.is_recurring === false ? 0 : 1,
          configJson,
          ts,
          profileId,
        ]
      );

      await tx.execute(
        `DELETE FROM node_edges
         WHERE from_node_id IN (SELECT id FROM learning_nodes WHERE exam_profile_id = ?)
            OR to_node_id IN (SELECT id FROM learning_nodes WHERE exam_profile_id = ?)`,
        [profileId, profileId]
      );
    } else {
      await tx.execute(
        `INSERT INTO exam_profiles (
           id, slug, name, conducting_body, cycle_year,
           exam_date, application_deadline, is_recurring,
           status, config_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?)`,
        [
          profileId,
          slug,
          name,
          (input.profile.conducting_body || "").trim(),
          cycleYear,
          normalizeIsoDate(input.profile.exam_date),
          normalizeIsoDate(input.profile.application_deadline),
          input.profile.is_recurring === false ? 0 : 1,
          configJson,
          ts,
          ts,
        ]
      );
    }

    const existingNodeIdSet = existingProfile
      ? new Set(
          (
            await tx.query<{ id: string }>(
              "SELECT id FROM learning_nodes WHERE exam_profile_id = ?",
              [profileId]
            )
          ).map((r) => r.id)
        )
      : new Set<string>();

    const oldToNewId = new Map<string, string>();
    const keptIds = new Set<string>();
    const preparedNodes = input.nodes.map((n, idx) => {
      const title = (n.title || "").trim();
      if (!title) {
        throw new BlueprintError(`Node at index ${idx} is missing a title.`, 400);
      }
      const oldId = (n.id || "").trim() || `idx-${idx}`;
      const persistedId =
        existingProfile && n.id && existingNodeIdSet.has(n.id.trim())
          ? n.id.trim()
          : newId();
      oldToNewId.set(oldId, persistedId);
      oldToNewId.set(title.toLowerCase(), persistedId);
      keptIds.add(persistedId);
      return {
        raw: n,
        persistedId,
        title,
        idx,
      };
    });

    if (existingProfile) {
      for (const oldNodeId of existingNodeIdSet) {
        if (!keptIds.has(oldNodeId)) {
          await tx.execute("DELETE FROM learning_nodes WHERE id = ?", [oldNodeId]);
        }
      }
    }

    const upsertNodeSql = `INSERT INTO learning_nodes (
         id, exam_profile_id, parent_id, kind, section_key,
         title, description, exam_weightage, required_bloom_level,
         estimated_minutes, sort_order
       ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         parent_id = NULL,
         kind = excluded.kind,
         section_key = excluded.section_key,
         title = excluded.title,
         description = excluded.description,
         exam_weightage = excluded.exam_weightage,
         required_bloom_level = excluded.required_bloom_level,
         estimated_minutes = excluded.estimated_minutes,
         sort_order = excluded.sort_order`;

    const insertFsrsSql = `INSERT OR IGNORE INTO node_mastery_fsrs (
         node_id, state, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, last_review_at, next_review_at, evidence_count
       ) VALUES (?, 'untested', 0, 0, 0, 0, 0, 0, NULL, NULL, 0)`;

    for (const item of preparedNodes) {
      const n = item.raw;
      const kind: LearningNodeKind =
        n.kind === "knowledge" ? "knowledge" : "competency";
      const bloom =
        typeof n.required_bloom_level === "string" &&
        VALID_BLOOM_LEVELS.has(n.required_bloom_level.toLowerCase())
          ? n.required_bloom_level.toLowerCase()
          : "understand";

      await tx.execute(upsertNodeSql, [
        item.persistedId,
        profileId,
        kind,
        (n.section_key || config.sections[0]?.section_key || "core").trim(),
        item.title,
        (n.description || "").trim(),
        clampNumber(n.exam_weightage, 0, 100, 10),
        bloom,
        Math.round(clampNumber(n.estimated_minutes, 1, 600, 30)),
        Math.round(clampNumber(n.sort_order, 0, 100000, (item.idx + 1) * 10)),
      ]);
      await tx.execute(insertFsrsSql, [item.persistedId]);
    }

    const updateParentSql = "UPDATE learning_nodes SET parent_id = ? WHERE id = ?";
    for (const item of preparedNodes) {
      const rawParent = item.raw.parent_id;
      if (typeof rawParent === "string" && rawParent.trim()) {
        const mappedParent = oldToNewId.get(rawParent.trim());
        if (mappedParent && mappedParent !== item.persistedId) {
          await tx.execute(updateParentSql, [mappedParent, item.persistedId]);
        }
      }
    }

    const insertEdgeSql = `INSERT INTO node_edges (id, from_node_id, to_node_id, relation_type)
       VALUES (?, ?, ?, ?)`;
    const seenEdges = new Set<string>();
    for (const edge of input.edges ?? []) {
      const fromId =
        oldToNewId.get((edge.from_node_id || "").trim()) ??
        oldToNewId.get((edge.from_node_id || "").trim().toLowerCase());
      const toId =
        oldToNewId.get((edge.to_node_id || "").trim()) ??
        oldToNewId.get((edge.to_node_id || "").trim().toLowerCase());
      if (!fromId || !toId || fromId === toId) continue;
      const rel: NodeRelationType =
        typeof edge.relation_type === "string" &&
        VALID_RELATIONS.has(edge.relation_type as NodeRelationType)
          ? (edge.relation_type as NodeRelationType)
          : "prerequisite";
      const sig = `${fromId}::${toId}::${rel}`;
      if (seenEdges.has(sig)) continue;
      seenEdges.add(sig);
      await tx.execute(insertEdgeSql, [newId(), fromId, toId, rel]);
    }
  });

  const result = await listLearningNodesWithMastery(profileId);
  if (!result.profile) {
    throw new BlueprintError("Failed to load confirmed blueprint.", 500);
  }
  return {
    profile: result.profile,
    nodes: result.nodes,
    edges: result.edges,
  };
}

function normalizePartKey(key: string): string {
  return key.toLowerCase().replace(/_/g, "-");
}

/**
 * Updates editable ExamConfig (such as Part B subjective_templates, penalties,
 * daily target minutes) and top-level dates on an existing ExamProfile.
 */
export async function updateExamProfileConfig(
  profileId: string,
  patch: UpdateExamConfigPatch
): Promise<ExamProfile> {
  const existing = await getExamProfileById(profileId);
  if (!existing) {
    throw new BlueprintError(`Exam profile "${profileId}" not found.`, 404, "NOT_FOUND");
  }

  const baseConfig: ExamConfig =
    existing.config ??
    parseConfigSafe(existing.config_json) ??
    (existing.slug === NLSAT_2027_SLUG
      ? buildNlsat2027Config()
      : {
          delivery_mode: "offline_pen_paper",
          duration_minutes: 150,
          total_marks: 150,
          correct_marks: 1,
          wrong_penalty: 0.25,
          unanswered_penalty: 0,
          sections: [],
        });

  const cfgPatch = patch.config ?? {};
  const normalizedTemplates =
    cfgPatch.subjective_templates !== undefined
      ? normalizeSubjectiveTemplates(cfgPatch.subjective_templates)
      : baseConfig.subjective_templates;

  let nextSections = Array.isArray(cfgPatch.sections)
    ? cfgPatch.sections
    : [...baseConfig.sections];

  // Keep matching subjective sections synchronized when subjective_templates are edited directly
  if (
    cfgPatch.subjective_templates !== undefined &&
    !Array.isArray(cfgPatch.sections) &&
    normalizedTemplates
  ) {
    const tplByNormalizedKey = new Map(
      normalizedTemplates.map((t) => [normalizePartKey(t.part_key), t])
    );
    nextSections = nextSections.map((sec) => {
      const matched = tplByNormalizedKey.get(normalizePartKey(sec.section_key));
      if (!matched) return sec;
      return {
        ...sec,
        question_count: matched.question_count,
        max_marks: matched.total_marks,
        correct_marks: matched.marks_per_question,
      };
    });
  }

  const nextTotalMarks =
    typeof cfgPatch.total_marks === "number" && Number.isFinite(cfgPatch.total_marks)
      ? Math.max(1, cfgPatch.total_marks)
      : cfgPatch.subjective_templates !== undefined && nextSections.length > 0
        ? nextSections.reduce((sum, s) => sum + Number(s.max_marks || 0), 0)
        : baseConfig.total_marks;

  const mergedConfig: ExamConfig = {
    ...baseConfig,
    ...cfgPatch,
    delivery_mode:
      cfgPatch.delivery_mode && VALID_DELIVERY_MODES.has(cfgPatch.delivery_mode)
        ? cfgPatch.delivery_mode
        : baseConfig.delivery_mode,
    duration_minutes:
      typeof cfgPatch.duration_minutes === "number"
        ? Math.max(10, Math.round(cfgPatch.duration_minutes))
        : baseConfig.duration_minutes,
    total_marks: nextTotalMarks,
    correct_marks:
      typeof cfgPatch.correct_marks === "number"
        ? Math.max(0.1, cfgPatch.correct_marks)
        : baseConfig.correct_marks,
    wrong_penalty:
      typeof cfgPatch.wrong_penalty === "number"
        ? Math.max(0, cfgPatch.wrong_penalty)
        : baseConfig.wrong_penalty,
    unanswered_penalty:
      typeof cfgPatch.unanswered_penalty === "number"
        ? Math.max(0, cfgPatch.unanswered_penalty)
        : baseConfig.unanswered_penalty,
    ...(typeof cfgPatch.daily_target_minutes === "number"
      ? {
          daily_target_minutes: Math.max(
            10,
            Math.round(cfgPatch.daily_target_minutes)
          ),
        }
      : {}),
    sections: nextSections,
    ...(normalizedTemplates !== undefined
      ? { subjective_templates: normalizedTemplates }
      : {}),
    ...(cfgPatch.field_provenance || baseConfig.field_provenance
      ? {
          field_provenance: {
            ...(baseConfig.field_provenance ?? {}),
            ...(cfgPatch.field_provenance ?? {}),
          },
        }
      : {}),
  };

  const nextName =
    typeof patch.name === "string" && patch.name.trim()
      ? patch.name.trim()
      : existing.name;
  const nextBody =
    typeof patch.conducting_body === "string"
      ? patch.conducting_body.trim()
      : existing.conducting_body;
  const nextCycleYear =
    typeof patch.cycle_year === "number" && Number.isInteger(patch.cycle_year)
      ? patch.cycle_year
      : existing.cycle_year;
  const nextExamDate =
    patch.exam_date !== undefined
      ? patch.exam_date === null || patch.exam_date === ""
        ? null
        : normalizeIsoDate(patch.exam_date) ?? existing.exam_date
      : existing.exam_date;
  const nextDeadline =
    patch.application_deadline !== undefined
      ? patch.application_deadline === null || patch.application_deadline === ""
        ? null
        : normalizeIsoDate(patch.application_deadline) ??
          existing.application_deadline
      : existing.application_deadline;
  const nextRecurring =
    typeof patch.is_recurring === "boolean"
      ? patch.is_recurring
      : existing.is_recurring;
  const nextStatus: ExamProfileStatus =
    patch.status === "draft" || patch.status === "verified"
      ? patch.status
      : existing.status;

  const ts = nowIso();
  const configJson = JSON.stringify(mergedConfig);

  const db = await getDbClient();
  await db.execute(
    `UPDATE exam_profiles
     SET name = ?,
         conducting_body = ?,
         cycle_year = ?,
         exam_date = ?,
         application_deadline = ?,
         is_recurring = ?,
         status = ?,
         config_json = ?,
         updated_at = ?
     WHERE id = ?`,
    [
      nextName,
      nextBody,
      nextCycleYear,
      nextExamDate,
      nextDeadline,
      nextRecurring ? 1 : 0,
      nextStatus,
      configJson,
      ts,
      profileId,
    ]
  );

  const updated = await getExamProfileById(profileId);
  if (!updated) {
    throw new BlueprintError("Failed to reload updated exam profile.", 500);
  }
  return updated;
}
