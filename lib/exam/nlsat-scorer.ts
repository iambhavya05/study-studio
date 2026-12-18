import {
  createEmptyCard,
  fsrs,
  Rating,
  State,
  type Card,
  type Grade,
} from "ts-fsrs";
import {
  aiProvider,
  completeStructuredJson,
  hasConfiguredApiKey,
} from "@/lib/ai/provider";
import { getDbClient, type DbClient } from "@/lib/db/client";
import { LOCAL_GUEST_USER_ID, newId, nowIso } from "@/lib/db";
import type {
  ConfidenceLevel,
  ErrorCategory,
  ExamConfig,
  ExamProfile,
  FSRSNodeState,
  FSRSRecord,
  NlsatPartASummary,
  NlsatPartBItemResult,
  SubjectiveRubricCriterion,
  SubjectiveTemplateDefault,
} from "@/lib/exam/types";

export interface NlsatPartAScoreItem {
  questionId: string;
  sectionKey: string;
  sectionLabel: string;
  nodeIds: string[];
  selectedIndex: number | null;
  correctIndex: number;
  confidenceLevel?: ConfidenceLevel | null;
  errorCategory?: ErrorCategory;
  timeSpentMs?: number | null;
}

export interface NlsatPartBSubmission {
  questionId: string;
  partKey?: string;
  templateId?: string;
  title?: string;
  prompt: string;
  typedText?: string;
  imageBase64?: string | null;
  imageMimeType?: string | null;
  maxMarks?: number;
}

export const DEFAULT_NLSAT_PART_B_TEMPLATES: SubjectiveTemplateDefault[] = [
  {
    id: "nlsat-part-b-legal",
    title: "Legal Aptitude & Reasoning (IRAC Short Answer)",
    part_key: "part_b_legal",
    question_count: 5,
    marks_per_question: 12,
    total_marks: 60,
    word_limit: 200,
    no_prior_legal_knowledge: true,
    editable: true,
    provenance: "official",
    rubric: [
      {
        key: "issue",
        label: "Issue Identification",
        max_marks: 2.5,
        description:
          "Frames the precise legal/factual question triggered by the prompt.",
      },
      {
        key: "rule",
        label: "Rule Extraction from Prompt",
        max_marks: 3.0,
        description:
          "Extracts governing principle and elements strictly from the given stimulus without external legal jargon.",
      },
      {
        key: "application",
        label: "Fact-to-Principle Application",
        max_marks: 4.0,
        description:
          "Maps material facts element-by-element to reach a reasoned conclusion.",
      },
      {
        key: "exceptions",
        label: "Counterarguments & Exceptions",
        max_marks: 2.5,
        description:
          "Addresses provisos, burdens, or plausible counter-interpretations.",
      },
    ],
  },
  {
    id: "nlsat-part-b-essay",
    title: "Analytical Ability Essay",
    part_key: "part_b_essay",
    question_count: 1,
    marks_per_question: 15,
    total_marks: 15,
    word_limit: 500,
    no_prior_legal_knowledge: true,
    editable: true,
    provenance: "official",
    rubric: [
      {
        key: "thesis",
        label: "Clear Thesis",
        max_marks: 3.5,
        description: "States a focused, defensible central claim early.",
      },
      {
        key: "structure",
        label: "Logical Structure & Evidence",
        max_marks: 4.5,
        description:
          "Develops coherent pillars supported by concrete reasoning and examples.",
      },
      {
        key: "counterargument",
        label: "Balanced Counterargument",
        max_marks: 4.0,
        description:
          "Engages the strongest opposing view fairly and rebuts or integrates it.",
      },
      {
        key: "precision",
        label: "500-Word Precision",
        max_marks: 3.0,
        description:
          "Maintains crisp prose, tight synthesis, and adherence to ~500 words.",
      },
    ],
  },
];

function cleanNum(n: number, decimals = 2): number {
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** decimals;
  const rounded = Math.round(n * factor) / factor;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim()) as T;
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

