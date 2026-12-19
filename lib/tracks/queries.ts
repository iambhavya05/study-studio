import { getSubject, listSubjects, LOCAL_GUEST_USER_ID } from "@/lib/db";
import { getActiveTxClient, getDbClient, type DbClient } from "@/lib/db/client";
import type { Subject } from "@/lib/types";
import type {
  ExamMockAttempt,
  ExamSection,
  ExamStage,
  GoalTrack,
  GoalTrackType,
  ResearchApproach,
  TrackMilestone,
  TrackSubjectLink,
  TrackVaultFile,
  WorkDeliverable,
} from "@/types/study-studio-v6";

export interface TrackSummaryItem extends GoalTrack {
  stagesCount: number;
  sectionsCount: number;
  milestonesCount: number;
  completedMilestonesCount: number;
  attemptsCount: number;
  approachesCount: number;
  deliverablesCount: number;
  subjectLinks: TrackSubjectLink[];
}

export interface HydratedTrackBundle {
  track: GoalTrack;
  stages: ExamStage[];
  sections: ExamSection[];
  milestones: TrackMilestone[];
  subjectLinks: TrackSubjectLink[];
  subjects: Subject[];
  attempts: ExamMockAttempt[];
  approaches: ResearchApproach[];
  vaultFiles: TrackVaultFile[];
  deliverables: WorkDeliverable[];
}

export interface LinkedTrackBreadcrumb {
  id: string;
  track_type: GoalTrackType;
  title: string;
  role_label: string;
}

export async function listTrackSummariesForUser(
  userId: string,
  scope: string | null
): Promise<TrackSummaryItem[]> {
  const runList = async (tx: DbClient): Promise<TrackSummaryItem[]> => {
    const scoped = scope && scope !== LOCAL_GUEST_USER_ID ? scope : null;
    const tracks = scoped
      ? await tx.query<GoalTrack>(
          "SELECT * FROM goal_tracks WHERE user_id = ? AND track_type = 'exam' ORDER BY updated_at DESC",
          [scoped]
        )
      : await tx.query<GoalTrack>(
          "SELECT * FROM goal_tracks WHERE track_type = 'exam' ORDER BY updated_at DESC"
        );

    if (tracks.length === 0) return [];

    const ids = tracks.map((t) => t.id);
    const ph = ids.map(() => "?").join(",");

    const stagesCountRows = await tx.query<{ track_id: string; cnt: number }>(
      `SELECT track_id, COUNT(*) AS cnt FROM exam_stages WHERE track_id IN (${ph}) GROUP BY track_id`,
      ids
    );
    const sectionsCountRows = await tx.query<{ track_id: string; cnt: number }>(
      `SELECT track_id, COUNT(*) AS cnt FROM exam_sections WHERE track_id IN (${ph}) GROUP BY track_id`,
      ids
    );
    const milestonesRows = await tx.query<{
      track_id: string;
      total_cnt: number;
      done_cnt: number;
    }>(
      `SELECT track_id, COUNT(*) AS total_cnt, SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END) AS done_cnt
       FROM track_milestones WHERE track_id IN (${ph}) GROUP BY track_id`,
      ids
    );
    const attemptsCountRows = await tx.query<{ track_id: string; cnt: number }>(
      `SELECT track_id, COUNT(*) AS cnt FROM exam_mock_attempts WHERE track_id IN (${ph}) GROUP BY track_id`,
      ids
    );
    const linkRows = await tx.query<TrackSubjectLink>(
      `SELECT * FROM track_subjects WHERE track_id IN (${ph}) ORDER BY order_index ASC`,
      ids
    );

    const userSubjects = await listSubjects(scope);
    const subjectMap = new Map(userSubjects.map((s) => [s.id, s]));

    const linksByTrack = new Map<string, TrackSubjectLink[]>();
    for (const l of linkRows) {
      const s = subjectMap.get(l.subject_id);
      const enriched: TrackSubjectLink = {
        ...l,
        subject_title: s?.title,
        subject_mode: s?.subject_mode,
        study_percent: s?.study_percent,
        verified_percent: s?.verified_percent,
      };
      const arr = linksByTrack.get(l.track_id) ?? [];
      arr.push(enriched);
      linksByTrack.set(l.track_id, arr);
    }

    const stageCounts = new Map(
      stagesCountRows.map((r) => [r.track_id, Number(r.cnt)])
    );
    const sectionCounts = new Map(
      sectionsCountRows.map((r) => [r.track_id, Number(r.cnt)])
    );
    const milestoneMap = new Map(milestonesRows.map((r) => [r.track_id, r]));
    const attemptCounts = new Map(
      attemptsCountRows.map((r) => [r.track_id, Number(r.cnt)])
    );

    return tracks.map((t) => {
      const m = milestoneMap.get(t.id);
      return {
        ...t,
        stagesCount: stageCounts.get(t.id) ?? 0,
        sectionsCount: sectionCounts.get(t.id) ?? 0,
        milestonesCount: Number(m?.total_cnt ?? 0),
        completedMilestonesCount: Number(m?.done_cnt ?? 0),
        attemptsCount: attemptCounts.get(t.id) ?? 0,
        approachesCount: 0,
        deliverablesCount: 0,
        subjectLinks: linksByTrack.get(t.id) ?? [],
      };
    });
  };

  if (getActiveTxClient()) {
    return runList(await getDbClient());
  }
  const db = await getDbClient();
  return db.transaction(runList);
}

