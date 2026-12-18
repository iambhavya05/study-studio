import { getDbClient, type DbClient } from "@/lib/db/client";
import { nowIso } from "@/lib/db";
import type {
  ExamConfig,
  ExamProfile,
  FSRSNodeState,
  FSRSRecord,
  LearningNode,
  LearningNodeKind,
  NodeEdge,
  NodeRelationType,
  SubjectiveTemplateDefault,
} from "@/lib/exam/types";

export const NLSAT_2027_SLUG = "nlsat-llb-2027";
export const NLSAT_2027_PROFILE_ID = "nlsat-llb-2027";

interface SeedNodeSpec {
  id: string;
  parent_id: string | null;
  kind: LearningNodeKind;
  section_key: string;
  title: string;
  description: string;
  exam_weightage: number;
  required_bloom_level: string;
  estimated_minutes: number;
  sort_order: number;
}

interface SeedEdgeSpec {
  id: string;
  from_node_id: string;
  to_node_id: string;
  relation_type: NodeRelationType;
}

export function buildNlsat2027SubjectiveTemplates(): SubjectiveTemplateDefault[] {
  return [
    {
      id: "nlsat-2027-part-b-legal",
      title: "Legal Aptitude & Reasoning Short Answers",
      part_key: "part_b_legal",
      question_count: 5,
      marks_per_question: 12,
      total_marks: 60,
      no_prior_legal_knowledge: true,
      editable: true,
      provenance: "ai_inferred",
      rubric: [
        {
          key: "issue_identification",
          label: "Issue Identification",
          max_marks: 2,
          description:
            "Pinpoints the exact legal/factual controversy raised by the prompt scenario without importing extraneous outside doctrine.",
        },
        {
          key: "rule_extraction",
          label: "Rule Extraction from Prompt",
          max_marks: 3,
          description:
            "Extracts every statutory/principle element, threshold condition, and proviso stated in the prompt faithfully.",
        },
        {
          key: "fact_application",
          label: "Fact-to-Principle Application",
          max_marks: 4,
          description:
            "Applies each rule element step-by-step to the operative facts using structured IRAC discipline.",
        },
        {
          key: "counterarguments_exceptions",
          label: "Counterarguments & Exceptions",
          max_marks: 3,
          description:
            "Tests plausible counter-readings, statutory exceptions, and edge-case defenses before concluding.",
        },
      ],
    },
    {
      id: "nlsat-2027-part-b-essay",
      title: "Analytical Ability Essay",
      part_key: "part_b_essay",
      question_count: 1,
      marks_per_question: 15,
      total_marks: 15,
      word_limit: 500,
      no_prior_legal_knowledge: true,
      editable: true,
      provenance: "ai_inferred",
      rubric: [
        {
          key: "clear_thesis",
          label: "Clear Thesis",
          max_marks: 3,
          description:
            "Establishes an unambiguous, nuanced central thesis directly responsive to the prompt in the opening lines.",
        },
        {
          key: "logical_structure",
          label: "Logical Structure & Evidence",
          max_marks: 5,
          description:
            "Builds coherent, premise-backed paragraphs grounded in institutional logic, policy reasoning, and crisp transitions.",
        },
        {
          key: "balanced_counterargument",
          label: "Balanced Counterargument",
          max_marks: 4,
          description:
            "Steelmans the strongest opposing view and resolves tensions transparently without hand-waving.",
        },
        {
          key: "word_precision",
          label: "500-Word Precision",
          max_marks: 3,
          description:
            "Delivers dense analytical clarity within the 500-word ceiling with zero filler or repetition.",
        },
      ],
    },
  ];
}