function resolveBenchmarkSecondsPerQuestion(
  items: NlsatPartAScoreItem[],
  config: ExamConfig
): number {
  const sections = Array.isArray(config.sections) ? config.sections : [];
  const itemKeys = new Set(items.map((i) => i.sectionKey));

  const explicitTargets = sections
    .filter(
      (s) =>
        (itemKeys.size === 0 || itemKeys.has(s.section_key)) &&
        typeof s.target_seconds_per_question === "number" &&
        Number.isFinite(s.target_seconds_per_question) &&
        s.target_seconds_per_question > 0
    )
    .map((s) => ({
      sec: s.target_seconds_per_question as number,
      weight: Math.max(1, Number(s.question_count) || 1),
    }));

  if (explicitTargets.length > 0) {
    const totalW = explicitTargets.reduce((acc, x) => acc + x.weight, 0);
    const weighted = explicitTargets.reduce(
      (acc, x) => acc + x.sec * x.weight,
      0
    );
    return Math.round(weighted / totalW);
  }

  const mcqSections = sections.filter((s) => s.modality === "mcq");
  const totalMcqQuestions = mcqSections.reduce(
    (acc, s) => acc + Math.max(0, Number(s.question_count) || 0),
    0
  );
  const totalMcqMarks = mcqSections.reduce(
    (acc, s) => acc + Math.max(0, Number(s.max_marks) || 0),
    0
  );
  const totalExamMarks = Number(config.total_marks) || 150;
  const durationMin = Number(config.duration_minutes) || 150;

  if (totalMcqQuestions > 0 && totalExamMarks > 0 && durationMin > 0) {
    const partAMarksRatio =
      totalMcqMarks > 0 ? totalMcqMarks / totalExamMarks : 0.5;
    const allocatedSeconds = durationMin * 60 * partAMarksRatio;
    const rawPerQ = Math.round(allocatedSeconds / totalMcqQuestions);
    return Math.min(60, Math.max(48, rawPerQ));
  }

  return 54;
}

/**
 * Scores NLSAT Part A MCQs with explicit +correct_marks, -wrong_penalty,
 * and -unanswered_penalty, computing Guessing ROI and pacing vs benchmark.
 */
export function scoreNlsatPartA(
  items: NlsatPartAScoreItem[],
  config: ExamConfig
): NlsatPartASummary {
  const correctMarks =
    typeof config.correct_marks === "number" &&
    Number.isFinite(config.correct_marks)
      ? Math.max(0, config.correct_marks)
      : 1;
  const wrongPenalty =
    typeof config.wrong_penalty === "number" &&
    Number.isFinite(config.wrong_penalty)
      ? Math.abs(config.wrong_penalty)
      : 0.25;
  const unansweredPenalty =
    typeof config.unanswered_penalty === "number" &&
    Number.isFinite(config.unanswered_penalty)
      ? Math.abs(config.unanswered_penalty)
      : 0.25;

  let correct = 0;
  let wrong = 0;
  let unanswered = 0;
  let totalTimeMs = 0;
  let timedCount = 0;

  const sectionMap = new Map<
    string,
    {
      section_key: string;
      label: string;
      total: number;
      correct: number;
      wrong: number;
      unanswered: number;
      net_score: number;
      timeMs: number;
      timedCount: number;
    }
  >();

  for (const item of items) {
    const key = item.sectionKey || "part-a";
    const label = item.sectionLabel || key;
    let bucket = sectionMap.get(key);
    if (!bucket) {
      bucket = {
        section_key: key,
        label,
        total: 0,
        correct: 0,
        wrong: 0,
        unanswered: 0,
        net_score: 0,
        timeMs: 0,
        timedCount: 0,
      };
      sectionMap.set(key, bucket);
    }

    bucket.total += 1;

    const isUnanswered =
      item.selectedIndex === null ||
      item.selectedIndex === undefined ||
      !Number.isInteger(item.selectedIndex) ||
      item.selectedIndex < 0;

    if (isUnanswered) {
      unanswered += 1;
      bucket.unanswered += 1;
      bucket.net_score -= unansweredPenalty;
    } else if (item.selectedIndex === item.correctIndex) {
      correct += 1;
      bucket.correct += 1;
      bucket.net_score += correctMarks;
    } else {
      wrong += 1;
      bucket.wrong += 1;
      bucket.net_score -= wrongPenalty;
    }

    if (
      typeof item.timeSpentMs === "number" &&
      Number.isFinite(item.timeSpentMs) &&
      item.timeSpentMs > 0
    ) {
      totalTimeMs += item.timeSpentMs;
      timedCount += 1;
      bucket.timeMs += item.timeSpentMs;
      bucket.timedCount += 1;
    }
  }

  const total_questions = items.length;
  const attempted = correct + wrong;
  const gross_score = cleanNum(correct * correctMarks);
  const wrong_penalty_total = cleanNum(wrong * wrongPenalty);
  const unanswered_penalty_total = cleanNum(unanswered * unansweredPenalty);
  const net_score = cleanNum(
    gross_score - wrong_penalty_total - unanswered_penalty_total
  );
  const max_score = cleanNum(total_questions * correctMarks);
  const accuracy_pct =
    attempted > 0 ? cleanNum((correct / attempted) * 100, 1) : 0;

  // Guessing ROI calculation (4-option MCQ)
  const randomGuessEv = 0.25 * correctMarks - 0.75 * wrongPenalty;
  const blankEv = -unansweredPenalty;
  const evAdvantagePerQ = randomGuessEv - blankEv;
  const expectedMarksSaved = cleanNum(unanswered * evAdvantagePerQ);

  let guessing_roi_note: string;
  if (unansweredPenalty > 0 && evAdvantagePerQ > 0) {
    if (unanswered > 0) {
      guessing_roi_note =
        `Unanswered Penalty Impact: Leaving ${unanswered} question(s) blank cost -${unanswered_penalty_total} marks strictly from blanks (-${unansweredPenalty}/Q). ` +
        `Because a blind 1-in-4 guess has EV = ${randomGuessEv >= 0 ? "+" : ""}${randomGuessEv.toFixed(4)}/Q vs. ${blankEv.toFixed(2)}/Q for leaving blank, ` +
        `guessing every blank yields +${evAdvantagePerQ.toFixed(4)}/Q expected advantage (~+${expectedMarksSaved} marks saved on your ${unanswered} blanks). Never leave questions blank.`;
    } else {
      guessing_roi_note =
        `0 unanswered questions: you avoided the -${unansweredPenalty}/Q blank penalty completely ` +
        `(1-in-4 guess EV = ${randomGuessEv >= 0 ? "+" : ""}${randomGuessEv.toFixed(4)}/Q vs. ${blankEv.toFixed(2)}/Q blank).`;
    }
  } else {
    guessing_roi_note =
      `Blind 1-in-4 guess EV = ${randomGuessEv >= 0 ? "+" : ""}${randomGuessEv.toFixed(4)}/Q vs. ${blankEv.toFixed(2)}/Q for blank ` +
      `(${unanswered} blank, -${unanswered_penalty_total} blank penalty).`;
  }

  const benchmark_seconds_per_question = resolveBenchmarkSecondsPerQuestion(
    items,
    config
  );
  const avg_seconds_per_question =
    timedCount > 0 ? cleanNum(totalTimeMs / 1000 / timedCount, 1) : 0;
  const pacing_delta_seconds =
    timedCount > 0
      ? cleanNum(avg_seconds_per_question - benchmark_seconds_per_question, 1)
      : 0;

  const section_breakdown = Array.from(sectionMap.values()).map((b) => ({
    section_key: b.section_key,
    label: b.label,
    total: b.total,
    correct: b.correct,
    wrong: b.wrong,
    unanswered: b.unanswered,
    net_score: cleanNum(b.net_score),
    avg_seconds:
      b.timedCount > 0 ? cleanNum(b.timeMs / 1000 / b.timedCount, 1) : 0,
  }));

  return {
    total_questions,
    attempted,
    correct,
    wrong,
    unanswered,
    gross_score,
    wrong_penalty_total,
    unanswered_penalty_total,
    net_score,
    max_score,
    accuracy_pct,
    guessing_roi_note,
    avg_seconds_per_question,
    benchmark_seconds_per_question,
    pacing_delta_seconds,
    section_breakdown,
  };
}

