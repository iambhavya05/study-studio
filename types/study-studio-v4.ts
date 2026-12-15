/**
 * Shared TypeScript contracts for Study Studio Phase 4.
 */

import type { VideoWatchState } from "./study-studio-v5";

/** Ingestion / material language mode (distinct from AI explanation LanguageMode in lib/types.ts). */
export type LanguageMode = "bilingual" | "english_only" | "hindi_only";

export type OcrFallbackMode = "off" | "tesseract_local" | "gemini_vision";

export type EncodingStatus =
  | "clean"
  | "legacy_converted"
  | "ocr_fallback"
  | "mixed_repaired";

/**
 * Normalized StudyMaterial model corresponding to the `study_materials` SQLite table.
 * Note: SQLite stores `is_active` as `INTEGER` (`0 | 1`); DB mappers should normalize
 * via `Boolean(row.is_active)`.
 */
export interface StudyMaterial {
  id: string;
  subject_id: string;
  title: string;
  source_type: string;
  file_name: string | null;
  source_ref?: string | null;
  video_progress?: VideoWatchState | null;
  chunk_count: number;
  is_active: boolean;
  language_mode: LanguageMode;
  encoding_status: EncodingStatus;
  created_at: string;
  updated_at: string;
}

/** Raw SQLite row shape for `study_materials` before boolean normalization. */
export interface StudyMaterialRow extends Omit<StudyMaterial, "is_active"> {
  is_active: number;
}

export type VisualizeMode = "auto" | "preset" | "custom";

export type VisualizePreset =
  | "auto_best_fit"
  | "storyboard_frames"
  | "step_flowchart"
  | "mind_map"
  | "comparison_table"
  | "timeline"
  | "real_world_analogy";

export type VibgyorColor =
  | "violet"
  | "indigo"
  | "blue"
  | "green"
  | "yellow"
  | "orange"
  | "red";

export interface VibgyorPaletteEntry {
  id: VibgyorColor;
  label: string;
  hex: string;
  borderHex: string;
  ringHex: string;
  /** Translucent fill tuned for readable contrast on light prose and Devanagari matras. */
  bgRgba: string;
  hoverBgRgba: string;
}

export const VIBGYOR_PALETTE: Record<VibgyorColor, VibgyorPaletteEntry> = {
  violet: {
    id: "violet",
    label: "Violet",
    hex: "#A855F7",
    borderHex: "#9333EA",
    ringHex: "#C084FC",
    bgRgba: "rgba(168, 85, 247, 0.16)",
    hoverBgRgba: "rgba(168, 85, 247, 0.26)",
  },
  indigo: {
    id: "indigo",
    label: "Indigo",
    hex: "#6366F1",
    borderHex: "#4F46E5",
    ringHex: "#818CF8",
    bgRgba: "rgba(99, 102, 241, 0.16)",
    hoverBgRgba: "rgba(99, 102, 241, 0.26)",
  },
  blue: {
    id: "blue",
    label: "Blue",
    hex: "#3B82F6",
    borderHex: "#2563EB",
    ringHex: "#60A5FA",
    bgRgba: "rgba(59, 130, 246, 0.16)",
    hoverBgRgba: "rgba(59, 130, 246, 0.26)",
  },
  green: {
    id: "green",
    label: "Green",
    hex: "#22C55E",
    borderHex: "#16A34A",
    ringHex: "#4ADE80",
    bgRgba: "rgba(34, 197, 94, 0.17)",
    hoverBgRgba: "rgba(34, 197, 94, 0.28)",
  },
  yellow: {
    id: "yellow",
    label: "Yellow",
    hex: "#EAB308",
    borderHex: "#CA8A04",
    ringHex: "#FACC15",
    bgRgba: "rgba(234, 179, 8, 0.24)",
    hoverBgRgba: "rgba(234, 179, 8, 0.36)",
  },
  orange: {
    id: "orange",
    label: "Orange",
    hex: "#F97316",
    borderHex: "#EA580C",
    ringHex: "#FB923C",
    bgRgba: "rgba(249, 115, 22, 0.18)",
    hoverBgRgba: "rgba(249, 115, 22, 0.28)",
  },
  red: {
    id: "red",
    label: "Red",
    hex: "#EF4444",
    borderHex: "#DC2626",
    ringHex: "#F87171",
    bgRgba: "rgba(239, 68, 68, 0.16)",
    hoverBgRgba: "rgba(239, 68, 68, 0.26)",
  },
};

export const VIBGYOR_PALETTE_LIST: readonly VibgyorPaletteEntry[] = [
  VIBGYOR_PALETTE.violet,
  VIBGYOR_PALETTE.indigo,
  VIBGYOR_PALETTE.blue,
  VIBGYOR_PALETTE.green,
  VIBGYOR_PALETTE.yellow,
  VIBGYOR_PALETTE.orange,
  VIBGYOR_PALETTE.red,
] as const;

export interface HighlightRecord {
  id: string;
  subject_id: string;
  chunk_id: string;
  color: VibgyorColor;
  exact_text: string;
  prefix_context: string | null;
  suffix_context: string | null;
  start_offset: number;
  end_offset: number;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface PdfProcessOptions {
  languageMode?: LanguageMode;
  ocrFallback?: OcrFallbackMode;
  title?: string;
  geminiOcrFn?: (
    pageImageBase64: string,
    mimeType: string,
    pageNumber: number
  ) => Promise<string>;
}

export interface PdfProcessChunk {
  chapterTitle: string;
  topicTitle: string;
  contentMarkdown: string;
  orderIndex: number;
}

export interface PdfProcessResult {
  chunks: PdfProcessChunk[];
  rawText: string;
  encodingStatus: EncodingStatus;
  detectedFonts: string[];
  mojibakePages: number[];
  ocrPages?: number[];
  totalPages: number;
}

export type ProcessPdfBufferFn = (
  buffer: Buffer | Uint8Array,
  options?: PdfProcessOptions
) => Promise<PdfProcessResult>;
