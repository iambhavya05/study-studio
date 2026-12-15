import type { BloomLevel } from "@/lib/types";

export type ExamProfileStatus = "draft" | "verified";
export type FieldProvenance = "official" | "ai_inferred";

export type LearningNodeKind = "knowledge" | "competency";
export type NodeRelationType = "prerequisite" | "maps_to" | "related";
export type ProvenanceLayer = "verbatim" | "ai_cleaned" | "ai_generated";

export type FSRSNodeState =
  | "untested"
  | "shaky"
  | "exam_ready"
  | "review_due";

export type TimeActivityType =
  | "read"
  | "test"
  | "revise"
  | "ai_assist"
  | "voice";

export type QuestionOrigin =
  | "official_sample"
  | "past_paper"
  | "third_party"
  | "ai_generated";

export type QuestionVerificationStatus =
  | "unverified"
  | "ai_verified"
  | "human_verified";

export type ConfidenceLevel = "low" | "medium" | "high";

export type ErrorCategory =
  | "concept_gap"
  | "misread"
  | "time_pressure"
  | "careless"
  | "guess"
  | null;

export type DeadlineMode =
  | "normal"
  | "intensive"
  | "final_revision"
  | "last_7_days"
  | "last_24_hours";

export interface ExamSectionConfig {
  section_key: string;
  label: string;
  part: "Part A" | "Part B" | string;
  modality: "mcq" | "subjective" | "numerical" | "hybrid";
  question_count: number;
  max_marks: number;
  weightage_percent: number;
  correct_marks: number;
  wrong_penalty: number;
  unanswered_penalty: number;
  target_seconds_per_question?: number;
  notes?: string;
}

export interface SubjectiveRubricCriterion {
  key: string;
  label: string;
  max_marks: number;
  description: string;
}

export interface SubjectiveTemplateDefault {
  id: string;
  title: string;
  part_key: string;
  question_count: number;
  marks_per_question: number;
  total_marks: number;
  word_limit?: number;
  no_prior_legal_knowledge?: boolean;
  editable: boolean;
  rubric: SubjectiveRubricCriterion[];
  provenance?: FieldProvenance;
}

export interface ExamConfig {
  delivery_mode: "offline_pen_paper" | "cbt" | "hybrid";
  duration_minutes: number;
  total_marks: number;
  correct_marks: number;
  wrong_penalty: number;
  unanswered_penalty: number;
  shortlist_ratio?: string; // e.g., "1:5" (Part A shortlist to Part B evaluation)
  no_prior_domain_knowledge_required?: boolean;
  rolling_ca_window_months?: number;
  daily_target_minutes?: number;
  daily_target_nodes?: number;
  sections: ExamSectionConfig[];
  subjective_templates?: SubjectiveTemplateDefault[];
  field_provenance?: Record<string, FieldProvenance>;
}

export interface ExamProfile {
  id: string;
  slug: string;
  name: string;
  conducting_body: string;
  cycle_year: number;
  exam_date: string | null;
  application_deadline: string | null;
  is_recurring: boolean;
  status: ExamProfileStatus;
  config_json: string;
  config?: ExamConfig;
  created_at: string;
  updated_at: string;
}

export interface LearningNode {
  id: string;
  exam_profile_id: string;
  parent_id: string | null;
  kind: LearningNodeKind;
  section_key: string;
  title: string;
  description: string;
  exam_weightage: number; // 0-100
  required_bloom_level: BloomLevel | string;
  estimated_minutes: number;
  sort_order: number;
  mastery?: FSRSRecord | null;
  linked_chunk_count?: number;
  conflict_count?: number;
}

export interface NodeEdge {
  id: string;
  from_node_id: string;
  to_node_id: string;
  relation_type: NodeRelationType;
}

export interface NodeChunkLink {
  id: string;
  node_id: string;
  chunk_id: string;
  provenance_layer: ProvenanceLayer;
  relevance_score: number;
  conflict_flag: 0 | 1;
  conflict_note: string | null;
  created_at: string;
}

export interface ProvenanceBlock {
  link_id: string;
  node_id: string;
  chunk_id: string;
  subject_id: string;
  chapter_title: string;
  topic_title: string;
  source_type: string;
  source_page_ref: string | null;
  provenance_layer: ProvenanceLayer;
  provenance_type: string;
  is_verified: boolean;
  relevance_score: number;
  conflict_flag: boolean;
  conflict_note: string | null;
  raw_text: string;
  cleaned_text: string | null;
  assembled_markdown: string;
  diagram_paths: string[];
  created_at: string;
}