function stripDataUriPrefix(raw: string): {
  base64Data: string;
  detectedMime: string | null;
} {
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (match) {
    return {
      detectedMime: match[1].trim(),
      base64Data: match[2].trim(),
    };
  }
  return { detectedMime: null, base64Data: trimmed };
}

function resolveTemplateForSubmission(
  templates: SubjectiveTemplateDefault[],
  sub: NlsatPartBSubmission
): SubjectiveTemplateDefault {
  const pool =
    templates.length > 0 ? templates : DEFAULT_NLSAT_PART_B_TEMPLATES;
  if (sub.templateId) {
    const byId = pool.find((t) => t.id === sub.templateId);
    if (byId) return byId;
  }
  if (sub.partKey) {
    const byKey = pool.find((t) => t.part_key === sub.partKey);
    if (byKey) return byKey;
  }
  const isEssay =
    (sub.partKey || "").toLowerCase().includes("essay") ||
    (sub.title || "").toLowerCase().includes("essay") ||
    (sub.prompt || "").toLowerCase().includes("essay");
  if (isEssay) {
    return (
      pool.find((t) => t.part_key.includes("essay")) ||
      DEFAULT_NLSAT_PART_B_TEMPLATES[1]
    );
  }
  return pool[0];
}

function scaleCriteriaToMaxMarks(
  rubric: SubjectiveRubricCriterion[],
  targetMaxMarks: number
): SubjectiveRubricCriterion[] {
  const safeRubric =
    rubric.length > 0 ? rubric : DEFAULT_NLSAT_PART_B_TEMPLATES[0].rubric;
  const rawSum = safeRubric.reduce(
    (acc, c) => acc + Math.max(0.5, Number(c.max_marks) || 1),
    0
  );
  if (Math.abs(rawSum - targetMaxMarks) < 0.01 || rawSum <= 0) {
    return safeRubric;
  }
  const factor = targetMaxMarks / rawSum;
  let running = 0;
  return safeRubric.map((c, idx) => {
    if (idx === safeRubric.length - 1) {
      return {
        ...c,
        max_marks: cleanNum(Math.max(0.5, targetMaxMarks - running), 2),
      };
    }
    const scaled = cleanNum(Math.max(0.5, c.max_marks * factor), 2);
    running += scaled;
    return { ...c, max_marks: scaled };
  });
}