export async function loadHydratedTrackBundle(
  trackId: string,
  userId: string,
  scope: string | null
): Promise<HydratedTrackBundle | null> {
  const runLoad = async (tx: DbClient): Promise<HydratedTrackBundle | null> => {
    const scoped = scope && scope !== LOCAL_GUEST_USER_ID ? scope : null;
    const track = scoped
      ? ((await tx.queryOne<GoalTrack>(
          "SELECT * FROM goal_tracks WHERE id = ? AND user_id = ?",
          [trackId, scoped]
        )) ?? undefined)
      : ((await tx.queryOne<GoalTrack>(
          "SELECT * FROM goal_tracks WHERE id = ?",
          [trackId]
        )) ?? undefined);
    if (!track) return null;

    const stages = await tx.query<ExamStage>(
      "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC",
      [trackId]
    );

    const rawSections = await tx.query<
      Omit<ExamSection, "is_optional" | "is_exempt"> & {
        is_optional: number;
        is_exempt: number;
      }
    >(
      "SELECT * FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC",
      [trackId]
    );
    const sections: ExamSection[] = rawSections.map((r) => ({
      ...r,
      is_optional: Boolean(r.is_optional),
      is_exempt: Boolean(r.is_exempt),
    }));

    const rawMilestones = await tx.query<
      Omit<TrackMilestone, "is_completed"> & { is_completed: number }
    >(
      "SELECT * FROM track_milestones WHERE track_id = ? ORDER BY event_date ASC, order_index ASC",
      [trackId]
    );
    const milestones: TrackMilestone[] = rawMilestones.map((m) => ({
      ...m,
      is_completed: Boolean(m.is_completed),
    }));

    const rawLinks = await tx.query<TrackSubjectLink>(
      "SELECT * FROM track_subjects WHERE track_id = ? ORDER BY order_index ASC",
      [trackId]
    );

    const subjectIdSet = new Set<string>();
    for (const l of rawLinks) subjectIdSet.add(l.subject_id);
    for (const s of sections) {
      if (s.subject_id) subjectIdSet.add(s.subject_id);
    }

    const subjects: Subject[] = [];
    const subjectMap = new Map<string, Subject>();
    for (const sid of subjectIdSet) {
      const subj = await getSubject(sid, scope);
      if (subj) {
        subjects.push(subj);
        subjectMap.set(sid, subj);
      }
    }

    const subjectLinks: TrackSubjectLink[] = rawLinks.map((l) => {
      const s = subjectMap.get(l.subject_id);
      return {
        ...l,
        subject_title: s?.title,
        subject_mode: s?.subject_mode,
        study_percent: s?.study_percent,
        verified_percent: s?.verified_percent,
      };
    });

    const rawAttempts = await tx.query<
      Omit<ExamMockAttempt, "qualified"> & { qualified: number | null }
    >(
      "SELECT * FROM exam_mock_attempts WHERE track_id = ? ORDER BY created_at DESC",
      [trackId]
    );
    const attempts: ExamMockAttempt[] = rawAttempts.map((a) => ({
      ...a,
      qualified: a.qualified === null ? null : Boolean(a.qualified),
    }));

    return {
      track,
      stages,
      sections,
      milestones,
      subjectLinks,
      subjects,
      attempts,
      approaches: [],
      vaultFiles: [],
      deliverables: [],
    };
  };

  if (getActiveTxClient()) {
    return runLoad(await getDbClient());
  }
  const db = await getDbClient();
  return db.transaction(runLoad);
}

export async function listLinkedTracksForSubject(
  subjectId: string,
  userId: string
): Promise<LinkedTrackBreadcrumb[]> {
  const db = await getDbClient();
  const scoped = userId && userId !== LOCAL_GUEST_USER_ID ? userId : null;
  const rows = scoped
    ? await db.query<LinkedTrackBreadcrumb>(
        `SELECT gt.id, gt.track_type, gt.title,
                COALESCE(ts.role_label, 'core') AS role_label
         FROM goal_tracks gt
         LEFT JOIN track_subjects ts ON ts.track_id = gt.id AND ts.subject_id = ?
         WHERE gt.user_id = ?
           AND gt.track_type = 'exam'
           AND (
             ts.subject_id IS NOT NULL
             OR EXISTS (
               SELECT 1 FROM exam_sections es
               WHERE es.track_id = gt.id AND es.subject_id = ?
             )
           )
         ORDER BY gt.updated_at DESC`,
        [subjectId, scoped, subjectId]
      )
    : await db.query<LinkedTrackBreadcrumb>(
        `SELECT gt.id, gt.track_type, gt.title,
                COALESCE(ts.role_label, 'core') AS role_label
         FROM goal_tracks gt
         LEFT JOIN track_subjects ts ON ts.track_id = gt.id AND ts.subject_id = ?
         WHERE gt.track_type = 'exam'
           AND (
             ts.subject_id IS NOT NULL
             OR EXISTS (
               SELECT 1 FROM exam_sections es
               WHERE es.track_id = gt.id AND es.subject_id = ?
             )
           )
         ORDER BY gt.updated_at DESC`,
        [subjectId, subjectId]
      );
  return rows;
}
