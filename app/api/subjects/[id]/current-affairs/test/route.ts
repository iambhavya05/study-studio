import crypto from "node:crypto";
import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { withSubjectAccess } from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { isValidBloomLevel } from "@/lib/domains";
import {
  estimateDeterministicRubricScore,
  gradeQuestion,
  parseScoringRules,
  type ExamQuestionSpec,
  type QuestionResponseInput,
} from "@/lib/exams/scoring";
import type { BloomLevel } from "@/lib/types";
import type {
  CaEntry,
  CaEntryStatus,
  CaTestFilter,
  QuestionModality,
} from "@/types/study-studio-v6";

export interface CaGeneratedQuestion {
  id: string;
  caEntryId: string;
  chunkId: string | null;
  citation: string;
  eventDate: string;
  publicationName: string;
  headline: string;
  theme: string;
  drillMode: NonNullable<CaTestFilter["drillMode"]>;
  modality: QuestionModality;
  bloomLevel: BloomLevel;
  promptMarkdown: string;
  passageMarkdown?: string;
  options?: string[];
  correctAnswer?: string;
  subQuestions?: ExamQuestionSpec[];
  expectedKeywords?: string[];
  idealAnswerMarkdown?: string;
}

export interface CaAnswerSubmission {
  questionId: string;
  answerText?: string;
  selectedOptions?: string[];
  numericalValue?: number | string | null;
  subResponses?: Record<string, QuestionResponseInput>;
}

const VALID_DRILL_MODES = new Set<NonNullable<CaTestFilter["drillMode"]>>([
  "daily_mcq",
  "passage_mixed",
  "analytical_essay",
  "blooms_drill",
]);

function normalizeIsoDate(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  return trimmed;
}

function formatCitation(entry: Pick<CaEntry, "publication_name" | "event_date" | "headline">): string {
  return `[${entry.publication_name} · ${entry.event_date} · ${entry.headline}]`;
}

function parseJsonSafeLocal<T>(raw: string): T | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) {
      try {
        return JSON.parse(fence[1].trim()) as T;
      } catch {
        // continue
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseKeyFacts(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((x) => String(x).trim()).filter(Boolean);
    }
  } catch {
    // ignore
  }
  return [];
}

async function queryFilteredCaEntries(
  subjectId: string,
  filter: CaTestFilter
): Promise<CaEntry[]> {
  const db = await getDbClient();
  const conditions: string[] = ["e.subject_id = ?"];
  const params: unknown[] = [subjectId];

  const dateFrom = normalizeIsoDate(filter.dateFrom);
  const dateTo = normalizeIsoDate(filter.dateTo);
  if (dateFrom) {
    conditions.push("e.event_date >= ?");
    params.push(dateFrom);
  }
  if (dateTo) {
    conditions.push("e.event_date <= ?");
    params.push(dateTo);
  }

  if (filter.unverifiedOnly) {
    conditions.push("e.status <> 'verified'");
  }

  const publications = Array.isArray(filter.publications)
    ? filter.publications.map((p) => p.trim()).filter(Boolean)
    : [];
  if (publications.length > 0) {
    const placeholders = publications.map(() => "LOWER(?)").join(",");
    conditions.push(`LOWER(TRIM(e.publication_name)) IN (${placeholders})`);
    params.push(...publications);
  }

  const themes = Array.isArray(filter.themes)
    ? filter.themes.map((t) => t.trim()).filter(Boolean)
    : [];
  if (themes.length > 0) {
    const placeholders = themes.map(() => "LOWER(?)").join(",");
    conditions.push(`LOWER(TRIM(e.theme)) IN (${placeholders})`);
    params.push(...themes);
  }

  // Exclude entries whose linked study_material was explicitly deactivated, while preserving unlinked entries
  conditions.push(
    `(e.chunk_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM chunks c
       JOIN study_materials sm ON sm.id = COALESCE(c.material_id, c.source_id)
       WHERE c.id = e.chunk_id AND sm.is_active = 0
     ))`
  );

  const sql = `
    SELECT e.*
    FROM ca_entries e
    WHERE ${conditions.join(" AND ")}
    ORDER BY e.event_date DESC, e.created_at DESC
  `;

  return db.query<CaEntry>(sql, params);
}

