import type {
  ExamCatalogNode,
  HorizonTier,
  RetentionBlueprintPlan,
  TopicWeightBoost,
} from "@/types/study-studio-v6-5";

const DAY_MS = 86_400_000;
const DEFAULT_FALLBACK_HORIZON_DAYS = 90;
const MAX_SINGLE_BOOST = 50;
const MAX_TOTAL_NODE_BOOST = 75;

const STOP_TOKENS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

const SCHOOL_CATEGORY_OR_SLUG_RE =
  /school|cbse|icse|isc|rbse|nios|state[\s_-]*board|class[\s_-]*(?:9|10|11|12)|grade[\s_-]*(?:9|10|11|12)|board[\s_-]*exam|k-?12|high[\s_-]*school/i;

const MULTI_TERM_MILESTONE_RE =
  /unit[\s_-]*test|half[\s_-]*yearly|mid[\s_-]*term|pre[\s_-]*board|term[\s_-]*[123]|quarterly|annual[\s_-]*exam/i;

export interface BuildHorizonRetentionPlanParams {
  anchorIsoNow?: string;
  timezone?: string;
  targetDate: string | null | undefined;
  stages?: Array<{
    title: string;
    stageDate?: string | null;
    stageKind?: string;
  }>;
  milestones?: Array<{
    title: string;
    eventDate: string;
    nodeCount?: number;
  }>;
  nodes?: Array<{
    title: string;
    weight: number;
    nodeKey?: string;
  }>;
  topicWeightBoosts?: TopicWeightBoost[];
  category?: string;
  catalogSlug?: string | null;
}

interface PhaseTemplate {
  title: string;
  kind: string;
  sharePercent: number;
  focusNote: string;
}

/**
 * Resolves a valid IANA timezone using `Intl.DateTimeFormat`, falling back cleanly to `"UTC"`.
 */
export function resolveRetentionTimezone(timezone?: string | null): string {
  const trimmed = typeof timezone === "string" ? timezone.trim() : "";
  if (!trimmed) {
    return "UTC";
  }

  let candidate = trimmed;
  if (trimmed.toLowerCase() === "auto") {
    try {
      candidate = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }

  try {
    new Intl.DateTimeFormat("en-US", {
      timeZone: candidate,
    });
    return candidate.toUpperCase() === "UTC" ? "UTC" : candidate;
  } catch {
    return "UTC";
  }
}

/**
 * Validates and normalizes an ISO date (`YYYY-MM-DD`) or timestamp into `YYYY-MM-DD`.
 */
export function normalizeRetentionIsoDate(
  input: string | null | undefined,
  timezone = "UTC"
): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== month - 1 ||
      probe.getUTCDate() !== day
    ) {
      return null;
    }
    return `${dateOnlyMatch[1]}-${dateOnlyMatch[2]}-${dateOnlyMatch[3]}`;
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) {
    return null;
  }
  return formatInstantDateInTimezone(new Date(parsedMs), timezone);
}

function formatInstantDateInTimezone(date: Date, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (year && month && day) {
      return `${year.padStart(4, "0")}-${month}-${day}`;
    }
  } catch {
    // Fall back to UTC below
  }
  return date.toISOString().slice(0, 10);
}

function isoDateToUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const baseMs = isoDateToUtcMs(isoDate);
  const safeDelta = Number.isFinite(deltaDays) ? Math.round(deltaDays) : 0;
  return new Date(baseMs + safeDelta * DAY_MS).toISOString().slice(0, 10);
}

function diffDaysIso(fromIsoDate: string, toIsoDate: string): number {
  return Math.round(
    (isoDateToUtcMs(toIsoDate) - isoDateToUtcMs(fromIsoDate)) / DAY_MS
  );
}

function minIsoDate(a: string, b: string): string {
  return isoDateToUtcMs(a) <= isoDateToUtcMs(b) ? a : b;
}

function maxIsoDate(a: string, b: string): string {
  return isoDateToUtcMs(a) >= isoDateToUtcMs(b) ? a : b;
}

