import type { NextRequest } from "next/server";
import {
  getChunk,
  getNote,
  getSubject,
  LOCAL_GUEST_USER_ID,
  runWithUserScope,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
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

export async function assertSubjectOwnership(
  subjectId: string,
  scope: string | null
): Promise<Subject> {
  const subject = await getSubject(subjectId, scope);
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
  return runWithUserScope(ctx.scope, async () => {
    const subject = await assertSubjectOwnership(subjectId, ctx.scope);
    return fn({ ...ctx, subject });
  });
}

export async function assertChunkOwnership(
  chunkId: string,
  scope: string | null
): Promise<Chunk> {
  const chunk = await getChunk(chunkId);
  if (!chunk) {
    throw new EntityNotFoundError("Chunk not found.");
  }
  await assertSubjectOwnership(chunk.subject_id, scope);
  return chunk;
}

export async function assertMaterialOwnership(
  materialId: string,
  scope: string | null
): Promise<StudyMaterial> {
  const material = await getMaterial(materialId);
  if (!material) {
    throw new EntityNotFoundError("Study material not found.");
  }
  await assertSubjectOwnership(material.subject_id, scope);
  return material;
}

export async function assertNoteOwnership(
  noteId: string,
  scope: string | null
): Promise<Note> {
  const note = await getNote(noteId);
  if (!note) {
    throw new EntityNotFoundError("Note not found.");
  }
  await assertSubjectOwnership(note.subject_id, scope);
  return note;
}

export async function assertAnomalyOwnership(
  anomalyId: string,
  scope: string | null
): Promise<{ id: string; subject_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{ id: string; subject_id: string }>(
    "SELECT id, subject_id FROM anomalies WHERE id = ?",
    [anomalyId]
  );
  if (!row) {
    throw new EntityNotFoundError("Anomaly not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export async function assertHighlightOwnership(
  highlightId: string,
  scope: string | null
): Promise<{ id: string; subject_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{ id: string; subject_id: string }>(
    "SELECT id, subject_id FROM highlights WHERE id = ?",
    [highlightId]
  );
  if (!row) {
    throw new EntityNotFoundError("Highlight not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export async function assertObjectiveOwnership(
  objectiveId: string,
  scope: string | null
): Promise<{ id: string; subject_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{ id: string; subject_id: string }>(
    "SELECT id, subject_id FROM subject_objectives WHERE id = ?",
    [objectiveId]
  );
  if (!row) {
    throw new EntityNotFoundError("Objective not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export async function assertObjectiveItemOwnership(
  itemId: string,
  scope: string | null
): Promise<{ id: string; objective_id: string; subject_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{
    id: string;
    objective_id: string;
    subject_id: string;
  }>(
    `SELECT oi.id, oi.objective_id, so.subject_id
     FROM objective_items oi
     JOIN subject_objectives so ON so.id = oi.objective_id
     WHERE oi.id = ?`,
    [itemId]
  );
  if (!row) {
    throw new EntityNotFoundError("Objective item not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export async function assertVideoBookmarkOwnership(
  bookmarkId: string,
  scope: string | null
): Promise<{ id: string; subject_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{ id: string; subject_id: string }>(
    "SELECT id, subject_id FROM video_bookmarks WHERE id = ?",
    [bookmarkId]
  );
  if (!row) {
    throw new EntityNotFoundError("Video bookmark not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export async function assertEvaluationOwnership(
  evalId: string,
  scope: string | null
): Promise<{ id: string; subject_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{ id: string; subject_id: string }>(
    "SELECT id, subject_id FROM evaluations WHERE id = ?",
    [evalId]
  );
  if (!row) {
    throw new EntityNotFoundError("Evaluation not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export async function assertLiveSessionOwnership(
  sessionId: string,
  scope: string | null
): Promise<{ id: string; subject_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{ id: string; subject_id: string }>(
    "SELECT id, subject_id FROM live_sessions WHERE id = ?",
    [sessionId]
  );
  if (!row) {
    throw new EntityNotFoundError("Live session not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export async function assertMediaAssetOwnership(
  mediaId: string,
  scope: string | null
): Promise<{ id: string; subject_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{ id: string; subject_id: string }>(
    "SELECT id, subject_id FROM media_assets WHERE id = ?",
    [mediaId]
  );
  if (!row) {
    throw new EntityNotFoundError("Media asset not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}

export async function assertAiContentOwnership(
  id: string,
  scope: string | null,
  kind?: AiContentEntityKind
) {
  const item = await getManagedAiContentItem(id, kind);
  if (!item) {
    throw new EntityNotFoundError("AI content item not found.");
  }
  await assertSubjectOwnership(item.subject_id, scope);
  return item;
}

export async function assertAssetSegmentOwnership(
  segments: string[],
  scope: string | null
): Promise<void> {
  const firstSeg = segments[0]?.trim() || "";
  if (!firstSeg) {
    throw new EntityNotFoundError("File not found.");
  }
  if (await getSubject(firstSeg, scope)) {
    return;
  }
  const rel = segments.join("/");
  const db = await getDbClient();
  const mediaRow = await db.queryOne<{ subject_id: string }>(
    "SELECT subject_id FROM media_assets WHERE file_path = ? LIMIT 1",
    [rel]
  );
  if (mediaRow && (await getSubject(mediaRow.subject_id, scope))) {
    return;
  }
  throw new EntityNotFoundError("File not found.");
}

export async function assertAudioFileOwnership(
  safeFilename: string,
  scope: string | null
): Promise<void> {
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
    const db = await getDbClient();
    const row = await db.queryOne<{ subject_id: string }>(
      "SELECT subject_id FROM chunks WHERE id = ?",
      [chunkId]
    );
    if (row && (await getSubject(row.subject_id, scope))) {
      return;
    }
  }
  throw new EntityNotFoundError("Audio not found.");
}

export async function assertTrackOwnership(
  trackId: string,
  userId: string
): Promise<GoalTrack> {
  const db = await getDbClient();
  const track =
    !userId || userId === LOCAL_GUEST_USER_ID
      ? await db.queryOne<GoalTrack>(
          "SELECT * FROM goal_tracks WHERE id = ?",
          [trackId]
        )
      : await db.queryOne<GoalTrack>(
          "SELECT * FROM goal_tracks WHERE id = ? AND user_id = ?",
          [trackId, userId]
        );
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
  return runWithUserScope(ctx.scope, async () => {
    const track = await assertTrackOwnership(trackId, effectiveUserId);
    return fn({ ...ctx, track, effectiveUserId });
  });
}

export async function assertCaEntryOwnership(
  entryId: string,
  scope: string | null
): Promise<{ id: string; subject_id: string; ca_source_id: string }> {
  const db = await getDbClient();
  const row = await db.queryOne<{
    id: string;
    subject_id: string;
    ca_source_id: string;
  }>("SELECT id, subject_id, ca_source_id FROM ca_entries WHERE id = ?", [
    entryId,
  ]);
  if (!row) {
    throw new EntityNotFoundError("Current affairs entry not found.");
  }
  await assertSubjectOwnership(row.subject_id, scope);
  return row;
}