function buildDeterministicCaQuestions(params: {
  entries: CaEntry[];
  drillMode: NonNullable<CaTestFilter["drillMode"]>;
  bloomLevels: BloomLevel[];
  questionCount: number;
}): CaGeneratedQuestion[] {
  const { entries, drillMode, bloomLevels, questionCount } = params;
  const questions: CaGeneratedQuestion[] = [];

  for (let i = 0; i < questionCount; i++) {
    const entry = entries[i % entries.length];
    const citation = formatCitation(entry);
    const facts = parseKeyFacts(entry.key_facts_json);
    const summarySentences = entry.summary_markdown
      .replace(/[#>*_`]/g, " ")
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?।])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 16);
    const coreFact =
      facts[i % Math.max(1, facts.length)] ||
      summarySentences[0] ||
      `${entry.headline} (${entry.theme})`;
    const bloomLevel = bloomLevels[i % bloomLevels.length];
    const qId = `caq-${entry.id.slice(0, 6)}-${i + 1}-${crypto.randomUUID().slice(0, 4)}`;

    const otherEntries = entries.filter((e) => e.id !== entry.id);
    const makeDistractor = (offset: number): string => {
      const other = otherEntries[(i + offset) % Math.max(1, otherEntries.length)];
      if (other) {
        const otherFact =
          parseKeyFacts(other.key_facts_json)[0] || other.headline;
        return `${otherFact.slice(0, 95)} (${other.publication_name})`;
      }
      const fallbacks = [
        `An unrelated policy claim outside ${entry.theme}`,
        `Contradicts the core finding reported on ${entry.event_date}`,
        `Applies only to an unverified historical draft`,
      ];
      return fallbacks[offset % fallbacks.length];
    };

    if (drillMode === "analytical_essay") {
      questions.push({
        id: qId,
        caEntryId: entry.id,
        chunkId: entry.chunk_id,
        citation,
        eventDate: entry.event_date,
        publicationName: entry.publication_name,
        headline: entry.headline,
        theme: entry.theme,
        drillMode,
        modality: "written_essay",
        bloomLevel: "evaluate",
        promptMarkdown: `${citation}\n\nCritically analyze **${entry.headline}** (${entry.theme}). Address the core drivers, institutional/policy implications, and potential counter-arguments.`,
        expectedKeywords: [
          ...entry.headline
            .toLowerCase()
            .split(/\W+/)
            .filter((w) => w.length >= 4)
            .slice(0, 4),
          entry.theme.toLowerCase(),
        ],
        idealAnswerMarkdown: `${entry.summary_markdown}\n\nKey facts: ${facts.join("; ") || coreFact}`,
      });
      continue;
    }

    if (drillMode === "passage_mixed") {
      const correctOpt = coreFact.slice(0, 105);
      const opts = [
        correctOpt,
        makeDistractor(1),
        makeDistractor(2),
        makeDistractor(3),
      ];
      const rotate = i % opts.length;
      const rotated = [...opts.slice(rotate), ...opts.slice(0, rotate)];
      questions.push({
        id: qId,
        caEntryId: entry.id,
        chunkId: entry.chunk_id,
        citation,
        eventDate: entry.event_date,
        publicationName: entry.publication_name,
        headline: entry.headline,
        theme: entry.theme,
        drillMode,
        modality: "passage_case_set",
        bloomLevel,
        promptMarkdown: `${citation}\n\nRead the news brief below and answer both the factual check and analytical follow-up:`,
        passageMarkdown: `**${entry.headline}** (${entry.publication_name}, ${entry.event_date})\n\n${entry.summary_markdown}`,
        subQuestions: [
          {
            id: `${qId}-sub-1`,
            modality: "mcq_single",
            promptMarkdown: `Which statement is directly supported by ${citation}?`,
            options: rotated,
            correctAnswer: correctOpt,
            chunkId: entry.chunk_id,
            citation,
          },
          {
            id: `${qId}-sub-2`,
            modality: "written_short",
            promptMarkdown: `Briefly explain the significance of this development under the theme **${entry.theme}**.`,
            expectedKeywords: entry.headline
              .toLowerCase()
              .split(/\W+/)
              .filter((w) => w.length >= 4)
              .slice(0, 4),
            idealAnswerMarkdown: coreFact,
            chunkId: entry.chunk_id,
            citation,
          },
        ],
        idealAnswerMarkdown: entry.summary_markdown,
      });
      continue;
    }

    if (drillMode === "blooms_drill" && i % 2 === 1) {
      questions.push({
        id: qId,
        caEntryId: entry.id,
        chunkId: entry.chunk_id,
        citation,
        eventDate: entry.event_date,
        publicationName: entry.publication_name,
        headline: entry.headline,
        theme: entry.theme,
        drillMode,
        modality: "written_short",
        bloomLevel,
        promptMarkdown: `${citation}\n\n[${bloomLevel.toUpperCase()}] Regarding **${entry.headline}**, explain its core mechanism and connect it to the broader **${entry.theme}** theme.`,
        expectedKeywords: [
          ...entry.headline
            .toLowerCase()
            .split(/\W+/)
            .filter((w) => w.length >= 4)
            .slice(0, 4),
          entry.theme.toLowerCase(),
        ],
        idealAnswerMarkdown: `${coreFact}\n\n${entry.summary_markdown.slice(0, 320)}`,
      });
      continue;
    }

    // daily_mcq or even items of blooms_drill
    const correctOpt = coreFact.slice(0, 105);
    const opts = [
      correctOpt,
      makeDistractor(1),
      makeDistractor(2),
      makeDistractor(3),
    ];
    const rotate = i % opts.length;
    const rotated = [...opts.slice(rotate), ...opts.slice(0, rotate)];
    questions.push({
      id: qId,
      caEntryId: entry.id,
      chunkId: entry.chunk_id,
      citation,
      eventDate: entry.event_date,
      publicationName: entry.publication_name,
      headline: entry.headline,
      theme: entry.theme,
      drillMode,
      modality: "mcq_single",
      bloomLevel,
      promptMarkdown: `${citation}\n\nWith reference to **${entry.headline}**, which statement is accurate?`,
      options: rotated,
      correctAnswer: correctOpt,
      idealAnswerMarkdown: `${correctOpt} — Source: ${citation}`,
    });
  }

  return questions;
}