export function buildNlsat2027Config(): ExamConfig {
  return {
    delivery_mode: "offline_pen_paper",
    duration_minutes: 150,
    total_marks: 150,
    correct_marks: 1,
    wrong_penalty: 0.25,
    unanswered_penalty: 0.25,
    shortlist_ratio: "1:5",
    no_prior_domain_knowledge_required: true,
    rolling_ca_window_months: 18,
    daily_target_minutes: 90,
    daily_target_nodes: 3,
    sections: [
      {
        section_key: "part-a-rc",
        label: "Reading Comprehension",
        part: "Part A",
        modality: "mcq",
        question_count: 25,
        max_marks: 25,
        weightage_percent: 16.67,
        correct_marks: 1,
        wrong_penalty: 0.25,
        unanswered_penalty: 0.25,
        target_seconds_per_question: 60,
        notes:
          "Passage-based comprehension testing main thesis, warranted inference, tone, and argument mapping without prior legal knowledge.",
      },
      {
        section_key: "part-a-cr",
        label: "Critical Reasoning & Logic",
        part: "Part A",
        modality: "mcq",
        question_count: 25,
        max_marks: 25,
        weightage_percent: 16.67,
        correct_marks: 1,
        wrong_penalty: 0.25,
        unanswered_penalty: 0.25,
        target_seconds_per_question: 60,
        notes:
          "Tests premise/conclusion identification, hidden assumptions, strengthen/weaken, paradox resolution, and flaw detection.",
      },
      {
        section_key: "part-a-ca",
        label: "Current Affairs & General Knowledge",
        part: "Part A",
        modality: "mcq",
        question_count: 25,
        max_marks: 25,
        weightage_percent: 16.66,
        correct_marks: 1,
        wrong_penalty: 0.25,
        unanswered_penalty: 0.25,
        target_seconds_per_question: 45,
        notes:
          "Rolling 12-18 month window covering Supreme Court/High Court judgments, legislation, governance, economy, international affairs, and environment.",
      },
      {
        section_key: "part-b-legal",
        label: "Legal Aptitude & Reasoning",
        part: "Part B",
        modality: "subjective",
        question_count: 5,
        max_marks: 60,
        weightage_percent: 40,
        correct_marks: 12,
        wrong_penalty: 0,
        unanswered_penalty: 0,
        target_seconds_per_question: 720,
        notes:
          "Editable default split (5 x 12 = 60 marks). Assesses rule extraction and IRAC application on unfamiliar fact scenarios with no prior legal knowledge assumed.",
      },
      {
        section_key: "part-b-essay",
        label: "Analytical Ability Essay",
        part: "Part B",
        modality: "subjective",
        question_count: 1,
        max_marks: 15,
        weightage_percent: 10,
        correct_marks: 15,
        wrong_penalty: 0,
        unanswered_penalty: 0,
        target_seconds_per_question: 1200,
        notes:
          "Editable default split (1 x 15 = 15 marks, 500-word limit). Evaluates thesis clarity, argument structure, balanced counterarguments, and precision.",
      },
    ],
    subjective_templates: buildNlsat2027SubjectiveTemplates(),
    field_provenance: {
      name: "official",
      conducting_body: "official",
      cycle_year: "official",
      exam_date: "official",
      application_deadline: "official",
      delivery_mode: "official",
      duration_minutes: "official",
      total_marks: "official",
      correct_marks: "official",
      wrong_penalty: "official",
      unanswered_penalty: "official",
      shortlist_ratio: "official",
      no_prior_domain_knowledge_required: "official",
      rolling_ca_window_months: "ai_inferred",
      daily_target_minutes: "ai_inferred",
      "sections.part-a-rc": "official",
      "sections.part-a-cr": "official",
      "sections.part-a-ca": "official",
      "sections.part-b-legal": "official",
      "sections.part-b-essay": "official",
      "subjective_templates.part_b_legal.split": "ai_inferred",
      "subjective_templates.part_b_essay.split": "ai_inferred",
    },
  };
}

