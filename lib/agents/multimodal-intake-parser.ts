import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { hasConfiguredApiKey } from "@/lib/ai/provider";
import { resolveGeminiApiKey } from "@/lib/ai/quota";
import { getSetting, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { extractCleanUrlDocument } from "@/lib/exam/url-extractor";
import { extractPdfToMarkdown } from "@/lib/ingestion/extractors";
import {
  extractDateSpans,
  splitClauseSegments,
} from "@/lib/agents/official-exam-scout";
import type { QuestionModality } from "@/types/study-studio-v6";
import type {
  ExamCatalogNode,
  IntakeKind,
  IntakeSampleQuestion,
  IntakeSourceType,
  MultimodalIntakeResult,
  ScoutedDateEntry,
  SyllabusNodeKind,
  TopicWeightBoost,
} from "@/types/study-studio-v6-5";

import { MAX_INTAKE_FILE_BYTES } from "@/lib/exam/intake-constants";
export { MAX_INTAKE_FILE_BYTES };
const FAST_GEMINI_MODEL = "gemini-helium";

export interface ParseMultimodalIntakeParams {
  trackId?: string | null;
  intakeKind: IntakeKind;
  sourceType: IntakeSourceType;
  fileName?: string | null;
  mimeType?: string | null;
  base64Data?: string | null;
  pdfBuffer?: Buffer | null;
  sourceUrl?: string | null;
  rawText?: string | null;
  existingNodeTitles?: string[];
  examName?: string | null;
  useAi?: boolean;
  persistUpload?: boolean;
  fetchImpl?: typeof fetch;
  pdfExtractor?: (buf: Buffer) => Promise<string>;
  aiClientFactory?: (apiKey: string) => GoogleGenAI;
}

const VALID_INTAKE_KINDS = new Set<IntakeKind>([
  "syllabus",
  "past_paper",
  "timetable",
  "notification",
]);

const VALID_SOURCE_TYPES = new Set<IntakeSourceType>([
  "image",
  "pdf",
  "url",
  "text",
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

const VALID_BADGE_TYPES = new Set<
  MultimodalIntakeResult["milestones"][number]["badgeType"]
>(["official", "expected", "milestone", "deliverable", "personal"]);

const VALID_QUESTION_ORIGINS = new Set<IntakeSampleQuestion["questionOrigin"]>([
  "official_sample",
  "past_paper",
  "third_party",
  "ai_generated",
]);

function stripBase64DataUrlPrefix(raw: string): {
  base64: string;
  detectedMime: string | null;
} {
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (match) {
    return {
      detectedMime: match[1].trim().toLowerCase(),
      base64: match[2].replace(/\s+/g, ""),
    };
  }
  return {
    detectedMime: null,
    base64: trimmed.replace(/\s+/g, ""),
  };
}

function resolveImageMimeType(
  rawMime: string | null | undefined,
  fileName: string | null | undefined
): string | null {
  const mime = (rawMime || "").split(";")[0].trim().toLowerCase();
  if (mime === "image/png") return "image/png";
  if (mime === "image/jpeg" || mime === "image/jpg") return "image/jpeg";
  if (mime === "image/webp") return "image/webp";

  const ext = (fileName || "").trim().toLowerCase().split(".").pop() || "";
  if (!mime || mime === "application/octet-stream") {
    if (ext === "png") return "image/png";
    if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
    if (ext === "webp") return "image/webp";
  }
  return null;
}

function slugifyKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function inferNodeKind(title: string): SyllabusNodeKind {
  const lower = title.toLowerCase();
  if (
    /\b(?:comprehension|reasoning|writing|essay|irac|skill|analysis|problem[\s-]solving|numerical|aptitude|speaking|listening|interview|viva|practical|drafting|logic|case\s*study)\b/.test(
      lower
    )
  ) {
    return "skill_competency";
  }
  return "knowledge_topic";
}

function extractInlineWeightAndMinutes(raw: string): {
  cleanTitle: string;
  weight: number | null;
  minutes: number | null;
} {
  let clean = raw.trim();
  let weight: number | null = null;
  let minutes: number | null = null;

  const marksMatch = clean.match(
    /[\[(]\s*(\d+(?:\.\d+)?)\s*(?:marks?|%|pts?|weight)\s*[\])]/i
  );
  if (marksMatch) {
    const val = Number(marksMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      weight = Math.min(10, Math.max(0.5, Math.round((val / 10) * 100) / 100));
    }
    clean = clean.replace(marksMatch[0], "").trim();
  }

  const hrsMatch = clean.match(/[\[(]\s*(\d+(?:\.\d+)?)\s*(?:hrs?|hours?)\s*[\])]/i);
  if (hrsMatch) {
    const hrs = Number(hrsMatch[1]);
    if (Number.isFinite(hrs) && hrs > 0) {
      minutes = Math.min(2400, Math.round(hrs * 60));
    }
    clean = clean.replace(hrsMatch[0], "").trim();
  }

  const minsMatch = clean.match(/[\[(]\s*(\d+)\s*(?:mins?|minutes?)\s*[\])]/i);
  if (minsMatch) {
    const mins = Number(minsMatch[1]);
    if (Number.isFinite(mins) && mins > 0) {
      minutes = Math.min(2400, Math.round(mins));
    }
    clean = clean.replace(minsMatch[0], "").trim();
  }

  clean = clean.replace(/[:\-–—\s]+$/, "").trim();
  return { cleanTitle: clean, weight, minutes };
}

function extractScoringHintFromText(
  text: string
): MultimodalIntakeResult["scoringHint"] {
  if (!text.trim()) return null;
  let durationMinutes: number | null = null;
  let correctMarks: number | null = null;
  let wrongPenalty: number | null = null;
  let blankPenalty: number | null = null;

  const durMinMatch =
    text.match(/\bduration\s*(?:of|:|is|=)?\s*(\d{2,3})\s*(?:minutes|mins)\b/i) ||
    text.match(/\b(\d{2,3})\s*(?:minutes|mins)\s*(?:exam|paper|test|duration)\b/i);
  if (durMinMatch) {
    const n = Number(durMinMatch[1]);
    if (Number.isFinite(n) && n >= 15 && n <= 600) durationMinutes = Math.round(n);
  } else {
    const durHrMatch = text.match(
      /\bduration\s*(?:of|:|is|=)?\s*(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i
    );
    if (durHrMatch) {
      const n = Math.round(Number(durHrMatch[1]) * 60);
      if (Number.isFinite(n) && n >= 15 && n <= 600) durationMinutes = n;
    }
  }

  const correctMatch =
    text.match(/\+(\d+(?:\.\d+)?)\s*(?:marks?)?\s*(?:for\s+(?:each|every)\s+correct|per\s+correct)/i) ||
    text.match(/\bcorrect\s*(?:answer|response)?\s*[:=]\s*\+?(\d+(?:\.\d+)?)/i) ||
    text.match(/marking\s*scheme\s*[:\-]?\s*\+(\d+(?:\.\d+)?)\s*\/\s*-/i);
  if (correctMatch) {
    const n = Number(correctMatch[1]);
    if (Number.isFinite(n) && n > 0 && n <= 100) correctMarks = n;
  }

  if (/\bno\s+negative\s+marking\b/i.test(text)) {
    wrongPenalty = 0;
  } else {
    const wrongFrac = text.match(
      /(?:negative\s+marking|deduct(?:ed|ion)?|penalty)[^.\n]{0,40}?(1\s*\/\s*[2345])/i
    );
    if (wrongFrac) {
      const denom = Number(wrongFrac[1].split("/")[1].trim());
      if (denom > 0) {
        wrongPenalty =
          Math.round(((correctMarks ?? 1) / denom) * 1000) / 1000;
      }
    } else {
      const wrongMatch =
        text.match(
          /(?:^|[\s,(;/])-\s*(\d+(?:\.\d+)?)\s*(?:marks?\s*)?(?:for\s+(?:each\s+|every\s+)?(?:wrong|incorrect)|(?:wrong|incorrect)\s*(?:answer|response)?)/i
        ) ||
        text.match(/negative\s+marking\s*(?:of|:|is|=)?\s*-?\s*(\d+(?:\.\d+)?)/i) ||
        text.match(/marking\s*scheme\s*[:\-]?\s*\+\d+(?:\.\d+)?\s*\/\s*-(\d+(?:\.\d+)?)/i);
      if (wrongMatch) {
        const n = Number(wrongMatch[1]);
        if (Number.isFinite(n) && n >= 0 && n <= 100) wrongPenalty = n;
      }
    }
  }

  if (/\bno\s+(?:penalty|deduction)\s+(?:for|on)\s+(?:unanswered|unattempted|blank)\b/i.test(text)) {
    blankPenalty = 0;
  } else {
    const blankMatch =
      text.match(
        /(?:unanswered|unattempted|blank|skipped)\s*(?:penalty|deduction|question)?\s*[:=\-]?\s*-?\s*(\d+(?:\.\d+)?)/i
      ) ||
      text.match(
        /(\d+(?:\.\d+)?)\s*marks?\s*deducted\s*(?:for\s+)?(?:each\s+)?(?:unanswered|unattempted|blank)/i
      );
    if (blankMatch) {
      const n = Number(blankMatch[1]);
      if (Number.isFinite(n) && n >= 0 && n <= 100) blankPenalty = n;
    }
  }

  if (
    durationMinutes === null &&
    correctMarks === null &&
    wrongPenalty === null &&
    blankPenalty === null
  ) {
    return null;
  }

  return {
    durationMinutes,
    correctMarks,
    wrongPenalty,
    blankPenalty,
  };
}

function parseSyllabusNodesDeterministic(text: string): ExamCatalogNode[] {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) return [];

  const nodes: ExamCatalogNode[] = [];
  const usedKeys = new Set<string>();
  const makeUniqueKey = (title: string, prefix: string): string => {
    const base = slugifyKey(title) || prefix;
    let candidate = base;
    let n = 2;
    while (usedKeys.has(candidate)) {
      candidate = `${base}-${n++}`;
    }
    usedKeys.add(candidate);
    return candidate;
  };

  let currentParentKey: string | null = null;
  let orderIndex = 0;

  const UNIT_HEADING_RE =
    /^(?:#{1,4}\s*)?(?:\*{1,2})?(?:Unit|Module|Chapter|Section|Part|Paper|Block|Theme|Subject)\s+([IVX0-9]+|[A-Z])(?:\s*[:\-–—.]\s*(.+?)|\s*\(([^)]+)\))?(?:\*{1,2})?$/i;
  const MARKDOWN_HEADING_RE = /^#{1,4}\s+(.+)$/;
  const NUMBERED_HEADING_RE = /^(\d{1,2})\.\s+(.+)$/;
  const BULLET_ITEM_RE =
    /^\s*(?:[-*•◦▪‣]|(?:\d{1,2}\.\d{1,2}|\([a-z0-9]{1,3}\)|[a-z]\)|[ivx]{1,4}\)))\s+(.+)$/i;

  const pushNode = (params: {
    title: string;
    parentKey: string | null;
    description?: string;
    defaultWeight: number;
    defaultMinutes: number;
  }): string => {
    const { cleanTitle, weight, minutes } = extractInlineWeightAndMinutes(
      params.title
    );
    const finalTitle = (cleanTitle || params.title).slice(0, 140);
    const nodeKey = makeUniqueKey(finalTitle, `node-${orderIndex + 1}`);
    nodes.push({
      node_key: nodeKey,
      parent_key: params.parentKey,
      title: finalTitle,
      ...(params.description ? { description: params.description } : {}),
      node_kind: inferNodeKind(finalTitle),
      weight: weight ?? params.defaultWeight,
      estimated_minutes: minutes ?? params.defaultMinutes,
      order_index: orderIndex++,
    });
    return nodeKey;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (
      /^(?:syllabus|course\s+outline|curriculum|exam\s+syllabus|table\s+of\s+contents)\s*[:\-–—]?$/i.test(
        trimmed
      )
    ) {
      continue;
    }

    const unitMatch = trimmed.match(UNIT_HEADING_RE);
    if (unitMatch) {
      const unitBody = (unitMatch[2] || unitMatch[3] || "").trim();
      const prefixLabel = trimmed
        .replace(/^#{1,4}\s*/, "")
        .replace(/\*{1,2}/g, "")
        .split(/[:\-–—]/)[0]
        .trim();

      let unitTitle = unitBody ? `${prefixLabel}: ${unitBody}` : prefixLabel;
      let inlineSubtopics: string[] = [];

      const inlineTopicMarker = unitBody.match(
        /^(.+?)(?:\s*(?:—|;|\btopics?\s*:|\bsubtopics?\s*:|\bincludes?\s*:)\s*)(.+)$/i
      );
      if (inlineTopicMarker) {
        unitTitle = `${prefixLabel}: ${inlineTopicMarker[1].trim()}`;
        inlineSubtopics = inlineTopicMarker[2]
          .split(/[,;]+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 2);
      }

      currentParentKey = pushNode({
        title: unitTitle,
        parentKey: null,
        defaultWeight: 2,
        defaultMinutes: 120,
      });

      for (const sub of inlineSubtopics) {
        pushNode({
          title: sub,
          parentKey: currentParentKey,
          defaultWeight: 1,
          defaultMinutes: 45,
        });
      }
      continue;
    }

    const mdMatch = trimmed.match(MARKDOWN_HEADING_RE);
    if (mdMatch) {
      currentParentKey = pushNode({
        title: mdMatch[1].replace(/\*{1,2}/g, "").trim(),
        parentKey: null,
        defaultWeight: 2,
        defaultMinutes: 120,
      });
      continue;
    }

    const numMatch = trimmed.match(NUMBERED_HEADING_RE);
    const nextLine = lines[i + 1]?.trim() || "";
    const hasSubItemsAfter =
      BULLET_ITEM_RE.test(nextLine) || /^\s{2,}\S/.test(lines[i + 1] || "");

    if (numMatch && (hasSubItemsAfter || currentParentKey === null)) {
      const headingText = numMatch[2].trim();
      const inlineList = headingText.match(/^([^:]+):\s*(.+)$/);
      if (inlineList && inlineList[2].includes(",")) {
        const pKey = pushNode({
          title: inlineList[1].trim(),
          parentKey: null,
          defaultWeight: 2,
          defaultMinutes: 120,
        });
        currentParentKey = pKey;
        for (const sub of inlineList[2]
          .split(/[,;]+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 2)) {
          pushNode({
            title: sub,
            parentKey: pKey,
            defaultWeight: 1,
            defaultMinutes: 45,
          });
        }
      } else {
        currentParentKey = pushNode({
          title: headingText,
          parentKey: null,
          defaultWeight: hasSubItemsAfter ? 2 : 1,
          defaultMinutes: hasSubItemsAfter ? 120 : 60,
        });
      }
      continue;
    }

    const bulletMatch = rawLine.match(BULLET_ITEM_RE);
    if (bulletMatch) {
      const itemText = bulletMatch[1].trim();
      if (itemText.length >= 2) {
        pushNode({
          title: itemText,
          parentKey: currentParentKey,
          defaultWeight: 1,
          defaultMinutes: 45,
        });
      }
      continue;
    }

    if (/^(?:topics?|subtopics?|contents?)\s*:\s*(.+)$/i.test(trimmed)) {
      const listStr = trimmed.replace(/^(?:topics?|subtopics?|contents?)\s*:\s*/i, "");
      for (const item of listStr
        .split(/[,;]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)) {
        pushNode({
          title: item,
          parentKey: currentParentKey,
          defaultWeight: 1,
          defaultMinutes: 45,
        });
      }
      continue;
    }

    // Plain fallback line under current unit or top-level
    if (trimmed.length >= 3 && trimmed.length <= 160) {
      pushNode({
        title: trimmed,
        parentKey: currentParentKey,
        defaultWeight: 1,
        defaultMinutes: 60,
      });
    }
  }

  return nodes.slice(0, 80);
}

function parsePastPaperDeterministic(
  text: string,
  existingNodeTitles: string[]
): {
  topicWeightBoosts: TopicWeightBoost[];
  sampleQuestions: IntakeSampleQuestion[];
  syllabusNodes: ExamCatalogNode[];
} {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const topicCounts = new Map<
    string,
    { title: string; count: number; nodeKey: string | null }
  >();

  const bumpTopic = (rawTitle: string, delta = 1) => {
    const clean = rawTitle
      .replace(/^\[|\]$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    const existing = topicCounts.get(key);
    if (existing) {
      existing.count += delta;
    } else {
      topicCounts.set(key, {
        title: clean,
        count: delta,
        nodeKey: slugifyKey(clean) || null,
      });
    }
  };

  // 1) Explicit frequency summaries, e.g. "Constitutional Law (12 questions)" or "Polity: 8 Qs"
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const freqMatch =
      trimmed.match(
        /^(?:[-*•]\s*)?([A-Za-z0-9 &/'()-]{3,70}?)\s*(?:\(|:|-|–|—)\s*(\d{1,3})\s*(?:questions?|qs?|mcqs?|items?)\b/i
      );
    if (freqMatch) {
      const topic = freqMatch[1].trim();
      const count = Number(freqMatch[2]);
      if (
        topic &&
        !/^(?:total|section|part|duration|max|marks|paper|question\s+\d+)$/i.test(
          topic
        ) &&
        Number.isFinite(count) &&
        count > 0
      ) {
        bumpTopic(topic, count);
      }
    }

    const explicitTopicTag = trimmed.match(
      /(?:\[|\b)(?:topic|subject|unit|chapter|theme)\s*[:=]\s*([A-Za-z0-9 &/'()-]{2,70}?)(?:\]|\||$)/i
    );
    if (explicitTopicTag) {
      bumpTopic(explicitTopicTag[1], 1);
    }
  }

  // 2) Parse individual questions + MCQ options
  const sampleQuestions: IntakeSampleQuestion[] = [];
  const questionStartRe =
    /^\s*(?:Q(?:uestion)?\.?\s*(\d{1,3})[.):\-\s]+|(\d{1,3})[.)]\s+(?=[A-Z0-9"'(]))(.*)$/i;

  const blocks: Array<{
    sectionHeading: string | null;
    lines: string[];
  }> = [];

  let activeSection: string | null = null;
  let currentBlock: string[] | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (currentBlock) currentBlock.push("");
      continue;
    }

    if (
      /^(?:#{1,4}\s*|Section\s+[A-Z0-9]+\s*[:\-–—]|Part\s+[A-Z0-9]+\s*[:\-–—])/i.test(
        trimmed
      ) &&
      !questionStartRe.test(trimmed)
    ) {
      if (currentBlock && currentBlock.length > 0) {
        blocks.push({ sectionHeading: activeSection, lines: currentBlock });
        currentBlock = null;
      }
      activeSection = trimmed
        .replace(/^#{1,4}\s*/, "")
        .replace(/^(?:Section|Part)\s+[A-Z0-9]+\s*[:\-–—]\s*/i, "")
        .trim();
      continue;
    }

    if (questionStartRe.test(trimmed)) {
      if (currentBlock && currentBlock.length > 0) {
        blocks.push({ sectionHeading: activeSection, lines: currentBlock });
      }
      currentBlock = [trimmed];
    } else if (currentBlock) {
      currentBlock.push(trimmed);
    }
  }
  if (currentBlock && currentBlock.length > 0) {
    blocks.push({ sectionHeading: activeSection, lines: currentBlock });
  }

  for (const block of blocks) {
    const joined = block.lines.join("\n").trim();
    if (!joined) continue;

    // Extract options (A) / A) / (a) / A. style
    const optionMatches = Array.from(
      joined.matchAll(
        /(?:(?:^|\n|\s)\(([A-Da-d])\)|(?:^|\n|\s{2,})([A-Da-d])[.)])\s+([^\n]+?)(?=(?:\s+(?:\([A-Da-d]\)|[A-Da-d][.)])\s)|(?:\n|$))/g
      )
    );
    const options: string[] = [];
    for (const m of optionMatches) {
      const optText = (m[3] || "").trim();
      if (optText && !/^(?:ans(?:wer)?|correct)\s*[:=]/i.test(optText)) {
        options.push(optText);
      }
    }

    const ansMatch = joined.match(
      /(?:^|\n)\s*(?:Ans(?:wer)?|Correct(?:\s+Answer|\s+Option)?)\s*[:=\-]\s*\(?([A-Da-d]|[^\n]+?)\)?(?:\n|$)/i
    );
    const correctAnswer = ansMatch ? ansMatch[1].trim() : null;

    const marksMatch = joined.match(/[\[(]\s*(\d+(?:\.\d+)?)\s*marks?\s*[\])]/i);
    const marks = marksMatch ? Number(marksMatch[1]) : undefined;

    const topicMatch = joined.match(
      /(?:\[|\b)(?:topic|subject|unit)\s*[:=]\s*([A-Za-z0-9 &/'()-]{2,60}?)(?:\]|\n|$)/i
    );
    let qTopic = topicMatch ? topicMatch[1].trim() : block.sectionHeading || undefined;

    if (!qTopic && existingNodeTitles.length > 0) {
      const lowerBlock = joined.toLowerCase();
      const matched = existingNodeTitles.find((t) =>
        lowerBlock.includes(t.toLowerCase())
      );
      if (matched) qTopic = matched;
    }

    // Build clean prompt text (strip leading Q number, trailing options & answer line)
    let promptText = joined
      .replace(/^\s*(?:Q(?:uestion)?\.?\s*\d{1,3}[.):\-\s]+|\d{1,3}[.)]\s+)/i, "")
      .replace(/(?:^|\n)\s*(?:Ans(?:wer)?|Correct(?:\s+Answer|\s+Option)?)\s*[:=\-][^\n]*/gi, "")
      .replace(/\[(?:topic|subject|unit)\s*[:=][^\]]+\]/gi, "")
      .trim();

    if (optionMatches.length >= 2 && optionMatches[0].index !== undefined) {
      const firstOptIdx = joined.indexOf(optionMatches[0][0].trim());
      if (firstOptIdx > 0) {
        promptText = joined
          .slice(0, firstOptIdx)
          .replace(/^\s*(?:Q(?:uestion)?\.?\s*\d{1,3}[.):\-\s]+|\d{1,3}[.)]\s+)/i, "")
          .replace(/\[(?:topic|subject|unit)\s*[:=][^\]]+\]/gi, "")
          .trim();
      }
    }

    if (!promptText || promptText.length < 6) continue;

    if (qTopic && !topicMatch) {
      bumpTopic(qTopic, 1);
    }

    const modality: QuestionModality =
      options.length >= 2
        ? "mcq_single"
        : /\b(?:essay|500\s*words?|discuss\s+critically)\b/i.test(promptText)
          ? "written_essay"
          : "written_short";

    sampleQuestions.push({
      prompt: promptText.slice(0, 1000),
      ...(block.sectionHeading ? { sectionTitle: block.sectionHeading } : {}),
      ...(qTopic ? { topicTitle: qTopic } : {}),
      modality,
      ...(options.length >= 2 ? { options: options.slice(0, 6) } : {}),
      ...(correctAnswer ? { correctAnswer } : {}),
      ...(marks && Number.isFinite(marks) ? { marks } : {}),
      questionOrigin: "past_paper",
    });

    if (sampleQuestions.length >= 25) break;
  }

  // 3) Match existingNodeTitles across the whole text if not yet counted
  if (existingNodeTitles.length > 0) {
    const lowerAll = normalized.toLowerCase();
    for (const title of existingNodeTitles) {
      const clean = title.trim();
      if (clean.length < 3) continue;
      if (topicCounts.has(clean.toLowerCase())) continue;
      const escaped = clean.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matches = Array.from(lowerAll.matchAll(new RegExp(`\\b${escaped}\\b`, "g")));
      if (matches.length > 0) {
        bumpTopic(clean, matches.length);
      }
    }
  }

  const topicWeightBoosts: TopicWeightBoost[] = Array.from(topicCounts.values())
    .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
    .slice(0, 25)
    .map((entry) => ({
      topicTitle: entry.title,
      nodeKey: entry.nodeKey,
      questionFrequency: entry.count,
      weightBoost:
        Math.round(Math.min(3.0, 0.4 + Math.min(12, entry.count) * 0.22) * 100) /
        100,
      rationale: `Appeared ${entry.count} time${entry.count === 1 ? "" : "s"} in uploaded past paper.`,
    }));

  const syllabusNodes: ExamCatalogNode[] = topicWeightBoosts.map((boost, idx) => ({
    node_key: boost.nodeKey || `pyq-topic-${idx + 1}`,
    parent_key: null,
    title: boost.topicTitle,
    description: boost.rationale,
    node_kind: inferNodeKind(boost.topicTitle),
    weight: Math.min(5, Math.max(1, 1 + boost.weightBoost)),
    estimated_minutes: 60,
    order_index: idx,
  }));

  return { topicWeightBoosts, sampleQuestions, syllabusNodes };
}

function parseScheduleDatesAndMilestones(
  text: string,
  sourceUrl: string | null
): {
  milestones: MultimodalIntakeResult["milestones"];
  detectedDates: ScoutedDateEntry[];
} {
  const segments = splitClauseSegments(text);
  const milestones: MultimodalIntakeResult["milestones"] = [];
  const detectedDates: ScoutedDateEntry[] = [];
  const seen = new Set<string>();

  for (const seg of segments) {
    const spans = extractDateSpans(seg);
    if (spans.length === 0) continue;

    for (const span of spans) {
      const before = seg.slice(0, span.start).trim();
      const after = seg.slice(span.end).trim();

      let rawLabel = (before || after)
        .replace(/^[\s\-–—:|•*]+/, "")
        .replace(/[\s\-–—:|]+$/, "")
        .replace(/\b(?:on|scheduled\s+(?:for|on)|held\s+on|date\s+is|by|till|until)\s*$/i, "")
        .trim();

      if (rawLabel.length < 3 && after) {
        rawLabel = after
          .replace(/^[\s\-–—:|•*]+/, "")
          .replace(/[\s\-–—:|]+$/, "")
          .trim();
      }
      if (rawLabel.length < 3) {
        rawLabel = "Scheduled Milestone";
      }
      rawLabel = rawLabel.slice(0, 120);

      const lower = seg.toLowerCase();
      const isDeadline =
        /\b(?:deadline|last\s*date|closing\s*date|apply\s*(?:by|before|till|until)|registration\s*closes?)\b/.test(
          lower
        );
      const badgeType: MultimodalIntakeResult["milestones"][number]["badgeType"] =
        /\b(?:expected|tentative|provisional|likely|approx)\b/.test(lower)
          ? "expected"
          : /\b(?:exam|board|final|prelim|main|deadline|application|admit\s*card|notification|official|test|result|half[\s-]*yearly|pre[\s-]*board|unit\s*test)\b/.test(
                lower
              )
            ? "official"
            : "milestone";

      const key = `${span.iso}::${rawLabel.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      milestones.push({
        title: rawLabel,
        eventDate: span.iso,
        stageKey: null,
        badgeType,
      });

      detectedDates.push({
        label: rawLabel,
        date: span.iso,
        stageKey: null,
        isApplicationDeadline: isDeadline,
        sourceUrl,
        verified: true,
      });
    }
  }

  milestones.sort((a, b) => a.eventDate.localeCompare(b.eventDate));
  detectedDates.sort((a, b) => a.date.localeCompare(b.date));

  return {
    milestones: milestones.slice(0, 40),
    detectedDates: detectedDates.slice(0, 40),
  };
}

function buildDeterministicIntakeResult(params: {
  intakeKind: IntakeKind;
  sourceType: IntakeSourceType;
  fileName: string | null;
  sourceUrl: string | null;
  text: string;
  existingNodeTitles: string[];
  warnings: string[];
}): MultimodalIntakeResult {
  const {
    intakeKind,
    sourceType,
    fileName,
    sourceUrl,
    text,
    existingNodeTitles,
    warnings,
  } = params;

  const scoringHint = extractScoringHintFromText(text);
  const { milestones, detectedDates } = parseScheduleDatesAndMilestones(
    text,
    sourceUrl
  );

  let syllabusNodes: ExamCatalogNode[] = [];
  let topicWeightBoosts: TopicWeightBoost[] = [];
  let sampleQuestions: IntakeSampleQuestion[] = [];
  let summary = "";

  if (intakeKind === "syllabus") {
    syllabusNodes = parseSyllabusNodesDeterministic(text);
    summary =
      syllabusNodes.length > 0
        ? `Extracted ${syllabusNodes.length} syllabus unit/topic nodes deterministically.`
        : "No structured syllabus units detected in input.";
  } else if (intakeKind === "past_paper") {
    const pyq = parsePastPaperDeterministic(text, existingNodeTitles);
    topicWeightBoosts = pyq.topicWeightBoosts;
    sampleQuestions = pyq.sampleQuestions;
    syllabusNodes = pyq.syllabusNodes;
    summary = `Extracted ${topicWeightBoosts.length} high-weight PYQ topic boosts and ${sampleQuestions.length} sample questions deterministically.`;
  } else {
    // timetable or notification
    if (intakeKind === "notification") {
      syllabusNodes = parseSyllabusNodesDeterministic(text).slice(0, 30);
    }
    summary = `Extracted ${milestones.length} schedule milestones and ${detectedDates.length} dates deterministically.`;
  }

  return {
    intakeKind,
    sourceType,
    fileName,
    sourceUrl,
    summary,
    syllabusNodes,
    milestones,
    topicWeightBoosts,
    sampleQuestions,
    detectedDates,
    scoringHint,
    warnings,
    modelUsed: "deterministic",
  };
}

const INTAKE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    syllabusNodes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          node_key: { type: Type.STRING },
          parent_key: { type: Type.STRING },
          title: { type: Type.STRING },
          description: { type: Type.STRING },
          node_kind: { type: Type.STRING },
          weight: { type: Type.NUMBER },
          estimated_minutes: { type: Type.NUMBER },
          order_index: { type: Type.NUMBER },
          subject_title: { type: Type.STRING },
        },
        required: ["node_key", "title", "node_kind", "weight", "estimated_minutes"],
      },
    },
    milestones: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          eventDate: { type: Type.STRING },
          stageKey: { type: Type.STRING },
          badgeType: { type: Type.STRING },
        },
        required: ["title", "eventDate", "badgeType"],
      },
    },
    topicWeightBoosts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          topicTitle: { type: Type.STRING },
          nodeKey: { type: Type.STRING },
          weightBoost: { type: Type.NUMBER },
          questionFrequency: { type: Type.NUMBER },
          rationale: { type: Type.STRING },
        },
        required: ["topicTitle", "weightBoost", "questionFrequency"],
      },
    },
    sampleQuestions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          prompt: { type: Type.STRING },
          sectionTitle: { type: Type.STRING },
          topicTitle: { type: Type.STRING },
          modality: { type: Type.STRING },
          options: { type: Type.ARRAY, items: { type: Type.STRING } },
          correctAnswer: { type: Type.STRING },
          marks: { type: Type.NUMBER },
          questionOrigin: { type: Type.STRING },
        },
        required: ["prompt", "modality", "questionOrigin"],
      },
    },
    detectedDates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          date: { type: Type.STRING },
          stageKey: { type: Type.STRING },
          isApplicationDeadline: { type: Type.BOOLEAN },
          verified: { type: Type.BOOLEAN },
        },
        required: ["label", "date", "verified"],
      },
    },
    scoringHint: {
      type: Type.OBJECT,
      properties: {
        durationMinutes: { type: Type.NUMBER },
        correctMarks: { type: Type.NUMBER },
        wrongPenalty: { type: Type.NUMBER },
        blankPenalty: { type: Type.NUMBER },
      },
    },
  },
  required: [
    "summary",
    "syllabusNodes",
    "milestones",
    "topicWeightBoosts",
    "sampleQuestions",
    "detectedDates",
  ],
};

function sanitizeAiIntakeResult(params: {
  rawJson: Record<string, unknown>;
  fallback: MultimodalIntakeResult;
  sourceUrl: string | null;
}): MultimodalIntakeResult {
  const { rawJson, fallback, sourceUrl } = params;

  const rawNodes = Array.isArray(rawJson.syllabusNodes)
    ? rawJson.syllabusNodes
    : [];
  const tempNodes: ExamCatalogNode[] = [];
  const seenNodeKeys = new Set<string>();

  for (let i = 0; i < rawNodes.length; i++) {
    const item = rawNodes[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title =
      typeof rec.title === "string" ? rec.title.trim().slice(0, 140) : "";
    if (!title) continue;

    let nodeKey =
      typeof rec.node_key === "string" && rec.node_key.trim()
        ? slugifyKey(rec.node_key) || `node-${i + 1}`
        : slugifyKey(title) || `node-${i + 1}`;
    if (seenNodeKeys.has(nodeKey)) {
      nodeKey = `${nodeKey}-${i + 1}`;
    }
    seenNodeKeys.add(nodeKey);

    const rawParent =
      typeof rec.parent_key === "string" && rec.parent_key.trim()
        ? slugifyKey(rec.parent_key)
        : null;
    const nodeKind: SyllabusNodeKind =
      rec.node_kind === "skill_competency" || rec.node_kind === "knowledge_topic"
        ? rec.node_kind
        : inferNodeKind(title);
    const weight =
      typeof rec.weight === "number" && Number.isFinite(rec.weight) && rec.weight > 0
        ? Math.min(10, Math.round(rec.weight * 100) / 100)
        : 1;
    const estimatedMinutes =
      typeof rec.estimated_minutes === "number" &&
      Number.isFinite(rec.estimated_minutes) &&
      rec.estimated_minutes > 0
        ? Math.min(2400, Math.round(rec.estimated_minutes))
        : 60;

    tempNodes.push({
      node_key: nodeKey,
      parent_key: rawParent && rawParent !== nodeKey ? rawParent : null,
      title,
      ...(typeof rec.description === "string" && rec.description.trim()
        ? { description: rec.description.trim() }
        : {}),
      node_kind: nodeKind,
      weight,
      estimated_minutes: estimatedMinutes,
      order_index: i,
      ...(typeof rec.subject_title === "string" && rec.subject_title.trim()
        ? { subject_title: rec.subject_title.trim() }
        : {}),
    });
  }

  // Ensure valid parent-before-child order
  const validKeySet = new Set(tempNodes.map((n) => n.node_key));
  const sanitizedNodes: ExamCatalogNode[] = [];
  const emitted = new Set<string>();
  const normalizedTemp = tempNodes.map((n) => ({
    ...n,
    parent_key: n.parent_key && validKeySet.has(n.parent_key) ? n.parent_key : null,
  }));

  while (sanitizedNodes.length < normalizedTemp.length) {
    let progressed = false;
    for (const n of normalizedTemp) {
      if (emitted.has(n.node_key)) continue;
      if (!n.parent_key || emitted.has(n.parent_key)) {
        emitted.add(n.node_key);
        sanitizedNodes.push({ ...n, order_index: sanitizedNodes.length });
        progressed = true;
      }
    }
    if (!progressed) {
      for (const n of normalizedTemp) {
        if (emitted.has(n.node_key)) continue;
        emitted.add(n.node_key);
        sanitizedNodes.push({
          ...n,
          parent_key: null,
          order_index: sanitizedNodes.length,
        });
      }
    }
  }

  const rawMilestones = Array.isArray(rawJson.milestones)
    ? rawJson.milestones
    : [];
  const milestones: MultimodalIntakeResult["milestones"] = [];
  for (const item of rawMilestones) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const rawDate = typeof rec.eventDate === "string" ? rec.eventDate.trim() : "";
    const spans = extractDateSpans(rawDate);
    if (!title || spans.length === 0) continue;
    const badgeType =
      typeof rec.badgeType === "string" &&
      VALID_BADGE_TYPES.has(
        rec.badgeType as MultimodalIntakeResult["milestones"][number]["badgeType"]
      )
        ? (rec.badgeType as MultimodalIntakeResult["milestones"][number]["badgeType"])
        : "milestone";
    milestones.push({
      title: title.slice(0, 120),
      eventDate: spans[0].iso,
      stageKey:
        typeof rec.stageKey === "string" && rec.stageKey.trim()
          ? rec.stageKey.trim()
          : null,
      badgeType,
    });
  }

  const rawBoosts = Array.isArray(rawJson.topicWeightBoosts)
    ? rawJson.topicWeightBoosts
    : [];
  const topicWeightBoosts: TopicWeightBoost[] = [];
  for (const item of rawBoosts) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const topicTitle =
      typeof rec.topicTitle === "string" ? rec.topicTitle.trim() : "";
    if (!topicTitle) continue;
    const weightBoost =
      typeof rec.weightBoost === "number" && Number.isFinite(rec.weightBoost)
        ? Math.min(5, Math.max(0.1, Math.round(rec.weightBoost * 100) / 100))
        : 0.5;
    const questionFrequency =
      typeof rec.questionFrequency === "number" &&
      Number.isFinite(rec.questionFrequency)
        ? Math.max(1, Math.round(rec.questionFrequency))
        : 1;
    topicWeightBoosts.push({
      topicTitle,
      nodeKey:
        typeof rec.nodeKey === "string" && rec.nodeKey.trim()
          ? rec.nodeKey.trim()
          : slugifyKey(topicTitle) || null,
      weightBoost,
      questionFrequency,
      ...(typeof rec.rationale === "string" && rec.rationale.trim()
        ? { rationale: rec.rationale.trim() }
        : {}),
    });
  }

  const rawQuestions = Array.isArray(rawJson.sampleQuestions)
    ? rawJson.sampleQuestions
    : [];
  const sampleQuestions: IntakeSampleQuestion[] = [];
  for (const item of rawQuestions) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
    if (!prompt) continue;
    const modality =
      typeof rec.modality === "string" &&
      VALID_MODALITIES.has(rec.modality as QuestionModality)
        ? (rec.modality as QuestionModality)
        : "mcq_single";
    const questionOrigin =
      typeof rec.questionOrigin === "string" &&
      VALID_QUESTION_ORIGINS.has(
        rec.questionOrigin as IntakeSampleQuestion["questionOrigin"]
      )
        ? (rec.questionOrigin as IntakeSampleQuestion["questionOrigin"])
        : "past_paper";
    const options = Array.isArray(rec.options)
      ? rec.options
          .filter((o): o is string => typeof o === "string" && o.trim().length > 0)
          .map((o) => o.trim())
      : undefined;
    sampleQuestions.push({
      prompt: prompt.slice(0, 1200),
      ...(typeof rec.sectionTitle === "string" && rec.sectionTitle.trim()
        ? { sectionTitle: rec.sectionTitle.trim() }
        : {}),
      ...(typeof rec.topicTitle === "string" && rec.topicTitle.trim()
        ? { topicTitle: rec.topicTitle.trim() }
        : {}),
      modality,
      ...(options && options.length > 0 ? { options } : {}),
      ...(typeof rec.correctAnswer === "string" && rec.correctAnswer.trim()
        ? { correctAnswer: rec.correctAnswer.trim() }
        : {}),
      ...(typeof rec.marks === "number" && Number.isFinite(rec.marks)
        ? { marks: rec.marks }
        : {}),
      questionOrigin,
    });
  }

  const rawDates = Array.isArray(rawJson.detectedDates)
    ? rawJson.detectedDates
    : [];
  const detectedDates: ScoutedDateEntry[] = [];
  for (const item of rawDates) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const label =
      typeof rec.label === "string" && rec.label.trim()
        ? rec.label.trim()
        : "Scheduled Date";
    const rawDate = typeof rec.date === "string" ? rec.date.trim() : "";
    const spans = extractDateSpans(rawDate);
    if (spans.length === 0) continue;
    detectedDates.push({
      label,
      date: spans[0].iso,
      stageKey:
        typeof rec.stageKey === "string" && rec.stageKey.trim()
          ? rec.stageKey.trim()
          : null,
      isApplicationDeadline: Boolean(rec.isApplicationDeadline),
      sourceUrl,
      verified: Boolean(rec.verified),
    });
  }

  const rawScoring =
    rawJson.scoringHint && typeof rawJson.scoringHint === "object"
      ? (rawJson.scoringHint as Record<string, unknown>)
      : null;
  const scoringHint = rawScoring
    ? {
        durationMinutes:
          typeof rawScoring.durationMinutes === "number" &&
          Number.isFinite(rawScoring.durationMinutes)
            ? rawScoring.durationMinutes
            : fallback.scoringHint?.durationMinutes ?? null,
        correctMarks:
          typeof rawScoring.correctMarks === "number" &&
          Number.isFinite(rawScoring.correctMarks)
            ? rawScoring.correctMarks
            : fallback.scoringHint?.correctMarks ?? null,
        wrongPenalty:
          typeof rawScoring.wrongPenalty === "number" &&
          Number.isFinite(rawScoring.wrongPenalty)
            ? rawScoring.wrongPenalty
            : fallback.scoringHint?.wrongPenalty ?? null,
        blankPenalty:
          typeof rawScoring.blankPenalty === "number" &&
          Number.isFinite(rawScoring.blankPenalty)
            ? rawScoring.blankPenalty
            : fallback.scoringHint?.blankPenalty ?? null,
      }
    : fallback.scoringHint;

  const summary =
    typeof rawJson.summary === "string" && rawJson.summary.trim()
      ? rawJson.summary.trim()
      : fallback.summary;

  return {
    ...fallback,
    summary,
    syllabusNodes:
      sanitizedNodes.length > 0 ? sanitizedNodes : fallback.syllabusNodes,
    milestones: milestones.length > 0 ? milestones : fallback.milestones,
    topicWeightBoosts:
      topicWeightBoosts.length > 0
        ? topicWeightBoosts
        : fallback.topicWeightBoosts,
    sampleQuestions:
      sampleQuestions.length > 0 ? sampleQuestions : fallback.sampleQuestions,
    detectedDates:
      detectedDates.length > 0 ? detectedDates : fallback.detectedDates,
    scoringHint,
    modelUsed: "gemini-helium",
  };
}

/**
 * Parses syllabus, past paper, timetable, or notification inputs across image, PDF, URL, or raw text
 * using gemini-helium with a fast offline deterministic fallback.
 */
export async function parseMultimodalIntake(
  params: ParseMultimodalIntakeParams
): Promise<MultimodalIntakeResult> {
  if (!VALID_INTAKE_KINDS.has(params.intakeKind)) {
    throw new Error(`Invalid intakeKind: ${String(params.intakeKind)}`);
  }
  if (!VALID_SOURCE_TYPES.has(params.sourceType)) {
    throw new Error(`Invalid sourceType: ${String(params.sourceType)}`);
  }

  const warnings: string[] = [];
  const fileName = params.fileName?.trim() || null;
  let resolvedSourceUrl = params.sourceUrl?.trim() || null;
  const existingNodeTitles = Array.isArray(params.existingNodeTitles)
    ? params.existingNodeTitles.filter(
        (t): t is string => typeof t === "string" && t.trim().length > 0
      )
    : [];

  let textForParsing = (params.rawText || "").trim();
  let inlineMediaPart: {
    inlineData: { data: string; mimeType: string };
  } | null = null;

  if (params.sourceType === "image") {
    const rawB64 = (params.base64Data || "").trim();
    if (!rawB64) {
      throw new Error("Image intake requires base64Data.");
    }
    const { base64, detectedMime } = stripBase64DataUrlPrefix(rawB64);
    const resolvedMime = resolveImageMimeType(
      params.mimeType || detectedMime,
      fileName
    );
    if (!resolvedMime) {
      throw new Error(
        "Unsupported image format. Supported formats: PNG, JPG, WebP."
      );
    }
    const byteLen = Buffer.byteLength(base64, "base64");
    if (byteLen === 0) {
      throw new Error("Uploaded image data is empty.");
    }
    if (byteLen > MAX_INTAKE_FILE_BYTES) {
      throw new Error("Image upload exceeds the 15 MB limit.");
    }
    inlineMediaPart = {
      inlineData: { data: base64, mimeType: resolvedMime },
    };
  } else if (params.sourceType === "pdf") {
    let buf: Buffer | null = params.pdfBuffer ?? null;
    if (!buf && params.base64Data) {
      const { base64 } = stripBase64DataUrlPrefix(params.base64Data);
      buf = Buffer.from(base64, "base64");
    }
    if (!buf || buf.byteLength === 0) {
      throw new Error("PDF intake requires a non-empty pdfBuffer or base64Data.");
    }
    if (buf.byteLength > MAX_INTAKE_FILE_BYTES) {
      throw new Error("PDF upload exceeds the 15 MB limit.");
    }
    try {
      const pdfText = await (params.pdfExtractor ?? extractPdfToMarkdown)(buf);
      textForParsing = [pdfText.trim(), textForParsing]
        .filter(Boolean)
        .join("\n\n");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to extract text from PDF.";
      warnings.push(msg);
      inlineMediaPart = {
        inlineData: {
          data: buf.toString("base64"),
          mimeType: "application/pdf",
        },
      };
    }
  } else if (params.sourceType === "url") {
    if (!resolvedSourceUrl) {
      throw new Error("URL intake requires a non-empty sourceUrl.");
    }
    const doc = await extractCleanUrlDocument(resolvedSourceUrl, {
      fetchImpl: params.fetchImpl,
      pdfExtractor: params.pdfExtractor,
    });
    resolvedSourceUrl = doc.finalUrl || resolvedSourceUrl;
    textForParsing = [doc.title, doc.text, textForParsing]
      .filter(Boolean)
      .join("\n\n");
  } else {
    if (!textForParsing) {
      throw new Error("Text intake requires non-empty rawText.");
    }
  }

  let result = buildDeterministicIntakeResult({
    intakeKind: params.intakeKind,
    sourceType: params.sourceType,
    fileName,
    sourceUrl: resolvedSourceUrl,
    text: textForParsing,
    existingNodeTitles,
    warnings,
  });

  const [resolvedGemini, rawActiveProvider] = await Promise.all([
    resolveGeminiApiKey(),
    getSetting("ai_provider"),
  ]);
  const geminiKey = resolvedGemini?.apiKey || "";
  const activeProvider = (rawActiveProvider || "gemini").trim();
  const canRunAi =
    params.useAi !== false &&
    (Boolean(params.aiClientFactory) ||
      ((await hasConfiguredApiKey()) &&
        Boolean(geminiKey) &&
        activeProvider === "gemini"));

  if (canRunAi && (inlineMediaPart || textForParsing.length >= 15)) {
    try {
      const ai = params.aiClientFactory
        ? params.aiClientFactory(geminiKey || "test-gemini-key")
        : new GoogleGenAI({
            apiKey: geminiKey,
            httpOptions: { retryOptions: { attempts: 1 } },
          });

      const promptParts: Array<
        { text: string } | { inlineData: { data: string; mimeType: string } }
      > = [];
      if (inlineMediaPart) {
        promptParts.push(inlineMediaPart);
      }

      const promptText = [
        `Intake Kind: ${params.intakeKind}`,
        params.examName ? `Exam / Goal: ${params.examName}` : "",
        fileName ? `File Name: ${fileName}` : "",
        resolvedSourceUrl ? `Source URL: ${resolvedSourceUrl}` : "",
        existingNodeTitles.length > 0
          ? `Existing Syllabus Nodes (align topicWeightBoosts titles cleanly when matching): ${JSON.stringify(existingNodeTitles.slice(0, 60))}`
          : "",
        textForParsing
          ? `Extracted Document Text:\n"""\n${textForParsing.slice(0, 16_000)}\n"""`
          : "Extract structured blueprint details directly from the attached image/document.",
        `Instructions by intakeKind:
- syllabus: extract hierarchical syllabusNodes (parent units with parent_key: null, child topics referencing parent_key), weights, and estimated_minutes.
- past_paper: extract frequency-weighted topicWeightBoosts (questionFrequency, weightBoost, rationale) AND representative sampleQuestions (with options/correctAnswer/questionOrigin: "past_paper") + scoringHint.
- timetable / notification: extract all YYYY-MM-DD exam schedule milestones, detectedDates, and any scoringHint.`,
      ]
        .filter(Boolean)
        .join("\n\n");

      promptParts.push({ text: promptText });

      const aiRes = await ai.models.generateContent({
        model: FAST_GEMINI_MODEL,
        contents: [{ role: "user", parts: promptParts }],
        config: {
          systemInstruction:
            "You are a precision Exam Blueprint Intake Parser. Output strictly valid JSON matching the schema with accurate dates (YYYY-MM-DD), syllabus hierarchy, past-paper topic frequencies, and sample questions.",
          httpOptions: { retryOptions: { attempts: 1 } },
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          temperature: 0.1,
          maxOutputTokens: 4000,
          responseMimeType: "application/json",
          responseSchema: INTAKE_RESPONSE_SCHEMA,
        },
      });

      const parts = aiRes.candidates?.[0]?.content?.parts;
      const visible =
        Array.isArray(parts) && parts.length > 0
          ? parts
              .filter(
                (p) =>
                  p &&
                  p.thought !== true &&
                  typeof (p as { text?: unknown }).text === "string"
              )
              .map((p) => (p as { text: string }).text)
              .join("")
              .trim()
          : (aiRes.text || "").trim();

      if (visible) {
        const parsedJson = JSON.parse(visible) as Record<string, unknown>;
        result = sanitizeAiIntakeResult({
          rawJson: parsedJson,
          fallback: result,
          sourceUrl: resolvedSourceUrl,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI intake parsing failed";
      result.warnings.push(`AI parser fallback used: ${msg}`);
    }
  } else if (
    params.sourceType === "image" &&
    !canRunAi &&
    !textForParsing
  ) {
    result.warnings.push(
      "Image OCR requires a configured Gemini API key in Settings; deterministic fallback used."
    );
  }

  if (params.persistUpload !== false) {
    const db = await getDbClient();
    let validTrackId: string | null = null;
    if (params.trackId && params.trackId.trim()) {
      const row = await db.queryOne<{ id: string }>(
        "SELECT id FROM goal_tracks WHERE id = ?",
        [params.trackId.trim()]
      );
      if (row) validTrackId = row.id;
    }

    const intakeId = newId();
    const ts = nowIso();
    const storedResult: MultimodalIntakeResult = { ...result, intakeId };

    await db.execute(
      `INSERT INTO blueprint_intake_uploads (
        id, track_id, intake_kind, source_type, file_name, source_url, extracted_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        intakeId,
        validTrackId,
        params.intakeKind,
        params.sourceType,
        fileName,
        resolvedSourceUrl,
        JSON.stringify(storedResult),
        ts,
      ]
    );

    return storedResult;
  }

  return result;
}
