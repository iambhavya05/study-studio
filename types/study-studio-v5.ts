import type {
  BloomLevel,
  ChunkStatus,
  SyllabusQuestionFormat,
} from "@/lib/types";

export type VideoWatchRange = [number, number];

export interface VideoWatchState {
  material_id: string;
  subject_id: string;
  video_id: string;
  video_url: string;
  duration_sec: number;
  last_position_sec: number;
  max_position_sec: number;
  watched_ranges: VideoWatchRange[];
  watched_seconds: number;
  watch_percent: number;
  completed: boolean;
  playback_rate: number;
  last_watched_at: string | null;
  updated_at: string;
}

export interface VideoBookmark {
  id: string;
  material_id: string;
  subject_id: string;
  chunk_id: string | null;
  timestamp_sec: number;
  label: string;
  note_markdown: string;
  created_at: string;
}

export interface MaterialProgressSummary {
  materialId: string;
  title: string;
  sourceType: string;
  isVideo: boolean;
  totalChunks: number;
  verifiedChunks: number;
  consumedChunks: number;
  inProgressChunks: number;
  needsReviewChunks: number;
  unopenedChunks: number;
  studyPercent: number;
  verifiedPercent: number;
  videoWatchedSec: number;
  videoDurationSec: number;
  videoWatchPercent: number;
  lastPositionSec: number;
}

export interface SubjectProgressSummary {
  totalChunks: number;
  verifiedChunks: number;
  consumedChunks: number;
  inProgressChunks: number;
  needsReviewChunks: number;
  unopenedChunks: number;
  studyPercent: number;
  verifiedPercent: number;
  supposedlyConsumedPercent: number;
  readingInProgressPercent: number;
  needsReviewPercent: number;
  unopenedPercent: number;
  videoCount: number;
  videoWatchedSec: number;
  videoTotalSec: number;
  videoWatchPercent: number;
  perMaterial: Record<string, MaterialProgressSummary>;
}

export type ObjectiveStatus =
  | "planned"
  | "in_progress"
  | "mastered"
  | "needs_revisit";

export type ObjectiveItemType = "chunk" | "material" | "video_segment";

export interface SubjectObjective {
  id: string;
  subject_id: string;
  parent_id: string | null;
  title: string;
  description: string;
  target_bloom_level: BloomLevel;
  order_index: number;
  status: ObjectiveStatus;
  target_date: string | null;
  weight_marks?: number | null;
  question_format?: SyllabusQuestionFormat | null;
  created_at: string;
  updated_at: string;
}

export interface ObjectiveItem {
  id: string;
  objective_id: string;
  item_type: ObjectiveItemType;
  chunk_id: string | null;
  material_id: string | null;
  start_sec: number | null;
  end_sec: number | null;
  order_index: number;
  created_at: string;
  chunk_topic_title?: string;
  chunk_chapter_title?: string;
  chunk_status?: ChunkStatus;
  material_title?: string;
  material_source_type?: string;
}

export interface ObjectiveWithMetrics extends SubjectObjective {
  items: ObjectiveItem[];
  totalItems: number;
  linkedChunkCount: number;
  verifiedChunkCount: number;
  needsReviewChunkCount: number;
  studyPercent: number;
  verifiedPercent: number;
  avgEvaluationScore: number | null;
  nextChunkId: string | null;
  nextMaterialId: string | null;
  nextVideoTimestampSec: number | null;
  childObjectiveCount?: number;
  completedChildCount?: number;
  isGroupParent?: boolean;
}

// ---------------- PHASE 5 RUN 2: MEDIA, AI STUDIO, NOTEBOOK SYNC ----------------

export type MediaOriginType =
  | "pdf_xobject"
  | "pdf_bbox_crop"
  | "web_image"
  | "youtube_frame"
  | "nano_banana_isolated"
  | "user_upload";

export interface MediaAsset {
  id: string;
  subject_id: string;
  material_id: string | null;
  chunk_id: string | null;
  origin_type: MediaOriginType;
  page_number: number | null;
  bbox_json: string | null;
  caption: string;
  alt_text: string;
  file_path: string;
  public_url?: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  source_url: string | null;
  parent_asset_id: string | null;
  is_isolated_transparent: boolean;
  created_at: string;
}

export type StudioArtifactType =
  | "mind_map"
  | "flashcards"
  | "infographic"
  | "comic"
  | "slide_deck"
  | "report"
  | "audio_overview"
  | "whiteboard"
  | "lecture_notes";

export interface StudioArtifact {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  artifact_type: StudioArtifactType;
  title: string;
  payload_json: string;
  order_index: number;
  is_pinned: boolean;
  created_at: string;
  updated_at: string;
}