function resolveAnchorTimestamp(anchorIsoNow?: string): Date {
  if (anchorIsoNow && anchorIsoNow.trim().length > 0) {
    const parsedMs = Date.parse(anchorIsoNow.trim());
    if (Number.isFinite(parsedMs)) {
      return new Date(parsedMs);
    }
  }
  return new Date();
}

function allocateContiguousPhases(
  startDate: string,
  endDate: string,
  templates: PhaseTemplate[]
): RetentionBlueprintPlan["phases"] {
  const count = templates.length;
  if (count === 0) return [];

  const totalDays = Math.max(1, diffDaysIso(startDate, endDate) + 1);

  if (totalDays < count) {
    return templates.map((tpl, idx) => {
      const offset = Math.min(
        totalDays - 1,
        Math.floor((idx * totalDays) / count)
      );
      const segStart = addDaysIso(startDate, offset);
      const nextOffset =
        idx === count - 1
          ? totalDays - 1
          : Math.min(
              totalDays - 1,
              Math.floor(((idx + 1) * totalDays) / count)
            );
      const segEnd =
        idx === count - 1
          ? endDate
          : maxIsoDate(segStart, addDaysIso(startDate, nextOffset));
      return {
        title: tpl.title,
        kind: tpl.kind,
        startDate: segStart,
        endDate: minIsoDate(segEnd, endDate),
        sharePercent: tpl.sharePercent,
        focusNote: tpl.focusNote,
      };
    });
  }

  const totalShare =
    templates.reduce((sum, tpl) => sum + Math.max(1, tpl.sharePercent), 0) ||
    count;

  const exactDays = templates.map(
    (tpl) => (Math.max(1, tpl.sharePercent) / totalShare) * totalDays
  );
  const lengths = exactDays.map((val) => Math.max(1, Math.floor(val)));
  let allocated = lengths.reduce((sum, len) => sum + len, 0);

  // If floor clamping to >= 1 exceeded totalDays, trim largest allocations
  while (allocated > totalDays) {
    let maxIdx = 0;
    for (let i = 1; i < lengths.length; i += 1) {
      if (lengths[i] > lengths[maxIdx]) maxIdx = i;
    }
    if (lengths[maxIdx] <= 1) break;
    lengths[maxIdx] -= 1;
    allocated -= 1;
  }

  // Distribute remainder days via largest fractional remainders
  const remainders = exactDays
    .map((exact, idx) => ({ idx, frac: exact - lengths[idx] }))
    .sort((a, b) => b.frac - a.frac || a.idx - b.idx);

  let remPtr = 0;
  while (allocated < totalDays && remainders.length > 0) {
    const bucket = remainders[remPtr % remainders.length];
    lengths[bucket.idx] += 1;
    allocated += 1;
    remPtr += 1;
  }

  const out: RetentionBlueprintPlan["phases"] = [];
  let cursor = startDate;
  for (let i = 0; i < count; i += 1) {
    const segStart = cursor;
    const segEnd =
      i === count - 1 ? endDate : addDaysIso(segStart, lengths[i] - 1);
    out.push({
      title: templates[i].title,
      kind: templates[i].kind,
      startDate: segStart,
      endDate: segEnd,
      sharePercent: templates[i].sharePercent,
      focusNote: templates[i].focusNote,
    });
    cursor = addDaysIso(segEnd, 1);
  }

  return out;
}

