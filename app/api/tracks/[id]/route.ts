import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  createSubject,
  getSubject,
  newId,
  nowIso,
  updateSubject,
  VAULT_DIR,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { errorResponse } from "@/lib/api-helpers";
import { EntityNotFoundError, withTrackAccess } from "@/lib/auth/guards";
import { isValidDomain } from "@/lib/domains";
import type { DomainCategory, Subject, SubjectMode } from "@/lib/types";
import type {
  ExamMockAttempt,
  ExamSection,
  ExamStage,
  GoalTrack,
  GoalTrackStatus,
  MilestoneBadgeType,
  QuestionModality,
  ResearchApproach,
  ScoringRules,
  StageKind,
  TimerMode,
  TrackMilestone,
  TrackSubjectLink,
  TrackVaultFile,
  WorkDeliverable,
} from "@/types/study-studio-v6";

const VALID_TRACK_STATUSES = new Set<GoalTrackStatus>([
  "active",
  "completed",
  "archived",
]);
const VALID_STAGE_KINDS = new Set<StageKind>([
  "objective",
  "subjective",
  "hybrid",
  "adaptive",
  "language_multimodal",
  "oral_viva",
  "practical_training",
]);
const VALID_TIMER_MODES = new Set<TimerMode>([
  "combined",
  "strict_sectional_lock",
  "per_module_adaptive",
  "multi_day_periods",
  "untimed_log",
]);
const VALID_MODALITIES = new Set<QuestionModality>([
  "mcq_single",
  "mcq_multi_partial",
  "numerical_tolerance",
  "passage_case_set",
  "matrix_match",
  "written_short",
  "written_essay",
  "listening_audio",
  "speaking_recorded",
  "oral_interview_viva",
]);
const VALID_BADGE_TYPES = new Set<MilestoneBadgeType>([
  "official",
  "expected",
  "milestone",
  "deliverable",
  "personal",
]);

interface RawMilestoneRow {
  id: string;
  track_id: string;
  stage_id: string | null;
  title: string;
  event_date: string;
  date_end: string | null;
  badge_type: MilestoneBadgeType;
  is_completed: number;
  order_index: number;
}

interface RawSectionRow {
  id: string;
  track_id: string;
  stage_id: string;
  subject_id: string | null;
  title: string;
  modalities_json: string;
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes: number | null;
  scoring_rules_json: string;
  is_optional: number;
  is_exempt: number;
  order_index: number;
}

interface RawAttemptRow {
  id: string;
  user_id: string;
  track_id: string;
  stage_id: string | null;
  mode: ExamMockAttempt["mode"];
  raw_score: number | null;
  scaled_score: number | null;
  max_score: number | null;
  qualified: number | null;
  section_breakdown_json: string;
  responses_json: string;
  duration_used_sec: number | null;
  created_at: string;
}

