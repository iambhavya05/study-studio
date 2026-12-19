import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  createSubject,
  getSubject,
  listSubjects,
  LOCAL_GUEST_USER_ID,
  newId,
  nowIso,
  updateSubject,
} from "@/lib/db";
import { getActiveTxClient, getDbClient, type DbClient } from "@/lib/db/client";
import { errorResponse } from "@/lib/api-helpers";
import { EntityNotFoundError, withUserScope } from "@/lib/auth/guards";
import { isValidDomain } from "@/lib/domains";
import { getExamCatalogEntryBySlug } from "@/lib/exam/catalog";
import { hydrateCatalogSyllabusToTrack } from "@/lib/exam/syllabus-graph";
import {
  applyPastPaperWeightBoosts,
  buildHorizonRetentionPlan,
} from "@/lib/exam/horizon-retention";
import { resolveEffectiveTimezone } from "@/lib/clock/time-prefs";
import { seedTrackObjectiveHierarchy } from "@/lib/accountability/objectives";
import {
  persistTrackPrepPhases,
  seedDefaultAttemptWindows,
} from "@/lib/exam/prep-planner";
import { generateCadenceBlocks } from "@/lib/exam/cutoff-roi";
import { seedObjectivesFromSyllabus } from "@/lib/objectives-store";
import type {
  ExamCatalogEdge,
  ExamCatalogEntry,
  ExamCatalogNode,
  MultimodalIntakeResult,
  RetentionBlueprintPlan,
  ScoutedPaperLink,
  TopicWeightBoost,
} from "@/types/study-studio-v6-5";
import { parseSyllabusDeterministic } from "@/lib/syllabus-parser";
import type { DomainCategory, Subject, SubjectMode } from "@/lib/types";
import type {
  ExamMockAttempt,
  ExamSection,
  ExamStage,
  GoalTrack,
  GoalTrackStatus,
  GoalTrackType,
  MilestoneBadgeType,
  QuestionModality,
  ResearchApproach,
  ResearchApproachStatus,
  ScoringRules,
  StageKind,
  TimerMode,
  TrackMilestone,
  TrackSubjectLink,
  TrackVaultFile,
  WorkDeliverable,
  WorkDeliverableStatus,
} from "@/types/study-studio-v6";

const VALID_TRACK_TYPES = new Set<GoalTrackType>(["exam"]);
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
const VALID_APPROACH_STATUSES = new Set<ResearchApproachStatus>([
  "exploring",
  "active",
  "validated",
  "parked",
  "refuted",
]);
const VALID_DELIVERABLE_STATUSES = new Set<WorkDeliverableStatus>([
  "planned",
  "in_progress",
  "blocked_by_theory",
  "done",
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

interface SectionInput {
  section_key?: string;
  title?: string;
  modalities?: QuestionModality[];
  modalities_json?: string;
  question_count?: number | null;
  marks_weight?: number | null;
  section_duration_minutes?: number | null;
  scoring_rules?: Partial<ScoringRules>;
  scoring_rules_json?: string;
  is_optional?: boolean;
  is_exempt?: boolean;
  order_index?: number;
  subject_id?: string | null;
  subject_mapping?: {
    mode?: "create" | "link" | "none";
    existing_subject_id?: string | null;
    new_subject_title?: string;
    new_subject_objective?: string;
    domain_category?: DomainCategory;
    is_current_affairs?: boolean;
    syllabus_excerpt?: string;
  };
  create_subject?: {
    title?: string;
    objective?: string;
    domain_category?: DomainCategory;
    subject_mode?: SubjectMode;
    is_current_affairs?: boolean;
    syllabus_text?: string;
  };
}

interface StageInput {
  stage_key?: string;
  title?: string;
  stage_kind?: StageKind;
  stage_date?: string | null;
  duration_minutes?: number | null;
  timer_mode?: TimerMode;
  gate_rules?: Record<string, unknown>;
  gate_rules_json?: string;
  order_index?: number;
  sections?: SectionInput[];
}

interface SubjectLinkInput {
  subject_id?: string;
  role_label?: string;
  weight?: number;
  order_index?: number;
  is_current_affairs?: boolean;
  subject_mode?: SubjectMode;
  create_subject?: {
    title?: string;
    objective?: string;
    domain_category?: DomainCategory;
    subject_mode?: SubjectMode;
    is_current_affairs?: boolean;
    syllabus_text?: string;
  };
}

interface MilestoneInput {
  title?: string;
  event_date?: string;
  date_end?: string | null;
  badge_type?: MilestoneBadgeType;
  stage_id?: string | null;
  stage_index?: number | null;
  is_completed?: boolean;
  order_index?: number;
}

interface ApproachInput {
  title?: string;
  hypothesis?: string;
  methodology_markdown?: string;
  assumptions?: string[];
  assumptions_json?: string;
  findings_markdown?: string;
  status?: ResearchApproachStatus;
  order_index?: number;
}

interface DeliverableInput {
  title?: string;
  description?: string;
  required_subject_ids?: string[];
  required_subject_ids_json?: string;
  status?: WorkDeliverableStatus;
  due_date?: string | null;
  order_index?: number;
}

function safeSerializeJson(
  val: unknown,
  fallbackObj: unknown
): string {
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return JSON.stringify(fallbackObj);
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      return JSON.stringify(fallbackObj);
    }
  }
  if (val && typeof val === "object") {
    return JSON.stringify(val);
  }
  return JSON.stringify(fallbackObj);
}

