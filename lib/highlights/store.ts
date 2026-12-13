import { getDb, newId, nowIso } from "@/lib/db";
import {
  VIBGYOR_PALETTE,
  type HighlightRecord,
  type VibgyorColor,
} from "@/types/study-studio-v4";

export class HighlightValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HighlightValidationError";
  }
}

export class HighlightNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HighlightNotFoundError";
  }
}

export interface ListHighlightsFilters {
  subjectId?: string;
  chunkId?: string;
  color?: VibgyorColor;
}

export interface CreateHighlightInput {
  subject_id?: string;
  chunk_id: string;
  color: VibgyorColor;
  exact_text: string;
  prefix_context?: string | null;
  suffix_context?: string | null;
  start_offset: number;
  end_offset: number;
  note?: string | null;
}

export interface UpdateHighlightInput {
  color?: VibgyorColor;
  note?: string | null;
}

/**
 * Type guard verifying that a value is one of the 7 VIBGYOR highlight color keys.
 */
export function isValidVibgyorColor(value: unknown): value is VibgyorColor {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(VIBGYOR_PALETTE, value)
  );
}

function normalizeNullableText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeContextText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.length > 0 ? value : null;
}

/**
 * List highlights filtered by optional subjectId, chunkId, and VIBGYOR color.
 */
export function listHighlights(
  filters: ListHighlightsFilters = {}
): HighlightRecord[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.subjectId) {
    clauses.push("subject_id = ?");
    params.push(filters.subjectId);
  }
  if (filters.chunkId) {
    clauses.push("chunk_id = ?");
    params.push(filters.chunkId);
  }
  if (filters.color !== undefined) {
    if (!isValidVibgyorColor(filters.color)) {
      throw new HighlightValidationError(
        `Invalid highlight color "${String(filters.color)}". Expected one of: ${Object.keys(VIBGYOR_PALETTE).join(", ")}.`
      );
    }
    clauses.push("color = ?");
    params.push(filters.color);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const orderBy = filters.chunkId
    ? "ORDER BY start_offset ASC, created_at ASC"
    : "ORDER BY created_at DESC";

  return db
    .prepare(`SELECT * FROM highlights ${where} ${orderBy}`)
    .all(...params) as HighlightRecord[];
}

/**
 * Fetch a single highlight record by ID, or null if it does not exist.
 */
export function getHighlight(id: string): HighlightRecord | null {
  const row = getDb()
    .prepare("SELECT * FROM highlights WHERE id = ?")
    .get(id) as HighlightRecord | undefined;
  return row ?? null;
}

/**
 * Validate and persist a new highlight record in SQLite.
 */
export function createHighlight(input: CreateHighlightInput): HighlightRecord {
  if (!isValidVibgyorColor(input.color)) {
    throw new HighlightValidationError(
      `Invalid highlight color "${String(input.color)}". Expected one of: ${Object.keys(VIBGYOR_PALETTE).join(", ")}.`
    );
  }

  const chunkId = typeof input.chunk_id === "string" ? input.chunk_id.trim() : "";
  if (!chunkId) {
    throw new HighlightValidationError("chunk_id is required.");
  }

  if (
    typeof input.exact_text !== "string" ||
    input.exact_text.trim().length === 0
  ) {
    throw new HighlightValidationError("exact_text must be a non-empty string.");
  }

  if (
    typeof input.start_offset !== "number" ||
    typeof input.end_offset !== "number" ||
    !Number.isInteger(input.start_offset) ||
    !Number.isInteger(input.end_offset) ||
    input.start_offset < 0 ||
    input.end_offset <= input.start_offset
  ) {
    throw new HighlightValidationError(
      "start_offset and end_offset must be integers with 0 <= start_offset < end_offset."
    );
  }

  if (
    input.note !== undefined &&
    input.note !== null &&
    typeof input.note !== "string"
  ) {
    throw new HighlightValidationError("note must be a string or null.");
  }

  const db = getDb();
  const chunkRow = db
    .prepare("SELECT id, subject_id FROM chunks WHERE id = ?")
    .get(chunkId) as { id: string; subject_id: string } | undefined;

  if (!chunkRow) {
    throw new HighlightNotFoundError("Chunk not found.");
  }

  const requestedSubjectId =
    typeof input.subject_id === "string" ? input.subject_id.trim() : "";
  const effectiveSubjectId = requestedSubjectId || chunkRow.subject_id;

  const subjectRow = db
    .prepare("SELECT id FROM subjects WHERE id = ?")
    .get(effectiveSubjectId) as { id: string } | undefined;

  if (!subjectRow) {
    throw new HighlightNotFoundError("Subject not found.");
  }

  if (chunkRow.subject_id !== effectiveSubjectId) {
    throw new HighlightValidationError(
      "Chunk does not belong to the specified subject."
    );
  }

  const id = newId();
  const ts = nowIso();
  const prefixContext = normalizeContextText(input.prefix_context);
  const suffixContext = normalizeContextText(input.suffix_context);
  const note = normalizeNullableText(input.note);

  db.prepare(
    `INSERT INTO highlights (
       id, subject_id, chunk_id, color, exact_text,
       prefix_context, suffix_context, start_offset, end_offset,
       note, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    effectiveSubjectId,
    chunkId,
    input.color,
    input.exact_text,
    prefixContext,
    suffixContext,
    input.start_offset,
    input.end_offset,
    note,
    ts,
    ts
  );

  return getHighlight(id)!;
}

/**
 * Update an existing highlight's color and/or margin note.
 */
export function updateHighlight(
  id: string,
  patch: UpdateHighlightInput
): HighlightRecord | null {
  const existing = getHighlight(id);
  if (!existing) return null;

  let nextColor = existing.color;
  if (patch.color !== undefined) {
    if (!isValidVibgyorColor(patch.color)) {
      throw new HighlightValidationError(
        `Invalid highlight color "${String(patch.color)}". Expected one of: ${Object.keys(VIBGYOR_PALETTE).join(", ")}.`
      );
    }
    nextColor = patch.color;
  }

  let nextNote = existing.note;
  if (patch.note !== undefined) {
    if (patch.note !== null && typeof patch.note !== "string") {
      throw new HighlightValidationError("note must be a string or null.");
    }
    nextNote = normalizeNullableText(patch.note);
  }

  const ts = nowIso();
  getDb()
    .prepare(
      `UPDATE highlights
       SET color = ?, note = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(nextColor, nextNote, ts, id);

  return getHighlight(id);
}

/**
 * Delete a highlight by ID. Returns true if a row was removed.
 */
export function deleteHighlight(id: string): boolean {
  const res = getDb()
    .prepare("DELETE FROM highlights WHERE id = ?")
    .run(id);
  return res.changes > 0;
}
