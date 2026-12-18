import type { CaStorageRef } from "@/lib/storage/types";

export const CA_BLOCK_TYPES = [
  "article",
  "editorial",
  "column",
  "interview",
  "feature",
  "explainer",
  "brief",
  "letter",
  "cartoon",
  "photo",
  "index",
  "in_brief",
  "ad",
  "notice",
  "tender",
  "classified",
  "weather",
  "quiz",
  "puzzle",
  "table",
  "unknown",
] as const;

export type CaBlockType = (typeof CA_BLOCK_TYPES)[number];

export type CaJobStatus =
  | "queued"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export type CaGateStatus =
  | "eligible"
  | "skipped_ad"
  | "skipped_promo"
  | "skipped_section"
  | "needs_layout";

export interface CaTextItem {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
}

export interface CaBoundingBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface CaPageGateEntry {
  pdf_page: number;
  width: number;
  height: number;
  aspect_ratio: number;
  word_count: number;
  median_body_font_size: number;
  printed_label: string | null;
  printed_page: number | string | null;
  section_header: string | null;
  top_headlines: string[];
  gate_status: CaGateStatus;
  gate_reason: string;
  needs_review: boolean;
}

export type CaPageExtract = CaPageGateEntry & {
  text_items: CaTextItem[];
};

export interface CaGateOptions {
  includeSportPages?: boolean;
  editionDate?: string;
  publicationName?: string;
  subjectId?: string;
  trackName?: string;
}

export interface CaJobStageTimings {
  gate_ms?: number;
  total_elapsed_ms?: number;
  started_at?: string | null;
  completed_at?: string | null;
  batch_index?: number;
  total_batches?: number;
  last_batch_ms?: number;
}

export type CaPrintedHeaderKind =
  | "j_label"
  | "arabic"
  | "roman"
  | "front_masthead"
  | "unparsed"
  | "missing";

export interface CaPrintedHeaderParseResult {
  printed_label: string | null;
  printed_page: number | string | null;
  kind: CaPrintedHeaderKind;
  needs_review: boolean;
}

export interface CaEpaperGateResult {
  pages: CaPageExtract[];
  pageMap: CaPageGateEntry[];
  gateMs: number;
}

export interface CaIngestionJob {
  id: string;
  user_id: string;
  subject_id: string | null;
  file_name: string | null;
  source_file_path: string | null;
  storage_ref?: CaStorageRef | null;
  status: CaJobStatus;
  current_stage: string;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  page_map: CaPageGateEntry[];
  options: CaGateOptions;
  stage_timings: CaJobStageTimings;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  page_map_json?: string;
  options_json?: string;
  stage_timings_json?: string;
  storage_ref_json?: string | null;
}

export interface CaClipping {
  id: string;
  user_id: string;
  job_id: string;
  pdf_page: number;
  printed_page: string | null;
  order_on_page: number;
  block_type: CaBlockType;
  bbox: CaBoundingBox | null;
  headline: string | null;
  raw_text: string | null;
  text_source: string | null;
  repair_log: unknown[];
  needs_review: boolean;
  importance_tier: string | null;
  importance_score: number | null;
  importance_source: "ai" | "user" | null;
  importance_reason: string | null;
  user_importance_override: string | null;
  created_at: string;
  updated_at: string;
  bbox_json?: string;
  repair_log_json?: string;
}