function buildDeterministicModelStructure(
  template: SubjectiveTemplateDefault,
  prompt: string
): string {
  const isEssay =
    template.part_key.includes("essay") || Boolean(template.word_limit && template.word_limit >= 350);
  if (isEssay) {
    return [
      `### Model Essay Structure (~${template.word_limit || 500} words)`,
      `1. **Introduction & Thesis (~75 words):** Frame the core tension raised by *"${prompt.slice(0, 110)}..."* and state a clear, nuanced position.`,
      `2. **Pillar 1 — Structural Principle (~120 words):** Establish the primary institutional, constitutional, or ethical argument with concrete reasoning.`,
      `3. **Pillar 2 — Practical Trade-offs (~120 words):** Analyze empirical consequences, incentives, and boundary limits.`,
      `4. **Counterargument & Rebuttal (~110 words):** Present the strongest opposing view charitably, then show why a qualified synthesis prevails.`,
      `5. **Conclusion (~75 words):** Re-anchor your thesis without repeating earlier phrasing verbatim.`,
    ].join("\n\n");
  }

  return [
    `### Model IRAC Structure (Zero Prior Legal Knowledge)`,
    `- **Issue:** State the precise dispute or validity question posed by the prompt in 1-2 sentences.`,
    `- **Rule (Strictly from Prompt):** Quote or paraphrase the governing principle, elements, and any explicit exceptions stated in the stimulus—do NOT import external statutes.`,
    `- **Application:** Test each required element systematically against the given facts, explaining why each condition is satisfied or defeated.`,
    `- **Exceptions & Counterarguments:** Address the strongest opposing reading or proviso before stating a decisive Conclusion.`,
  ].join("\n\n");
}

function gradePartBDeterministic(params: {
  userAnswerText: string;
  prompt: string;
  template: SubjectiveTemplateDefault;
  criteria: SubjectiveRubricCriterion[];
}): {
  criteria_scores: NlsatPartBItemResult["criteria_scores"];
  model_structure: string;
} {
  const { userAnswerText, prompt, template, criteria } = params;
  const trimmed = userAnswerText.trim();
  const model_structure = buildDeterministicModelStructure(template, prompt);

  if (!trimmed) {
    return {
      model_structure,
      criteria_scores: criteria.map((c) => ({
        key: c.key,
        label: c.label,
        score: 0,
        max_marks: c.max_marks,
        feedback: "No response submitted.",
      })),
    };
  }

  const lower = trimmed.toLowerCase();
  const words = lower.split(/\s+/).filter(Boolean);
  const targetWords = template.word_limit || (template.part_key.includes("essay") ? 500 : 160);
  const lengthRatio = Math.min(1, words.length / Math.max(40, targetWords * 0.7));

  const promptKeywords = Array.from(
    new Set(
      prompt
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 5)
    )
  ).slice(0, 14);
  const kwMatches = promptKeywords.filter((kw) => lower.includes(kw)).length;
  const promptOverlap =
    promptKeywords.length > 0
      ? Math.min(1, kwMatches / Math.min(6, promptKeywords.length))
      : 0.5;

  const pickSignalRegex = (key: string): RegExp => {
    const k = key.toLowerCase();
    if (k.includes("issue")) return /\b(?:issue|whether|question|dispute|liability|validity)\b/i;
    if (k.includes("rule")) return /\b(?:principle|rule|requires|provided|unless|except|element)\b/i;
    if (k.includes("application") || k.includes("fact")) {
      return /\b(?:here|facts|therefore|applying|because|since|thus|shows)\b/i;
    }
    if (k.includes("counter") || k.includes("exception")) {
      return /\b(?:however|exception|although|counter|even if|defense|proviso|critics|opponents|nevertheless)\b/i;
    }
    if (k.includes("thesis")) return /\b(?:argue|thesis|position|central|contend|ultimately)\b/i;
    if (k.includes("structure")) return /\b(?:first|second|moreover|furthermore|for example|evidence)\b/i;
    if (k.includes("precision") || k.includes("word")) {
      return /\b(?:conclusion|synthesis|in sum|balance|consequently)\b/i;
    }
    return /\b(?:because|therefore|however)\b/i;
  };

  const criteria_scores = criteria.map((c) => {
    const regex = pickSignalRegex(c.key);
    const hasCue = regex.test(trimmed);
    const ratio = Math.min(
      0.92,
      Math.max(
        0.25,
        0.35 * lengthRatio + 0.35 * promptOverlap + (hasCue ? 0.25 : 0.05)
      )
    );
    const rawScore = c.max_marks * ratio;
    const quarterRounded = Math.round(rawScore * 4) / 4;
    const score = cleanNum(Math.min(c.max_marks, Math.max(0, quarterRounded)), 2);

    return {
      key: c.key,
      label: c.label,
      score,
      max_marks: c.max_marks,
      feedback: hasCue
        ? `Addresses "${c.label}" (${words.length} words analyzed; compare against the Model Structure for tighter precision).`
        : `Include explicit structural signposting for "${c.label}" (${c.description}).`,
    };
  });

  return { criteria_scores, model_structure };
}

