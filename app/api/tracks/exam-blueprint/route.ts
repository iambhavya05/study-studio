import { NextRequest, NextResponse } from "next/server";
import { withUserScope } from "@/lib/auth/guards";
import { errorResponse } from "@/lib/api-helpers";
import {
  aiProvider,
  completeStructuredJson,
  hasConfiguredApiKey,
} from "@/lib/ai/provider";
import { isValidDomain } from "@/lib/domains";
import {
  assertSafeExternalUrl,
  extractDocxToMarkdown,
  extractImageViaOcr,
  extractPdfToMarkdown,
  extractWebsiteToMarkdown,
  UploadValidationError,
  validateIngestUpload,
} from "@/lib/ingestion/extractors";
import { processPdfBuffer } from "@/lib/pdf/devanagari-processor";
import {
  extractCaThemesFromText,
  extractDatesFromText,
  extractOfficialDateMilestones,
  extractUniversalScopeNotes,
  hasAnnualCaWindowCue,
  hasPositiveOralCue,
  stripAdministrativeNoiseLines,
} from "@/lib/exams/blueprint-parser";
import type { DomainCategory } from "@/lib/types";
import type {
  GateRules,
  MilestoneBadgeType,
  PartialCreditRule,
  QuestionModality,
  ScaleTransform,
  ScoringRules,
  StageKind,
  TimerMode,
} from "@/types/study-studio-v6";

interface BlueprintMilestoneDraft {
  title: string;
  event_date: string;
  date_end: string | null;
  badge_type: MilestoneBadgeType;
  stage_index: number | null;
}

interface BlueprintSubjectMappingDraft {
  mode: "create" | "link" | "none";
  existing_subject_id: string | null;
  new_subject_title: string;
  new_subject_objective: string;
  domain_category: DomainCategory;
  is_current_affairs: boolean;
  syllabus_excerpt: string;
}

interface BlueprintSectionDraft {
  title: string;
  modalities: QuestionModality[];
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes: number | null;
  scoring_rules: ScoringRules;
  is_optional: boolean;
  is_exempt: boolean;
  subject_mapping: BlueprintSubjectMappingDraft;
}

interface BlueprintStageDraft {
  title: string;
  stage_kind: StageKind;
  stage_date: string | null;
  duration_minutes: number | null;
  timer_mode: TimerMode;
  gate_rules: GateRules;
  sections: BlueprintSectionDraft[];
}

interface ExamBlueprintDraft {
  examName: string;
  objectiveStatement: string;
  targetDate: string | null;
  dailyMinutes: number;
  includeCurrentAffairs: boolean;
  currentAffairsConfig: {
    window_start: string | null;
    window_end: string | null;
    themes: string[];
    publications: string[];
    cadence: "daily" | "weekly" | "monthly";
  };
  stages: BlueprintStageDraft[];
  milestones: BlueprintMilestoneDraft[];
  extractedNotes: string[];
  sourceSummary: {
    sourceUrl: string | null;
    extractedChars: number;
    parserMode: "ai" | "deterministic";
  };
}

interface ManualBlueprintConfig {
  stageCount?: number;
  stageKinds?: StageKind[];
  timerMode?: TimerMode;
  includeCurrentAffairs?: boolean;
  currentAffairsWindowStart?: string | null;
  currentAffairsWindowEnd?: string | null;
  currentAffairsThemes?: string[];
  currentAffairsPublications?: string[];
  targetDate?: string | null;
  dailyMinutes?: number;
  defaultScoring?: Partial<ScoringRules>;
  defaultModalities?: QuestionModality[];
  domainCategory?: DomainCategory;
  sectionNames?: string[];
  objectiveStatement?: string;
}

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

const VALID_PARTIAL_CREDIT = new Set<PartialCreditRule>([
  "all_or_nothing",
  "exact",
  "subset_no_wrong",
  "proportional",
]);

const VALID_SCALE_TRANSFORMS = new Set<ScaleTransform>([
  "raw",
  "scaled_band",
  "composite",
  "percentile",
  "stanine",
]);

const VALID_BADGE_TYPES = new Set<MilestoneBadgeType>([
  "official",
  "expected",
  "milestone",
  "deliverable",
  "personal",
]);