export type AiContentEntityKind =
  | "studio_artifact"
  | "visual_explanation"
  | "explanation"
  | "note";

export interface ManagedAiContentItem {
  id: string;
  kind: AiContentEntityKind;
  subject_id: string;
  chunk_id: string | null;
  chunk_title: string | null;
  sub_type: string;
  title: string;
  preview_text: string;
  payload_json: string;
  order_index: number;
  is_pinned: boolean;
  created_at: string;
  updated_at: string;
}

export type NotebookSyncStatus =
  | "linked"
  | "syncing"
  | "error"
  | "disconnected";

export type NotebookSourceSyncStatus =
  | "pending"
  | "processing"
  | "ready"
  | "failed";

export type NotebookSourceEntityType = "material" | "note" | "studio_artifact";

export interface NotebookLink {
  id: string;
  subject_id: string;
  notebook_name: string;
  notebook_id: string;
  notebook_title: string;
  google_project_id: string;
  last_synced_at: string | null;
  sync_status: NotebookSyncStatus;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotebookSourceLink {
  id: string;
  subject_id: string;
  notebook_link_id: string;
  entity_type: NotebookSourceEntityType;
  entity_id: string;
  source_name: string;
  source_id: string;
  source_title: string;
  sync_status: NotebookSourceSyncStatus;
  last_error: string | null;
  last_synced_at: string;
}

export interface NotebookSyncSummary {
  link: NotebookLink | null;
  sources: NotebookSourceLink[];
  counts: {
    total: number;
    ready: number;
    processing: number;
    pending: number;
    failed: number;
  };
}

// ---------------- PHASE 5 RUN 3: AUTH, ATTENTION GAPS, TUTOR/SOLVER, BULK LINKS ----------------

export interface UserProfile {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  role: string;
  created_at: string;
  updated_at: string;
}

export interface ChunkDwellSegment {
  id: string;
  user_id: string;
  subject_id: string;
  chunk_id: string;
  block_index: number;
  block_hash: string;
  block_excerpt: string;
  dwell_ms: number;
  revisit_count: number;
  last_seen_at: string;
}

export interface KnowledgeGapSignals {
  dwell_ms: number;
  word_count: number;
  dwell_z_score: number;
  revisit_count: number;
  doubt_count: number;
  red_orange_highlight_count: number;
  evaluation_miss_count: number;
  tutor_mistake_count: number;
  reasons: string[];
}

export type KnowledgeGapStatus = "open" | "practicing" | "resolved";

export interface KnowledgeGap {
  id: string;
  user_id: string;
  subject_id: string;
  chunk_id: string | null;
  chunk_title?: string | null;
  block_index: number | null;
  concept_label: string;
  gap_score: number;
  signals_json: string;
  signals?: KnowledgeGapSignals;
  status: KnowledgeGapStatus;
  updated_at: string;
}

export type TutorMode =
  | "socratic_tutor"
  | "visual_solver"
  | "whiteboard"
  | "live_lecture";

export interface TutorTurn {
  id: string;
  role: "user" | "tutor";
  content_markdown: string;
  hint_level?: number;
  is_correct_attempt?: boolean | null;
  created_at: string;
}

export interface DiagnosedMistake {
  concept_label: string;
  misconception: string;
  step_reference: string;
  severity: "minor" | "moderate" | "critical";
  recorded_at: string;
}

export interface WhiteboardStep {
  step_number: number;
  title: string;
  expression_or_diagram: string;
  explanation: string;
}

export interface TutorSession {
  id: string;
  user_id: string;
  subject_id: string;
  chunk_id: string | null;
  mode: TutorMode;
  title: string;
  problem_image_asset_id: string | null;
  turns: TutorTurn[];
  diagnosed_mistakes: DiagnosedMistake[];
  whiteboard_steps: WhiteboardStep[];
  turns_json: string;
  diagnosed_mistakes_json: string;
  whiteboard_steps_json: string;
  created_at: string;
  updated_at: string;
}

export type BulkLinkSourceType = "webpage" | "youtube" | "pdf" | "other";

export type BulkLinkStatus =
  | "pending"
  | "classifying"
  | "ready_for_review"
  | "ingested"
  | "dismissed"
  | "failed";

export interface BulkLinkItem {
  id: string;
  user_id: string;
  url: string;
  normalized_url: string;
  fetched_title: string | null;
  fetched_description: string | null;
  source_type: BulkLinkSourceType;
  suggested_subject_id: string | null;
  suggested_objective_id: string | null;
  proposed_new_subject_title: string | null;
  confidence: number;
  reasoning: string;
  status: BulkLinkStatus;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}