function classifyHorizonTier(params: {
  horizonDays: number;
  maxOverallHorizonDays: number;
  stageCount: number;
  category?: string;
  catalogSlug?: string | null;
  milestoneTitles: string[];
  stageTitles: string[];
}): HorizonTier {
  const {
    horizonDays,
    maxOverallHorizonDays,
    stageCount,
    category,
    catalogSlug,
    milestoneTitles,
    stageTitles,
  } = params;

  const schoolSignal =
    SCHOOL_CATEGORY_OR_SLUG_RE.test(category ?? "") ||
    SCHOOL_CATEGORY_OR_SLUG_RE.test(catalogSlug ?? "");

  const combinedTitles = [...milestoneTitles, ...stageTitles];
  const multiTermMatches = combinedTitles.filter((title) =>
    MULTI_TERM_MILESTONE_RE.test(title)
  );
  const hasExplicitMultiTerm = multiTermMatches.length >= 2;
  const hasSingleTermAndLongSpan =
    multiTermMatches.length >= 1 && horizonDays > 30;

  if (
    hasExplicitMultiTerm ||
    hasSingleTermAndLongSpan ||
    (schoolSignal && horizonDays > 30)
  ) {
    return "academic_year";
  }

  if (horizonDays <= 30) {
    return "short_sprint";
  }

  if (
    horizonDays > 150 ||
    (stageCount > 1 && maxOverallHorizonDays > 150)
  ) {
    return "long_term_multistage";
  }

  return "medium_cycle";
}

function buildHighYieldHighlight(
  nodes?: BuildHorizonRetentionPlanParams["nodes"],
  boosts?: TopicWeightBoost[]
): string {
  if (boosts && boosts.length > 0) {
    const topBoosts = [...boosts]
      .sort((a, b) => b.weightBoost - a.weightBoost)
      .slice(0, 3)
      .map((b) => b.topicTitle.trim())
      .filter(Boolean);
    if (topBoosts.length > 0) {
      return ` Prioritize PYQ high-yield topics: ${topBoosts.join(", ")}.`;
    }
  }
  if (nodes && nodes.length > 0) {
    const topNodes = [...nodes]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 3)
      .map((n) => n.title.trim())
      .filter(Boolean);
    if (topNodes.length > 0) {
      return ` Focus weight on: ${topNodes.join(", ")}.`;
    }
  }
  return "";
}

