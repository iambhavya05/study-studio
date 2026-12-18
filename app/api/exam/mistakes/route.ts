import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { getDbClient } from "@/lib/db/client";
import type {
  AssessmentAttempt,
  ConfidenceLevel,
  ErrorCategory,
  QuestionOrigin,
  QuestionVerificationStatus,
} from "@/lib/exam/types";

interface DbMistakeQuestionRow {
  id: string;
  evaluation_id: string;
  bloom_level: string;
  prompt_markdown: string;
  options_json: string | null;
  user_answer_text: string;
  ai_score: number | null;
  ai_feedback_markdown: string | null;
  ideal_answer_markdown: string | null;
  exam_profile_id: string | null;
  node_ids_json: string | null;
  question_origin: string | null;
  verification_status: string | null;
  confidence_level: string | null;
  error_category: string | null;
  time_spent_ms: number | null;
  started_at: string;
  completed_at: string | null;
  eval_exam_profile_id: string | null;
}

interface DbMockAttemptForMistakes {
  id: string;
  exam_profile_id: string | null;
  track_id: string;
  responses_json: string;
  created_at: string;
}

export interface MistakeItem extends AssessmentAttempt {
  evaluation_id?: string | null;
  attempt_id?: string | null;
  section_key: string | null;
  node_titles: string[];
  review_note: string | null;
}

