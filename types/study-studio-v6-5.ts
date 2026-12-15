import type { BloomLevel, DomainCategory } from "@/lib/types";
import type {
  GateRules,
  QuestionModality,
  ScoringRules,
  StageKind,
  TimerMode,
} from "@/types/study-studio-v6";

export type MaturityLevel = 0 | 1 | 2 | 3 | 4;

export type SyllabusNodeKind = "knowledge_topic" | "skill_competency";
export type SyllabusRelationType = "prerequisite" | "maps_to" | "related";
export type SyllabusLinkType = "material" | "chunk" | "ca_entry" | "video_segment";
export type ProvenanceLayer = "verbatim" | "ai_cleaned" | "ai_generated";
export type NoticeDiffStatus = "pending" | "applied" | "dismissed";

export const MATURITY_LEVEL_LABELS: Record<
  MaturityLevel,
  { code: string; label: string; shortLabel: string; description: string }
> = {
  0: {
    code: "M0",
    label: "Unstarted",
    shortLabel: "Unstarted",
    description: "Not yet studied or tested.",
  },
  1: {
    code: "M1",
    label: "Read / Informal",
    shortLabel: "Read",
    description: "Exposed passively via reading or video without consolidation.",
  },
  2: {
    code: "M2",
    label: "Consolidated / Structured",
    shortLabel: "Consolidated",
    description: "Structured notes, provenance, and mental model established.",
  },
  3: {
    code: "M3",
    label: "Practiced / Applied",
    shortLabel: "Practiced",
    description: "Applied in drills, timed practice, or oral defense.",
  },
  4: {
    code: "M4",
    label: "Independently Verified",
    shortLabel: "Verified",
    description: "Stage cut-off ready under unseen exam conditions.",
  },
};

export interface ExamCatalogSection {
  section_key: string;
  title: string;
  modalities: QuestionModality[];
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes: number | null;
  scoring_rules: ScoringRules;
  is_optional?: boolean;
  is_exempt?: boolean;
  domain_category?: DomainCategory;
  is_current_affairs?: boolean;
  syllabus_excerpt?: string;
}

export interface ExamCatalogStage {
  stage_key: string;
  title: string;
  stage_kind: StageKind;
  typical_month?: string | null;
  stage_date?: string | null;
  duration_minutes: number | null;
  timer_mode: TimerMode;
  gate_rules: GateRules;
  sections: ExamCatalogSection[];
}

export interface ExamCatalogNodeStageTarget {
  stage_key: string;
  required_modality: QuestionModality;
  target_bloom_level: BloomLevel | string;
}

export interface ExamCatalogNode {
  node_key: string;
  parent_key: string | null;
  title: string;
  description?: string;
  node_kind: SyllabusNodeKind;
  weight: number;
  estimated_minutes: number;
  order_index: number;
  section_key?: string;
  subject_title?: string;
  stage_targets?: ExamCatalogNodeStageTarget[];
}

export interface ExamCatalogEdge {
  from_node_key: string;
  to_node_key: string;
  relation_type: SyllabusRelationType;
}

export interface ExamCatalogSubjectiveTemplate {
  id: string;
  title: string;
  stage_key: string;
  part_key: string;
  question_count: number;
  marks_per_question: number;
  total_marks: number;
  word_limit?: number;
  no_prior_knowledge_required?: boolean;
  editable: boolean;
  rubric: Array<{
    key: string;
    label: string;
    max_marks: number;
    description: string;
  }>;
}

export interface ExamCatalogCutoffBaseline {
  stage_key?: string;
  category?: string;
  label: string;
  score_or_percent: string;
  year?: number;
  source_note?: string;
}

export interface ExamCatalogEntry {
  slug: string;
  name: string;
  acronym?: string;
  country: string;
  category: string;
  conducting_body: string;
  objective_statement?: string;
  aliases: string[];
  official_urls: string[];
  primary_portal_domain: string;
  delivery_mode?: "cbt" | "offline_pen_paper" | "hybrid";
  typical_cycle?: string;
  default_daily_minutes: number;
  include_current_affairs: boolean;
  current_affairs_themes?: string[];
  cutoff_baselines?: ExamCatalogCutoffBaseline[];
  subjective_templates?: ExamCatalogSubjectiveTemplate[];
  stages: ExamCatalogStage[];
  nodes: ExamCatalogNode[];
  edges: ExamCatalogEdge[];
}

export interface ExamCatalogSearchResult {
  slug: string;
  name: string;
  acronym?: string;
  country: string;
  category: string;
  conducting_body: string;
  aliases: string[];
  official_urls: string[];
  primary_portal_domain: string;
  stage_count: number;
  node_count: number;
  include_current_affairs: boolean;
  match_score: number;
  matched_alias: string | null;
}

