import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  ensureExamFkAnchors,
  resolveExamProfileFromDb,
  updateNodeMasteryWithFsrs,
} from "@/lib/exam/nlsat-scorer";
import { generateVerifiedMCQs } from "@/lib/exam/question-verifier";
import type {
  AssessmentAttempt,
  ConfidenceLevel,
  ErrorCategory,
  LearningNode,
  QuestionOrigin,
  QuestionVerificationStatus,
} from "@/lib/exam/types";
import type { BloomLevel } from "@/lib/types";

interface DbLearningNodeRow {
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

interface TestOutSubmitResponseItem {
  questionId: string;
  stem?: string;
  passage?: string | null;
  options?: string[];
  selectedIndex: number | null;
  correctIndex?: number;
  questionOrigin?: QuestionOrigin;
  verificationStatus?: QuestionVerificationStatus;
  confidenceLevel?: ConfidenceLevel | null;
  errorCategory?: ErrorCategory;
  timeSpentMs?: number | null;
}

const VALID_BLOOMS = new Set<BloomLevel>([
  "remember",
  "understand",
  "apply",
  "analyze",
  "evaluate",
  "create",
]);

function toSafeBloom(raw: string): BloomLevel {
  return VALID_BLOOMS.has(raw as BloomLevel) ? (raw as BloomLevel) : "analyze";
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

function mapNodeRow(row: DbLearningNodeRow): LearningNode {
  return {
    id: row.id,
    exam_profile_id: row.exam_profile_id,
    parent_id: row.parent_id,
    kind: row.kind,
    section_key: row.section_key,
    title: row.title,
    description: row.description,
    exam_weightage: Number(row.exam_weightage ?? 0),
    required_bloom_level: row.required_bloom_level,
    estimated_minutes: Number(row.estimated_minutes ?? 30),
    sort_order: Number(row.sort_order ?? 0),
  };
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const body = (await req.json()) as {
        action?: "start" | "submit";
        examProfileId?: string;
        nodeId?: string;
        count?: number;
        evaluationId?: string;
        responses?: TestOutSubmitResponseItem[];
      };

      const action =
        body.action || (Array.isArray(body.responses) ? "submit" : "start");
      const nodeId = (body.nodeId || "").trim();
      if (!nodeId) {
        return NextResponse.json(
          { error: "nodeId is required." },
          { status: 400 }
        );
      }

      const db = await getDbClient();
      const nodeRow = await db.queryOne<DbLearningNodeRow>(
        "SELECT * FROM learning_nodes WHERE id = ? LIMIT 1",
        [nodeId]
      );

      if (!nodeRow) {
        return NextResponse.json(
          { error: "Learning node not found." },
          { status: 404 }
        );
      }

      const node = mapNodeRow(nodeRow);
      const resolvedProfile = await resolveExamProfileFromDb(
        body.examProfileId || node.exam_profile_id
      );
      if (!resolvedProfile) {
        return NextResponse.json(
          { error: "Exam profile not found." },
          { status: 404 }
        );
      }
      const { profile } = resolvedProfile;

      if (action === "start") {
        const requestedCount = Number(body.count);
        const count =
          Number.isFinite(requestedCount) && requestedCount > 0
            ? Math.min(10, Math.max(1, Math.round(requestedCount)))
            : 4;

        const drafts = await generateVerifiedMCQs({
          examProfile: profile,
          node,
          count,
          difficulty: "medium",
        });

        const anchors = await ensureExamFkAnchors({
          examProfile: profile,
          preferredNodeIds: [node.id],
          db,
        });

        const evaluationId = newId();
        const ts = nowIso();
        const safeBloom = toSafeBloom(String(node.required_bloom_level));
        const allVerified = drafts.every(
          (d) => d.verification_status === "ai_verified"
        );

        const hydratedQuestions = drafts.map((d) => ({
          ...d,
          id: newId(),
        }));

        await db.transaction(async (tx) => {
          await tx.execute(
            `INSERT INTO evaluations (
               id, subject_id, title, syllabus_chunk_ids_json, bloom_levels_json,
               difficulty, planned_duration_sec, actual_duration_sec, status, started_at,
               exam_profile_id, node_ids_json, question_origin, verification_status
             ) VALUES (?, ?, ?, ?, ?, 'medium', ?, 0, 'in_progress', ?, ?, ?, ?, ?)`,
            [
              evaluationId,
              anchors.subjectId,
              `Test-Out: ${node.title}`,
              JSON.stringify([anchors.chunkId]),
              JSON.stringify([safeBloom]),
              count * 60,
              ts,
              profile.id,
              JSON.stringify([node.id]),
              drafts[0]?.question_origin || "ai_generated",
              allVerified ? "ai_verified" : "unverified",
            ]
          );

          const insertQSql = `INSERT INTO evaluation_questions (
               id, evaluation_id, chunk_id, order_index, bloom_level, question_type,
               prompt_markdown, options_json, user_answer_text, time_spent_sec,
               ideal_answer_markdown, exam_profile_id, node_ids_json,
               question_origin, verification_status
             ) VALUES (?, ?, ?, ?, ?, 'mcq', ?, ?, '', 0, ?, ?, ?, ?, ?)`;

          for (let idx = 0; idx < hydratedQuestions.length; idx++) {
            const q = hydratedQuestions[idx];
            const promptMd = q.passage.trim()
              ? `${q.passage.trim()}\n\n**Question:** ${q.question_stem.trim()}`
              : q.question_stem.trim();
            const idealMd = `${q.options[q.correct_index]}\n\nRationale: ${q.rationale}`;
            await tx.execute(insertQSql, [
              q.id,
              evaluationId,
              anchors.chunkId,
              idx,
              toSafeBloom(String(q.bloom_level)),
              promptMd,
              JSON.stringify(q.options),
              idealMd,
              profile.id,
              JSON.stringify(q.node_ids),
              q.question_origin,
              q.verification_status,
            ]);
          }
        });

        return NextResponse.json({
          evaluationId,
          examProfileId: profile.id,
          node,
          questions: hydratedQuestions.map((q) => ({
            ...q,
            questionId: q.id,
          })),
        });
      }

      if (action === "submit") {
        const responses = Array.isArray(body.responses) ? body.responses : [];
        if (responses.length === 0) {
          return NextResponse.json(
            { error: "responses array is required and cannot be empty." },
            { status: 400 }
          );
        }

        const evaluationId = (body.evaluationId || "").trim() || newId();
        const anchors = await ensureExamFkAnchors({
          examProfile: profile,
          preferredNodeIds: [node.id],
          db,
        });
        const ts = nowIso();
        const safeBloom = toSafeBloom(String(node.required_bloom_level));

        let correctCount = 0;
        let dangerousMisconceptions = 0;
        let confidenceSum = 0;
        let totalTimeMs = 0;

        const detailedResults: Array<{
          questionId: string;
          isCorrect: boolean;
          isUnanswered: boolean;
          isDangerousMisconception: boolean;
          confidenceLevel: ConfidenceLevel | null;
          errorCategory: ErrorCategory;
          selectedIndex: number | null;
          correctIndex: number;
        }> = [];

        const attempts: AssessmentAttempt[] = [];

        const outcome = await db.transaction(async (tx) => {
          const existingEval = await tx.queryOne<{ id: string }>(
            "SELECT id FROM evaluations WHERE id = ?",
            [evaluationId]
          );

          if (!existingEval) {
            await tx.execute(
              `INSERT INTO evaluations (
                 id, subject_id, title, syllabus_chunk_ids_json, bloom_levels_json,
                 difficulty, planned_duration_sec, actual_duration_sec, status, started_at,
                 exam_profile_id, node_ids_json, question_origin, verification_status
               ) VALUES (?, ?, ?, ?, ?, 'medium', ?, 0, 'in_progress', ?, ?, ?, 'ai_generated', 'unverified')`,
              [
                evaluationId,
                anchors.subjectId,
                `Test-Out: ${node.title}`,
                JSON.stringify([anchors.chunkId]),
                JSON.stringify([safeBloom]),
                responses.length * 60,
                ts,
                profile.id,
                JSON.stringify([node.id]),
              ]
            );
          }

          const selectExistingQSql = `SELECT id, options_json, ideal_answer_markdown, prompt_markdown
             FROM evaluation_questions WHERE id = ?`;
          const updateQSql = `UPDATE evaluation_questions
             SET user_answer_text = ?, time_spent_sec = ?, ai_score = ?,
                 ai_feedback_markdown = ?, exam_profile_id = ?, node_ids_json = ?,
                 question_origin = ?, verification_status = ?, confidence_level = ?,
                 error_category = ?, time_spent_ms = ?
             WHERE id = ?`;
          const insertQSql = `INSERT INTO evaluation_questions (
               id, evaluation_id, chunk_id, order_index, bloom_level, question_type,
               prompt_markdown, options_json, user_answer_text, time_spent_sec,
               ai_score, ai_feedback_markdown, ideal_answer_markdown,
               exam_profile_id, node_ids_json, question_origin, verification_status,
               confidence_level, error_category, time_spent_ms
             ) VALUES (?, ?, ?, ?, ?, 'mcq', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

          for (let idx = 0; idx < responses.length; idx++) {
            const resp = responses[idx];
            const qId = (resp.questionId || "").trim() || newId();
            const stored = await tx.queryOne<{
              id: string;
              options_json: string | null;
              ideal_answer_markdown: string | null;
              prompt_markdown: string;
            }>(selectExistingQSql, [qId]);

            let options: string[] = Array.isArray(resp.options)
              ? resp.options.map(String)
              : [];
            if (options.length === 0 && stored?.options_json) {
              try {
                const parsedOpts = JSON.parse(stored.options_json);
                if (Array.isArray(parsedOpts)) options = parsedOpts.map(String);
              } catch {
                options = [];
              }
            }

            let correctIndex =
              typeof resp.correctIndex === "number" &&
              Number.isInteger(resp.correctIndex) &&
              resp.correctIndex >= 0
                ? resp.correctIndex
                : -1;
            if (correctIndex < 0 && stored?.ideal_answer_markdown && options.length > 0) {
              const firstLine = stored.ideal_answer_markdown
                .split(/\r?\n/)[0]
                .trim()
                .toLowerCase();
              const foundIdx = options.findIndex(
                (o) => o.trim().toLowerCase() === firstLine
              );
              correctIndex = foundIdx >= 0 ? foundIdx : 0;
            }
            if (correctIndex < 0) correctIndex = 0;

            const selectedIndex =
              typeof resp.selectedIndex === "number" &&
              Number.isInteger(resp.selectedIndex) &&
              resp.selectedIndex >= 0
                ? resp.selectedIndex
                : null;

            const isUnanswered = selectedIndex === null;
            const isCorrect = !isUnanswered && selectedIndex === correctIndex;
            if (isCorrect) correctCount += 1;

            const confidenceLevel = normalizeConfidence(resp.confidenceLevel);
            const isDangerousMisconception =
              confidenceLevel === "high" && !isCorrect;
            if (isDangerousMisconception) dangerousMisconceptions += 1;

            const confWeight =
              confidenceLevel === "high"
                ? 3
                : confidenceLevel === "medium"
                  ? 2
                  : confidenceLevel === "low"
                    ? 1
                    : 1.5;
            confidenceSum += confWeight;

            const errorCategory = isCorrect
              ? null
              : normalizeErrorCategory(resp.errorCategory);
            const origin = normalizeOrigin(resp.questionOrigin);
            const verificationStatus = normalizeVerificationStatus(
              resp.verificationStatus
            );

            const timeSpentMs =
              typeof resp.timeSpentMs === "number" &&
              Number.isFinite(resp.timeSpentMs) &&
              resp.timeSpentMs >= 0
                ? Math.round(resp.timeSpentMs)
                : null;
            if (timeSpentMs !== null) totalTimeMs += timeSpentMs;
            const timeSpentSec =
              timeSpentMs !== null ? Math.round(timeSpentMs / 1000) : 0;

            const selectedOptionText =
              !isUnanswered && selectedIndex !== null
                ? options[selectedIndex] ?? `Option ${selectedIndex + 1}`
                : "";
            const correctOptionText =
              options[correctIndex] ?? `Option ${correctIndex + 1}`;

            const aiScore = isCorrect ? 100 : 0;
            const feedback = isDangerousMisconception
              ? "Dangerous Misconception: answered with high confidence despite being incorrect."
              : isCorrect
                ? "Correct."
                : isUnanswered
                  ? "Left unanswered."
                  : "Incorrect response logged to Mistake Notebook.";

            const nodeIdsJson = JSON.stringify([node.id]);

            if (stored) {
              await tx.execute(updateQSql, [
                selectedOptionText,
                timeSpentSec,
                aiScore,
                feedback,
                profile.id,
                nodeIdsJson,
                origin,
                verificationStatus,
                confidenceLevel,
                errorCategory,
                timeSpentMs,
                qId,
              ]);
            } else {
              const promptMd = resp.passage?.trim()
                ? `${resp.passage.trim()}\n\n**Question:** ${(resp.stem || "Diagnostic Question").trim()}`
                : (resp.stem || "Diagnostic Question").trim();
              await tx.execute(insertQSql, [
                qId,
                evaluationId,
                anchors.chunkId,
                idx,
                safeBloom,
                promptMd,
                JSON.stringify(options),
                selectedOptionText,
                timeSpentSec,
                aiScore,
                feedback,
                correctOptionText,
                profile.id,
                nodeIdsJson,
                origin,
                verificationStatus,
                confidenceLevel,
                errorCategory,
                timeSpentMs,
              ]);
            }

            detailedResults.push({
              questionId: qId,
              isCorrect,
              isUnanswered,
              isDangerousMisconception,
              confidenceLevel,
              errorCategory,
              selectedIndex,
              correctIndex,
            });

            attempts.push({
              id: qId,
              exam_profile_id: profile.id,
              node_ids: [node.id],
              question_id: qId,
              question_text: resp.stem || stored?.prompt_markdown || "",
              passage_text: resp.passage ?? null,
              options,
              selected_option: selectedOptionText || null,
              correct_option: correctOptionText,
              is_correct: isCorrect,
              is_unanswered: isUnanswered,
              question_origin: origin,
              verification_status: verificationStatus,
              confidence_level: confidenceLevel,
              error_category: errorCategory,
              is_dangerous_misconception: isDangerousMisconception,
              time_spent_ms: timeSpentMs,
              bloom_level: safeBloom,
              created_at: ts,
            });
          }

          const total = responses.length;
          const scorePct = total > 0 ? Math.round((correctCount / total) * 100) : 0;
          const avgConfVal = total > 0 ? confidenceSum / total : 1;
          const avgConfidence: ConfidenceLevel =
            avgConfVal >= 2.5 ? "high" : avgConfVal >= 2 ? "medium" : "low";
          const passedTestOut =
            total > 0 &&
            scorePct >= 75 &&
            avgConfVal >= 2 &&
            dangerousMisconceptions === 0;

          const actualDurationSec = Math.round(totalTimeMs / 1000);
          await tx.execute(
            `UPDATE evaluations
             SET actual_duration_sec = ?, status = 'completed',
                 mastery_score = ?, overall_rating = ?, completed_at = ?,
                 confidence_level = ?, time_spent_ms = ?,
                 ai_summary_markdown = ?
             WHERE id = ?`,
            [
              actualDurationSec,
              scorePct,
              scorePct,
              ts,
              avgConfidence,
              totalTimeMs,
              passedTestOut
                ? `Test-Out PASSED (${scorePct}%, ${avgConfidence} confidence, 0 dangerous misconceptions) — node promoted to Exam-Ready.`
                : `Test-Out incomplete (${scorePct}%, ${dangerousMisconceptions} dangerous misconceptions) — node marked Shaky for targeted review.`,
              evaluationId,
            ]
          );

          // Update FSRS per attempt then enforce Test-Out promotion rule cleanly
          let latestFsrs = null;
          for (let idx = 0; idx < detailedResults.length; idx++) {
            const item = detailedResults[idx];
            const isLast = idx === detailedResults.length - 1;
            latestFsrs = await updateNodeMasteryWithFsrs({
              nodeId: node.id,
              isCorrect: item.isCorrect,
              confidenceLevel: item.confidenceLevel,
              forceExamReady: isLast ? passedTestOut : undefined,
              forceShaky: isLast ? !passedTestOut : undefined,
              db: tx,
            });
          }

          return {
            total,
            scorePct,
            avgConfidence,
            passedTestOut,
            fsrsRecord: latestFsrs,
          };
        });

        return NextResponse.json({
          evaluationId,
          examProfileId: profile.id,
          nodeId: node.id,
          total: outcome.total,
          correctCount,
          scorePct: outcome.scorePct,
          avgConfidence: outcome.avgConfidence,
          passedTestOut: outcome.passedTestOut,
          dangerousMisconceptions,
          fsrsState: outcome.fsrsRecord?.state || (outcome.passedTestOut ? "exam_ready" : "shaky"),
          fsrsRecord: outcome.fsrsRecord,
          results: detailedResults,
          attempts,
        });
      }

      return NextResponse.json(
        { error: `Unsupported action "${String(action)}".` },
        { status: 400 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
