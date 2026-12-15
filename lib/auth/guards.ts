import type { NextRequest } from "next/server";
import {
  getChunk,
  getDb,
  getNote,
  getSubject,
  LOCAL_GUEST_USER_ID,
  runWithUserScope,
} from "@/lib/db";
import type { GoalTrack } from "@/types/study-studio-v6";
import { getDbUserScope, requireUser } from "@/lib/auth/session";
import { getMaterial } from "@/lib/materials/store";
import { getManagedAiContentItem } from "@/lib/studio-content";
import type { Chunk, Note, Subject } from "@/lib/types";
import type { StudyMaterial } from "@/types/study-studio-v4";
import type {
  AiContentEntityKind,
  UserProfile,
} from "@/types/study-studio-v5";

export class EntityNotFoundError extends Error {
  status = 404;
  code = "NOT_FOUND";

  constructor(message = "Resource not found.") {
    super(message);
    this.name = "EntityNotFoundError";
  }
}

export interface AuthContext {
  user: UserProfile & { isLocalGuest?: boolean };
  scope: string | null;
}

export async function requireUserScope(
  req?: Request | NextRequest
): Promise<AuthContext> {
  const user = await requireUser(req);
  const scope = getDbUserScope(user.id);
  return { user, scope };
}

export async function withUserScope<T>(
  req: Request | NextRequest | undefined,
  fn: (ctx: AuthContext) => T | Promise<T>
): Promise<T> {
  const ctx = await requireUserScope(req);
  return runWithUserScope(ctx.scope, () => fn(ctx));
}

export function assertSubjectOwnership(
  subjectId: string,
  scope: string | null
): Subject {
  const subject = getSubject(subjectId, scope);
  if (!subject) {
    throw new EntityNotFoundError("Subject not found.");
  }
  return subject;
}

export async function withSubjectAccess<T>(
  req: Request | NextRequest | undefined,
  subjectId: string,
  fn: (ctx: AuthContext & { subject: Subject }) => T | Promise<T>
): Promise<T> {
  const ctx = await requireUserScope(req);
  return runWithUserScope(ctx.scope, () => {
    const subject = assertSubjectOwnership(subjectId, ctx.scope);
    return fn({ ...ctx, subject });
  });
}

export function assertChunkOwnership(
  chunkId: string,
  scope: string | null
): Chunk {
  const chunk = getChunk(chunkId);
  if (!chunk) {
    throw new EntityNotFoundError("Chunk not found.");
  }
  assertSubjectOwnership(chunk.subject_id, scope);
  return chunk;
}

export function assertMaterialOwnership(
  materialId: string,
  scope: string | null
): StudyMaterial {
  const material = getMaterial(materialId);
  if (!material) {
    throw new EntityNotFoundError("Study material not found.");
  }
  assertSubjectOwnership(material.subject_id, scope);
  return material;
}

export function assertNoteOwnership(
  noteId: string,
  scope: string | null
): Note {
  const note = getNote(noteId);
  if (!note) {
    throw new EntityNotFoundError("Note not found.");
  }
  assertSubjectOwnership(note.subject_id, scope);
  return note;
}