/**
 * Grades NLSAT Part B subjective submissions (typed text and/or handwritten photo uploads via OCR)
 * against the user's editable IRAC / Essay rubric templates, returning side-by-side Model Structure comparisons.
 */
export async function gradeNlsatPartB(input: {
  templates: SubjectiveTemplateDefault[];
  submissions: NlsatPartBSubmission[];
  subjectTitle?: string;
  examName?: string;
}): Promise<NlsatPartBItemResult[]> {
  const results: NlsatPartBItemResult[] = [];
  const hasKey = await hasConfiguredApiKey();

  for (const sub of input.submissions) {
    const template = resolveTemplateForSubmission(input.templates, sub);
    const maxMarks =
      typeof sub.maxMarks === "number" &&
      Number.isFinite(sub.maxMarks) &&
      sub.maxMarks > 0
        ? sub.maxMarks
        : template.marks_per_question || 12;
    const criteria = scaleCriteriaToMaxMarks(template.rubric, maxMarks);

    let ocrSourceUsed = false;
    let ocrText = "";
    const typedText = (sub.typedText || "").trim();

    if (sub.imageBase64 && sub.imageBase64.trim().length > 0) {
      ocrSourceUsed = true;
      const { base64Data, detectedMime } = stripDataUriPrefix(sub.imageBase64);
      const mimeType =
        (sub.imageMimeType || detectedMime || "image/jpeg").trim();

      if (hasKey && base64Data) {
        try {
          ocrText = (
            await aiProvider.ocrImageToMarkdown({
              base64Data,
              mimeType,
              purpose: "exam_answer",
              subjectTitle: input.examName || input.subjectTitle || template.title,
              domain: "legal",
            })
          ).trim();
        } catch {
          ocrText = "";
        }
      }

      if (!ocrText) {
        ocrText =
          "[Handwritten answer photo attached — AI OCR unavailable offline.]";
      }
    }

    const userAnswerText =
      typedText && ocrText
        ? `${typedText}\n\n---\n**Handwritten Photo OCR Transcript:**\n${ocrText}`
        : ocrText || typedText;

    let criteriaScores: NlsatPartBItemResult["criteria_scores"] | null = null;
    let modelStructure = "";

    if (hasKey && userAnswerText.trim().length > 0) {
      try {
        const systemInstruction = [
          `You are a strict NLSAT-LLB Part B examiner grading "${template.title}" (${sub.title || template.part_key}).`,
          template.no_prior_legal_knowledge
            ? `CRITICAL RULE: NO prior legal knowledge is required or expected. NEVER deduct marks for omitting outside case citations or statute numbers; grade strictly on how well the student applied the principle given in the prompt.`
            : "",
          template.word_limit
            ? `Target Word Limit: ~${template.word_limit} words.`
            : "",
          `Rubric Criteria (total ${maxMarks} marks):\n${criteria
            .map((c) => `- key="${c.key}" (${c.label}, max ${c.max_marks}): ${c.description}`)
            .join("\n")}`,
          `Also provide a clear Markdown "model_structure" outline showing the ideal high-scoring answer structure for side-by-side comparison ("Your Answer vs. Model Structure").`,
        ]
          .filter(Boolean)
          .join("\n\n");

        const raw = await completeStructuredJson({
          systemInstruction,
          prompt: JSON.stringify({
            prompt: sub.prompt,
            user_answer_text: userAnswerText,
            max_marks: maxMarks,
            criteria: criteria.map((c) => ({
              key: c.key,
              label: c.label,
              max_marks: c.max_marks,
            })),
          }),
          jsonDescription: `{ "model_structure": "string (Markdown)", "criteria_scores": [{ "key": "string", "score": number, "feedback": "string" }] }`,
          temperature: 0.15,
        });

        const parsed = parseJsonSafe<{
          model_structure?: string;
          criteria_scores?: Array<{
            key?: string;
            score?: number;
            feedback?: string;
          }>;
        }>(raw);

        if (parsed && Array.isArray(parsed.criteria_scores)) {
          const scoreByKey = new Map(
            parsed.criteria_scores.map((cs) => [String(cs.key || ""), cs])
          );
          criteriaScores = criteria.map((c, idx) => {
            const matched =
              scoreByKey.get(c.key) || parsed.criteria_scores![idx];
            const rawScore = Number(matched?.score);
            const safeScore = Number.isFinite(rawScore)
              ? cleanNum(Math.min(c.max_marks, Math.max(0, rawScore)), 2)
              : 0;
            return {
              key: c.key,
              label: c.label,
              score: safeScore,
              max_marks: c.max_marks,
              feedback:
                String(matched?.feedback || "").trim() ||
                `Evaluated against "${c.label}".`,
            };
          });
          modelStructure = (parsed.model_structure || "").trim();
        }
      } catch {
        criteriaScores = null;
      }
    }

    if (!criteriaScores) {
      const det = gradePartBDeterministic({
        userAnswerText,
        prompt: sub.prompt,
        template,
        criteria,
      });
      criteriaScores = det.criteria_scores;
      if (!modelStructure) modelStructure = det.model_structure;
    }

    if (!modelStructure) {
      modelStructure = buildDeterministicModelStructure(template, sub.prompt);
    }

    const awardedMarks = cleanNum(
      Math.min(
        maxMarks,
        criteriaScores.reduce((acc, c) => acc + c.score, 0)
      ),
      2
    );

    results.push({
      question_id: sub.questionId,
      title: sub.title || template.title,
      part_key: sub.partKey || template.part_key,
      prompt: sub.prompt,
      user_answer_text: userAnswerText,
      ocr_source_used: ocrSourceUsed,
      model_structure: modelStructure,
      awarded_marks: awardedMarks,
      max_marks: maxMarks,
      user_override_marks: null,
      criteria_scores: criteriaScores,
    });
  }

  return results;
}

