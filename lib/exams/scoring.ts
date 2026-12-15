import type {
  ExamSection,
  ExamStage,
  GateRules,
  PartialCreditRule,
  QuestionModality,
  ScaleTransform,
  ScoringRules,
} from "@/types/study-studio-v6";

export type AdaptiveDifficulty = "easier" | "standard" | "harder";

export type QuestionOutcome = "correct" | "partial" | "wrong" | "blank";

export interface ExamQuestionSpec {
  id: string;
  sectionId?: string;
  modality: QuestionModality;
  promptMarkdown: string;
  /** Optional options list for MCQ / listening MCQ / case items */
  options?: string[];
  /** Correct single answer string (for mcq_single or listening/text fallback) */
  correctAnswer?: string;
  /** Correct options set (for mcq_multi_partial or multi-answer listening) */
  correctOptions?: string[];
  /** Expected numeric answer (for numerical_tolerance) */
  expectedNumber?: number;
  /** Optional per-question numerical tolerance override */
  numericalTolerance?: number;
  /** Expected row -> col(s) mapping (for matrix_match) */
  matrixPairs?: Record<string, string | string[]>;
  /** Matrix rows/columns labels for UI rendering */
  matrixRows?: string[];
  matrixCols?: string[];
  /** Passage/case markdown stimulus (for passage_case_set) */
  passageMarkdown?: string;
  /** Child items inside a passage_case_set */
  subQuestions?: ExamQuestionSpec[];
  /** Audio script / transcript cue (for listening_audio) */
  audioTranscript?: string;
  /** Replay limit for listening_audio */
  maxReplays?: number;
  /** Optional expected keywords / ideal answer for deterministic rubric fallback */
  idealAnswerMarkdown?: string;
  expectedKeywords?: string[];
  /** Optional per-question ScoringRules override */
  scoringRulesOverride?: Partial<ScoringRules>;
  /** Source chunk / CA entry provenance */
  chunkId?: string | null;
  citation?: string | null;
  bloomLevel?: string;
  difficulty?: "easy" | "medium" | "hard";
}

export interface QuestionResponseInput {
  questionId: string;
  /** Selected option for mcq_single, or text for written/listening/speaking */
  answerText?: string;
  /** Selected options for mcq_multi_partial */
  selectedOptions?: string[];
  /** Numeric input for numerical_tolerance */
  numericalValue?: number | string | null;
  /** Row -> selected column(s) mapping for matrix_match */
  matrixSelections?: Record<string, string | string[]>;
  /** Child responses keyed by child questionId for passage_case_set */
  subResponses?: Record<string, QuestionResponseInput>;
  /** Pre-graded rubric score in [0, 1] for written/listening/speaking/viva */
  rubricScore?: number | null;
  /** Handwritten answer image path or spoken transcript */
  uploadedImagePath?: string | null;
  audioTranscript?: string | null;
  /** Optional explicit blank flag */
  isBlank?: boolean;
  /** Optional feedback / ideal answer attached by AI or rubric grader */
  feedbackMarkdown?: string;
}

export interface QuestionGradeResult {
  questionId: string;
  modality: QuestionModality;
  outcome: QuestionOutcome;
  /** Earned marks (can be negative when wrong_penalty or blank_penalty applies) */
  marks: number;
  /** Maximum positive marks possible for this question */
  maxMarks: number;
  /** Normalized positive credit in [0, 1] (0 for wrong or blank) */
  creditFraction: number;
  feedbackMarkdown?: string;
  subResults?: QuestionGradeResult[];
}

export interface ExamSectionSpec {
  id: string;
  title: string;
  scoringRules: ScoringRules;
  isOptional?: boolean;
  isExempt?: boolean;
  /** Optional carried-forward raw score if section is exempt from sitting */
  carriedRawScore?: number | null;
  /** Optional carried-forward max score if section is exempt from sitting */
  carriedMaxScore?: number | null;
  marksWeight?: number | null;
}

export interface SectionScoreResult {
  sectionId: string;
  title: string;
  isExempt: boolean;
  exemptStatusPreserved: boolean;
  newlyEarnedExemption: boolean;
  nextIsExempt: boolean;
  isQualifyingOnly: boolean;
  countsTowardMerit: boolean;
  sectionalCutoff: number | null;
  passedSectionalCutoff: boolean;
  rawScore: number;
  maxScore: number;
  percentage: number;
  scaledScore: number;
  scaleTransform: ScaleTransform;
  correctCount: number;
  partialCount: number;
  wrongCount: number;
  blankCount: number;
  questionCount: number;
  adaptiveRoute: AdaptiveDifficulty | null;
  questionResults: QuestionGradeResult[];
}

export interface StageScoreInput {
  stageId?: string;
  stageTitle?: string;
  gateRules: GateRules;
  sections: {
    section: ExamSectionSpec;
    questions: ExamQuestionSpec[];
    responses: Record<string, QuestionResponseInput>;
    /** Optional cohort scores for percentile/stanine & shortlist_ratio */
    cohortScores?: number[];
  }[];
  /** Optional stage-level scale transform (defaults to 'composite' or first merit section transform) */
  stageScaleTransform?: ScaleTransform;
  stageScaleMin?: number | null;
  stageScaleMax?: number | null;
  /** Optional cohort scores at stage level for percentile/stanine & shortlist_ratio */
  cohortScores?: number[];
  /** Optional explicit candidate percentile (0..100) for shortlist_ratio evaluation */
  candidatePercentile?: number | null;
}

export type ErrorCauseTag =
  | "conceptual_gap"
  | "misread_rule"
  | "time_pressure"
  | "silly_slip"
  | "left_blank";

export const VALID_ERROR_CAUSE_TAGS = new Set<ErrorCauseTag>([
  "conceptual_gap",
  "misread_rule",
  "time_pressure",
  "silly_slip",
  "left_blank",
]);

export interface MockErrorLogEntry {
  questionId: string;
  sectionId: string;
  sectionTitle: string;
  promptExcerpt: string;
  outcome: QuestionOutcome;
  cause: ErrorCauseTag;
  note: string;
  chunkId?: string | null;
  subjectId?: string | null;
  loggedAt: string;
}

export interface BlankStrategySectionInsight {
  sectionId: string;
  sectionTitle: string;
  correctMarks: number;
  wrongPenalty: number;
  blankPenalty: number;
  isGuessStrictlyDominant: boolean;
  expectedGuessDeltaVsBlank: number;
  recommendNeverLeaveBlank: boolean;
}

export interface BlankStrategyReport {
  hasAnyBlankPenaltyTrap: boolean;
  sections: BlankStrategySectionInsight[];
}