const NLSAT_NODE_SPECS: SeedNodeSpec[] = [
  // Part A: Reading Comprehension (Total weightage = 17)
  {
    id: "nlsat-2027-rc-main-idea",
    parent_id: null,
    kind: "competency",
    section_key: "part-a-rc",
    title: "Central Thesis & Passage Architecture",
    description:
      "Identify primary claims, paragraph transitions, and authorial purpose across dense legal, policy, and philosophical passages.",
    exam_weightage: 5,
    required_bloom_level: "understand",
    estimated_minutes: 35,
    sort_order: 10,
  },
  {
    id: "nlsat-2027-rc-vocab-context",
    parent_id: null,
    kind: "knowledge",
    section_key: "part-a-rc",
    title: "Contextual Semantics & Dense Clause Parsing",
    description:
      "Parse nested clauses, qualifiers, double negatives, and words-in-context inside timed 450-600 word passages.",
    exam_weightage: 3,
    required_bloom_level: "understand",
    estimated_minutes: 25,
    sort_order: 20,
  },
  {
    id: "nlsat-2027-rc-inference",
    parent_id: null,
    kind: "competency",
    section_key: "part-a-rc",
    title: "Textual Inference & Implication",
    description:
      "Distinguish strictly warranted inferences grounded in passage premises from unsupported extrapolations and extreme trap options.",
    exam_weightage: 5,
    required_bloom_level: "analyze",
    estimated_minutes: 40,
    sort_order: 30,
  },
  {
    id: "nlsat-2027-rc-tone-rhetoric",
    parent_id: null,
    kind: "competency",
    section_key: "part-a-rc",
    title: "Authorial Tone, Rhetoric & Analogous Reasoning",
    description:
      "Diagnose subtle rhetorical shifts (qualified endorsement, critique, skepticism) and transfer passage reasoning to parallel scenarios.",
    exam_weightage: 4,
    required_bloom_level: "evaluate",
    estimated_minutes: 35,
    sort_order: 40,
  },

  // Part A: Critical Reasoning & Logic (Total weightage = 17)
  {
    id: "nlsat-2027-cr-premise-conclusion",
    parent_id: null,
    kind: "competency",
    section_key: "part-a-cr",
    title: "Premise & Conclusion Identification",
    description:
      "Decompose complex arguments into explicit premises, background facts, sub-conclusions, and main conclusions.",
    exam_weightage: 4,
    required_bloom_level: "analyze",
    estimated_minutes: 35,
    sort_order: 50,
  },
  {
    id: "nlsat-2027-cr-hidden-assumptions",
    parent_id: null,
    kind: "competency",
    section_key: "part-a-cr",
    title: "Hidden Assumptions",
    description:
      "Surface unstated necessary assumptions bridging premises to conclusions and validate them with the logical negation test.",
    exam_weightage: 4,
    required_bloom_level: "analyze",
    estimated_minutes: 40,
    sort_order: 60,
  },
  {
    id: "nlsat-2027-cr-strengthen-weaken",
    parent_id: null,
    kind: "competency",
    section_key: "part-a-cr",
    title: "Strengthen / Weaken Arguments",
    description:
      "Select evidence that directly reinforces or undermines causal, statistical, and normative argument links while rejecting out-of-scope distractors.",
    exam_weightage: 5,
    required_bloom_level: "evaluate",
    estimated_minutes: 45,
    sort_order: 70,
  },
  {
    id: "nlsat-2027-cr-paradox-flaw",
    parent_id: null,
    kind: "competency",
    section_key: "part-a-cr",
    title: "Logical Flaws, Paradoxes & Parallel Reasoning",
    description:
      "Spot circularity, equivocation, false dichotomies, and correlation-causation leaps, and reconcile seemingly contradictory facts.",
    exam_weightage: 4,
    required_bloom_level: "evaluate",
    estimated_minutes: 40,
    sort_order: 80,
  },

  // Part A: Current Affairs & General Knowledge (Total weightage = 16)
  {
    id: "nlsat-2027-ca-constitutional-courts",
    parent_id: null,
    kind: "knowledge",
    section_key: "part-a-ca",
    title: "Supreme Court & Constitutional Developments (12-18M)",
    description:
      "Track landmark Supreme Court and High Court decisions, constitutional bench doctrines, and judicial appointments across the rolling 12-18 month window.",
    exam_weightage: 5,
    required_bloom_level: "understand",
    estimated_minutes: 45,
    sort_order: 90,
  },
  {
    id: "nlsat-2027-ca-legislation-governance",
    parent_id: null,
    kind: "knowledge",
    section_key: "part-a-ca",
    title: "Bills, Statutes & Public Governance (12-18M)",
    description:
      "Master major Parliamentary bills, newly enacted statutes, regulatory bodies, commissions, and centre-state governance updates.",
    exam_weightage: 4,
    required_bloom_level: "understand",
    estimated_minutes: 40,
    sort_order: 100,
  },
  {
    id: "nlsat-2027-ca-economy-international",
    parent_id: null,
    kind: "knowledge",
    section_key: "part-a-ca",
    title: "Economy, Geopolitics & Treaties (12-18M)",
    description:
      "Retain key macroeconomic indicators, RBI and fiscal policy shifts, multilateral summits, international courts, and bilateral treaties.",
    exam_weightage: 4,
    required_bloom_level: "remember",
    estimated_minutes: 35,
    sort_order: 110,
  },
  {
    id: "nlsat-2027-ca-climate-scitech",
    parent_id: null,
    kind: "knowledge",
    section_key: "part-a-ca",
    title: "Environment, Climate & Sci-Tech Policy (12-18M)",
    description:
      "Connect climate treaties, environmental tribunals, AI/digital regulation, and major scientific milestones to contemporary public policy.",
    exam_weightage: 3,
    required_bloom_level: "understand",
    estimated_minutes: 30,
    sort_order: 120,
  },

  // Part B: Legal Aptitude & Reasoning (Total weightage = 40)
  {
    id: "nlsat-2027-legal-rule-extraction",
    parent_id: null,
    kind: "competency",
    section_key: "part-b-legal",
    title: "Rule Extraction (Statutory / Principle)",
    description:
      "Extract conjunctive requirements, disjunctive triggers, mens rea/thresholds, and provisos directly from an unseen prompt principle without assuming outside law.",
    exam_weightage: 8,
    required_bloom_level: "analyze",
    estimated_minutes: 45,
    sort_order: 130,
  },
  {
    id: "nlsat-2027-legal-fact-application",
    parent_id: null,
    kind: "competency",
    section_key: "part-b-legal",
    title: "Fact-to-Principle Application",
    description:
      "Map operative facts element-by-element onto the extracted prompt rule while filtering out emotional sympathy and irrelevant background facts.",
    exam_weightage: 10,
    required_bloom_level: "apply",
    estimated_minutes: 50,
    sort_order: 140,
  },
  {
    id: "nlsat-2027-legal-irac-reasoning",
    parent_id: null,
    kind: "competency",
    section_key: "part-b-legal",
    title: "IRAC Structured Legal Reasoning",
    description:
      "Compose concise, high-scoring Issue-Rule-Application-Conclusion legal responses calibrated for Part B time budgets.",
    exam_weightage: 10,
    required_bloom_level: "evaluate",
    estimated_minutes: 55,
    sort_order: 150,
  },
  {
    id: "nlsat-2027-legal-exceptions-counter",
    parent_id: null,
    kind: "competency",
    section_key: "part-b-legal",
    title: "Handling Exceptions & Counter-Principles",
    description:
      "Analyze statutory provisos, affirmative defenses, burden-shifting rules, and competing interpretations in borderline factual scenarios.",
    exam_weightage: 7,
    required_bloom_level: "evaluate",
    estimated_minutes: 45,
    sort_order: 160,
  },
  {
    id: "nlsat-2027-legal-public-policy-bridge",
    parent_id: null,
    kind: "knowledge",
    section_key: "part-b-legal",
    title: "Constitutional & Policy Principles in Unseen Facts",
    description:
      "Understand foundational institutional concepts (proportionality, natural justice, reasonableness, fault vs strict liability) when framed inside Part B prompts.",
    exam_weightage: 5,
    required_bloom_level: "apply",
    estimated_minutes: 35,
    sort_order: 170,
  },

  // Part B: Analytical Ability Essay (Total weightage = 10)
  {
    id: "nlsat-2027-essay-thesis",
    parent_id: null,
    kind: "competency",
    section_key: "part-b-essay",
    title: "Core Thesis Formulation",
    description:
      "Formulate a sharp, defensible analytical thesis and structural roadmap in the opening lines of a timed policy/legal essay.",
    exam_weightage: 3,
    required_bloom_level: "create",
    estimated_minutes: 35,
    sort_order: 180,
  },
  {
    id: "nlsat-2027-essay-counterarguments",
    parent_id: null,
    kind: "competency",
    section_key: "part-b-essay",
    title: "Structured Counter-Arguments",
    description:
      "Anticipate and address the strongest opposing viewpoints using institutional, empirical, and normative trade-offs.",
    exam_weightage: 4,
    required_bloom_level: "evaluate",
    estimated_minutes: 40,
    sort_order: 190,
  },
  {
    id: "nlsat-2027-essay-precision",
    parent_id: null,
    kind: "competency",
    section_key: "part-b-essay",
    title: "500-Word Analytical Precision",
    description:
      "Draft dense, cohesive prose strictly within the 500-word ceiling without redundancy, fluff, or unsupported generalities.",
    exam_weightage: 3,
    required_bloom_level: "create",
    estimated_minutes: 40,
    sort_order: 200,
  },
];