// ---------------- SHARED SELF-CONTAINED FSRS & DB ANCHOR HELPERS ----------------

const fsrsScheduler = fsrs({
  request_retention: 0.9,
  maximum_interval: 365,
  enable_fuzz: false,
  enable_short_term: true,
});

export function mapAttemptToFsrsGrade(
  isCorrect: boolean,
  confidenceLevel?: ConfidenceLevel | null
): Grade {
  if (!isCorrect) return Rating.Again;
  if (confidenceLevel === "low") return Rating.Hard;
  if (confidenceLevel === "high") return Rating.Easy;
  return Rating.Good;
}

interface FsrsDbRow {
  node_id: string;
  state: FSRSNodeState;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  last_review_at: string | null;
  next_review_at: string | null;
  evidence_count: number;
}

function rowToFsrsCard(row: FsrsDbRow | undefined, now: Date): Card {
  if (!row || row.reps <= 0) {
    return createEmptyCard(now);
  }
  const stateMap: Record<FSRSNodeState, State> = {
    untested: State.New,
    shaky: State.Learning,
    exam_ready: State.Review,
    review_due: State.Review,
  };
  return {
    due: row.next_review_at ? new Date(row.next_review_at) : now,
    stability: Math.max(0.1, Number(row.stability) || 0.1),
    difficulty: Math.min(10, Math.max(1, Number(row.difficulty) || 5)),
    elapsed_days: Math.max(0, Number(row.elapsed_days) || 0),
    scheduled_days: Math.max(0, Number(row.scheduled_days) || 0),
    learning_steps: 0,
    reps: Math.max(0, Number(row.reps) || 0),
    lapses: Math.max(0, Number(row.lapses) || 0),
    state: stateMap[row.state] ?? State.Learning,
    last_review: row.last_review_at ? new Date(row.last_review_at) : undefined,
  };
}

/**
 * Atomically updates `node_mastery_fsrs` using `ts-fsrs`.
 * Checks node existence first to avoid FK issues if invoked on non-persisted test objects.
 */
export async function updateNodeMasteryWithFsrs(input: {
  nodeId: string;
  isCorrect: boolean;
  confidenceLevel?: ConfidenceLevel | null;
  forceExamReady?: boolean;
  forceShaky?: boolean;
  db?: DbClient;
}): Promise<FSRSRecord | null> {
  const db = input.db ?? (await getDbClient());
  const nodeExists = await db.queryOne(
    "SELECT 1 FROM learning_nodes WHERE id = ?",
    [input.nodeId]
  );
  if (!nodeExists) return null;

  const existing =
    (await db.queryOne<FsrsDbRow>(
      "SELECT * FROM node_mastery_fsrs WHERE node_id = ?",
      [input.nodeId]
    )) ?? undefined;

  const now = new Date();
  const nowStr = now.toISOString();
  const card = rowToFsrsCard(existing, now);
  const grade = input.forceExamReady
    ? Rating.Easy
    : mapAttemptToFsrsGrade(input.isCorrect, input.confidenceLevel);
  const scheduled = fsrsScheduler.next(card, now, grade);
  const nextCard = scheduled.card;

  let nextState: FSRSNodeState;
  if (input.forceExamReady) {
    nextState = "exam_ready";
  } else if (input.forceShaky) {
    nextState = "shaky";
  } else if (!input.isCorrect || input.confidenceLevel === "low") {
    nextState = "shaky";
  } else {
    nextState = "exam_ready";
  }

  let stability = cleanNum(nextCard.stability, 4);
  let scheduledDays = cleanNum(nextCard.scheduled_days, 2);
  let nextReviewAt = nextCard.due.toISOString();

  if (nextState === "exam_ready" && input.forceExamReady && stability < 7) {
    stability = 7;
    scheduledDays = Math.max(7, scheduledDays);
    nextReviewAt = new Date(
      now.getTime() + scheduledDays * 86_400_000
    ).toISOString();
  }

  const difficulty = cleanNum(nextCard.difficulty, 4);
  const elapsedDays = cleanNum(nextCard.elapsed_days, 2);
  const reps = Math.max(1, Number(nextCard.reps) || (existing?.reps ?? 0) + 1);
  const lapses = Number(nextCard.lapses) || existing?.lapses || 0;
  const evidenceCount = (existing?.evidence_count ?? 0) + 1;

  await db.execute(
    `INSERT INTO node_mastery_fsrs (
       node_id, state, stability, difficulty, elapsed_days, scheduled_days,
       reps, lapses, last_review_at, next_review_at, evidence_count
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(node_id) DO UPDATE SET
       state = excluded.state,
       stability = excluded.stability,
       difficulty = excluded.difficulty,
       elapsed_days = excluded.elapsed_days,
       scheduled_days = excluded.scheduled_days,
       reps = excluded.reps,
       lapses = excluded.lapses,
       last_review_at = excluded.last_review_at,
       next_review_at = excluded.next_review_at,
       evidence_count = excluded.evidence_count`,
    [
      input.nodeId,
      nextState,
      stability,
      difficulty,
      elapsedDays,
      scheduledDays,
      reps,
      lapses,
      nowStr,
      nextReviewAt,
      evidenceCount,
    ]
  );

  return {
    node_id: input.nodeId,
    state: nextState,
    stability,
    difficulty,
    elapsed_days: elapsedDays,
    scheduled_days: scheduledDays,
    reps,
    lapses,
    last_review_at: nowStr,
    next_review_at: nextReviewAt,
    evidence_count: evidenceCount,
  };
}