function getTierBlueprintConfig(params: {
  tier: HorizonTier;
  horizonDays: number;
  stages?: BuildHorizonRetentionPlanParams["stages"];
  highYieldHighlight: string;
}): {
  templates: PhaseTemplate[];
  spacedIntervalHours: number[];
  spacedIntervalsLabel: string;
  evaluationCadence: string;
  freezeOffsetDays: number;
} {
  const { tier, horizonDays, stages, highYieldHighlight } = params;
  const stageNames = (stages ?? [])
    .map((s) => s.title.trim())
    .filter(Boolean);
  const stage1Label = stageNames[0] ?? "Stage 1";
  const stage2Label = stageNames[1] ?? "Stage 2";
  const stage3Label = stageNames[2] ?? "Viva / Final Stage";

  switch (tier) {
    case "short_sprint": {
      const freezeOffsetDays =
        horizonDays <= 1
          ? horizonDays
          : Math.max(1, Math.min(2, Math.round(horizonDays * 0.15)));
      return {
        templates: [
          {
            title: "Rapid Unit Coverage",
            kind: "rapid_coverage",
            sharePercent: 50,
            focusNote: `High-yield unit triage, formula sheets, and rapid concept mapping.${highYieldHighlight}`,
          },
          {
            title: "Past-Paper Drills",
            kind: "past_paper_drills",
            sharePercent: 30,
            focusNote:
              "Timed past-year question sets, error autopsy, and mark-maximizing attempts.",
          },
          {
            title: "Final Red-Sheet Recall",
            kind: "red_sheet_recall",
            sharePercent: 20,
            focusNote:
              "Zero new topics after freeze date; rapid 6h/24h/3d active recall from red sheets.",
          },
        ],
        spacedIntervalHours: [6, 24, 72],
        spacedIntervalsLabel: "6h -> 24h -> 3d",
        evaluationCadence:
          "Daily timed unit drills -> Past-paper simulation -> T-48h red-sheet active recall",
        freezeOffsetDays,
      };
    }

    case "academic_year": {
      const freezeOffsetDays =
        horizonDays <= 1
          ? horizonDays
          : Math.min(14, Math.max(1, Math.floor(horizonDays * 0.1)));
      return {
        templates: [
          {
            title: "Term 1 Coverage",
            kind: "term_1_coverage",
            sharePercent: 25,
            focusNote: `Build core conceptual mastery across Term 1 chapters and NCERT/board fundamentals.${highYieldHighlight}`,
          },
          {
            title: "Unit Test Revision",
            kind: "unit_test_revision",
            sharePercent: 10,
            focusNote:
              "Targeted chapter recall and short-answer presentation checks ahead of periodic Unit Tests.",
          },
          {
            title: "Half-Yearly Consolidation",
            kind: "half_yearly_consolidation",
            sharePercent: 15,
            focusNote:
              "Cumulative Term 1 mock papers, weak-chapter remediation, and answer-step verification.",
          },
          {
            title: "Term 2 Coverage",
            kind: "term_2_coverage",
            sharePercent: 25,
            focusNote:
              "Complete Term 2 syllabus while running 7d/30d spaced retention loops on Term 1 units.",
          },
          {
            title: "Pre-Board Mocks",
            kind: "pre_board_mocks",
            sharePercent: 15,
            focusNote:
              "Full-syllabus 3-hour Pre-Board papers with marking-scheme step checks and time pacing.",
          },
          {
            title: "Final Board 3x Revision",
            kind: "final_board_revision",
            sharePercent: 10,
            focusNote:
              "Three structured full-syllabus revision sweeps with sample papers and zero new material after freeze.",
          },
        ],
        spacedIntervalHours: [24, 168, 720],
        spacedIntervalsLabel: "1d -> 7d -> 30d",
        evaluationCadence:
          "Unit Test chapter checks -> Half-Yearly cumulative exam -> Pre-Board full mocks -> 3x Board revision",
        freezeOffsetDays,
      };
    }

    case "medium_cycle": {
      const freezeOffsetDays =
        horizonDays <= 1
          ? horizonDays
          : horizonDays >= 100
            ? 14
            : Math.min(14, Math.max(4, Math.round(horizonDays * 0.1)));
      return {
        templates: [
          {
            title: "Foundation & Mapping",
            kind: "foundation_mapping",
            sharePercent: 35,
            focusNote: `Map syllabus nodes to source provenance, core frameworks, and baseline drills.${highYieldHighlight}`,
          },
          {
            title: "Intensive Practice",
            kind: "intensive_practice",
            sharePercent: 35,
            focusNote:
              "Sectional timed drills, speed-accuracy calibration, and high-yield topic reinforcement.",
          },
          {
            title: "Mocks & Autopsy",
            kind: "mocks_autopsy",
            sharePercent: 20,
            focusNote:
              "Full-length simulated sittings, error-bucket autopsy, and negative-marking discipline.",
          },
          {
            title: "Final 14-Day Peak Recall",
            kind: "peak_recall",
            sharePercent: 10,
            focusNote:
              "Syllabus freeze active: high-frequency 1d/5d/14d retention sweeps and mental readiness.",
          },
        ],
        spacedIntervalHours: [24, 120, 336],
        spacedIntervalsLabel: "1d -> 5d -> 14d",
        evaluationCadence:
          "Weekly sectional diagnostics -> Bi-weekly full mocks & error autopsy -> Final 14-day peak recall",
        freezeOffsetDays,
      };
    }

    case "long_term_multistage": {
      const freezeOffsetDays =
        horizonDays <= 1
          ? horizonDays
          : Math.min(14, Math.max(1, Math.floor(horizonDays * 0.1)));
      return {
        templates: [
          {
            title: "Integrated Foundation",
            kind: "integrated_foundation",
            sharePercent: 30,
            focusNote: `Build durable static + current-affairs foundations unified across ${stage1Label} and ${stage2Label}.${highYieldHighlight}`,
          },
          {
            title: "Integration & Writing",
            kind: "integration_writing",
            sharePercent: 25,
            focusNote: `Deepen analytical synthesis, structured answer writing, and 1d/7d/30d retention loops for ${stage2Label}.`,
          },
          {
            title: "Stage 1 Sprint (T-90d)",
            kind: "stage_1_sprint",
            sharePercent: 20,
            focusNote: `Pivot 80%+ effort to ${stage1Label} cut-off clearance, elimination craft, and full-length mocks.`,
          },
          {
            title: "Stage 2 Sprint",
            kind: "stage_2_sprint",
            sharePercent: 15,
            focusNote: `Intensive timed ${stage2Label} papers, rubric calibration, and targeted error remediation.`,
          },
          {
            title: "Viva / Peak Recall",
            kind: "viva_peak_recall",
            sharePercent: 10,
            focusNote: `Oral defense / ${stage3Label} readiness, current-affairs consolidation, and red-sheet recall.`,
          },
        ],
        spacedIntervalHours: [24, 168, 720],
        spacedIntervalsLabel: "1d -> 7d -> 30d",
        evaluationCadence: `Fortnightly integrated PYQ + writing -> ${stage1Label} T-90d sprint -> ${stage2Label} & ${stage3Label} simulation`,
        freezeOffsetDays,
      };
    }
  }
}

