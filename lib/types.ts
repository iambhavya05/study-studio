export type DomainCategory =
  | "medical"
  | "legal"
  | "infra"
  | "grooming_fashion"
  | "motor_skills_sports"
  | "philosophical_stories"
  | "other";

export type SourceType =
  | "pdf"
  | "doc"
  | "image"
  | "youtube"
  | "website"
  | "web_import"
  | "manual";

export type ChunkStatus =
  | "unopened"
  | "in_progress"
  | "supposedly_consumed"
  | "needs_review"
  | "verified";

export type LanguageMode =
  | "english"
  | "hindi_devanagari"
  | "hindi_latin"
  | "hinglish";

export type NoteType = "manual" | "ai_generated" | "handwritten_image";

export type AnomalyStatus = "open" | "resolved";

export type VisualMode = "staged_diagram" | "storyboard_frames";

export interface VisualStage {
  step_index: number;
  stage_label?: string;
  text_segment: string;
  caption: string;
  diagram_kind?: "svg" | "mermaid";
  svg_or_mermaid_code: string;
  image_path: string | null;
}

export interface VisualExplanation {
  id: string;
  chunk_id: string;
  selected_text: string;
  mode: VisualMode;
  language_mode: LanguageMode;
  stages: VisualStage[];
  created_at: string;
}

export type BloomLevel =
  | "remember"
  | "understand"
  | "apply"
  | "analyze"
  | "evaluate"
  | "create";

export type EvaluationDifficulty = "easy" | "medium" | "hard";

export type EvaluationStatus =
  | "in_progress"
  | "completed"
  | "overtime_submitted";

export type QuestionType = "mcq" | "short_answer" | "long_case";

export interface Evaluation {
  id: string;
  subject_id: string;
  title: string;
  syllabus_chunk_ids: string[];
  bloom_levels: BloomLevel[];
  difficulty: EvaluationDifficulty;
  planned_duration_sec: number;
  actual_duration_sec: number;
  status: EvaluationStatus;
  mastery_score: number | null;
  time_value_score: number | null;
  overall_rating: number | null;
  ai_summary_markdown: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface EvaluationQuestion {
  id: string;
  evaluation_id: string;
  chunk_id: string;
  order_index: number;
  bloom_level: BloomLevel;
  question_type: QuestionType;
  prompt_markdown: string;
  options: string[] | null;
  user_answer_text: string;
  user_answer_image_path: string | null;
  time_spent_sec: number;
  ai_score: number | null;
  ai_feedback_markdown: string | null;
  ideal_answer_markdown: string | null;
  chunk_topic_title?: string;
  chunk_chapter_title?: string;
}

export interface BloomProfileStat {
  level: BloomLevel;
  label: string;
  question_count: number;
  average_score: number | null;
}

export type LiveSessionType = "study_live_chat" | "interview" | "simulation";

export type SimulationRole =
  | "legal_judge"
  | "legal_opposing_counsel"
  | "medical_attending"
  | "infra_reviewer"
  | "socratic_coach"
  | "general_interviewer";

export interface LiveSession {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  session_type: LiveSessionType;
  simulation_role: SimulationRole | null;
  syllabus_chunk_ids: string[];
  bloom_levels: BloomLevel[];
  difficulty: EvaluationDifficulty;
  language_mode: LanguageMode;
  planned_duration_sec: number;
  actual_duration_sec: number;
  mastery_score: number | null;
  clarity_score: number | null;
  time_value_score: number | null;
  overall_rating: number | null;
  ai_debrief_markdown: string | null;
  drive_file_id: string | null;
  drive_web_view_link: string | null;
  local_fallback_filename: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface LiveTurn {
  id: string;
  session_id: string;
  turn_index: number;
  speaker: "user" | "ai";
  transcript_text: string;
  timestamp_sec: number;
  created_at: string;
}

export interface SubjectDashboardData {
  counts: {
    total: number;
    unopened: number;
    in_progress: number;
    supposedly_consumed: number;
    needs_review: number;
    verified: number;
  };
  bloomProfile: BloomProfileStat[];
  evaluations: Evaluation[];
  liveSessions: LiveSession[];
  needsReviewChunks: Chunk[];
  openAnomaliesCount: number;
}

import type { AIProviderId } from "./ai/models";

export interface ProviderKeySummary {
  hasKey: boolean;
  maskedKey: string;
}

export interface AppSettings {
  aiProvider: AIProviderId;
  hasApiKey: boolean;
  maskedApiKey: string;
  aiModel: string;
  defaultLanguage: LanguageMode;
  localBaseUrl: string;
  providerKeys: Record<AIProviderId, ProviderKeySummary>;
  googleOauthClientId: string;
  driveConnectedEmail: string;
}

export interface Subject {
  id: string;
  title: string;
  objective: string;
  domain_category: DomainCategory;
  active_chunk_id: string | null;
  created_at: string;
  updated_at: string;
  total_chunks?: number;
  consumed_chunks?: number;
  needs_review_chunks?: number;
  verified_chunks?: number;
  open_anomalies?: number;
  latest_rating?: number | null;
}

export interface Source {
  id: string;
  subject_id: string;
  title: string;
  source_type: SourceType;
  original_ref: string;
  raw_text: string;
  created_at: string;
}

export interface Chunk {
  id: string;
  subject_id: string;
  source_id: string;
  material_id?: string | null;
  chapter_title: string;
  topic_title: string;
  order_index: number;
  content_markdown: string;
  status: ChunkStatus;
  scroll_progress: number;
  last_read_at: string | null;
  source_title?: string;
  source_type?: SourceType;
}

export interface Explanation {
  id: string;
  chunk_id: string;
  selected_text: string;
  language_mode: LanguageMode;
  explanation_markdown: string;
  created_at: string;
}

export interface DoubtMessage {
  id: string;
  chunk_id: string;
  role: "user" | "assistant";
  message_markdown: string;
  created_at: string;
}

export interface Anomaly {
  id: string;
  subject_id: string;
  chunk_id: string;
  quoted_text: string;
  user_note: string;
  status: AnomalyStatus;
  created_at: string;
  topic_title?: string;
  chapter_title?: string;
}

export interface Note {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  note_type: NoteType;
  content_markdown: string;
  image_path: string | null;
  created_at: string;
  updated_at: string;
  topic_title?: string;
  chapter_title?: string;
}

export interface SearchHit {
  entity_type: "chunk" | "note" | "explanation" | "anomaly" | "live_turn";
  entity_id: string;
  subject_id: string;
  chunk_id: string;
  subject_title: string;
  title: string;
  snippet: string;
  rank: number;
}
