import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  getChunk,
  getProviderKeySettingName,
  getSetting,
  getSubject,
  listChunksBySubject,
  newId,
  nowIso,
  UPLOAD_DIR,
  VISUALS_DIR,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { filterActiveChunksForSubject } from "@/lib/materials/store";
import { AIProviderError, MissingApiKeyError } from "@/lib/ai/provider";
import {
  isValidAIProvider,
  normalizeDeprecatedGeminiModel,
  type AIProviderId,
} from "@/lib/ai/models";
import { DOMAIN_MAP } from "@/lib/domains";
import type {
  Chunk,
  DomainCategory,
  NoteType,
  VisualMode,
  VisualStage,
} from "@/lib/types";
import type {
  AiContentEntityKind,
  ManagedAiContentItem,
  StudioArtifact,
  StudioArtifactType,
} from "@/types/study-studio-v5";

export class StudioContentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudioContentValidationError";
  }
}

export class StudioContentNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudioContentNotFoundError";
  }
}

class OwnershipAbortError extends Error {}

export const STUDIO_ARTIFACT_TYPES: readonly StudioArtifactType[] = [
  "mind_map",
  "flashcards",
  "infographic",
  "comic",
  "slide_deck",
  "report",
  "audio_overview",
  "whiteboard",
  "lecture_notes",
] as const;

const STUDIO_ARTIFACT_TYPE_SET = new Set<string>(STUDIO_ARTIFACT_TYPES);

export const AI_CONTENT_ENTITY_KINDS: readonly AiContentEntityKind[] = [
  "studio_artifact",
  "visual_explanation",
  "explanation",
  "note",
] as const;

const AI_CONTENT_KIND_SET = new Set<string>(AI_CONTENT_ENTITY_KINDS);

export const STUDIO_ARTIFACT_LABELS: Record<StudioArtifactType, string> = {
  mind_map: "Mind Map",
  flashcards: "Flashcards",
  infographic: "Infographic",
  comic: "Comic",
  slide_deck: "Slide Deck",
  report: "Study Report",
  audio_overview: "Audio Overview",
  whiteboard: "Whiteboard",
  lecture_notes: "Lecture Notes",
};

const NOTE_TYPE_LABELS: Record<NoteType, string> = {
  manual: "Manual Note",
  ai_generated: "AI Study Note",
  handwritten_image: "Handwritten Note",
};

export function isValidStudioArtifactType(
  val: unknown
): val is StudioArtifactType {
  return typeof val === "string" && STUDIO_ARTIFACT_TYPE_SET.has(val);
}

export function isValidAiContentEntityKind(
  val: unknown
): val is AiContentEntityKind {
  return typeof val === "string" && AI_CONTENT_KIND_SET.has(val);
}

interface StudioArtifactRow {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  chunk_title?: string | null;
  artifact_type: StudioArtifactType;
  title: string;
  payload_json: string;
  order_index: number;
  is_pinned: number;
  created_at: string;
  updated_at: string;
}

interface VisualJoinedRow {
  id: string;
  subject_id: string;
  chunk_id: string;
  chunk_title: string | null;
  selected_text: string;
  mode: VisualMode;
  language_mode: string;
  stages_json: string;
  title: string | null;
  order_index: number;
  is_pinned: number;
  created_at: string;
}

interface ExplanationJoinedRow {
  id: string;
  subject_id: string;
  chunk_id: string;
  chunk_title: string | null;
  selected_text: string;
  language_mode: string;
  explanation_markdown: string;
  title: string | null;
  order_index: number;
  is_pinned: number;
  created_at: string;
}

interface NoteJoinedRow {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  chunk_title: string | null;
  note_type: NoteType;
  content_markdown: string;
  image_path: string | null;
  title: string | null;
  order_index: number;
  is_pinned: number;
  created_at: string;
  updated_at: string;
}

function truncateText(raw: string, maxLen: number): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function stripMarkdown(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractNoteDerivedTitle(row: NoteJoinedRow): string {
  const lines = (row.content_markdown || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const cleaned = stripMarkdown(rawLine);
    if (cleaned) {
      return truncateText(cleaned, 72);
    }
  }
  if (row.chunk_title?.trim()) {
    return `${NOTE_TYPE_LABELS[row.note_type] || "Note"} — ${truncateText(row.chunk_title, 48)}`;
  }
  return NOTE_TYPE_LABELS[row.note_type] || "Study Note";
}

function extractStudioArtifactPreview(
  artifactType: StudioArtifactType,
  payloadJson: string
): string {
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>;
    switch (artifactType) {
      case "flashcards": {
        const cards = Array.isArray(parsed.cards)
          ? (parsed.cards as { front?: string; back?: string }[])
          : [];
        if (cards.length === 0) return "Flashcards deck";
        const first = cards[0];
        return truncateText(
          `${cards.length} card${cards.length === 1 ? "" : "s"} — ${first.front || ""} ${first.back ? `(${first.back})` : ""}`,
          280
        );
      }
      case "mind_map": {
        const nodes = Array.isArray(parsed.nodes)
          ? (parsed.nodes as { label?: string }[])
          : [];
        const branches = Array.isArray(parsed.branches)
          ? (parsed.branches as { title?: string }[])
          : [];
        const names = [
          ...branches.map((b) => b.title).filter(Boolean),
          ...nodes.map((n) => n.label).filter(Boolean),
        ];
        return truncateText(
          names.length > 0
            ? `Mind map: ${names.slice(0, 6).join(" · ")}`
            : String(parsed.rootTitle || "Mind map"),
          280
        );
      }
      case "infographic": {
        const sections = Array.isArray(parsed.sections)
          ? (parsed.sections as { heading?: string; stat?: string; detail?: string }[])
          : [];
        const text = sections
          .map((s) => `${s.heading || ""}${s.stat ? ` (${s.stat})` : ""}: ${s.detail || ""}`)
          .join(" • ");
        return truncateText(text || String(parsed.headline || "Infographic"), 280);
      }
      case "comic": {
        const panels = Array.isArray(parsed.panels)
          ? (parsed.panels as { panelNumber?: number; scene?: string; dialogue?: string; caption?: string }[])
          : [];
        const text = panels
          .slice(0, 2)
          .map(
            (p, idx) =>
              `Panel ${p.panelNumber ?? idx + 1}: ${p.dialogue || p.caption || p.scene || ""}`
          )
          .join(" | ");
        return truncateText(text || "Study comic", 280);
      }
      case "slide_deck": {
        const slides = Array.isArray(parsed.slides)
          ? (parsed.slides as { title?: string; bullets?: string[] }[])
          : [];
        const titles = slides.map((s) => s.title).filter(Boolean);
        return truncateText(
          `${slides.length} slide${slides.length === 1 ? "" : "s"}${titles.length ? `: ${titles.slice(0, 4).join(" · ")}` : ""}`,
          280
        );
      }
      case "audio_overview": {
        const takeaways = Array.isArray(parsed.keyTakeaways)
          ? (parsed.keyTakeaways as string[])
          : [];
        const script = typeof parsed.hostsScriptMarkdown === "string"
          ? stripMarkdown(parsed.hostsScriptMarkdown)
          : "";
        return truncateText(
          script || takeaways.join(" · ") || String(parsed.title || "Audio overview"),
          280
        );
      }
      case "whiteboard": {
        const blocks = Array.isArray(parsed.blocks)
          ? (parsed.blocks as { step?: number; formulaOrDiagram?: string; explanation?: string }[])
          : [];
        const text = blocks
          .slice(0, 3)
          .map((b) => `${b.formulaOrDiagram || ""} — ${b.explanation || ""}`)
          .join(" | ");
        return truncateText(text || "Whiteboard steps", 280);
      }
      case "report":
      case "lecture_notes": {
        const md = typeof parsed.markdown === "string" ? stripMarkdown(parsed.markdown) : "";
        return truncateText(md || STUDIO_ARTIFACT_LABELS[artifactType], 280);
      }
    }
  } catch {
    return truncateText(stripMarkdown(payloadJson), 280);
  }
}