export interface SyllabusNode {
  id: string;
  track_id: string;
  subject_id: string | null;
  parent_id: string | null;
  title: string;
  description: string | null;
  node_kind: SyllabusNodeKind;
  weight: number;
  estimated_minutes: number;
  order_index: number;
  source_count: number;
  maturity_level: MaturityLevel;
  study_percent: number;
  drill_reps: number;
  accuracy_percent: number;
  avg_sec_per_q: number;
  updated_at: string;
}

export interface SyllabusNodeEdge {
  id: string;
  track_id: string;
  from_node_id: string;
  to_node_id: string;
  relation_type: SyllabusRelationType;
  from_title?: string;
  to_title?: string;
}

export interface StageNodeTarget {
  id: string;
  stage_id: string;
  syllabus_node_id: string;
  required_modality: QuestionModality | string;
  target_bloom_level: BloomLevel | string;
  stage_maturity_level: MaturityLevel;
  stage_verified_percent: number;
  last_verified_at: string | null;
  stage_title?: string;
}

export interface SyllabusNodeLink {
  id: string;
  syllabus_node_id: string;
  link_type: SyllabusLinkType;
  target_id: string;
  provenance_layer: ProvenanceLayer;
  relevance_score: number;
  dedup_hash: string | null;
  conflict_flag: 0 | 1;
  conflict_note: string | null;
  conflict_resolved_at: string | null;
  created_at: string;
  target_title?: string;
  source_page_ref?: string | null;
  raw_excerpt?: string;
  cleaned_excerpt?: string | null;
}

export interface SyllabusNodeWithRelations extends SyllabusNode {
  stage_targets: StageNodeTarget[];
  links: SyllabusNodeLink[];
  blocked_by: Array<{
    from_node_id: string;
    title: string;
    maturity_level: MaturityLevel;
    relation_type: SyllabusRelationType;
  }>;
  children?: SyllabusNodeWithRelations[];
}

export interface SyllabusSupplyGapItem {
  nodeId: string;
  title: string;
  nodeKind: SyllabusNodeKind;
  weight: number;
  maturityLevel: MaturityLevel;
  parentTitle: string | null;
  subjectId: string | null;
}

export interface StageReadinessSummary {
  stageId: string;
  stageTitle: string;
  stageKind: StageKind;
  targetCount: number;
  readyCount: number;
  readinessPercent: number;
  avgMaturity: number;
}

export interface PrerequisiteBlockerItem {
  nodeId: string;
  nodeTitle: string;
  weight: number;
  blockedByNodeId: string;
  blockedByTitle: string;
  blockedByMaturity: MaturityLevel;
  relationType: SyllabusRelationType;
}

export interface SyllabusReadinessSummary {
  trackId: string;
  totalNodes: number;
  leafNodes: number;
  suppliedNodes: number;
  supplyGapCount: number;
  supplyCoveragePercent: number;
  supplyGaps: SyllabusSupplyGapItem[];
  maturityDistribution: Record<
    MaturityLevel,
    { count: number; weight: number; percent: number }
  >;
  weightedMaturityPercent: number;
  perStageReadiness: StageReadinessSummary[];
  prerequisiteBlockers: PrerequisiteBlockerItem[];
}

export interface OfficialNoticeDiff {
  id: string;
  track_id: string;
  source_url: string;
  detected_field: string;
  old_value: string | null;
  new_value: string;
  confidence: number;
  status: NoticeDiffStatus;
  detected_at: string;
  resolved_at: string | null;
}

export interface SourceConflictItem {
  link_id: string;
  syllabus_node_id: string;
  syllabus_node_title: string;
  link_type: SyllabusLinkType;
  target_id: string;
  target_title: string;
  provenance_layer: ProvenanceLayer;
  relevance_score: number;
  conflict_flag: boolean;
  conflict_note: string | null;
  conflict_resolved_at: string | null;
  raw_excerpt: string;
  cleaned_excerpt: string | null;
  source_page_ref: string | null;
  created_at: string;
  peer_sources: Array<{
    link_id: string;
    link_type: SyllabusLinkType;
    target_id: string;
    target_title: string;
    provenance_layer: ProvenanceLayer;
    source_page_ref: string | null;
    excerpt: string;
    created_at: string;
  }>;
}

export interface ProvenanceBlock {
  link_id: string;
  syllabus_node_id: string;
  target_id: string;
  link_type: SyllabusLinkType;
  chunk_id?: string | null;
  subject_id?: string | null;
  chapter_title?: string;
  topic_title: string;
  source_type: string;
  source_page_ref: string | null;
  provenance_layer: ProvenanceLayer;
  provenance_type: string;
  is_verified: boolean;
  relevance_score: number;
  dedup_hash?: string | null;
  conflict_flag: boolean;
  conflict_note: string | null;
  raw_text: string;
  cleaned_text: string | null;
  assembled_markdown: string;
  diagram_paths: string[];
  created_at: string;
}

// Phase 6.5.1: Live Digital Clock, 2-Pass Grounded Scout, Multimodal Intake & Horizon-Adaptive Retention