async function generateCaQuestionsWithAI(params: {
  subjectTitle: string;
  entries: CaEntry[];
  drillMode: NonNullable<CaTestFilter["drillMode"]>;
  bloomLevels: BloomLevel[];
  questionCount: number;
}): Promise<CaGeneratedQuestion[] | null> {
  const { subjectTitle, entries, drillMode, bloomLevels, questionCount } = params;
  const entryById = new Map(entries.map((e) => [e.id, e]));

  const payload = entries.slice(0, 20).map((e) => ({
    caEntryId: e.id,
    citation: formatCitation(e),
    eventDate: e.event_date,
    publication: e.publication_name,
    theme: e.theme,
    headline: e.headline,
    summary: e.summary_markdown.slice(0, 700),
    keyFacts: parseKeyFacts(e.key_facts_json).slice(0, 5),
  }));

  const systemInstruction = [
    `You are generating a date-bounded Current Affairs verification quiz for "${subjectTitle}".`,
    `Drill Mode: ${drillMode}. Target Bloom's levels: ${bloomLevels.join(", ")}.`,
    `STRICT GROUNDING: Generate exactly ${questionCount} questions using ONLY the supplied caEntryId items. Every question MUST cite its exact source entry as [Publication · Date · Headline].`,
    drillMode === "daily_mcq"
      ? `Every question must be modality "mcq_single" with 4 plausible options and exact correctAnswer.`
      : drillMode === "analytical_essay"
        ? `Every question must be modality "written_essay" with expectedKeywords and idealAnswerMarkdown.`
        : drillMode === "passage_mixed"
          ? `Every question must be modality "passage_case_set" with passageMarkdown and 2 subQuestions (one mcq_single with 4 options + correctAnswer, one written_short with expectedKeywords + idealAnswerMarkdown).`
          : `Mix "mcq_single" and "written_short" across the requested Bloom's levels.`,
  ].join("\n\n");

  try {
    const raw = await completeStructuredJson({
      systemInstruction,
      prompt: JSON.stringify({ entries: payload, questionCount }),
      jsonDescription: `{ "questions": [{ "caEntryId": "string", "bloomLevel": "remember|understand|apply|analyze|evaluate|create", "modality": "mcq_single|passage_case_set|written_short|written_essay", "promptMarkdown": "string", "passageMarkdown": "string", "options": ["string"], "correctAnswer": "string", "subQuestions": [{ "modality": "mcq_single|written_short", "promptMarkdown": "string", "options": ["string"], "correctAnswer": "string", "expectedKeywords": ["string"], "idealAnswerMarkdown": "string" }], "expectedKeywords": ["string"], "idealAnswerMarkdown": "string" }] }`,
      temperature: 0.25,
    });

    const parsed = parseJsonSafeLocal<{ questions?: Array<Record<string, unknown>> }>(
      raw
    );
    const items = parsed?.questions;
    if (!Array.isArray(items) || items.length === 0) return null;

    const fallbackList = buildDeterministicCaQuestions({
      entries,
      drillMode,
      bloomLevels,
      questionCount,
    });

    return items.slice(0, questionCount).map((rawItem, idx) => {
      const requestedEntryId = String(rawItem.caEntryId || "");
      // Strict guard: never allow out-of-range caEntryId!
      const entry = entryById.get(requestedEntryId) ?? entries[idx % entries.length];
      const citation = formatCitation(entry);
      const qId = `caq-${entry.id.slice(0, 6)}-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`;
      const rawBloom = String(rawItem.bloomLevel || "");
      const bloomLevel: BloomLevel = isValidBloomLevel(rawBloom)
        ? rawBloom
        : bloomLevels[idx % bloomLevels.length];

      const fallbackQ = fallbackList[idx % fallbackList.length];
      const rawMod = String(rawItem.modality || fallbackQ.modality);

      if (drillMode === "passage_mixed" || rawMod === "passage_case_set") {
        const subRaw = Array.isArray(rawItem.subQuestions)
          ? rawItem.subQuestions
          : [];
        if (subRaw.length === 0) {
          return { ...fallbackQ, id: qId };
        }
        const subQuestions: ExamQuestionSpec[] = subRaw.map((s, sIdx) => {
          const obj = (s || {}) as Record<string, unknown>;
          const isMcq = obj.modality === "mcq_single" && Array.isArray(obj.options);
          return {
            id: `${qId}-sub-${sIdx + 1}`,
            modality: isMcq ? "mcq_single" : "written_short",
            promptMarkdown: String(obj.promptMarkdown || "Explain based on the news item."),
            options: isMcq ? (obj.options as unknown[]).map(String).slice(0, 6) : undefined,
            correctAnswer:
              typeof obj.correctAnswer === "string" ? obj.correctAnswer : undefined,
            expectedKeywords: Array.isArray(obj.expectedKeywords)
              ? obj.expectedKeywords.map(String)
              : undefined,
            idealAnswerMarkdown:
              typeof obj.idealAnswerMarkdown === "string"
                ? obj.idealAnswerMarkdown
                : undefined,
            chunkId: entry.chunk_id,
            citation,
          };
        });
        return {
          id: qId,
          caEntryId: entry.id,
          chunkId: entry.chunk_id,
          citation,
          eventDate: entry.event_date,
          publicationName: entry.publication_name,
          headline: entry.headline,
          theme: entry.theme,
          drillMode,
          modality: "passage_case_set",
          bloomLevel,
          promptMarkdown: `${citation}\n\n${String(rawItem.promptMarkdown || "Analyze the news excerpt:")}`,
          passageMarkdown:
            typeof rawItem.passageMarkdown === "string" && rawItem.passageMarkdown.trim()
              ? rawItem.passageMarkdown.trim()
              : entry.summary_markdown,
          subQuestions,
          idealAnswerMarkdown:
            typeof rawItem.idealAnswerMarkdown === "string"
              ? rawItem.idealAnswerMarkdown
              : entry.summary_markdown,
        };
      }

      const isMcq =
        rawMod === "mcq_single" &&
        Array.isArray(rawItem.options) &&
        rawItem.options.length >= 2 &&
        typeof rawItem.correctAnswer === "string" &&
        rawItem.correctAnswer.trim().length > 0;

      if (drillMode === "daily_mcq" && !isMcq) {
        return { ...fallbackQ, id: qId };
      }

      const modality: QuestionModality =
        drillMode === "analytical_essay"
          ? "written_essay"
          : isMcq
            ? "mcq_single"
            : "written_short";

      const rawPrompt =
        typeof rawItem.promptMarkdown === "string" && rawItem.promptMarkdown.trim()
          ? rawItem.promptMarkdown.trim()
          : fallbackQ.promptMarkdown;
      const promptWithCitation = rawPrompt.includes(entry.headline)
        ? rawPrompt
        : `${citation}\n\n${rawPrompt}`;

      return {
        id: qId,
        caEntryId: entry.id,
        chunkId: entry.chunk_id,
        citation,
        eventDate: entry.event_date,
        publicationName: entry.publication_name,
        headline: entry.headline,
        theme: entry.theme,
        drillMode,
        modality,
        bloomLevel,
        promptMarkdown: promptWithCitation,
        options: isMcq
          ? (rawItem.options as unknown[]).map(String).slice(0, 6)
          : undefined,
        correctAnswer: isMcq ? String(rawItem.correctAnswer) : undefined,
        expectedKeywords: Array.isArray(rawItem.expectedKeywords)
          ? rawItem.expectedKeywords.map(String)
          : fallbackQ.expectedKeywords,
        idealAnswerMarkdown:
          typeof rawItem.idealAnswerMarkdown === "string"
            ? rawItem.idealAnswerMarkdown
            : fallbackQ.idealAnswerMarkdown,
      };
    });
  } catch {
    return null;
  }
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async () => {
      const db = await getDbClient();
      const rows = await db.query<
        Pick<CaEntry, "publication_name" | "theme" | "event_date" | "status">
      >(
        `SELECT publication_name, theme, event_date, status
         FROM ca_entries
         WHERE subject_id = ?
         ORDER BY event_date ASC`,
        [subjectId]
      );

      const publications = Array.from(
        new Set(rows.map((r) => r.publication_name.trim()).filter(Boolean))
      ).sort();
      const themes = Array.from(
        new Set(rows.map((r) => r.theme.trim()).filter(Boolean))
      ).sort();
      const unverifiedCount = rows.filter((r) => r.status !== "verified").length;

      return NextResponse.json({
        totalEntries: rows.length,
        unverifiedCount,
        dateMin: rows[0]?.event_date ?? null,
        dateMax: rows[rows.length - 1]?.event_date ?? null,
        publications,
        themes,
      });
    });
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async ({ subject, scope }) => {
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const body = (await req.json()) as {
        action?: "generate" | "submit";
        filter?: Partial<CaTestFilter>;
        questions?: CaGeneratedQuestion[];
        answers?:
          | Record<string, CaAnswerSubmission | QuestionResponseInput>
          | CaAnswerSubmission[];
      };

      const action = body.action || "generate";
      const rawFilter = body.filter || {};
      const dateFrom = normalizeIsoDate(rawFilter.dateFrom) || "";
      const dateTo = normalizeIsoDate(rawFilter.dateTo) || "";

      if (dateFrom && dateTo && dateFrom > dateTo) {
        return NextResponse.json(
          { error: "dateFrom cannot be later than dateTo." },
          { status: 400 }
        );
      }

      const drillMode: NonNullable<CaTestFilter["drillMode"]> =
        rawFilter.drillMode && VALID_DRILL_MODES.has(rawFilter.drillMode)
          ? rawFilter.drillMode
          : "daily_mcq";

      const bloomLevels: BloomLevel[] =
        Array.isArray(rawFilter.bloomLevels) &&
        rawFilter.bloomLevels.filter(isValidBloomLevel).length > 0
          ? rawFilter.bloomLevels.filter(isValidBloomLevel)
          : ["remember", "understand", "apply", "analyze"];

      const questionCount = Math.min(
        20,
        Math.max(1, Math.round(Number(rawFilter.questionCount) || 5))
      );

      const filter: CaTestFilter = {
        dateFrom,
        dateTo,
        publications: Array.isArray(rawFilter.publications)
          ? rawFilter.publications.map((s) => String(s).trim()).filter(Boolean)
          : undefined,
        themes: Array.isArray(rawFilter.themes)
          ? rawFilter.themes.map((s) => String(s).trim()).filter(Boolean)
          : undefined,
        unverifiedOnly: Boolean(rawFilter.unverifiedOnly),
        drillMode,
        bloomLevels,
        questionCount,
      };

      // Strict filter query — ZERO out-of-range leakage
      const matchedEntries = await queryFilteredCaEntries(subjectId, filter);
      if (matchedEntries.length === 0) {
        return NextResponse.json(
          {
            error:
              "No current affairs entries match the selected date range and filters.",
          },
          { status: 400 }
        );
      }

      if (action === "generate") {
        let questions: CaGeneratedQuestion[] | null = null;
        let generatorMode: "ai" | "deterministic" = "deterministic";

        if (await hasConfiguredApiKey()) {
          questions = await generateCaQuestionsWithAI({
            subjectTitle: subject.title,
            entries: matchedEntries,
            drillMode,
            bloomLevels,
            questionCount,
          });
          if (questions) generatorMode = "ai";
        }

        if (!questions) {
          questions = buildDeterministicCaQuestions({
            entries: matchedEntries,
            drillMode,
            bloomLevels,
            questionCount,
          });
        }

        return NextResponse.json({
          subjectId,
          filter,
          matchedEntryCount: matchedEntries.length,
          matchedEntries: matchedEntries.map((e) => ({
            id: e.id,
            event_date: e.event_date,
            publication_name: e.publication_name,
            headline: e.headline,
            theme: e.theme,
            status: e.status,
          })),
          questions,
          generatorMode,
          generatedAt: nowIso(),
        });
      }

      if (action === "submit") {
        const questions = Array.isArray(body.questions) ? body.questions : [];
        if (questions.length === 0) {
          return NextResponse.json(
            { error: "questions array is required for submission." },
            { status: 400 }
          );
        }

        const matchedById = new Map(matchedEntries.map((e) => [e.id, e]));
        const answerMap = new Map<string, QuestionResponseInput>();
        if (Array.isArray(body.answers)) {
          for (const a of body.answers) {
            if (a?.questionId) {
              answerMap.set(a.questionId, a);
            }
          }
        } else if (body.answers && typeof body.answers === "object") {
          for (const [k, v] of Object.entries(body.answers)) {
            answerMap.set(k, { ...v, questionId: v.questionId || k });
          }
        }

        // Batch-grade subjective items (written_short / written_essay) via AI if configured
        const aiGradesByQId: Record<
          string,
          { rubricScore: number; feedbackMarkdown: string; idealAnswerMarkdown?: string }
        > = {};

        const subjectiveToGrade: {
          qId: string;
          prompt: string;
          ideal: string;
          answer: string;
          citation: string;
        }[] = [];

        for (const q of questions) {
          const resp = answerMap.get(q.id);
          if (q.modality === "written_short" || q.modality === "written_essay") {
            const ansText = (resp?.answerText || "").trim();
            if (ansText) {
              subjectiveToGrade.push({
                qId: q.id,
                prompt: q.promptMarkdown,
                ideal: q.idealAnswerMarkdown || "",
                answer: ansText,
                citation: q.citation,
              });
            }
          } else if (q.modality === "passage_case_set" && q.subQuestions?.length) {
            for (const sub of q.subQuestions) {
              if (
                sub.modality === "written_short" ||
                sub.modality === "written_essay"
              ) {
                const subAns = (
                  resp?.subResponses?.[sub.id]?.answerText || ""
                ).trim();
                if (subAns) {
                  subjectiveToGrade.push({
                    qId: sub.id,
                    prompt: sub.promptMarkdown,
                    ideal: sub.idealAnswerMarkdown || "",
                    answer: subAns,
                    citation: q.citation,
                  });
                }
              }
            }
          }
        }

        if (subjectiveToGrade.length > 0 && (await hasConfiguredApiKey())) {
          try {
            const raw = await completeStructuredJson({
              systemInstruction: `Grade each Current Affairs written response on a strict 0.0 to 1.0 rubricScore with concise feedbackMarkdown and idealAnswerMarkdown.`,
              prompt: JSON.stringify({ items: subjectiveToGrade }),
              jsonDescription: `{ "grades": [{ "qId": "string", "rubricScore": number, "feedbackMarkdown": "string", "idealAnswerMarkdown": "string" }] }`,
              temperature: 0.15,
            });
            const parsed = parseJsonSafeLocal<{
              grades?: {
                qId?: string;
                rubricScore?: number;
                feedbackMarkdown?: string;
                idealAnswerMarkdown?: string;
              }[];
            }>(raw);
            if (Array.isArray(parsed?.grades)) {
              for (const g of parsed.grades) {
                if (
                  g.qId &&
                  typeof g.rubricScore === "number" &&
                  Number.isFinite(g.rubricScore)
                ) {
                  aiGradesByQId[g.qId] = {
                    rubricScore: Math.min(1, Math.max(0, g.rubricScore)),
                    feedbackMarkdown:
                      (g.feedbackMarkdown || "").trim() ||
                      "Evaluated against cited news facts.",
                    idealAnswerMarkdown: g.idealAnswerMarkdown,
                  };
                }
              }
            }
          } catch {
            // Fall back cleanly to deterministic rubric below
          }
        }

        const caRules = parseScoringRules({
          correct_marks: 100,
          wrong_penalty: 0,
          blank_penalty: 0,
        });

        const entryScores = new Map<string, number[]>();
        const gradedQuestions = questions.map((q) => {
          const resp = answerMap.get(q.id)
            ? { ...answerMap.get(q.id)! }
            : { questionId: q.id };

          // Apply AI rubric or deterministic rubric onto subjective items
          if (q.modality === "written_short" || q.modality === "written_essay") {
            const aiG = aiGradesByQId[q.id];
            if (aiG) {
              resp.rubricScore = aiG.rubricScore;
              resp.feedbackMarkdown = aiG.feedbackMarkdown;
            } else if ((resp.answerText || "").trim()) {
              resp.rubricScore = estimateDeterministicRubricScore(
                {
                  id: q.id,
                  modality: q.modality,
                  promptMarkdown: q.promptMarkdown,
                  expectedKeywords: q.expectedKeywords,
                  idealAnswerMarkdown: q.idealAnswerMarkdown,
                },
                resp
              );
            }
          } else if (
            q.modality === "passage_case_set" &&
            q.subQuestions?.length &&
            resp.subResponses
          ) {
            const clonedSubs = { ...resp.subResponses };
            for (const sub of q.subQuestions) {
              if (
                sub.modality === "written_short" ||
                sub.modality === "written_essay"
              ) {
                const subR = clonedSubs[sub.id]
                  ? { ...clonedSubs[sub.id] }
                  : { questionId: sub.id };
                const aiG = aiGradesByQId[sub.id];
                if (aiG) {
                  subR.rubricScore = aiG.rubricScore;
                  subR.feedbackMarkdown = aiG.feedbackMarkdown;
                } else if ((subR.answerText || "").trim()) {
                  subR.rubricScore = estimateDeterministicRubricScore(sub, subR);
                }
                clonedSubs[sub.id] = subR;
              }
            }
            resp.subResponses = clonedSubs;
          }

          const spec: ExamQuestionSpec = {
            id: q.id,
            modality: q.modality,
            promptMarkdown: q.promptMarkdown,
            options: q.options,
            correctAnswer: q.correctAnswer,
            subQuestions: q.subQuestions,
            expectedKeywords: q.expectedKeywords,
            idealAnswerMarkdown: q.idealAnswerMarkdown,
            chunkId: q.chunkId,
            citation: q.citation,
          };

          const grade = gradeQuestion(spec, resp, caRules);
          const qPct = Math.round(
            grade.maxMarks > 0
              ? Math.min(100, Math.max(0, (grade.marks / grade.maxMarks) * 100))
              : 0
          );

          // Strict guard: only record scores for entries inside the filtered matched set
          if (matchedById.has(q.caEntryId)) {
            const arr = entryScores.get(q.caEntryId) ?? [];
            arr.push(qPct);
            entryScores.set(q.caEntryId, arr);
          }

          const feedback =
            resp.feedbackMarkdown ||
            (qPct >= 75
              ? `Strong recall grounded in ${q.citation}.`
              : qPct >= 55
                ? `Partially accurate; review key details from ${q.citation}.`
                : `Needs review — revisit ${q.citation}.`);

          return {
            questionId: q.id,
            caEntryId: q.caEntryId,
            citation: q.citation,
            scorePercent: qPct,
            outcome: grade.outcome,
            feedbackMarkdown: feedback,
            idealAnswerMarkdown: q.idealAnswerMarkdown || "",
            subResults: grade.subResults,
          };
        });

        const totalScorePercent =
          gradedQuestions.length > 0
            ? Math.round(
                gradedQuestions.reduce((acc, g) => acc + g.scorePercent, 0) /
                  gradedQuestions.length
              )
            : 0;

        const db = await getDbClient();
        const ts = nowIso();
        const updatedEntries: Array<{
          id: string;
          event_date: string;
          publication_name: string;
          headline: string;
          theme: string;
          status: CaEntryStatus;
          last_tested_at: string;
          entryScorePercent: number;
        }> = [];
        const loggedGaps: Array<{
          id: string;
          concept_label: string;
          gap_score: number;
          ca_entry_id: string;
        }> = [];

        await db.transaction(async (tx) => {
          for (const [entryId, scores] of entryScores.entries()) {
            const entry = matchedById.get(entryId);
            if (!entry) continue;

            const avgScore = Math.round(
              scores.reduce((a, b) => a + b, 0) / scores.length
            );
            const nextStatus: CaEntryStatus =
              avgScore >= 75
                ? "verified"
                : avgScore < 55
                  ? "needs_review"
                  : "supposedly_consumed";

            await tx.execute(
              `UPDATE ca_entries
               SET status = ?, last_tested_at = ?, updated_at = ?
               WHERE id = ? AND subject_id = ?`,
              [nextStatus, ts, ts, entry.id, subjectId]
            );

            if (entry.chunk_id) {
              await tx.execute(
                "UPDATE chunks SET status = ? WHERE id = ? AND subject_id = ?",
                [nextStatus, entry.chunk_id, subjectId]
              );
            }

            updatedEntries.push({
              id: entry.id,
              event_date: entry.event_date,
              publication_name: entry.publication_name,
              headline: entry.headline,
              theme: entry.theme,
              status: nextStatus,
              last_tested_at: ts,
              entryScorePercent: avgScore,
            });

            // Log misses (< 55%) into knowledge_gaps table
            if (avgScore < 55) {
              const conceptLabel = `[${entry.publication_name} · ${entry.event_date}] ${entry.headline}`.slice(
                0,
                96
              );
              const gapScore = Math.min(100, Math.max(25, 100 - avgScore));
              const signals = {
                source_type: "quiz",
                ca_entry_id: entry.id,
                citation: formatCitation(entry),
                dwell_ms: 0,
                word_count: entry.summary_markdown.split(/\s+/).filter(Boolean).length,
                dwell_z_score: 0,
                revisit_count: 0,
                doubt_count: 0,
                red_orange_highlight_count: 0,
                evaluation_miss_count: scores.filter((s) => s < 55).length,
                tutor_mistake_count: 0,
                reasons: [
                  `Scored ${avgScore}% on Current Affairs quiz for ${formatCitation(entry)}`,
                ],
              };

              const existingGap =
                (await tx.queryOne<{ id: string }>(
                  `SELECT id FROM knowledge_gaps
                   WHERE subject_id = ? AND user_id = ? AND concept_label = ?
                   LIMIT 1`,
                  [subjectId, effectiveUserId, conceptLabel]
                )) ?? undefined;

              if (existingGap) {
                await tx.execute(
                  `UPDATE knowledge_gaps
                   SET chunk_id = ?, gap_score = ?, signals_json = ?, status = 'open', updated_at = ?
                   WHERE id = ? AND user_id = ?`,
                  [
                    entry.chunk_id ?? null,
                    gapScore,
                    JSON.stringify(signals),
                    ts,
                    existingGap.id,
                    effectiveUserId,
                  ]
                );
                loggedGaps.push({
                  id: existingGap.id,
                  concept_label: conceptLabel,
                  gap_score: gapScore,
                  ca_entry_id: entry.id,
                });
              } else {
                const gapId = newId();
                await tx.execute(
                  `INSERT INTO knowledge_gaps (
                    id, user_id, subject_id, chunk_id, block_index, concept_label,
                    gap_score, signals_json, status, updated_at
                  ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'open', ?)`,
                  [
                    gapId,
                    effectiveUserId,
                    subjectId,
                    entry.chunk_id ?? null,
                    conceptLabel,
                    gapScore,
                    JSON.stringify(signals),
                    ts,
                  ]
                );
                loggedGaps.push({
                  id: gapId,
                  concept_label: conceptLabel,
                  gap_score: gapScore,
                  ca_entry_id: entry.id,
                });
              }
            }
          }
        });

        return NextResponse.json({
          subjectId,
          filter,
          scorePercent: totalScorePercent,
          totalQuestions: gradedQuestions.length,
          gradedQuestions,
          updatedEntries,
          loggedGaps,
          testedAt: ts,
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