function mapStudioArtifactRow(row: StudioArtifactRow): StudioArtifact {
  return {
    id: row.id,
    subject_id: row.subject_id,
    chunk_id: row.chunk_id ?? null,
    artifact_type: row.artifact_type,
    title: row.title,
    payload_json: row.payload_json,
    order_index: Number(row.order_index ?? 0),
    is_pinned: Boolean(row.is_pinned),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapStudioArtifactToManaged(row: StudioArtifactRow): ManagedAiContentItem {
  const title =
    row.title?.trim() ||
    STUDIO_ARTIFACT_LABELS[row.artifact_type] ||
    "Studio Artifact";
  return {
    id: row.id,
    kind: "studio_artifact",
    subject_id: row.subject_id,
    chunk_id: row.chunk_id ?? null,
    chunk_title: row.chunk_title ?? null,
    sub_type: row.artifact_type,
    title,
    preview_text: extractStudioArtifactPreview(row.artifact_type, row.payload_json),
    payload_json: row.payload_json,
    order_index: Number(row.order_index ?? 0),
    is_pinned: Boolean(row.is_pinned),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapVisualToManaged(row: VisualJoinedRow): ManagedAiContentItem {
  let stages: VisualStage[] = [];
  try {
    const parsed = JSON.parse(row.stages_json);
    if (Array.isArray(parsed)) stages = parsed as VisualStage[];
  } catch {
    stages = [];
  }
  const derivedTitle =
    truncateText(row.selected_text || "", 72) ||
    truncateText(row.chunk_title || "", 72) ||
    (row.mode === "storyboard_frames" ? "Storyboard Visual" : "Staged Diagram");
  const title = row.title?.trim() || derivedTitle;
  const stageSnippet = stages
    .map((s) => s.caption || s.stage_label || s.text_segment)
    .filter(Boolean)
    .join(" · ");
  const previewText = truncateText(
    stageSnippet || row.selected_text || "Visual explanation",
    280
  );

  return {
    id: row.id,
    kind: "visual_explanation",
    subject_id: row.subject_id,
    chunk_id: row.chunk_id,
    chunk_title: row.chunk_title ?? null,
    sub_type: row.mode,
    title,
    preview_text: previewText,
    payload_json: JSON.stringify({
      selected_text: row.selected_text,
      mode: row.mode,
      language_mode: row.language_mode,
      stages,
    }),
    order_index: Number(row.order_index ?? 0),
    is_pinned: Boolean(row.is_pinned),
    created_at: row.created_at,
    updated_at: row.created_at,
  };
}

function mapExplanationToManaged(row: ExplanationJoinedRow): ManagedAiContentItem {
  const derivedTitle =
    truncateText(row.selected_text || "", 72) ||
    truncateText(row.chunk_title || "", 72) ||
    "Explanation";
  const title = row.title?.trim() || derivedTitle;
  const previewText = truncateText(
    stripMarkdown(row.explanation_markdown || "") || row.selected_text || "",
    280
  );

  return {
    id: row.id,
    kind: "explanation",
    subject_id: row.subject_id,
    chunk_id: row.chunk_id,
    chunk_title: row.chunk_title ?? null,
    sub_type: "explanation",
    title,
    preview_text: previewText,
    payload_json: JSON.stringify({
      selected_text: row.selected_text,
      language_mode: row.language_mode,
      explanation_markdown: row.explanation_markdown,
    }),
    order_index: Number(row.order_index ?? 0),
    is_pinned: Boolean(row.is_pinned),
    created_at: row.created_at,
    updated_at: row.created_at,
  };
}

function mapNoteToManaged(row: NoteJoinedRow): ManagedAiContentItem {
  const title = row.title?.trim() || extractNoteDerivedTitle(row);
  const cleanedBody = stripMarkdown(row.content_markdown || "");
  const previewText = truncateText(
    cleanedBody || (row.image_path ? "Handwritten note image" : "Empty note"),
    280
  );

  return {
    id: row.id,
    kind: "note",
    subject_id: row.subject_id,
    chunk_id: row.chunk_id ?? null,
    chunk_title: row.chunk_title ?? null,
    sub_type: row.note_type,
    title,
    preview_text: previewText,
    payload_json: JSON.stringify({
      note_type: row.note_type,
      content_markdown: row.content_markdown,
      image_path: row.image_path ?? null,
    }),
    order_index: Number(row.order_index ?? 0),
    is_pinned: Boolean(row.is_pinned),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function sortManagedAiContent(items: ManagedAiContentItem[]): ManagedAiContentItem[] {
  return [...items].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) {
      return a.is_pinned ? -1 : 1;
    }
    if (a.order_index !== b.order_index) {
      return a.order_index - b.order_index;
    }
    const updatedCmp = b.updated_at.localeCompare(a.updated_at);
    if (updatedCmp !== 0) return updatedCmp;
    const createdCmp = b.created_at.localeCompare(a.created_at);
    if (createdCmp !== 0) return createdCmp;
    return a.id.localeCompare(b.id);
  });
}

export async function listManagedAiContent(
  subjectId: string,
  opts?: {
    chunkId?: string | null;
    kind?: AiContentEntityKind | "all";
    pinnedOnly?: boolean;
  }
): Promise<ManagedAiContentItem[]> {
  const db = await getDbClient();
  const chunkId = opts?.chunkId?.trim() || null;
  const kindFilter = opts?.kind && opts.kind !== "all" ? opts.kind : null;
  const pinnedOnly = Boolean(opts?.pinnedOnly);

  const items: ManagedAiContentItem[] = [];

  if (!kindFilter || kindFilter === "studio_artifact") {
    const whereParts = ["sa.subject_id = ?"];
    const params: unknown[] = [subjectId];
    if (chunkId) {
      whereParts.push("sa.chunk_id = ?");
      params.push(chunkId);
    }
    if (pinnedOnly) {
      whereParts.push("sa.is_pinned = 1");
    }
    const rows = await db.query<StudioArtifactRow>(
      `SELECT sa.*, c.topic_title AS chunk_title
       FROM studio_artifacts sa
       LEFT JOIN chunks c ON c.id = sa.chunk_id
       WHERE ${whereParts.join(" AND ")}`,
      params
    );
    items.push(...rows.map(mapStudioArtifactToManaged));
  }

  if (!kindFilter || kindFilter === "visual_explanation") {
    const whereParts = ["c.subject_id = ?"];
    const params: unknown[] = [subjectId];
    if (chunkId) {
      whereParts.push("ve.chunk_id = ?");
      params.push(chunkId);
    }
    if (pinnedOnly) {
      whereParts.push("ve.is_pinned = 1");
    }
    const rows = await db.query<VisualJoinedRow>(
      `SELECT ve.*, c.subject_id AS subject_id, c.topic_title AS chunk_title
       FROM visual_explanations ve
       JOIN chunks c ON c.id = ve.chunk_id
       WHERE ${whereParts.join(" AND ")}`,
      params
    );
    items.push(...rows.map(mapVisualToManaged));
  }

  if (!kindFilter || kindFilter === "explanation") {
    const whereParts = ["c.subject_id = ?"];
    const params: unknown[] = [subjectId];
    if (chunkId) {
      whereParts.push("e.chunk_id = ?");
      params.push(chunkId);
    }
    if (pinnedOnly) {
      whereParts.push("e.is_pinned = 1");
    }
    const rows = await db.query<ExplanationJoinedRow>(
      `SELECT e.*, c.subject_id AS subject_id, c.topic_title AS chunk_title
       FROM explanations e
       JOIN chunks c ON c.id = e.chunk_id
       WHERE ${whereParts.join(" AND ")}`,
      params
    );
    items.push(...rows.map(mapExplanationToManaged));
  }

  if (!kindFilter || kindFilter === "note") {
    const whereParts = ["n.subject_id = ?"];
    const params: unknown[] = [subjectId];
    if (chunkId) {
      whereParts.push("n.chunk_id = ?");
      params.push(chunkId);
    }
    if (pinnedOnly) {
      whereParts.push("n.is_pinned = 1");
    }
    const rows = await db.query<NoteJoinedRow>(
      `SELECT n.*, c.topic_title AS chunk_title
       FROM notes n
       LEFT JOIN chunks c ON c.id = n.chunk_id
       WHERE ${whereParts.join(" AND ")}`,
      params
    );
    items.push(...rows.map(mapNoteToManaged));
  }

  return sortManagedAiContent(items);
}

export async function createStudioArtifact(input: {
  subjectId: string;
  chunkId?: string | null;
  artifactType: StudioArtifactType;
  title: string;
  payloadJson: string;
  isPinned?: boolean;
}): Promise<StudioArtifact> {
  if (!isValidStudioArtifactType(input.artifactType)) {
    throw new StudioContentValidationError(
      `Unsupported Studio artifact type: ${String(input.artifactType)}`
    );
  }
  const subject = await getSubject(input.subjectId);
  if (!subject) {
    throw new StudioContentNotFoundError("Subject not found.");
  }

  const chunkId = input.chunkId?.trim() || null;
  if (chunkId) {
    const chunk = await getChunk(chunkId);
    if (!chunk || chunk.subject_id !== input.subjectId) {
      throw new StudioContentValidationError(
        "chunkId does not belong to the specified subject."
      );
    }
  }

  const trimmedTitle = input.title.trim();
  if (!trimmedTitle) {
    throw new StudioContentValidationError("Artifact title is required.");
  }

  const normalizedPayloadJson = input.payloadJson;
  try {
    JSON.parse(normalizedPayloadJson);
  } catch {
    throw new StudioContentValidationError(
      "payloadJson must be valid JSON."
    );
  }

  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  const isPinned = input.isPinned ? 1 : 0;

  await db.execute(
    `INSERT INTO studio_artifacts (
      id, subject_id, chunk_id, artifact_type, title, payload_json, order_index, is_pinned, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [
      id,
      input.subjectId,
      chunkId,
      input.artifactType,
      trimmedTitle,
      normalizedPayloadJson,
      isPinned,
      ts,
      ts,
    ]
  );

  const row = (await db.queryOne<StudioArtifactRow>(
    "SELECT * FROM studio_artifacts WHERE id = ?",
    [id]
  ))!;
  return mapStudioArtifactRow(row);
}

async function resolveEntityKind(
  id: string
): Promise<AiContentEntityKind | null> {
  const db = await getDbClient();
  const tableMap: Array<{ kind: AiContentEntityKind; table: string }> = [
    { kind: "studio_artifact", table: "studio_artifacts" },
    { kind: "visual_explanation", table: "visual_explanations" },
    { kind: "explanation", table: "explanations" },
    { kind: "note", table: "notes" },
  ];
  for (const entry of tableMap) {
    const found = await db.queryOne(
      `SELECT 1 FROM ${entry.table} WHERE id = ? LIMIT 1`,
      [id]
    );
    if (found) return entry.kind;
  }
  return null;
}

export async function getManagedAiContentItem(
  id: string,
  kind?: AiContentEntityKind
): Promise<ManagedAiContentItem | null> {
  const resolvedKind = kind ?? (await resolveEntityKind(id));
  if (!resolvedKind) return null;
  const db = await getDbClient();

  switch (resolvedKind) {
    case "studio_artifact": {
      const row =
        (await db.queryOne<StudioArtifactRow>(
          `SELECT sa.*, c.topic_title AS chunk_title
           FROM studio_artifacts sa
           LEFT JOIN chunks c ON c.id = sa.chunk_id
           WHERE sa.id = ?`,
          [id]
        )) ?? undefined;
      return row ? mapStudioArtifactToManaged(row) : null;
    }
    case "visual_explanation": {
      const row =
        (await db.queryOne<VisualJoinedRow>(
          `SELECT ve.*, c.subject_id AS subject_id, c.topic_title AS chunk_title
           FROM visual_explanations ve
           JOIN chunks c ON c.id = ve.chunk_id
           WHERE ve.id = ?`,
          [id]
        )) ?? undefined;
      return row ? mapVisualToManaged(row) : null;
    }
    case "explanation": {
      const row =
        (await db.queryOne<ExplanationJoinedRow>(
          `SELECT e.*, c.subject_id AS subject_id, c.topic_title AS chunk_title
           FROM explanations e
           JOIN chunks c ON c.id = e.chunk_id
           WHERE e.id = ?`,
          [id]
        )) ?? undefined;
      return row ? mapExplanationToManaged(row) : null;
    }
    case "note": {
      const row =
        (await db.queryOne<NoteJoinedRow>(
          `SELECT n.*, c.topic_title AS chunk_title
           FROM notes n
           LEFT JOIN chunks c ON c.id = n.chunk_id
           WHERE n.id = ?`,
          [id]
        )) ?? undefined;
      return row ? mapNoteToManaged(row) : null;
    }
  }
}

export async function updateAiContentItem(input: {
  id: string;
  kind?: AiContentEntityKind;
  title?: string;
  is_pinned?: boolean;
  payload_json?: string;
  content_markdown?: string;
}): Promise<ManagedAiContentItem | null> {
  if (input.kind !== undefined && !isValidAiContentEntityKind(input.kind)) {
    throw new StudioContentValidationError(
      `Invalid AI content kind: ${String(input.kind)}`
    );
  }

  const kind = input.kind ?? (await resolveEntityKind(input.id));
  if (!kind) return null;

  if (input.title !== undefined && !input.title.trim()) {
    throw new StudioContentValidationError("Title cannot be empty.");
  }

  const db = await getDbClient();
  const ts = nowIso();

  switch (kind) {
    case "studio_artifact": {
      const existing =
        (await db.queryOne<StudioArtifactRow>(
          "SELECT * FROM studio_artifacts WHERE id = ?",
          [input.id]
        )) ?? undefined;
      if (!existing) return null;

      const nextTitle =
        input.title !== undefined ? input.title.trim() : existing.title;
      const nextPinned =
        input.is_pinned !== undefined
          ? input.is_pinned
            ? 1
            : 0
          : existing.is_pinned;

      let nextPayloadJson = existing.payload_json;
      if (input.payload_json !== undefined) {
        try {
          JSON.parse(input.payload_json);
        } catch {
          throw new StudioContentValidationError(
            "payload_json must be valid JSON."
          );
        }
        nextPayloadJson = input.payload_json;
      } else if (input.content_markdown !== undefined) {
        let baseObj: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(existing.payload_json);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            baseObj = parsed as Record<string, unknown>;
          }
        } catch {
          baseObj = {};
        }
        nextPayloadJson = JSON.stringify({
          ...baseObj,
          markdown: input.content_markdown,
        });
      }

      await db.execute(
        `UPDATE studio_artifacts
         SET title = ?, is_pinned = ?, payload_json = ?, updated_at = ?
         WHERE id = ?`,
        [nextTitle, nextPinned, nextPayloadJson, ts, input.id]
      );
      return getManagedAiContentItem(input.id, "studio_artifact");
    }

    case "visual_explanation": {
      const existing =
        (await db.queryOne<VisualJoinedRow>(
          "SELECT * FROM visual_explanations WHERE id = ?",
          [input.id]
        )) ?? undefined;
      if (!existing) return null;

      const nextTitle =
        input.title !== undefined ? input.title.trim() : existing.title;
      const nextPinned =
        input.is_pinned !== undefined
          ? input.is_pinned
            ? 1
            : 0
          : existing.is_pinned;

      let nextStagesJson = existing.stages_json;
      let nextSelectedText = existing.selected_text;
      if (input.payload_json !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(input.payload_json);
        } catch {
          throw new StudioContentValidationError(
            "payload_json must be valid JSON."
          );
        }
        if (Array.isArray(parsed)) {
          nextStagesJson = JSON.stringify(parsed);
        } else if (parsed && typeof parsed === "object") {
          const obj = parsed as Record<string, unknown>;
          if (Array.isArray(obj.stages)) {
            nextStagesJson = JSON.stringify(obj.stages);
          }
          if (typeof obj.selected_text === "string" && obj.selected_text.trim()) {
            nextSelectedText = obj.selected_text;
          }
        }
      }

      await db.execute(
        `UPDATE visual_explanations
         SET title = ?, is_pinned = ?, stages_json = ?, selected_text = ?
         WHERE id = ?`,
        [nextTitle, nextPinned, nextStagesJson, nextSelectedText, input.id]
      );
      return getManagedAiContentItem(input.id, "visual_explanation");
    }

    case "explanation": {
      const existing =
        (await db.queryOne<ExplanationJoinedRow>(
          `SELECT e.*, c.subject_id AS subject_id
           FROM explanations e
           JOIN chunks c ON c.id = e.chunk_id
           WHERE e.id = ?`,
          [input.id]
        )) ?? undefined;
      if (!existing) return null;

      const nextTitle =
        input.title !== undefined ? input.title.trim() : existing.title;
      const nextPinned =
        input.is_pinned !== undefined
          ? input.is_pinned
            ? 1
            : 0
          : existing.is_pinned;

      let nextMarkdown = existing.explanation_markdown;
      let nextSelected = existing.selected_text;
      if (input.content_markdown !== undefined) {
        nextMarkdown = input.content_markdown;
      } else if (input.payload_json !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(input.payload_json);
        } catch {
          throw new StudioContentValidationError(
            "payload_json must be valid JSON."
          );
        }
        if (parsed && typeof parsed === "object") {
          const obj = parsed as Record<string, unknown>;
          if (typeof obj.explanation_markdown === "string") {
            nextMarkdown = obj.explanation_markdown;
          }
          if (typeof obj.selected_text === "string") {
            nextSelected = obj.selected_text;
          }
        }
      }

      await db.execute(
        `UPDATE explanations
         SET title = ?, is_pinned = ?, explanation_markdown = ?, selected_text = ?
         WHERE id = ?`,
        [nextTitle, nextPinned, nextMarkdown, nextSelected, input.id]
      );
      return getManagedAiContentItem(input.id, "explanation");
    }

    case "note": {
      const existing =
        (await db.queryOne<NoteJoinedRow>("SELECT * FROM notes WHERE id = ?", [
          input.id,
        ])) ?? undefined;
      if (!existing) return null;

      const nextTitle =
        input.title !== undefined ? input.title.trim() : existing.title;
      const nextPinned =
        input.is_pinned !== undefined
          ? input.is_pinned
            ? 1
            : 0
          : existing.is_pinned;

      let nextMarkdown = existing.content_markdown;
      if (input.content_markdown !== undefined) {
        nextMarkdown = input.content_markdown;
      } else if (input.payload_json !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(input.payload_json);
        } catch {
          throw new StudioContentValidationError(
            "payload_json must be valid JSON."
          );
        }
        if (
          parsed &&
          typeof parsed === "object" &&
          typeof (parsed as Record<string, unknown>).content_markdown === "string"
        ) {
          nextMarkdown = (parsed as Record<string, unknown>)
            .content_markdown as string;
        }
      }

      await db.transaction(async (tx) => {
        await tx.execute(
          `UPDATE notes
           SET title = ?, is_pinned = ?, content_markdown = ?, updated_at = ?
           WHERE id = ?`,
          [nextTitle, nextPinned, nextMarkdown, ts, input.id]
        );

        if (input.content_markdown !== undefined || input.title !== undefined) {
          const searchTitle =
            nextTitle?.trim() || `Note (${existing.note_type})`;
          await tx.execute(
            "DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = ?",
            [input.id]
          );
          await tx.execute(
            `INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
             VALUES ('note', ?, ?, ?, ?, ?)`,
            [
              input.id,
              existing.subject_id,
              existing.chunk_id ?? "",
              searchTitle,
              nextMarkdown,
            ]
          );
        }
      });

      return getManagedAiContentItem(input.id, "note");
    }
  }
}

export async function reorderAiContentItems(
  subjectId: string,
  orderedItems: Array<{ id: string; kind: AiContentEntityKind; order_index: number }>
): Promise<boolean> {
  if (!subjectId.trim()) return false;
  if (orderedItems.length === 0) return true;

  for (const item of orderedItems) {
    if (
      !item ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      !isValidAiContentEntityKind(item.kind) ||
      typeof item.order_index !== "number" ||
      !Number.isFinite(item.order_index)
    ) {
      throw new StudioContentValidationError(
        "Each reorder item must include valid id, kind, and numeric order_index."
      );
    }
  }

  const db = await getDbClient();

  try {
    await db.transaction(async (tx) => {
      for (const item of orderedItems) {
        const idx = Math.trunc(item.order_index);
        let res: { changes: number };
        switch (item.kind) {
          case "studio_artifact":
            res = await tx.execute(
              "UPDATE studio_artifacts SET order_index = ? WHERE id = ? AND subject_id = ?",
              [idx, item.id, subjectId]
            );
            break;
          case "visual_explanation":
            res = await tx.execute(
              `UPDATE visual_explanations
               SET order_index = ?
               WHERE id = ? AND chunk_id IN (SELECT id FROM chunks WHERE subject_id = ?)`,
              [idx, item.id, subjectId]
            );
            break;
          case "explanation":
            res = await tx.execute(
              `UPDATE explanations
               SET order_index = ?
               WHERE id = ? AND chunk_id IN (SELECT id FROM chunks WHERE subject_id = ?)`,
              [idx, item.id, subjectId]
            );
            break;
          case "note":
            res = await tx.execute(
              "UPDATE notes SET order_index = ? WHERE id = ? AND subject_id = ?",
              [idx, item.id, subjectId]
            );
            break;
        }
        if (res.changes === 0) {
          throw new OwnershipAbortError();
        }
      }
    });
    return true;
  } catch (err) {
    if (err instanceof OwnershipAbortError) {
      return false;
    }
    throw err;
  }
}

function safeUnlinkInsideRoot(rootDir: string, relativePath: string | null | undefined) {
  if (!relativePath || !relativePath.trim()) return;
  const root = path.resolve(rootDir);
  const abs = path.resolve(root, relativePath);
  if (abs.startsWith(root + path.sep) && fs.existsSync(abs)) {
    try {
      fs.unlinkSync(abs);
    } catch {
      // Ignore individual cleanup failure
    }
  }
}

export async function deleteAiContentItem(input: {
  id: string;
  kind?: AiContentEntityKind;
}): Promise<boolean> {
  if (input.kind !== undefined && !isValidAiContentEntityKind(input.kind)) {
    throw new StudioContentValidationError(
      `Invalid AI content kind: ${String(input.kind)}`
    );
  }

  const kind = input.kind ?? (await resolveEntityKind(input.id));
  if (!kind) return false;

  const db = await getDbClient();

  let visualImagePaths: string[] = [];
  let noteImagePath: string | null = null;

  if (kind === "visual_explanation") {
    const row =
      (await db.queryOne<{ stages_json: string }>(
        "SELECT stages_json FROM visual_explanations WHERE id = ?",
        [input.id]
      )) ?? undefined;
    if (!row) return false;
    try {
      const parsed = JSON.parse(row.stages_json) as Array<{ image_path?: string | null }>;
      if (Array.isArray(parsed)) {
        visualImagePaths = parsed
          .map((s) => s?.image_path)
          .filter((p): p is string => typeof p === "string" && p.trim().length > 0);
      }
    } catch {
      visualImagePaths = [];
    }
  } else if (kind === "note") {
    const row =
      (await db.queryOne<{ image_path: string | null }>(
        "SELECT image_path FROM notes WHERE id = ?",
        [input.id]
      )) ?? undefined;
    if (!row) return false;
    noteImagePath = row.image_path;
  }

  const deleted = await db.transaction(async (tx) => {
    let changes = 0;
    switch (kind) {
      case "studio_artifact":
        changes = (
          await tx.execute("DELETE FROM studio_artifacts WHERE id = ?", [
            input.id,
          ])
        ).changes;
        if (changes > 0) {
          await tx.execute(
            "DELETE FROM notebook_source_links WHERE entity_type = 'studio_artifact' AND entity_id = ?",
            [input.id]
          );
        }
        break;
      case "visual_explanation":
        changes = (
          await tx.execute("DELETE FROM visual_explanations WHERE id = ?", [
            input.id,
          ])
        ).changes;
        break;
      case "explanation":
        changes = (
          await tx.execute("DELETE FROM explanations WHERE id = ?", [input.id])
        ).changes;
        if (changes > 0) {
          await tx.execute(
            "DELETE FROM search_index WHERE entity_type = 'explanation' AND entity_id = ?",
            [input.id]
          );
        }
        break;
      case "note":
        changes = (
          await tx.execute("DELETE FROM notes WHERE id = ?", [input.id])
        ).changes;
        if (changes > 0) {
          await tx.execute(
            "DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = ?",
            [input.id]
          );
          await tx.execute(
            "DELETE FROM notebook_source_links WHERE entity_type = 'note' AND entity_id = ?",
            [input.id]
          );
        }
        break;
    }
    return changes > 0;
  });

  if (deleted) {
    for (const imgPath of visualImagePaths) {
      safeUnlinkInsideRoot(VISUALS_DIR, imgPath);
    }
    if (noteImagePath) {
      safeUnlinkInsideRoot(UPLOAD_DIR, noteImagePath);
    }
  }

  return deleted;
}

// ---------------- AI STUDIO ARTIFACT GENERATION ----------------

interface ActiveAIConfig {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
}

async function getActiveAIConfig(): Promise<ActiveAIConfig> {
  const rawProv = (await getSetting("ai_provider")) || "gemini";
  const provider: AIProviderId = isValidAIProvider(rawProv)
    ? rawProv
    : "gemini";
  const keySettingName = getProviderKeySettingName(provider);
  const apiKey = ((await getSetting(keySettingName)) || "").trim();
  const rawModel = ((await getSetting("ai_model")) || "gemini-helium").trim();
  const model =
    provider === "gemini"
      ? normalizeDeprecatedGeminiModel(rawModel)
      : rawModel;
  const baseUrl = (
    (await getSetting("local_base_url")) || "http://localhost:11434/v1"
  ).trim();

  if (provider === "openai_compatible") {
    if (!baseUrl) {
      throw new MissingApiKeyError(
        "No Local / Custom endpoint URL is configured. Open Settings to enter your Base URL (e.g., http://localhost:11434/v1)."
      );
    }
  } else if (!apiKey) {
    const label =
      provider === "openai"
        ? "OpenAI"
        : provider === "anthropic"
          ? "Anthropic Claude"
          : "Gemini";
    throw new MissingApiKeyError(
      `No ${label} API key is configured. Open Settings to add your ${label} key.`
    );
  }

  return { provider, apiKey, model, baseUrl };
}

function escapeControlCharsInJsonStrings(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else {
        const code = ch.charCodeAt(0);
        if (code < 0x20) {
          if (ch === "\n") out += "\\n";
          else if (ch === "\r") out += "\\r";
          else if (ch === "\t") out += "\\t";
          else out += `\\u${code.toString(16).padStart(4, "0")}`;
        } else {
          out += ch;
        }
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

function tryParseJsonCandidate<T>(candidate: string): T | null {
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    try {
      return JSON.parse(escapeControlCharsInJsonStrings(trimmed)) as T;
    } catch {
      return null;
    }
  }
}

function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const direct = tryParseJsonCandidate<T>(trimmed);
  if (direct !== null) return direct;

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const parsedFence = tryParseJsonCandidate<T>(match[1]);
    if (parsedFence !== null) return parsedFence;
  }

  for (let start = 0; start < trimmed.length; start++) {
    const open = trimmed[start];
    if (open !== "{" && open !== "[") continue;
    const stack: string[] = [open === "{" ? "}" : "]"];
    let inString = false;
    let escaped = false;
    for (let i = start + 1; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        stack.push("}");
      } else if (ch === "[") {
        stack.push("]");
      } else if (ch === "}" || ch === "]") {
        if (stack[stack.length - 1] === ch) {
          stack.pop();
          if (stack.length === 0) {
            const parsedSlice = tryParseJsonCandidate<T>(
              trimmed.slice(start, i + 1)
            );
            if (parsedSlice !== null) return parsedSlice;
            break;
          }
        } else {
          break;
        }
      }
    }
  }

  return null;
}

const BLOCKED_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
]);

async function runStudioCompletion(params: {
  systemInstruction: string;
  userPrompt: string;
  geminiSchema?: Record<string, unknown>;
  jsonDescription?: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<string> {
  const cfg = await getActiveAIConfig();
  const maxTokens = params.maxTokens ?? 4096;
  const temperature = params.temperature ?? 0.35;

  if (cfg.provider === "gemini") {
    const ai = new GoogleGenAI({ apiKey: cfg.apiKey });
    const res = await ai.models.generateContent({
      model: normalizeDeprecatedGeminiModel(cfg.model),
      contents: [{ role: "user", parts: [{ text: params.userPrompt }] }],
      config: {
        systemInstruction: params.systemInstruction,
        temperature,
        maxOutputTokens: Math.max(maxTokens, 1024),
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        ...(params.geminiSchema
          ? {
              responseMimeType: "application/json",
              responseSchema: params.geminiSchema,
            }
          : {}),
      },
    });

    const blockReason = res.promptFeedback?.blockReason;
    if (blockReason) {
      throw new AIProviderError(`Gemini blocked the request (${blockReason}).`);
    }
    const candidate = res.candidates?.[0];
    const finishReason = candidate?.finishReason;
    if (finishReason && BLOCKED_FINISH_REASONS.has(finishReason)) {
      throw new AIProviderError(
        `Gemini blocked response generation (${finishReason}).`
      );
    }
    const parts = candidate?.content?.parts;
    let visible = "";
    if (Array.isArray(parts) && parts.length > 0) {
      visible = parts
        .filter(
          (p) =>
            p &&
            p.thought !== true &&
            typeof (p as { text?: unknown }).text === "string"
        )
        .map((p) => (p as { text: string }).text)
        .join("")
        .trim();
    }
    if (!visible) {
      try {
        visible = (res.text || "").trim();
      } catch {
        visible = "";
      }
    }
    if (!visible) {
      throw new AIProviderError(
        finishReason === "MAX_TOKENS"
          ? "Gemini exhausted its output token budget before returning a response. Please retry."
          : "Gemini returned an empty response."
      );
    }
    return visible;
  }

  if (cfg.provider === "anthropic") {
    const sysText = params.jsonDescription
      ? `${params.systemInstruction}\n\nIMPORTANT: Return ONLY valid JSON matching this schema (no markdown code fences):\n${params.jsonDescription}`
      : params.systemInstruction;

    let res: Response;
    try {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": cfg.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: maxTokens,
          system: sysText,
          temperature,
          messages: [{ role: "user", content: [{ type: "text", text: params.userPrompt }] }],
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError")
      ) {
        throw new AIProviderError("Anthropic request timed out after 60 seconds.");
      }
      throw err;
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new AIProviderError(
        `Anthropic returned HTTP ${res.status}: ${errText.slice(0, 300)}`
      );
    }
    const data = (await res.json()) as {
      content?: { type: string; text?: string }[];
    };
    return (data.content || [])
      .filter((b) => b.type === "text" && b.text)
      .map((b) => b.text!)
      .join("\n")
      .trim();
  }

  const baseUrl =
    cfg.provider === "openai"
      ? "https://api.openai.com/v1"
      : cfg.baseUrl.replace(/\/+$/, "");
  const sysText = params.jsonDescription
    ? `${params.systemInstruction}\n\nIMPORTANT: Respond with ONLY valid JSON matching this schema (no markdown fences or extra commentary):\n${params.jsonDescription}`
    : params.systemInstruction;

  const isReasoningModel = /^o[134]/i.test(cfg.model);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const doPost = async (withJsonFormat: boolean) => {
    try {
      return await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cfg.model,
          messages: [
            { role: "system", content: sysText },
            { role: "user", content: params.userPrompt },
          ],
          ...(!isReasoningModel ? { temperature } : {}),
          ...(isReasoningModel
            ? { max_completion_tokens: Math.max(maxTokens, 4096) }
            : { max_tokens: maxTokens }),
          ...(withJsonFormat && params.jsonDescription
            ? { response_format: { type: "json_object" } }
            : {}),
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError")
      ) {
        throw new AIProviderError("AI provider request timed out after 60 seconds.");
      }
      throw err;
    }
  };

  let res = await doPost(Boolean(params.jsonDescription));
  if (!res.ok && res.status === 400 && params.jsonDescription) {
    res = await doPost(false);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new AIProviderError(
      `Provider returned HTTP ${res.status}: ${errText.slice(0, 300)}`
    );
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null } }[];
  };
  return (data.choices?.[0]?.message?.content || "").trim();
}

function buildGroundingContext(
  subject: { title: string; objective: string; domain_category: DomainCategory },
  chunk: Chunk | null,
  activeChunks: Chunk[]
): { scopeLabel: string; sourceMaterialText: string } {
  if (chunk) {
    return {
      scopeLabel: `Topic: ${chunk.chapter_title} — ${chunk.topic_title}`,
      sourceMaterialText: `## ${chunk.chapter_title} — ${chunk.topic_title}\n\n${chunk.content_markdown.slice(0, 24000)}`,
    };
  }

  const prioritized = [...activeChunks].sort((a, b) => {
    const score = (status: Chunk["status"]) =>
      status === "in_progress"
        ? 0
        : status === "needs_review"
          ? 1
          : status === "supposedly_consumed"
            ? 2
            : 3;
    const diff = score(a.status) - score(b.status);
    return diff !== 0 ? diff : a.order_index - b.order_index;
  });

  const sections: string[] = [];
  let totalChars = 0;
  for (const ch of prioritized.slice(0, 12)) {
    const block = `### ${ch.chapter_title} — ${ch.topic_title}\n${ch.content_markdown.slice(0, 3200)}`;
    if (totalChars + block.length > 26000 && sections.length > 0) break;
    sections.push(block);
    totalChars += block.length;
  }

  return {
    scopeLabel: `Subject Overview: ${subject.title}`,
    sourceMaterialText:
      sections.length > 0
        ? sections.join("\n\n---\n\n")
        : `No chunk text uploaded yet. Ground on subject title "${subject.title}" and objective "${subject.objective}".`,
  };
}

interface ArtifactPromptSpec {
  taskInstruction: string;
  geminiSchema?: Record<string, unknown>;
  jsonDescription?: string;
  maxTokens?: number;
}

const ARTIFACT_PROMPT_SPECS: Record<StudioArtifactType, ArtifactPromptSpec> = {
  mind_map: {
    taskInstruction:
      "Create a clear, hierarchical Mind Map organizing core concepts, causal links, and sub-details. Provide both `branches` (grouped hierarchical branches) and `nodes` (flat parent-linked node list).",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        rootTitle: { type: Type.STRING },
        nodes: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              label: { type: Type.STRING },
              summary: { type: Type.STRING },
              parentId: { type: Type.STRING },
            },
            required: ["id", "label"],
          },
        },
        branches: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              summary: { type: Type.STRING },
              children: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    detail: { type: Type.STRING },
                  },
                  required: ["label"],
                },
              },
            },
            required: ["title", "summary", "children"],
          },
        },
      },
      required: ["title", "rootTitle", "nodes", "branches"],
    },
    jsonDescription:
      '{ "title": "string", "rootTitle": "string", "nodes": [{ "id": "string", "label": "string", "summary": "string", "parentId": "string|null" }], "branches": [{ "title": "string", "summary": "string", "children": [{ "label": "string", "detail": "string" }] }] }',
  },
  flashcards: {
    taskInstruction:
      "Generate 8 to 14 high-yield active-recall flashcards testing mechanisms, distinctions, edge cases, and key terms. Include a helpful short `hint` for each card.",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        cards: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              front: { type: Type.STRING },
              back: { type: Type.STRING },
              hint: { type: Type.STRING },
            },
            required: ["front", "back", "hint"],
          },
        },
      },
      required: ["title", "cards"],
    },
    jsonDescription:
      '{ "title": "string", "cards": [{ "front": "string", "back": "string", "hint": "string" }] }',
  },
  infographic: {
    taskInstruction:
      "Create a structured visual Infographic breakdown with 4 to 6 scannable sections. Each section must have a concise `heading`, a punchy `stat` (key number, rule, or shorthand label), and a crisp `detail` explanation.",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        headline: { type: Type.STRING },
        subtitle: { type: Type.STRING },
        sections: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              heading: { type: Type.STRING },
              stat: { type: Type.STRING },
              detail: { type: Type.STRING },
            },
            required: ["heading", "stat", "detail"],
          },
        },
      },
      required: ["title", "headline", "sections"],
    },
    jsonDescription:
      '{ "title": "string", "headline": "string", "subtitle": "string", "sections": [{ "heading": "string", "stat": "string", "detail": "string" }] }',
  },
  comic: {
    taskInstruction:
      "Create a 4 to 6 panel educational Comic Strip teaching the core concept through a vivid, memorable narrative or scenario. Each panel has `panelNumber`, `scene` (visual framing), `caption`, and `dialogue`.",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        panels: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              panelNumber: { type: Type.INTEGER },
              scene: { type: Type.STRING },
              caption: { type: Type.STRING },
              dialogue: { type: Type.STRING },
            },
            required: ["panelNumber", "scene", "caption", "dialogue"],
          },
        },
      },
      required: ["title", "panels"],
    },
    jsonDescription:
      '{ "title": "string", "panels": [{ "panelNumber": 1, "scene": "string", "caption": "string", "dialogue": "string" }] }',
  },
  slide_deck: {
    taskInstruction:
      "Design a concise 5 to 8 slide study Slide Deck. Each slide must include `title`, 3-5 crisp `bullets`, and practical `speakerNotes` explaining nuances or examples.",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        slides: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
              speakerNotes: { type: Type.STRING },
            },
            required: ["title", "bullets", "speakerNotes"],
          },
        },
      },
      required: ["title", "slides"],
    },
    jsonDescription:
      '{ "title": "string", "slides": [{ "title": "string", "bullets": ["string"], "speakerNotes": "string" }] }',
  },
  report: {
    taskInstruction:
      "Write a rigorous, well-structured Study Report in clean Markdown with executive overview, core mechanisms/rules, edge cases/exceptions, comparison table if helpful, and synthesis questions.",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        markdown: { type: Type.STRING },
      },
      required: ["title", "markdown"],
    },
    jsonDescription: '{ "title": "string", "markdown": "string (Markdown)" }',
    maxTokens: 6144,
  },
  audio_overview: {
    taskInstruction:
      "Write an engaging two-host Audio Overview study podcast script (`hostsScriptMarkdown` using **Host A:** and **Host B:** dialogue turns) plus a concise list of `keyTakeaways`.",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        hostsScriptMarkdown: { type: Type.STRING },
        keyTakeaways: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ["title", "hostsScriptMarkdown", "keyTakeaways"],
    },
    jsonDescription:
      '{ "title": "string", "hostsScriptMarkdown": "string (Markdown dialogue)", "keyTakeaways": ["string"] }',
    maxTokens: 6144,
  },
  whiteboard: {
    taskInstruction:
      "Create a step-by-step Whiteboard Walkthrough with 4 to 7 sequential blocks. Each block pairs a `step` number, a crisp ASCII/symbolic `formulaOrDiagram`, and a clear `explanation`.",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        blocks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              step: { type: Type.INTEGER },
              formulaOrDiagram: { type: Type.STRING },
              explanation: { type: Type.STRING },
            },
            required: ["step", "formulaOrDiagram", "explanation"],
          },
        },
      },
      required: ["title", "blocks"],
    },
    jsonDescription:
      '{ "title": "string", "blocks": [{ "step": 1, "formulaOrDiagram": "string", "explanation": "string" }] }',
  },
  lecture_notes: {
    taskInstruction:
      "Produce clean, high-signal Lecture Notes in structured Markdown covering key definitions, intuition, detailed breakdown, common pitfalls, and quick summary bullets.",
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        markdown: { type: Type.STRING },
      },
      required: ["title", "markdown"],
    },
    jsonDescription: '{ "title": "string", "markdown": "string (Markdown)" }',
    maxTokens: 6144,
  },
};