export interface StageScoreResult {
  stageId: string | null;
  stageTitle: string;
  rawScore: number;
  maxScore: number;
  allSectionsRawScore: number;
  allSectionsMaxScore: number;
  meritScore: number;
  meritMaxScore: number;
  percentage: number;
  scaledScore: number;
  scaleTransform: ScaleTransform;
  qualified: boolean;
  qualifyingReasons: string[];
  countsTowardMerit: boolean;
  shortlistRequiredPercentile: number | null;
  shortlistEvaluated: boolean;
  shortlistPassed: boolean;
  adaptiveRoute: AdaptiveDifficulty | null;
  exemptedSectionIds: string[];
  newlyExemptedSectionIds: string[];
  sectionResults: SectionScoreResult[];
  sectionTimeSec?: Record<string, number>;
  timeSplitTargetsMin?: Record<string, number>;
  errorLogs?: MockErrorLogEntry[];
}

export interface ScaleTransformInput {
  rawScore: number;
  maxScore: number;
  scaleTransform: ScaleTransform;
  scaleMin?: number | null;
  scaleMax?: number | null;
  cohortScores?: number[];
  sectionContributions?: {
    rawScore: number;
    maxScore: number;
    weight?: number | null;
  }[];
}

const DEFAULT_SCORING_RULES: ScoringRules = {
  correct_marks: 1,
  wrong_penalty: 0,
  blank_penalty: 0,
  partial_credit_rule: "all_or_nothing",
  numerical_tolerance: 0,
  is_qualifying_only: false,
  sectional_cutoff: null,
  exemption_threshold: null,
  scale_transform: "raw",
  scale_min: null,
  scale_max: null,
  adaptive_routing: null,
};

