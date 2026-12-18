import { NextRequest, NextResponse, connection } from "next/server";
import { metric } from "@vercel/functions";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  DEFAULT_NLSAT_PART_B_TEMPLATES,
  ensureExamFkAnchors,
  gradeNlsatPartB,
  resolveExamProfileFromDb,
  scoreNlsatPartA,
  updateNodeMasteryWithFsrs,
  type NlsatPartAScoreItem,
  type NlsatPartBSubmission,
} from "@/lib/exam/nlsat-scorer";
import { generateVerifiedMCQs } from "@/lib/exam/question-verifier";
import type {
  AssessmentAttempt,
  ConfidenceLevel,
  ErrorCategory,
  ExamConfig,
  LearningNode,
  NlsatPartASummary,
  NlsatPartBItemResult,
  QuestionOrigin,
  QuestionVerificationStatus,
  SubjectiveTemplateDefault,
} from "@/lib/exam/types";

interface DbNodeRow {
  id: string;
  exam_profile_id: string;
  parent_id: string | null;
  kind: "knowledge" | "competency";
  section_key: string;
  title: string;
  description: string;
  exam_weightage: number;
  required_bloom_level: string;
  estimated_minutes: number;
  sort_order: number;
}

interface RawMockAttemptRow {
  id: string;
  user_id: string;
  track_id: string;
  stage_id: string | null;
  mode: "full_stage" | "sectional" | "adaptive_sim" | "ca_date_range";
  raw_score: number | null;
  scaled_score: number | null;
  max_score: number | null;
  qualified: number | null;
  section_breakdown_json: string;
  responses_json: string;
  duration_used_sec: number | null;
  created_at: string;
  exam_profile_id?: string | null;
  node_ids_json?: string | null;
  time_spent_ms?: number | null;
}

interface StoredMockBreakdown {
  partA?: NlsatPartASummary | null;
  partB?: {
    results: Array<NlsatPartBItemResult & { user_override_note?: string | null }>;
    total_awarded: number;
    max_marks: number;
  } | null;
  dangerousMisconceptionCount?: number;
}

const CURATED_PART_B_LEGAL_PROMPTS = [
  {
    title: "Strict Liability & Non-Natural Use",
    prompt:
      "Principle: A person who brings onto their land for non-natural use anything likely to do mischief if it escapes is strictly liable for direct damage caused by its escape, unless caused solely by an unforeseeable Act of God or the claimant's own act. Facts: Apex Chemicals stored industrial solvent drums in a residential warehouse. When a routine municipal sewer repair caused mild ground vibration, a corroded valve ruptured and solvent seeped into Aarav's neighboring bakery, ruining Rs. 2 lakh of flour. Decide liability using strict IRAC structure.",
  },
  {
    title: "Invitation to Treat vs. Binding Offer",
    prompt:
      "Principle: A display of priced goods or an online catalog advertisement is merely an invitation to treat, not an offer. A contract forms only when a customer's offer to buy is unequivocally accepted by the seller before revocation. Facts: A bookstore's website mispriced a Rs. 4,800 legal commentary at Rs. 48 due to a software glitch. Kavya placed an order and received an automated 'Order Received — Subject to Verification' email. Two hours later, the store cancelled the order and refunded her payment. Analyze whether a binding contract was breached.",
  },
  {
    title: "Vicarious Liability in Course of Employment",
    prompt:
      "Principle: An employer is liable for wrongful acts committed by an employee within the course of employment, including negligent or prohibited ways of doing an authorized task, but is not liable for an independent personal frolic wholly detached from the employer's business. Facts: A delivery driver authorized to transport glassware was barred by company policy from picking up passengers. While en route to a client drop-off, he gave a friend a lift and, distracted in conversation, crashed into a parked scooter. Examine the employer's liability.",
  },
  {
    title: "Defamation & Third-Party Publication",
    prompt:
      "Principle: Civil defamation requires (1) a false statement of fact lowering a living person's reputation, (2) reference to the claimant, and (3) publication by the defendant to at least one third party. Truth is a complete defense. Facts: Dev sent a sealed letter solely to Meera falsely accusing her of falsifying audit reports. Meera angrily photographed the letter and posted it in a neighborhood WhatsApp group seeking support. Can Dev be held liable for defamation for the WhatsApp circulation?",
  },
  {
    title: "Necessity & Proportionality in Tort",
    prompt:
      "Principle: Conduct that intentionally damages another's property is excused under private necessity only if reasonably necessary to avert an imminent greater harm to life or vital property, and the actor must still compensate for actual physical damage caused unless the emergency was created by the owner. Facts: To stop a wildfire approaching a schoolhouse, firefighters demolished Vikram's empty wooden tool shed to create a firebreak, successfully saving the school. Must compensation be paid to Vikram?",
  },
];