function normalizeGeneratedPayload(
  artifactType: StudioArtifactType,
  raw: string,
  fallbackTitle: string
): { title: string; payload: Record<string, unknown> } {
  const parsed = parseJsonSafe<Record<string, unknown>>(raw);

  if (!parsed) {
    if (
      (artifactType === "report" || artifactType === "lecture_notes") &&
      raw.trim().length > 0
    ) {
      return {
        title: fallbackTitle,
        payload: { markdown: raw.trim() },
      };
    }
    throw new AIProviderError(
      `AI returned invalid output while generating ${STUDIO_ARTIFACT_LABELS[artifactType]}.`
    );
  }

  const parsedTitle =
    typeof parsed.title === "string" && parsed.title.trim()
      ? parsed.title.trim()
      : fallbackTitle;

  switch (artifactType) {
    case "mind_map": {
      const rootTitle =
        typeof parsed.rootTitle === "string" && parsed.rootTitle.trim()
          ? parsed.rootTitle.trim()
          : parsedTitle;
      const rawBranches = Array.isArray(parsed.branches)
        ? (parsed.branches as Array<{
            title?: string;
            summary?: string;
            children?: Array<{ label?: string; detail?: string }>;
          }>)
        : [];
      const rawNodes = Array.isArray(parsed.nodes)
        ? (parsed.nodes as Array<{
            id?: string;
            label?: string;
            summary?: string;
            parentId?: string | null;
          }>)
        : [];

      const branches =
        rawBranches.length > 0
          ? rawBranches
              .filter((b) => typeof b?.title === "string" && b.title.trim())
              .map((b) => ({
                title: b.title!.trim(),
                summary: typeof b.summary === "string" ? b.summary.trim() : "",
                children: Array.isArray(b.children)
                  ? b.children
                      .filter((c) => typeof c?.label === "string" && c.label.trim())
                      .map((c) => ({
                        label: c.label!.trim(),
                        detail: typeof c.detail === "string" ? c.detail.trim() : "",
                      }))
                  : [],
              }))
          : rawNodes
              .filter((n) => n?.parentId === "root" || n?.parentId === null)
              .map((parent) => ({
                title: (parent.label || "Branch").trim(),
                summary: (parent.summary || "").trim(),
                children: rawNodes
                  .filter((c) => c.parentId === parent.id)
                  .map((c) => ({
                    label: (c.label || "").trim(),
                    detail: (c.summary || "").trim(),
                  })),
              }));

      const nodes =
        rawNodes.length > 0
          ? rawNodes
              .filter((n) => typeof n?.label === "string" && n.label.trim())
              .map((n, idx) => ({
                id: typeof n.id === "string" && n.id.trim() ? n.id.trim() : `node-${idx + 1}`,
                label: n.label!.trim(),
                summary: typeof n.summary === "string" ? n.summary.trim() : "",
                parentId:
                  typeof n.parentId === "string" && n.parentId.trim()
                    ? n.parentId.trim()
                    : null,
              }))
          : [
              { id: "root", label: rootTitle, summary: "", parentId: null },
              ...branches.flatMap((b, bi) => {
                const branchId = `branch-${bi + 1}`;
                return [
                  { id: branchId, label: b.title, summary: b.summary, parentId: "root" },
                  ...b.children.map((c, ci) => ({
                    id: `${branchId}-c-${ci + 1}`,
                    label: c.label,
                    summary: c.detail,
                    parentId: branchId,
                  })),
                ];
              }),
            ];

      if (nodes.length === 0 && branches.length === 0) {
        throw new AIProviderError("AI returned an empty mind map.");
      }
      return { title: parsedTitle, payload: { rootTitle, nodes, branches } };
    }

    case "flashcards": {
      const cards = Array.isArray(parsed.cards)
        ? (parsed.cards as Array<{ front?: string; back?: string; hint?: string }>)
            .filter(
              (c) =>
                typeof c?.front === "string" &&
                c.front.trim() &&
                typeof c?.back === "string" &&
                c.back.trim()
            )
            .map((c) => ({
              front: c.front!.trim(),
              back: c.back!.trim(),
              hint: typeof c.hint === "string" ? c.hint.trim() : "",
            }))
        : [];
      if (cards.length === 0) {
        throw new AIProviderError("AI returned no valid flashcards.");
      }
      return { title: parsedTitle, payload: { cards } };
    }

    case "infographic": {
      const sections = Array.isArray(parsed.sections)
        ? (parsed.sections as Array<{ heading?: string; stat?: string; detail?: string }>)
            .filter((s) => typeof s?.heading === "string" && s.heading.trim())
            .map((s) => ({
              heading: s.heading!.trim(),
              stat: typeof s.stat === "string" ? s.stat.trim() : "",
              detail: typeof s.detail === "string" ? s.detail.trim() : "",
            }))
        : [];
      if (sections.length === 0) {
        throw new AIProviderError("AI returned an empty infographic.");
      }
      return {
        title: parsedTitle,
        payload: {
          headline:
            typeof parsed.headline === "string" && parsed.headline.trim()
              ? parsed.headline.trim()
              : parsedTitle,
          subtitle:
            typeof parsed.subtitle === "string" ? parsed.subtitle.trim() : "",
          sections,
        },
      };
    }

    case "comic": {
      const panels = Array.isArray(parsed.panels)
        ? (
            parsed.panels as Array<{
              panelNumber?: number;
              scene?: string;
              caption?: string;
              dialogue?: string;
            }>
          )
            .filter((p) => p && (p.scene || p.caption || p.dialogue))
            .map((p, idx) => ({
              panelNumber:
                typeof p.panelNumber === "number" && Number.isFinite(p.panelNumber)
                  ? p.panelNumber
                  : idx + 1,
              scene: typeof p.scene === "string" ? p.scene.trim() : "",
              caption: typeof p.caption === "string" ? p.caption.trim() : "",
              dialogue: typeof p.dialogue === "string" ? p.dialogue.trim() : "",
            }))
        : [];
      if (panels.length === 0) {
        throw new AIProviderError("AI returned no comic panels.");
      }
      return { title: parsedTitle, payload: { title: parsedTitle, panels } };
    }

    case "slide_deck": {
      const slides = Array.isArray(parsed.slides)
        ? (
            parsed.slides as Array<{
              title?: string;
              bullets?: string[];
              speakerNotes?: string;
            }>
          )
            .filter((s) => typeof s?.title === "string" && s.title.trim())
            .map((s) => ({
              title: s.title!.trim(),
              bullets: Array.isArray(s.bullets)
                ? s.bullets
                    .filter((b) => typeof b === "string" && b.trim())
                    .map((b) => b.trim())
                : [],
              speakerNotes:
                typeof s.speakerNotes === "string" ? s.speakerNotes.trim() : "",
            }))
        : [];
      if (slides.length === 0) {
        throw new AIProviderError("AI returned no presentation slides.");
      }
      return { title: parsedTitle, payload: { title: parsedTitle, slides } };
    }

    case "report":
    case "lecture_notes": {
      const markdown =
        typeof parsed.markdown === "string" ? parsed.markdown.trim() : "";
      if (!markdown) {
        throw new AIProviderError(
          `AI returned empty ${STUDIO_ARTIFACT_LABELS[artifactType].toLowerCase()}.`
        );
      }
      return { title: parsedTitle, payload: { markdown } };
    }

    case "audio_overview": {
      const hostsScriptMarkdown =
        typeof parsed.hostsScriptMarkdown === "string"
          ? parsed.hostsScriptMarkdown.trim()
          : "";
      const keyTakeaways = Array.isArray(parsed.keyTakeaways)
        ? (parsed.keyTakeaways as unknown[])
            .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
            .map((k) => k.trim())
        : [];
      if (!hostsScriptMarkdown) {
        throw new AIProviderError("AI returned an empty audio overview script.");
      }
      return {
        title: parsedTitle,
        payload: {
          title: parsedTitle,
          hostsScriptMarkdown,
          keyTakeaways,
        },
      };
    }

    case "whiteboard": {
      const blocks = Array.isArray(parsed.blocks)
        ? (
            parsed.blocks as Array<{
              step?: number;
              formulaOrDiagram?: string;
              explanation?: string;
            }>
          )
            .filter((b) => b && (b.formulaOrDiagram || b.explanation))
            .map((b, idx) => ({
              step:
                typeof b.step === "number" && Number.isFinite(b.step)
                  ? b.step
                  : idx + 1,
              formulaOrDiagram:
                typeof b.formulaOrDiagram === "string"
                  ? b.formulaOrDiagram.trim()
                  : "",
              explanation:
                typeof b.explanation === "string" ? b.explanation.trim() : "",
            }))
        : [];
      if (blocks.length === 0) {
        throw new AIProviderError("AI returned no whiteboard blocks.");
      }
      return { title: parsedTitle, payload: { title: parsedTitle, blocks } };
    }
  }
}