const NLSAT_EDGE_SPECS: SeedEdgeSpec[] = [
  // RC prerequisites
  {
    id: "nlsat-2027-edge-rc-1",
    from_node_id: "nlsat-2027-rc-main-idea",
    to_node_id: "nlsat-2027-rc-inference",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-rc-2",
    from_node_id: "nlsat-2027-rc-vocab-context",
    to_node_id: "nlsat-2027-rc-inference",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-rc-3",
    from_node_id: "nlsat-2027-rc-main-idea",
    to_node_id: "nlsat-2027-rc-tone-rhetoric",
    relation_type: "prerequisite",
  },

  // CR prerequisites (including required explicit edges)
  {
    id: "nlsat-2027-edge-cr-1",
    from_node_id: "nlsat-2027-cr-premise-conclusion",
    to_node_id: "nlsat-2027-cr-hidden-assumptions",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-cr-2",
    from_node_id: "nlsat-2027-cr-premise-conclusion",
    to_node_id: "nlsat-2027-cr-strengthen-weaken",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-cr-3",
    from_node_id: "nlsat-2027-cr-hidden-assumptions",
    to_node_id: "nlsat-2027-cr-paradox-flaw",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-cr-4",
    from_node_id: "nlsat-2027-cr-strengthen-weaken",
    to_node_id: "nlsat-2027-cr-paradox-flaw",
    relation_type: "prerequisite",
  },

  // Legal Aptitude prerequisites (including required explicit edges)
  {
    id: "nlsat-2027-edge-legal-0",
    from_node_id: "nlsat-2027-cr-premise-conclusion",
    to_node_id: "nlsat-2027-legal-rule-extraction",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-legal-1",
    from_node_id: "nlsat-2027-legal-rule-extraction",
    to_node_id: "nlsat-2027-legal-fact-application",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-legal-2",
    from_node_id: "nlsat-2027-legal-fact-application",
    to_node_id: "nlsat-2027-legal-irac-reasoning",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-legal-3",
    from_node_id: "nlsat-2027-legal-irac-reasoning",
    to_node_id: "nlsat-2027-legal-exceptions-counter",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-legal-4",
    from_node_id: "nlsat-2027-legal-public-policy-bridge",
    to_node_id: "nlsat-2027-legal-exceptions-counter",
    relation_type: "related",
  },

  // Analytical Essay prerequisites (including required explicit edges)
  {
    id: "nlsat-2027-edge-essay-1",
    from_node_id: "nlsat-2027-essay-thesis",
    to_node_id: "nlsat-2027-essay-counterarguments",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-essay-2",
    from_node_id: "nlsat-2027-essay-counterarguments",
    to_node_id: "nlsat-2027-essay-precision",
    relation_type: "prerequisite",
  },
  {
    id: "nlsat-2027-edge-essay-3",
    from_node_id: "nlsat-2027-cr-strengthen-weaken",
    to_node_id: "nlsat-2027-essay-counterarguments",
    relation_type: "related",
  },
  {
    id: "nlsat-2027-edge-ca-1",
    from_node_id: "nlsat-2027-ca-constitutional-courts",
    to_node_id: "nlsat-2027-ca-legislation-governance",
    relation_type: "related",
  },
];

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

