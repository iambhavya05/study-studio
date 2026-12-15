import { getDb, getSubject, listSubjects, LOCAL_GUEST_USER_ID } from "@/lib/db";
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

export function listTrackSummariesForUser(
  userId: string,
  scope: string | null
): TrackSummaryItem[] {
  const db = getDb();
  const scoped = scope && scope !== LOCAL_GUEST_USER_ID ? scope : null;
  const tracks = (
    scoped
      ? db
          .prepare(
            "SELECT * FROM goal_tracks WHERE user_id = ? AND track_type = 'exam' ORDER BY updated_at DESC"
          )
          .all(scoped)
      : db
          .prepare(
            "SELECT * FROM goal_tracks WHERE track_type = 'exam' ORDER BY updated_at DESC"
          )
          .all()
  ) as GoalTrack[];

  if (tracks.length === 0) return [];

  const ids = tracks.map((t) => t.id);
  const ph = ids.map(() => "?").join(",");

  const stagesCountRows = db
    .prepare(
      `SELECT track_id, COUNT(*) AS cnt FROM exam_stages WHERE track_id IN (${ph}) GROUP BY track_id`
    )
    .all(...ids) as { track_id: string; cnt: number }[];
  const sectionsCountRows = db
    .prepare(
      `SELECT track_id, COUNT(*) AS cnt FROM exam_sections WHERE track_id IN (${ph}) GROUP BY track_id`
    )
    .all(...ids) as { track_id: string; cnt: number }[];
  const milestonesRows = db
    .prepare(
      `SELECT track_id, COUNT(*) AS total_cnt, SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END) AS done_cnt
       FROM track_milestones WHERE track_id IN (${ph}) GROUP BY track_id`
    )
    .all(...ids) as { track_id: string; total_cnt: number; done_cnt: number }[];
  const attemptsCountRows = db
    .prepare(
      `SELECT track_id, COUNT(*) AS cnt FROM exam_mock_attempts WHERE track_id IN (${ph}) GROUP BY track_id`
    )
    .all(...ids) as { track_id: string; cnt: number }[];
  const linkRows = db
    .prepare(
      `SELECT * FROM track_subjects WHERE track_id IN (${ph}) ORDER BY order_index ASC`
    )
    .all(...ids) as TrackSubjectLink[];

  const userSubjects = listSubjects(scope);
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

  const stageCounts = new Map(stagesCountRows.map((r) => [r.track_id, r.cnt]));
  const sectionCounts = new Map(sectionsCountRows.map((r) => [r.track_id, r.cnt]));
  const milestoneMap = new Map(milestonesRows.map((r) => [r.track_id, r]));
  const attemptCounts = new Map(attemptsCountRows.map((r) => [r.track_id, r.cnt]));

  return tracks.map((t) => {
    const m = milestoneMap.get(t.id);
    return {
      ...t,
      stagesCount: stageCounts.get(t.id) ?? 0,
      sectionsCount: sectionCounts.get(t.id) ?? 0,
      milestonesCount: m?.total_cnt ?? 0,
      completedMilestonesCount: m?.done_cnt ?? 0,
      attemptsCount: attemptCounts.get(t.id) ?? 0,
      approachesCount: 0,
      deliverablesCount: 0,
      subjectLinks: linksByTrack.get(t.id) ?? [],
    };
  });
}

export function loadHydratedTrackBundle(
  trackId: string,
  userId: string,
  scope: string | null
): HydratedTrackBundle | null {
  const db = getDb();
  const scoped = scope && scope !== LOCAL_GUEST_USER_ID ? scope : null;
  const track = (
    scoped
      ? db
          .prepare("SELECT * FROM goal_tracks WHERE id = ? AND user_id = ?")
          .get(trackId, scoped)
      : db.prepare("SELECT * FROM goal_tracks WHERE id = ?").get(trackId)
  ) as GoalTrack | undefined;
  if (!track) return null;

  const stages = db
    .prepare(
      "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC"
    )
    .all(trackId) as ExamStage[];

  const rawSections = db
    .prepare(
      "SELECT * FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC"
    )
    .all(trackId) as Array<
    Omit<ExamSection, "is_optional" | "is_exempt"> & {
      is_optional: number;
      is_exempt: number;
    }
  >;
  const sections: ExamSection[] = rawSections.map((r) => ({
    ...r,
    is_optional: Boolean(r.is_optional),
    is_exempt: Boolean(r.is_exempt),
  }));

  const rawMilestones = db
    .prepare(
      "SELECT * FROM track_milestones WHERE track_id = ? ORDER BY event_date ASC, order_index ASC"
    )
    .all(trackId) as Array<
    Omit<TrackMilestone, "is_completed"> & { is_completed: number }
  >;
  const milestones: TrackMilestone[] = rawMilestones.map((m) => ({
    ...m,
    is_completed: Boolean(m.is_completed),
  }));

  const rawLinks = db
    .prepare(
      "SELECT * FROM track_subjects WHERE track_id = ? ORDER BY order_index ASC"
    )
    .all(trackId) as TrackSubjectLink[];

  const subjectIdSet = new Set<string>();
  for (const l of rawLinks) subjectIdSet.add(l.subject_id);
  for (const s of sections) {
    if (s.subject_id) subjectIdSet.add(s.subject_id);
  }

  const subjects: Subject[] = [];
  const subjectMap = new Map<string, Subject>();
  for (const sid of subjectIdSet) {
    const subj = getSubject(sid, scope);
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

  const rawAttempts = db
    .prepare(
      "SELECT * FROM exam_mock_attempts WHERE track_id = ? ORDER BY created_at DESC"
    )
    .all(trackId) as Array<
    Omit<ExamMockAttempt, "qualified"> & { qualified: number | null }
  >;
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
}

export function listLinkedTracksForSubject(
  subjectId: string,
  userId: string
): LinkedTrackBreadcrumb[] {
  const db = getDb();
  const scoped = userId && userId !== LOCAL_GUEST_USER_ID ? userId : null;
  const rows = (
    scoped
      ? db
          .prepare(
            `SELECT DISTINCT gt.id, gt.track_type, gt.title,
                    COALESCE(ts.role_label, 'core') AS role_label
             FROM goal_tracks gt
             LEFT JOIN track_subjects ts ON ts.track_id = gt.id AND ts.subject_id = ?
             LEFT JOIN exam_sections es ON es.track_id = gt.id AND es.subject_id = ?
             WHERE gt.user_id = ?
               AND gt.track_type = 'exam'
               AND (ts.subject_id IS NOT NULL OR es.subject_id IS NOT NULL)
             ORDER BY gt.updated_at DESC`
          )
          .all(subjectId, subjectId, scoped)
      : db
          .prepare(
            `SELECT DISTINCT gt.id, gt.track_type, gt.title,
                    COALESCE(ts.role_label, 'core') AS role_label
             FROM goal_tracks gt
             LEFT JOIN track_subjects ts ON ts.track_id = gt.id AND ts.subject_id = ?
             LEFT JOIN exam_sections es ON es.track_id = gt.id AND es.subject_id = ?
             WHERE gt.track_type = 'exam'
               AND (ts.subject_id IS NOT NULL OR es.subject_id IS NOT NULL)
             ORDER BY gt.updated_at DESC`
          )
          .all(subjectId, subjectId)
  ) as LinkedTrackBreadcrumb[];
  return rows;
}
