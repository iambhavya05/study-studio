import { getDbClient, type DbClient } from "@/lib/db/client";
import { newId, nowIso } from "@/lib/db";
import type {
  AttemptConfidenceTier,
  ConfidenceAccuracyMatrix,
  PaperCraftTelemetry,
  QuestionOriginBadge,
} from "@/types/study-studio-v6-7";

export class PaperCraftError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "PAPER_CRAFT_ERROR") {
    super(message);
    this.name = "PaperCraftError";
    this.status = status;
    this.code = code;
  }
}

export interface PaperCraftStageScoring {
  correctMarks?: number;
  wrongPenalty?: number;
  blankPenalty?: number;
}

export interface PaperCraftResponseInput {
  isCorrect?: boolean | null;
  isBlank?: boolean;
  confidence?: string | null;
  elapsedSec?: number;
  questionOrigin?: string | null;
  correctMarks?: number;
  wrongPenalty?: number;
  blankPenalty?: number;
  syllabusNodeId?: string | null;
}

export interface ComputePaperCraftMetricsParams {
  responses: PaperCraftResponseInput[];
  stageScoring?: PaperCraftStageScoring;
  pass1Seconds?: number;
  pass2Seconds?: number;
  pass3Seconds?: number;
  totalDurationSec?: number;
  examBenchmarkSecPerQ?: number;
}

export interface PaperCraftComputedMetrics {
  matrix: ConfidenceAccuracyMatrix;
  pass1_seconds: number;
  pass2_seconds: number;
  pass3_seconds: number;
  pass_split_pct: {
    pass1: number;
    pass2: number;
    pass3: number;
  };
  sure_shot_count: number;
  sure_shot_correct: number;
  fifty_fifty_count: number;
  fifty_fifty_correct: number;
  wild_guess_count: number;
  wild_guess_correct: number;
  blank_count: number;
  blank_penalty_marks_lost: number;
  negative_marks_lost: number;
  ev_delta_fifty_fifty: number;
  ev_delta_wild_guess: number;
  recoverable_blank_marks: number;
  dangerous_misconceptions_count: number;
  avg_sec_per_q: number;
  exam_benchmark_sec_per_q: number;
  total_questions: number;
  attempted_count: number;
  origin_breakdown: Record<QuestionOriginBadge, number>;
  advisories: string[];
  effective_scoring: {
    correctMarks: number;
    wrongPenalty: number;
    blankPenalty: number;
  };
}

export interface RecordPaperCraftSessionParams {
  trackId: string;
  stageId?: string | null;
  mockAttemptId?: string | null;
  responses?: PaperCraftResponseInput[];
  stageScoring?: PaperCraftStageScoring;
  pass1Seconds?: number;
  pass2Seconds?: number;
  pass3Seconds?: number;
  pass1_seconds?: number;
  pass2_seconds?: number;
  pass3_seconds?: number;
  totalDurationSec?: number;
  examBenchmarkSecPerQ?: number;
  exam_benchmark_sec_per_q?: number;
  avgSecPerQ?: number;
  avg_sec_per_q?: number;
  sureShotCount?: number;
  sure_shot_count?: number;
  sureShotCorrect?: number;
  sure_shot_correct?: number;
  fiftyFiftyCount?: number;
  fifty_fifty_count?: number;
  fiftyFiftyCorrect?: number;
  fifty_fifty_correct?: number;
  wildGuessCount?: number;
  wild_guess_count?: number;
  wildGuessCorrect?: number;
  wild_guess_correct?: number;
  blankCount?: number;
  blank_count?: number;
  blankPenaltyMarksLost?: number;
  blank_penalty_marks_lost?: number;
  negativeMarksLost?: number;
  negative_marks_lost?: number;
  evDeltaFiftyFifty?: number;
  ev_delta_fifty_fifty?: number;
  dangerousMisconceptionsCount?: number;
  dangerous_misconceptions_count?: number;
  originBreakdown?: Partial<Record<QuestionOriginBadge, number>>;
  origin_breakdown?: Partial<Record<QuestionOriginBadge, number>>;
}

export interface TrackPaperCraftSummary {
  totalSessions: number;
  avgEvDeltaFiftyFifty: number;
  totalDangerousMisconceptions: number;
  totalBlankPenaltyLost: number;
  totalNegativeMarksLost: number;
  avgSecPerQ: number;
  examBenchmarkSecPerQ: number;
}

interface RawPaperCraftRow {
  id: string;
  track_id: string;
  stage_id: string | null;
  mock_attempt_id: string | null;
  pass1_seconds: number;
  pass2_seconds: number;
  pass3_seconds: number;
  sure_shot_count: number;
  sure_shot_correct: number;
  fifty_fifty_count: number;
  fifty_fifty_correct: number;
  wild_guess_count: number;
  wild_guess_correct: number;
  blank_count: number;
  blank_penalty_marks_lost: number;
  negative_marks_lost: number;
  ev_delta_fifty_fifty: number;
  dangerous_misconceptions_count: number;
  avg_sec_per_q: number;
  exam_benchmark_sec_per_q: number;
  created_at: string;
  stage_title?: string | null;
}

interface GoalTrackRow {
  id: string;
  config_json: string;
}

interface ExamSectionScoringRow {
  stage_id: string;
  question_count: number | null;
  section_duration_minutes: number | null;
  scoring_rules_json: string;
  is_optional: number;
  is_exempt: number;
}

function cleanZero(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Object.is(val, -0) || val === 0 ? 0 : val;
}

function round2(val: number): number {
  if (!Number.isFinite(val)) return 0;
  const rounded = Math.round(val * 100) / 100;
  return cleanZero(rounded);
}