/**
 * Builds a timezone-anchored, horizon-adaptive retention and milestone blueprint.
 * Pure TypeScript with zero Node/SQLite dependencies so both client previews and API routes can share it.
 */
export function buildHorizonRetentionPlan(
  params: BuildHorizonRetentionPlanParams
): RetentionBlueprintPlan {
  const timezone = resolveRetentionTimezone(params.timezone);
  const anchorDateObj = resolveAnchorTimestamp(params.anchorIsoNow);
  const anchorIsoNow = anchorDateObj.toISOString();
  const anchorDate = formatInstantDateInTimezone(anchorDateObj, timezone);

  const parsedTargetDate = normalizeRetentionIsoDate(
    params.targetDate,
    timezone
  );

  const normalizedStageDates = (params.stages ?? [])
    .map((stage) => ({
      title: stage.title.trim(),
      date: normalizeRetentionIsoDate(stage.stageDate, timezone),
    }))
    .filter((item): item is { title: string; date: string } => Boolean(item.date));

  const normalizedMilestones = (params.milestones ?? [])
    .map((ms) => ({
      title: ms.title.trim(),
      date: normalizeRetentionIsoDate(ms.eventDate, timezone),
      nodeCount: ms.nodeCount,
    }))
    .filter(
      (
        item
      ): item is {
        title: string;
        date: string;
        nodeCount: number | undefined;
      } => Boolean(item.date && item.title)
    );

  const allFutureStageAndMilestoneDates = [
    ...normalizedStageDates.map((s) => s.date),
    ...normalizedMilestones.map((m) => m.date),
  ].filter((date) => isoDateToUtcMs(date) >= isoDateToUtcMs(anchorDate));

  let planEndDate: string;
  if (parsedTargetDate) {
    planEndDate =
      isoDateToUtcMs(parsedTargetDate) >= isoDateToUtcMs(anchorDate)
        ? parsedTargetDate
        : anchorDate;
  } else if (allFutureStageAndMilestoneDates.length > 0) {
    planEndDate = allFutureStageAndMilestoneDates.reduce((max, cur) =>
      maxIsoDate(max, cur)
    );
  } else {
    planEndDate = addDaysIso(anchorDate, DEFAULT_FALLBACK_HORIZON_DAYS);
  }

  const upcomingCandidates = [
    ...allFutureStageAndMilestoneDates,
    ...(isoDateToUtcMs(planEndDate) >= isoDateToUtcMs(anchorDate)
      ? [planEndDate]
      : []),
  ];
  const nextMilestoneDate =
    upcomingCandidates.length > 0
      ? upcomingCandidates.reduce((min, cur) => minIsoDate(min, cur))
      : anchorDate;

  const daysToNextMilestone = Math.max(
    0,
    diffDaysIso(anchorDate, nextMilestoneDate)
  );
  const horizonDays = Math.max(0, diffDaysIso(anchorDate, planEndDate));
  const maxOverallDate = [planEndDate, ...allFutureStageAndMilestoneDates].reduce(
    (max, cur) => maxIsoDate(max, cur)
  );
  const maxOverallHorizonDays = Math.max(
    horizonDays,
    diffDaysIso(anchorDate, maxOverallDate)
  );

  const horizonTier = classifyHorizonTier({
    horizonDays,
    maxOverallHorizonDays,
    stageCount: params.stages?.length ?? 0,
    category: params.category,
    catalogSlug: params.catalogSlug,
    milestoneTitles: (params.milestones ?? []).map((m) => m.title),
    stageTitles: (params.stages ?? []).map((s) => s.title),
  });

  const highYieldHighlight = buildHighYieldHighlight(
    params.nodes,
    params.topicWeightBoosts
  );
  const tierConfig = getTierBlueprintConfig({
    tier: horizonTier,
    horizonDays,
    stages: params.stages,
    highYieldHighlight,
  });

  const phases = allocateContiguousPhases(
    anchorDate,
    planEndDate,
    tierConfig.templates
  );

  const freezeDate =
    horizonDays <= 0
      ? anchorDate
      : maxIsoDate(
          anchorDate,
          addDaysIso(planEndDate, -tierConfig.freezeOffsetDays)
        );

  const totalNodes = params.nodes?.length ?? 0;

  // Build milestone readiness targets chronologically without duplicates
  const rawTargets: Array<{
    milestoneTitle: string;
    date: string;
    explicitNodeCount?: number;
  }> = [];

  for (const ms of normalizedMilestones) {
    rawTargets.push({
      milestoneTitle: ms.title,
      date: ms.date,
      explicitNodeCount:
        typeof ms.nodeCount === "number" &&
        Number.isFinite(ms.nodeCount) &&
        ms.nodeCount >= 0
          ? Math.round(ms.nodeCount)
          : undefined,
    });
  }

  for (const st of normalizedStageDates) {
    const alreadyCovered = rawTargets.some(
      (t) =>
        t.date === st.date &&
        t.milestoneTitle.toLowerCase() === st.title.toLowerCase()
    );
    if (!alreadyCovered && st.title) {
      rawTargets.push({
        milestoneTitle: st.title,
        date: st.date,
      });
    }
  }

  if (rawTargets.length === 0) {
    const fallbackTitle =
      params.stages?.[0]?.title?.trim() || "Target Exam Readiness";
    rawTargets.push({
      milestoneTitle: fallbackTitle,
      date: planEndDate,
      explicitNodeCount: totalNodes,
    });
  }

  rawTargets.sort(
    (a, b) =>
      isoDateToUtcMs(a.date) - isoDateToUtcMs(b.date) ||
      a.milestoneTitle.localeCompare(b.milestoneTitle)
  );

  const milestoneReadinessTargets = rawTargets.map((item, idx) => {
    const fallbackCount =
      totalNodes > 0
        ? idx === rawTargets.length - 1
          ? totalNodes
          : Math.max(
              1,
              Math.round(((idx + 1) / rawTargets.length) * totalNodes)
            )
        : 0;
    return {
      milestoneTitle: item.milestoneTitle,
      date: item.date,
      nodeCount: item.explicitNodeCount ?? fallbackCount,
    };
  });

  return {
    horizonTier,
    anchorIsoNow,
    timezone,
    daysToNextMilestone,
    phases,
    spacedIntervalsLabel: tierConfig.spacedIntervalsLabel,
    spacedIntervalHours: tierConfig.spacedIntervalHours,
    evaluationCadence: tierConfig.evaluationCadence,
    freezeDate,
    milestoneReadinessTargets,
  };
}

function normalizeMatchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function tokenizeNormalized(raw: string): string[] {
  const norm = normalizeMatchText(raw);
  if (!norm) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of norm.split(" ")) {
    if (part.length < 2 || STOP_TOKENS.has(part)) continue;
    const stemmed = stemToken(part);
    if (!seen.has(stemmed)) {
      seen.add(stemmed);
      out.push(stemmed);
    }
  }
  return out;
}

function computeBoostMatchStrength(
  node: ExamCatalogNode,
  boost: TopicWeightBoost
): number {
  const nodeKeyNorm = normalizeMatchText(node.node_key);
  const boostKeyNorm = boost.nodeKey ? normalizeMatchText(boost.nodeKey) : "";
  if (boostKeyNorm && nodeKeyNorm && boostKeyNorm === nodeKeyNorm) {
    return 1.0;
  }

  const nodeTitleNorm = normalizeMatchText(node.title);
  const boostTitleNorm = normalizeMatchText(boost.topicTitle);
  if (!boostTitleNorm || !nodeTitleNorm) {
    return 0;
  }

  if (nodeTitleNorm === boostTitleNorm) {
    return 1.0;
  }

  if (
    boostTitleNorm.length >= 4 &&
    (nodeTitleNorm.includes(boostTitleNorm) ||
      boostTitleNorm.includes(nodeTitleNorm))
  ) {
    return 0.95;
  }

  const nodeTokens = tokenizeNormalized(node.title);
  const boostTokens = tokenizeNormalized(boost.topicTitle);
  if (nodeTokens.length === 0 || boostTokens.length === 0) {
    return 0;
  }

  const nodeTokenSet = new Set(nodeTokens);
  let shared = 0;
  for (const tok of boostTokens) {
    if (nodeTokenSet.has(tok)) {
      shared += 1;
    }
  }

  if (shared === 0) {
    return 0;
  }

  const minLen = Math.min(nodeTokens.length, boostTokens.length);
  const overlapRatio = shared / minLen;

  if (boostTokens.length === 1) {
    return boostTokens[0].length >= 3 ? 0.9 : 0;
  }

  if (shared >= 2 || overlapRatio >= 0.5) {
    return 0.65 + 0.35 * Math.min(1, overlapRatio);
  }

  return 0;
}