function hydrateProfileRow(row: ExamProfileDbRow): ExamProfile {
  let config: ExamConfig | undefined;
  try {
    config = JSON.parse(row.config_json) as ExamConfig;
  } catch {
    config = undefined;
  }
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    conducting_body: row.conducting_body,
    cycle_year: row.cycle_year,
    exam_date: row.exam_date ?? null,
    application_deadline: row.application_deadline ?? null,
    is_recurring: Boolean(row.is_recurring),
    status: row.status === "verified" ? "verified" : "draft",
    config_json: row.config_json,
    config,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function loadProfileGraph(
  profileRow: ExamProfileDbRow,
  dbOverride?: DbClient
): Promise<{
  profile: ExamProfile;
  nodes: LearningNode[];
  edges: NodeEdge[];
}> {
  const db = dbOverride ?? (await getDbClient());
  const profile = hydrateProfileRow(profileRow);

  const nodeRows = await db.query<LearningNodeJoinRow>(
    `SELECT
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
       COALESCE(l.linked_chunk_count, 0) AS linked_chunk_count,
       COALESCE(l.conflict_count, 0) AS conflict_count
     FROM learning_nodes ln
     LEFT JOIN node_mastery_fsrs nmf ON nmf.node_id = ln.id
     LEFT JOIN (
       SELECT node_id,
              COUNT(*) AS linked_chunk_count,
              COALESCE(SUM(conflict_flag), 0) AS conflict_count
       FROM node_chunk_links
       GROUP BY node_id
     ) l ON l.node_id = ln.id
     WHERE ln.exam_profile_id = ?
     ORDER BY ln.sort_order ASC, ln.title ASC`,
    [profile.id]
  );

  const nodes: LearningNode[] = nodeRows.map((row) => {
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
  });

  const edgeRows = await db.query<{
    id: string;
    from_node_id: string;
    to_node_id: string;
    relation_type: NodeRelationType;
  }>(
    `SELECT ne.id, ne.from_node_id, ne.to_node_id, ne.relation_type
     FROM node_edges ne
     JOIN learning_nodes fn ON fn.id = ne.from_node_id
     JOIN learning_nodes tn ON tn.id = ne.to_node_id
     WHERE fn.exam_profile_id = ? AND tn.exam_profile_id = ?`,
    [profile.id, profile.id]
  );

  return { profile, nodes, edges: edgeRows };
}

/**
 * Idempotently seeds the verified NLSAT-LLB 2027 exam profile, competency graph,
 * prerequisite edges, and initial 'untested' FSRS mastery rows.
 */
export async function seedNlsat2027Profile(): Promise<{
  profile: ExamProfile;
  nodes: LearningNode[];
  edges: NodeEdge[];
  seededNow: boolean;
}> {
  const db = await getDbClient();

  const existing = await db.queryOne<ExamProfileDbRow>(
    "SELECT * FROM exam_profiles WHERE slug = ? LIMIT 1",
    [NLSAT_2027_SLUG]
  );

  if (existing) {
    return { ...(await loadProfileGraph(existing, db)), seededNow: false };
  }

  const config = buildNlsat2027Config();
  const configJson = JSON.stringify(config);
  const ts = nowIso();

  try {
    const result = await db.transaction(async (tx) => {
      const insideExisting = await tx.queryOne<ExamProfileDbRow>(
        "SELECT * FROM exam_profiles WHERE slug = ? LIMIT 1",
        [NLSAT_2027_SLUG]
      );

      if (insideExisting) {
        return { row: insideExisting, inserted: false };
      }

      await tx.execute(
        `INSERT INTO exam_profiles (
           id, slug, name, conducting_body, cycle_year,
           exam_date, application_deadline, is_recurring,
           status, config_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?)`,
        [
          NLSAT_2027_PROFILE_ID,
          NLSAT_2027_SLUG,
          "NLSAT-LLB 2027",
          "NLSIU Bengaluru",
          2027,
          "2027-04-25",
          "2027-03-23",
          1,
          configJson,
          ts,
          ts,
        ]
      );

      for (const node of NLSAT_NODE_SPECS) {
        await tx.execute(
          `INSERT INTO learning_nodes (
             id, exam_profile_id, parent_id, kind, section_key,
             title, description, exam_weightage, required_bloom_level,
             estimated_minutes, sort_order
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            node.id,
            NLSAT_2027_PROFILE_ID,
            node.parent_id,
            node.kind,
            node.section_key,
            node.title,
            node.description,
            node.exam_weightage,
            node.required_bloom_level,
            node.estimated_minutes,
            node.sort_order,
          ]
        );
        await tx.execute(
          `INSERT INTO node_mastery_fsrs (
             node_id, state, stability, difficulty, elapsed_days,
             scheduled_days, reps, lapses, last_review_at, next_review_at, evidence_count
           ) VALUES (?, 'untested', 0, 0, 0, 0, 0, 0, NULL, NULL, 0)`,
          [node.id]
        );
      }

      for (const edge of NLSAT_EDGE_SPECS) {
        await tx.execute(
          `INSERT INTO node_edges (id, from_node_id, to_node_id, relation_type)
           VALUES (?, ?, ?, ?)`,
          [edge.id, edge.from_node_id, edge.to_node_id, edge.relation_type]
        );
      }

      const created = await tx.queryOne<ExamProfileDbRow>(
        "SELECT * FROM exam_profiles WHERE id = ? LIMIT 1",
        [NLSAT_2027_PROFILE_ID]
      );
      if (!created) {
        throw new Error("Failed to load seeded NLSAT-LLB 2027 exam profile.");
      }

      return { row: created, inserted: true };
    });

    return {
      ...(await loadProfileGraph(result.row, db)),
      seededNow: result.inserted,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? "");
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code?: unknown }).code ?? "")
        : "";
    if (
      msg.includes("UNIQUE constraint failed: exam_profiles.slug") ||
      msg.includes("duplicate key value violates unique constraint") ||
      code === "23505"
    ) {
      const raced = await db.queryOne<ExamProfileDbRow>(
        "SELECT * FROM exam_profiles WHERE slug = ? LIMIT 1",
        [NLSAT_2027_SLUG]
      );
      if (raced) {
        return { ...(await loadProfileGraph(raced, db)), seededNow: false };
      }
    }
    throw err;
  }
}
