import crypto from "node:crypto";
import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { aiProvider, completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { withTrackAccess } from "@/lib/auth/guards";
import { listChunksBySubject, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  estimateDeterministicRubricScore,
  normalizeErrorLogs,
  parseGateRules,
  parseScoringRules,
  scoreStage,
  sectionSpecFromRecord,
  type AdaptiveDifficulty,
  type ExamQuestionSpec,
  type QuestionResponseInput,
  type StageScoreResult,
} from "@/lib/exams/scoring";
import {
  MAX_AUDIO_UPLOAD_BYTES,
  MAX_IMAGE_UPLOAD_BYTES,
  saveUploadedFile,
  UploadValidationError,
  validateAudioUpload,
  validateImageUpload,
} from "@/lib/ingestion/extractors";
import { filterActiveChunksForSubject } from "@/lib/materials/store";
import type { Chunk } from "@/lib/types";
import type {
  CaEntry,
  ExamMockAttempt,
  ExamMockMode,
  ExamSection,
  ExamStage,
  QuestionModality,
  TrackSubjectLink,
} from "@/types/study-studio-v6";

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

function parseJsonSafeLocal<T>(raw: string): T | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (match) {
      try {
        return JSON.parse(match[1].trim()) as T;
      } catch {
        // continue
      }
    }
    const firstObj = trimmed.indexOf("{");
    const lastObj = trimmed.lastIndexOf("}");
    if (firstObj >= 0 && lastObj > firstObj) {
      try {
        return JSON.parse(trimmed.slice(firstObj, lastObj + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseModalitiesJson(raw: string): QuestionModality[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const valid = parsed.filter(
        (m): m is QuestionModality =>
          typeof m === "string" && VALID_MODALITIES.has(m as QuestionModality)
      );
      if (valid.length > 0) return valid;
    }
  } catch {
    // ignore
  }
  return ["mcq_single"];
}

async function loadTrackExamEntities(trackId: string): Promise<{
  stages: ExamStage[];
  sections: ExamSection[];
  subjectLinks: TrackSubjectLink[];
}> {
  const db = await getDbClient();
  const stages = await db.query<ExamStage>(
    "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC",
    [trackId]
  );
  const rawSections = await db.query<
    Omit<ExamSection, "is_optional" | "is_exempt"> & {
      is_optional: number;
      is_exempt: number;
    }
  >(
    "SELECT * FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC",
    [trackId]
  );
  const sections: ExamSection[] = rawSections.map((s) => ({
    ...s,
    is_optional: Boolean(s.is_optional),
    is_exempt: Boolean(s.is_exempt),
  }));
  const subjectLinks = await db.query<TrackSubjectLink>(
    `SELECT ts.*, s.title AS subject_title, s.subject_mode AS subject_mode
     FROM track_subjects ts
     JOIN subjects s ON s.id = ts.subject_id
     WHERE ts.track_id = ?
     ORDER BY ts.order_index ASC`,
    [trackId]
  );

  return { stages, sections, subjectLinks };
}

interface GroundingMaterial {
  chunkId: string | null;
  title: string;
  content: string;
  citation: string;
}

async function loadGroundingMaterials(
  subjectIds: string[]
): Promise<GroundingMaterial[]> {
  const db = await getDbClient();
  const materials: GroundingMaterial[] = [];
  const seenChunks = new Set<string>();

  for (const subjectId of subjectIds) {
    if (!subjectId) continue;
    const allChunks = await listChunksBySubject(subjectId);
    const activeChunks: Chunk[] = await filterActiveChunksForSubject(
      subjectId,
      allChunks
    );
    for (const ch of activeChunks) {
      if (seenChunks.has(ch.id)) continue;
      seenChunks.add(ch.id);
      const cleaned = (ch.content_markdown || "").replace(/\s+/g, " ").trim();
      if (!cleaned) continue;
      materials.push({
        chunkId: ch.id,
        title: `${ch.chapter_title} — ${ch.topic_title}`,
        content: ch.content_markdown,
        citation: `${ch.chapter_title} · ${ch.topic_title}`,
      });
    }

    // Also include recent CA entries if subject has Current Affairs items
    const caRows = await db.query<CaEntry>(
      `SELECT * FROM ca_entries
       WHERE subject_id = ?
       ORDER BY event_date DESC
       LIMIT 15`,
      [subjectId]
    );
    for (const ca of caRows) {
      materials.push({
        chunkId: ca.chunk_id ?? null,
        title: ca.headline,
        content: `${ca.headline}\n${ca.summary_markdown}`,
        citation: `[${ca.publication_name} · ${ca.event_date} · ${ca.headline}]`,
      });
    }
  }

  return materials;
}

function extractSentences(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`]/g, " ")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20);
}

function extractKeyPhrases(text: string, fallback: string): string[] {
  const words = text
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 5);
  const unique = Array.from(new Set(words)).slice(0, 10);
  return unique.length > 0 ? unique : [fallback];
}

function extractNumberFromText(text: string): {
  value: number;
  contextHint: string;
} {
  const matches = Array.from(text.matchAll(/\b(\d{1,4}(?:\.\d{1,2})?)\b/g));
  for (const m of matches) {
    const num = Number(m[1]);
    if (Number.isFinite(num) && num > 0) {
      const idx = m.index ?? 0;
      const snippet = text
        .slice(Math.max(0, idx - 35), Math.min(text.length, idx + 45))
        .replace(/\s+/g, " ")
        .trim();
      return { value: num, contextHint: snippet };
    }
  }
  const wordCount = Math.max(5, text.trim().split(/\s+/).length);
  return {
    value: wordCount,
    contextHint: "approximate key-term/word count reference",
  };
}

function buildDeterministicQuestion(params: {
  id: string;
  sectionId: string;
  modality: QuestionModality;
  index: number;
  material: GroundingMaterial;
  allMaterials: GroundingMaterial[];
  difficulty: "easy" | "medium" | "hard";
  rulesTolerance: number;
}): ExamQuestionSpec {
  const {
    id,
    sectionId,
    modality,
    index,
    material,
    allMaterials,
    difficulty,
    rulesTolerance,
  } = params;
  const sentences = extractSentences(material.content);
  const primarySentence =
    sentences[index % Math.max(1, sentences.length)] ||
    material.content.slice(0, 180).trim() ||
    `Core concept of ${material.title}.`;
  const keywords = extractKeyPhrases(material.content, material.title);

  const distractorMaterials = allMaterials.filter(
    (m) => m.title !== material.title
  );
  const distractorSentences = distractorMaterials.flatMap((m) =>
    extractSentences(m.content)
  );

  const makeDistractor = (offset: number): string => {
    const candidate =
      distractorSentences[(index + offset) % Math.max(1, distractorSentences.length)];
    if (candidate && candidate !== primarySentence) {
      return candidate.slice(0, 110);
    }
    return `Unrelated premise outside "${material.title}" (${offset + 1})`;
  };

  switch (modality) {
    case "mcq_single": {
      const correctOpt = primarySentence.slice(0, 110);
      const options = [
        correctOpt,
        makeDistractor(1),
        makeDistractor(2),
        makeDistractor(3),
      ];
      const rotate = index % options.length;
      const rotated = [
        ...options.slice(rotate),
        ...options.slice(0, rotate),
      ];
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Based on **${material.title}**, which statement accurately reflects the source material?`,
        options: rotated,
        correctAnswer: correctOpt,
        idealAnswerMarkdown: `${correctOpt} (${material.citation})`,
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };
    }

    case "mcq_multi_partial": {
      const s1 = (sentences[0] || primarySentence).slice(0, 95);
      const s2 = (sentences[1] || `Key focus of ${material.title}: ${keywords[0]}`).slice(
        0,
        95
      );
      const options = [
        s1,
        s2,
        makeDistractor(1),
        makeDistractor(2),
      ];
      const uniqueOpts = Array.from(new Set(options));
      while (uniqueOpts.length < 4) {
        uniqueOpts.push(`Unsupported claim #${uniqueOpts.length + 1}`);
      }
      const correctOptions = [s1, s2].filter((x, i, arr) => arr.indexOf(x) === i);
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Select **all** statements grounded in **${material.title}**:`,
        options: uniqueOpts,
        correctOptions,
        idealAnswerMarkdown: correctOptions.join("; "),
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };
    }

    case "numerical_tolerance": {
      const extracted = extractNumberFromText(material.content);
      const tolerance =
        rulesTolerance > 0
          ? rulesTolerance
          : Math.max(1, Math.round(extracted.value * 0.05 * 100) / 100);
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Referencing **${material.title}** (${extracted.contextHint}), enter the exact numeric figure (or nearest value within ±${tolerance}):`,
        expectedNumber: extracted.value,
        numericalTolerance: tolerance,
        idealAnswerMarkdown: `Expected value: **${extracted.value}** (tolerance ±${tolerance}).`,
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };
    }

    case "matrix_match": {
      const pairsSource = [material, ...distractorMaterials].slice(0, 3);
      while (pairsSource.length < 3) {
        pairsSource.push(material);
      }
      const matrixRows = pairsSource.map(
        (m, idx) => `Item ${idx + 1}: ${m.title.slice(0, 42)}`
      );
      const matrixCols = pairsSource.map((m, idx) => {
        const kw = extractKeyPhrases(m.content, m.title)[idx % 2] || m.title;
        return `${String.fromCharCode(65 + idx)}) ${kw.slice(0, 36)}`;
      });
      const matrixPairs: Record<string, string> = {};
      matrixRows.forEach((row, idx) => {
        matrixPairs[row] = matrixCols[idx];
      });
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Match each topic in Column I with its corresponding concept in Column II:`,
        matrixRows,
        matrixCols,
        matrixPairs,
        idealAnswerMarkdown: matrixRows
          .map((r, i) => `${r} -> ${matrixCols[i]}`)
          .join("\n"),
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };
    }

    case "passage_case_set": {
      const excerpt = material.content.slice(0, 750).trim();
      const s1 = primarySentence.slice(0, 100);
      const num = extractNumberFromText(excerpt);
      const subQuestions: ExamQuestionSpec[] = [
        {
          id: `${id}-sub-1`,
          sectionId,
          modality: "mcq_single",
          promptMarkdown: `According to the passage on **${material.title}**, which conclusion holds?`,
          options: [s1, makeDistractor(1), makeDistractor(2), makeDistractor(3)],
          correctAnswer: s1,
          chunkId: material.chunkId,
          citation: material.citation,
        },
        {
          id: `${id}-sub-2`,
          sectionId,
          modality: "numerical_tolerance",
          promptMarkdown: `Identify the quantitative value referenced in the passage (${num.contextHint}):`,
          expectedNumber: num.value,
          numericalTolerance: Math.max(0.5, rulesTolerance),
          chunkId: material.chunkId,
          citation: material.citation,
        },
        {
          id: `${id}-sub-3`,
          sectionId,
          modality: "written_short",
          promptMarkdown: `Summarize the primary causal mechanism or rule demonstrated in this passage.`,
          expectedKeywords: keywords.slice(0, 5),
          idealAnswerMarkdown: primarySentence,
          chunkId: material.chunkId,
          citation: material.citation,
        },
      ];
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Case Study: **${material.title}**`,
        passageMarkdown: excerpt || `Study excerpt on ${material.title}.`,
        subQuestions,
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };
    }

    case "listening_audio": {
      const transcript = sentences.slice(0, 3).join(" ") || primarySentence;
      const correctOpt = primarySentence.slice(0, 105);
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Listen carefully to the audio briefing on **${material.title}** and choose the accurate takeaway:`,
        audioTranscript: transcript,
        maxReplays: 2,
        options: [correctOpt, makeDistractor(1), makeDistractor(2), makeDistractor(3)],
        correctAnswer: correctOpt,
        expectedKeywords: keywords.slice(0, 4),
        idealAnswerMarkdown: transcript,
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };
    }

    case "speaking_recorded":
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Speak for 60–90 seconds explaining **${material.title}**, covering key mechanisms, conditions, and implications.`,
        expectedKeywords: keywords.slice(0, 6),
        idealAnswerMarkdown: primarySentence,
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };

    case "oral_interview_viva":
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Viva Defense Prompt (**${material.title}**): Defend how "${keywords[0]}" applies in edge cases and why counter-arguments fail.`,
        expectedKeywords: keywords.slice(0, 6),
        idealAnswerMarkdown: primarySentence,
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };

    case "written_essay":
      return {
        id,
        sectionId,
        modality,
        promptMarkdown: `Analytical Essay (~500 words target) — **${material.title}**: Take a clear, nuanced position on the core tension in this topic. Structure your essay with an explicit Thesis, 2–3 reasoned Pillars of argument, Counter-argument & rebuttal, and a concise Synthesis.`,
        expectedKeywords: keywords.slice(0, 6),
        idealAnswerMarkdown: sentences.slice(0, 3).join(" ") || primarySentence,
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };

    case "written_short":
    default:
      return {
        id,
        sectionId,
        modality: "written_short",
        promptMarkdown: `Problem-Solving Short Answer (~150 words target) — **${material.title}**\n\n**Given Principle / Rule:** ${primarySentence}\n\n**Task:** Using strict IRAC discipline (Issue -> Rule -> Application -> Conclusion) based solely on the given principle and scenario, justify whether liability, validity, or the core condition holds, and state one decisive exception or edge case.`,
        expectedKeywords: keywords.slice(0, 5),
        idealAnswerMarkdown: primarySentence,
        chunkId: material.chunkId,
        citation: material.citation,
        difficulty,
      };
  }
}

async function generateSectionQuestionsWithAI(params: {
  trackTitle: string;
  stageTitle: string;
  section: ExamSection;
  modalities: QuestionModality[];
  count: number;
  materials: GroundingMaterial[];
  difficulty: "easy" | "medium" | "hard";
}): Promise<ExamQuestionSpec[] | null> {
  const { trackTitle, stageTitle, section, modalities, count, materials, difficulty } =
    params;
  const rules = parseScoringRules(section.scoring_rules_json);

  const groundingText = materials
    .slice(0, 12)
    .map(
      (m, i) =>
        `[SOURCE_${i + 1} | CHUNK_ID=${m.chunkId || "none"} | CITATION=${m.citation}]\n${m.content.slice(0, 1400)}`
    )
    .join("\n\n---\n\n");

  const plannedModalities: QuestionModality[] = Array.from(
    { length: count },
    (_, i) => modalities[i % modalities.length]
  );

  const systemInstruction = [
    `You are an authoritative assessment designer generating exam mock questions for Track "${trackTitle}", Stage "${stageTitle}", Section "${section.title}".`,
    `Difficulty: ${difficulty.toUpperCase()}.`,
    `Ground every question strictly in the provided source excerpts (or the track objective if excerpts are minimal).`,
    `Return valid JSON matching the schema. Distribute questions strictly matching the requested modality sequence: [${plannedModalities.join(", ")}].`,
    `Modality rules:`,
    `- mcq_single: 4 options + exact correctAnswer matching one option.`,
    `- mcq_multi_partial: 4 options + correctOptions (array of >=2 matching options).`,
    `- numerical_tolerance: expectedNumber (number) + numericalTolerance (${rules.numerical_tolerance || 0.05}).`,
    `- matrix_match: matrixRows (3 items), matrixCols (3 items), matrixPairs (object mapping each row to exact col string).`,
    `- passage_case_set: passageMarkdown (120-250 words) + subQuestions (2-3 items with modality mcq_single/numerical_tolerance/written_short).`,
    `- listening_audio: audioTranscript (60-120 word spoken script) + 4 options + correctAnswer.`,
    `- written_short / written_essay / speaking_recorded / oral_interview_viva: promptMarkdown + expectedKeywords (array) + idealAnswerMarkdown.`,
  ].join("\n");

  try {
    const raw = await completeStructuredJson({
      systemInstruction,
      prompt: `Generate ${count} questions for modalities [${plannedModalities.join(", ")}].\n\nGrounding Sources:\n${groundingText}`,
      jsonDescription: `{ "questions": [{ "modality": "mcq_single|mcq_multi_partial|numerical_tolerance|passage_case_set|matrix_match|written_short|written_essay|listening_audio|speaking_recorded|oral_interview_viva", "promptMarkdown": "string", "options": ["string"], "correctAnswer": "string", "correctOptions": ["string"], "expectedNumber": number, "numericalTolerance": number, "matrixRows": ["string"], "matrixCols": ["string"], "matrixPairs": { "row": "col" }, "passageMarkdown": "string", "subQuestions": [{ "modality": "mcq_single|numerical_tolerance|written_short", "promptMarkdown": "string", "options": ["string"], "correctAnswer": "string", "expectedNumber": number }], "audioTranscript": "string", "expectedKeywords": ["string"], "idealAnswerMarkdown": "string", "chunkId": "string|null", "citation": "string" }] }`,
      temperature: 0.3,
    });

    const parsed = parseJsonSafeLocal<{ questions?: Array<Record<string, unknown>> }>(
      raw
    );
    const items = parsed?.questions;
    if (!Array.isArray(items) || items.length === 0) return null;

    const validChunkIds = new Set(
      materials.map((m) => m.chunkId).filter((c): c is string => Boolean(c))
    );

    const normalized: ExamQuestionSpec[] = items.slice(0, count).map((rawItem, idx) => {
      const requestedModality = plannedModalities[idx];
      const rawMod = String(rawItem.modality || requestedModality);
      const modality: QuestionModality = VALID_MODALITIES.has(
        rawMod as QuestionModality
      )
        ? (rawMod as QuestionModality)
        : requestedModality;
      const fallbackMat = materials[idx % Math.max(1, materials.length)];
      const qId = `q-${section.id.slice(0, 6)}-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`;

      const rawSub = Array.isArray(rawItem.subQuestions)
        ? rawItem.subQuestions
        : [];
      const subQuestions: ExamQuestionSpec[] | undefined =
        modality === "passage_case_set"
          ? rawSub.map((sub, sIdx) => {
              const sObj = (sub || {}) as Record<string, unknown>;
              const subModRaw = String(sObj.modality || "mcq_single");
              const subMod: QuestionModality = VALID_MODALITIES.has(
                subModRaw as QuestionModality
              )
                ? (subModRaw as QuestionModality)
                : "mcq_single";
              return {
                id: `${qId}-sub-${sIdx + 1}`,
                sectionId: section.id,
                modality: subMod,
                promptMarkdown: String(sObj.promptMarkdown || "Answer based on the passage."),
                options: Array.isArray(sObj.options)
                  ? sObj.options.map(String)
                  : undefined,
                correctAnswer:
                  typeof sObj.correctAnswer === "string"
                    ? sObj.correctAnswer
                    : undefined,
                expectedNumber:
                  typeof sObj.expectedNumber === "number"
                    ? sObj.expectedNumber
                    : undefined,
                numericalTolerance:
                  typeof sObj.numericalTolerance === "number"
                    ? sObj.numericalTolerance
                    : rules.numerical_tolerance ?? 0.05,
                idealAnswerMarkdown:
                  typeof sObj.idealAnswerMarkdown === "string"
                    ? sObj.idealAnswerMarkdown
                    : undefined,
                chunkId: fallbackMat?.chunkId ?? null,
              };
            })
          : undefined;

      // Ensure structural integrity for every modality; fall back cleanly if malformed
      const spec: ExamQuestionSpec = {
        id: qId,
        sectionId: section.id,
        modality,
        promptMarkdown:
          typeof rawItem.promptMarkdown === "string" && rawItem.promptMarkdown.trim()
            ? rawItem.promptMarkdown.trim()
            : `Question ${idx + 1} (${section.title})`,
        options: Array.isArray(rawItem.options)
          ? rawItem.options.map(String).slice(0, 6)
          : undefined,
        correctAnswer:
          typeof rawItem.correctAnswer === "string" ? rawItem.correctAnswer : undefined,
        correctOptions: Array.isArray(rawItem.correctOptions)
          ? rawItem.correctOptions.map(String)
          : undefined,
        expectedNumber:
          typeof rawItem.expectedNumber === "number" &&
          Number.isFinite(rawItem.expectedNumber)
            ? rawItem.expectedNumber
            : undefined,
        numericalTolerance:
          typeof rawItem.numericalTolerance === "number"
            ? rawItem.numericalTolerance
            : rules.numerical_tolerance ?? 0,
        matrixRows: Array.isArray(rawItem.matrixRows)
          ? rawItem.matrixRows.map(String)
          : undefined,
        matrixCols: Array.isArray(rawItem.matrixCols)
          ? rawItem.matrixCols.map(String)
          : undefined,
        matrixPairs:
          rawItem.matrixPairs && typeof rawItem.matrixPairs === "object"
            ? (rawItem.matrixPairs as Record<string, string | string[]>)
            : undefined,
        passageMarkdown:
          typeof rawItem.passageMarkdown === "string"
            ? rawItem.passageMarkdown
            : undefined,
        subQuestions,
        audioTranscript:
          typeof rawItem.audioTranscript === "string"
            ? rawItem.audioTranscript
            : undefined,
        maxReplays: 2,
        expectedKeywords: Array.isArray(rawItem.expectedKeywords)
          ? rawItem.expectedKeywords.map(String)
          : undefined,
        idealAnswerMarkdown:
          typeof rawItem.idealAnswerMarkdown === "string"
            ? rawItem.idealAnswerMarkdown
            : undefined,
        chunkId:
          typeof rawItem.chunkId === "string" && validChunkIds.has(rawItem.chunkId)
            ? rawItem.chunkId
            : (fallbackMat?.chunkId ?? null),
        citation:
          typeof rawItem.citation === "string"
            ? rawItem.citation
            : (fallbackMat?.citation ?? null),
        difficulty,
      };

      // Validate critical modality invariants, replacing only incomplete items deterministically
      const isValidMcq =
        spec.modality !== "mcq_single" ||
        (spec.options && spec.options.length >= 2 && spec.correctAnswer);
      const isValidMulti =
        spec.modality !== "mcq_multi_partial" ||
        (spec.options &&
          spec.options.length >= 2 &&
          spec.correctOptions &&
          spec.correctOptions.length > 0);
      const isValidNum =
        spec.modality !== "numerical_tolerance" ||
        typeof spec.expectedNumber === "number";
      const isValidMatrix =
        spec.modality !== "matrix_match" ||
        (spec.matrixPairs && Object.keys(spec.matrixPairs).length > 0);
      const isValidPassage =
        spec.modality !== "passage_case_set" ||
        (spec.passageMarkdown && spec.subQuestions && spec.subQuestions.length > 0);

      if (
        !isValidMcq ||
        !isValidMulti ||
        !isValidNum ||
        !isValidMatrix ||
        !isValidPassage
      ) {
        return buildDeterministicQuestion({
          id: qId,
          sectionId: section.id,
          modality,
          index: idx,
          material: fallbackMat,
          allMaterials: materials,
          difficulty,
          rulesTolerance: rules.numerical_tolerance ?? 0,
        });
      }
      return spec;
    });

    return normalized;
  } catch {
    return null;
  }
}

async function gradeSubjectiveResponsesWithAI(params: {
  trackTitle: string;
  items: {
    question: ExamQuestionSpec;
    response: QuestionResponseInput;
  }[];
}): Promise<
  Record<
    string,
    { rubricScore: number; feedbackMarkdown: string; idealAnswerMarkdown?: string }
  >
> {
  const out: Record<
    string,
    { rubricScore: number; feedbackMarkdown: string; idealAnswerMarkdown?: string }
  > = {};
  if (params.items.length === 0) return out;

  if (await hasConfiguredApiKey()) {
    try {
      const payload = params.items.map(({ question, response }) => ({
        questionId: question.id,
        modality: question.modality,
        prompt: question.promptMarkdown,
        idealAnswer: question.idealAnswerMarkdown || "",
        expectedKeywords: question.expectedKeywords || [],
        studentResponse:
          response.audioTranscript || response.answerText || "(Handwritten upload)",
      }));

      const raw = await completeStructuredJson({
        systemInstruction: `You are an objective exam evaluator for "${params.trackTitle}". Grade each response on a strict 0.0 to 1.0 rubricScale (rubricScore) with concise constructive feedbackMarkdown and idealAnswerMarkdown. For written_short items, evaluate Issue identification, faithful Rule application (no invented external prerequisites), clear reasoning, and concise (~150w) precision. For written_essay items, evaluate thesis clarity, structured multi-angle arguments, counter-argument engagement, and synthesis (~500w target).`,
        prompt: JSON.stringify({ items: payload }),
        jsonDescription: `{ "grades": [{ "questionId": "string", "rubricScore": number, "feedbackMarkdown": "string", "idealAnswerMarkdown": "string" }] }`,
        temperature: 0.15,
      });

      const parsed = parseJsonSafeLocal<{
        grades?: {
          questionId?: string;
          rubricScore?: number;
          feedbackMarkdown?: string;
          idealAnswerMarkdown?: string;
        }[];
      }>(raw);

      if (Array.isArray(parsed?.grades)) {
        for (const g of parsed.grades) {
          if (
            g.questionId &&
            typeof g.rubricScore === "number" &&
            Number.isFinite(g.rubricScore)
          ) {
            out[g.questionId] = {
              rubricScore: Math.min(1, Math.max(0, g.rubricScore)),
              feedbackMarkdown:
                (g.feedbackMarkdown || "").trim() ||
                "Evaluated against track rubric.",
              idealAnswerMarkdown: g.idealAnswerMarkdown,
            };
          }
        }
      }
    } catch {
      // Fall back to deterministic rubric below
    }
  }

  for (const { question, response } of params.items) {
    if (!out[question.id]) {
      const rubricScore = estimateDeterministicRubricScore(question, response);
      out[question.id] = {
        rubricScore,
        feedbackMarkdown: `Deterministic rubric score: ${Math.round(rubricScore * 100)}%. ${
          question.idealAnswerMarkdown
            ? `Key reference: ${question.idealAnswerMarkdown}`
            : ""
        }`.trim(),
        idealAnswerMarkdown: question.idealAnswerMarkdown,
      };
    }
  }

  return out;
}

function sanitizeNumericMap(input: unknown): Record<string, number> | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return undefined;
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[k] = Math.round(v * 100) / 100;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function attachTimingAndErrorDefaults(
  result: StageScoreResult,
  sectionTimeSecRaw: unknown,
  timeSplitTargetsMinRaw: unknown
): StageScoreResult {
  const sectionTimeSec = sanitizeNumericMap(sectionTimeSecRaw);
  const timeSplitTargetsMin = sanitizeNumericMap(timeSplitTargetsMinRaw);
  if (sectionTimeSec) result.sectionTimeSec = sectionTimeSec;
  if (timeSplitTargetsMin) result.timeSplitTargetsMin = timeSplitTargetsMin;
  if (!Array.isArray(result.errorLogs)) result.errorLogs = [];
  return result;
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async ({ effectiveUserId }) => {
      const body = (await req.json()) as {
        attemptId?: string;
        errorLogs?: unknown;
      };

      const attemptId = (body.attemptId || "").trim();
      if (!attemptId) {
        return NextResponse.json(
          { error: "attemptId is required." },
          { status: 400 }
        );
      }

      const db = await getDbClient();
      const attempt =
        (await db.queryOne<{ id: string; section_breakdown_json: string }>(
          `SELECT id, section_breakdown_json
           FROM exam_mock_attempts
           WHERE id = ? AND track_id = ? AND user_id = ?`,
          [attemptId, trackId, effectiveUserId]
        )) ?? undefined;

      if (!attempt) {
        return NextResponse.json(
          { error: "Mock attempt not found." },
          { status: 404 }
        );
      }

      const ts = nowIso();
      const errorLogs = normalizeErrorLogs(body.errorLogs, ts);
      const { sections, subjectLinks } = await loadTrackExamEntities(trackId);
      const sectionSubjectMap = new Map<string, string | null>();
      for (const sec of sections) {
        sectionSubjectMap.set(sec.id, sec.subject_id);
      }
      const fallbackSubjectId = subjectLinks[0]?.subject_id || null;

      let existingBreakdown: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(attempt.section_breakdown_json || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          existingBreakdown = parsed as Record<string, unknown>;
        }
      } catch {
        existingBreakdown = {};
      }

      const nextBreakdownJson = JSON.stringify({
        ...existingBreakdown,
        errorLogs,
      });

      let syncedGapCount = 0;
      await db.transaction(async (tx) => {
        await tx.execute(
          `UPDATE exam_mock_attempts
           SET section_breakdown_json = ?
           WHERE id = ? AND track_id = ? AND user_id = ?`,
          [nextBreakdownJson, attemptId, trackId, effectiveUserId]
        );

        for (const entry of errorLogs) {
          if (entry.cause !== "conceptual_gap" && entry.cause !== "misread_rule") {
            continue;
          }
          const targetSubjectId =
            sectionSubjectMap.get(entry.sectionId) ||
            entry.subjectId ||
            fallbackSubjectId;
          if (!targetSubjectId) continue;

          const conceptLabel = `${entry.sectionTitle}: ${
            entry.promptExcerpt || "Mock review item"
          }`.slice(0, 120);

          const existingGap =
            (await tx.queryOne<{
              id: string;
              gap_score: number;
              signals_json: string;
            }>(
              `SELECT id, gap_score, signals_json
               FROM knowledge_gaps
               WHERE user_id = ? AND subject_id = ? AND concept_label = ? AND status != 'resolved'
               LIMIT 1`,
              [effectiveUserId, targetSubjectId, conceptLabel]
            )) ?? undefined;

          if (existingGap) {
            let prevSignals: Record<string, unknown> = {};
            try {
              prevSignals = JSON.parse(existingGap.signals_json || "{}");
            } catch {
              prevSignals = {};
            }
            const nextGapScore = Math.min(
              0.98,
              Math.round((Number(existingGap.gap_score || 0.6) + 0.14) * 100) /
                100
            );
            const nextSignals = JSON.stringify({
              ...prevSignals,
              source: "mock_error_log",
              attempt_id: attemptId,
              cause: entry.cause,
              note: entry.note,
              mock_error_count:
                (Number(prevSignals.mock_error_count) || 1) + 1,
            });
            await tx.execute(
              `UPDATE knowledge_gaps
               SET gap_score = ?, signals_json = ?, updated_at = ?
               WHERE id = ?`,
              [nextGapScore, nextSignals, ts, existingGap.id]
            );
          } else {
            await tx.execute(
              `INSERT INTO knowledge_gaps (
                 id, user_id, subject_id, chunk_id, block_index, concept_label,
                 gap_score, signals_json, status, updated_at
               ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'open', ?)`,
              [
                newId(),
                effectiveUserId,
                targetSubjectId,
                entry.chunkId ?? null,
                conceptLabel,
                entry.cause === "conceptual_gap" ? 0.72 : 0.62,
                JSON.stringify({
                  source: "mock_error_log",
                  attempt_id: attemptId,
                  cause: entry.cause,
                  note: entry.note,
                  mock_error_count: 1,
                }),
                ts,
              ]
            );
          }
          syncedGapCount += 1;
        }
      });

      return NextResponse.json({
        ok: true,
        attemptId,
        errorLogs,
        syncedGapCount,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async ({ effectiveUserId }) => {
      const stageIdFilter = req.nextUrl.searchParams.get("stageId");
      const db = await getDbClient();
      const rows = stageIdFilter
        ? await db.query<
            Omit<ExamMockAttempt, "qualified"> & { qualified: number | null }
          >(
            `SELECT * FROM exam_mock_attempts
             WHERE track_id = ? AND user_id = ? AND stage_id = ?
             ORDER BY created_at DESC`,
            [trackId, effectiveUserId, stageIdFilter]
          )
        : await db.query<
            Omit<ExamMockAttempt, "qualified"> & { qualified: number | null }
          >(
            `SELECT * FROM exam_mock_attempts
             WHERE track_id = ? AND user_id = ?
             ORDER BY created_at DESC`,
            [trackId, effectiveUserId]
          );

      const attempts: ExamMockAttempt[] = rows.map((r) => ({
        ...r,
        qualified: r.qualified === null ? null : Boolean(r.qualified),
      }));
      const { stages, sections } = await loadTrackExamEntities(trackId);
      return NextResponse.json({ attempts, stages, sections });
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
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async ({ track, effectiveUserId }) => {
      const contentType = (req.headers.get("content-type") || "").toLowerCase();

      // Handle multipart handwritten answer OCR or speaking audio transcription
      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        const kind = String(formData.get("kind") || "handwritten_image");
        const file = formData.get("file");
        const sectionSubjectId = String(formData.get("subjectId") || "").trim();

        if (!(file instanceof File)) {
          return NextResponse.json(
            { error: "File upload is required." },
            { status: 400 }
          );
        }

        const { subjectLinks } = await loadTrackExamEntities(trackId);
        const targetSubjectId =
          sectionSubjectId || subjectLinks[0]?.subject_id || "";

        if (kind === "speaking_audio") {
          const { mimeType } = validateAudioUpload(file);
          const buffer = Buffer.from(await file.arrayBuffer());
          if (buffer.byteLength <= 0 || buffer.byteLength > MAX_AUDIO_UPLOAD_BYTES) {
            return NextResponse.json(
              { error: "Audio clip size is out of bounds." },
              { status: 400 }
            );
          }

          let transcript = "";
          if (await hasConfiguredApiKey()) {
            try {
              const turn = await aiProvider.answerLiveVoiceTurn({
                systemPrompt: `Transcribe the candidate's spoken exam response accurately for "${track.title}".`,
                history: [],
                audioBase64: buffer.toString("base64"),
                audioMimeType: mimeType,
                generateTtsReply: false,
              });
              transcript = turn.user_transcript;
            } catch {
              transcript = "";
            }
          }
          if (!transcript) {
            transcript = `[Audio recording captured (${file.name || "speaking.webm"}, ${Math.round(buffer.byteLength / 1024)} KB). Add or refine transcript notes if needed.]`;
          }
          return NextResponse.json({ transcript, mimeType });
        }

        // Handwritten answer image OCR
        const { mimeType } = validateImageUpload(file);
        const buffer = Buffer.from(await file.arrayBuffer());
        if (buffer.byteLength <= 0 || buffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
          return NextResponse.json(
            { error: "Uploaded image size is out of bounds." },
            { status: 400 }
          );
        }

        let imagePath: string | null = null;
        if (targetSubjectId) {
          const saved = saveUploadedFile(
            targetSubjectId,
            file.name || "mock-answer.jpg",
            buffer
          );
          imagePath = saved.relativePath;
        }

        let ocrText = "";
        if (await hasConfiguredApiKey()) {
          try {
            ocrText = await aiProvider.ocrImageToMarkdown({
              base64Data: buffer.toString("base64"),
              mimeType,
              purpose: "exam_answer",
              subjectTitle: track.title,
            });
          } catch {
            ocrText = "";
          }
        }
        if (!ocrText) {
          ocrText = `[Handwritten answer uploaded (${file.name || "answer-sheet.jpg"}) — AI OCR unavailable offline; add typed summary if desired.]`;
        }

        return NextResponse.json({ ocrText, imagePath });
      }

      const body = (await req.json()) as {
        action?: "generate" | "submit";
        stageId?: string | null;
        sectionIds?: string[];
        mode?: ExamMockMode;
        difficulty?: "easy" | "medium" | "hard";
        adaptiveRoute?: AdaptiveDifficulty | null;
        questionCountPerSection?: number;
        durationUsedSec?: number;
        sectionTimeSec?: Record<string, number>;
        timeSplitTargetsMin?: Record<string, number>;
        questionsBySectionId?: Record<string, ExamQuestionSpec[]>;
        responsesBySectionId?: Record<string, Record<string, QuestionResponseInput>>;
        cohortScores?: number[];
      };

      const action = body.action || "generate";
      const { stages, sections, subjectLinks } = await loadTrackExamEntities(trackId);
      const trackSubjectIds = subjectLinks.map((l) => l.subject_id);

      const stage = body.stageId
        ? stages.find((s) => s.id === body.stageId)
        : stages[0];
      if (!stage) {
        return NextResponse.json(
          { error: "Exam stage not found on this track." },
          { status: 404 }
        );
      }

      let targetSections = sections.filter((s) => s.stage_id === stage.id);
      if (Array.isArray(body.sectionIds) && body.sectionIds.length > 0) {
        const allow = new Set(body.sectionIds);
        targetSections = targetSections.filter((s) => allow.has(s.id));
      }

      if (targetSections.length === 0) {
        return NextResponse.json(
          { error: "No exam sections configured for this stage." },
          { status: 400 }
        );
      }

      if (action === "generate") {
        const routeDifficulty: "easy" | "medium" | "hard" =
          body.adaptiveRoute === "harder"
            ? "hard"
            : body.adaptiveRoute === "easier"
              ? "easy"
              : body.difficulty === "easy" || body.difficulty === "hard"
                ? body.difficulty
                : "medium";

        const questionsBySectionId: Record<string, ExamQuestionSpec[]> = {};
        let usedAi = false;

        for (const sec of targetSections) {
          if (sec.is_exempt) {
            questionsBySectionId[sec.id] = [];
            continue;
          }

          const modalities = parseModalitiesJson(sec.modalities_json);
          const requestedCount = Number(body.questionCountPerSection);
          const sectionConfigured = Number(sec.question_count);
          const count =
            Number.isFinite(requestedCount) && requestedCount > 0
              ? Math.min(20, Math.round(requestedCount))
              : Number.isFinite(sectionConfigured) && sectionConfigured > 0
                ? Math.min(10, Math.max(modalities.length, Math.round(sectionConfigured)))
                : Math.max(3, modalities.length);

          const secSubjectIds = sec.subject_id
            ? [sec.subject_id, ...trackSubjectIds]
            : trackSubjectIds;
          let materials = await loadGroundingMaterials(secSubjectIds);
          if (materials.length === 0) {
            materials = [
              {
                chunkId: null,
                title: `${track.title} — ${sec.title}`,
                content: `${track.title}. ${track.objective_statement || sec.title}. Focus on core concepts, edge cases, quantitative accuracy, and structured synthesis for ${sec.title}.`,
                citation: `${track.title} · ${sec.title}`,
              },
            ];
          }

          let generated: ExamQuestionSpec[] | null = null;
          if (await hasConfiguredApiKey()) {
            generated = await generateSectionQuestionsWithAI({
              trackTitle: track.title,
              stageTitle: stage.title,
              section: sec,
              modalities,
              count,
              materials,
              difficulty: routeDifficulty,
            });
            if (generated) usedAi = true;
          }

          if (!generated) {
            const rules = parseScoringRules(sec.scoring_rules_json);
            generated = Array.from({ length: count }, (_, idx) => {
              const modality = modalities[idx % modalities.length];
              const mat = materials[idx % materials.length];
              const qId = `q-${sec.id.slice(0, 6)}-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`;
              return buildDeterministicQuestion({
                id: qId,
                sectionId: sec.id,
                modality,
                index: idx,
                material: mat,
                allMaterials: materials,
                difficulty: routeDifficulty,
                rulesTolerance: rules.numerical_tolerance ?? 0,
              });
            });
          }

          questionsBySectionId[sec.id] = generated;
        }

        return NextResponse.json({
          trackId,
          stage,
          sections: targetSections,
          gateRules: parseGateRules(stage.gate_rules_json),
          mode: body.mode || "full_stage",
          difficulty: routeDifficulty,
          adaptiveRouteApplied: body.adaptiveRoute ?? null,
          questionsBySectionId,
          generatorMode: usedAi ? "ai" : "deterministic",
          generatedAt: nowIso(),
        });
      }

      if (action === "submit") {
        const questionsBySectionId = body.questionsBySectionId || {};
        const rawResponsesBySectionId = body.responsesBySectionId || {};

        // Deep-clone responses and pre-grade any subjective/rubric questions without rubricScore
        const gradedResponsesBySectionId: Record<
          string,
          Record<string, QuestionResponseInput>
        > = {};
        const pendingSubjective: {
          sectionId: string;
          parentQuestionId?: string;
          question: ExamQuestionSpec;
          response: QuestionResponseInput;
        }[] = [];

        const RUBRIC_MODALITIES = new Set<QuestionModality>([
          "written_short",
          "written_essay",
          "speaking_recorded",
          "oral_interview_viva",
        ]);

        for (const sec of targetSections) {
          if (sec.is_exempt) {
            gradedResponsesBySectionId[sec.id] = {};
            continue;
          }
          const qs = questionsBySectionId[sec.id] || [];
          const secResp = rawResponsesBySectionId[sec.id] || {};
          const clonedSecResp: Record<string, QuestionResponseInput> = {};

          for (const q of qs) {
            const resp = secResp[q.id]
              ? { ...secResp[q.id] }
              : { questionId: q.id };
            clonedSecResp[q.id] = resp;

            const needsRubric = (
              item: ExamQuestionSpec,
              r: QuestionResponseInput
            ) => {
              const isRubricMod =
                RUBRIC_MODALITIES.has(item.modality) ||
                (item.modality === "listening_audio" &&
                  !item.options?.length &&
                  typeof item.expectedNumber !== "number");
              if (!isRubricMod) return false;
              const hasInput = Boolean(
                r.answerText?.trim() ||
                  r.audioTranscript?.trim() ||
                  r.uploadedImagePath
              );
              return (
                hasInput &&
                (typeof r.rubricScore !== "number" ||
                  !Number.isFinite(r.rubricScore))
              );
            };

            if (q.modality === "passage_case_set" && q.subQuestions?.length) {
              const subResps = { ...(resp.subResponses || {}) };
              resp.subResponses = subResps;
              for (const subQ of q.subQuestions) {
                const subR = subResps[subQ.id]
                  ? { ...subResps[subQ.id] }
                  : { questionId: subQ.id };
                subResps[subQ.id] = subR;
                if (needsRubric(subQ, subR)) {
                  pendingSubjective.push({
                    sectionId: sec.id,
                    parentQuestionId: q.id,
                    question: subQ,
                    response: subR,
                  });
                }
              }
            } else if (needsRubric(q, resp)) {
              pendingSubjective.push({
                sectionId: sec.id,
                question: q,
                response: resp,
              });
            }
          }

          gradedResponsesBySectionId[sec.id] = clonedSecResp;
        }

        if (pendingSubjective.length > 0) {
          const grades = await gradeSubjectiveResponsesWithAI({
            trackTitle: track.title,
            items: pendingSubjective.map(({ question, response }) => ({
              question,
              response,
            })),
          });
          for (const item of pendingSubjective) {
            const g = grades[item.question.id];
            if (!g) continue;
            item.response.rubricScore = g.rubricScore;
            item.response.feedbackMarkdown = g.feedbackMarkdown;
          }
        }

        const stageResult = scoreStage({
          stageId: stage.id,
          stageTitle: stage.title,
          gateRules: parseGateRules(stage.gate_rules_json),
          sections: targetSections.map((sec) => ({
            section: sectionSpecFromRecord(sec),
            questions: questionsBySectionId[sec.id] || [],
            responses: gradedResponsesBySectionId[sec.id] || {},
          })),
          cohortScores: Array.isArray(body.cohortScores)
            ? body.cohortScores
            : undefined,
        });

        const attemptId = newId();
        const ts = nowIso();
        const mode: ExamMockMode =
          body.mode === "sectional" ||
          body.mode === "adaptive_sim" ||
          body.mode === "ca_date_range"
            ? body.mode
            : "full_stage";
        const durationUsedSec =
          typeof body.durationUsedSec === "number" &&
          Number.isFinite(body.durationUsedSec)
            ? Math.max(0, Math.round(body.durationUsedSec))
            : null;

        const db = await getDbClient();
        await db.transaction(async (tx) => {
          await tx.execute(
            `INSERT INTO exam_mock_attempts (
              id, user_id, track_id, stage_id, mode, raw_score, scaled_score, max_score,
              qualified, section_breakdown_json, responses_json, duration_used_sec, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              attemptId,
              effectiveUserId,
              trackId,
              stage.id,
              mode,
              stageResult.rawScore,
              stageResult.scaledScore,
              stageResult.maxScore,
              stageResult.qualified ? 1 : 0,
              JSON.stringify(
                attachTimingAndErrorDefaults(
                  stageResult,
                  body.sectionTimeSec,
                  body.timeSplitTargetsMin
                )
              ),
              JSON.stringify(gradedResponsesBySectionId),
              durationUsedSec,
              ts,
            ]
          );

          // Update exemption state if threshold met (and preserve existing exemptions)
          if (stageResult.newlyExemptedSectionIds.length > 0) {
            const updateExemptSql =
              "UPDATE exam_sections SET is_exempt = 1 WHERE id = ? AND track_id = ?";
            for (const secId of stageResult.newlyExemptedSectionIds) {
              await tx.execute(updateExemptSql, [secId, trackId]);
            }
          }

          await tx.execute("UPDATE goal_tracks SET updated_at = ? WHERE id = ?", [
            ts,
            trackId,
          ]);
        });

        const attemptRow = await db.queryOne<
          Omit<ExamMockAttempt, "qualified"> & { qualified: number | null }
        >("SELECT * FROM exam_mock_attempts WHERE id = ?", [attemptId]);
        if (!attemptRow) {
          throw new Error("Failed to load saved mock attempt.");
        }
        const attempt: ExamMockAttempt = {
          ...attemptRow,
          qualified:
            attemptRow.qualified === null ? null : Boolean(attemptRow.qualified),
        };

        const refreshed = await loadTrackExamEntities(trackId);
        return NextResponse.json({
          attempt,
          stageResult,
          newlyExemptedSectionIds: stageResult.newlyExemptedSectionIds,
          updatedSections: refreshed.sections.filter((s) => s.stage_id === stage.id),
        });
      }

      return NextResponse.json(
        { error: `Unsupported action "${String(action)}".` },
        { status: 400 }
      );
    });
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