/**
 * Applies bounded past-paper topic weight boosts to syllabus nodes and returns a new
 * prioritized copy sorted so high-yield exam topics surface first.
 */
export function applyPastPaperWeightBoosts(
  nodes: ExamCatalogNode[],
  boosts: TopicWeightBoost[]
): ExamCatalogNode[] {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return [];
  }

  const validBoosts = Array.isArray(boosts)
    ? boosts.filter(
        (b) =>
          b &&
          typeof b.weightBoost === "number" &&
          Number.isFinite(b.weightBoost) &&
          b.weightBoost > 0
      )
    : [];

  const scored = nodes.map((node) => {
    const baseWeight =
      typeof node.weight === "number" && Number.isFinite(node.weight)
        ? Math.max(0, node.weight)
        : 0;

    let accumulatedBoost = 0;
    let matchCount = 0;

    for (const boost of validBoosts) {
      const strength = computeBoostMatchStrength(node, boost);
      if (strength <= 0) continue;
      const boundedSingle = Math.min(
        MAX_SINGLE_BOOST,
        Math.max(0, boost.weightBoost) * strength
      );
      accumulatedBoost += boundedSingle;
      matchCount += 1;
    }

    const totalAppliedBoost = Math.min(MAX_TOTAL_NODE_BOOST, accumulatedBoost);
    const nextWeight =
      Math.round((baseWeight + totalAppliedBoost) * 100) / 100;

    const copy: ExamCatalogNode = {
      ...node,
      weight: nextWeight,
      ...(node.stage_targets
        ? { stage_targets: node.stage_targets.map((st) => ({ ...st })) }
        : {}),
    };

    return {
      node: copy,
      totalAppliedBoost,
      matchCount,
    };
  });

  scored.sort((a, b) => {
    if (b.node.weight !== a.node.weight) {
      return b.node.weight - a.node.weight;
    }
    if (b.totalAppliedBoost !== a.totalAppliedBoost) {
      return b.totalAppliedBoost - a.totalAppliedBoost;
    }
    if (b.matchCount !== a.matchCount) {
      return b.matchCount - a.matchCount;
    }
    return a.node.order_index - b.node.order_index;
  });

  return scored.map((entry) => entry.node);
}