function addDaysIso(baseDate: string, offsetDays: number): string {
  const dt = new Date(`${baseDate}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) {
    const fallback = new Date();
    fallback.setUTCDate(fallback.getUTCDate() + offsetDays);
    return fallback.toISOString().slice(0, 10);
  }
  dt.setUTCDate(dt.getUTCDate() + offsetDays);
  return dt.toISOString().slice(0, 10);
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function toFiniteOrNull(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function toFiniteOrDefault(val: unknown, fallback: number): number {
  const n = toFiniteOrNull(val);
  return n !== null ? n : fallback;
}

function inferDomainFromText(
  text: string,
  fallback: DomainCategory = "other"
): DomainCategory {
  const lower = text.toLowerCase();
  if (
    /\b(?:medical|anatomy|physiology|pathology|pharmacology|clinical|surgery|biology|biochemistry|nursing|patient|diagnosis)\b/.test(
      lower
    )
  ) {
    return "medical";
  }
  if (
    /\b(?:legal|law|constitutional|statute|jurisprudence|contract|tort|criminal|evidence|governance|polity|policy|administration|civil\s+service|regulation)\b/.test(
      lower
    )
  ) {
    return "legal";
  }
  if (
    /\b(?:engineering|physics|chemistry|mathematics|calculus|algebra|quant|algorithm|computer|software|architecture|system|circuit|mechanics|thermodynamics|data\s+interpretation|reasoning)\b/.test(
      lower
    )
  ) {
    return "infra";
  }
  if (
    /\b(?:philosophy|history|literature|comprehension|essay|ethics|sociology|narrative|reading|verbal|humanities|language|writing|speaking|listening)\b/.test(
      lower
    )
  ) {
    return "philosophical_stories";
  }
  if (/\b(?:physical|fitness|motor|drill|athletic|sports)\b/.test(lower)) {
    return "motor_skills_sports";
  }
  return fallback;
}

function isCurrentAffairsCue(text: string): boolean {
  return /\b(?:current\s+affairs|current\s+events|general\s+awareness|contemporary\s+issues|newspaper|editorial|daily\s+news|national\s+and\s+international\s+importance|economic\s+survey|policy\s+updates)\b/i.test(
    text
  );
}

function detectModalitiesFromText(
  text: string,
  fallback: QuestionModality[] = ["mcq_single"]
): QuestionModality[] {
  const lower = text.toLowerCase();
  const found: QuestionModality[] = [];
  const pushUnique = (m: QuestionModality) => {
    if (!found.includes(m)) found.push(m);
  };

  if (/\b(?:mcq|multiple[- ]choice|single[- ]choice|objective)\b/.test(lower)) {
    pushUnique("mcq_single");
  }
  if (
    /\b(?:multi[- ]correct|more\s+than\s+one|multiple[- ]select|partial\s+credit|mcq\s*multi)\b/.test(
      lower
    )
  ) {
    pushUnique("mcq_multi_partial");
  }
  if (
    /\b(?:numerical|integer[- ]type|decimal|tolerance|grid[- ]in|numeric\s+entry)\b/.test(
      lower
    )
  ) {
    pushUnique("numerical_tolerance");
  }
  if (
    /\b(?:passage|comprehension|reading|case\s+study|vignette|paragraph)\b/.test(
      lower
    )
  ) {
    pushUnique("passage_case_set");
  }
  if (/\b(?:matrix|match\s+the\s+following|column\s+match)\b/.test(lower)) {
    pushUnique("matrix_match");
  }
  if (
    /\b(?:short\s+answer|descriptive|structured\s+answer|brief\s+note|analytical\s+writing)\b/.test(
      lower
    )
  ) {
    pushUnique("written_short");
  }
  if (/\b(?:essay|long\s+answer|composition|dissertation)\b/.test(lower)) {
    pushUnique("written_essay");
  }
  if (/\b(?:listening|audio\s+clip|spoken\s+passage)\b/.test(lower)) {
    pushUnique("listening_audio");
  }
  if (
    /\b(?:speaking|oral\s+recording|pronunciation|fluency\s+recording)\b/.test(
      lower
    )
  ) {
    pushUnique("speaking_recorded");
  }
  if (hasPositiveOralCue(lower)) {
    pushUnique("oral_interview_viva");
  }

  return found.length > 0 ? found : fallback;
}

function detectTimerModeFromText(
  text: string,
  fallback: TimerMode = "combined"
): TimerMode {
  const lower = text.toLowerCase();
  if (
    /\b(?:adaptive|computer[- ]adaptive|per[- ]module\s+adaptive|routing\s+module)\b/.test(
      lower
    )
  ) {
    return "per_module_adaptive";
  }
  if (
    /\b(?:sectional\s+lock|sectional\s+time|separate\s+time\s+limit|time\s+per\s+section|cannot\s+switch\s+sections)\b/.test(
      lower
    )
  ) {
    return "strict_sectional_lock";
  }
  if (
    /\b(?:multi[- ]day|day\s+1|day\s+2|multiple\s+sittings|two\s+sittings|morning\s+and\s+afternoon)\b/.test(
      lower
    )
  ) {
    return "multi_day_periods";
  }
  if (/\b(?:untimed|self[- ]paced|portfolio|take[- ]home)\b/.test(lower)) {
    return "untimed_log";
  }
  return fallback;
}

function detectStageKindFromText(
  text: string,
  modalities: QuestionModality[],
  timerMode: TimerMode
): StageKind {
  const lower = text.toLowerCase();
  if (timerMode === "per_module_adaptive") return "adaptive";
  if (
    modalities.includes("listening_audio") ||
    modalities.includes("speaking_recorded")
  ) {
    return "language_multimodal";
  }
  if (
    modalities.includes("oral_interview_viva") &&
    modalities.length === 1
  ) {
    return "oral_viva";
  }
  if (/\b(?:practical|clinical|osce|lab|skill\s+test)\b/.test(lower)) {
    return "practical_training";
  }
  const hasObjective = modalities.some(
    (m) =>
      m === "mcq_single" ||
      m === "mcq_multi_partial" ||
      m === "numerical_tolerance" ||
      m === "matrix_match"
  );
  const hasSubjective = modalities.some(
    (m) => m === "written_short" || m === "written_essay"
  );
  if (hasObjective && hasSubjective) return "hybrid";
  if (hasSubjective) return "subjective";
  return "objective";
}

function detectScoringFromText(
  text: string,
  defaults?: Partial<ScoringRules>
): ScoringRules {
  const lower = text.toLowerCase();

  let correctMarks = toFiniteOrDefault(defaults?.correct_marks, 1);
  const correctMatch = text.match(
    /(?:\+|plus\s+)?(\d+(?:\.\d+)?)\s*marks?\s*(?:for\s+each\s+correct|per\s+correct|awarded\s+for\s+correct)/i
  );
  if (correctMatch) {
    const n = Number(correctMatch[1]);
    if (Number.isFinite(n) && n > 0) correctMarks = n;
  }

  let wrongPenalty = toFiniteOrDefault(defaults?.wrong_penalty, 0);
  const wrongFrac = text.match(
    /(?:negative\s+marking|deduct(?:ed|ion)?|penalty)[^.\n]{0,50}?(1\s*\/\s*[2345]|one[- ](?:third|fourth|fifth|half))/i
  );
  if (wrongFrac) {
    const token = wrongFrac[1].toLowerCase().replace(/\s+/g, "");
    let ratio = 0;
    if (token === "1/2" || token.includes("half")) ratio = 0.5;
    else if (token === "1/3" || token.includes("third")) ratio = 1 / 3;
    else if (token === "1/4" || token.includes("fourth")) ratio = 0.25;
    else if (token === "1/5" || token.includes("fifth")) ratio = 0.2;
    if (ratio > 0) {
      wrongPenalty = Math.round(correctMarks * ratio * 1000) / 1000;
    }
  } else {
    const wrongNum =
      text.match(
        /(\d+(?:\.\d+)?)\s*marks?\s*(?:shall\s+be\s+|will\s+be\s+)?deducted\s*(?:for\s+)?(?:each\s+)?wrong/i
      ) ||
      text.match(
        /negative\s+marking\s*(?:of|:)?\s*-?\s*(\d+(?:\.\d+)?)/i
      ) ||
      text.match(/(?:-\s*(\d+(?:\.\d+)?)\s*(?:negative|for\s+wrong|wrong))/i);
    if (wrongNum) {
      const n = Number(wrongNum[1]);
      if (Number.isFinite(n) && n >= 0) wrongPenalty = n;
    }
  }

  let blankPenalty = toFiniteOrDefault(defaults?.blank_penalty, 0);
  const blankMatch = text.match(
    /(\d+(?:\.\d+)?)\s*marks?\s*(?:shall\s+be\s+|will\s+be\s+)?deducted\s*(?:for\s+)?(?:each\s+)?(?:unanswered|unattempted|blank|skipped)/i
  );
  if (blankMatch) {
    const n = Number(blankMatch[1]);
    if (Number.isFinite(n) && n >= 0) blankPenalty = n;
  } else if (
    wrongPenalty > 0 &&
    /(?:wrong\s+(?:and|or)\s+(?:unanswered|unattempted)|unanswered\s+(?:and|or)\s+wrong)/i.test(
      text
    )
  ) {
    blankPenalty = wrongPenalty;
  }

  let partialCreditRule: PartialCreditRule =
    defaults?.partial_credit_rule &&
    VALID_PARTIAL_CREDIT.has(defaults.partial_credit_rule)
      ? defaults.partial_credit_rule
      : "all_or_nothing";
  if (/\bproportional\s+partial|\bpartial\s+marks\s+per\s+option\b/i.test(lower)) {
    partialCreditRule = "proportional";
  } else if (/\bpartial\s+credit|subset\s+without\s+wrong\b/i.test(lower)) {
    partialCreditRule = "subset_no_wrong";
  }

  const isQualifyingOnly =
    defaults?.is_qualifying_only ??
    /\bqualifying\s+(?:only|in\s+nature|paper|section)\b/i.test(lower);

  let sectionalCutoff = defaults?.sectional_cutoff ?? null;
  const cutoffMatch = text.match(
    /sectional\s+cut-?off\s*(?:of|:)?\s*(\d+(?:\.\d+)?)/i
  );
  if (cutoffMatch) {
    sectionalCutoff = Number(cutoffMatch[1]);
  }

  let exemptionThreshold = defaults?.exemption_threshold ?? null;
  const exemptMatch = text.match(
    /exempt(?:ion)?\s*(?:threshold|at|above|marks|>=)?\s*[:\-]?\s*(\d+(?:\.\d+)?)/i
  );
  if (exemptMatch) {
    exemptionThreshold = Number(exemptMatch[1]);
  }

  let scaleTransform: ScaleTransform =
    defaults?.scale_transform &&
    VALID_SCALE_TRANSFORMS.has(defaults.scale_transform)
      ? defaults.scale_transform
      : "raw";
  let scaleMin: number | null = defaults?.scale_min ?? null;
  let scaleMax: number | null = defaults?.scale_max ?? null;

  if (/\bpercentile\b/i.test(lower)) {
    scaleTransform = "percentile";
    scaleMin = scaleMin ?? 0;
    scaleMax = scaleMax ?? 100;
  } else if (/\bstanine\b/i.test(lower)) {
    scaleTransform = "stanine";
    scaleMin = scaleMin ?? 1;
    scaleMax = scaleMax ?? 9;
  } else if (/\bband\s*(?:score|0|9)\b|\bscaled\s+band\b/i.test(lower)) {
    scaleTransform = "scaled_band";
  } else if (/\bcomposite\s+score\b|\bscaled\s+score\b/i.test(lower)) {
    scaleTransform = "composite";
  }

  return {
    correct_marks: correctMarks,
    wrong_penalty: wrongPenalty,
    blank_penalty: blankPenalty,
    partial_credit_rule: partialCreditRule,
    numerical_tolerance: defaults?.numerical_tolerance ?? 0.01,
    is_qualifying_only: Boolean(isQualifyingOnly),
    sectional_cutoff: sectionalCutoff,
    exemption_threshold: exemptionThreshold,
    scale_transform: scaleTransform,
    scale_min: scaleMin,
    scale_max: scaleMax,
    adaptive_routing: defaults?.adaptive_routing ?? null,
  };
}


function extractCandidateSectionTitles(text: string): string[] {
  const titles: string[] = [];
  const pushUnique = (raw: string) => {
    const clean = raw
      .replace(/^[#*\-•\d.)\s]+/, "")
      .replace(/[:\-–—\s]+$/, "")
      .replace(/\([^)]*\)/g, "")
      .trim();
    if (clean.length < 3 || clean.length > 72) return;
    if (
      /^(?:note|eligibility|duration|negative\s+marking|instructions?|general)$/i.test(
        clean
      )
    ) {
      return;
    }
    if (!titles.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      titles.push(clean);
    }
  };

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const headingMatch = trimmed.match(
      /^(?:#{1,4}\s*)?(?:Part|Paper|Section|Module|Subject|Unit|Component)\s+[A-Z0-9IVX]+\s*[:\-–—.]?\s*(.*)$/i
    );
    if (headingMatch) {
      pushUnique(headingMatch[1] ? `${headingMatch[0]}` : trimmed);
      continue;
    }

    const bulletMatch = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (bulletMatch) {
      const candidate = bulletMatch[1].split(/[:\-–—]/)[0].trim();
      if (candidate.split(/\s+/).length <= 7) {
        pushUnique(candidate);
      }
    }
  }

  return titles.slice(0, 10);
}

function parseSourceUrls(rawInput: string): {
  tokens: string[];
  truncatedCount: number;
} {
  const seen = new Set<string>();
  const validOrAttempted: string[] = [];
  for (const part of rawInput.split(/[\s,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    validOrAttempted.push(trimmed);
  }
  const tokens = validOrAttempted.slice(0, 5);
  return {
    tokens,
    truncatedCount: Math.max(0, validOrAttempted.length - tokens.length),
  };
}

function buildDeterministicExamBlueprint(input: {
  examName: string;
  sourceUrl: string | null;
  combinedText: string;
  manualConfig: ManualBlueprintConfig;
}): ExamBlueprintDraft {
  const { examName, sourceUrl, combinedText, manualConfig } = input;
  const today = todayIsoDate();
  // Run date & official milestone extraction on raw text BEFORE administrative noise stripping
  const extractedDates = extractDatesFromText(combinedText);
  const officialDates = extractOfficialDateMilestones(combinedText);
  const cleanedText = stripAdministrativeNoiseLines(combinedText);

  const targetDate =
    manualConfig.targetDate ||
    (extractedDates.length > 0
      ? extractedDates[extractedDates.length - 1]
      : addDaysIso(today, 90));
  const dailyMinutes = Math.min(
    720,
    Math.max(15, toFiniteOrDefault(manualConfig.dailyMinutes, 120))
  );

  const includeCurrentAffairs =
    typeof manualConfig.includeCurrentAffairs === "boolean"
      ? manualConfig.includeCurrentAffairs
      : isCurrentAffairsCue(cleanedText);

  const detectedDefaultTimer = detectTimerModeFromText(
    cleanedText,
    manualConfig.timerMode || "combined"
  );
  const detectedGlobalModalities =
    manualConfig.defaultModalities && manualConfig.defaultModalities.length > 0
      ? manualConfig.defaultModalities
      : detectModalitiesFromText(cleanedText, ["mcq_single"]);
  const baseScoring = detectScoringFromText(
    cleanedText,
    manualConfig.defaultScoring
  );

  // Detect stage cues structurally without matching any specific exam name
  const stageBlocks: { title: string; snippet: string }[] = [];
  const stageRegex =
    /(?:^|\n)\s*(?:#{1,4}\s*)?(?:Stage|Tier|Phase|Round|Level)\s+(?:[IVX0-9]+|[A-Z])(?:\s*[:\-–—.]\s*([^\n]+))?/gi;
  const matches = Array.from(cleanedText.matchAll(stageRegex));

  if (matches.length > 0) {
    for (let i = 0; i < Math.min(matches.length, 6); i++) {
      const m = matches[i];
      const start = m.index ?? 0;
      const end =
        i + 1 < matches.length && matches[i + 1].index !== undefined
          ? matches[i + 1].index!
          : cleanedText.length;
      const snippet = cleanedText.slice(start, end);
      const headerLine = m[0].replace(/^\s*#{1,4}\s*/, "").trim();
      stageBlocks.push({
        title: headerLine.slice(0, 72) || `Stage ${i + 1}`,
        snippet,
      });
    }
  } else {
    const requestedStageCount = Math.min(
      6,
      Math.max(1, toFiniteOrDefault(manualConfig.stageCount, 1))
    );
    for (let i = 0; i < requestedStageCount; i++) {
      stageBlocks.push({
        title:
          requestedStageCount === 1
            ? "Stage 1 — Core Assessment"
            : `Stage ${i + 1}`,
        snippet: cleanedText,
      });
    }
    // If positive oral/interview cue is explicitly present in brochure text alongside written/objective text and user didn't lock stageCount, add Stage 2 Interview/Viva
    if (
      !manualConfig.stageCount &&
      hasPositiveOralCue(cleanedText) &&
      stageBlocks.length === 1
    ) {
      stageBlocks.push({
        title: "Stage 2 — Oral Interview / Viva",
        snippet: "oral interview viva personality panel assessment",
      });
    }
  }

  const candidateSections = extractCandidateSectionTitles(cleanedText);
  const manualSections = (manualConfig.sectionNames || [])
    .map((s) => s.trim())
    .filter(Boolean);

  const stages: BlueprintStageDraft[] = stageBlocks.map((sb, sIdx) => {
    const stageModalities = detectModalitiesFromText(
      sb.snippet,
      detectedGlobalModalities
    );
    const stageTimer =
      manualConfig.timerMode ||
      detectTimerModeFromText(sb.snippet, detectedDefaultTimer);
    const requestedKind = manualConfig.stageKinds?.[sIdx];
    const stageKind =
      requestedKind && VALID_STAGE_KINDS.has(requestedKind)
        ? requestedKind
        : detectStageKindFromText(sb.snippet, stageModalities, stageTimer);

    const durMatch = sb.snippet.match(
      /(?:duration|time(?:\s+limit|\s+allotted)?)\s*[:\-]?\s*(\d{1,4})\s*(?:minutes|mins?)\b/i
    );
    const hrMatch = sb.snippet.match(
      /(?:duration|time(?:\s+limit|\s+allotted)?)\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i
    );
    const stageDuration = durMatch
      ? Number(durMatch[1])
      : hrMatch
        ? Math.round(Number(hrMatch[1]) * 60)
        : stageKind === "oral_viva"
          ? 30
          : 120;

    const qualMatch = sb.snippet.match(
      /qualifying\s*(?:min|minimum|score|marks)?\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*%/i
    );
    const ratioMatch =
      sb.snippet.match(/\b1\s*:\s*(\d+)\b/i) ??
      cleanedText.match(/\bshortlist(?:ed)?[^.\n]{0,40}\b1\s*:\s*(\d+)\b/i) ??
      cleanedText.match(/\b1\s*:\s*(\d+)\s*(?:ratio|shortlist|candidates)\b/i);
    const stageScoring = detectScoringFromText(sb.snippet, baseScoring);
    const gateRules: GateRules = {
      qualifying_min_percent: qualMatch ? Number(qualMatch[1]) : null,
      shortlist_ratio: ratioMatch ? Number(ratioMatch[1]) : null,
      counts_toward_merit: !stageScoring.is_qualifying_only,
      exemption_threshold: stageScoring.exemption_threshold ?? null,
    };

    const stageSpecificSections =
      stageBlocks.length > 1
        ? extractCandidateSectionTitles(sb.snippet)
        : candidateSections;

    let sectionTitles =
      manualSections.length > 0 && sIdx === 0
        ? manualSections
        : stageSpecificSections.length > 0
          ? stageSpecificSections
          : stageKind === "oral_viva"
            ? ["Oral Defense & Panel Assessment"]
            : stageKind === "language_multimodal"
              ? ["Reading & Comprehension", "Listening", "Writing", "Speaking"]
              : ["Core Theory & Concepts", "Applied Problem Solving"];

    if (
      includeCurrentAffairs &&
      sIdx === 0 &&
      !sectionTitles.some((t) => isCurrentAffairsCue(t))
    ) {
      sectionTitles = [...sectionTitles, "Current Affairs & Contemporary Issues"];
    }

    const perSecDuration = Math.max(
      15,
      Math.round(stageDuration / Math.max(1, sectionTitles.length))
    );

    const sections: BlueprintSectionDraft[] = sectionTitles.map((secTitle) => {
      const secMods = detectModalitiesFromText(secTitle, stageModalities);
      const secCa = isCurrentAffairsCue(secTitle);
      const secScoring: ScoringRules = {
        ...stageScoring,
        ...(stageTimer === "per_module_adaptive" && !stageScoring.adaptive_routing
          ? {
              adaptive_routing: {
                upper_threshold_fraction: 0.72,
                lower_threshold_fraction: 0.42,
              },
            }
          : {}),
      };

      const domain = inferDomainFromText(
        `${examName} ${secTitle}`,
        manualConfig.domainCategory || "other"
      );

      return {
        title: secTitle,
        modalities: secMods,
        question_count: secMods.includes("written_essay") ? 2 : 25,
        marks_weight: 50,
        section_duration_minutes:
          stageTimer === "strict_sectional_lock" ||
          stageTimer === "per_module_adaptive"
            ? perSecDuration
            : null,
        scoring_rules: secScoring,
        is_optional: false,
        is_exempt: false,
        subject_mapping: {
          mode: "create",
          existing_subject_id: null,
          new_subject_title: secCa
            ? `${examName} — Current Affairs`
            : secTitle,
          new_subject_objective: secCa
            ? `Track daily news, issue threads, and verified recall for ${examName}.`
            : `Master ${secTitle} for ${examName}.`,
          domain_category: secCa ? "legal" : domain,
          is_current_affairs: secCa,
          syllabus_excerpt: "",
        },
      };
    });

    const stageDate =
      extractedDates[sIdx] ||
      addDaysIso(
        targetDate,
        -Math.max(0, (stageBlocks.length - 1 - sIdx) * 21)
      );

    return {
      title: sb.title,
      stage_kind: stageKind,
      stage_date: stageDate,
      duration_minutes: stageDuration,
      timer_mode: stageTimer,
      gate_rules: gateRules,
      sections,
    };
  });

  const totalPrepDays = Math.max(
    7,
    Math.round(
      (Date.parse(`${targetDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
        86400000
    ) || 60
  );
  const phase1Date = addDaysIso(today, Math.min(7, Math.max(2, Math.floor(totalPrepDays * 0.1))));
  const phase2Date = addDaysIso(today, Math.max(10, Math.floor(totalPrepDays * 0.35)));
  const phase3Date = addDaysIso(today, Math.max(18, Math.floor(totalPrepDays * 0.7)));
  const phase4Date = addDaysIso(today, Math.max(21, totalPrepDays - 10));

  const roadmapPhases: BlueprintMilestoneDraft[] = [
    {
      title: "Phase 1 — Diagnose: Baseline Cold Mock & Right/Wrong/Blank Audit",
      event_date: phase1Date,
      date_end: null,
      badge_type: "milestone",
      stage_index: 0,
    },
  ];
  if (phase2Date < targetDate && phase2Date > phase1Date) {
    roadmapPhases.push({
      title: "Phase 2 — Build: Core Drills, Problem Sets & CA Note Cadence",
      event_date: phase2Date,
      date_end: null,
      badge_type: "milestone",
      stage_index: 0,
    });
  }
  if (phase3Date < targetDate && phase3Date > phase2Date) {
    roadmapPhases.push({
      title: "Phase 3 — Test: Weekly Timed Mocks & Time-Split Calibration",
      event_date: phase3Date,
      date_end: null,
      badge_type: "milestone",
      stage_index: 0,
    });
  }
  if (phase4Date < targetDate && phase4Date > phase3Date) {
    roadmapPhases.push({
      title: "Phase 4 — Final Lap: Error Log Revision, CA Digest & Light Mocks",
      event_date: phase4Date,
      date_end: null,
      badge_type: "milestone",
      stage_index: 0,
    });
  }

  const stageMilestones: BlueprintMilestoneDraft[] = stages.map((st, idx) => ({
    title: `${st.title} Assessment`,
    event_date: st.stage_date || targetDate,
    date_end: null,
    badge_type: "expected" as MilestoneBadgeType,
    stage_index: idx,
  }));

  const extraMilestones: BlueprintMilestoneDraft[] = [];
  const appCloseMilestone = officialDates.find(
    (m) => m.title === "Application Window Closes"
  );
  if (appCloseMilestone && appCloseMilestone.event_date >= today) {
    const rawBuffer = addDaysIso(appCloseMilestone.event_date, -7);
    const bufferDate = rawBuffer >= today ? rawBuffer : today;
    extraMilestones.push({
      title: "Application Buffer (Finish 7d Early)",
      event_date: bufferDate,
      date_end: null,
      badge_type: "milestone",
      stage_index: 0,
    });
  }
  if (totalPrepDays >= 60) {
    const freezeDate = addDaysIso(targetDate, -35);
    if (freezeDate >= today) {
      extraMilestones.push({
        title: "Reference Book Freeze — Switch to Mocks & Notes Only",
        event_date: freezeDate,
        date_end: null,
        badge_type: "milestone",
        stage_index: 0,
      });
    }
  }
  if (totalPrepDays >= 21) {
    const admitCheckDate = addDaysIso(targetDate, -10);
    if (admitCheckDate >= today) {
      extraMilestones.push({
        title: "Expected Admit Card Check",
        event_date: admitCheckDate,
        date_end: null,
        badge_type: "expected",
        stage_index: 0,
      });
    }
  }

  const seenMilestoneKeys = new Set<string>();
  const milestones: BlueprintMilestoneDraft[] = [
    ...roadmapPhases,
    ...officialDates,
    ...extraMilestones,
    ...stageMilestones,
  ]
    .sort((a, b) => a.event_date.localeCompare(b.event_date))
    .filter((m) => {
      const key = `${m.title.trim().toLowerCase()}::${m.event_date}`;
      if (seenMilestoneKeys.has(key)) return false;
      seenMilestoneKeys.add(key);
      return true;
    });

  const caWindowEnd = manualConfig.currentAffairsWindowEnd || targetDate;
  const caWindowStart =
    manualConfig.currentAffairsWindowStart ||
    addDaysIso(caWindowEnd, hasAnnualCaWindowCue(combinedText) ? -365 : -180);

  const detectedThemes = extractCaThemesFromText(cleanedText);
  const defaultThemes =
    manualConfig.currentAffairsThemes &&
    manualConfig.currentAffairsThemes.length > 0
      ? manualConfig.currentAffairsThemes
      : detectedThemes.length > 0
        ? detectedThemes
        : [
            "Policy & Governance",
            "Economy & Finance",
            "Science & Technology",
            "Environment & Ecology",
            "International Affairs",
          ];

  const defaultPublications =
    manualConfig.currentAffairsPublications &&
    manualConfig.currentAffairsPublications.length > 0
      ? manualConfig.currentAffairsPublications
      : ["Primary Daily", "Editorial Digest"];

  const scopeNotes = extractUniversalScopeNotes(cleanedText, totalPrepDays);
  const extractedNotes =
    scopeNotes.length > 0
      ? scopeNotes
      : sourceUrl
        ? [`Synthesized structure from ${sourceUrl}`]
        : combinedText.trim()
          ? ["Synthesized structure from provided pattern/brochure text."]
          : ["Editable universal template generated from manual parameters."];

  return {
    examName,
    objectiveStatement:
      manualConfig.objectiveStatement?.trim() ||
      `Master all stages, section formats, and verified concepts for ${examName}.`,
    targetDate,
    dailyMinutes,
    includeCurrentAffairs,
    currentAffairsConfig: {
      window_start: includeCurrentAffairs ? caWindowStart : null,
      window_end: includeCurrentAffairs ? caWindowEnd : null,
      themes: includeCurrentAffairs ? defaultThemes : [],
      publications: includeCurrentAffairs ? defaultPublications : [],
      cadence: "daily",
    },
    stages,
    milestones,
    extractedNotes,
    sourceSummary: {
      sourceUrl,
      extractedChars: combinedText.length,
      parserMode: "deterministic",
    },
  };
}