function toFiniteOrNull(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function safeParseObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

async function hydrateTrackBundle(trackId: string, scope: string | null) {
  const db = await getDbClient();
  const track = await db.queryOne<GoalTrack>(
    "SELECT * FROM goal_tracks WHERE id = ?",
    [trackId]
  );
  if (!track) {
    throw new EntityNotFoundError("Goal track not found.");
  }

  const stages = await db.query<ExamStage>(
    "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC",
    [trackId]
  );

  const rawSections = await db.query<RawSectionRow>(
    "SELECT * FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC",
    [trackId]
  );
  const sections: ExamSection[] = rawSections.map((r) => ({
    ...r,
    is_optional: Boolean(r.is_optional),
    is_exempt: Boolean(r.is_exempt),
  }));

  const rawMilestones = await db.query<RawMilestoneRow>(
    "SELECT * FROM track_milestones WHERE track_id = ? ORDER BY event_date ASC, order_index ASC",
    [trackId]
  );
  const milestones: TrackMilestone[] = rawMilestones.map((m) => ({
    ...m,
    is_completed: Boolean(m.is_completed),
  }));

  const rawLinks = await db.query<TrackSubjectLink>(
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

  const rawAttempts = await db.query<RawAttemptRow>(
    "SELECT * FROM exam_mock_attempts WHERE track_id = ? ORDER BY created_at DESC",
    [trackId]
  );
  const attempts: ExamMockAttempt[] = rawAttempts.map((a) => ({
    ...a,
    qualified: a.qualified === null ? null : Boolean(a.qualified),
  }));

  const approaches = await db.query<ResearchApproach>(
    "SELECT * FROM research_approaches WHERE track_id = ? ORDER BY order_index ASC",
    [trackId]
  );

  const vaultFiles = await db.query<TrackVaultFile>(
    "SELECT * FROM track_vault_files WHERE track_id = ? ORDER BY created_at DESC",
    [trackId]
  );

  const deliverables = await db.query<WorkDeliverable>(
    "SELECT * FROM work_deliverables WHERE track_id = ? ORDER BY order_index ASC",
    [trackId]
  );

  return {
    track,
    stages,
    sections,
    milestones,
    subjectLinks,
    subjects,
    attempts,
    approaches,
    vaultFiles,
    deliverables,
  };
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async ({ scope }) =>
      NextResponse.json(await hydrateTrackBundle(id, scope))
    );
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async ({ scope, track }) => {
      const body = (await req.json()) as {
        title?: string;
        objective_statement?: string;
        target_date?: string | null;
        daily_minutes?: number;
        status?: string;
        config?: Record<string, unknown>;
        config_json?: string | Record<string, unknown>;
        toggleMilestone?: { id: string; is_completed: boolean };
        addMilestone?: {
          title: string;
          event_date: string;
          date_end?: string | null;
          badge_type?: MilestoneBadgeType;
          stage_id?: string | null;
        };
        updateMilestone?: {
          id: string;
          title?: string;
          event_date?: string;
          date_end?: string | null;
          badge_type?: MilestoneBadgeType;
          is_completed?: boolean;
        };
        deleteMilestoneId?: string;
        toggleSectionExemption?: {
          section_id?: string;
          id?: string;
          is_exempt: boolean;
        };
        section_exemptions?: { section_id: string; is_exempt: boolean }[];
        updateSection?: {
          id: string;
          title?: string;
          is_exempt?: boolean;
          is_optional?: boolean;
          subject_id?: string | null;
          modalities?: QuestionModality[];
          scoring_rules?: Partial<ScoringRules>;
          question_count?: number | null;
          marks_weight?: number | null;
          section_duration_minutes?: number | null;
        };
        updateStage?: {
          id: string;
          title?: string;
          stage_kind?: StageKind;
          stage_date?: string | null;
          duration_minutes?: number | null;
          timer_mode?: TimerMode;
          gate_rules?: Record<string, unknown>;
        };
        linkSubject?: {
          subject_id: string;
          role_label?: string;
          weight?: number;
          is_current_affairs?: boolean;
        };
        createAndLinkSubject?: {
          title: string;
          objective?: string;
          domain_category?: DomainCategory;
          subject_mode?: SubjectMode;
          role_label?: string;
          weight?: number;
        };
        unlinkSubjectId?: string;
      };

      // Validate referenced subject IDs upfront
      if (body.linkSubject?.subject_id) {
        if (!(await getSubject(body.linkSubject.subject_id, scope))) {
          throw new EntityNotFoundError("Linked subject not found.");
        }
      }
      if (body.updateSection?.subject_id) {
        if (!(await getSubject(body.updateSection.subject_id, scope))) {
          throw new EntityNotFoundError("Section subject not found.");
        }
      }

      const db = await getDbClient();
      const ts = nowIso();

      await db.transaction(async (tx) => {
        const nextTitle =
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : track.title;
        const nextObjective =
          typeof body.objective_statement === "string"
            ? body.objective_statement.trim()
            : track.objective_statement;
        const nextTargetDate =
          body.target_date !== undefined
            ? typeof body.target_date === "string" && body.target_date.trim()
              ? body.target_date.trim()
              : null
            : track.target_date;
        const nextDailyMinutes =
          body.daily_minutes !== undefined
            ? Math.min(
                1440,
                Math.max(
                  5,
                  Math.round(
                    toFiniteOrNull(body.daily_minutes) ?? track.daily_minutes
                  )
                )
              )
            : track.daily_minutes;
        const nextStatus: GoalTrackStatus =
          typeof body.status === "string" &&
          VALID_TRACK_STATUSES.has(body.status as GoalTrackStatus)
            ? (body.status as GoalTrackStatus)
            : track.status;

        let nextConfigJson = track.config_json;
        if (typeof body.config_json === "string") {
          try {
            JSON.parse(body.config_json);
            nextConfigJson = body.config_json;
          } catch {
            // ignore invalid JSON string
          }
        } else if (
          body.config_json &&
          typeof body.config_json === "object" &&
          !Array.isArray(body.config_json)
        ) {
          nextConfigJson = JSON.stringify(body.config_json);
        } else if (
          body.config &&
          typeof body.config === "object" &&
          !Array.isArray(body.config)
        ) {
          const merged = {
            ...safeParseObject(track.config_json),
            ...body.config,
          };
          nextConfigJson = JSON.stringify(merged);
        }

        await tx.execute(
          `UPDATE goal_tracks
           SET title = ?, objective_statement = ?, target_date = ?,
               daily_minutes = ?, config_json = ?, status = ?, updated_at = ?
           WHERE id = ?`,
          [
            nextTitle,
            nextObjective,
            nextTargetDate,
            nextDailyMinutes,
            nextConfigJson,
            nextStatus,
            ts,
            id,
          ]
        );

        // Milestone inline toggle / CRUD
        if (body.toggleMilestone?.id) {
          await tx.execute(
            "UPDATE track_milestones SET is_completed = ? WHERE id = ? AND track_id = ?",
            [
              body.toggleMilestone.is_completed ? 1 : 0,
              body.toggleMilestone.id,
              id,
            ]
          );
        }

        if (body.addMilestone?.title?.trim() && body.addMilestone?.event_date?.trim()) {
          const maxOrdRow = await tx.queryOne<{ max_ord: number }>(
            "SELECT COALESCE(MAX(order_index), -1) AS max_ord FROM track_milestones WHERE track_id = ?",
            [id]
          );
          const badge: MilestoneBadgeType =
            body.addMilestone.badge_type &&
            VALID_BADGE_TYPES.has(body.addMilestone.badge_type)
              ? body.addMilestone.badge_type
              : "milestone";
          await tx.execute(
            `INSERT INTO track_milestones (
              id, track_id, stage_id, title, event_date, date_end, badge_type, is_completed, order_index
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
            [
              newId(),
              id,
              body.addMilestone.stage_id ?? null,
              body.addMilestone.title.trim(),
              body.addMilestone.event_date.trim(),
              body.addMilestone.date_end?.trim() || null,
              badge,
              Number(maxOrdRow?.max_ord ?? -1) + 1,
            ]
          );
        }

        if (body.updateMilestone?.id) {
          const existingM =
            (await tx.queryOne<RawMilestoneRow>(
              "SELECT * FROM track_milestones WHERE id = ? AND track_id = ?",
              [body.updateMilestone.id, id]
            )) ?? undefined;
          if (existingM) {
            const badge: MilestoneBadgeType =
              body.updateMilestone.badge_type &&
              VALID_BADGE_TYPES.has(body.updateMilestone.badge_type)
                ? body.updateMilestone.badge_type
                : existingM.badge_type;
            await tx.execute(
              `UPDATE track_milestones
               SET title = ?, event_date = ?, date_end = ?, badge_type = ?, is_completed = ?
               WHERE id = ? AND track_id = ?`,
              [
                body.updateMilestone.title?.trim() || existingM.title,
                body.updateMilestone.event_date?.trim() || existingM.event_date,
                body.updateMilestone.date_end !== undefined
                  ? body.updateMilestone.date_end
                  : existingM.date_end,
                badge,
                body.updateMilestone.is_completed !== undefined
                  ? body.updateMilestone.is_completed
                    ? 1
                    : 0
                  : existingM.is_completed,
                body.updateMilestone.id,
                id,
              ]
            );
          }
        }

        if (body.deleteMilestoneId) {
          await tx.execute(
            "DELETE FROM track_milestones WHERE id = ? AND track_id = ?",
            [body.deleteMilestoneId, id]
          );
        }

        // Section exemption toggles
        if (body.toggleSectionExemption) {
          const secId =
            body.toggleSectionExemption.section_id ||
            body.toggleSectionExemption.id;
          if (secId) {
            await tx.execute(
              "UPDATE exam_sections SET is_exempt = ? WHERE id = ? AND track_id = ?",
              [body.toggleSectionExemption.is_exempt ? 1 : 0, secId, id]
            );
          }
        }

        if (Array.isArray(body.section_exemptions)) {
          const updateExemptSql =
            "UPDATE exam_sections SET is_exempt = ? WHERE id = ? AND track_id = ?";
          for (const ex of body.section_exemptions) {
            if (ex?.section_id) {
              await tx.execute(updateExemptSql, [
                ex.is_exempt ? 1 : 0,
                ex.section_id,
                id,
              ]);
            }
          }
        }

        if (body.updateSection?.id) {
          const curSec =
            (await tx.queryOne<RawSectionRow>(
              "SELECT * FROM exam_sections WHERE id = ? AND track_id = ?",
              [body.updateSection.id, id]
            )) ?? undefined;
          if (curSec) {
            const nextSubjectId =
              body.updateSection.subject_id !== undefined
                ? body.updateSection.subject_id
                : curSec.subject_id;
            const nextModalitiesJson = Array.isArray(
              body.updateSection.modalities
            )
              ? JSON.stringify(
                  body.updateSection.modalities.filter((m) =>
                    VALID_MODALITIES.has(m)
                  )
                )
              : curSec.modalities_json;
            const nextScoringJson = body.updateSection.scoring_rules
              ? JSON.stringify({
                  ...safeParseObject(curSec.scoring_rules_json),
                  ...body.updateSection.scoring_rules,
                })
              : curSec.scoring_rules_json;
            await tx.execute(
              `UPDATE exam_sections
               SET title = ?, subject_id = ?, modalities_json = ?,
                   question_count = ?, marks_weight = ?, section_duration_minutes = ?,
                   scoring_rules_json = ?, is_optional = ?, is_exempt = ?
               WHERE id = ? AND track_id = ?`,
              [
                body.updateSection.title?.trim() || curSec.title,
                nextSubjectId,
                nextModalitiesJson,
                body.updateSection.question_count !== undefined
                  ? body.updateSection.question_count
                  : curSec.question_count,
                body.updateSection.marks_weight !== undefined
                  ? body.updateSection.marks_weight
                  : curSec.marks_weight,
                body.updateSection.section_duration_minutes !== undefined
                  ? body.updateSection.section_duration_minutes
                  : curSec.section_duration_minutes,
                nextScoringJson,
                body.updateSection.is_optional !== undefined
                  ? body.updateSection.is_optional
                    ? 1
                    : 0
                  : curSec.is_optional,
                body.updateSection.is_exempt !== undefined
                  ? body.updateSection.is_exempt
                    ? 1
                    : 0
                  : curSec.is_exempt,
                body.updateSection.id,
                id,
              ]
            );

            if (nextSubjectId) {
              await tx.execute(
                `INSERT OR IGNORE INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [
                  newId(),
                  id,
                  nextSubjectId,
                  body.updateSection.title?.trim() || curSec.title,
                  curSec.marks_weight ?? 1.0,
                  curSec.order_index,
                ]
              );
            }
          }
        }

        if (body.updateStage?.id) {
          const curStage =
            (await tx.queryOne<ExamStage>(
              "SELECT * FROM exam_stages WHERE id = ? AND track_id = ?",
              [body.updateStage.id, id]
            )) ?? undefined;
          if (curStage) {
            const nextKind =
              body.updateStage.stage_kind &&
              VALID_STAGE_KINDS.has(body.updateStage.stage_kind)
                ? body.updateStage.stage_kind
                : curStage.stage_kind;
            const nextTimer =
              body.updateStage.timer_mode &&
              VALID_TIMER_MODES.has(body.updateStage.timer_mode)
                ? body.updateStage.timer_mode
                : curStage.timer_mode;
            const nextGateJson = body.updateStage.gate_rules
              ? JSON.stringify({
                  ...safeParseObject(curStage.gate_rules_json),
                  ...body.updateStage.gate_rules,
                })
              : curStage.gate_rules_json;
            await tx.execute(
              `UPDATE exam_stages
               SET title = ?, stage_kind = ?, stage_date = ?, duration_minutes = ?, timer_mode = ?, gate_rules_json = ?
               WHERE id = ? AND track_id = ?`,
              [
                body.updateStage.title?.trim() || curStage.title,
                nextKind,
                body.updateStage.stage_date !== undefined
                  ? body.updateStage.stage_date
                  : curStage.stage_date,
                body.updateStage.duration_minutes !== undefined
                  ? body.updateStage.duration_minutes
                  : curStage.duration_minutes,
                nextTimer,
                nextGateJson,
                body.updateStage.id,
                id,
              ]
            );
          }
        }

        // Link existing subject
        if (body.linkSubject?.subject_id) {
          const subj = await getSubject(body.linkSubject.subject_id, scope);
          if (subj) {
            if (
              body.linkSubject.is_current_affairs === true &&
              subj.subject_mode !== "current_affairs"
            ) {
              await updateSubject(subj.id, { subject_mode: "current_affairs" });
            }
            const maxOrdRow = await tx.queryOne<{ max_ord: number }>(
              "SELECT COALESCE(MAX(order_index), -1) AS max_ord FROM track_subjects WHERE track_id = ?",
              [id]
            );
            await tx.execute(
              `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(track_id, subject_id) DO UPDATE SET
                 role_label = excluded.role_label,
                 weight = excluded.weight`,
              [
                newId(),
                id,
                subj.id,
                (body.linkSubject.role_label || subj.title || "core").slice(0, 120),
                toFiniteOrNull(body.linkSubject.weight) ?? 1.0,
                Number(maxOrdRow?.max_ord ?? -1) + 1,
              ]
            );
          }
        }

        // Create and link new subject
        if (body.createAndLinkSubject?.title?.trim()) {
          const sTitle = body.createAndLinkSubject.title.trim();
          const sObj =
            body.createAndLinkSubject.objective?.trim() ||
            `Study subject for ${nextTitle}`;
          const domain: DomainCategory = isValidDomain(
            body.createAndLinkSubject.domain_category
          )
            ? body.createAndLinkSubject.domain_category
            : "other";
          const createdSubj = await createSubject({
            title: sTitle,
            objective: sObj,
            domain_category: domain,
            subject_mode:
              body.createAndLinkSubject.subject_mode === "current_affairs"
                ? "current_affairs"
                : "standard",
            user_id: scope,
          });
          const maxOrdRow = await tx.queryOne<{ max_ord: number }>(
            "SELECT COALESCE(MAX(order_index), -1) AS max_ord FROM track_subjects WHERE track_id = ?",
            [id]
          );
          await tx.execute(
            `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
              newId(),
              id,
              createdSubj.id,
              (body.createAndLinkSubject.role_label || sTitle).slice(0, 120),
              toFiniteOrNull(body.createAndLinkSubject.weight) ?? 1.0,
              Number(maxOrdRow?.max_ord ?? -1) + 1,
            ]
          );
        }

        if (body.unlinkSubjectId) {
          await tx.execute(
            "DELETE FROM track_subjects WHERE track_id = ? AND subject_id = ?",
            [id, body.unlinkSubjectId]
          );
          await tx.execute(
            "UPDATE exam_sections SET subject_id = NULL WHERE track_id = ? AND subject_id = ?",
            [id, body.unlinkSubjectId]
          );
        }
      });

      return NextResponse.json(await hydrateTrackBundle(id, scope));
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async ({ effectiveUserId }) => {
      const db = await getDbClient();
      const res = await db.execute(
        "DELETE FROM goal_tracks WHERE id = ? AND user_id = ?",
        [id, effectiveUserId]
      );

      if (res.changes === 0) {
        return NextResponse.json(
          { error: "Goal track not found." },
          { status: 404 }
        );
      }

      const vaultRoot = path.resolve(VAULT_DIR);
      const trackVaultDir = path.resolve(vaultRoot, path.basename(id));
      if (
        trackVaultDir.startsWith(vaultRoot + path.sep) &&
        fs.existsSync(trackVaultDir)
      ) {
        fs.rmSync(trackVaultDir, { recursive: true, force: true });
      }

      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