const CURATED_PART_B_ESSAY_PROMPTS = [
  {
    title: "Technology, Algorithmic Governance & Due Process",
    prompt:
      "Write an analytical essay of ~500 words examining: 'When public institutions delegate high-stakes decisions—such as bail, credit, or welfare allocation—to opaque predictive algorithms, administrative efficiency comes at the expense of constitutional accountability.' Present a clear thesis, structured arguments, the strongest counterarguments, and a balanced synthesis.",
  },
  {
    title: "Free Expression vs. Electoral Integrity",
    prompt:
      "Write an analytical essay of ~500 words on: 'Anonymous political speech and political financing require fundamentally different constitutional standards under a democracy committed to informed voter choice.' Develop a focused thesis, reasoned pillars, engagement with opposing viewpoints, and a crisp conclusion.",
  },
];

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeConfidence(val: unknown): ConfidenceLevel | null {
  if (val === "low" || val === "medium" || val === "high") return val;
  return null;
}

function normalizeOrigin(val: unknown): QuestionOrigin {
  if (
    val === "official_sample" ||
    val === "past_paper" ||
    val === "third_party" ||
    val === "ai_generated"
  ) {
    return val;
  }
  return "ai_generated";
}

function normalizeVerificationStatus(val: unknown): QuestionVerificationStatus {
  if (val === "unverified" || val === "ai_verified" || val === "human_verified") {
    return val;
  }
  return "unverified";
}

function normalizeErrorCategory(val: unknown): ErrorCategory {
  if (
    val === "concept_gap" ||
    val === "misread" ||
    val === "time_pressure" ||
    val === "careless" ||
    val === "guess"
  ) {
    return val;
  }
  return null;
}

function mapAttemptRowForApi(row: RawMockAttemptRow) {
  const breakdown = parseJsonSafe<StoredMockBreakdown>(
    row.section_breakdown_json,
    {}
  );
  const responses = parseJsonSafe<unknown>(row.responses_json, []);
  const rawScore = row.raw_score;
  const maxScore = row.max_score;
  const percentage =
    typeof rawScore === "number" &&
    typeof maxScore === "number" &&
    maxScore > 0
      ? Math.round((rawScore / maxScore) * 1000) / 10
      : null;

  return {
    id: row.id,
    exam_profile_id: row.exam_profile_id ?? row.track_id,
    mode: row.mode,
    raw_score: rawScore,
    scaled_score: row.scaled_score,
    max_score: maxScore,
    percentage,
    qualified: row.qualified === null ? null : Boolean(row.qualified),
    duration_used_sec: row.duration_used_sec,
    time_spent_ms: row.time_spent_ms ?? null,
    partA: breakdown.partA ?? null,
    partB: breakdown.partB ?? null,
    dangerousMisconceptionCount: breakdown.dangerousMisconceptionCount ?? 0,
    breakdown,
    responses,
    created_at: row.created_at,
  };
}

function buildFallbackNodesForConfig(
  examProfileId: string,
  config: ExamConfig
): LearningNode[] {
  const mcqSections = (config.sections || []).filter(
    (s) => s.modality === "mcq" || s.part === "Part A"
  );
  const list =
    mcqSections.length > 0
      ? mcqSections
      : [
          {
            section_key: "part-a-rc",
            label: "Reading Comprehension",
            weightage_percent: 33,
          },
          {
            section_key: "part-a-cr",
            label: "Critical Reasoning",
            weightage_percent: 33,
          },
          {
            section_key: "part-a-ca",
            label: "Current Affairs & GK",
            weightage_percent: 34,
          },
        ];

  return list.map((s, idx) => ({
    id: `fallback-node-${s.section_key}`,
    exam_profile_id: examProfileId,
    parent_id: null,
    kind: "competency",
    section_key: s.section_key,
    title: s.label,
    description: `Core competency for ${s.label}`,
    exam_weightage: Number(s.weightage_percent) || 33,
    required_bloom_level: "analyze",
    estimated_minutes: 30,
    sort_order: idx,
  }));
}