function cleanZero(value: number): number {
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function normalizeToken(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function parseMaybeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function parseScoringRules(
  raw: string | Partial<ScoringRules> | null | undefined
): ScoringRules {
  const obj =
    typeof raw === "string"
      ? parseMaybeJson<Partial<ScoringRules>>(raw, {})
      : (raw ?? {});

  const correctMarks =
    typeof obj.correct_marks === "number" && Number.isFinite(obj.correct_marks)
      ? Math.max(0, obj.correct_marks)
      : DEFAULT_SCORING_RULES.correct_marks;
  const wrongPenalty =
    typeof obj.wrong_penalty === "number" && Number.isFinite(obj.wrong_penalty)
      ? Math.max(0, obj.wrong_penalty)
      : DEFAULT_SCORING_RULES.wrong_penalty;
  const blankPenalty =
    typeof obj.blank_penalty === "number" && Number.isFinite(obj.blank_penalty)
      ? Math.max(0, obj.blank_penalty)
      : DEFAULT_SCORING_RULES.blank_penalty;

  const partialRule: PartialCreditRule =
    obj.partial_credit_rule === "exact" ||
    obj.partial_credit_rule === "subset_no_wrong" ||
    obj.partial_credit_rule === "proportional" ||
    obj.partial_credit_rule === "all_or_nothing"
      ? obj.partial_credit_rule
      : "all_or_nothing";

  const scaleTransform: ScaleTransform =
    obj.scale_transform === "scaled_band" ||
    obj.scale_transform === "composite" ||
    obj.scale_transform === "percentile" ||
    obj.scale_transform === "stanine" ||
    obj.scale_transform === "raw"
      ? obj.scale_transform
      : "raw";

  const adaptive =
    obj.adaptive_routing &&
    typeof obj.adaptive_routing === "object" &&
    typeof obj.adaptive_routing.upper_threshold_fraction === "number" &&
    typeof obj.adaptive_routing.lower_threshold_fraction === "number"
      ? {
          upper_threshold_fraction:
            obj.adaptive_routing.upper_threshold_fraction > 1 &&
            obj.adaptive_routing.upper_threshold_fraction <= 100
              ? obj.adaptive_routing.upper_threshold_fraction / 100
              : clamp01(obj.adaptive_routing.upper_threshold_fraction),
          lower_threshold_fraction:
            obj.adaptive_routing.lower_threshold_fraction > 1 &&
            obj.adaptive_routing.lower_threshold_fraction <= 100
              ? obj.adaptive_routing.lower_threshold_fraction / 100
              : clamp01(obj.adaptive_routing.lower_threshold_fraction),
        }
      : null;

  return {
    correct_marks: correctMarks,
    wrong_penalty: wrongPenalty,
    blank_penalty: blankPenalty,
    partial_credit_rule: partialRule,
    numerical_tolerance:
      typeof obj.numerical_tolerance === "number" &&
      Number.isFinite(obj.numerical_tolerance)
        ? Math.max(0, obj.numerical_tolerance)
        : 0,
    is_qualifying_only: Boolean(obj.is_qualifying_only),
    sectional_cutoff:
      typeof obj.sectional_cutoff === "number" &&
      Number.isFinite(obj.sectional_cutoff)
        ? obj.sectional_cutoff
        : null,
    exemption_threshold:
      typeof obj.exemption_threshold === "number" &&
      Number.isFinite(obj.exemption_threshold)
        ? obj.exemption_threshold
        : null,
    scale_transform: scaleTransform,
    scale_min:
      typeof obj.scale_min === "number" && Number.isFinite(obj.scale_min)
        ? obj.scale_min
        : null,
    scale_max:
      typeof obj.scale_max === "number" && Number.isFinite(obj.scale_max)
        ? obj.scale_max
        : null,
    adaptive_routing: adaptive,
  };
}

export function parseGateRules(
  raw: string | Partial<GateRules> | null | undefined
): GateRules {
  const obj =
    typeof raw === "string"
      ? parseMaybeJson<Partial<GateRules>>(raw, {})
      : (raw ?? {});

  return {
    qualifying_min_percent:
      typeof obj.qualifying_min_percent === "number" &&
      Number.isFinite(obj.qualifying_min_percent)
        ? obj.qualifying_min_percent
        : null,
    shortlist_ratio:
      typeof obj.shortlist_ratio === "number" &&
      Number.isFinite(obj.shortlist_ratio) &&
      obj.shortlist_ratio > 0
        ? obj.shortlist_ratio
        : null,
    counts_toward_merit: obj.counts_toward_merit !== false,
    exemption_threshold:
      typeof obj.exemption_threshold === "number" &&
      Number.isFinite(obj.exemption_threshold)
        ? obj.exemption_threshold
        : null,
  };
}

export function sectionSpecFromRecord(section: ExamSection): ExamSectionSpec {
  return {
    id: section.id,
    title: section.title,
    scoringRules: parseScoringRules(section.scoring_rules_json),
    isOptional: Boolean(section.is_optional),
    isExempt: Boolean(section.is_exempt),
    marksWeight: section.marks_weight ?? null,
  };
}

export function estimateDeterministicRubricScore(
  question: ExamQuestionSpec,
  response: QuestionResponseInput
): number {
  const text = (
    response.audioTranscript ||
    response.answerText ||
    ""
  ).trim();
  if (!text) {
    return response.uploadedImagePath ? 0.55 : 0;
  }

  const normalized = normalizeToken(text);
  const words = normalized.split(/\s+/).filter(Boolean);
  const keywords = (question.expectedKeywords || [])
    .map(normalizeToken)
    .filter(Boolean);

  if (keywords.length > 0) {
    let matched = 0;
    for (const kw of keywords) {
      if (normalized.includes(kw)) matched += 1;
    }
    const kwRatio = matched / keywords.length;
    const lengthBonus = clamp01(words.length / 25) * 0.25;
    return clamp01(round2(kwRatio * 0.75 + lengthBonus));
  }

  if (question.idealAnswerMarkdown) {
    const refTokens = Array.from(
      new Set(
        normalizeToken(question.idealAnswerMarkdown)
          .split(/[^\p{L}\p{N}]+/u)
          .filter((t) => t.length >= 4)
      )
    );
    if (refTokens.length > 0) {
      let hits = 0;
      for (const tok of refTokens) {
        if (normalized.includes(tok)) hits += 1;
      }
      const overlap = hits / Math.min(refTokens.length, 12);
      const lengthFactor = clamp01(words.length / 20) * 0.25;
      return clamp01(round2(Math.min(1, overlap * 0.75 + lengthFactor)));
    }
  }

  // Fallback length-and-structure rubric when no reference keywords exist
  const base = clamp01(words.length / 30);
  const hasDetail = /[,;:.]/.test(text) ? 0.1 : 0;
  return clamp01(round2(Math.max(0.2, Math.min(0.85, base * 0.75 + hasDetail))));
}

function mergeRules(
  base: ScoringRules,
  override?: Partial<ScoringRules>
): ScoringRules {
  if (!override) return base;
  return parseScoringRules({ ...base, ...override });
}

function makeBlankResult(
  question: ExamQuestionSpec,
  rules: ScoringRules
): QuestionGradeResult {
  return {
    questionId: question.id,
    modality: question.modality,
    outcome: "blank",
    marks: cleanZero(-rules.blank_penalty),
    maxMarks: cleanZero(rules.correct_marks),
    creditFraction: 0,
  };
}

function resolveMultiSelectList(response: QuestionResponseInput): string[] {
  if (Array.isArray(response.selectedOptions)) {
    return response.selectedOptions
      .map((s) => String(s).trim())
      .filter(Boolean);
  }
  const raw = (response.answerText || "").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    const parsed = parseMaybeJson<unknown[]>(raw, []);
    if (Array.isArray(parsed)) {
      return parsed.map((s) => String(s).trim()).filter(Boolean);
    }
  }
  return raw
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function gradeMcqSingle(
  question: ExamQuestionSpec,
  response: QuestionResponseInput,
  rules: ScoringRules
): QuestionGradeResult {
  const rawAnswer = (
    response.answerText ??
    response.selectedOptions?.[0] ??
    ""
  ).trim();
  if (response.isBlank || !rawAnswer) {
    return makeBlankResult(question, rules);
  }

  const expected = normalizeToken(
    question.correctAnswer ?? question.correctOptions?.[0] ?? ""
  );
  const actual = normalizeToken(rawAnswer);

  // Also allow matching option letter ("A", "B") or index if options list is supplied
  let isCorrect = Boolean(expected) && actual === expected;
  if (!isCorrect && Array.isArray(question.options) && expected) {
    const expectedIdx = question.options.findIndex(
      (opt) => normalizeToken(opt) === expected
    );
    const actualIdx = question.options.findIndex(
      (opt) => normalizeToken(opt) === actual
    );
    if (expectedIdx >= 0 && actualIdx === expectedIdx) {
      isCorrect = true;
    } else if (expectedIdx >= 0) {
      const letter = String.fromCharCode(97 + expectedIdx);
      if (actual === letter || actual === String(expectedIdx + 1)) {
        isCorrect = true;
      }
    }
  }

  return {
    questionId: question.id,
    modality: question.modality,
    outcome: isCorrect ? "correct" : "wrong",
    marks: cleanZero(isCorrect ? rules.correct_marks : -rules.wrong_penalty),
    maxMarks: cleanZero(rules.correct_marks),
    creditFraction: isCorrect ? 1 : 0,
    feedbackMarkdown: response.feedbackMarkdown,
  };
}

function gradeMcqMultiPartial(
  question: ExamQuestionSpec,
  response: QuestionResponseInput,
  rules: ScoringRules
): QuestionGradeResult {
  const selectedRaw = resolveMultiSelectList(response);
  if (response.isBlank || selectedRaw.length === 0) {
    return makeBlankResult(question, rules);
  }

  const expectedRaw =
    question.correctOptions && question.correctOptions.length > 0
      ? question.correctOptions
      : question.correctAnswer
        ? [question.correctAnswer]
        : [];

  const expectedSet = new Set(expectedRaw.map(normalizeToken).filter(Boolean));
  const selectedSet = new Set(selectedRaw.map(normalizeToken).filter(Boolean));

  if (expectedSet.size === 0 || selectedSet.size === 0) {
    return makeBlankResult(question, rules);
  }

  let correctChosen = 0;
  let wrongChosen = 0;
  for (const item of selectedSet) {
    if (expectedSet.has(item)) correctChosen += 1;
    else wrongChosen += 1;
  }

  const isExact = correctChosen === expectedSet.size && wrongChosen === 0;
  const partialRule = rules.partial_credit_rule || "all_or_nothing";

  if (isExact) {
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "correct",
      marks: cleanZero(rules.correct_marks),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: 1,
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  if (partialRule === "all_or_nothing" || partialRule === "exact") {
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "wrong",
      marks: cleanZero(-rules.wrong_penalty),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: 0,
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  if (partialRule === "subset_no_wrong") {
    if (wrongChosen > 0 || correctChosen === 0) {
      return {
        questionId: question.id,
        modality: question.modality,
        outcome: "wrong",
        marks: cleanZero(-rules.wrong_penalty),
        maxMarks: cleanZero(rules.correct_marks),
        creditFraction: 0,
        feedbackMarkdown: response.feedbackMarkdown,
      };
    }
    const frac = clamp01(correctChosen / expectedSet.size);
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "partial",
      marks: cleanZero(frac * rules.correct_marks),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: cleanZero(frac),
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  // "proportional": net correct minus wrong proportion when positive; otherwise wrong_penalty
  const netCorrect = correctChosen - wrongChosen;
  if (netCorrect > 0) {
    const frac = clamp01(netCorrect / expectedSet.size);
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "partial",
      marks: cleanZero(frac * rules.correct_marks),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: cleanZero(frac),
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  return {
    questionId: question.id,
    modality: question.modality,
    outcome: "wrong",
    marks: cleanZero(-rules.wrong_penalty),
    maxMarks: cleanZero(rules.correct_marks),
    creditFraction: 0,
    feedbackMarkdown: response.feedbackMarkdown,
  };
}

function gradeNumericalTolerance(
  question: ExamQuestionSpec,
  response: QuestionResponseInput,
  rules: ScoringRules
): QuestionGradeResult {
  const rawVal =
    response.numericalValue !== undefined && response.numericalValue !== null
      ? String(response.numericalValue).trim()
      : (response.answerText || "").trim();

  if (response.isBlank || rawVal === "") {
    return makeBlankResult(question, rules);
  }

  const actualNum = Number(rawVal);
  const expectedNum =
    typeof question.expectedNumber === "number" &&
    Number.isFinite(question.expectedNumber)
      ? question.expectedNumber
      : Number(question.correctAnswer);

  if (!Number.isFinite(actualNum) || !Number.isFinite(expectedNum)) {
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "wrong",
      marks: cleanZero(-rules.wrong_penalty),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: 0,
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  const tolerance =
    typeof question.numericalTolerance === "number" &&
    Number.isFinite(question.numericalTolerance)
      ? Math.max(0, question.numericalTolerance)
      : Math.max(0, rules.numerical_tolerance ?? 0);

  const isCorrect = Math.abs(actualNum - expectedNum) <= tolerance + 1e-12;

  return {
    questionId: question.id,
    modality: question.modality,
    outcome: isCorrect ? "correct" : "wrong",
    marks: cleanZero(isCorrect ? rules.correct_marks : -rules.wrong_penalty),
    maxMarks: cleanZero(rules.correct_marks),
    creditFraction: isCorrect ? 1 : 0,
    feedbackMarkdown: response.feedbackMarkdown,
  };
}

function normalizeMatrixCell(val: string | string[] | undefined): string[] {
  if (val === undefined || val === null) return [];
  const arr = Array.isArray(val) ? val : [val];
  return Array.from(
    new Set(arr.map((v) => normalizeToken(String(v))).filter(Boolean))
  ).sort();
}

function gradeMatrixMatch(
  question: ExamQuestionSpec,
  response: QuestionResponseInput,
  rules: ScoringRules
): QuestionGradeResult {
  const expectedMap = question.matrixPairs || {};
  const rowKeys = Object.keys(expectedMap);
  if (rowKeys.length === 0) {
    return makeBlankResult(question, rules);
  }

  let selectedMap: Record<string, string | string[]> | undefined =
    response.matrixSelections;
  if (!selectedMap && response.answerText?.trim().startsWith("{")) {
    selectedMap = parseMaybeJson<Record<string, string | string[]>>(
      response.answerText,
      {}
    );
  }

  if (response.isBlank || !selectedMap) {
    return makeBlankResult(question, rules);
  }

  let correctRows = 0;
  let wrongRows = 0;
  let blankRows = 0;

  for (const rowKey of rowKeys) {
    const expTokens = normalizeMatrixCell(expectedMap[rowKey]);
    const actTokens = normalizeMatrixCell(selectedMap[rowKey]);

    if (actTokens.length === 0) {
      blankRows += 1;
      continue;
    }

    const matches =
      expTokens.length === actTokens.length &&
      expTokens.every((tok, idx) => tok === actTokens[idx]);
    if (matches) {
      correctRows += 1;
    } else {
      wrongRows += 1;
    }
  }

  const totalRows = rowKeys.length;
  if (blankRows === totalRows) {
    return makeBlankResult(question, rules);
  }

  if (correctRows === totalRows && wrongRows === 0) {
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "correct",
      marks: cleanZero(rules.correct_marks),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: 1,
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  // If partial_credit_rule was explicitly set to all_or_nothing/exact, require all rows
  // NOTE: matrix_match defaults to row-pair partial credit unless explicit all_or_nothing or exact
  // Wait: parseScoringRules defaults partial_credit_rule to "all_or_nothing" if omitted in JSON,
  // so check whether caller explicitly chose all_or_nothing/exact vs matrix row-pair partial credit!
  const explicitRule =
    question.scoringRulesOverride?.partial_credit_rule ??
    rules.partial_credit_rule;

  if (explicitRule === "exact") {
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "wrong",
      marks: cleanZero(-rules.wrong_penalty),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: 0,
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  if (explicitRule === "subset_no_wrong") {
    if (wrongRows > 0 || correctRows === 0) {
      return {
        questionId: question.id,
        modality: question.modality,
        outcome: "wrong",
        marks: cleanZero(-rules.wrong_penalty),
        maxMarks: cleanZero(rules.correct_marks),
        creditFraction: 0,
        feedbackMarkdown: response.feedbackMarkdown,
      };
    }
    const frac = clamp01(correctRows / totalRows);
    const marks =
      (correctRows * rules.correct_marks - blankRows * rules.blank_penalty) /
      totalRows;
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "partial",
      marks: cleanZero(marks),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: cleanZero(frac),
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  // Row-pair partial credit (proportional / default for matrix_match):
  // Each row carries 1/N of correct_marks, wrong_penalty, and blank_penalty.
  const marks =
    (correctRows * rules.correct_marks -
      wrongRows * rules.wrong_penalty -
      blankRows * rules.blank_penalty) /
    totalRows;
  const frac = clamp01(correctRows / totalRows);
  const outcome: QuestionOutcome =
    correctRows > 0 ? "partial" : wrongRows > 0 ? "wrong" : "blank";

  return {
    questionId: question.id,
    modality: question.modality,
    outcome,
    marks: cleanZero(marks),
    maxMarks: cleanZero(rules.correct_marks),
    creditFraction: cleanZero(frac),
    feedbackMarkdown: response.feedbackMarkdown,
  };
}

function gradeRubricModality(
  question: ExamQuestionSpec,
  response: QuestionResponseInput,
  rules: ScoringRules
): QuestionGradeResult {
  const hasContent = Boolean(
    (response.answerText && response.answerText.trim().length > 0) ||
      (response.audioTranscript && response.audioTranscript.trim().length > 0) ||
      response.uploadedImagePath ||
      (response.selectedOptions && response.selectedOptions.length > 0)
  );
  const hasExplicitRubric =
    typeof response.rubricScore === "number" &&
    Number.isFinite(response.rubricScore);

  if (response.isBlank || (!hasContent && !hasExplicitRubric)) {
    return makeBlankResult(question, rules);
  }

  const rubric = hasExplicitRubric
    ? clamp01(response.rubricScore!)
    : estimateDeterministicRubricScore(question, response);

  if (rubric >= 0.999) {
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "correct",
      marks: cleanZero(rules.correct_marks),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: 1,
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  if (rubric <= 0) {
    return {
      questionId: question.id,
      modality: question.modality,
      outcome: "wrong",
      marks: cleanZero(-rules.wrong_penalty),
      maxMarks: cleanZero(rules.correct_marks),
      creditFraction: 0,
      feedbackMarkdown: response.feedbackMarkdown,
    };
  }

  return {
    questionId: question.id,
    modality: question.modality,
    outcome: "partial",
    marks: cleanZero(rubric * rules.correct_marks),
    maxMarks: cleanZero(rules.correct_marks),
    creditFraction: cleanZero(rubric),
    feedbackMarkdown: response.feedbackMarkdown,
  };
}

function gradePassageCaseSet(
  question: ExamQuestionSpec,
  response: QuestionResponseInput,
  rules: ScoringRules
): QuestionGradeResult {
  const children = question.subQuestions || [];
  if (children.length === 0) {
    return gradeRubricModality(question, response, rules);
  }

  const subResponses = response.subResponses || {};
  const subResults = children.map((child) => {
    const childResp = subResponses[child.id] ?? { questionId: child.id };
    return gradeQuestion(child, childResp, rules);
  });

  const marks = subResults.reduce((acc, r) => acc + r.marks, 0);
  const maxMarks = subResults.reduce((acc, r) => acc + r.maxMarks, 0);
  const creditSum = subResults.reduce((acc, r) => acc + r.creditFraction, 0);

  const allBlank = subResults.every((r) => r.outcome === "blank");
  const allCorrect = subResults.every((r) => r.outcome === "correct");
  const anyPositive = subResults.some(
    (r) => r.outcome === "correct" || r.outcome === "partial"
  );

  const outcome: QuestionOutcome = allBlank
    ? "blank"
    : allCorrect
      ? "correct"
      : anyPositive
        ? "partial"
        : "wrong";

  return {
    questionId: question.id,
    modality: "passage_case_set",
    outcome,
    marks: cleanZero(marks),
    maxMarks: cleanZero(maxMarks),
    creditFraction: cleanZero(children.length > 0 ? creditSum / children.length : 0),
    feedbackMarkdown: response.feedbackMarkdown,
    subResults,
  };
}

/**
 * Grade a single question deterministically and algebraically from ScoringRules.
 */
export function gradeQuestion(
  question: ExamQuestionSpec,
  response: QuestionResponseInput | undefined,
  baseRules: ScoringRules
): QuestionGradeResult {
  const rules = mergeRules(baseRules, question.scoringRulesOverride);
  const resp: QuestionResponseInput = response ?? { questionId: question.id };

  switch (question.modality) {
    case "mcq_single":
      return gradeMcqSingle(question, resp, rules);
    case "mcq_multi_partial":
      return gradeMcqMultiPartial(question, resp, rules);
    case "numerical_tolerance":
      return gradeNumericalTolerance(question, resp, rules);
    case "matrix_match":
      return gradeMatrixMatch(question, resp, rules);
    case "passage_case_set":
      return gradePassageCaseSet(question, resp, rules);
    case "listening_audio": {
      if (
        typeof resp.rubricScore === "number" &&
        Number.isFinite(resp.rubricScore)
      ) {
        return gradeRubricModality(question, resp, rules);
      }
      if (question.correctOptions && question.correctOptions.length > 1) {
        return gradeMcqMultiPartial(question, resp, rules);
      }
      if (
        typeof question.expectedNumber === "number" &&
        Number.isFinite(question.expectedNumber)
      ) {
        return gradeNumericalTolerance(question, resp, rules);
      }
      if (question.correctAnswer || (question.options && question.options.length > 0)) {
        return gradeMcqSingle(question, resp, rules);
      }
      return gradeRubricModality(question, resp, rules);
    }
    case "written_short":
    case "written_essay":
    case "speaking_recorded":
    case "oral_interview_viva":
      return gradeRubricModality(question, resp, rules);
  }
}

/**
 * Route next adaptive module difficulty from Module 1 accuracy fraction in [0, 1].
 */
export function computeAdaptiveRoute(
  accuracyFraction: number,
  adaptiveRouting: ScoringRules["adaptive_routing"]
): AdaptiveDifficulty | null {
  if (!adaptiveRouting) return null;
  const acc = clamp01(accuracyFraction);
  const upper =
    adaptiveRouting.upper_threshold_fraction > 1 &&
    adaptiveRouting.upper_threshold_fraction <= 100
      ? adaptiveRouting.upper_threshold_fraction / 100
      : clamp01(adaptiveRouting.upper_threshold_fraction);
  const lower =
    adaptiveRouting.lower_threshold_fraction > 1 &&
    adaptiveRouting.lower_threshold_fraction <= 100
      ? adaptiveRouting.lower_threshold_fraction / 100
      : clamp01(adaptiveRouting.lower_threshold_fraction);

  if (acc >= upper) return "harder";
  if (acc < lower) return "easier";
  return "standard";
}

function normalCdfPercent(z: number): number {
  // Abramowitz & Stegun 7.1.26 erf approximation
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
      t +
      0.254829592) *
      t) *
      Math.exp(-x * x);
  const cdf = 0.5 * (1 + sign * y);
  return clamp(cdf * 100, 0, 100);
}

function computePercentile(
  rawScore: number,
  maxScore: number,
  cohortScores?: number[]
): number {
  if (Array.isArray(cohortScores) && cohortScores.length > 0) {
    const valid = cohortScores.filter((s) => Number.isFinite(s));
    if (valid.length > 0) {
      let below = 0;
      let equal = 0;
      for (const s of valid) {
        if (s < rawScore) below += 1;
        else if (s === rawScore) equal += 1;
      }
      return round2(clamp(((below + 0.5 * equal) / valid.length) * 100, 0, 100));
    }
  }
  const f = clamp01(maxScore > 0 ? Math.max(0, rawScore) / maxScore : 0);
  return round2(normalCdfPercent((f - 0.55) / 0.18));
}

function percentileToStanine(percentile: number): number {
  if (percentile < 4) return 1;
  if (percentile < 11) return 2;
  if (percentile < 23) return 3;
  if (percentile < 40) return 4;
  if (percentile < 60) return 5;
  if (percentile < 77) return 6;
  if (percentile < 89) return 7;
  if (percentile < 96) return 8;
  return 9;
}

/**
 * Transform raw score into target scale (`raw | scaled_band | composite | percentile | stanine`).
 */
export function transformScore(input: ScaleTransformInput): number {
  const {
    rawScore,
    maxScore,
    scaleTransform,
    scaleMin,
    scaleMax,
    cohortScores,
    sectionContributions,
  } = input;

  const accuracyRatio = clamp01(
    maxScore > 0 ? Math.max(0, rawScore) / maxScore : 0
  );

  switch (scaleTransform) {
    case "raw":
      return round2(rawScore);

    case "scaled_band": {
      const lo =
        typeof scaleMin === "number" && Number.isFinite(scaleMin) ? scaleMin : 0;
      const hi =
        typeof scaleMax === "number" && Number.isFinite(scaleMax) ? scaleMax : 9;
      const minBound = Math.min(lo, hi);
      const maxBound = Math.max(lo, hi);
      return round2(minBound + accuracyRatio * (maxBound - minBound));
    }

    case "composite": {
      let ratio = accuracyRatio;
      if (Array.isArray(sectionContributions) && sectionContributions.length > 0) {
        let weightedSum = 0;
        let weightTotal = 0;
        for (const sec of sectionContributions) {
          const secRatio = clamp01(
            sec.maxScore > 0 ? Math.max(0, sec.rawScore) / sec.maxScore : 0
          );
          const w =
            typeof sec.weight === "number" &&
            Number.isFinite(sec.weight) &&
            sec.weight > 0
              ? sec.weight
              : sec.maxScore > 0
                ? sec.maxScore
                : 1;
          weightedSum += secRatio * w;
          weightTotal += w;
        }
        if (weightTotal > 0) {
          ratio = clamp01(weightedSum / weightTotal);
        }
      }
      const lo =
        typeof scaleMin === "number" && Number.isFinite(scaleMin) ? scaleMin : 0;
      const hi =
        typeof scaleMax === "number" && Number.isFinite(scaleMax)
          ? scaleMax
          : 100;
      const minBound = Math.min(lo, hi);
      const maxBound = Math.max(lo, hi);
      return round2(minBound + ratio * (maxBound - minBound));
    }

    case "percentile": {
      const p = computePercentile(rawScore, maxScore, cohortScores);
      const lo =
        typeof scaleMin === "number" && Number.isFinite(scaleMin) ? scaleMin : 0;
      const hi =
        typeof scaleMax === "number" && Number.isFinite(scaleMax)
          ? scaleMax
          : 100;
      return round2(clamp(p, Math.min(lo, hi), Math.max(lo, hi)));
    }

    case "stanine": {
      const p = computePercentile(rawScore, maxScore, cohortScores);
      const st = percentileToStanine(p);
      const lo =
        typeof scaleMin === "number" && Number.isFinite(scaleMin) ? scaleMin : 1;
      const hi =
        typeof scaleMax === "number" && Number.isFinite(scaleMax) ? scaleMax : 9;
      return Math.round(clamp(st, Math.min(lo, hi), Math.max(lo, hi)));
    }
  }
}

function tallyOutcomes(
  results: QuestionGradeResult[]
): {
  correctCount: number;
  partialCount: number;
  wrongCount: number;
  blankCount: number;
  itemCount: number;
  creditSum: number;
} {
  let correctCount = 0;
  let partialCount = 0;
  let wrongCount = 0;
  let blankCount = 0;
  let itemCount = 0;
  let creditSum = 0;

  for (const r of results) {
    if (r.subResults && r.subResults.length > 0) {
      const sub = tallyOutcomes(r.subResults);
      correctCount += sub.correctCount;
      partialCount += sub.partialCount;
      wrongCount += sub.wrongCount;
      blankCount += sub.blankCount;
      itemCount += sub.itemCount;
      creditSum += sub.creditSum;
      continue;
    }

    itemCount += 1;
    creditSum += r.creditFraction;
    if (r.outcome === "correct") correctCount += 1;
    else if (r.outcome === "partial") partialCount += 1;
    else if (r.outcome === "wrong") wrongCount += 1;
    else blankCount += 1;
  }

  return {
    correctCount,
    partialCount,
    wrongCount,
    blankCount,
    itemCount,
    creditSum,
  };
}

/**
 * Score a single exam section including exemption carry-forward, cutoffs, and adaptive routing.
 */
export function scoreSection(input: {
  section: ExamSectionSpec;
  questions: ExamQuestionSpec[];
  responses: Record<string, QuestionResponseInput>;
  cohortScores?: number[];
}): SectionScoreResult {
  const { section, questions, responses, cohortScores } = input;
  const rules = parseScoringRules(section.scoringRules);
  const scaleTransform: ScaleTransform = rules.scale_transform || "raw";
  const isQualifyingOnly = Boolean(rules.is_qualifying_only);
  const sectionalCutoff = rules.sectional_cutoff ?? null;

  // Paper Exemption Carry-Forward: skip sitting & preserve exempted status
  if (section.isExempt) {
    const hasCarried =
      typeof section.carriedRawScore === "number" &&
      Number.isFinite(section.carriedRawScore);
    const theoreticalMax = questions.reduce((sum, q) => {
      if (q.modality === "passage_case_set" && q.subQuestions?.length) {
        return sum + q.subQuestions.length * rules.correct_marks;
      }
      return sum + rules.correct_marks;
    }, 0);
    const rawScore = hasCarried ? cleanZero(section.carriedRawScore!) : 0;
    const maxScore = hasCarried
      ? cleanZero(
          typeof section.carriedMaxScore === "number" &&
            Number.isFinite(section.carriedMaxScore)
            ? section.carriedMaxScore
            : theoreticalMax || 100
        )
      : 0;
    const percentage =
      maxScore > 0 ? round2((rawScore / maxScore) * 100) : 100;
    const scaledScore = hasCarried
      ? transformScore({
          rawScore,
          maxScore,
          scaleTransform,
          scaleMin: rules.scale_min,
          scaleMax: rules.scale_max,
          cohortScores,
        })
      : 0;

    return {
      sectionId: section.id,
      title: section.title,
      isExempt: true,
      exemptStatusPreserved: true,
      newlyEarnedExemption: false,
      nextIsExempt: true,
      isQualifyingOnly,
      countsTowardMerit: !isQualifyingOnly && hasCarried,
      sectionalCutoff,
      passedSectionalCutoff: true,
      rawScore,
      maxScore,
      percentage,
      scaledScore,
      scaleTransform,
      correctCount: 0,
      partialCount: 0,
      wrongCount: 0,
      blankCount: 0,
      questionCount: questions.length,
      adaptiveRoute: null,
      questionResults: [],
    };
  }

  const questionResults = questions.map((q) =>
    gradeQuestion(q, responses[q.id], rules)
  );

  const rawScore = round2(
    questionResults.reduce((acc, r) => acc + r.marks, 0)
  );
  const maxScore = round2(
    questionResults.reduce((acc, r) => acc + r.maxMarks, 0)
  );
  const percentage =
    maxScore > 0 ? round2(clamp((rawScore / maxScore) * 100, -100, 100)) : 0;

  const counts = tallyOutcomes(questionResults);
  const accuracyFraction =
    counts.itemCount > 0 ? clamp01(counts.creditSum / counts.itemCount) : 0;

  const passedSectionalCutoff =
    sectionalCutoff === null ? true : rawScore >= sectionalCutoff;

  const newlyEarnedExemption =
    rules.exemption_threshold !== null &&
    rules.exemption_threshold !== undefined &&
    percentage >= rules.exemption_threshold;

  const scaledScore = transformScore({
    rawScore,
    maxScore,
    scaleTransform,
    scaleMin: rules.scale_min,
    scaleMax: rules.scale_max,
    cohortScores,
  });

  const adaptiveRoute = computeAdaptiveRoute(
    accuracyFraction,
    rules.adaptive_routing
  );

  return {
    sectionId: section.id,
    title: section.title,
    isExempt: false,
    exemptStatusPreserved: false,
    newlyEarnedExemption,
    nextIsExempt: newlyEarnedExemption,
    isQualifyingOnly,
    countsTowardMerit: !isQualifyingOnly,
    sectionalCutoff,
    passedSectionalCutoff,
    rawScore,
    maxScore,
    percentage,
    scaledScore,
    scaleTransform,
    correctCount: counts.correctCount,
    partialCount: counts.partialCount,
    wrongCount: counts.wrongCount,
    blankCount: counts.blankCount,
    questionCount: counts.itemCount,
    adaptiveRoute,
    questionResults,
  };
}

/**
 * Score an entire exam stage across all sections, enforcing GateRules, cutoffs,
 * exemptions, merit flags, adaptive routing, and stage-level scale transform.
 */
export function scoreStage(input: StageScoreInput): StageScoreResult {
  const gateRules = parseGateRules(input.gateRules);
  const sectionResults = input.sections.map((entry) =>
    scoreSection({
      section: entry.section,
      questions: entry.questions,
      responses: entry.responses,
      cohortScores: entry.cohortScores,
    })
  );

  const satSections = sectionResults.filter((s) => !s.isExempt);
  const meritSections = sectionResults.filter((s) => s.countsTowardMerit);

  const allSectionsRawScore = round2(
    satSections.reduce((sum, s) => sum + s.rawScore, 0)
  );
  const allSectionsMaxScore = round2(
    satSections.reduce((sum, s) => sum + s.maxScore, 0)
  );

  // Merit sections exclude qualifying-only papers; if all sat sections are qualifying-only,
  // rawScore/maxScore still reflect the sat sections for stage gate evaluation while meritScore=0.
  const evalSections = meritSections.length > 0 ? meritSections : satSections;
  const rawScore = round2(evalSections.reduce((sum, s) => sum + s.rawScore, 0));
  const maxScore = round2(evalSections.reduce((sum, s) => sum + s.maxScore, 0));

  const stageCountsTowardMerit =
    gateRules.counts_toward_merit !== false && meritSections.length > 0;
  const meritScore = stageCountsTowardMerit
    ? round2(meritSections.reduce((sum, s) => sum + s.rawScore, 0))
    : 0;
  const meritMaxScore = stageCountsTowardMerit
    ? round2(meritSections.reduce((sum, s) => sum + s.maxScore, 0))
    : 0;

  const allExempt =
    sectionResults.length > 0 && sectionResults.every((s) => s.isExempt);
  const percentage = allExempt
    ? 100
    : maxScore > 0
      ? round2(clamp((rawScore / maxScore) * 100, -100, 100))
      : 0;

  const firstMeritTransform =
    meritSections[0]?.scaleTransform ??
    sectionResults[0]?.scaleTransform ??
    "raw";
  const stageTransform: ScaleTransform =
    input.stageScaleTransform ??
    (sectionResults.length > 1 && firstMeritTransform === "raw"
      ? "composite"
      : firstMeritTransform);

  const scaleMin =
    input.stageScaleMin !== undefined
      ? input.stageScaleMin
      : input.sections[0]?.section.scoringRules.scale_min;
  const scaleMax =
    input.stageScaleMax !== undefined
      ? input.stageScaleMax
      : input.sections[0]?.section.scoringRules.scale_max;

  const sectionSpecById = new Map<string, ExamSectionSpec>(
    input.sections.map((entry) => [entry.section.id, entry.section])
  );

  const scaledScore = transformScore({
    rawScore,
    maxScore,
    scaleTransform: stageTransform,
    scaleMin,
    scaleMax,
    cohortScores: input.cohortScores,
    sectionContributions: evalSections.map((s) => ({
      rawScore: s.rawScore,
      maxScore: s.maxScore,
      weight: sectionSpecById.get(s.sectionId)?.marksWeight ?? null,
    })),
  });

  // Evaluate progression gates
  const qualifyingReasons: string[] = [];
  let qualified = true;

  for (const s of sectionResults) {
    if (!s.passedSectionalCutoff) {
      qualified = false;
      qualifyingReasons.push(
        `Section "${s.title}" scored ${s.rawScore}, below sectional cutoff ${s.sectionalCutoff}.`
      );
    }
  }

  if (
    gateRules.qualifying_min_percent !== null &&
    gateRules.qualifying_min_percent !== undefined
  ) {
    if (percentage < gateRules.qualifying_min_percent) {
      qualified = false;
      qualifyingReasons.push(
        `Stage percentage ${percentage}% is below qualifying minimum ${gateRules.qualifying_min_percent}%.`
      );
    }
  }

  // Stage-level exemption threshold check (if configured on GateRules)
  const stageNewlyExemptedIds: string[] = [];
  if (
    gateRules.exemption_threshold !== null &&
    gateRules.exemption_threshold !== undefined
  ) {
    for (const s of satSections) {
      if (s.percentage >= gateRules.exemption_threshold) {
        stageNewlyExemptedIds.push(s.sectionId);
      }
    }
  }

  const newlyExemptedSectionIds = Array.from(
    new Set([
      ...sectionResults
        .filter((s) => s.newlyEarnedExemption)
        .map((s) => s.sectionId),
      ...stageNewlyExemptedIds,
    ])
  );
  const exemptedSectionIds = Array.from(
    new Set([
      ...sectionResults.filter((s) => s.isExempt).map((s) => s.sectionId),
      ...newlyExemptedSectionIds,
    ])
  );

  // Shortlist ratio evaluation
  let shortlistRequiredPercentile: number | null = null;
  let shortlistEvaluated = false;
  let shortlistPassed = true;

  if (gateRules.shortlist_ratio && gateRules.shortlist_ratio > 0) {
    const topFraction =
      gateRules.shortlist_ratio <= 1
        ? gateRules.shortlist_ratio
        : 1 / gateRules.shortlist_ratio;
    shortlistRequiredPercentile = round2((1 - clamp01(topFraction)) * 100);

    const hasExplicitCandidatePct =
      typeof input.candidatePercentile === "number" &&
      Number.isFinite(input.candidatePercentile);
    const hasCohort =
      Array.isArray(input.cohortScores) && input.cohortScores.length > 0;

    if (hasExplicitCandidatePct || hasCohort) {
      shortlistEvaluated = true;
      const actualPercentile = hasExplicitCandidatePct
        ? clamp(input.candidatePercentile!, 0, 100)
        : computePercentile(rawScore, maxScore, input.cohortScores);
      shortlistPassed = actualPercentile >= shortlistRequiredPercentile;
      if (!shortlistPassed) {
        qualified = false;
        qualifyingReasons.push(
          `Percentile ${actualPercentile} is below shortlist threshold ${shortlistRequiredPercentile} (ratio ${gateRules.shortlist_ratio}).`
        );
      }
    }
  }

  if (qualified && qualifyingReasons.length === 0) {
    qualifyingReasons.push("All stage gates and sectional cutoffs satisfied.");
  }

  const adaptiveRoute =
    sectionResults.find((s) => s.adaptiveRoute !== null)?.adaptiveRoute ?? null;

  return {
    stageId: input.stageId ?? null,
    stageTitle: input.stageTitle ?? "Exam Stage",
    rawScore,
    maxScore,
    allSectionsRawScore,
    allSectionsMaxScore,
    meritScore,
    meritMaxScore,
    percentage,
    scaledScore,
    scaleTransform: stageTransform,
    qualified,
    qualifyingReasons,
    countsTowardMerit: stageCountsTowardMerit,
    shortlistRequiredPercentile,
    shortlistEvaluated,
    shortlistPassed,
    adaptiveRoute,
    exemptedSectionIds,
    newlyExemptedSectionIds,
    sectionResults,
  };
}

/**
 * Convenience helper to derive an ExamStage score directly from DB ExamStage/ExamSection records.
 */
export function scoreExamStageRecords(params: {
  stage: ExamStage;
  sections: ExamSection[];
  questionsBySectionId: Record<string, ExamQuestionSpec[]>;
  responsesBySectionId: Record<string, Record<string, QuestionResponseInput>>;
  cohortScores?: number[];
  candidatePercentile?: number | null;
}): StageScoreResult {
  const orderedSections = [...params.sections].sort(
    (a, b) => a.order_index - b.order_index
  );
  return scoreStage({
    stageId: params.stage.id,
    stageTitle: params.stage.title,
    gateRules: parseGateRules(params.stage.gate_rules_json),
    sections: orderedSections.map((sec) => ({
      section: sectionSpecFromRecord(sec),
      questions: params.questionsBySectionId[sec.id] || [],
      responses: params.responsesBySectionId[sec.id] || {},
    })),
    cohortScores: params.cohortScores,
    candidatePercentile: params.candidatePercentile,
  });
}

/**
 * Computes whether leaving blanks incurs a mathematical penalty disadvantage vs guessing.
 */
export function analyzeBlankVsWrongStrategy(
  sections: Array<{
    id: string;
    title: string;
    scoringRules: Partial<ScoringRules> | ScoringRules;
  }>,
  optionCount = 4
): BlankStrategyReport {
  const n = Math.max(2, Math.round(optionCount));
  const insights: BlankStrategySectionInsight[] = sections.map((sec) => {
    const correctMarks =
      typeof sec.scoringRules.correct_marks === "number" &&
      Number.isFinite(sec.scoringRules.correct_marks)
        ? sec.scoringRules.correct_marks
        : 1;
    const wrongPenalty =
      typeof sec.scoringRules.wrong_penalty === "number" &&
      Number.isFinite(sec.scoringRules.wrong_penalty)
        ? Math.max(0, sec.scoringRules.wrong_penalty)
        : 0;
    const blankPenalty =
      typeof sec.scoringRules.blank_penalty === "number" &&
      Number.isFinite(sec.scoringRules.blank_penalty)
        ? Math.max(0, sec.scoringRules.blank_penalty)
        : 0;

    const isGuessStrictlyDominant =
      blankPenalty > 0 && blankPenalty >= wrongPenalty;
    const guessEv =
      correctMarks / n + ((n - 1) / n) * -wrongPenalty;
    const blankEv = -blankPenalty;
    const expectedGuessDeltaVsBlank = round2(guessEv - blankEv);
    const recommendNeverLeaveBlank =
      isGuessStrictlyDominant ||
      (blankPenalty > 0 && expectedGuessDeltaVsBlank >= 0.05);

    return {
      sectionId: sec.id,
      sectionTitle: sec.title,
      correctMarks,
      wrongPenalty,
      blankPenalty,
      isGuessStrictlyDominant,
      expectedGuessDeltaVsBlank,
      recommendNeverLeaveBlank,
    };
  });

  return {
    hasAnyBlankPenaltyTrap: insights.some((s) => s.recommendNeverLeaveBlank),
    sections: insights,
  };
}

/**
 * Validates and normalizes post-mock error log entries for safe persistence.
 */
export function normalizeErrorLogs(
  raw: unknown,
  fallbackTimestamp = new Date().toISOString()
): MockErrorLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const validOutcomes = new Set<QuestionOutcome>([
    "correct",
    "partial",
    "wrong",
    "blank",
  ]);
  const out: MockErrorLogEntry[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const questionId =
      typeof obj.questionId === "string" ? obj.questionId.trim() : "";
    const sectionId =
      typeof obj.sectionId === "string" ? obj.sectionId.trim() : "";
    if (!questionId || !sectionId) continue;

    const dedupeKey = `${sectionId}:${questionId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const rawCause =
      typeof obj.cause === "string" ? (obj.cause as ErrorCauseTag) : "conceptual_gap";
    const cause: ErrorCauseTag = VALID_ERROR_CAUSE_TAGS.has(rawCause)
      ? rawCause
      : "conceptual_gap";

    const rawOutcome =
      typeof obj.outcome === "string" ? (obj.outcome as QuestionOutcome) : "wrong";
    const outcome: QuestionOutcome = validOutcomes.has(rawOutcome)
      ? rawOutcome
      : "wrong";

    out.push({
      questionId,
      sectionId,
      sectionTitle:
        typeof obj.sectionTitle === "string" && obj.sectionTitle.trim()
          ? obj.sectionTitle.trim().slice(0, 120)
          : "Section",
      promptExcerpt:
        typeof obj.promptExcerpt === "string"
          ? obj.promptExcerpt.trim().slice(0, 220)
          : "",
      outcome,
      cause,
      note:
        typeof obj.note === "string" ? obj.note.trim().slice(0, 500) : "",
      chunkId:
        typeof obj.chunkId === "string" && obj.chunkId.trim()
          ? obj.chunkId.trim()
          : null,
      subjectId:
        typeof obj.subjectId === "string" && obj.subjectId.trim()
          ? obj.subjectId.trim()
          : null,
      loggedAt:
        typeof obj.loggedAt === "string" && obj.loggedAt.trim()
          ? obj.loggedAt.trim()
          : fallbackTimestamp,
    });
  }

  return out.slice(0, 100);
}
