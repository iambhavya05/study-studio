import type { BloomLevel, SubjectMode } from "@/lib/types";

export type GoalTrackType = "exam" | "research" | "work";
export type GoalTrackStatus = "active" | "completed" | "archived";
export type MilestoneBadgeType =
  | "official"
  | "expected"
  | "milestone"
  | "deliverable"
  | "personal";

export interface GoalTrack {
  id: string;
  user_id: string;
  track_type: GoalTrackType;
  title: string;
  objective_statement: string;
  target_date: string | null;
  daily_minutes: number;
  config_json: string;
  status: GoalTrackStatus;
  created_at: string;
  updated_at: string;
}

export interface TrackMilestone {
  id: string;
  track_id: string;
  stage_id: string | null;
  title: string;
  event_date: string;
  date_end: string | null;
  badge_type: MilestoneBadgeType;
  is_completed: boolean;
  order_index: number;
}

export interface TrackSubjectLink {
  id: string;
  track_id: string;
  subject_id: string;
  role_label: string;
  weight: number;
  order_index: number;
  subject_title?: string;
  subject_mode?: SubjectMode;
  study_percent?: number;
  verified_percent?: number;
}

export type StageKind =
  | "objective"
  | "subjective"
  | "hybrid"
  | "adaptive"
  | "language_multimodal"
  | "oral_viva"
  | "practical_training";

export type TimerMode =
  | "combined"
  | "strict_sectional_lock"
  | "per_module_adaptive"
  | "multi_day_periods"
  | "untimed_log";

export interface GateRules {
  qualifying_min_percent?: number | null;
  shortlist_ratio?: number | null;
  counts_toward_merit?: boolean;
  exemption_threshold?: number | null;
}

export interface ExamStage {
  id: string;
  track_id: string;
  title: string;
  stage_kind: StageKind;
  stage_date: string | null;
  duration_minutes: number | null;
  timer_mode: TimerMode;
  gate_rules_json: string;
  order_index: number;
}

export type QuestionModality =
  | "mcq_single"
  | "mcq_multi_partial"
  | "numerical_tolerance"
  | "passage_case_set"
  | "matrix_match"
  | "written_short"
  | "written_essay"
  | "listening_audio"
  | "speaking_recorded"
  | "oral_interview_viva";

export type PartialCreditRule =
  | "all_or_nothing"
  | "exact"
  | "subset_no_wrong"
  | "proportional";

export type ScaleTransform =
  | "raw"
  | "scaled_band"
  | "composite"
  | "percentile"
  | "stanine";

export interface ScoringRules {
  correct_marks: number;
  wrong_penalty: number;
  blank_penalty: number;
  partial_credit_rule?: PartialCreditRule;
  numerical_tolerance?: number;
  is_qualifying_only?: boolean;
  sectional_cutoff?: number | null;
  exemption_threshold?: number | null;
  scale_transform?: ScaleTransform;
  scale_min?: number | null;
  scale_max?: number | null;
  adaptive_routing?: {
    upper_threshold_fraction: number;
    lower_threshold_fraction: number;
  } | null;
}

export interface ExamSection {
  id: string;
  track_id: string;
  stage_id: string;
  subject_id: string | null;
  title: string;
  modalities_json: string;
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes: number | null;
  scoring_rules_json: string;
  is_optional: boolean;
  is_exempt: boolean;
  order_index: number;
}

export type ExamMockMode =
  | "full_stage"
  | "sectional"
  | "adaptive_sim"
  | "ca_date_range";

export interface ExamMockAttempt {
  id: string;
  user_id: string;
  track_id: string;
  stage_id: string | null;
  mode: ExamMockMode;
  raw_score: number | null;
  scaled_score: number | null;
  max_score: number | null;
  qualified: boolean | null;
  section_breakdown_json: string;
  responses_json: string;
  duration_used_sec: number | null;
  created_at: string;
}

export type CaCoverageType = "daily" | "weekly" | "monthly" | "clip";
export type CaSourceFormat = "pdf" | "url" | "image" | "text";
export type CaRelevance = "high" | "medium" | "low";
export type CaEntryStatus =
  | "unread"
  | "reading"
  | "supposedly_consumed"
  | "needs_review"
  | "verified";

export interface CaSource {
  id: string;
  user_id: string;
  subject_id: string;
  material_id: string | null;
  publication_name: string;
  language: string;
  coverage_type: CaCoverageType;
  edition_date: string;
  edition_end_date: string | null;
  source_format: CaSourceFormat;
  file_name: string | null;
  entry_count: number;
  created_at: string;
}

export interface CaIssueThread {
  id: string;
  user_id: string;
  subject_id: string;
  title: string;
  theme: string;
  first_date: string;
  latest_date: string;
  entry_count: number;
  updated_at: string;
}

export interface CaEntry {
  id: string;
  user_id: string;
  subject_id: string;
  ca_source_id: string;
  chunk_id: string | null;
  issue_thread_id: string | null;
  event_date: string;
  publication_name: string;
  headline: string;
  theme: string;
  summary_markdown: string;
  key_facts_json: string;
  relevance: CaRelevance;
  status: CaEntryStatus;
  last_tested_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CaDaySummary {
  date: string;
  entryCount: number;
  publications: string[];
  themes: string[];
  verifiedCount: number;
  needsReviewCount: number;
  consumedCount: number;
  readingCount: number;
  unreadCount: number;
  dominantStatus: "empty" | CaEntryStatus;
}

export interface CaTestFilter {
  dateFrom: string;
  dateTo: string;
  publications?: string[];
  themes?: string[];
  unverifiedOnly?: boolean;
  drillMode?:
    | "daily_mcq"
    | "passage_mixed"
    | "analytical_essay"
    | "blooms_drill";
  bloomLevels?: BloomLevel[];
  questionCount?: number;
}

export type ResearchApproachStatus =
  | "exploring"
  | "active"
  | "validated"
  | "parked"
  | "refuted";

export interface ResearchApproach {
  id: string;
  track_id: string;
  title: string;
  hypothesis: string;
  methodology_markdown: string;
  assumptions_json: string;
  findings_markdown: string;
  status: ResearchApproachStatus;
  order_index: number;
  created_at: string;
  updated_at: string;
}

export type VaultFileCategory =
  | "paper"
  | "dataset"
  | "code"
  | "notebook"
  | "media"
  | "document"
  | "other";

export interface TrackVaultFile {
  id: string;
  user_id: string;
  track_id: string;
  approach_id: string | null;
  file_name: string;
  file_path: string;
  file_category: VaultFileCategory;
  mime_type: string;
  size_bytes: number;
  summary_notes: string;
  tags_json: string;
  created_at: string;
}

export type WorkDeliverableStatus =
  | "planned"
  | "in_progress"
  | "blocked_by_theory"
  | "done";

export interface WorkDeliverable {
  id: string;
  track_id: string;
  title: string;
  description: string;
  required_subject_ids_json: string;
  status: WorkDeliverableStatus;
  due_date: string | null;
  order_index: number;
  updated_at: string;
}