function tryParseJsonObject<T>(raw: string): T | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeAiBlueprint(
  raw: Partial<ExamBlueprintDraft>,
  fallback: ExamBlueprintDraft
): ExamBlueprintDraft {
  if (!Array.isArray(raw.stages) || raw.stages.length === 0) {
    return fallback;
  }

  const normalizedStages: BlueprintStageDraft[] = raw.stages
    .slice(0, 8)
    .map((st, sIdx): BlueprintStageDraft => {
      const fbStage = fallback.stages[sIdx] ?? fallback.stages[0];
      const stageKind: StageKind =
        st?.stage_kind && VALID_STAGE_KINDS.has(st.stage_kind)
          ? st.stage_kind
          : fbStage.stage_kind;
      const timerMode: TimerMode =
        st?.timer_mode && VALID_TIMER_MODES.has(st.timer_mode)
          ? st.timer_mode
          : fbStage.timer_mode;

      const rawSections = Array.isArray(st?.sections) ? st.sections : [];
      const sections: BlueprintSectionDraft[] = (
        rawSections.length > 0 ? rawSections.slice(0, 12) : fbStage.sections
      ).map((sec, secIdx): BlueprintSectionDraft => {
        const fbSec = fbStage.sections[secIdx] ?? fbStage.sections[0];
        const modalities = Array.isArray(sec?.modalities)
          ? sec.modalities.filter((m): m is QuestionModality =>
              VALID_MODALITIES.has(m)
            )
          : [];
        const sr = (sec?.scoring_rules ?? {}) as Partial<ScoringRules>;
        const partialRule: PartialCreditRule =
          sr.partial_credit_rule &&
          VALID_PARTIAL_CREDIT.has(sr.partial_credit_rule)
            ? sr.partial_credit_rule
            : fbSec.scoring_rules.partial_credit_rule ?? "all_or_nothing";
        const scaleTransform: ScaleTransform =
          sr.scale_transform && VALID_SCALE_TRANSFORMS.has(sr.scale_transform)
            ? sr.scale_transform
            : fbSec.scoring_rules.scale_transform ?? "raw";

        const mapRaw = (sec?.subject_mapping ??
          {}) as Partial<BlueprintSubjectMappingDraft>;
        const secTitle =
          typeof sec?.title === "string" && sec.title.trim()
            ? sec.title.trim()
            : fbSec.title;
        const isCa =
          typeof mapRaw.is_current_affairs === "boolean"
            ? mapRaw.is_current_affairs
            : isCurrentAffairsCue(secTitle);

        return {
          title: secTitle,
          modalities: modalities.length > 0 ? modalities : fbSec.modalities,
          question_count: toFiniteOrNull(sec?.question_count),
          marks_weight: toFiniteOrNull(sec?.marks_weight),
          section_duration_minutes: toFiniteOrNull(
            sec?.section_duration_minutes
          ),
          scoring_rules: {
            correct_marks: toFiniteOrDefault(
              sr.correct_marks,
              fbSec.scoring_rules.correct_marks
            ),
            wrong_penalty: Math.max(
              0,
              toFiniteOrDefault(
                sr.wrong_penalty,
                fbSec.scoring_rules.wrong_penalty
              )
            ),
            blank_penalty: Math.max(
              0,
              toFiniteOrDefault(
                sr.blank_penalty,
                fbSec.scoring_rules.blank_penalty
              )
            ),
            partial_credit_rule: partialRule,
            numerical_tolerance: toFiniteOrDefault(
              sr.numerical_tolerance,
              fbSec.scoring_rules.numerical_tolerance ?? 0.01
            ),
            is_qualifying_only: Boolean(sr.is_qualifying_only),
            sectional_cutoff: toFiniteOrNull(sr.sectional_cutoff),
            exemption_threshold: toFiniteOrNull(sr.exemption_threshold),
            scale_transform: scaleTransform,
            scale_min: toFiniteOrNull(sr.scale_min),
            scale_max: toFiniteOrNull(sr.scale_max),
            adaptive_routing:
              sr.adaptive_routing &&
              typeof sr.adaptive_routing === "object" &&
              typeof sr.adaptive_routing.upper_threshold_fraction ===
                "number" &&
              typeof sr.adaptive_routing.lower_threshold_fraction === "number"
                ? {
                    upper_threshold_fraction:
                      sr.adaptive_routing.upper_threshold_fraction,
                    lower_threshold_fraction:
                      sr.adaptive_routing.lower_threshold_fraction,
                  }
                : fbSec.scoring_rules.adaptive_routing ?? null,
          },
          is_optional: Boolean(sec?.is_optional),
          is_exempt: Boolean(sec?.is_exempt),
          subject_mapping: {
            mode:
              mapRaw.mode === "link" || mapRaw.mode === "none"
                ? mapRaw.mode
                : "create",
            existing_subject_id:
              typeof mapRaw.existing_subject_id === "string"
                ? mapRaw.existing_subject_id
                : null,
            new_subject_title:
              typeof mapRaw.new_subject_title === "string" &&
              mapRaw.new_subject_title.trim()
                ? mapRaw.new_subject_title.trim()
                : secTitle,
            new_subject_objective:
              typeof mapRaw.new_subject_objective === "string" &&
              mapRaw.new_subject_objective.trim()
                ? mapRaw.new_subject_objective.trim()
                : `Master ${secTitle} for ${raw.examName || fallback.examName}.`,
            domain_category: isValidDomain(mapRaw.domain_category)
              ? mapRaw.domain_category
              : inferDomainFromText(secTitle, fbSec.subject_mapping.domain_category),
            is_current_affairs: isCa,
            syllabus_excerpt:
              typeof mapRaw.syllabus_excerpt === "string"
                ? mapRaw.syllabus_excerpt.trim()
                : "",
          },
        };
      });

      const gr = (st?.gate_rules ?? {}) as GateRules;
      return {
        title:
          typeof st?.title === "string" && st.title.trim()
            ? st.title.trim()
            : fbStage.title,
        stage_kind: stageKind,
        stage_date:
          typeof st?.stage_date === "string" && st.stage_date.trim()
            ? st.stage_date.trim()
            : fbStage.stage_date,
        duration_minutes:
          toFiniteOrNull(st?.duration_minutes) ?? fbStage.duration_minutes,
        timer_mode: timerMode,
        gate_rules: {
          qualifying_min_percent: toFiniteOrNull(gr.qualifying_min_percent),
          shortlist_ratio: toFiniteOrNull(gr.shortlist_ratio),
          counts_toward_merit:
            typeof gr.counts_toward_merit === "boolean"
              ? gr.counts_toward_merit
              : true,
          exemption_threshold: toFiniteOrNull(gr.exemption_threshold),
        },
        sections,
      };
    });

  const milestones: BlueprintMilestoneDraft[] =
    Array.isArray(raw.milestones) && raw.milestones.length > 0
      ? raw.milestones
          .filter(
            (m): m is BlueprintMilestoneDraft =>
              Boolean(m && typeof m.title === "string" && m.title.trim())
          )
          .slice(0, 15)
          .map((m) => ({
            title: m.title.trim(),
            event_date:
              typeof m.event_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.event_date)
                ? m.event_date
                : fallback.targetDate || todayIsoDate(),
            date_end:
              typeof m.date_end === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.date_end)
                ? m.date_end
                : null,
            badge_type: VALID_BADGE_TYPES.has(m.badge_type)
              ? m.badge_type
              : "milestone",
            stage_index:
              typeof m.stage_index === "number" &&
              Number.isInteger(m.stage_index) &&
              m.stage_index >= 0 &&
              m.stage_index < normalizedStages.length
                ? m.stage_index
                : null,
          }))
      : fallback.milestones;

  const includeCA =
    typeof raw.includeCurrentAffairs === "boolean"
      ? raw.includeCurrentAffairs
      : normalizedStages.some((st) =>
          st.sections.some((sec) => sec.subject_mapping.is_current_affairs)
        ) || fallback.includeCurrentAffairs;

  const caCfg = raw.currentAffairsConfig;
  return {
    examName:
      typeof raw.examName === "string" && raw.examName.trim()
        ? raw.examName.trim()
        : fallback.examName,
    objectiveStatement:
      typeof raw.objectiveStatement === "string" &&
      raw.objectiveStatement.trim()
        ? raw.objectiveStatement.trim()
        : fallback.objectiveStatement,
    targetDate:
      typeof raw.targetDate === "string" && raw.targetDate.trim()
        ? raw.targetDate.trim()
        : fallback.targetDate,
    dailyMinutes: Math.min(
      720,
      Math.max(15, toFiniteOrDefault(raw.dailyMinutes, fallback.dailyMinutes))
    ),
    includeCurrentAffairs: includeCA,
    currentAffairsConfig: {
      window_start:
        caCfg?.window_start ?? fallback.currentAffairsConfig.window_start,
      window_end: caCfg?.window_end ?? fallback.currentAffairsConfig.window_end,
      themes:
        Array.isArray(caCfg?.themes) && caCfg.themes.length > 0
          ? caCfg.themes.filter((t) => typeof t === "string" && t.trim())
          : fallback.currentAffairsConfig.themes,
      publications:
        Array.isArray(caCfg?.publications) && caCfg.publications.length > 0
          ? caCfg.publications.filter((p) => typeof p === "string" && p.trim())
          : fallback.currentAffairsConfig.publications,
      cadence:
        caCfg?.cadence === "weekly" || caCfg?.cadence === "monthly"
          ? caCfg.cadence
          : "daily",
    },
    stages: normalizedStages,
    milestones,
    extractedNotes: Array.isArray(raw.extractedNotes)
      ? raw.extractedNotes.filter((n) => typeof n === "string" && n.trim())
      : fallback.extractedNotes,
    sourceSummary: {
      ...fallback.sourceSummary,
      parserMode: "ai",
    },
  };
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      let examName = "";
      let sourceUrl = "";
      let brochureText = "";
      let manualConfig: ManualBlueprintConfig = {};
      let useAi = true;
      let uploadedFileText = "";
      const extractionNotices: string[] = [];

      async function extractPdfTextSafely(
        pdfBuffer: Buffer,
        label: string
      ): Promise<{ text: string; notice: string | null }> {
        if (!pdfBuffer || pdfBuffer.byteLength === 0) {
          return { text: "", notice: `${label} was empty (0 bytes).` };
        }
        const canVisionOcr = await hasConfiguredApiKey();
        const ocrFallback = canVisionOcr ? "gemini_vision" : "tesseract_local";
        let text = "";
        try {
          const pdfRes = await processPdfBuffer(pdfBuffer, {
            languageMode: "bilingual",
            ocrFallback,
            title: examName || label,
            geminiOcrFn: canVisionOcr
              ? async (base64Data: string, mimeType: string) =>
                  aiProvider.ocrImageToMarkdown({
                    base64Data,
                    mimeType,
                    purpose: "source_page",
                    subjectTitle: examName || label,
                    domain: manualConfig.domainCategory || "other",
                  })
              : undefined,
          });
          text = pdfRes.rawText.trim();
        } catch {
          text = "";
        }

        if (!text) {
          try {
            text = (await extractPdfToMarkdown(pdfBuffer)).trim();
          } catch {
            text = "";
          }
        }

        if (!text) {
          return {
            text: "",
            notice: canVisionOcr
              ? `${label} appears to be a scanned image PDF whose embedded image could not be OCR'd automatically; review the drafted template or paste key rules manually.`
              : `${label} appears to be a scanned image PDF with no selectable text layer. Configure an AI Vision key in Settings for automatic OCR or paste key exam details.`,
          };
        }
        return { text, notice: null };
      }

      const contentType = req.headers.get("content-type") || "";
      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        examName = String(formData.get("examName") || "").trim();
        sourceUrl = String(formData.get("sourceUrl") || "").trim();
        brochureText = String(formData.get("brochureText") || "").trim();
        useAi = formData.get("useAi") !== "false";

        const rawManual = formData.get("manualConfig");
        if (typeof rawManual === "string" && rawManual.trim()) {
          try {
            manualConfig = JSON.parse(rawManual) as ManualBlueprintConfig;
          } catch {
            return NextResponse.json(
              { error: "Invalid manualConfig JSON." },
              { status: 400 }
            );
          }
        }

        const file = formData.get("file");
        if (file instanceof File && file.size > 0) {
          const uploadInfo = validateIngestUpload(file);
          const buffer = Buffer.from(await file.arrayBuffer());
          if (uploadInfo.kind === "pdf") {
            const pdfExtract = await extractPdfTextSafely(
              buffer,
              file.name || "Uploaded PDF"
            );
            uploadedFileText = pdfExtract.text;
            if (pdfExtract.notice) {
              extractionNotices.push(pdfExtract.notice);
            }
          } else if (uploadInfo.kind === "doc") {
            uploadedFileText = await extractDocxToMarkdown(buffer);
          } else if (uploadInfo.kind === "text") {
            uploadedFileText = buffer.toString("utf-8").trim();
          } else {
            if (!(await hasConfiguredApiKey())) {
              return NextResponse.json(
                {
                  error:
                    "Image brochure OCR requires a configured AI provider key in Settings, or upload a PDF/TXT/MD brochure.",
                },
                { status: 400 }
              );
            }
            uploadedFileText = await extractImageViaOcr({
              buffer,
              mimeType: uploadInfo.mimeType,
              subjectTitle: examName || "Exam Brochure",
              domain: manualConfig.domainCategory || "other",
            });
          }
        }
      } else {
        const body = (await req.json()) as {
          examName?: string;
          sourceUrl?: string;
          brochureText?: string;
          manualConfig?: ManualBlueprintConfig;
          useAi?: boolean;
        };
        examName = typeof body.examName === "string" ? body.examName.trim() : "";
        sourceUrl =
          typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : "";
        brochureText =
          typeof body.brochureText === "string" ? body.brochureText.trim() : "";
        manualConfig =
          body.manualConfig && typeof body.manualConfig === "object"
            ? body.manualConfig
            : {};
        useAi = body.useAi !== false;
      }

      let fetchedUrlTitle = "";
      let fetchedUrlMarkdown = "";
      let resolvedSourceUrl: string | null = null;
      if (sourceUrl) {
        const { tokens: urlTokens, truncatedCount } = parseSourceUrls(sourceUrl);
        if (truncatedCount > 0) {
          extractionNotices.push(
            `Processed first 5 URLs (${truncatedCount} additional URL${truncatedCount === 1 ? "" : "s"} skipped).`
          );
        }

        const fetchedPagesMarkdown: string[] = [];
        const succeededUrls: string[] = [];
        const urlErrors: string[] = [];

        for (const urlToken of urlTokens) {
          try {
            const safeUrl = await assertSafeExternalUrl(urlToken);
            const looksLikePdfUrl = /\.pdf(?:$|\?)/i.test(safeUrl.pathname);

            if (looksLikePdfUrl) {
              if (!uploadedFileText || urlTokens.length > 1) {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 15000);
                try {
                  const res = await fetch(safeUrl.toString(), {
                    signal: controller.signal,
                    headers: {
                      "User-Agent":
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudyStudio/1.0 (+local-reader)",
                      Accept: "application/pdf,*/*;q=0.8",
                    },
                  });
                  if (!res.ok) {
                    throw new Error(`PDF URL returned HTTP ${res.status}`);
                  }
                  const pdfBytes = Buffer.from(await res.arrayBuffer());
                  if (pdfBytes.byteLength > 25 * 1024 * 1024) {
                    throw new Error("Remote PDF exceeded 25 MB limit.");
                  }
                  const pdfExtract = await extractPdfTextSafely(
                    pdfBytes,
                    safeUrl.hostname
                  );
                  const pdfTitle = decodeURIComponent(
                    safeUrl.pathname.split("/").pop() || "PDF Notification"
                  ).replace(/\.pdf$/i, "");
                  if (!fetchedUrlTitle && pdfTitle) {
                    fetchedUrlTitle = pdfTitle;
                  }
                  if (pdfExtract.text) {
                    fetchedPagesMarkdown.push(pdfExtract.text);
                  }
                  if (pdfExtract.notice) {
                    extractionNotices.push(pdfExtract.notice);
                  }
                  succeededUrls.push(safeUrl.toString());
                } finally {
                  clearTimeout(timer);
                }
              }
            } else {
              const page = await extractWebsiteToMarkdown(urlToken);
              if (!fetchedUrlTitle && page.title) {
                fetchedUrlTitle = page.title;
              }
              if (page.markdown.trim()) {
                fetchedPagesMarkdown.push(page.markdown.trim());
              }
              succeededUrls.push(page.finalUrl || safeUrl.toString());
            }
          } catch (err) {
            const msg =
              err instanceof Error
                ? err.message
                : "Failed to validate or fetch sourceUrl.";
            urlErrors.push(msg);
            extractionNotices.push(`Note on URL fetch (${urlToken}: ${msg}).`);
          }
        }

        fetchedUrlMarkdown = fetchedPagesMarkdown.join("\n\n---\n\n");
        resolvedSourceUrl =
          succeededUrls.length > 0
            ? succeededUrls.join(", ")
            : urlTokens[0] || null;

        if (
          urlTokens.length > 0 &&
          fetchedPagesMarkdown.length === 0 &&
          urlErrors.length > 0 &&
          !examName &&
          !uploadedFileText &&
          !brochureText
        ) {
          return NextResponse.json({ error: urlErrors[0] }, { status: 400 });
        }
      }

      const combinedText = [brochureText, uploadedFileText, fetchedUrlMarkdown]
        .filter((s) => s && s.trim().length > 0)
        .join("\n\n---\n\n")
        .trim();

      const hasManual = Object.keys(manualConfig).length > 0;
      if (!examName && !combinedText && !hasManual) {
        return NextResponse.json(
          {
            error:
              extractionNotices[0] ||
              "Provide an exam name, brochure URL, brochure text/file, or manual configuration.",
          },
          { status: 400 }
        );
      }

      const resolvedName =
        examName || fetchedUrlTitle || "Custom Assessment Track";

      const deterministic = buildDeterministicExamBlueprint({
        examName: resolvedName,
        sourceUrl: resolvedSourceUrl,
        combinedText,
        manualConfig,
      });
      if (extractionNotices.length > 0) {
        deterministic.extractedNotes = [
          ...extractionNotices,
          ...deterministic.extractedNotes,
        ];
      }

      if (!useAi || !(await hasConfiguredApiKey())) {
        return NextResponse.json({
          blueprint: deterministic,
          usedAi: false,
          extractedTextPreview: combinedText.slice(0, 600),
        });
      }

      try {
        const cleanedForAi = stripAdministrativeNoiseLines(combinedText);
        const systemInstruction = `You are a universal assessment & exam architect inside Study Studio.
Compose ANY exam or structured assessment dynamically from these 6 universal primitives (NEVER rely on fixed exam templates):
1. Stages: stage_kind in ('objective'|'subjective'|'hybrid'|'adaptive'|'language_multimodal'|'oral_viva'|'practical_training')
2. GateRules: qualifying_min_percent, shortlist_ratio, counts_toward_merit, exemption_threshold
3. TimerMode: ('combined'|'strict_sectional_lock'|'per_module_adaptive'|'multi_day_periods'|'untimed_log')
4. Modalities (array per section): ('mcq_single'|'mcq_multi_partial'|'numerical_tolerance'|'passage_case_set'|'matrix_match'|'written_short'|'written_essay'|'listening_audio'|'speaking_recorded'|'oral_interview_viva')
5. Algebraic ScoringRules per section: correct_marks, wrong_penalty, blank_penalty, partial_credit_rule ('all_or_nothing'|'exact'|'subset_no_wrong'|'proportional'), numerical_tolerance, is_qualifying_only, sectional_cutoff, exemption_threshold, scale_transform ('raw'|'scaled_band'|'composite'|'percentile'|'stanine'), scale_min, scale_max, adaptive_routing
6. Temporal Current Affairs stream: includeCurrentAffairs boolean + window_start, window_end, themes, publications, cadence when current events / awareness is tested.

Decompose every section into a concrete Subject mapping (domain_category in 'medical'|'legal'|'infra'|'grooming_fashion'|'motor_skills_sports'|'philosophical_stories'|'other', is_current_affairs boolean).`;

        const prompt = [
          `Target Assessment / Exam Name: ${resolvedName}`,
          resolvedSourceUrl ? `Source URLs: ${resolvedSourceUrl}` : "",
          hasManual
            ? `Manual Parameters: ${JSON.stringify(manualConfig)}`
            : "",
          cleanedForAi
            ? `Extracted Brochure / Notification Text:\n${cleanedForAi.slice(0, 14000)}`
            : "No brochure text was pasted — synthesize a faithful, practical multi-primitive blueprint from the exam name and parameters.",
        ]
          .filter(Boolean)
          .join("\n\n");

        const rawJson = await completeStructuredJson({
          systemInstruction,
          prompt,
          jsonDescription: `{
  "examName": "string",
  "objectiveStatement": "string",
  "targetDate": "YYYY-MM-DD|null",
  "dailyMinutes": number,
  "includeCurrentAffairs": boolean,
  "currentAffairsConfig": {
    "window_start": "YYYY-MM-DD|null",
    "window_end": "YYYY-MM-DD|null",
    "themes": ["string"],
    "publications": ["string"],
    "cadence": "daily|weekly|monthly"
  },
  "stages": [{
    "title": "string",
    "stage_kind": "objective|subjective|hybrid|adaptive|language_multimodal|oral_viva|practical_training",
    "stage_date": "YYYY-MM-DD|null",
    "duration_minutes": number|null,
    "timer_mode": "combined|strict_sectional_lock|per_module_adaptive|multi_day_periods|untimed_log",
    "gate_rules": {
      "qualifying_min_percent": number|null,
      "shortlist_ratio": number|null,
      "counts_toward_merit": boolean,
      "exemption_threshold": number|null
    },
    "sections": [{
      "title": "string",
      "modalities": ["mcq_single"],
      "question_count": number|null,
      "marks_weight": number|null,
      "section_duration_minutes": number|null,
      "scoring_rules": {
        "correct_marks": number,
        "wrong_penalty": number,
        "blank_penalty": number,
        "partial_credit_rule": "all_or_nothing|exact|subset_no_wrong|proportional",
        "numerical_tolerance": number,
        "is_qualifying_only": boolean,
        "sectional_cutoff": number|null,
        "exemption_threshold": number|null,
        "scale_transform": "raw|scaled_band|composite|percentile|stanine",
        "scale_min": number|null,
        "scale_max": number|null,
        "adaptive_routing": { "upper_threshold_fraction": number, "lower_threshold_fraction": number }|null
      },
      "is_optional": boolean,
      "is_exempt": boolean,
      "subject_mapping": {
        "mode": "create",
        "existing_subject_id": null,
        "new_subject_title": "string",
        "new_subject_objective": "string",
        "domain_category": "medical|legal|infra|grooming_fashion|motor_skills_sports|philosophical_stories|other",
        "is_current_affairs": boolean,
        "syllabus_excerpt": "string"
      }
    }]
  }],
  "milestones": [{
    "title": "string",
    "event_date": "YYYY-MM-DD",
    "date_end": "YYYY-MM-DD|null",
    "badge_type": "official|expected|milestone|deliverable|personal",
    "stage_index": number|null
  }],
  "extractedNotes": ["string"]
}`,
          temperature: 0.2,
        });

        const parsed = tryParseJsonObject<Partial<ExamBlueprintDraft>>(rawJson);
        if (parsed) {
          const normalized = normalizeAiBlueprint(parsed, deterministic);
          if (extractionNotices.length > 0) {
            const seen = new Set(normalized.extractedNotes);
            const mergedNotes = [
              ...extractionNotices,
              ...normalized.extractedNotes.filter((n) => !seen.has(n) || !extractionNotices.includes(n)),
            ];
            normalized.extractedNotes = Array.from(new Set(mergedNotes));
          }
          return NextResponse.json({
            blueprint: normalized,
            usedAi: true,
            extractedTextPreview: combinedText.slice(0, 600),
          });
        }
      } catch {
        // Gracefully fall back to deterministic blueprint if AI call fails
      }

      return NextResponse.json({
        blueprint: deterministic,
        usedAi: false,
        extractedTextPreview: combinedText.slice(0, 600),
      });
    });
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