export type TimeFormatOption = "12h" | "24h" | "compact";
export type DateFormatOption =
  | "DD/MM/YYYY"
  | "MM/DD/YYYY"
  | "DD MMM YYYY"
  | "YYYY-MM-DD";

export interface ClockPreferences {
  timeFormat: TimeFormatOption;
  dateFormat: DateFormatOption;
  timezone: string;
  showSeconds: boolean;
  showExamCountdown: boolean;
  updatedAt?: string;
}

export interface ScoutedDateEntry {
  label: string;
  date: string; // YYYY-MM-DD
  stageKey?: string | null;
  isApplicationDeadline?: boolean;
  sourceUrl?: string | null;
  verified: boolean;
}

export interface ScoutedStagePattern {
  stageKey: string;
  title: string;
  stageKind: StageKind;
  timerMode: TimerMode;
  durationMinutes: number | null;
  stageDate?: string | null;
  shortlistRatio?: number | null;
  qualifyingMinPercent?: number | null;
  sections: Array<{
    sectionKey: string;
    title: string;
    modalities: QuestionModality[];
    questionCount: number | null;
    marksWeight: number | null;
    sectionDurationMinutes?: number | null;
    correctMarks: number;
    wrongPenalty: number;
    blankPenalty: number;
    isQualifyingOnly?: boolean;
    sectionalCutoff?: number | null;
    syllabusExcerpt?: string;
  }>;
}

export interface ScoutedPaperLink {
  title: string;
  url: string;
  kind:
    | "notification"
    | "brochure"
    | "syllabus"
    | "past_paper"
    | "sample_paper"
    | "official_portal";
  year?: number | null;
  accessStatus: "public" | "login_required" | "unverified";
}

export interface ScoutExtractionDiagnostic {
  url: string;
  kind: "pdf" | "html" | "text" | "brochure";
  charCount: number;
  ocrUsed?: boolean;
  ocrModel?: string | null;
  warning?: string | null;
}

export interface ExamScoutBundle {
  cacheKey: string;
  examName: string;
  catalogSlug?: string | null;
  conductingBody?: string | null;
  targetDate: string | null;
  applicationDeadline: string | null;
  examCycleSummary?: string | null;
  dates: ScoutedDateEntry[];
  officialUrls: string[];
  paperLinks: ScoutedPaperLink[];
  stages: ScoutedStagePattern[];
  detectedNotes: string[];
  groundingSources: Array<{ title?: string; url: string }>;
  extractionDiagnostics?: ScoutExtractionDiagnostic[];
  portalStatus:
    | "ok"
    | "portal_unreachable"
    | "offline_brochure_only"
    | "cached"
    | "grounded";
  fromCache: boolean;
  scoutedAt: string;
  expiresAt: string;
  warnings: string[];
}

export type IntakeKind = "syllabus" | "past_paper" | "timetable" | "notification";
export type IntakeSourceType = "image" | "pdf" | "url" | "text";

export interface TopicWeightBoost {
  topicTitle: string;
  nodeKey?: string | null;
  weightBoost: number;
  questionFrequency: number;
  rationale?: string;
}

export interface IntakeSampleQuestion {
  prompt: string;
  sectionTitle?: string;
  topicTitle?: string;
  modality: QuestionModality;
  options?: string[];
  correctAnswer?: string | null;
  marks?: number;
  questionOrigin:
    | "official_sample"
    | "past_paper"
    | "third_party"
    | "ai_generated";
}

export interface MultimodalIntakeResult {
  intakeId?: string;
  intakeKind: IntakeKind;
  sourceType: IntakeSourceType;
  fileName: string | null;
  sourceUrl: string | null;
  summary: string;
  syllabusNodes: ExamCatalogNode[];
  milestones: Array<{
    title: string;
    eventDate: string;
    stageKey?: string | null;
    badgeType: "official" | "expected" | "milestone" | "deliverable" | "personal";
  }>;
  topicWeightBoosts: TopicWeightBoost[];
  sampleQuestions: IntakeSampleQuestion[];
  detectedDates: ScoutedDateEntry[];
  scoringHint?: {
    durationMinutes?: number | null;
    correctMarks?: number | null;
    wrongPenalty?: number | null;
    blankPenalty?: number | null;
  } | null;
  warnings: string[];
  modelUsed: "gemini-4-hydrogen" | "deterministic";
}

export type HorizonTier =
  | "short_sprint"
  | "medium_cycle"
  | "academic_year"
  | "long_term_multistage";

export interface RetentionBlueprintPlan {
  horizonTier: HorizonTier;
  anchorIsoNow: string;
  timezone: string;
  daysToNextMilestone: number;
  phases: Array<{
    title: string;
    kind: string;
    startDate: string;
    endDate: string;
    sharePercent: number;
    focusNote: string;
  }>;
  spacedIntervalsLabel: string;
  spacedIntervalHours: number[];
  evaluationCadence: string;
  freezeDate: string;
  milestoneReadinessTargets: Array<{
    milestoneTitle: string;
    date: string;
    nodeCount: number;
  }>;
}