function toFiniteOrNull(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

async function hydrateTrackBundle(trackId: string, scope: string | null) {
  const runHydrate = async (tx: DbClient) => {
    const track = await tx.queryOne<GoalTrack>(
      "SELECT * FROM goal_tracks WHERE id = ?",
      [trackId]
    );
    if (!track) {
      throw new EntityNotFoundError("Goal track not found.");
    }

    const stages = await tx.query<ExamStage>(
      "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC",
      [trackId]
    );

    const rawSections = await tx.query<RawSectionRow>(
      "SELECT * FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC",
      [trackId]
    );
    const sections: ExamSection[] = rawSections.map((r) => ({
      ...r,
      is_optional: Boolean(r.is_optional),
      is_exempt: Boolean(r.is_exempt),
    }));

    const rawMilestones = await tx.query<RawMilestoneRow>(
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

    const rawAttempts = await tx.query<RawAttemptRow>(
      "SELECT * FROM exam_mock_attempts WHERE track_id = ? ORDER BY created_at DESC",
      [trackId]
    );
    const attempts: ExamMockAttempt[] = rawAttempts.map((a) => ({
      ...a,
      qualified: a.qualified === null ? null : Boolean(a.qualified),
    }));

    const approaches = await tx.query<ResearchApproach>(
      "SELECT * FROM research_approaches WHERE track_id = ? ORDER BY order_index ASC",
      [trackId]
    );

    const vaultFiles = await tx.query<TrackVaultFile>(
      "SELECT * FROM track_vault_files WHERE track_id = ? ORDER BY created_at DESC",
      [trackId]
    );

    const deliverables = await tx.query<WorkDeliverable>(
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
  };

  if (getActiveTxClient()) {
    return runHydrate(await getDbClient());
  }
  const db = await getDbClient();
  return db.transaction(runHydrate);
}

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async ({ scope }) => {
      const db = await getDbClient();
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const trackTypeParam = req.nextUrl.searchParams.get("track_type");
      const statusParam = req.nextUrl.searchParams.get("status");

      const clauses: string[] = [];
      const params: unknown[] = [];
      if (scope && scope !== LOCAL_GUEST_USER_ID) {
        clauses.push("user_id = ?");
        params.push(effectiveUserId);
      }

      if (
        trackTypeParam &&
        VALID_TRACK_TYPES.has(trackTypeParam as GoalTrackType)
      ) {
        clauses.push("track_type = ?");
        params.push(trackTypeParam);
      } else {
        clauses.push("track_type = 'exam'");
      }
      if (
        statusParam &&
        VALID_TRACK_STATUSES.has(statusParam as GoalTrackStatus)
      ) {
        clauses.push("status = ?");
        params.push(statusParam);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const enriched = await db.transaction(async (tx) => {
        const tracks = await tx.query<GoalTrack>(
          `SELECT * FROM goal_tracks ${whereSql} ORDER BY updated_at DESC`,
          params
        );

        if (tracks.length === 0) {
          return [];
        }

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
        const approachesCountRows = await tx.query<{ track_id: string; cnt: number }>(
          `SELECT track_id, COUNT(*) AS cnt FROM research_approaches WHERE track_id IN (${ph}) GROUP BY track_id`,
          ids
        );
        const deliverablesCountRows = await tx.query<{ track_id: string; cnt: number }>(
          `SELECT track_id, COUNT(*) AS cnt FROM work_deliverables WHERE track_id IN (${ph}) GROUP BY track_id`,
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
          const enrichedLink: TrackSubjectLink = {
            ...l,
            subject_title: s?.title,
            subject_mode: s?.subject_mode,
            study_percent: s?.study_percent,
            verified_percent: s?.verified_percent,
          };
          const arr = linksByTrack.get(l.track_id) ?? [];
          arr.push(enrichedLink);
          linksByTrack.set(l.track_id, arr);
        }

        const stageCounts = new Map(
          stagesCountRows.map((r) => [r.track_id, Number(r.cnt ?? 0)])
        );
        const sectionCounts = new Map(
          sectionsCountRows.map((r) => [r.track_id, Number(r.cnt ?? 0)])
        );
        const milestoneMap = new Map(milestonesRows.map((r) => [r.track_id, r]));
        const attemptCounts = new Map(
          attemptsCountRows.map((r) => [r.track_id, Number(r.cnt ?? 0)])
        );
        const approachCounts = new Map(
          approachesCountRows.map((r) => [r.track_id, Number(r.cnt ?? 0)])
        );
        const deliverableCounts = new Map(
          deliverablesCountRows.map((r) => [r.track_id, Number(r.cnt ?? 0)])
        );

        return tracks.map((t) => {
          const m = milestoneMap.get(t.id);
          const links = linksByTrack.get(t.id) ?? [];
          return {
            ...t,
            stagesCount: stageCounts.get(t.id) ?? 0,
            sectionsCount: sectionCounts.get(t.id) ?? 0,
            milestonesCount: Number(m?.total_cnt ?? 0),
            completedMilestonesCount: Number(m?.done_cnt ?? 0),
            attemptsCount: attemptCounts.get(t.id) ?? 0,
            approachesCount: approachCounts.get(t.id) ?? 0,
            deliverablesCount: deliverableCounts.get(t.id) ?? 0,
            subjectLinks: links,
          };
        });
      });

      return NextResponse.json({ tracks: enriched });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

const MAX_TRACK_PAYLOAD_BYTES = 4 * 1024 * 1024;
const MAX_TRACK_STAGES = 25;
const MAX_TRACK_MILESTONES = 120;
const MAX_TRACK_APPROACHES = 60;
const MAX_TRACK_DELIVERABLES = 120;

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const contentLength = Number(req.headers.get("content-length") || "0");
      if (
        Number.isFinite(contentLength) &&
        contentLength > MAX_TRACK_PAYLOAD_BYTES
      ) {
        return NextResponse.json(
          {
            error: "Track payload is too large (max 4 MB).",
            code: "PAYLOAD_TOO_LARGE",
          },
          { status: 413 }
        );
      }

      const rawBodyText = await req.text();
      if (Buffer.byteLength(rawBodyText, "utf8") > MAX_TRACK_PAYLOAD_BYTES) {
        return NextResponse.json(
          {
            error: "Track payload is too large (max 4 MB).",
            code: "PAYLOAD_TOO_LARGE",
          },
          { status: 413 }
        );
      }

      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBodyText);
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON body.", code: "VALIDATION_ERROR" },
          { status: 400 }
        );
      }
      if (
        !parsedBody ||
        typeof parsedBody !== "object" ||
        Array.isArray(parsedBody)
      ) {
        return NextResponse.json(
          { error: "Request body must be a JSON object.", code: "VALIDATION_ERROR" },
          { status: 400 }
        );
      }

      const body = parsedBody as {
        track_type?: string;
        title?: string;
        objective_statement?: string;
        target_date?: string | null;
        daily_minutes?: number;
        config?: Record<string, unknown>;
        config_json?: string | Record<string, unknown>;
        status?: string;
        stages?: StageInput[];
        subject_links?: SubjectLinkInput[];
        subjectLinks?: SubjectLinkInput[];
        linked_subject_ids?: string[];
        subject_ids?: string[];
        new_subjects?: {
          title?: string;
          objective?: string;
          domain_category?: DomainCategory;
          subject_mode?: SubjectMode;
          is_current_affairs?: boolean;
          role_label?: string;
          weight?: number;
        }[];
        milestones?: MilestoneInput[];
        approaches?: ApproachInput[];
        deliverables?: DeliverableInput[];
        catalog_slug?: string;
        catalogSlug?: string;
        catalog_entry?: ExamCatalogEntry | null;
        catalogEntry?: ExamCatalogEntry | null;
        custom_nodes?: ExamCatalogNode[];
        customNodes?: ExamCatalogNode[];
        custom_edges?: ExamCatalogEdge[];
        customEdges?: ExamCatalogEdge[];
        retention_plan?: RetentionBlueprintPlan | null;
        retentionPlan?: RetentionBlueprintPlan | null;
        intake_upload_ids?: string[];
        intakeUploadIds?: string[];
        intake_results?: MultimodalIntakeResult[];
        intakeResults?: MultimodalIntakeResult[];
        topic_weight_boosts?: TopicWeightBoost[];
        topicWeightBoosts?: TopicWeightBoost[];
        past_paper_links?: ScoutedPaperLink[];
        pastPaperLinks?: ScoutedPaperLink[];
      };

      const trackType: GoalTrackType =
        typeof body.track_type === "string" &&
        VALID_TRACK_TYPES.has(body.track_type as GoalTrackType)
          ? (body.track_type as GoalTrackType)
          : body.track_type === undefined
            ? "exam"
            : (() => {
                throw Object.assign(
                  new Error(
                    "Invalid track_type. Only 'exam' tracks are supported."
                  ),
                  { status: 400, code: "VALIDATION_ERROR" }
                );
              })();

      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title) {
        return NextResponse.json(
          { error: "Track title is required.", code: "VALIDATION_ERROR" },
          { status: 400 }
        );
      }
      if (title.length > 200) {
        return NextResponse.json(
          {
            error: "Track title must be 200 characters or fewer.",
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }

      const status: GoalTrackStatus =
        typeof body.status === "string" &&
        VALID_TRACK_STATUSES.has(body.status as GoalTrackStatus)
          ? (body.status as GoalTrackStatus)
          : "active";

      const dailyMinutes = Math.min(
        1440,
        Math.max(
          5,
          Math.round(toFiniteOrNull(body.daily_minutes) ?? 120)
        )
      );
      const targetDate =
        typeof body.target_date === "string" && body.target_date.trim()
          ? body.target_date.trim()
          : null;
      const objectiveStatement =
        typeof body.objective_statement === "string"
          ? body.objective_statement.trim()
          : "";

      const configRaw =
        body.config_json !== undefined ? body.config_json : body.config ?? {};
      const configJson = safeSerializeJson(configRaw, {});
      let parsedConfigObj: Record<string, unknown> = {};
      try {
        parsedConfigObj = JSON.parse(configJson) as Record<string, unknown>;
      } catch {
        parsedConfigObj = {};
      }

      const stageInputs = Array.isArray(body.stages) ? body.stages : [];
      if (stageInputs.length > MAX_TRACK_STAGES) {
        return NextResponse.json(
          {
            error: `Too many stages (max ${MAX_TRACK_STAGES}).`,
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }
      if (
        Array.isArray(body.milestones) &&
        body.milestones.length > MAX_TRACK_MILESTONES
      ) {
        return NextResponse.json(
          {
            error: `Too many milestones (max ${MAX_TRACK_MILESTONES}).`,
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }
      if (
        Array.isArray(body.approaches) &&
        body.approaches.length > MAX_TRACK_APPROACHES
      ) {
        return NextResponse.json(
          {
            error: `Too many approaches (max ${MAX_TRACK_APPROACHES}).`,
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }
      if (
        Array.isArray(body.deliverables) &&
        body.deliverables.length > MAX_TRACK_DELIVERABLES
      ) {
        return NextResponse.json(
          {
            error: `Too many deliverables (max ${MAX_TRACK_DELIVERABLES}).`,
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }
      const linkInputs: SubjectLinkInput[] = [
        ...(Array.isArray(body.subject_links) ? body.subject_links : []),
        ...(Array.isArray(body.subjectLinks) ? body.subjectLinks : []),
      ];
      const shorthandIds = [
        ...(Array.isArray(body.linked_subject_ids)
          ? body.linked_subject_ids
          : []),
        ...(Array.isArray(body.subject_ids) ? body.subject_ids : []),
      ].filter((id): id is string => typeof id === "string" && id.trim().length > 0);
      for (const sid of shorthandIds) {
        if (!linkInputs.some((l) => l.subject_id === sid)) {
          linkInputs.push({ subject_id: sid });
        }
      }
      if (Array.isArray(body.new_subjects)) {
        for (const ns of body.new_subjects) {
          if (ns?.title?.trim()) {
            linkInputs.push({
              role_label: ns.role_label || "core",
              weight: ns.weight ?? 1.0,
              is_current_affairs:
                ns.is_current_affairs === true ||
                ns.subject_mode === "current_affairs",
              subject_mode: ns.subject_mode,
              create_subject: ns,
            });
          }
        }
      }

      // Pre-verify ownership of every referenced existing subject
      const referencedIds = new Set<string>();
      for (const st of stageInputs) {
        for (const sec of st.sections ?? []) {
          if (sec.subject_id) referencedIds.add(sec.subject_id);
          if (
            sec.subject_mapping?.mode === "link" &&
            sec.subject_mapping.existing_subject_id
          ) {
            referencedIds.add(sec.subject_mapping.existing_subject_id);
          }
        }
      }
      for (const l of linkInputs) {
        if (l.subject_id) referencedIds.add(l.subject_id);
      }
      for (const d of body.deliverables ?? []) {
        if (Array.isArray(d.required_subject_ids)) {
          for (const sid of d.required_subject_ids) {
            if (typeof sid === "string" && sid.trim()) referencedIds.add(sid);
          }
        }
      }
      const db = await getDbClient();
      const trackId = newId();
      const ts = nowIso();

      const requestedCatalogSlug =
        typeof body.catalogSlug === "string"
          ? body.catalogSlug.trim()
          : typeof body.catalog_slug === "string"
            ? body.catalog_slug.trim()
            : typeof parsedConfigObj.catalogSlug === "string"
              ? parsedConfigObj.catalogSlug.trim()
              : "";
      const effectiveCatalogEntry: ExamCatalogEntry | undefined =
        (body.catalogEntry ?? body.catalog_entry) ||
        (requestedCatalogSlug
          ? getExamCatalogEntryBySlug(requestedCatalogSlug) ?? undefined
          : undefined);
      const customNodes = Array.isArray(body.customNodes)
        ? body.customNodes
        : Array.isArray(body.custom_nodes)
          ? body.custom_nodes
          : undefined;
      const customEdges = Array.isArray(body.customEdges)
        ? body.customEdges
        : Array.isArray(body.custom_edges)
          ? body.custom_edges
          : undefined;

      const rawTopicBoosts = Array.isArray(body.topicWeightBoosts)
        ? body.topicWeightBoosts
        : Array.isArray(body.topic_weight_boosts)
          ? body.topic_weight_boosts
          : Array.isArray(parsedConfigObj.topicWeightBoosts)
            ? (parsedConfigObj.topicWeightBoosts as TopicWeightBoost[])
            : [];
      const rawPastPaperLinks = Array.isArray(body.pastPaperLinks)
        ? body.pastPaperLinks
        : Array.isArray(body.past_paper_links)
          ? body.past_paper_links
          : Array.isArray(parsedConfigObj.pastPaperLinks)
            ? (parsedConfigObj.pastPaperLinks as ScoutedPaperLink[])
            : [];
      const intakeUploadIds = (
        Array.isArray(body.intakeUploadIds)
          ? body.intakeUploadIds
          : Array.isArray(body.intake_upload_ids)
            ? body.intake_upload_ids
            : []
      ).filter((id): id is string => typeof id === "string" && id.trim().length > 0);
      const inlineIntakeResults = Array.isArray(body.intakeResults)
        ? body.intakeResults
        : Array.isArray(body.intake_results)
          ? body.intake_results
          : [];

      const mergedBoosts: TopicWeightBoost[] = [...rawTopicBoosts];
      for (const item of inlineIntakeResults) {
        if (Array.isArray(item?.topicWeightBoosts)) {
          mergedBoosts.push(...item.topicWeightBoosts);
        }
      }

      const boostedCatalogEntry: ExamCatalogEntry | undefined =
        effectiveCatalogEntry && mergedBoosts.length > 0
          ? {
              ...effectiveCatalogEntry,
              nodes: applyPastPaperWeightBoosts(
                effectiveCatalogEntry.nodes,
                mergedBoosts
              ),
            }
          : effectiveCatalogEntry;
      const boostedCustomNodes: ExamCatalogNode[] | undefined =
        customNodes && mergedBoosts.length > 0
          ? applyPastPaperWeightBoosts(customNodes, mergedBoosts)
          : customNodes;

      const planSourceNodes =
        boostedCustomNodes && boostedCustomNodes.length > 0
          ? boostedCustomNodes
          : boostedCatalogEntry?.nodes ?? [];
      const providedRetentionPlan = body.retentionPlan ?? body.retention_plan;

      const { hydrated, syllabusHydrated } = await db.transaction(async (tx) => {
        for (const sid of referencedIds) {
          const found = await getSubject(sid, scope);
          if (!found) {
            throw new EntityNotFoundError(
              `Referenced study subject (${sid}) was not found.`
            );
          }
        }

        const clockPrefRow =
          (await tx.queryOne<{ timezone?: string }>(
            "SELECT timezone FROM user_clock_preferences WHERE user_id = ? LIMIT 1",
            [effectiveUserId]
          )) ?? undefined;
        const resolvedTimezone = resolveEffectiveTimezone(
          clockPrefRow?.timezone || "auto"
        );

        const retentionPlan: RetentionBlueprintPlan | null =
          trackType === "exam"
            ? providedRetentionPlan && typeof providedRetentionPlan === "object"
              ? providedRetentionPlan
              : buildHorizonRetentionPlan({
                  anchorIsoNow: ts,
                  timezone: resolvedTimezone,
                  targetDate,
                  stages: stageInputs.map((st, idx) => ({
                    title: (st.title || `Stage ${idx + 1}`).trim(),
                    stageDate: st.stage_date ?? null,
                    stageKind: st.stage_kind,
                  })),
                  milestones: Array.isArray(body.milestones)
                    ? body.milestones
                        .filter((m) => m?.title && m?.event_date)
                        .map((m) => ({
                          title: m.title!.trim(),
                          eventDate: m.event_date!.trim(),
                        }))
                    : [],
                  nodes: planSourceNodes.map((n) => ({
                    title: n.title,
                    weight: n.weight,
                    nodeKey: n.node_key,
                  })),
                  topicWeightBoosts: mergedBoosts,
                  category: effectiveCatalogEntry?.category,
                  catalogSlug:
                    requestedCatalogSlug || effectiveCatalogEntry?.slug || null,
                })
            : null;

        const enrichedConfigObj: Record<string, unknown> = {
          ...parsedConfigObj,
          ...(rawPastPaperLinks.length > 0
            ? { pastPaperLinks: rawPastPaperLinks }
            : {}),
          ...(mergedBoosts.length > 0
            ? { topicWeightBoosts: mergedBoosts }
            : {}),
          ...(retentionPlan ? { retentionPlan } : {}),
        };
        const finalConfigJson = JSON.stringify(enrichedConfigObj);

        let localSyllabusHydrated: {
          createdNodes: number;
          createdEdges: number;
          createdStageTargets: number;
        } | null = null;

        await tx.execute(
          `INSERT INTO goal_tracks (
            id, user_id, track_type, title, objective_statement,
            target_date, daily_minutes, config_json, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            trackId,
            effectiveUserId,
            trackType,
            title,
            objectiveStatement,
            targetDate,
            dailyMinutes,
            finalConfigJson,
            status,
            ts,
            ts,
          ]
        );

        if (intakeUploadIds.length > 0) {
          const linkUploadSql = `UPDATE blueprint_intake_uploads
             SET track_id = ?
             WHERE id = ? AND (track_id IS NULL OR track_id = ?)`;
          for (const uploadId of intakeUploadIds) {
            await tx.execute(linkUploadSql, [trackId, uploadId, trackId]);
          }
        }
        if (inlineIntakeResults.length > 0) {
          const insertIntakeSql = `INSERT INTO blueprint_intake_uploads (
              id, track_id, intake_kind, source_type, file_name, source_url, extracted_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
          for (const item of inlineIntakeResults) {
            if (!item || item.intakeId) continue;
            const kind =
              item.intakeKind === "past_paper" ||
              item.intakeKind === "timetable" ||
              item.intakeKind === "notification"
                ? item.intakeKind
                : "syllabus";
            const srcType =
              item.sourceType === "image" ||
              item.sourceType === "pdf" ||
              item.sourceType === "url"
                ? item.sourceType
                : "text";
            await tx.execute(insertIntakeSql, [
              newId(),
              trackId,
              kind,
              srcType,
              item.fileName ?? null,
              item.sourceUrl ?? null,
              JSON.stringify(item),
              ts,
            ]);
          }
        }

        const upsertTrackSubjectSql = `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(track_id, subject_id) DO UPDATE SET
             role_label = excluded.role_label,
             weight = excluded.weight`;
        let linkOrderCounter = 0;
        let hasCaSubject = false;

        const createOrUpdateLinkedSubject = async (params: {
          mode: "create" | "link";
          existingId?: string | null;
          title?: string;
          objective?: string;
          domain?: DomainCategory;
          isCa?: boolean;
          syllabusText?: string;
          roleLabel?: string;
          weight?: number;
        }): Promise<string | null> => {
          const isCa = Boolean(params.isCa);
          if (params.mode === "link" && params.existingId) {
            const existing = await getSubject(params.existingId, scope);
            if (!existing) {
              throw new EntityNotFoundError("Linked subject not found.");
            }
            if (isCa && existing.subject_mode !== "current_affairs") {
              await updateSubject(existing.id, {
                subject_mode: "current_affairs",
              });
            }
            if (isCa || existing.subject_mode === "current_affairs") {
              hasCaSubject = true;
            }
            await tx.execute(upsertTrackSubjectSql, [
              newId(),
              trackId,
              existing.id,
              (params.roleLabel || existing.title || "core").slice(0, 120),
              toFiniteOrNull(params.weight) ?? 1.0,
              linkOrderCounter++,
            ]);
            return existing.id;
          }

          if (params.mode === "create") {
            const subjTitle = (params.title || "").trim();
            if (!subjTitle) return null;
            const subjObj =
              (params.objective || "").trim() ||
              `Master ${subjTitle} for ${title}.`;
            const domain: DomainCategory = isValidDomain(params.domain)
              ? params.domain
              : "other";
            const rawSyllabus = (params.syllabusText || "").trim();
            const parsedSyllabus = rawSyllabus
              ? parseSyllabusDeterministic(rawSyllabus, {
                  subjectTitle: subjTitle,
                  subjectObjective: subjObj,
                })
              : null;

            const createdSubj = await createSubject({
              title: subjTitle,
              objective: subjObj,
              domain_category: domain,
              subject_mode: isCa ? "current_affairs" : "standard",
              syllabus_text: rawSyllabus || null,
              syllabus_meta_json: parsedSyllabus
                ? JSON.stringify(parsedSyllabus)
                : null,
              user_id: scope,
            });
            if (parsedSyllabus && parsedSyllabus.parts.length > 0) {
              await seedObjectivesFromSyllabus(createdSubj.id, parsedSyllabus, {
                replaceExisting: true,
              });
            }
            if (isCa) {
              hasCaSubject = true;
            }
            await tx.execute(upsertTrackSubjectSql, [
              newId(),
              trackId,
              createdSubj.id,
              (params.roleLabel || subjTitle || "core").slice(0, 120),
              toFiniteOrNull(params.weight) ?? 1.0,
              linkOrderCounter++,
            ]);
            return createdSubj.id;
          }
          return null;
        };

        const insertStageSql = `INSERT INTO exam_stages (
            id, track_id, title, stage_kind, stage_date, duration_minutes, timer_mode, gate_rules_json, order_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
        const insertSectionSql = `INSERT INTO exam_sections (
            id, track_id, stage_id, subject_id, title, modalities_json,
            question_count, marks_weight, section_duration_minutes,
            scoring_rules_json, is_optional, is_exempt, order_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

        const createdStageIds: string[] = [];
        const stageIdByKey: Record<string, string> = {};
        const subjectIdBySectionKey: Record<string, string> = {};
        const seededStages: Array<{
          id: string;
          title: string;
          stage_kind: string;
          stage_date: string | null;
          duration_minutes: number | null;
          gate_rules_json: string;
          order_index: number;
        }> = [];
        const seededSections: Array<{
          id: string;
          stage_id: string;
          marks_weight: number | null;
          scoring_rules_json: string;
        }> = [];

        for (let sIdx = 0; sIdx < stageInputs.length; sIdx++) {
          const st = stageInputs[sIdx];
          const stageId = newId();
          createdStageIds.push(stageId);
          const catalogStage = effectiveCatalogEntry?.stages?.[sIdx];
          const stageKey =
            (st.stage_key || catalogStage?.stage_key || "").trim();
          if (stageKey) {
            stageIdByKey[stageKey] = stageId;
          }

          const stageTitle = (st.title || `Stage ${sIdx + 1}`).trim();
          const stageKind: StageKind =
            st.stage_kind && VALID_STAGE_KINDS.has(st.stage_kind)
              ? st.stage_kind
              : "objective";
          const stageDate =
            typeof st.stage_date === "string" && st.stage_date.trim()
              ? st.stage_date.trim()
              : null;
          const durationMins = toFiniteOrNull(st.duration_minutes);
          const timerMode: TimerMode =
            st.timer_mode && VALID_TIMER_MODES.has(st.timer_mode)
              ? st.timer_mode
              : "combined";
          const gateRulesJson = safeSerializeJson(
            st.gate_rules_json ?? st.gate_rules,
            { counts_toward_merit: true }
          );
          const stageOrderIdx = toFiniteOrNull(st.order_index) ?? sIdx;

          await tx.execute(insertStageSql, [
            stageId,
            trackId,
            stageTitle,
            stageKind,
            stageDate,
            durationMins,
            timerMode,
            gateRulesJson,
            stageOrderIdx,
          ]);
          seededStages.push({
            id: stageId,
            title: stageTitle,
            stage_kind: stageKind,
            stage_date: stageDate,
            duration_minutes: durationMins,
            gate_rules_json: gateRulesJson,
            order_index: stageOrderIdx,
          });

          const secs = Array.isArray(st.sections) ? st.sections : [];
          for (let secIdx = 0; secIdx < secs.length; secIdx++) {
            const sec = secs[secIdx];
            const secTitle = (sec.title || `Section ${secIdx + 1}`).trim();
            let resolvedSubjectId: string | null = null;

            const map = sec.subject_mapping;
            if (map?.mode === "link" && map.existing_subject_id) {
              resolvedSubjectId = await createOrUpdateLinkedSubject({
                mode: "link",
                existingId: map.existing_subject_id,
                isCa: map.is_current_affairs,
                roleLabel: secTitle,
                weight: sec.marks_weight ?? 1.0,
              });
            } else if (map?.mode === "create") {
              resolvedSubjectId = await createOrUpdateLinkedSubject({
                mode: "create",
                title: map.new_subject_title || secTitle,
                objective: map.new_subject_objective,
                domain: map.domain_category,
                isCa: map.is_current_affairs,
                syllabusText: map.syllabus_excerpt,
                roleLabel: secTitle,
                weight: sec.marks_weight ?? 1.0,
              });
            } else if (sec.create_subject?.title) {
              resolvedSubjectId = await createOrUpdateLinkedSubject({
                mode: "create",
                title: sec.create_subject.title,
                objective: sec.create_subject.objective,
                domain: sec.create_subject.domain_category,
                isCa:
                  sec.create_subject.is_current_affairs === true ||
                  sec.create_subject.subject_mode === "current_affairs",
                syllabusText: sec.create_subject.syllabus_text,
                roleLabel: secTitle,
                weight: sec.marks_weight ?? 1.0,
              });
            } else if (sec.subject_id) {
              resolvedSubjectId = await createOrUpdateLinkedSubject({
                mode: "link",
                existingId: sec.subject_id,
                roleLabel: secTitle,
                weight: sec.marks_weight ?? 1.0,
              });
            }

            const catalogSec =
              effectiveCatalogEntry?.stages?.[sIdx]?.sections?.[secIdx];
            const sectionKey =
              (sec.section_key || catalogSec?.section_key || "").trim();
            if (resolvedSubjectId && sectionKey) {
              subjectIdBySectionKey[sectionKey] = resolvedSubjectId;
            }

            let modalitiesArr: QuestionModality[] = ["mcq_single"];
            if (Array.isArray(sec.modalities) && sec.modalities.length > 0) {
              const filtered = sec.modalities.filter((m) =>
                VALID_MODALITIES.has(m)
              );
              if (filtered.length > 0) modalitiesArr = filtered;
            } else if (typeof sec.modalities_json === "string") {
              try {
                const parsed = JSON.parse(sec.modalities_json) as unknown[];
                const filtered = parsed.filter(
                  (m): m is QuestionModality =>
                    typeof m === "string" &&
                    VALID_MODALITIES.has(m as QuestionModality)
                );
                if (filtered.length > 0) modalitiesArr = filtered;
              } catch {
                // fallback to default
              }
            }

            const scoringJson = safeSerializeJson(
              sec.scoring_rules_json ?? sec.scoring_rules,
              {
                correct_marks: 1,
                wrong_penalty: 0,
                blank_penalty: 0,
                partial_credit_rule: "all_or_nothing",
                scale_transform: "raw",
              }
            );

            const sectionId = newId();
            const marksWeightVal = toFiniteOrNull(sec.marks_weight);
            await tx.execute(insertSectionSql, [
              sectionId,
              trackId,
              stageId,
              resolvedSubjectId,
              secTitle,
              JSON.stringify(modalitiesArr),
              toFiniteOrNull(sec.question_count),
              marksWeightVal,
              toFiniteOrNull(sec.section_duration_minutes),
              scoringJson,
              sec.is_optional ? 1 : 0,
              sec.is_exempt ? 1 : 0,
              toFiniteOrNull(sec.order_index) ?? secIdx,
            ]);
            seededSections.push({
              id: sectionId,
              stage_id: stageId,
              marks_weight: marksWeightVal,
              scoring_rules_json: scoringJson,
            });
          }
        }

        for (const link of linkInputs) {
          if (link.create_subject?.title) {
            await createOrUpdateLinkedSubject({
              mode: "create",
              title: link.create_subject.title,
              objective: link.create_subject.objective,
              domain: link.create_subject.domain_category,
              isCa:
                link.is_current_affairs === true ||
                link.subject_mode === "current_affairs" ||
                link.create_subject.is_current_affairs === true ||
                link.create_subject.subject_mode === "current_affairs",
              syllabusText: link.create_subject.syllabus_text,
              roleLabel: link.role_label || "core",
              weight: link.weight ?? 1.0,
            });
          } else if (link.subject_id) {
            await createOrUpdateLinkedSubject({
              mode: "link",
              existingId: link.subject_id,
              isCa:
                link.is_current_affairs === true ||
                link.subject_mode === "current_affairs",
              roleLabel: link.role_label || "core",
              weight: link.weight ?? 1.0,
            });
          }
        }

        // If Exam Track enabled temporal Current Affairs stream without a mapped CA subject yet, scaffold one automatically
        if (
          trackType === "exam" &&
          parsedConfigObj.includeCurrentAffairs === true &&
          !hasCaSubject
        ) {
          await createOrUpdateLinkedSubject({
            mode: "create",
            title: `${title} — Current Affairs`,
            objective: `Daily temporal current affairs, issue threads, and date-range recall for ${title}.`,
            domain: "legal",
            isCa: true,
            roleLabel: "Current Affairs Stream",
            weight: 1.0,
          });
        }

        if (Array.isArray(body.milestones)) {
          const insertMilestoneSql = `INSERT INTO track_milestones (
              id, track_id, stage_id, title, event_date, date_end, badge_type, is_completed, order_index
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
          for (let mIdx = 0; mIdx < body.milestones.length; mIdx++) {
            const m = body.milestones[mIdx];
            if (!m?.title?.trim() || !m?.event_date?.trim()) continue;
            const resolvedStageId =
              m.stage_id ??
              (typeof m.stage_index === "number" &&
              createdStageIds[m.stage_index]
                ? createdStageIds[m.stage_index]
                : null);
            const badge: MilestoneBadgeType =
              m.badge_type && VALID_BADGE_TYPES.has(m.badge_type)
                ? m.badge_type
                : "milestone";
            await tx.execute(insertMilestoneSql, [
              newId(),
              trackId,
              resolvedStageId,
              m.title.trim(),
              m.event_date.trim(),
              typeof m.date_end === "string" && m.date_end.trim()
                ? m.date_end.trim()
                : null,
              badge,
              m.is_completed ? 1 : 0,
              toFiniteOrNull(m.order_index) ?? mIdx,
            ]);
          }
        }

        if (Array.isArray(body.approaches)) {
          const insertApproachSql = `INSERT INTO research_approaches (
              id, track_id, title, hypothesis, methodology_markdown,
              assumptions_json, findings_markdown, status, order_index, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
          for (let aIdx = 0; aIdx < body.approaches.length; aIdx++) {
            const ap = body.approaches[aIdx];
            if (!ap?.title?.trim()) continue;
            const apStatus: ResearchApproachStatus =
              ap.status && VALID_APPROACH_STATUSES.has(ap.status)
                ? ap.status
                : "exploring";
            const assumptionsJson = safeSerializeJson(
              ap.assumptions_json ?? ap.assumptions,
              []
            );
            await tx.execute(insertApproachSql, [
              newId(),
              trackId,
              ap.title.trim(),
              (ap.hypothesis || "").trim(),
              ap.methodology_markdown || "",
              assumptionsJson,
              ap.findings_markdown || "",
              apStatus,
              toFiniteOrNull(ap.order_index) ?? aIdx,
              ts,
              ts,
            ]);
          }
        }

        if (Array.isArray(body.deliverables)) {
          const insertDeliverableSql = `INSERT INTO work_deliverables (
              id, track_id, title, description, required_subject_ids_json,
              status, due_date, order_index, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
          for (let dIdx = 0; dIdx < body.deliverables.length; dIdx++) {
            const del = body.deliverables[dIdx];
            if (!del?.title?.trim()) continue;
            const delStatus: WorkDeliverableStatus =
              del.status && VALID_DELIVERABLE_STATUSES.has(del.status)
                ? del.status
                : "planned";
            const reqSubjsJson = safeSerializeJson(
              del.required_subject_ids_json ?? del.required_subject_ids,
              []
            );
            await tx.execute(insertDeliverableSql, [
              newId(),
              trackId,
              del.title.trim(),
              (del.description || "").trim(),
              reqSubjsJson,
              delStatus,
              typeof del.due_date === "string" && del.due_date.trim()
                ? del.due_date.trim()
                : null,
              toFiniteOrNull(del.order_index) ?? dIdx,
              ts,
            ]);
          }
        }

        if (
          boostedCatalogEntry ||
          (Array.isArray(boostedCustomNodes) && boostedCustomNodes.length > 0)
        ) {
          const res = await hydrateCatalogSyllabusToTrack(tx, {
            trackId,
            catalogEntry: boostedCatalogEntry,
            customNodes: boostedCustomNodes,
            customEdges,
            stageIdByKey,
            subjectIdBySectionKey,
          });
          localSyllabusHydrated = {
            createdNodes: res.createdNodes,
            createdEdges: res.createdEdges,
            createdStageTargets: res.createdStageTargets,
          };
        }

        if (trackType === "exam") {
          await seedTrackObjectiveHierarchy(tx, {
            trackId,
            trackTitle: title,
            objectiveStatement,
            targetDate,
            dailyMinutes,
            stages: seededStages,
            sections: seededSections,
            catalogEntry: effectiveCatalogEntry,
          });
          await seedDefaultAttemptWindows(
            {
              trackId,
              stages: seededStages,
            },
            tx
          );
          await persistTrackPrepPhases(
            {
              trackId,
              stages: seededStages,
              targetDate,
            },
            tx
          );
          await generateCadenceBlocks(
            {
              trackId,
              horizon: "all",
            },
            tx
          );
        }

        const hydratedBundle = await hydrateTrackBundle(trackId, scope);
        return {
          hydrated: hydratedBundle,
          syllabusHydrated: localSyllabusHydrated,
        };
      });

      return NextResponse.json(
        { ...hydrated, syllabusHydrated },
        { status: 201 }
      );
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