function buildPartBPromptsFromTemplates(
  templates: SubjectiveTemplateDefault[],
  nodes: LearningNode[]
) {
  const prompts: Array<{
    questionId: string;
    templateId: string;
    partKey: string;
    title: string;
    prompt: string;
    maxMarks: number;
    wordLimit?: number;
    noPriorLegalKnowledge?: boolean;
    rubric: SubjectiveTemplateDefault["rubric"];
  }> = [];

  for (const tpl of templates) {
    const qCount = Math.max(1, Math.min(10, Number(tpl.question_count) || 1));
    const isEssay =
      tpl.part_key.includes("essay") ||
      Boolean(tpl.word_limit && tpl.word_limit >= 350);

    for (let i = 0; i < qCount; i++) {
      if (isEssay) {
        const preset =
          CURATED_PART_B_ESSAY_PROMPTS[i % CURATED_PART_B_ESSAY_PROMPTS.length];
        prompts.push({
          questionId: newId(),
          templateId: tpl.id,
          partKey: tpl.part_key,
          title: `${tpl.title} #${i + 1}: ${preset.title}`,
          prompt: preset.prompt,
          maxMarks: tpl.marks_per_question || 15,
          wordLimit: tpl.word_limit ?? 500,
          noPriorLegalKnowledge: tpl.no_prior_legal_knowledge ?? true,
          rubric: tpl.rubric,
        });
      } else {
        const preset =
          CURATED_PART_B_LEGAL_PROMPTS[i % CURATED_PART_B_LEGAL_PROMPTS.length];
        const matchingNode = nodes.find((n) =>
          (n.section_key || "").includes("legal")
        );
        const promptText =
          i < CURATED_PART_B_LEGAL_PROMPTS.length
            ? preset.prompt
            : `${preset.prompt}\n\n(Competency Focus: ${matchingNode?.title || tpl.title})`;
        prompts.push({
          questionId: newId(),
          templateId: tpl.id,
          partKey: tpl.part_key,
          title: `${tpl.title} Q${i + 1}: ${preset.title}`,
          prompt: promptText,
          maxMarks: tpl.marks_per_question || 12,
          wordLimit: tpl.word_limit ?? 200,
          noPriorLegalKnowledge: tpl.no_prior_legal_knowledge ?? true,
          rubric: tpl.rubric,
        });
      }
    }
  }

  return prompts;
}

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async () => {
      const requestedProfileId = req.nextUrl.searchParams.get("examProfileId");
      const resolved = await resolveExamProfileFromDb(requestedProfileId);

      if (!resolved) {
        if (requestedProfileId) {
          return NextResponse.json(
            { error: "Exam profile not found." },
            { status: 404 }
          );
        }
        return NextResponse.json({
          examProfileId: null,
          profile: null,
          attempts: [],
          subjective_templates: DEFAULT_NLSAT_PART_B_TEMPLATES,
          subjectiveTemplates: DEFAULT_NLSAT_PART_B_TEMPLATES,
          templates: DEFAULT_NLSAT_PART_B_TEMPLATES,
        });
      }

      const { profile, config } = resolved;
      const db = await getDbClient();
      const rows = await db.query<RawMockAttemptRow>(
        `SELECT * FROM exam_mock_attempts
         WHERE exam_profile_id = ? OR track_id = ?
         ORDER BY created_at DESC`,
        [profile.id, profile.id]
      );

      const templates =
        config.subjective_templates ?? DEFAULT_NLSAT_PART_B_TEMPLATES;

      return NextResponse.json({
        examProfileId: profile.id,
        profile,
        attempts: rows.map(mapAttemptRowForApi),
        subjective_templates: templates,
        subjectiveTemplates: templates,
        templates,
        config,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function POST(req: NextRequest) {
  let isSubmitAction = false;
  try {
    return await withUserScope(req, async () => {
      const contentType = (req.headers.get("content-type") || "").toLowerCase();
      let body: Record<string, unknown> = {};

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        const action = String(formData.get("action") || "submit_part_b");
        const examProfileId = String(formData.get("examProfileId") || "").trim();
        const attemptId = String(formData.get("attemptId") || "").trim() || undefined;
        const rawSubs = String(formData.get("submissions") || "[]");
        let submissions = parseJsonSafe<NlsatPartBSubmission[]>(rawSubs, []);
        const file = formData.get("file");
        if (file instanceof File) {
          const buffer = Buffer.from(await file.arrayBuffer());
          const b64 = buffer.toString("base64");
          const mime = file.type || "image/jpeg";
          const qId = String(formData.get("questionId") || newId());
          const prompt = String(
            formData.get("prompt") || "Handwritten NLSAT Part B response"
          );
          const partKey = String(formData.get("partKey") || "part_b_legal");
          const typedText = String(formData.get("typedText") || "");
          if (submissions.length === 0) {
            submissions = [
              {
                questionId: qId,
                partKey,
                prompt,
                typedText,
                imageBase64: b64,
                imageMimeType: mime,
              },
            ];
          } else {
            submissions[0] = {
              ...submissions[0],
              imageBase64: b64,
              imageMimeType: mime,
            };
          }
        }
        body = { action, examProfileId, attemptId, submissions };
      } else {
        body = (await req.json()) as Record<string, unknown>;
      }

      const action = String(body.action || "generate");
      isSubmitAction =
        action === "submit_part_a" || action === "submit_part_b";
      const db = await getDbClient();

      if (action === "override_part_b") {
        const attemptId = String(
          body.attemptId || body.attempt_id || ""
        ).trim();
        const questionId = String(
          body.questionId || body.question_id || ""
        ).trim();
        const rawMarks =
          body.userOverrideMarks !== undefined
            ? body.userOverrideMarks
            : body.user_override_marks;
        const note =
          typeof body.note === "string"
            ? body.note.trim()
            : typeof body.customNote === "string"
              ? body.customNote.trim()
              : undefined;

        if (!attemptId || !questionId) {
          return NextResponse.json(
            { error: "attemptId and questionId are required." },
            { status: 400 }
          );
        }

        const row = await db.queryOne<RawMockAttemptRow>(
          "SELECT * FROM exam_mock_attempts WHERE id = ? LIMIT 1",
          [attemptId]
        );

        if (!row) {
          return NextResponse.json(
            { error: "Mock attempt not found." },
            { status: 404 }
          );
        }

        const breakdown = parseJsonSafe<StoredMockBreakdown>(
          row.section_breakdown_json,
          {}
        );
        if (!breakdown.partB || !Array.isArray(breakdown.partB.results)) {
          return NextResponse.json(
            { error: "No Part B results exist on this mock attempt." },
            { status: 400 }
          );
        }

        const targetItem = breakdown.partB.results.find(
          (r) => r.question_id === questionId
        );
        if (!targetItem) {
          return NextResponse.json(
            { error: "Part B question not found on this mock attempt." },
            { status: 404 }
          );
        }

        let overrideMarks: number | null = null;
        if (rawMarks !== null && rawMarks !== undefined && rawMarks !== "") {
          const parsedNum = Number(rawMarks);
          if (!Number.isFinite(parsedNum)) {
            return NextResponse.json(
              { error: "userOverrideMarks must be a finite number or null." },
              { status: 400 }
            );
          }
          overrideMarks =
            Math.round(
              Math.min(targetItem.max_marks, Math.max(0, parsedNum)) * 100
            ) / 100;
        }

        targetItem.user_override_marks = overrideMarks;
        if (note !== undefined) {
          targetItem.user_override_note = note;
        }

        const partBTotal =
          Math.round(
            breakdown.partB.results.reduce(
              (acc, r) => acc + (r.user_override_marks ?? r.awarded_marks),
              0
            ) * 100
          ) / 100;
        breakdown.partB.total_awarded = partBTotal;

        const partANet = breakdown.partA?.net_score ?? 0;
        const newRawScore = Math.round((partANet + partBTotal) * 100) / 100;

        await db.execute(
          `UPDATE exam_mock_attempts
           SET raw_score = ?, scaled_score = ?, section_breakdown_json = ?
           WHERE id = ?`,
          [newRawScore, newRawScore, JSON.stringify(breakdown), attemptId]
        );

        return NextResponse.json({
          attemptId,
          questionId,
          user_override_marks: overrideMarks,
          note: targetItem.user_override_note ?? null,
          results: breakdown.partB.results,
          totalAwarded: partBTotal,
          rawScore: newRawScore,
        });
      }

      const requestedProfileId =
        typeof body.examProfileId === "string" ? body.examProfileId : undefined;
      const resolved = await resolveExamProfileFromDb(requestedProfileId);
      if (!resolved) {
        return NextResponse.json(
          { error: "Exam profile not found." },
          { status: 404 }
        );
      }
      const { profile, config } = resolved;

      if (action === "generate") {
        const part =
          body.part === "part_a" || body.part === "part_b" ? body.part : "both";
        const requestedCount = Number(body.count);
        const totalCount =
          Number.isFinite(requestedCount) && requestedCount > 0
            ? Math.min(75, Math.max(1, Math.round(requestedCount)))
            : 15;
        const difficulty =
          body.difficulty === "easy" || body.difficulty === "hard"
            ? body.difficulty
            : "medium";
        const origin = normalizeOrigin(body.origin);
        const sectionKeysFilter = Array.isArray(body.sectionKeys)
          ? new Set(body.sectionKeys.map(String))
          : null;

        const rawNodeRows = await db.query<DbNodeRow>(
          `SELECT * FROM learning_nodes
           WHERE exam_profile_id = ?
           ORDER BY sort_order ASC`,
          [profile.id]
        );

        const nodes: LearningNode[] =
          rawNodeRows.length > 0
            ? rawNodeRows.map((r) => ({
                ...r,
                exam_weightage: Number(r.exam_weightage ?? 0),
                estimated_minutes: Number(r.estimated_minutes ?? 30),
                sort_order: Number(r.sort_order ?? 0),
              }))
            : buildFallbackNodesForConfig(profile.id, config);

        const partASectionsRaw = (config.sections || []).filter(
          (s) => s.modality === "mcq" || s.part === "Part A"
        );
        const defaultPartASections =
          partASectionsRaw.length > 0
            ? partASectionsRaw
            : [
                {
                  section_key: "part-a-rc",
                  label: "Reading Comprehension",
                  part: "Part A",
                  modality: "mcq" as const,
                  question_count: 25,
                  max_marks: 25,
                  weightage_percent: 33,
                  correct_marks: config.correct_marks,
                  wrong_penalty: config.wrong_penalty,
                  unanswered_penalty: config.unanswered_penalty,
                },
                {
                  section_key: "part-a-cr",
                  label: "Critical Reasoning",
                  part: "Part A",
                  modality: "mcq" as const,
                  question_count: 25,
                  max_marks: 25,
                  weightage_percent: 33,
                  correct_marks: config.correct_marks,
                  wrong_penalty: config.wrong_penalty,
                  unanswered_penalty: config.unanswered_penalty,
                },
                {
                  section_key: "part-a-ca",
                  label: "Current Affairs & GK",
                  part: "Part A",
                  modality: "mcq" as const,
                  question_count: 25,
                  max_marks: 25,
                  weightage_percent: 34,
                  correct_marks: config.correct_marks,
                  wrong_penalty: config.wrong_penalty,
                  unanswered_penalty: config.unanswered_penalty,
                },
              ];

        const activePartASections =
          sectionKeysFilter && sectionKeysFilter.size > 0
            ? defaultPartASections.filter((s) =>
                sectionKeysFilter.has(s.section_key)
              )
            : defaultPartASections;

        const targetSections =
          activePartASections.length > 0
            ? activePartASections
            : defaultPartASections;

        const partAQuestions: Array<
          Awaited<ReturnType<typeof generateVerifiedMCQs>>[number] & {
            id: string;
            questionId: string;
            sectionKey: string;
            sectionLabel: string;
          }
        > = [];

        if (part === "part_a" || part === "both") {
          const basePerSec = Math.floor(totalCount / targetSections.length);
          let remainder = totalCount % targetSections.length;
          const avoidStems: string[] = [];
          let remainingAiBudget = totalCount <= 6 ? totalCount : 6;

          for (let sIdx = 0; sIdx < targetSections.length; sIdx++) {
            const sec = targetSections[sIdx];
            const secCount = basePerSec + (remainder > 0 ? 1 : 0);
            if (remainder > 0) remainder -= 1;
            if (secCount <= 0) continue;

            const matchingNodes = nodes.filter(
              (n) => n.section_key === sec.section_key
            );
            const secNode =
              matchingNodes[0] || nodes[sIdx % Math.max(1, nodes.length)];

            const aiForSec = Math.min(secCount, remainingAiBudget);
            remainingAiBudget = Math.max(0, remainingAiBudget - aiForSec);

            const generated = await generateVerifiedMCQs({
              examProfile: profile,
              node: secNode,
              count: secCount,
              origin,
              difficulty,
              avoidStems,
              maxAiQuestions: aiForSec,
            });

            generated.forEach((q, qIdx) => {
              const assignedNode =
                matchingNodes.length > 0
                  ? matchingNodes[qIdx % matchingNodes.length]
                  : secNode;
              const qId = newId();
              avoidStems.push(q.question_stem);
              partAQuestions.push({
                ...q,
                id: qId,
                questionId: qId,
                node_ids: [assignedNode.id],
                section_key: sec.section_key,
                sectionKey: sec.section_key,
                sectionLabel: sec.label,
              });
            });
          }
        }

        const templates =
          config.subjective_templates ?? DEFAULT_NLSAT_PART_B_TEMPLATES;
        const partBPrompts =
          part === "part_b" || part === "both"
            ? buildPartBPromptsFromTemplates(templates, nodes)
            : [];

        return NextResponse.json({
          examProfileId: profile.id,
          partAQuestions,
          partBPrompts,
          subjective_templates: templates,
          subjectiveTemplates: templates,
          templates,
          config,
        });
      }

      if (action === "submit_part_a") {
        const rawItems = Array.isArray(body.items)
          ? (body.items as Array<
              NlsatPartAScoreItem & {
                stem?: string;
                passage?: string | null;
                options?: string[];
                questionOrigin?: QuestionOrigin;
                verificationStatus?: QuestionVerificationStatus;
                bloomLevel?: string;
              }
            >)
          : [];

        if (rawItems.length === 0) {
          metric("exam.mock.submit", 1, { outcome: "validation_error" });
          return NextResponse.json(
            { error: "items array is required for Part A submission." },
            { status: 400 }
          );
        }

        const summary = scoreNlsatPartA(rawItems, config);
        const allNodeIds = Array.from(
          new Set(
            rawItems.flatMap((i) =>
              Array.isArray(i.nodeIds) ? i.nodeIds.filter(Boolean) : []
            )
          )
        );

        const anchors = await ensureExamFkAnchors({
          examProfile: profile,
          preferredNodeIds: allNodeIds,
          db,
        });

        const ts = nowIso();
        const attemptId = newId();
        const evaluationId = newId();
        const durationUsedSec =
          typeof body.durationUsedSec === "number" &&
          Number.isFinite(body.durationUsedSec)
            ? Math.max(0, Math.round(body.durationUsedSec))
            : Math.round(
                rawItems.reduce(
                  (acc, i) => acc + Math.max(0, Number(i.timeSpentMs) || 0),
                  0
                ) / 1000
              );
        const totalTimeMs = rawItems.reduce(
          (acc, i) => acc + Math.max(0, Number(i.timeSpentMs) || 0),
          0
        );

        const mode =
          body.mode === "sectional" ||
          body.mode === "adaptive_sim" ||
          body.mode === "ca_date_range"
            ? body.mode
            : "full_stage";

        const attempts: AssessmentAttempt[] = [];
        const storedResponsesForDb: Array<
          AssessmentAttempt & { client_question_id?: string }
        > = [];
        const dangerousMisconceptions: AssessmentAttempt[] = [];

        await db.transaction(async (tx) => {
          await tx.execute(
            `INSERT INTO evaluations (
               id, subject_id, title, syllabus_chunk_ids_json, bloom_levels_json,
               difficulty, planned_duration_sec, actual_duration_sec, status,
               mastery_score, overall_rating, ai_summary_markdown, started_at, completed_at,
               exam_profile_id, node_ids_json, time_spent_ms
             ) VALUES (?, ?, ?, ?, ?, 'medium', ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              evaluationId,
              anchors.subjectId,
              `${profile.name} — Part A Mock (${rawItems.length}Q)`,
              JSON.stringify([anchors.chunkId]),
              JSON.stringify(["analyze"]),
              rawItems.length * summary.benchmark_seconds_per_question,
              durationUsedSec,
              summary.accuracy_pct,
              summary.max_score > 0
                ? Math.max(
                    0,
                    Math.round((summary.net_score / summary.max_score) * 100)
                  )
                : 0,
              summary.guessing_roi_note,
              ts,
              ts,
              profile.id,
              JSON.stringify(allNodeIds),
              totalTimeMs,
            ]
          );

          const insertQSql = `INSERT INTO evaluation_questions (
               id, evaluation_id, chunk_id, order_index, bloom_level, question_type,
               prompt_markdown, options_json, user_answer_text, time_spent_sec,
               ai_score, ai_feedback_markdown, ideal_answer_markdown,
               exam_profile_id, node_ids_json, question_origin, verification_status,
               confidence_level, error_category, time_spent_ms
             ) VALUES (?, ?, ?, ?, ?, 'mcq', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

          for (let idx = 0; idx < rawItems.length; idx++) {
            const item = rawItems[idx];
            const rowId = newId();
            const options = Array.isArray(item.options)
              ? item.options.map(String)
              : [];
            const selectedIndex =
              typeof item.selectedIndex === "number" &&
              Number.isInteger(item.selectedIndex) &&
              item.selectedIndex >= 0
                ? item.selectedIndex
                : null;
            const isUnanswered = selectedIndex === null;
            const isCorrect =
              !isUnanswered && selectedIndex === item.correctIndex;

            const confidenceLevel = normalizeConfidence(item.confidenceLevel);
            const isDangerous = confidenceLevel === "high" && !isCorrect;
            const errorCategory = isCorrect
              ? null
              : normalizeErrorCategory(item.errorCategory);
            const origin = normalizeOrigin(item.questionOrigin);
            const verificationStatus = normalizeVerificationStatus(
              item.verificationStatus
            );
            const timeSpentMs =
              typeof item.timeSpentMs === "number" &&
              Number.isFinite(item.timeSpentMs) &&
              item.timeSpentMs >= 0
                ? Math.round(item.timeSpentMs)
                : null;
            const timeSpentSec =
              timeSpentMs !== null ? Math.round(timeSpentMs / 1000) : 0;

            const selectedOption =
              !isUnanswered && selectedIndex !== null
                ? options[selectedIndex] ?? `Option ${selectedIndex + 1}`
                : null;
            const correctOption =
              options[item.correctIndex] ?? `Option ${item.correctIndex + 1}`;
            const promptMd = item.passage?.trim()
              ? `${item.passage.trim()}\n\n**Question:** ${(item.stem || item.questionId).trim()}`
              : (item.stem || `Mock Question ${idx + 1}`).trim();

            const correctMarks = config.correct_marks ?? 1;
            const wrongPenalty = Math.abs(config.wrong_penalty ?? 0.25);
            const blankPenalty = Math.abs(config.unanswered_penalty ?? 0.25);
            const scoreDelta = isUnanswered
              ? -blankPenalty
              : isCorrect
                ? correctMarks
                : -wrongPenalty;

            const feedback = isDangerous
              ? `Dangerous Misconception (${item.sectionLabel || item.sectionKey}): high confidence on wrong answer.`
              : isCorrect
                ? `Correct (${item.sectionLabel || item.sectionKey}).`
                : isUnanswered
                  ? `Unanswered (-${blankPenalty} penalty) in ${item.sectionLabel || item.sectionKey}.`
                  : `Incorrect in ${item.sectionLabel || item.sectionKey}.`;

            await tx.execute(insertQSql, [
              rowId,
              evaluationId,
              anchors.chunkId,
              idx,
              "analyze",
              promptMd,
              JSON.stringify(options),
              selectedOption ?? "",
              timeSpentSec,
              isCorrect ? 100 : 0,
              feedback,
              correctOption,
              profile.id,
              JSON.stringify(item.nodeIds || []),
              origin,
              verificationStatus,
              confidenceLevel,
              errorCategory,
              timeSpentMs,
            ]);

            const attemptObj: AssessmentAttempt = {
              id: rowId,
              exam_profile_id: profile.id,
              node_ids: item.nodeIds || [],
              question_id: item.questionId || rowId,
              question_text: item.stem || promptMd,
              passage_text: item.passage ?? null,
              options,
              selected_option: selectedOption,
              correct_option: correctOption,
              is_correct: isCorrect,
              is_unanswered: isUnanswered,
              score_delta: scoreDelta,
              question_origin: origin,
              verification_status: verificationStatus,
              confidence_level: confidenceLevel,
              error_category: errorCategory,
              is_dangerous_misconception: isDangerous,
              time_spent_ms: timeSpentMs,
              bloom_level: item.bloomLevel || "analyze",
              created_at: ts,
            };

            attempts.push(attemptObj);
            storedResponsesForDb.push({
              ...attemptObj,
              question_id: rowId,
              client_question_id: item.questionId || rowId,
            });
            if (isDangerous) {
              dangerousMisconceptions.push(attemptObj);
            }

            for (const nId of item.nodeIds || []) {
              await updateNodeMasteryWithFsrs({
                nodeId: nId,
                isCorrect,
                confidenceLevel,
                db: tx,
              });
            }
          }

          const breakdown: StoredMockBreakdown = {
            partA: summary,
            partB: null,
            dangerousMisconceptionCount: dangerousMisconceptions.length,
          };

          await tx.execute(
            `INSERT INTO exam_mock_attempts (
               id, user_id, track_id, stage_id, mode, raw_score, scaled_score, max_score,
               qualified, section_breakdown_json, responses_json, duration_used_sec, created_at,
               exam_profile_id, node_ids_json, time_spent_ms
             ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              attemptId,
              LOCAL_GUEST_USER_ID,
              anchors.trackId,
              mode,
              summary.net_score,
              summary.net_score,
              summary.max_score,
              summary.max_score > 0 && summary.net_score >= summary.max_score * 0.5
                ? 1
                : 0,
              JSON.stringify(breakdown),
              JSON.stringify(storedResponsesForDb),
              durationUsedSec,
              ts,
              profile.id,
              JSON.stringify(allNodeIds),
              totalTimeMs,
            ]
          );
        });

        metric("exam.mock.submit", 1, { outcome: "success" });
        return NextResponse.json({
          attemptId,
          evaluationId,
          examProfileId: profile.id,
          summary,
          dangerousMisconceptions,
          attempts,
        });
      }

      if (action === "submit_part_b") {
        const rawSubmissions = Array.isArray(body.submissions)
          ? (body.submissions as Array<
              NlsatPartBSubmission & { answerText?: string }
            >)
          : [];
        if (rawSubmissions.length === 0) {
          metric("exam.mock.submit", 1, { outcome: "validation_error" });
          return NextResponse.json(
            { error: "submissions array is required for Part B grading." },
            { status: 400 }
          );
        }

        const submissions: NlsatPartBSubmission[] = rawSubmissions.map((s) => ({
          ...s,
          typedText: s.typedText ?? s.answerText ?? "",
        }));

        const templates =
          Array.isArray(body.templates) && body.templates.length > 0
            ? (body.templates as SubjectiveTemplateDefault[])
            : (config.subjective_templates ?? DEFAULT_NLSAT_PART_B_TEMPLATES);
        const results = await gradeNlsatPartB({
          templates,
          submissions,
          examName: profile.name,
        });

        const totalAwarded =
          Math.round(results.reduce((acc, r) => acc + r.awarded_marks, 0) * 100) /
          100;
        const maxMarks =
          Math.round(results.reduce((acc, r) => acc + r.max_marks, 0) * 100) /
          100;

        const requestedAttemptId =
          typeof body.attemptId === "string" && body.attemptId.trim()
            ? body.attemptId.trim()
            : null;

        const durationUsedSec =
          typeof body.durationUsedSec === "number" &&
          Number.isFinite(body.durationUsedSec)
            ? Math.max(0, Math.round(body.durationUsedSec))
            : null;

        let finalAttemptId = requestedAttemptId || newId();
        const existingRow = requestedAttemptId
          ? ((await db.queryOne<RawMockAttemptRow>(
              "SELECT * FROM exam_mock_attempts WHERE id = ? LIMIT 1",
              [requestedAttemptId]
            )) ?? undefined)
          : undefined;

        if (existingRow) {
          finalAttemptId = existingRow.id;
          const breakdown = parseJsonSafe<StoredMockBreakdown>(
            existingRow.section_breakdown_json,
            {}
          );
          breakdown.partB = {
            results,
            total_awarded: totalAwarded,
            max_marks: maxMarks,
          };
          const partANet = breakdown.partA?.net_score ?? 0;
          const partAMax = breakdown.partA?.max_score ?? 0;
          const combinedRaw = Math.round((partANet + totalAwarded) * 100) / 100;
          const combinedMax = Math.round((partAMax + maxMarks) * 100) / 100;

          const existingResponses = parseJsonSafe<unknown>(
            existingRow.responses_json,
            []
          );
          const mergedResponses = Array.isArray(existingResponses)
            ? { partA: existingResponses, partB: results }
            : {
                ...(typeof existingResponses === "object" &&
                existingResponses !== null
                  ? existingResponses
                  : {}),
                partB: results,
              };

          await db.execute(
            `UPDATE exam_mock_attempts
             SET raw_score = ?, scaled_score = ?, max_score = ?,
                 section_breakdown_json = ?, responses_json = ?,
                 duration_used_sec = COALESCE(?, duration_used_sec)
             WHERE id = ?`,
            [
              combinedRaw,
              combinedRaw,
              combinedMax,
              JSON.stringify(breakdown),
              JSON.stringify(mergedResponses),
              durationUsedSec,
              finalAttemptId,
            ]
          );
        } else {
          const anchors = await ensureExamFkAnchors({
            examProfile: profile,
            db,
          });
          const breakdown: StoredMockBreakdown = {
            partA: null,
            partB: {
              results,
              total_awarded: totalAwarded,
              max_marks: maxMarks,
            },
          };
          await db.execute(
            `INSERT INTO exam_mock_attempts (
               id, user_id, track_id, stage_id, mode, raw_score, scaled_score, max_score,
               qualified, section_breakdown_json, responses_json, duration_used_sec, created_at,
               exam_profile_id
             ) VALUES (?, ?, ?, NULL, 'sectional', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              finalAttemptId,
              LOCAL_GUEST_USER_ID,
              anchors.trackId,
              totalAwarded,
              totalAwarded,
              maxMarks,
              maxMarks > 0 && totalAwarded >= maxMarks * 0.5 ? 1 : 0,
              JSON.stringify(breakdown),
              JSON.stringify({ partB: results }),
              durationUsedSec,
              nowIso(),
              profile.id,
            ]
          );
        }

        metric("exam.mock.submit", 1, { outcome: "success" });
        return NextResponse.json({
          attemptId: finalAttemptId,
          examProfileId: profile.id,
          results,
          totalAwarded,
          maxMarks,
        });
      }

      return NextResponse.json(
        { error: `Unsupported action "${action}".` },
        { status: 400 }
      );
    });
  } catch (err) {
    if (isSubmitAction) {
      metric("exam.mock.submit", 1, { outcome: "error" });
    }
    return errorResponse(err, 400);
  }
}