function clampNonNegInt(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

function clampNonNegFloat(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return round2(n);
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function emptyOriginBreakdown(): Record<QuestionOriginBadge, number> {
  return {
    official_sample: 0,
    past_paper: 0,
    third_party: 0,
    ai_generated: 0,
  };
}

/**
 * Normalizes UI, FSRS, or attempt confidence labels into canonical Paper-Craft tiers.
 */
export function normalizeConfidenceTier(
  input?: string | null
): AttemptConfidenceTier {
  const token = (input ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

  if (
    token === "sure_shot" ||
    token === "sureshot" ||
    token === "high" ||
    token === "certain" ||
    token === "confident"
  ) {
    return "sure_shot";
  }

  if (
    token === "wild_guess" ||
    token === "wildguess" ||
    token === "low" ||
    token === "guess" ||
    token === "blind" ||
    token === "blind_guess"
  ) {
    return "wild_guess";
  }

  if (
    token === "fifty_fifty" ||
    token === "50_50" ||
    token === "50/50" ||
    token === "medium" ||
    token === "moderate"
  ) {
    return "fifty_fifty";
  }

  return "fifty_fifty";
}

/**
 * Normalizes question origin labels into canonical QuestionOriginBadge values.
 */
export function normalizeQuestionOrigin(
  input?: string | null
): QuestionOriginBadge {
  const token = (input ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

  if (
    token === "official_sample" ||
    token === "official" ||
    token === "sample" ||
    token === "official_mock"
  ) {
    return "official_sample";
  }

  if (
    token === "past_paper" ||
    token === "pyq" ||
    token === "past" ||
    token === "previous_year"
  ) {
    return "past_paper";
  }

  if (
    token === "third_party" ||
    token === "coaching" ||
    token === "vendor" ||
    token === "external"
  ) {
    return "third_party";
  }

  return "ai_generated";
}

function computePassSplitPct(
  pass1: number,
  pass2: number,
  pass3: number
): { pass1: number; pass2: number; pass3: number } {
  const total = pass1 + pass2 + pass3;
  if (total <= 0) {
    return { pass1: 0, pass2: 0, pass3: 0 };
  }
  return {
    pass1: round2((pass1 / total) * 100),
    pass2: round2((pass2 / total) * 100),
    pass3: round2((pass3 / total) * 100),
  };
}

function buildTierStats(total: number, correct: number) {
  const safeTotal = Math.max(0, Math.round(total));
  const safeCorrect = Math.min(safeTotal, Math.max(0, Math.round(correct)));
  const incorrect = safeTotal - safeCorrect;
  const accuracyPct =
    safeTotal > 0 ? round2((safeCorrect / safeTotal) * 100) : 0;
  return {
    total: safeTotal,
    correct: safeCorrect,
    incorrect,
    accuracyPct,
  };
}

function buildAdvisories(params: {
  matrix: ConfidenceAccuracyMatrix;
  passSplitPct: { pass1: number; pass2: number; pass3: number };
  passTotalSec: number;
  avgSecPerQ: number;
  examBenchmarkSecPerQ: number;
  wrongPenalty: number;
  blankPenalty: number;
}): string[] {
  const {
    matrix,
    passSplitPct,
    passTotalSec,
    avgSecPerQ,
    examBenchmarkSecPerQ,
    wrongPenalty,
    blankPenalty,
  } = params;
  const advisories: string[] = [];

  if (matrix.dangerousMisconceptionsCount > 0) {
    advisories.push(
      `Isolate ${matrix.dangerousMisconceptionsCount} Dangerous Misconception(s) (Sure-Shot but wrong) and review those core rules before your next mock.`
    );
  }

  if (matrix.fiftyFifty.total > 0) {
    if (matrix.evDeltaFiftyFifty > 0) {
      advisories.push(
        `50-50 elimination yielded +${matrix.evDeltaFiftyFifty} net marks (${matrix.fiftyFifty.correct}/${matrix.fiftyFifty.total} at ${matrix.fiftyFifty.accuracyPct}% accuracy); keep taking disciplined 2-option splits.`
      );
    } else if (matrix.evDeltaFiftyFifty < 0) {
      advisories.push(
        `50-50 attempts lost ${Math.abs(matrix.evDeltaFiftyFifty)} net marks (${matrix.fiftyFifty.accuracyPct}% accuracy); tighten elimination to true 2-option contenders before committing.`
      );
    } else {
      advisories.push(
        `50-50 attempts broke even at 0.00 net marks across ${matrix.fiftyFifty.total} questions.`
      );
    }
  }

  if (matrix.wildGuess.total > 0) {
    if (matrix.evDeltaWildGuess < 0) {
      advisories.push(
        `Wild guesses leaked ${Math.abs(matrix.evDeltaWildGuess)} net marks (${matrix.wildGuess.correct}/${matrix.wildGuess.total} hit); suppress blind guesses unless blank penalties outweigh wrong penalties.`
      );
    } else if (matrix.evDeltaWildGuess > 0 && wrongPenalty === 0) {
      advisories.push(
        `Zero-negative wild guesses added +${matrix.evDeltaWildGuess} bonus marks; always mark remaining guesses in Pass 3.`
      );
    }
  }

  if (matrix.blankCount > 0) {
    if (matrix.blankPenaltyMarksLost > 0 || blankPenalty > 0) {
      advisories.push(
        `Blank-penalty trap: ${matrix.blankCount} unanswered item(s) lost ${matrix.blankPenaltyMarksLost} guaranteed marks; clear every blank in Pass 3 to save ~${matrix.recoverableBlankMarks} marks.`
      );
    } else if (matrix.recoverableBlankMarks > 0) {
      advisories.push(
        `Zero-negative paper: ${matrix.blankCount} blank(s) left ~${matrix.recoverableBlankMarks} conservative expected marks unattempted; reserve Pass 3 to answer all remaining items.`
      );
    } else if (matrix.negativeMarksLost > 0) {
      advisories.push(
        `${matrix.blankCount} disciplined skip(s) avoided extra negative risk while wrong attempts cost ${matrix.negativeMarksLost} penalty marks.`
      );
    }
  } else if (matrix.negativeMarksLost > 0) {
    advisories.push(
      `Zero blanks recorded; wrong attempts cost ${matrix.negativeMarksLost} negative marks.`
    );
  }

  if (avgSecPerQ > 0 && examBenchmarkSecPerQ > 0) {
    if (avgSecPerQ > examBenchmarkSecPerQ * 1.15) {
      advisories.push(
        `Pacing lag: ${avgSecPerQ}s/Q vs ${examBenchmarkSecPerQ}s/Q benchmark; skip time-sink stems faster in Pass 1.`
      );
    } else if (avgSecPerQ <= examBenchmarkSecPerQ) {
      advisories.push(
        `Pacing on target at ${avgSecPerQ}s/Q (benchmark ${examBenchmarkSecPerQ}s/Q).`
      );
    }
  }

  if (passTotalSec > 0) {
    if (passSplitPct.pass1 < 35) {
      advisories.push(
        `Pass 1 used ${passSplitPct.pass1}% of total time; target ~45–55% to bank easy Sure-Shot marks first.`
      );
    } else if (passSplitPct.pass3 < 10 && matrix.blankCount > 0) {
      advisories.push(
        `Pass 3 reserve was only ${passSplitPct.pass3}%; protect 10–15% for final 50-50 sweeps and unanswered checks.`
      );
    }
  }

  if (advisories.length === 0) {
    advisories.push(
      "Execution metrics are balanced; continue calibrating Pass 1 speed and confidence tagging."
    );
  }

  return advisories;
}

/**
 * Deterministically computes 2x2 confidence-vs-accuracy matrix, algebraic EV math
 * across zero-negative / fractional-negative / blank-penalty rules, pacing split,
 * question origin counts, and human-readable coaching advisories.
 */
export function computePaperCraftMetrics(
  params: ComputePaperCraftMetricsParams
): PaperCraftComputedMetrics {
  const responses = Array.isArray(params.responses) ? params.responses : [];
  const defaultCorrectMarks = Number.isFinite(
    Number(params.stageScoring?.correctMarks)
  )
    ? Math.max(0, Number(params.stageScoring?.correctMarks))
    : 1;
  const defaultWrongPenalty = Number.isFinite(
    Number(params.stageScoring?.wrongPenalty)
  )
    ? Math.abs(Number(params.stageScoring?.wrongPenalty))
    : 0;
  const defaultBlankPenalty = Number.isFinite(
    Number(params.stageScoring?.blankPenalty)
  )
    ? Math.abs(Number(params.stageScoring?.blankPenalty))
    : 0;

  let sureTotal = 0;
  let sureCorrect = 0;
  let fiftyTotal = 0;
  let fiftyCorrect = 0;
  let wildTotal = 0;
  let wildCorrect = 0;
  let blankCount = 0;

  let evDeltaFiftyFiftyRaw = 0;
  let evDeltaWildGuessRaw = 0;
  let blankPenaltyMarksLostRaw = 0;
  let negativeMarksLostRaw = 0;
  let recoverableBlankMarksRaw = 0;

  let responseElapsedSum = 0;
  let responseElapsedCount = 0;
  const originBreakdown = emptyOriginBreakdown();

  for (const r of responses) {
    const origin = normalizeQuestionOrigin(r.questionOrigin);
    originBreakdown[origin] += 1;

    if (
      typeof r.elapsedSec === "number" &&
      Number.isFinite(r.elapsedSec) &&
      r.elapsedSec >= 0
    ) {
      responseElapsedSum += r.elapsedSec;
      responseElapsedCount += 1;
    }

    const qCorrectMarks = Number.isFinite(Number(r.correctMarks))
      ? Math.max(0, Number(r.correctMarks))
      : defaultCorrectMarks;
    const qWrongPenalty = Number.isFinite(Number(r.wrongPenalty))
      ? Math.abs(Number(r.wrongPenalty))
      : defaultWrongPenalty;
    const qBlankPenalty = Number.isFinite(Number(r.blankPenalty))
      ? Math.abs(Number(r.blankPenalty))
      : defaultBlankPenalty;

    const isBlank =
      r.isBlank === true || r.isCorrect === null || r.isCorrect === undefined;

    if (isBlank) {
      blankCount += 1;
      blankPenaltyMarksLostRaw += qBlankPenalty;
      if (qWrongPenalty === 0) {
        recoverableBlankMarksRaw += qCorrectMarks * 0.5 + qBlankPenalty;
      } else if (qBlankPenalty > 0) {
        recoverableBlankMarksRaw += qBlankPenalty;
      }
      continue;
    }

    const tier = normalizeConfidenceTier(r.confidence);
    const isCorrect = r.isCorrect === true;

    if (tier === "sure_shot") {
      sureTotal += 1;
      if (isCorrect) {
        sureCorrect += 1;
      } else {
        negativeMarksLostRaw += qWrongPenalty;
      }
    } else if (tier === "fifty_fifty") {
      fiftyTotal += 1;
      if (isCorrect) {
        fiftyCorrect += 1;
        evDeltaFiftyFiftyRaw += qCorrectMarks;
      } else {
        negativeMarksLostRaw += qWrongPenalty;
        evDeltaFiftyFiftyRaw -= qWrongPenalty;
      }
    } else {
      wildTotal += 1;
      if (isCorrect) {
        wildCorrect += 1;
        evDeltaWildGuessRaw += qCorrectMarks;
      } else {
        negativeMarksLostRaw += qWrongPenalty;
        evDeltaWildGuessRaw -= qWrongPenalty;
      }
    }
  }

  const sureShot = buildTierStats(sureTotal, sureCorrect);
  const fiftyFifty = buildTierStats(fiftyTotal, fiftyCorrect);
  const wildGuess = buildTierStats(wildTotal, wildCorrect);

  const dangerousMisconceptionsCount = sureShot.incorrect;
  const evDeltaFiftyFifty = round2(evDeltaFiftyFiftyRaw);
  const evDeltaWildGuess = round2(evDeltaWildGuessRaw);
  const blankPenaltyMarksLost = round2(blankPenaltyMarksLostRaw);
  const negativeMarksLost = round2(negativeMarksLostRaw);
  const recoverableBlankMarks = round2(recoverableBlankMarksRaw);

  const matrix: ConfidenceAccuracyMatrix = {
    sureShot,
    fiftyFifty,
    wildGuess,
    blankCount,
    dangerousMisconceptionsCount,
    evDeltaFiftyFifty,
    evDeltaWildGuess,
    blankPenaltyMarksLost,
    negativeMarksLost,
    recoverableBlankMarks,
  };

  const pass1Seconds = clampNonNegInt(params.pass1Seconds);
  const pass2Seconds = clampNonNegInt(params.pass2Seconds);
  const pass3Seconds = clampNonNegInt(params.pass3Seconds);
  const passTotalSec = pass1Seconds + pass2Seconds + pass3Seconds;
  const passSplitPct = computePassSplitPct(
    pass1Seconds,
    pass2Seconds,
    pass3Seconds
  );

  const totalQuestions = responses.length;
  const attemptedCount = sureShot.total + fiftyFifty.total + wildGuess.total;

  const explicitDuration = Number(params.totalDurationSec);
  let avgSecPerQ = 0;
  if (totalQuestions > 0) {
    if (Number.isFinite(explicitDuration) && explicitDuration > 0) {
      avgSecPerQ = round2(explicitDuration / totalQuestions);
    } else if (passTotalSec > 0) {
      avgSecPerQ = round2(passTotalSec / totalQuestions);
    } else if (responseElapsedCount > 0) {
      avgSecPerQ = round2(responseElapsedSum / responseElapsedCount);
    }
  }

  const rawBenchmark = Number(params.examBenchmarkSecPerQ);
  const examBenchmarkSecPerQ =
    Number.isFinite(rawBenchmark) && rawBenchmark > 0
      ? round2(rawBenchmark)
      : 60;

  const advisories = buildAdvisories({
    matrix,
    passSplitPct,
    passTotalSec,
    avgSecPerQ,
    examBenchmarkSecPerQ,
    wrongPenalty: defaultWrongPenalty,
    blankPenalty: defaultBlankPenalty,
  });

  return {
    matrix,
    pass1_seconds: pass1Seconds,
    pass2_seconds: pass2Seconds,
    pass3_seconds: pass3Seconds,
    pass_split_pct: passSplitPct,
    sure_shot_count: sureShot.total,
    sure_shot_correct: sureShot.correct,
    fifty_fifty_count: fiftyFifty.total,
    fifty_fifty_correct: fiftyFifty.correct,
    wild_guess_count: wildGuess.total,
    wild_guess_correct: wildGuess.correct,
    blank_count: blankCount,
    blank_penalty_marks_lost: blankPenaltyMarksLost,
    negative_marks_lost: negativeMarksLost,
    ev_delta_fifty_fifty: evDeltaFiftyFifty,
    ev_delta_wild_guess: evDeltaWildGuess,
    recoverable_blank_marks: recoverableBlankMarks,
    dangerous_misconceptions_count: dangerousMisconceptionsCount,
    avg_sec_per_q: avgSecPerQ,
    exam_benchmark_sec_per_q: examBenchmarkSecPerQ,
    total_questions: totalQuestions,
    attempted_count: attemptedCount,
    origin_breakdown: originBreakdown,
    advisories,
    effective_scoring: {
      correctMarks: defaultCorrectMarks,
      wrongPenalty: defaultWrongPenalty,
      blankPenalty: defaultBlankPenalty,
    },
  };
}

async function assertTrackExists(
  db: DbClient,
  trackId: string
): Promise<GoalTrackRow> {
  const cleanId = (trackId || "").trim();
  if (!cleanId) {
    throw new PaperCraftError("trackId is required.", 400, "MISSING_TRACK_ID");
  }
  const track = await db.queryOne<GoalTrackRow>(
    "SELECT id, config_json FROM goal_tracks WHERE id = ? LIMIT 1",
    [cleanId]
  );
  if (!track) {
    throw new PaperCraftError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }
  return track;
}

async function resolveStageScoringAndBenchmark(
  db: DbClient,
  track: GoalTrackRow,
  stageId?: string | null
): Promise<{
  scoring: { correctMarks: number; wrongPenalty: number; blankPenalty: number };
  benchmarkSecPerQ: number;
  hasSectionRules: boolean;
}> {
  let sections = [] as ExamSectionScoringRow[];
  if (stageId) {
    sections = await db.query<ExamSectionScoringRow>(
      `SELECT stage_id, question_count, section_duration_minutes, scoring_rules_json, is_optional, is_exempt
       FROM exam_sections
       WHERE track_id = ? AND stage_id = ?
       ORDER BY order_index ASC`,
      [track.id, stageId]
    );
  }
  if (sections.length === 0) {
    sections = await db.query<ExamSectionScoringRow>(
      `SELECT stage_id, question_count, section_duration_minutes, scoring_rules_json, is_optional, is_exempt
       FROM exam_sections
       WHERE track_id = ?
       ORDER BY order_index ASC`,
      [track.id]
    );
  }

  let correctMarks = 1;
  let wrongPenalty = 0;
  let blankPenalty = 0;
  let hasSectionRules = false;

  const activeSections = sections.filter((s) => !s.is_exempt && !s.is_optional);
  const candidateSections = activeSections.length > 0 ? activeSections : sections;

  if (candidateSections.length > 0) {
    const firstRules = safeParseJson<Record<string, unknown>>(
      candidateSections[0].scoring_rules_json,
      {}
    );
    if (
      typeof firstRules.correct_marks === "number" &&
      Number.isFinite(firstRules.correct_marks)
    ) {
      correctMarks = Math.max(0, firstRules.correct_marks);
      hasSectionRules = true;
    }
    if (
      typeof firstRules.wrong_penalty === "number" &&
      Number.isFinite(firstRules.wrong_penalty)
    ) {
      wrongPenalty = Math.abs(firstRules.wrong_penalty);
      hasSectionRules = true;
    }
    if (
      typeof firstRules.blank_penalty === "number" &&
      Number.isFinite(firstRules.blank_penalty)
    ) {
      blankPenalty = Math.abs(firstRules.blank_penalty);
      hasSectionRules = true;
    }
  }

  // Resolve benchmark seconds/question from sections -> stages -> track config -> 60
  let totalSec = 0;
  let totalQ = 0;
  for (const sec of candidateSections) {
    if (
      sec.section_duration_minutes &&
      sec.section_duration_minutes > 0 &&
      sec.question_count &&
      sec.question_count > 0
    ) {
      totalSec += sec.section_duration_minutes * 60;
      totalQ += sec.question_count;
    }
  }

  let benchmarkSecPerQ = 0;
  if (totalSec > 0 && totalQ > 0) {
    benchmarkSecPerQ = round2(totalSec / totalQ);
  } else {
    const stageRow = stageId
      ? ((await db.queryOne<{ id: string; duration_minutes: number | null }>(
          "SELECT id, duration_minutes FROM exam_stages WHERE id = ? AND track_id = ? LIMIT 1",
          [stageId, track.id]
        )) ?? undefined)
      : ((await db.queryOne<{ id: string; duration_minutes: number | null }>(
          "SELECT id, duration_minutes FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC LIMIT 1",
          [track.id]
        )) ?? undefined);
    if (stageRow?.duration_minutes && stageRow.duration_minutes > 0) {
      const stageQ = candidateSections
        .filter((s) => s.stage_id === stageRow.id)
        .reduce(
          (acc, s) =>
            acc + (s.question_count && s.question_count > 0 ? s.question_count : 0),
          0
        );
      if (stageQ > 0) {
        benchmarkSecPerQ = round2((stageRow.duration_minutes * 60) / stageQ);
      }
    }
  }

  if (benchmarkSecPerQ <= 0) {
    const cfg = safeParseJson<Record<string, unknown>>(track.config_json, {});
    const cfgBench = Number(cfg.exam_benchmark_sec_per_q);
    if (Number.isFinite(cfgBench) && cfgBench > 0) {
      benchmarkSecPerQ = round2(cfgBench);
    }
  }

  if (benchmarkSecPerQ <= 0) {
    benchmarkSecPerQ = 60;
  }

  return {
    scoring: { correctMarks, wrongPenalty, blankPenalty },
    benchmarkSecPerQ,
    hasSectionRules,
  };
}

async function hydrateRow(
  db: DbClient,
  track: GoalTrackRow,
  row: RawPaperCraftRow,
  overrides?: {
    evDeltaWildGuess?: number;
    recoverableBlankMarks?: number;
    originBreakdown?: Record<QuestionOriginBadge, number>;
    advisories?: string[];
  }
): Promise<PaperCraftTelemetry> {
  const pass1Seconds = clampNonNegInt(row.pass1_seconds);
  const pass2Seconds = clampNonNegInt(row.pass2_seconds);
  const pass3Seconds = clampNonNegInt(row.pass3_seconds);
  const passSplitPct = computePassSplitPct(
    pass1Seconds,
    pass2Seconds,
    pass3Seconds
  );

  const sureShot = buildTierStats(row.sure_shot_count, row.sure_shot_correct);
  const fiftyFifty = buildTierStats(
    row.fifty_fifty_count,
    row.fifty_fifty_correct
  );
  const wildGuess = buildTierStats(row.wild_guess_count, row.wild_guess_correct);
  const blankCount = clampNonNegInt(row.blank_count);

  const blankPenaltyMarksLost = clampNonNegFloat(row.blank_penalty_marks_lost);
  const negativeMarksLost = clampNonNegFloat(row.negative_marks_lost);
  const evDeltaFiftyFifty = round2(Number(row.ev_delta_fifty_fifty ?? 0));
  const dangerousMisconceptionsCount = Math.max(
    clampNonNegInt(row.dangerous_misconceptions_count),
    sureShot.incorrect
  );
  const avgSecPerQ = clampNonNegFloat(row.avg_sec_per_q);
  const examBenchmarkSecPerQ =
    Number(row.exam_benchmark_sec_per_q) > 0
      ? round2(Number(row.exam_benchmark_sec_per_q))
      : 60;

  const { scoring, hasSectionRules } = await resolveStageScoringAndBenchmark(
    db,
    track,
    row.stage_id
  );
  const totalIncorrect =
    sureShot.incorrect + fiftyFifty.incorrect + wildGuess.incorrect;
  const inferredWrongPenalty =
    totalIncorrect > 0
      ? negativeMarksLost / totalIncorrect
      : scoring.wrongPenalty;
  const inferredBlankPenalty =
    blankCount > 0 && blankPenaltyMarksLost > 0
      ? blankPenaltyMarksLost / blankCount
      : scoring.blankPenalty;

  let inferredCorrectMarks = scoring.correctMarks;
  if (!hasSectionRules && fiftyFifty.correct > 0) {
    const candidate =
      (evDeltaFiftyFifty + fiftyFifty.incorrect * inferredWrongPenalty) /
      fiftyFifty.correct;
    if (Number.isFinite(candidate) && candidate > 0) {
      inferredCorrectMarks = candidate;
    }
  }

  const evDeltaWildGuess =
    overrides?.evDeltaWildGuess !== undefined
      ? round2(overrides.evDeltaWildGuess)
      : round2(
          wildGuess.correct * inferredCorrectMarks -
            wildGuess.incorrect * inferredWrongPenalty
        );

  const recoverableBlankMarks =
    overrides?.recoverableBlankMarks !== undefined
      ? round2(overrides.recoverableBlankMarks)
      : blankCount > 0
        ? inferredWrongPenalty === 0
          ? round2(blankCount * (inferredCorrectMarks * 0.5 + inferredBlankPenalty))
          : inferredBlankPenalty > 0
            ? round2(blankCount * inferredBlankPenalty)
            : 0
        : 0;

  const matrix: ConfidenceAccuracyMatrix = {
    sureShot,
    fiftyFifty,
    wildGuess,
    blankCount,
    dangerousMisconceptionsCount,
    evDeltaFiftyFifty,
    evDeltaWildGuess,
    blankPenaltyMarksLost,
    negativeMarksLost,
    recoverableBlankMarks,
  };

  const advisories =
    overrides?.advisories ??
    buildAdvisories({
      matrix,
      passSplitPct,
      passTotalSec: pass1Seconds + pass2Seconds + pass3Seconds,
      avgSecPerQ,
      examBenchmarkSecPerQ,
      wrongPenalty: inferredWrongPenalty,
      blankPenalty: inferredBlankPenalty,
    });

  return {
    id: row.id,
    track_id: row.track_id,
    stage_id: row.stage_id ?? null,
    mock_attempt_id: row.mock_attempt_id ?? null,
    pass1_seconds: pass1Seconds,
    pass2_seconds: pass2Seconds,
    pass3_seconds: pass3Seconds,
    sure_shot_count: sureShot.total,
    sure_shot_correct: sureShot.correct,
    fifty_fifty_count: fiftyFifty.total,
    fifty_fifty_correct: fiftyFifty.correct,
    wild_guess_count: wildGuess.total,
    wild_guess_correct: wildGuess.correct,
    blank_count: blankCount,
    blank_penalty_marks_lost: blankPenaltyMarksLost,
    negative_marks_lost: negativeMarksLost,
    ev_delta_fifty_fifty: evDeltaFiftyFifty,
    dangerous_misconceptions_count: dangerousMisconceptionsCount,
    avg_sec_per_q: avgSecPerQ,
    exam_benchmark_sec_per_q: examBenchmarkSecPerQ,
    created_at: row.created_at,
    stage_title: row.stage_title ?? null,
    pass_split_pct: passSplitPct,
    matrix,
    origin_breakdown: overrides?.originBreakdown ?? emptyOriginBreakdown(),
    advisories,
  };
}

function buildResponsesFromDirectCounts(
  params: RecordPaperCraftSessionParams,
  scoring: { correctMarks: number; wrongPenalty: number; blankPenalty: number }
): PaperCraftResponseInput[] | null {
  const hasAnyCount =
    params.sureShotCount !== undefined ||
    params.sure_shot_count !== undefined ||
    params.fiftyFiftyCount !== undefined ||
    params.fifty_fifty_count !== undefined ||
    params.wildGuessCount !== undefined ||
    params.wild_guess_count !== undefined ||
    params.blankCount !== undefined ||
    params.blank_count !== undefined;

  if (!hasAnyCount) return null;

  const sureTotal = clampNonNegInt(
    params.sureShotCount ?? params.sure_shot_count ?? 0
  );
  const sureCorrect = clampNonNegInt(
    params.sureShotCorrect ?? params.sure_shot_correct ?? 0
  );
  const fiftyTotal = clampNonNegInt(
    params.fiftyFiftyCount ?? params.fifty_fifty_count ?? 0
  );
  const fiftyCorrect = clampNonNegInt(
    params.fiftyFiftyCorrect ?? params.fifty_fifty_correct ?? 0
  );
  const wildTotal = clampNonNegInt(
    params.wildGuessCount ?? params.wild_guess_count ?? 0
  );
  const wildCorrect = clampNonNegInt(
    params.wildGuessCorrect ?? params.wild_guess_correct ?? 0
  );
  const blankCount = clampNonNegInt(params.blankCount ?? params.blank_count ?? 0);

  if (
    sureCorrect > sureTotal ||
    fiftyCorrect > fiftyTotal ||
    wildCorrect > wildTotal
  ) {
    throw new PaperCraftError(
      "Correct answer count cannot exceed attempt count for a confidence tier.",
      400,
      "INVALID_COUNTS"
    );
  }

  const out: PaperCraftResponseInput[] = [];
  const pushTier = (
    tier: AttemptConfidenceTier,
    total: number,
    correct: number
  ) => {
    for (let i = 0; i < total; i += 1) {
      out.push({
        confidence: tier,
        isCorrect: i < correct,
        isBlank: false,
        correctMarks: scoring.correctMarks,
        wrongPenalty: scoring.wrongPenalty,
        blankPenalty: scoring.blankPenalty,
      });
    }
  };

  pushTier("sure_shot", sureTotal, sureCorrect);
  pushTier("fifty_fifty", fiftyTotal, fiftyCorrect);
  pushTier("wild_guess", wildTotal, wildCorrect);

  for (let i = 0; i < blankCount; i += 1) {
    out.push({
      isBlank: true,
      isCorrect: null,
      correctMarks: scoring.correctMarks,
      wrongPenalty: scoring.wrongPenalty,
      blankPenalty: scoring.blankPenalty,
    });
  }

  return out;
}

/**
 * Computes and persists a paper-craft execution session in `paper_craft_sessions`,
 * returning the hydrated `PaperCraftTelemetry` payload.
 */
export async function recordPaperCraftSession(
  params: RecordPaperCraftSessionParams,
  dbOverride?: DbClient
): Promise<PaperCraftTelemetry> {
  const db = dbOverride ?? (await getDbClient());
  const track = await assertTrackExists(db, params.trackId);

  const stageId = params.stageId?.trim() || null;
  let stageTitle: string | null = null;
  if (stageId) {
    const stageRow = await db.queryOne<{ id: string; title: string }>(
      "SELECT id, title FROM exam_stages WHERE id = ? AND track_id = ? LIMIT 1",
      [stageId, track.id]
    );
    if (!stageRow) {
      throw new PaperCraftError(
        "Exam stage not found on this track.",
        404,
        "STAGE_NOT_FOUND"
      );
    }
    stageTitle = stageRow.title;
  }

  const resolved = await resolveStageScoringAndBenchmark(db, track, stageId);
  const effectiveScoring = {
    correctMarks: Number.isFinite(Number(params.stageScoring?.correctMarks))
      ? Math.max(0, Number(params.stageScoring?.correctMarks))
      : resolved.scoring.correctMarks,
    wrongPenalty: Number.isFinite(Number(params.stageScoring?.wrongPenalty))
      ? Math.abs(Number(params.stageScoring?.wrongPenalty))
      : resolved.scoring.wrongPenalty,
    blankPenalty: Number.isFinite(Number(params.stageScoring?.blankPenalty))
      ? Math.abs(Number(params.stageScoring?.blankPenalty))
      : resolved.scoring.blankPenalty,
  };

  const pass1Seconds = clampNonNegInt(
    params.pass1Seconds ?? params.pass1_seconds ?? 0
  );
  const pass2Seconds = clampNonNegInt(
    params.pass2Seconds ?? params.pass2_seconds ?? 0
  );
  const pass3Seconds = clampNonNegInt(
    params.pass3Seconds ?? params.pass3_seconds ?? 0
  );

  const rawBench = Number(
    params.examBenchmarkSecPerQ ?? params.exam_benchmark_sec_per_q
  );
  const examBenchmarkSecPerQ =
    Number.isFinite(rawBench) && rawBench > 0
      ? round2(rawBench)
      : resolved.benchmarkSecPerQ;

  let responses = Array.isArray(params.responses) ? params.responses : null;
  if (!responses) {
    responses = buildResponsesFromDirectCounts(params, effectiveScoring);
  }

  const computed = computePaperCraftMetrics({
    responses: responses ?? [],
    stageScoring: effectiveScoring,
    pass1Seconds,
    pass2Seconds,
    pass3Seconds,
    totalDurationSec: params.totalDurationSec,
    examBenchmarkSecPerQ,
  });

  // Allow explicit numeric overrides when caller submitted pre-computed totals without responses
  const hasExplicitResponses = Array.isArray(params.responses);
  const blankPenaltyMarksLost =
    !hasExplicitResponses &&
    (params.blankPenaltyMarksLost !== undefined ||
      params.blank_penalty_marks_lost !== undefined)
      ? clampNonNegFloat(
          params.blankPenaltyMarksLost ?? params.blank_penalty_marks_lost
        )
      : computed.blank_penalty_marks_lost;

  const negativeMarksLost =
    !hasExplicitResponses &&
    (params.negativeMarksLost !== undefined ||
      params.negative_marks_lost !== undefined)
      ? clampNonNegFloat(
          params.negativeMarksLost ?? params.negative_marks_lost
        )
      : computed.negative_marks_lost;

  const evDeltaFiftyFifty =
    !hasExplicitResponses &&
    (params.evDeltaFiftyFifty !== undefined ||
      params.ev_delta_fifty_fifty !== undefined)
      ? round2(
          Number(params.evDeltaFiftyFifty ?? params.ev_delta_fifty_fifty ?? 0)
        )
      : computed.ev_delta_fifty_fifty;

  const dangerousMisconceptionsCount =
    !hasExplicitResponses &&
    (params.dangerousMisconceptionsCount !== undefined ||
      params.dangerous_misconceptions_count !== undefined)
      ? clampNonNegInt(
          params.dangerousMisconceptionsCount ??
            params.dangerous_misconceptions_count
        )
      : computed.dangerous_misconceptions_count;

  const avgSecPerQ =
    params.avgSecPerQ !== undefined || params.avg_sec_per_q !== undefined
      ? clampNonNegFloat(params.avgSecPerQ ?? params.avg_sec_per_q)
      : computed.avg_sec_per_q;

  const rawOriginInput = params.originBreakdown ?? params.origin_breakdown;
  const originBreakdown: Record<QuestionOriginBadge, number> = rawOriginInput
    ? {
        official_sample: clampNonNegInt(rawOriginInput.official_sample),
        past_paper: clampNonNegInt(rawOriginInput.past_paper),
        third_party: clampNonNegInt(rawOriginInput.third_party),
        ai_generated: clampNonNegInt(rawOriginInput.ai_generated),
      }
    : computed.origin_breakdown;

  const id = newId();
  const createdAt = nowIso();
  const mockAttemptId = params.mockAttemptId?.trim() || null;

  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO paper_craft_sessions (
        id, track_id, stage_id, mock_attempt_id,
        pass1_seconds, pass2_seconds, pass3_seconds,
        sure_shot_count, sure_shot_correct,
        fifty_fifty_count, fifty_fifty_correct,
        wild_guess_count, wild_guess_correct,
        blank_count, blank_penalty_marks_lost, negative_marks_lost,
        ev_delta_fifty_fifty, dangerous_misconceptions_count,
        avg_sec_per_q, exam_benchmark_sec_per_q, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        track.id,
        stageId,
        mockAttemptId,
        computed.pass1_seconds,
        computed.pass2_seconds,
        computed.pass3_seconds,
        computed.sure_shot_count,
        computed.sure_shot_correct,
        computed.fifty_fifty_count,
        computed.fifty_fifty_correct,
        computed.wild_guess_count,
        computed.wild_guess_correct,
        computed.blank_count,
        blankPenaltyMarksLost,
        negativeMarksLost,
        evDeltaFiftyFifty,
        dangerousMisconceptionsCount,
        avgSecPerQ,
        examBenchmarkSecPerQ,
        createdAt,
      ]
    );
  });

  const inserted = await db.queryOne<RawPaperCraftRow>(
    `SELECT pcs.*, es.title AS stage_title
     FROM paper_craft_sessions pcs
     LEFT JOIN exam_stages es ON es.id = pcs.stage_id
     WHERE pcs.id = ?
     LIMIT 1`,
    [id]
  );

  if (!inserted) {
    throw new PaperCraftError(
      "Failed to retrieve recorded Paper-Craft session.",
      500,
      "PERSISTENCE_ERROR"
    );
  }

  if (stageTitle && !inserted.stage_title) {
    inserted.stage_title = stageTitle;
  }

  return hydrateRow(db, track, inserted, {
    evDeltaWildGuess: computed.ev_delta_wild_guess,
    recoverableBlankMarks: computed.recoverable_blank_marks,
    originBreakdown,
    advisories: computed.advisories,
  });
}

/**
 * Lists all recorded Paper-Craft execution sessions for a track along with
 * track-level cumulative EV, misconception, blank penalty, and pacing summaries.
 */
export async function listTrackPaperCraftSessions(
  trackId: string,
  dbOverride?: DbClient
): Promise<{
  sessions: PaperCraftTelemetry[];
  summary: TrackPaperCraftSummary;
}> {
  const db = dbOverride ?? (await getDbClient());
  const track = await assertTrackExists(db, trackId);
  const tieBreaker = db.dialect === "sqlite" ? "pcs.rowid" : "pcs.id";

  const rows = await db.query<RawPaperCraftRow>(
    `SELECT pcs.*, es.title AS stage_title
     FROM paper_craft_sessions pcs
     LEFT JOIN exam_stages es ON es.id = pcs.stage_id
     WHERE pcs.track_id = ?
     ORDER BY pcs.created_at DESC, ${tieBreaker} DESC`,
    [track.id]
  );

  const sessions: PaperCraftTelemetry[] = [];
  for (const row of rows) {
    sessions.push(await hydrateRow(db, track, row));
  }
  const totalSessions = sessions.length;

  if (totalSessions === 0) {
    const resolved = await resolveStageScoringAndBenchmark(db, track, null);
    return {
      sessions: [],
      summary: {
        totalSessions: 0,
        avgEvDeltaFiftyFifty: 0,
        totalDangerousMisconceptions: 0,
        totalBlankPenaltyLost: 0,
        totalNegativeMarksLost: 0,
        avgSecPerQ: 0,
        examBenchmarkSecPerQ: resolved.benchmarkSecPerQ,
      },
    };
  }

  let evSum = 0;
  let totalDangerousMisconceptions = 0;
  let totalBlankPenaltyLost = 0;
  let totalNegativeMarksLost = 0;
  let weightedSecSum = 0;
  let totalQ = 0;
  let fallbackSecSum = 0;
  let fallbackCount = 0;

  for (const s of sessions) {
    evSum += s.ev_delta_fifty_fifty;
    totalDangerousMisconceptions += s.dangerous_misconceptions_count;
    totalBlankPenaltyLost += s.blank_penalty_marks_lost;
    totalNegativeMarksLost += s.negative_marks_lost;

    const qCount =
      s.sure_shot_count +
      s.fifty_fifty_count +
      s.wild_guess_count +
      s.blank_count;
    if (s.avg_sec_per_q > 0) {
      if (qCount > 0) {
        weightedSecSum += s.avg_sec_per_q * qCount;
        totalQ += qCount;
      } else {
        fallbackSecSum += s.avg_sec_per_q;
        fallbackCount += 1;
      }
    }
  }

  const avgSecPerQ =
    totalQ > 0
      ? round2(weightedSecSum / totalQ)
      : fallbackCount > 0
        ? round2(fallbackSecSum / fallbackCount)
        : 0;

  return {
    sessions,
    summary: {
      totalSessions,
      avgEvDeltaFiftyFifty: round2(evSum / totalSessions),
      totalDangerousMisconceptions,
      totalBlankPenaltyLost: round2(totalBlankPenaltyLost),
      totalNegativeMarksLost: round2(totalNegativeMarksLost),
      avgSecPerQ,
      examBenchmarkSecPerQ: sessions[0].exam_benchmark_sec_per_q,
    },
  };
}