export function assertAnomalyOwnership(
  anomalyId: string,
  scope: string | null
): { id: string; subject_id: string } {
  const row = getDb()
    .prepare("SELECT id, subject_id FROM anomalies WHERE id = ?")
    .get(anomalyId) as { id: string; subject_id: string } | undefined;
  if (!row) {
    throw new EntityNotFoundError("Anomaly not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export function assertHighlightOwnership(
  highlightId: string,
  scope: string | null
): { id: string; subject_id: string } {
  const row = getDb()
    .prepare("SELECT id, subject_id FROM highlights WHERE id = ?")
    .get(highlightId) as { id: string; subject_id: string } | undefined;
  if (!row) {
    throw new EntityNotFoundError("Highlight not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export function assertObjectiveOwnership(
  objectiveId: string,
  scope: string | null
): { id: string; subject_id: string } {
  const row = getDb()
    .prepare("SELECT id, subject_id FROM subject_objectives WHERE id = ?")
    .get(objectiveId) as { id: string; subject_id: string } | undefined;
  if (!row) {
    throw new EntityNotFoundError("Objective not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export function assertObjectiveItemOwnership(
  itemId: string,
  scope: string | null
): { id: string; objective_id: string; subject_id: string } {
  const row = getDb()
    .prepare(
      `SELECT oi.id, oi.objective_id, so.subject_id
       FROM objective_items oi
       JOIN subject_objectives so ON so.id = oi.objective_id
       WHERE oi.id = ?`
    )
    .get(itemId) as
    | { id: string; objective_id: string; subject_id: string }
    | undefined;
  if (!row) {
    throw new EntityNotFoundError("Objective item not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export function assertVideoBookmarkOwnership(
  bookmarkId: string,
  scope: string | null
): { id: string; subject_id: string } {
  const row = getDb()
    .prepare("SELECT id, subject_id FROM video_bookmarks WHERE id = ?")
    .get(bookmarkId) as { id: string; subject_id: string } | undefined;
  if (!row) {
    throw new EntityNotFoundError("Video bookmark not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export function assertEvaluationOwnership(
  evalId: string,
  scope: string | null
): { id: string; subject_id: string } {
  const row = getDb()
    .prepare("SELECT id, subject_id FROM evaluations WHERE id = ?")
    .get(evalId) as { id: string; subject_id: string } | undefined;
  if (!row) {
    throw new EntityNotFoundError("Evaluation not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export function assertLiveSessionOwnership(
  sessionId: string,
  scope: string | null
): { id: string; subject_id: string } {
  const row = getDb()
    .prepare("SELECT id, subject_id FROM live_sessions WHERE id = ?")
    .get(sessionId) as { id: string; subject_id: string } | undefined;
  if (!row) {
    throw new EntityNotFoundError("Live session not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export function assertMediaAssetOwnership(
  mediaId: string,
  scope: string | null
): { id: string; subject_id: string } {
  const row = getDb()
    .prepare("SELECT id, subject_id FROM media_assets WHERE id = ?")
    .get(mediaId) as { id: string; subject_id: string } | undefined;
  if (!row) {
    throw new EntityNotFoundError("Media asset not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export function assertAiContentOwnership(
  id: string,
  scope: string | null,
  kind?: AiContentEntityKind
) {
  const item = getManagedAiContentItem(id, kind);
  if (!item) {
    throw new EntityNotFoundError("AI content item not found.");
  }
  assertSubjectOwnership(item.subject_id, scope);
  return item;
}

export function assertAssetSegmentOwnership(
  segments: string[],
  scope: string | null
): void {
  const firstSeg = segments[0]?.trim() || "";
  if (!firstSeg) {
    throw new EntityNotFoundError("File not found.");
  }
  if (getSubject(firstSeg, scope)) {
    return;
  }
  const rel = segments.join("/");
  const mediaRow = getDb()
    .prepare("SELECT subject_id FROM media_assets WHERE file_path = ? LIMIT 1")
    .get(rel) as { subject_id: string } | undefined;
  if (mediaRow && getSubject(mediaRow.subject_id, scope)) {
    return;
  }
  throw new EntityNotFoundError("File not found.");
}

export function assertAudioFileOwnership(
  safeFilename: string,
  scope: string | null
): void {
  if (scope === null) {
    // Pre-registration single-user workspace
    return;
  }
  if (/^turn-[0-9a-f-]{36}\.wav$/i.test(safeFilename)) {
    // Push-to-talk synthesized turns use cryptographically random UUID filenames
    // and require valid authenticated session checked above.
    return;
  }
  if (safeFilename.length > 36 && safeFilename[36] === "-") {
    const chunkId = safeFilename.slice(0, 36);
    const row = getDb()
      .prepare("SELECT subject_id FROM chunks WHERE id = ?")
      .get(chunkId) as { subject_id: string } | undefined;
    if (row && getSubject(row.subject_id, scope)) {
      return;
    }
  }
  throw new EntityNotFoundError("Audio not found.");
}

export function assertTrackOwnership(
  trackId: string,
  userId: string
): GoalTrack {
  const db = getDb();
  const track = (
    !userId || userId === LOCAL_GUEST_USER_ID
      ? db.prepare("SELECT * FROM goal_tracks WHERE id = ?").get(trackId)
      : db
          .prepare("SELECT * FROM goal_tracks WHERE id = ? AND user_id = ?")
          .get(trackId, userId)
  ) as GoalTrack | undefined;
  if (!track) {
    throw new EntityNotFoundError("Goal track not found.");
  }
  return track;
}

export async function withTrackAccess<T>(
  req: Request | NextRequest | undefined,
  trackId: string,
  fn: (ctx: AuthContext & { track: GoalTrack; effectiveUserId: string }) => T | Promise<T>
): Promise<T> {
  const ctx = await requireUserScope(req);
  const effectiveUserId = ctx.scope ?? LOCAL_GUEST_USER_ID;
  return runWithUserScope(ctx.scope, () => {
    const track = assertTrackOwnership(trackId, effectiveUserId);
    return fn({ ...ctx, track, effectiveUserId });
  });
}

export function assertCaEntryOwnership(
  entryId: string,
  scope: string | null
): { id: string; subject_id: string; ca_source_id: string } {
  const row = getDb()
    .prepare("SELECT id, subject_id, ca_source_id FROM ca_entries WHERE id = ?")
    .get(entryId) as
    | { id: string; subject_id: string; ca_source_id: string }
    | undefined;
  if (!row) {
    throw new EntityNotFoundError("Current affairs entry not found.");
  }
  assertSubjectOwnership(row.subject_id, scope);
  return row;
}