export interface FSRSRecord {
  node_id: string;
  state: FSRSNodeState;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  last_review_at: string | null;
  next_review_at: string | null;
  evidence_count: number;
}

export interface AssessmentAttempt {
  id: string;
  exam_profile_id: string | null;
  node_ids: string[];
  question_id?: string;
  question_text?: string;
  passage_text?: string | null;
  options?: string[];
  selected_option?: string | null;
  correct_option?: string | null;
  is_correct: boolean;
  is_unanswered?: boolean;
  score_delta?: number;
  question_origin: QuestionOrigin;
  verification_status: QuestionVerificationStatus;
  confidence_level: ConfidenceLevel | null;
  error_category: ErrorCategory;
  is_dangerous_misconception?: boolean;
  time_spent_ms: number | null;
  bloom_level?: BloomLevel | string;
  created_at: string;
}

export interface VerifiedMCQDraft {
  id?: string;
  passage: string;
  question_stem: string;
  options: [string, string, string, string];
  correct_index: 0 | 1 | 2 | 3;
  rationale: string;
  distractor_notes?: string[];
  node_ids: string[];
  section_key: string;
  bloom_level: BloomLevel | string;
  question_origin: QuestionOrigin;
  verification_status: QuestionVerificationStatus;
  verifier_attempts?: number;
  verifier_notes?: string;
}

export interface TimeEvent {
  id: string;
  session_id: string;
  exam_profile_id: string | null;
  node_id: string | null;
  activity_type: TimeActivityType;
  active_seconds: number;
  started_at: string;
  ended_at: string;
}

export interface NextBestActionItem {
  rank: number;
  priority_reason: "overdue_review" | "shaky_or_misconception" | "prerequisite_gap" | "untested_high_weightage";
  node: LearningNode;
  recommended_activity: "quick_drill" | "test_out" | "remediate_prerequisite" | "revise_source";
  prerequisite_node?: LearningNode | null;
  headline: string;
  rationale: string;
  estimated_minutes: number;
  dangerous_misconception_count?: number;
}

export interface LeisureChallengeSuggestion {
  unlocked: boolean;
  title: string;
  description: string;
  recommended_node_id?: string | null;
  difficulty_tier: "stretch_challenge";
}

export interface NextBestAction {
  exam_profile_id: string;
  exam_name: string;
  exam_date: string | null;
  days_remaining: number | null;
  deadline_mode: DeadlineMode;
  daily_target_minutes: number;
  today_active_minutes: number;
  daily_goal_met: boolean;
  rebalanced_notice: string | null;
  primary_action: NextBestActionItem | null;
  queue: NextBestActionItem[];
  leisure_challenge: LeisureChallengeSuggestion | null;
}

export interface NlsatPartASummary {
  total_questions: number;
  attempted: number;
  correct: number;
  wrong: number;
  unanswered: number;
  gross_score: number;
  wrong_penalty_total: number;
  unanswered_penalty_total: number;
  net_score: number;
  max_score: number;
  accuracy_pct: number;
  guessing_roi_note: string;
  avg_seconds_per_question: number;
  benchmark_seconds_per_question: number;
  pacing_delta_seconds: number;
  section_breakdown: Array<{
    section_key: string;
    label: string;
    total: number;
    correct: number;
    wrong: number;
    unanswered: number;
    net_score: number;
    avg_seconds: number;
  }>;
}

export interface NlsatPartBItemResult {
  question_id: string;
  title: string;
  part_key: string;
  prompt: string;
  user_answer_text: string;
  ocr_source_used: boolean;
  model_structure: string;
  awarded_marks: number;
  max_marks: number;
  user_override_marks?: number | null;
  criteria_scores: Array<{
    key: string;
    label: string;
    score: number;
    max_marks: number;
    feedback: string;
  }>;
}

export interface TeachToMasterEvaluation {
  node_id: string;
  passed: boolean;
  confidence_signal: ConfidenceLevel;
  clarity_score: number;
  accuracy_score: number;
  counterargument_handled: boolean;
  gaps_identified: string[];
  summary_feedback: string;
}