export interface RawExamProfileRow {
  id: string;
  slug: string;
  name: string;
  conducting_body: string;
  cycle_year: number;
  exam_date: string | null;
  application_deadline: string | null;
  is_recurring: number;
  status: "draft" | "verified";
  config_json: string;
  created_at: string;
  updated_at: string;
}

export function hydrateExamProfileRow(row: RawExamProfileRow): {
  profile: ExamProfile;
  config: ExamConfig;
} {
  let parsed: Partial<ExamConfig> = {};
  try {
    parsed = JSON.parse(row.config_json || "{}") as Partial<ExamConfig>;
  } catch {
    parsed = {};
  }

  const config: ExamConfig = {
    delivery_mode: parsed.delivery_mode || "offline_pen_paper",
    duration_minutes: Number(parsed.duration_minutes) || 150,
    total_marks: Number(parsed.total_marks) || 150,
    correct_marks:
      typeof parsed.correct_marks === "number" ? parsed.correct_marks : 1,
    wrong_penalty:
      typeof parsed.wrong_penalty === "number" ? parsed.wrong_penalty : 0.25,
    unanswered_penalty:
      typeof parsed.unanswered_penalty === "number"
        ? parsed.unanswered_penalty
        : 0.25,
    shortlist_ratio: parsed.shortlist_ratio,
    no_prior_domain_knowledge_required:
      parsed.no_prior_domain_knowledge_required ?? true,
    rolling_ca_window_months: parsed.rolling_ca_window_months ?? 18,
    daily_target_minutes: parsed.daily_target_minutes ?? 90,
    daily_target_nodes: parsed.daily_target_nodes ?? 3,
    sections: Array.isArray(parsed.sections) ? parsed.sections : [],
    subjective_templates:
      Array.isArray(parsed.subjective_templates) &&
      parsed.subjective_templates.length > 0
        ? parsed.subjective_templates
        : DEFAULT_NLSAT_PART_B_TEMPLATES,
    field_provenance: parsed.field_provenance,
  };

  return {
    profile: {
      id: row.id,
      slug: row.slug,
      name: row.name,
      conducting_body: row.conducting_body,
      cycle_year: row.cycle_year,
      exam_date: row.exam_date,
      application_deadline: row.application_deadline,
      is_recurring: Boolean(row.is_recurring),
      status: row.status,
      config_json: row.config_json,
      config,
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
    config,
  };
}

export async function resolveExamProfileFromDb(
  examProfileId?: string | null
): Promise<{
  profile: ExamProfile;
  config: ExamConfig;
} | null> {
  const db = await getDbClient();
  let row: RawExamProfileRow | undefined;
  if (examProfileId && examProfileId.trim()) {
    row =
      (await db.queryOne<RawExamProfileRow>(
        "SELECT * FROM exam_profiles WHERE id = ? OR slug = ? LIMIT 1",
        [examProfileId.trim(), examProfileId.trim()]
      )) ?? undefined;
  } else {
    row =
      (await db.queryOne<RawExamProfileRow>(
        `SELECT * FROM exam_profiles
         ORDER BY CASE WHEN status = 'verified' THEN 0 ELSE 1 END, updated_at DESC
         LIMIT 1`
      )) ?? undefined;
  }

  if (!row) return null;
  return hydrateExamProfileRow(row);
}

/**
 * Guarantees valid `subjects`, `sources`, `chunks`, and `goal_tracks` anchor IDs
 * so inserts into `evaluations`, `evaluation_questions`, and `exam_mock_attempts`
 * always satisfy `FOREIGN KEY` constraints even before user material ingestion.
 */
export async function ensureExamFkAnchors(input: {
  examProfile: ExamProfile;
  preferredNodeIds?: string[];
  db?: DbClient;
}): Promise<{ subjectId: string; chunkId: string; trackId: string }> {
  const db = input.db ?? (await getDbClient());
  const ts = nowIso();
  const profileId = input.examProfile.id;

  let subjectId = "";
  let chunkId = "";

  if (input.preferredNodeIds && input.preferredNodeIds.length > 0) {
    const ph = input.preferredNodeIds.map(() => "?").join(",");
    const linked = await db.queryOne<{ chunk_id: string; subject_id: string }>(
      `SELECT c.id AS chunk_id, c.subject_id
       FROM node_chunk_links ncl
       JOIN chunks c ON c.id = ncl.chunk_id
       WHERE ncl.node_id IN (${ph})
       ORDER BY ncl.relevance_score DESC
       LIMIT 1`,
      input.preferredNodeIds
    );
    if (linked) {
      chunkId = linked.chunk_id;
      subjectId = linked.subject_id;
    }
  }

  if (!subjectId || !chunkId) {
    const anchorSubjectId = `exam-subj-${profileId}`;
    const anchorSourceId = `exam-src-${profileId}`;
    const anchorChunkId = `exam-chunk-${profileId}`;

    const existingSubj = await db.queryOne<{ id: string }>(
      "SELECT id FROM subjects WHERE id = ?",
      [anchorSubjectId]
    );

    if (!existingSubj) {
      await db.execute(
        `INSERT OR IGNORE INTO subjects (
           id, user_id, title, objective, domain_category, subject_mode,
           created_at, updated_at
         ) VALUES (?, NULL, ?, ?, 'legal', 'standard', ?, ?)`,
        [
          anchorSubjectId,
          `${input.examProfile.name} — Exam Bank`,
          `Diagnostic & mock assessments for ${input.examProfile.name}`,
          ts,
          ts,
        ]
      );
    }

    const existingSrc = await db.queryOne<{ id: string }>(
      "SELECT id FROM sources WHERE id = ?",
      [anchorSourceId]
    );
    if (!existingSrc) {
      await db.execute(
        `INSERT OR IGNORE INTO sources (
           id, subject_id, title, source_type, original_ref, raw_text, created_at
         ) VALUES (?, ?, ?, 'manual', 'exam-blueprint', ?, ?)`,
        [
          anchorSourceId,
          anchorSubjectId,
          `${input.examProfile.name} Blueprint Bank`,
          `Competency bank for ${input.examProfile.name}`,
          ts,
        ]
      );
    }

    const existingChunk = await db.queryOne<{ id: string }>(
      "SELECT id FROM chunks WHERE id = ?",
      [anchorChunkId]
    );
    if (!existingChunk) {
      await db.execute(
        `INSERT OR IGNORE INTO chunks (
           id, subject_id, source_id, chapter_title, topic_title,
           order_index, content_markdown, raw_text, status, scroll_progress
         ) VALUES (?, ?, ?, ?, 'Exam Question Bank', 0, ?, ?, 'verified', 1)`,
        [
          anchorChunkId,
          anchorSubjectId,
          anchorSourceId,
          input.examProfile.name,
          `Objective & subjective item anchor for ${input.examProfile.name}.`,
          `Objective & subjective item anchor for ${input.examProfile.name}.`,
        ]
      );
    }

    subjectId = anchorSubjectId;
    chunkId = anchorChunkId;
  }

  // Ensure goal_tracks anchor row for exam_mock_attempts.track_id FK
  const existingTrack = await db.queryOne<{ id: string }>(
    "SELECT id FROM goal_tracks WHERE id = ?",
    [profileId]
  );
  const trackId = profileId;

  if (!existingTrack) {
    await db.execute(
      `INSERT OR IGNORE INTO goal_tracks (
         id, user_id, track_type, title, objective_statement,
         target_date, daily_minutes, config_json, status, created_at, updated_at
       ) VALUES (?, ?, 'exam', ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [
        trackId,
        LOCAL_GUEST_USER_ID,
        input.examProfile.name,
        `Exam Intelligence track for ${input.examProfile.name}`,
        input.examProfile.exam_date,
        input.examProfile.config?.daily_target_minutes ?? 90,
        input.examProfile.config_json || "{}",
        ts,
        ts,
      ]
    );
  }

  return { subjectId, chunkId, trackId };
}

export function buildNewId(): string {
  return newId();
}