export async function generateStudioArtifact(input: {
  subjectId: string;
  chunkId?: string | null;
  artifactType: StudioArtifactType;
  title?: string;
  customPrompt?: string;
}): Promise<StudioArtifact> {
  if (!isValidStudioArtifactType(input.artifactType)) {
    throw new StudioContentValidationError(
      `Unsupported Studio artifact type: ${String(input.artifactType)}`
    );
  }

  const subject = await getSubject(input.subjectId);
  if (!subject) {
    throw new StudioContentNotFoundError("Subject not found.");
  }

  const chunkId = input.chunkId?.trim() || null;
  let chunk: Chunk | null = null;
  if (chunkId) {
    chunk = await getChunk(chunkId);
    if (!chunk || chunk.subject_id !== input.subjectId) {
      throw new StudioContentNotFoundError(
        "Target chunk not found for this subject."
      );
    }
  }

  const activeChunks = chunk
    ? []
    : await filterActiveChunksForSubject(
        input.subjectId,
        await listChunksBySubject(input.subjectId)
      );

  const domain = DOMAIN_MAP[subject.domain_category] || DOMAIN_MAP.other;
  const { scopeLabel, sourceMaterialText } = buildGroundingContext(
    subject,
    chunk,
    activeChunks
  );
  const spec = ARTIFACT_PROMPT_SPECS[input.artifactType];

  const systemInstruction = [
    `You are an elite study studio generator inside Study Studio.`,
    `Subject: "${subject.title}"`,
    `Study Objective: "${subject.objective}"`,
    `Domain (${domain.group} — ${domain.label}): ${domain.aiFraming}`,
    `Task: ${spec.taskInstruction}`,
    `Stay rigorously grounded in the provided study material. Do not fabricate citations or facts that contradict the source.`,
  ].join("\n\n");

  const customFocus = input.customPrompt?.trim()
    ? `\n\nLearner Focus Instruction:\n${input.customPrompt.trim()}`
    : "";

  const userPrompt = [
    `Artifact Type: ${STUDIO_ARTIFACT_LABELS[input.artifactType]}`,
    `Scope: ${scopeLabel}`,
    customFocus,
    `\nSource Material:\n${sourceMaterialText}`,
  ]
    .filter(Boolean)
    .join("\n");

  const raw = await runStudioCompletion({
    systemInstruction,
    userPrompt,
    geminiSchema: spec.geminiSchema,
    jsonDescription: spec.jsonDescription,
    maxTokens: spec.maxTokens,
  });

  const fallbackTitle = `${STUDIO_ARTIFACT_LABELS[input.artifactType]} — ${truncateText(chunk ? chunk.topic_title : subject.title, 48)}`;
  const { title: generatedTitle, payload } = normalizeGeneratedPayload(
    input.artifactType,
    raw,
    fallbackTitle
  );

  const resolvedTitle = input.title?.trim() || generatedTitle;

  return createStudioArtifact({
    subjectId: input.subjectId,
    chunkId: chunk ? chunk.id : null,
    artifactType: input.artifactType,
    title: resolvedTitle,
    payloadJson: JSON.stringify(payload),
  });
}