const VALID_ERROR_CATEGORIES = new Set<string>([
  "concept_gap",
  "misread",
  "time_pressure",
  "careless",
  "guess",
]);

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
  if (typeof val === "string" && VALID_ERROR_CATEGORIES.has(val)) {
    return val as ErrorCategory;
  }
  return null;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function splitPassageAndStem(promptMd: string): {
  passage_text: string | null;
  question_text: string;
} {
  const marker = "\n\n**Question:** ";
  const idx = promptMd.indexOf(marker);
  if (idx >= 0) {
    return {
      passage_text: promptMd.slice(0, idx).trim() || null,
      question_text: promptMd.slice(idx + marker.length).trim(),
    };
  }
  return {
    passage_text: null,
    question_text: promptMd.trim(),
  };
}

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async () => {
      const sp = req.nextUrl.searchParams;
      const examProfileId = sp.get("examProfileId")?.trim() || null;
      const errorCategoryFilter = sp.get("errorCategory")?.trim() || null;
      const confidenceFilter = sp.get("confidence")?.trim() || null;
      const onlyDangerousRaw = sp.get("onlyDangerous")?.trim() || "";
      const onlyDangerous =
        onlyDangerousRaw === "1" || onlyDangerousRaw.toLowerCase() === "true";
      const sectionKeyFilter = sp.get("sectionKey")?.trim() || null;

      const db = await getDbClient();

      // Load node metadata for section_key & node_titles enrichment
      const nodeRows = examProfileId
        ? await db.query<{ id: string; title: string; section_key: string }>(
            "SELECT id, title, section_key FROM learning_nodes WHERE exam_profile_id = ?",
            [examProfileId]
          )
        : await db.query<{ id: string; title: string; section_key: string }>(
            "SELECT id, title, section_key FROM learning_nodes"
          );

      const nodeMetaMap = new Map(nodeRows.map((n) => [n.id, n]));

      const eqSql = `
        SELECT eq.id, eq.evaluation_id, eq.bloom_level, eq.prompt_markdown,
               eq.options_json, eq.user_answer_text, eq.ai_score,
               eq.ai_feedback_markdown, eq.ideal_answer_markdown,
               eq.exam_profile_id, eq.node_ids_json, eq.question_origin,
               eq.verification_status, eq.confidence_level, eq.error_category,
               eq.time_spent_ms, e.started_at, e.completed_at,
               e.exam_profile_id AS eval_exam_profile_id
        FROM evaluation_questions eq
        JOIN evaluations e ON e.id = eq.evaluation_id
        WHERE eq.ai_score IS NOT NULL
          AND eq.ai_score < 50
          ${examProfileId ? "AND COALESCE(eq.exam_profile_id, e.exam_profile_id) = ?" : ""}
        ORDER BY COALESCE(e.completed_at, e.started_at) DESC, eq.order_index ASC
      `;

      const eqRows = examProfileId
        ? await db.query<DbMistakeQuestionRow>(eqSql, [examProfileId])
        : await db.query<DbMistakeQuestionRow>(eqSql);

      const allMistakes: MistakeItem[] = [];
      const seenIds = new Set<string>();

      for (const row of eqRows) {
        seenIds.add(row.id);
        const nodeIds = parseJsonSafe<string[]>(row.node_ids_json, []);
        const options = parseJsonSafe<string[]>(row.options_json, []);
        const { passage_text, question_text } = splitPassageAndStem(
          row.prompt_markdown || ""
        );
        const confidence = normalizeConfidence(row.confidence_level);
        const isCorrect = Number(row.ai_score ?? 0) >= 50;
        const isDangerous = confidence === "high" && !isCorrect;
        const isUnanswered = !(row.user_answer_text || "").trim();

        const nodeMetas = nodeIds
          .map((id) => nodeMetaMap.get(id))
          .filter((m): m is { id: string; title: string; section_key: string } =>
            Boolean(m)
          );
        const sectionKey = nodeMetas[0]?.section_key ?? null;
        const nodeTitles = nodeMetas.map((m) => m.title);

        allMistakes.push({
          id: row.id,
          evaluation_id: row.evaluation_id,
          attempt_id: null,
          exam_profile_id: row.exam_profile_id ?? row.eval_exam_profile_id,
          node_ids: nodeIds,
          question_id: row.id,
          question_text,
          passage_text,
          options,
          selected_option: isUnanswered ? null : row.user_answer_text,
          correct_option: row.ideal_answer_markdown,
          is_correct: isCorrect,
          is_unanswered: isUnanswered,
          question_origin: normalizeOrigin(row.question_origin),
          verification_status: normalizeVerificationStatus(row.verification_status),
          confidence_level: confidence,
          error_category: normalizeErrorCategory(row.error_category),
          is_dangerous_misconception: isDangerous,
          time_spent_ms:
            typeof row.time_spent_ms === "number" ? row.time_spent_ms : null,
          bloom_level: row.bloom_level,
          created_at: row.completed_at || row.started_at,
          section_key: sectionKey,
          node_titles: nodeTitles,
          review_note: row.ai_feedback_markdown || null,
        });
      }

      // Also inspect exam_mock_attempts JSON breakdowns/responses for any non-duplicated wrong attempts
      const mockSql = `
        SELECT id, exam_profile_id, track_id, responses_json, created_at
        FROM exam_mock_attempts
        ${examProfileId ? "WHERE COALESCE(exam_profile_id, track_id) = ?" : ""}
        ORDER BY created_at DESC
      `;
      const mockRows = examProfileId
        ? await db.query<DbMockAttemptForMistakes>(mockSql, [examProfileId])
        : await db.query<DbMockAttemptForMistakes>(mockSql);

      for (const mRow of mockRows) {
        const parsed = parseJsonSafe<unknown>(mRow.responses_json, []);
        const list: Array<Partial<AssessmentAttempt> & { review_note?: string }> =
          Array.isArray(parsed)
            ? parsed
            : parsed &&
                typeof parsed === "object" &&
                Array.isArray((parsed as { partA?: unknown[] }).partA)
              ? ((parsed as { partA: unknown[] }).partA as Array<
                  Partial<AssessmentAttempt> & { review_note?: string }
                >)
              : [];

        for (const item of list) {
          if (!item || item.is_correct !== false) continue;
          const itemId = String(item.id || item.question_id || "");
          if (!itemId || seenIds.has(itemId)) continue;
          seenIds.add(itemId);

          const nodeIds = Array.isArray(item.node_ids) ? item.node_ids : [];
          const nodeMetas = nodeIds
            .map((id) => nodeMetaMap.get(id))
            .filter(
              (m): m is { id: string; title: string; section_key: string } =>
                Boolean(m)
            );
          const confidence = normalizeConfidence(item.confidence_level);
          const isDangerous = confidence === "high";

          allMistakes.push({
            id: itemId,
            evaluation_id: null,
            attempt_id: mRow.id,
            exam_profile_id:
              item.exam_profile_id ?? mRow.exam_profile_id ?? mRow.track_id,
            node_ids: nodeIds,
            question_id: item.question_id || itemId,
            question_text: item.question_text || "Mock Question",
            passage_text: item.passage_text ?? null,
            options: Array.isArray(item.options) ? item.options : [],
            selected_option: item.selected_option ?? null,
            correct_option: item.correct_option ?? null,
            is_correct: false,
            is_unanswered: Boolean(item.is_unanswered),
            score_delta: item.score_delta,
            question_origin: normalizeOrigin(item.question_origin),
            verification_status: normalizeVerificationStatus(
              item.verification_status
            ),
            confidence_level: confidence,
            error_category: normalizeErrorCategory(item.error_category),
            is_dangerous_misconception: isDangerous,
            time_spent_ms:
              typeof item.time_spent_ms === "number" ? item.time_spent_ms : null,
            bloom_level: item.bloom_level || "analyze",
            created_at: item.created_at || mRow.created_at,
            section_key: nodeMetas[0]?.section_key ?? null,
            node_titles: nodeMetas.map((m) => m.title),
            review_note: item.review_note ?? null,
          });
        }
      }

      // Counts across all wrong attempts for this profile/scope
      const byCategory = {
        concept_gap: 0,
        misread: 0,
        time_pressure: 0,
        careless: 0,
        guess: 0,
        untagged: 0,
      };
      let dangerousMisconceptions = 0;

      for (const m of allMistakes) {
        if (m.is_dangerous_misconception) dangerousMisconceptions += 1;
        if (m.error_category && m.error_category in byCategory) {
          byCategory[m.error_category] += 1;
        } else {
          byCategory.untagged += 1;
        }
      }

      const filtered = allMistakes.filter((m) => {
        if (onlyDangerous && !m.is_dangerous_misconception) return false;
        if (confidenceFilter && m.confidence_level !== confidenceFilter) {
          return false;
        }
        if (sectionKeyFilter && m.section_key !== sectionKeyFilter) {
          return false;
        }
        if (errorCategoryFilter) {
          if (
            errorCategoryFilter === "untagged" ||
            errorCategoryFilter === "null"
          ) {
            if (m.error_category !== null) return false;
          } else if (m.error_category !== errorCategoryFilter) {
            return false;
          }
        }
        return true;
      });

      return NextResponse.json({
        items: filtered,
        counts: {
          totalWrong: allMistakes.length,
          dangerousMisconceptions,
          byCategory,
        },
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const body = (await req.json()) as {
        id?: string;
        questionId?: string;
        attemptId?: string;
        errorCategory?: string | null;
        error_category?: string | null;
        confidenceLevel?: string | null;
        confidence_level?: string | null;
        reviewNote?: string | null;
        review_note?: string | null;
      };

      const targetId = (body.id || body.questionId || "").trim();
      if (!targetId) {
        return NextResponse.json(
          { error: "id or questionId is required." },
          { status: 400 }
        );
      }

      const hasErrorCategory =
        body.errorCategory !== undefined || body.error_category !== undefined;
      const rawErrorCategory =
        body.errorCategory !== undefined ? body.errorCategory : body.error_category;
      if (
        hasErrorCategory &&
        rawErrorCategory !== null &&
        !VALID_ERROR_CATEGORIES.has(String(rawErrorCategory))
      ) {
        return NextResponse.json(
          { error: "Invalid errorCategory value." },
          { status: 400 }
        );
      }

      const hasConfidence =
        body.confidenceLevel !== undefined || body.confidence_level !== undefined;
      const rawConfidence =
        body.confidenceLevel !== undefined
          ? body.confidenceLevel
          : body.confidence_level;
      if (
        hasConfidence &&
        rawConfidence !== null &&
        rawConfidence !== "low" &&
        rawConfidence !== "medium" &&
        rawConfidence !== "high"
      ) {
        return NextResponse.json(
          { error: "Invalid confidenceLevel value." },
          { status: 400 }
        );
      }

      const hasReviewNote =
        body.reviewNote !== undefined || body.review_note !== undefined;
      const reviewNote =
        body.reviewNote !== undefined ? body.reviewNote : body.review_note;

      const db = await getDbClient();
      let updatedAny = false;
      let updatedRow: DbMistakeQuestionRow | undefined;

      const existingEq = await db.queryOne<DbMistakeQuestionRow>(
        "SELECT * FROM evaluation_questions WHERE id = ? LIMIT 1",
        [targetId]
      );

      if (existingEq) {
        const nextErrCat = hasErrorCategory
          ? normalizeErrorCategory(rawErrorCategory)
          : normalizeErrorCategory(existingEq.error_category);
        const nextConf = hasConfidence
          ? normalizeConfidence(rawConfidence)
          : normalizeConfidence(existingEq.confidence_level);
        const nextNote = hasReviewNote
          ? (reviewNote || "").trim() || null
          : existingEq.ai_feedback_markdown;

        await db.execute(
          `UPDATE evaluation_questions
           SET error_category = ?, confidence_level = ?, ai_feedback_markdown = ?
           WHERE id = ?`,
          [nextErrCat, nextConf, nextNote, targetId]
        );

        updatedRow =
          (await db.queryOne<DbMistakeQuestionRow>(
            `SELECT eq.id, eq.evaluation_id, eq.bloom_level, eq.prompt_markdown,
                    eq.options_json, eq.user_answer_text, eq.ai_score,
                    eq.ai_feedback_markdown, eq.ideal_answer_markdown,
                    eq.exam_profile_id, eq.node_ids_json, eq.question_origin,
                    eq.verification_status, eq.confidence_level, eq.error_category,
                    eq.time_spent_ms, e.started_at, e.completed_at,
                    e.exam_profile_id AS eval_exam_profile_id
             FROM evaluation_questions eq
             JOIN evaluations e ON e.id = eq.evaluation_id
             WHERE eq.id = ? LIMIT 1`,
            [targetId]
          )) ?? undefined;
        updatedAny = true;
      }

      // Also sync matching attempt inside exam_mock_attempts.responses_json if present
      const attemptCandidates = body.attemptId
        ? await db.query<DbMockAttemptForMistakes>(
            "SELECT id, exam_profile_id, track_id, responses_json, created_at FROM exam_mock_attempts WHERE id = ?",
            [body.attemptId]
          )
        : await db.query<DbMockAttemptForMistakes>(
            "SELECT id, exam_profile_id, track_id, responses_json, created_at FROM exam_mock_attempts ORDER BY created_at DESC LIMIT 25"
          );

      for (const mRow of attemptCandidates) {
        const parsed = parseJsonSafe<unknown>(mRow.responses_json, null);
        if (!parsed) continue;
        const arr = Array.isArray(parsed)
          ? parsed
          : typeof parsed === "object" &&
              Array.isArray((parsed as { partA?: unknown[] }).partA)
            ? (parsed as { partA: unknown[] }).partA
            : null;
        if (!arr) continue;

        let touched = false;
        for (const item of arr as Array<Record<string, unknown>>) {
          if (
            !item ||
            (item.id !== targetId &&
              item.question_id !== targetId &&
              item.client_question_id !== targetId)
          ) {
            continue;
          }
          if (hasErrorCategory) {
            item.error_category = normalizeErrorCategory(rawErrorCategory);
          }
          if (hasConfidence) {
            const conf = normalizeConfidence(rawConfidence);
            item.confidence_level = conf;
            item.is_dangerous_misconception =
              conf === "high" && item.is_correct === false;
          }
          if (hasReviewNote) {
            item.review_note = (reviewNote || "").trim() || null;
          }
          touched = true;
        }

        if (touched) {
          await db.execute(
            "UPDATE exam_mock_attempts SET responses_json = ? WHERE id = ?",
            [JSON.stringify(parsed), mRow.id]
          );
          updatedAny = true;
        }
      }

      if (!updatedAny) {
        return NextResponse.json(
          { error: "Logged question attempt not found." },
          { status: 404 }
        );
      }

      const hydratedItem = updatedRow
        ? (() => {
            const { passage_text, question_text } = splitPassageAndStem(
              updatedRow.prompt_markdown || ""
            );
            const confidence = normalizeConfidence(updatedRow.confidence_level);
            const isCorrect = Number(updatedRow.ai_score ?? 0) >= 50;
            return {
              id: updatedRow.id,
              exam_profile_id:
                updatedRow.exam_profile_id ?? updatedRow.eval_exam_profile_id,
              node_ids: parseJsonSafe<string[]>(updatedRow.node_ids_json, []),
              question_id: updatedRow.id,
              question_text,
              passage_text,
              options: parseJsonSafe<string[]>(updatedRow.options_json, []),
              selected_option: updatedRow.user_answer_text || null,
              correct_option: updatedRow.ideal_answer_markdown,
              is_correct: isCorrect,
              question_origin: normalizeOrigin(updatedRow.question_origin),
              verification_status: normalizeVerificationStatus(
                updatedRow.verification_status
              ),
              confidence_level: confidence,
              error_category: normalizeErrorCategory(updatedRow.error_category),
              is_dangerous_misconception: confidence === "high" && !isCorrect,
              time_spent_ms: updatedRow.time_spent_ms,
              bloom_level: updatedRow.bloom_level,
              review_note: updatedRow.ai_feedback_markdown || null,
              created_at: updatedRow.completed_at || updatedRow.started_at,
            };
          })()
        : null;

      return NextResponse.json({
        ok: true,
        id: targetId,
        item: hydratedItem,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
