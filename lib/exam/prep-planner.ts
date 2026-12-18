import { getDbClient, type DbClient } from "@/lib/db/client";
import { newId, nowIso } from "@/lib/db";
import type { ExamMockAttempt, ExamSection, ExamStage, GoalTrack } from "@/types/study-studio-v6";
import type {
  AttemptAggregationRule,
  AttemptWindow,
  DeadlineMode,
  PrepPhase,
  PrepPhaseKind,
} from "@/types/study-studio-v6-6";

const DAY_MS = 86_400_000;
const DEFAULT_EXEMPTION_VALID_ATTEMPTS = 3;

export class PrepPlannerError extends Error {
  status: number;
  code: string;

  constructor(
    message: string,
    status = 400,
    code = "PREP_PLANNER_ERROR"
  ) {
    super(message);
    this.name = "PrepPlannerError";
    this.status = status;
    this.code = code;
  }
}

export interface PrepStageInput {
  id: string;
  title: string;
  stage_kind: string;
  stage_date: string | null;
  order_index: number;
}

export interface AttemptWindowDateInput {
  stage_id: string;
  exam_date: string | null;
  order_index?: number;
}

export interface GenerateStaggeredPrepPhasesParams {
  trackId: string;
  stages: PrepStageInput[];
  targetDate?: string | null;
  startDate?: string;
  asOfDate?: string;
  attemptWindows?: AttemptWindowDateInput[];
}

export interface PersistTrackPrepPhasesParams {
  trackId: string;
  stages?: PrepStageInput[];
  targetDate?: string | null;
  startDate?: string;
  asOfDate?: string;
  attemptWindows?: AttemptWindowDateInput[];
}

export interface TrackPrepOverview {
  phases: PrepPhase[];
  activePhase: PrepPhase | null;
  deadlineMode: DeadlineMode;
  daysRemaining: number | null;
  activeStageTitle: string | null;
  stageMix: Array<{ stageId: string; stageTitle: string; percent: number }>;
}

export interface SeedDefaultAttemptWindowsParams {
  trackId: string;
  stages: Array<{
    id: string;
    title: string;
    stage_date?: string | null;
    gate_rules_json?: string;
    order_index: number;
  }>;
}

export interface StageExemptionStatus {
  sectionId: string;
  sectionTitle: string;
  earnedPercent: number;
  earnedAt: string;
  attemptsRemaining: number | null;
}

export interface StageAttemptSummary {
  stageId: string;
  stageTitle: string;
  aggregationRule: AttemptAggregationRule;
  effectiveScore: number | null;
  latestScore: number | null;
  bestScore: number | null;
  superscore: number | null;
  exemptedPaperCount: number;
  attemptCount?: number;
  exemptionMinPercent?: number | null;
  exemptionValidAttempts?: number | null;
  exemptedSections?: StageExemptionStatus[];
}

export interface TrackAttemptWindowsPayload {
  windows: AttemptWindow[];
  stageSummaries: StageAttemptSummary[];
}

export interface UpsertAttemptWindowInput {
  id?: string;
  trackId?: string;
  stageId: string;
  label?: string;
  registrationStart?: string | null;
  registrationEnd?: string | null;
  examDate?: string | null;
  aggregationRule?: AttemptAggregationRule;
  exemptionMinPercent?: number | null;
  exemptionValidAttempts?: number | null;
  orderIndex?: number;
  applyRuleToStage?: boolean;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

export function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Validates and normalizes a date or ISO timestamp string into YYYY-MM-DD (UTC).
 */
export function normalizeIsoDate(
  input: string | Date | null | undefined
): string | null {
  if (input === null || input === undefined) return null;
  if (input instanceof Date) {
    if (!Number.isFinite(input.getTime())) return null;
    return input.toISOString().slice(0, 10);
  }
  const trimmed = String(input).trim();
  if (!trimmed) return null;

  const isoPrefix = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/);
  if (isoPrefix) {
    const year = Number(isoPrefix[1]);
    const month = Number(isoPrefix[2]);
    const day = Number(isoPrefix[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const utcDate = new Date(Date.UTC(year, month - 1, day));
    if (
      utcDate.getUTCFullYear() !== year ||
      utcDate.getUTCMonth() !== month - 1 ||
      utcDate.getUTCDate() !== day
    ) {
      return null;
    }
    return `${isoPrefix[1]}-${isoPrefix[2]}-${isoPrefix[3]}`;
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return null;
  return new Date(parsedMs).toISOString().slice(0, 10);
}

function requireIsoDate(input: string, label = "date"): string {
  const normalized = normalizeIsoDate(input);
  if (!normalized) {
    throw new PrepPlannerError(`Invalid ${label}: "${input}".`, 400, "INVALID_DATE");
  }
  return normalized;
}

export function utcDateMs(isoDate: string): number {
  const normalized = requireIsoDate(isoDate);
  const [y, m, d] = normalized.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

export function addDaysIso(isoDate: string, deltaDays: number): string {
  const baseMs = utcDateMs(isoDate);
  const safeDelta = Number.isFinite(deltaDays) ? Math.round(deltaDays) : 0;
  return new Date(baseMs + safeDelta * DAY_MS).toISOString().slice(0, 10);
}

export function diffDaysIso(fromIsoDate: string, toIsoDate: string): number {
  const fromMs = utcDateMs(fromIsoDate);
  const toMs = utcDateMs(toIsoDate);
  return Math.round((toMs - fromMs) / DAY_MS);
}

function minIsoDate(a: string, b: string): string {
  return utcDateMs(a) <= utcDateMs(b) ? a : b;
}

function maxIsoDate(a: string, b: string): string {
  return utcDateMs(a) >= utcDateMs(b) ? a : b;
}

/**
 * Maps days remaining to a deterministic deadline mode:
 * - > 60 or null -> 'normal'
 * - 15..60 -> 'intensive'
 * - 8..14 -> 'final_revision'
 * - 2..7 -> 'last_7_days'
 * - <= 1 -> 'last_24_hours'
 */
export function computeDeadlineMode(daysRemaining: number | null): DeadlineMode {
  if (daysRemaining === null || !Number.isFinite(daysRemaining)) {
    return "normal";
  }
  if (daysRemaining > 60) {
    return "normal";
  }
  if (daysRemaining >= 15) {
    return "intensive";
  }
  if (daysRemaining >= 8) {
    return "final_revision";
  }
  if (daysRemaining >= 2) {
    return "last_7_days";
  }
  return "last_24_hours";
}

function normalizeStageMix(
  weights: Record<string, number>,
  stageIds: string[]
): Record<string, number> {
  if (stageIds.length === 0) return {};

  const positiveEntries = stageIds.map((id) => ({
    id,
    raw: Math.max(0, Number(weights[id] ?? 0)),
  }));
  const total = positiveEntries.reduce((sum, e) => sum + e.raw, 0);

  if (total <= 0) {
    const even = Math.floor(100 / stageIds.length);
    const out: Record<string, number> = {};
    let rem = 100 - even * stageIds.length;
    for (const id of stageIds) {
      out[id] = even + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
    }
    return out;
  }

  const out: Record<string, number> = {};
  const remainders: Array<{ id: string; frac: number }> = [];
  let sum = 0;

  for (const entry of positiveEntries) {
    const exact = (entry.raw / total) * 100;
    const floored = Math.floor(exact);
    out[entry.id] = floored;
    sum += floored;
    remainders.push({ id: entry.id, frac: exact - floored });
  }

  remainders.sort((a, b) => b.frac - a.frac);
  let diff = 100 - sum;
  let idx = 0;
  while (diff > 0 && remainders.length > 0) {
    const target = remainders[idx % remainders.length];
    out[target.id] += 1;
    diff -= 1;
    idx += 1;
  }

  return out;
}

function buildMultiStageFoundationMix(stageIds: string[]): Record<string, number> {
  if (stageIds.length === 0) return {};
  if (stageIds.length === 1) return { [stageIds[0]]: 100 };
  if (stageIds.length === 2) {
    return { [stageIds[0]]: 50, [stageIds[1]]: 50 };
  }
  const weights: Record<string, number> = {
    [stageIds[0]]: 45,
    [stageIds[1]]: 45,
  };
  const restWeight = 10 / (stageIds.length - 2);
  for (let i = 2; i < stageIds.length; i += 1) {
    weights[stageIds[i]] = restWeight;
  }
  return normalizeStageMix(weights, stageIds);
}

function buildStageSprintMix(
  stageIds: string[],
  focusIdx: number
): Record<string, number> {
  if (stageIds.length === 0) return {};
  if (stageIds.length === 1) return { [stageIds[0]]: 100 };

  const weights: Record<string, number> = {};
  for (let i = 0; i < stageIds.length; i += 1) {
    weights[stageIds[i]] = 0;
  }

  const focusId = stageIds[focusIdx] ?? stageIds[0];
  if (focusIdx + 1 < stageIds.length) {
    weights[focusId] = 80;
    if (focusIdx + 2 < stageIds.length) {
      weights[stageIds[focusIdx + 1]] = 15;
      const tailShare = 5 / (stageIds.length - focusIdx - 2);
      for (let i = focusIdx + 2; i < stageIds.length; i += 1) {
        weights[stageIds[i]] = tailShare;
      }
    } else {
      weights[stageIds[focusIdx + 1]] = 20;
    }
  } else {
    weights[focusId] = 100;
  }

  return normalizeStageMix(weights, stageIds);
}

function buildSingleStageFocusMix(
  stageIds: string[],
  focusIdx: number
): Record<string, number> {
  if (stageIds.length === 0) return {};
  const focusId = stageIds[focusIdx] ?? stageIds[0];
  const out: Record<string, number> = {};
  for (const id of stageIds) {
    out[id] = id === focusId ? 100 : 0;
  }
  return out;
}

function parseStageMixJson(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function queryAttemptWindowsForStages(
  db: DbClient,
  stageIds: string[]
): Promise<AttemptWindowDateInput[]> {
  if (stageIds.length === 0) return [];
  const ph = stageIds.map(() => "?").join(",");
  try {
    return await db.query<AttemptWindowDateInput>(
      `SELECT stage_id, exam_date, order_index
       FROM attempt_windows
       WHERE stage_id IN (${ph})
       ORDER BY order_index ASC`,
      stageIds
    );
  } catch {
    return [];
  }
}

function resolveEffectiveStageDates(params: {
  orderedStages: PrepStageInput[];
  startIso: string;
  asOfIso: string;
  targetDate?: string | null;
  attemptWindows: AttemptWindowDateInput[];
}): {
  effectiveDateByStageId: Map<string, string>;
  hasExplicitSchedule: boolean;
} {
  const { orderedStages, startIso, asOfIso, targetDate, attemptWindows } = params;
  const effectiveDateByStageId = new Map<string, string>();
  if (orderedStages.length === 0) {
    const explicitTarget = normalizeIsoDate(targetDate);
    return { effectiveDateByStageId, hasExplicitSchedule: Boolean(explicitTarget) };
  }

  const windowsByStage = new Map<string, string[]>();
  for (const w of attemptWindows) {
    const norm = normalizeIsoDate(w.exam_date);
    if (!norm) continue;
    const list = windowsByStage.get(w.stage_id) ?? [];
    list.push(norm);
    windowsByStage.set(w.stage_id, list);
  }
  for (const [sid, dates] of windowsByStage.entries()) {
    dates.sort((a, b) => utcDateMs(a) - utcDateMs(b));
    windowsByStage.set(sid, dates);
  }

  const rawDates: Array<string | null> = orderedStages.map((st) => {
    const explicitStageDate = normalizeIsoDate(st.stage_date);
    const winDates = windowsByStage.get(st.id) ?? [];
    const upcomingWinDates = winDates.filter(
      (d) => utcDateMs(d) >= utcDateMs(asOfIso)
    );

    if (explicitStageDate) {
      if (
        upcomingWinDates.length > 0 &&
        utcDateMs(upcomingWinDates[0]) < utcDateMs(explicitStageDate)
      ) {
        return upcomingWinDates[0];
      }
      return explicitStageDate;
    }

    if (upcomingWinDates.length > 0) {
      return upcomingWinDates[0];
    }
    if (winDates.length > 0) {
      return winDates[winDates.length - 1];
    }
    return null;
  });

  const fallbackTarget = normalizeIsoDate(targetDate);
  const hasAnyExplicit =
    rawDates.some((d) => d !== null) || Boolean(fallbackTarget);

  if (orderedStages.length === 1) {
    const d0 = rawDates[0] ?? fallbackTarget ?? addDaysIso(startIso, 180);
    effectiveDateByStageId.set(orderedStages[0].id, d0);
    return { effectiveDateByStageId, hasExplicitSchedule: hasAnyExplicit };
  }

  // Fill missing stage dates monotonically for multi-stage tracks
  const resolved: Array<string | null> = [...rawDates];
  const hasAnyDate = resolved.some((d) => d !== null);
  if (!hasAnyDate) {
    if (fallbackTarget) {
      const totalSpan = diffDaysIso(startIso, fallbackTarget);
      if (totalSpan > 120) {
        // Place final stage on targetDate, earlier stages stepped backward by 90d
        resolved[resolved.length - 1] = fallbackTarget;
        for (let i = resolved.length - 2; i >= 0; i -= 1) {
          const nextD = resolved[i + 1]!;
          const minAllowed = addDaysIso(startIso, Math.max(30, (i + 1) * 30));
          const candidate = addDaysIso(nextD, -90);
          resolved[i] = maxIsoDate(minAllowed, candidate);
        }
      } else {
        const safeSpan = Math.max(orderedStages.length, totalSpan);
        for (let i = 0; i < resolved.length; i += 1) {
          const offset = Math.round(((i + 1) / resolved.length) * safeSpan);
          resolved[i] =
            i === resolved.length - 1
              ? fallbackTarget
              : minIsoDate(fallbackTarget, addDaysIso(startIso, offset));
        }
      }
    } else {
      resolved[0] = addDaysIso(startIso, 120);
      for (let i = 1; i < resolved.length; i += 1) {
        resolved[i] = addDaysIso(resolved[i - 1]!, 90);
      }
    }
  } else {
    // At least one stage already has a date; fill gaps cleanly
    for (let i = 0; i < resolved.length; i += 1) {
      if (resolved[i] !== null) continue;
      // Find next known date
      let nextKnownIdx = -1;
      for (let j = i + 1; j < resolved.length; j += 1) {
        if (resolved[j] !== null) {
          nextKnownIdx = j;
          break;
        }
      }

      if (i === 0 && nextKnownIdx > 0) {
        const nextD = resolved[nextKnownIdx]!;
        const candidate = addDaysIso(nextD, -90 * nextKnownIdx);
        resolved[i] = maxIsoDate(addDaysIso(startIso, 30), candidate);
      } else if (i > 0 && nextKnownIdx > i) {
        const prevD = resolved[i - 1]!;
        const nextD = resolved[nextKnownIdx]!;
        const span = Math.max(2, diffDaysIso(prevD, nextD));
        const step = Math.round(span / (nextKnownIdx - i + 1));
        resolved[i] = minIsoDate(nextD, addDaysIso(prevD, step));
      } else if (i > 0) {
        const prevD = resolved[i - 1]!;
        if (
          i === resolved.length - 1 &&
          fallbackTarget &&
          utcDateMs(fallbackTarget) > utcDateMs(prevD)
        ) {
          resolved[i] = fallbackTarget;
        } else {
          resolved[i] = addDaysIso(prevD, 90);
        }
      }
    }
  }

  for (let i = 0; i < orderedStages.length; i += 1) {
    let stageIso = resolved[i] ?? addDaysIso(startIso, 120 + i * 90);
    if (i > 0) {
      const prevIso = effectiveDateByStageId.get(orderedStages[i - 1].id)!;
      if (utcDateMs(stageIso) < utcDateMs(prevIso)) {
        stageIso = prevIso;
      }
    }
    effectiveDateByStageId.set(orderedStages[i].id, stageIso);
  }

  return { effectiveDateByStageId, hasExplicitSchedule: hasAnyExplicit };
}

function splitIntervalProportionally(
  startIso: string,
  endIso: string,
  weights: number[]
): Array<{ start: string; end: string }> {
  const totalDays = diffDaysIso(startIso, endIso) + 1;
  if (totalDays <= 1 || utcDateMs(endIso) <= utcDateMs(startIso)) {
    const anchor = minIsoDate(startIso, endIso);
    return weights.map(() => ({ start: anchor, end: endIso }));
  }

  const count = weights.length;
  if (totalDays < count) {
    return weights.map((_, idx) => {
      const offset = Math.min(totalDays - 1, Math.floor((idx * totalDays) / count));
      const d = addDaysIso(startIso, offset);
      return {
        start: d,
        end: idx === count - 1 ? endIso : d,
      };
    });
  }

  const weightSum = weights.reduce((a, b) => a + b, 0) || count;
  const lengths = weights.map((w) => Math.max(1, Math.floor((w / weightSum) * totalDays)));
  let allocated = lengths.reduce((a, b) => a + b, 0);

  while (allocated > totalDays) {
    const maxIdx = lengths.findIndex((len) => len === Math.max(...lengths));
    if (lengths[maxIdx] <= 1) break;
    lengths[maxIdx] -= 1;
    allocated -= 1;
  }
  while (allocated < totalDays) {
    lengths[0] += 1;
    allocated += 1;
  }

  const intervals: Array<{ start: string; end: string }> = [];
  let cursor = startIso;
  for (let i = 0; i < count; i += 1) {
    const segStart = cursor;
    const segEnd = i === count - 1 ? endIso : addDaysIso(segStart, lengths[i] - 1);
    intervals.push({ start: segStart, end: segEnd });
    cursor = addDaysIso(segEnd, 1);
  }
  return intervals;
}

/**
 * Deterministically builds backward prep phases from ordered stage dates + attempt_windows
 * (falling back to targetDate when stage dates are absent).
 */
export async function generateStaggeredPrepPhases(
  params: GenerateStaggeredPrepPhasesParams
): Promise<PrepPhase[]> {
  const asOfIso = normalizeIsoDate(params.asOfDate) ?? todayIsoUtc();
  const startIso = normalizeIsoDate(params.startDate) ?? asOfIso;
  const orderedStages = [...(params.stages ?? [])].sort(
    (a, b) => Number(a.order_index ?? 0) - Number(b.order_index ?? 0)
  );
  const stageIds = orderedStages.map((s) => s.id);
  const stageTitleById = new Map(orderedStages.map((s) => [s.id, s.title]));

  const attemptWindows =
    params.attemptWindows !== undefined
      ? params.attemptWindows
      : await queryAttemptWindowsForStages(await getDbClient(), stageIds);

  const { effectiveDateByStageId, hasExplicitSchedule } =
    resolveEffectiveStageDates({
      orderedStages,
      startIso,
      asOfIso,
      targetDate: params.targetDate,
      attemptWindows,
    });

  const makePhase = (input: {
    title: string;
    phase_kind: PrepPhaseKind;
    focus_stage_id: string | null;
    start_date: string;
    end_date: string;
    stage_mix: Record<string, number>;
    order_index: number;
  }): PrepPhase => {
    const focusDate =
      (input.focus_stage_id
        ? effectiveDateByStageId.get(input.focus_stage_id)
        : undefined) ?? input.end_date;
    const deadlineMode = hasExplicitSchedule
      ? computeDeadlineMode(diffDaysIso(asOfIso, focusDate))
      : "normal";

    const safeStart =
      utcDateMs(input.start_date) <= utcDateMs(input.end_date)
        ? input.start_date
        : input.end_date;

    return {
      id: newId(),
      track_id: params.trackId,
      title: input.title,
      phase_kind: input.phase_kind,
      deadline_mode: deadlineMode,
      focus_stage_id: input.focus_stage_id,
      start_date: safeStart,
      end_date: input.end_date,
      stage_mix_json: JSON.stringify(input.stage_mix),
      order_index: input.order_index,
      focus_stage_title: input.focus_stage_id
        ? stageTitleById.get(input.focus_stage_id) ?? null
        : null,
      stage_mix: input.stage_mix,
    };
  };

  const phases: PrepPhase[] = [];

  // Single-stage or 0-stage track
  if (orderedStages.length <= 1) {
    const s0 = orderedStages[0] ?? null;
    const d0 =
      (s0 ? effectiveDateByStageId.get(s0.id) : undefined) ??
      normalizeIsoDate(params.targetDate) ??
      addDaysIso(startIso, 180);
    const mix = s0 ? { [s0.id]: 100 } : {};
    const span = diffDaysIso(startIso, d0);

    if (span >= 92) {
      phases.push(
        makePhase({
          title: "Integrated Foundation",
          phase_kind: "integrated_foundation",
          focus_stage_id: s0?.id ?? null,
          start_date: startIso,
          end_date: addDaysIso(d0, -91),
          stage_mix: mix,
          order_index: 0,
        }),
        makePhase({
          title: "Stage 1 Sprint",
          phase_kind: "stage_sprint",
          focus_stage_id: s0?.id ?? null,
          start_date: addDaysIso(d0, -90),
          end_date: addDaysIso(d0, -31),
          stage_mix: mix,
          order_index: 1,
        }),
        makePhase({
          title: "Revision & Mocks",
          phase_kind: "revision_mock",
          focus_stage_id: s0?.id ?? null,
          start_date: addDaysIso(d0, -30),
          end_date: addDaysIso(d0, -15),
          stage_mix: mix,
          order_index: 2,
        }),
        makePhase({
          title: "Peak Recall",
          phase_kind: "peak_recall",
          focus_stage_id: s0?.id ?? null,
          start_date: addDaysIso(d0, -14),
          end_date: d0,
          stage_mix: mix,
          order_index: 3,
        })
      );
    } else {
      const segs = splitIntervalProportionally(startIso, d0, [35, 30, 20, 15]);
      const specs: Array<{ title: string; kind: PrepPhaseKind }> = [
        { title: "Integrated Foundation", kind: "integrated_foundation" },
        { title: "Stage 1 Sprint", kind: "stage_sprint" },
        { title: "Revision & Mocks", kind: "revision_mock" },
        { title: "Peak Recall", kind: "peak_recall" },
      ];
      specs.forEach((spec, idx) => {
        phases.push(
          makePhase({
            title: spec.title,
            phase_kind: spec.kind,
            focus_stage_id: s0?.id ?? null,
            start_date: segs[idx].start,
            end_date: segs[idx].end,
            stage_mix: mix,
            order_index: idx,
          })
        );
      });
    }

    return phases;
  }

  // Multi-stage staggered exam: Stage 1 backward sequence
  const s0 = orderedStages[0];
  const d0 = effectiveDateByStageId.get(s0.id)!;
  const span0 = diffDaysIso(startIso, d0);
  const foundationMix = buildMultiStageFoundationMix(stageIds);
  const s1SprintMix = buildStageSprintMix(stageIds, 0);
  const s1PeakMix = buildSingleStageFocusMix(stageIds, 0);

  if (span0 >= 92) {
    phases.push(
      makePhase({
        title: "Integrated Foundation",
        phase_kind: "integrated_foundation",
        focus_stage_id: s0.id,
        start_date: startIso,
        end_date: addDaysIso(d0, -91),
        stage_mix: foundationMix,
        order_index: phases.length,
      }),
      makePhase({
        title: "Stage 1 Sprint",
        phase_kind: "stage_sprint",
        focus_stage_id: s0.id,
        start_date: addDaysIso(d0, -90),
        end_date: addDaysIso(d0, -31),
        stage_mix: s1SprintMix,
        order_index: phases.length + 1,
      }),
      makePhase({
        title: "Stage 1 Peak Recall",
        phase_kind: "peak_recall",
        focus_stage_id: s0.id,
        start_date: addDaysIso(d0, -30),
        end_date: d0,
        stage_mix: s1PeakMix,
        order_index: phases.length + 2,
      })
    );
  } else {
    const segs = splitIntervalProportionally(startIso, d0, [40, 35, 25]);
    phases.push(
      makePhase({
        title: "Integrated Foundation",
        phase_kind: "integrated_foundation",
        focus_stage_id: s0.id,
        start_date: segs[0].start,
        end_date: segs[0].end,
        stage_mix: foundationMix,
        order_index: phases.length,
      }),
      makePhase({
        title: "Stage 1 Sprint",
        phase_kind: "stage_sprint",
        focus_stage_id: s0.id,
        start_date: segs[1].start,
        end_date: segs[1].end,
        stage_mix: s1SprintMix,
        order_index: phases.length + 1,
      }),
      makePhase({
        title: "Stage 1 Peak Recall",
        phase_kind: "peak_recall",
        focus_stage_id: s0.id,
        start_date: segs[2].start,
        end_date: segs[2].end,
        stage_mix: s1PeakMix,
        order_index: phases.length + 2,
      })
    );
  }

  // Subsequent stages (Stage 2..N)
  for (let k = 1; k < orderedStages.length; k += 1) {
    const sk = orderedStages[k];
    const stageNum = k + 1;
    const prevD = effectiveDateByStageId.get(orderedStages[k - 1].id)!;
    const dk = effectiveDateByStageId.get(sk.id)!;
    const winStart = utcDateMs(dk) > utcDateMs(prevD) ? addDaysIso(prevD, 1) : dk;
    const gapDays = diffDaysIso(prevD, dk);
    const sprintMix = buildStageSprintMix(stageIds, k);
    const peakMix = buildSingleStageFocusMix(stageIds, k);
    const isPractical =
      sk.stage_kind === "practical_training" || sk.stage_kind === "oral_viva";

    if (isPractical) {
      if (gapDays >= 30) {
        phases.push(
          makePhase({
            title: `Stage ${stageNum} Practical Training`,
            phase_kind: "practical_training",
            focus_stage_id: sk.id,
            start_date: winStart,
            end_date: addDaysIso(dk, -15),
            stage_mix: sprintMix,
            order_index: phases.length,
          }),
          makePhase({
            title: `Stage ${stageNum} Peak Recall`,
            phase_kind: "peak_recall",
            focus_stage_id: sk.id,
            start_date: addDaysIso(dk, -14),
            end_date: dk,
            stage_mix: peakMix,
            order_index: phases.length + 1,
          })
        );
      } else {
        phases.push(
          makePhase({
            title: `Stage ${stageNum} Practical Training`,
            phase_kind: "practical_training",
            focus_stage_id: sk.id,
            start_date: winStart,
            end_date: dk,
            stage_mix: peakMix,
            order_index: phases.length,
          })
        );
      }
      continue;
    }

    if (gapDays >= 45) {
      phases.push(
        makePhase({
          title: `Stage ${stageNum} Sprint`,
          phase_kind: "stage_sprint",
          focus_stage_id: sk.id,
          start_date: winStart,
          end_date: addDaysIso(dk, -31),
          stage_mix: sprintMix,
          order_index: phases.length,
        }),
        makePhase({
          title: `Stage ${stageNum} Revision & Mocks`,
          phase_kind: "revision_mock",
          focus_stage_id: sk.id,
          start_date: addDaysIso(dk, -30),
          end_date: addDaysIso(dk, -15),
          stage_mix: sprintMix,
          order_index: phases.length + 1,
        }),
        makePhase({
          title: `Stage ${stageNum} Peak Recall`,
          phase_kind: "peak_recall",
          focus_stage_id: sk.id,
          start_date: addDaysIso(dk, -14),
          end_date: dk,
          stage_mix: peakMix,
          order_index: phases.length + 2,
        })
      );
    } else if (gapDays >= 16) {
      phases.push(
        makePhase({
          title: `Stage ${stageNum} Sprint`,
          phase_kind: "stage_sprint",
          focus_stage_id: sk.id,
          start_date: winStart,
          end_date: addDaysIso(dk, -15),
          stage_mix: sprintMix,
          order_index: phases.length,
        }),
        makePhase({
          title: `Stage ${stageNum} Peak Recall`,
          phase_kind: "peak_recall",
          focus_stage_id: sk.id,
          start_date: addDaysIso(dk, -14),
          end_date: dk,
          stage_mix: peakMix,
          order_index: phases.length + 1,
        })
      );
    } else if (gapDays >= 3) {
      const segs = splitIntervalProportionally(winStart, dk, [60, 40]);
      phases.push(
        makePhase({
          title: `Stage ${stageNum} Sprint`,
          phase_kind: "stage_sprint",
          focus_stage_id: sk.id,
          start_date: segs[0].start,
          end_date: segs[0].end,
          stage_mix: sprintMix,
          order_index: phases.length,
        }),
        makePhase({
          title: `Stage ${stageNum} Peak Recall`,
          phase_kind: "peak_recall",
          focus_stage_id: sk.id,
          start_date: segs[1].start,
          end_date: segs[1].end,
          stage_mix: peakMix,
          order_index: phases.length + 1,
        })
      );
    } else {
      phases.push(
        makePhase({
          title: `Stage ${stageNum} Peak Recall`,
          phase_kind: "peak_recall",
          focus_stage_id: sk.id,
          start_date: winStart,
          end_date: dk,
          stage_mix: peakMix,
          order_index: phases.length,
        })
      );
    }
  }

  return phases;
}

/**
 * Atomically saves/replaces prep_phases for trackId inside a DB transaction.
 */
export async function persistTrackPrepPhases(
  params: PersistTrackPrepPhasesParams,
  dbOverride?: DbClient
): Promise<PrepPhase[]> {
  const db = dbOverride ?? (await getDbClient());
  const track = await db.queryOne<GoalTrack>(
    "SELECT * FROM goal_tracks WHERE id = ?",
    [params.trackId]
  );
  if (!track) {
    throw new PrepPlannerError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }

  const stages: PrepStageInput[] =
    params.stages ??
    (await db.query<PrepStageInput>(
      `SELECT id, title, stage_kind, stage_date, order_index
       FROM exam_stages
       WHERE track_id = ?
       ORDER BY order_index ASC`,
      [params.trackId]
    ));

  const stageIds = stages.map((s) => s.id);
  const attemptWindows =
    params.attemptWindows ?? (await queryAttemptWindowsForStages(db, stageIds));
  const targetDate =
    params.targetDate !== undefined ? params.targetDate : track.target_date;

  const generated = await generateStaggeredPrepPhases({
    trackId: params.trackId,
    stages,
    targetDate,
    startDate: params.startDate,
    asOfDate: params.asOfDate,
    attemptWindows,
  });

  await db.transaction(async (tx) => {
    await tx.execute("DELETE FROM prep_phases WHERE track_id = ?", [
      params.trackId,
    ]);

    for (const phase of generated) {
      await tx.execute(
        `INSERT INTO prep_phases (
          id, track_id, title, phase_kind, deadline_mode, focus_stage_id,
          start_date, end_date, stage_mix_json, order_index
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          phase.id,
          phase.track_id,
          phase.title,
          phase.phase_kind,
          phase.deadline_mode,
          phase.focus_stage_id,
          phase.start_date,
          phase.end_date,
          phase.stage_mix_json,
          phase.order_index,
        ]
      );
    }
  });

  return generated;
}

function selectActivePhase(phases: PrepPhase[], asOfIso: string): PrepPhase | null {
  if (phases.length === 0) return null;
  const asOfMs = utcDateMs(asOfIso);

  let matched: PrepPhase | null = null;
  for (const p of phases) {
    const startMs = utcDateMs(p.start_date);
    const endMs = utcDateMs(p.end_date);
    if (asOfMs >= startMs && asOfMs <= endMs) {
      matched = p;
    }
  }
  if (matched) return matched;

  if (asOfMs < utcDateMs(phases[0].start_date)) {
    return phases[0];
  }

  const nextFuture = phases.find((p) => utcDateMs(p.end_date) >= asOfMs);
  return nextFuture ?? phases[phases.length - 1];
}

/**
 * Returns the track's prep phase timeline, active phase, live deadline mode,
 * countdown days remaining, active stage title, and current stage time-split mix.
 */
export async function getTrackPrepOverview(
  trackId: string,
  opts?: { asOfDate?: string; autoSeed?: boolean },
  dbOverride?: DbClient
): Promise<TrackPrepOverview> {
  const db = dbOverride ?? (await getDbClient());
  const track = await db.queryOne<GoalTrack>(
    "SELECT * FROM goal_tracks WHERE id = ?",
    [trackId]
  );
  if (!track) {
    throw new PrepPlannerError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }

  const asOfIso = normalizeIsoDate(opts?.asOfDate) ?? todayIsoUtc();
  const stages = await db.query<ExamStage>(
    "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC",
    [trackId]
  );
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const attemptWindows = await queryAttemptWindowsForStages(
    db,
    stages.map((s) => s.id)
  );

  let rawRows = await db.query<PrepPhase>(
    "SELECT * FROM prep_phases WHERE track_id = ? ORDER BY order_index ASC, start_date ASC",
    [trackId]
  );

  if (rawRows.length === 0 && opts?.autoSeed) {
    rawRows = await persistTrackPrepPhases(
      {
        trackId,
        stages,
        targetDate: track.target_date,
        asOfDate: asOfIso,
        attemptWindows,
      },
      db
    );
  }

  const windowDatesByStage = new Map<string, string[]>();
  for (const w of attemptWindows) {
    const norm = normalizeIsoDate(w.exam_date);
    if (!norm) continue;
    const arr = windowDatesByStage.get(w.stage_id) ?? [];
    arr.push(norm);
    windowDatesByStage.set(w.stage_id, arr);
  }
  for (const [sid, arr] of windowDatesByStage.entries()) {
    arr.sort((a, b) => utcDateMs(a) - utcDateMs(b));
    windowDatesByStage.set(sid, arr);
  }

  const resolveExplicitStageCountdownDate = (
    stageId: string | null
  ): string | null => {
    const stage = stageId ? stageById.get(stageId) : undefined;
    const winDates = stageId ? windowDatesByStage.get(stageId) ?? [] : [];
    const upcomingWin = winDates.find(
      (d) => utcDateMs(d) >= utcDateMs(asOfIso)
    );
    const stageDate = normalizeIsoDate(stage?.stage_date);

    if (stageDate) {
      if (upcomingWin && utcDateMs(upcomingWin) < utcDateMs(stageDate)) {
        return upcomingWin;
      }
      return stageDate;
    }
    if (upcomingWin) return upcomingWin;
    if (winDates.length > 0) return winDates[winDates.length - 1];
    return normalizeIsoDate(track.target_date);
  };

  const phases: PrepPhase[] = rawRows.map((row) => {
    const stageMix = row.stage_mix ?? parseStageMixJson(row.stage_mix_json);
    const focusTitle = row.focus_stage_id
      ? stageById.get(row.focus_stage_id)?.title ?? null
      : null;
    const targetForPhase = resolveExplicitStageCountdownDate(row.focus_stage_id);
    const liveMode =
      targetForPhase !== null
        ? computeDeadlineMode(diffDaysIso(asOfIso, targetForPhase))
        : "normal";

    return {
      ...row,
      deadline_mode: liveMode,
      focus_stage_title: focusTitle,
      stage_mix: stageMix,
    };
  });

  const activePhase = selectActivePhase(phases, asOfIso);

  let countdownTarget: string | null = activePhase
    ? resolveExplicitStageCountdownDate(activePhase.focus_stage_id)
    : null;
  if (!countdownTarget) {
    // Fallback to nearest upcoming stage date or track target_date
    const upcomingStageDates = stages
      .map((s) => resolveExplicitStageCountdownDate(s.id))
      .filter((d): d is string => Boolean(d))
      .sort((a, b) => utcDateMs(a) - utcDateMs(b));
    countdownTarget =
      upcomingStageDates.find((d) => utcDateMs(d) >= utcDateMs(asOfIso)) ??
      upcomingStageDates[upcomingStageDates.length - 1] ??
      normalizeIsoDate(track.target_date);
  }

  const daysRemaining = countdownTarget
    ? diffDaysIso(asOfIso, countdownTarget)
    : null;
  const deadlineMode = computeDeadlineMode(daysRemaining);

  const activeStageTitle = activePhase
    ? activePhase.focus_stage_title ??
      (activePhase.focus_stage_id
        ? stageById.get(activePhase.focus_stage_id)?.title ?? null
        : null)
    : stages[0]?.title ?? null;

  const activeMix = activePhase?.stage_mix ?? {};
  const stageMix: Array<{ stageId: string; stageTitle: string; percent: number }> = [];

  for (const st of stages) {
    const pct = activeMix[st.id];
    if (typeof pct === "number" && Number.isFinite(pct)) {
      stageMix.push({
        stageId: st.id,
        stageTitle: st.title,
        percent: pct,
      });
    }
  }
  for (const [sid, pct] of Object.entries(activeMix)) {
    if (!stageById.has(sid) && typeof pct === "number" && Number.isFinite(pct)) {
      stageMix.push({
        stageId: sid,
        stageTitle: sid,
        percent: pct,
      });
    }
  }

  return {
    phases,
    activePhase,
    deadlineMode,
    daysRemaining,
    activeStageTitle,
    stageMix,
  };
}

function parseGateRulesExemption(gateRulesJson: string | undefined): {
  exemptionMinPercent: number | null;
  exemptionValidAttempts: number | null;
} {
  if (!gateRulesJson) {
    return { exemptionMinPercent: null, exemptionValidAttempts: null };
  }
  try {
    const parsed = JSON.parse(gateRulesJson) as Record<string, unknown>;
    const threshold =
      typeof parsed.exemption_threshold === "number" &&
      Number.isFinite(parsed.exemption_threshold)
        ? parsed.exemption_threshold
        : null;
    const validAttempts =
      typeof parsed.exemption_valid_attempts === "number" &&
      Number.isFinite(parsed.exemption_valid_attempts) &&
      parsed.exemption_valid_attempts >= 0
        ? Math.floor(parsed.exemption_valid_attempts)
        : threshold !== null
          ? DEFAULT_EXEMPTION_VALID_ATTEMPTS
          : null;
    return {
      exemptionMinPercent: threshold,
      exemptionValidAttempts: validAttempts,
    };
  } catch {
    return { exemptionMinPercent: null, exemptionValidAttempts: null };
  }
}

/**
 * Seeds an initial attempt_windows row per stage if none exist for that stage.
 * Reads optional exemption_threshold from stage gate_rules_json.
 */
export async function seedDefaultAttemptWindows(
  params: SeedDefaultAttemptWindowsParams,
  dbOverride?: DbClient
): Promise<AttemptWindow[]> {
  const db = dbOverride ?? (await getDbClient());
  const track = await db.queryOne<{ id: string }>(
    "SELECT id FROM goal_tracks WHERE id = ?",
    [params.trackId]
  );
  if (!track) {
    throw new PrepPlannerError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }

  const orderedStages = [...(params.stages ?? [])].sort(
    (a, b) => Number(a.order_index ?? 0) - Number(b.order_index ?? 0)
  );

  await db.transaction(async (tx) => {
    for (const stage of orderedStages) {
      const existing = await tx.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM attempt_windows WHERE stage_id = ?",
        [stage.id]
      );
      if (Number(existing?.cnt ?? 0) > 0) continue;
      const { exemptionMinPercent, exemptionValidAttempts } =
        parseGateRulesExemption(stage.gate_rules_json);

      await tx.execute(
        `INSERT INTO attempt_windows (
          id, stage_id, label, registration_start, registration_end, exam_date,
          aggregation_rule, exemption_min_percent, exemption_valid_attempts, order_index
        ) VALUES (?, ?, ?, NULL, NULL, ?, 'latest', ?, ?, 0)`,
        [
          newId(),
          stage.id,
          `${stage.title} — Attempt 1`,
          normalizeIsoDate(stage.stage_date ?? null),
          exemptionMinPercent,
          exemptionValidAttempts,
        ]
      );
    }
  });

  if (orderedStages.length === 0) return [];
  const stageIds = orderedStages.map((s) => s.id);
  const ph = stageIds.map(() => "?").join(",");
  return db.query<AttemptWindow>(
    `SELECT aw.*, es.title AS stage_title
     FROM attempt_windows aw
     JOIN exam_stages es ON es.id = aw.stage_id
     WHERE aw.stage_id IN (${ph})
     ORDER BY es.order_index ASC, aw.order_index ASC`,
    stageIds
  );
}

interface ParsedSectionBreakdownEntry {
  sectionKey: string;
  sectionTitle: string;
  score: number | null;
  rawScore: number | null;
  scaledScore: number | null;
  maxScore: number | null;
  percentage: number | null;
  scaleTransform: string | null;
  isExempt: boolean;
}

function parseAttemptSectionBreakdown(
  rawJson: string | null | undefined,
  knownSectionTitles: Map<string, string>
): ParsedSectionBreakdownEntry[] {
  if (!rawJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];

  const entries: ParsedSectionBreakdownEntry[] = [];

  const pushObj = (fallbackKey: string, obj: Record<string, unknown>) => {
    const sectionKey = String(
      obj.sectionId ?? obj.section_id ?? obj.title ?? fallbackKey
    ).trim();
    if (!sectionKey) return;
    const rawScore =
      typeof obj.rawScore === "number" && Number.isFinite(obj.rawScore)
        ? obj.rawScore
        : typeof obj.raw_score === "number" && Number.isFinite(obj.raw_score)
          ? obj.raw_score
          : null;
    const scaledScore =
      typeof obj.scaledScore === "number" && Number.isFinite(obj.scaledScore)
        ? obj.scaledScore
        : typeof obj.scaled_score === "number" && Number.isFinite(obj.scaled_score)
          ? obj.scaled_score
          : null;
    const maxScore =
      typeof obj.maxScore === "number" && Number.isFinite(obj.maxScore)
        ? obj.maxScore
        : typeof obj.max_score === "number" && Number.isFinite(obj.max_score)
          ? obj.max_score
          : null;
    let percentage =
      typeof obj.percentage === "number" && Number.isFinite(obj.percentage)
        ? obj.percentage
        : null;
    if (percentage === null && rawScore !== null && maxScore !== null && maxScore > 0) {
      percentage = round2((rawScore / maxScore) * 100);
    }

    const score =
      scaledScore !== null
        ? scaledScore
        : rawScore !== null
          ? rawScore
          : typeof obj.score === "number" && Number.isFinite(obj.score)
            ? obj.score
            : null;
    const sectionTitle = String(
      obj.title ??
        obj.sectionTitle ??
        knownSectionTitles.get(sectionKey) ??
        sectionKey
    );

    entries.push({
      sectionKey,
      sectionTitle,
      score,
      rawScore,
      scaledScore,
      maxScore,
      percentage,
      scaleTransform:
        typeof obj.scaleTransform === "string" ? obj.scaleTransform : null,
      isExempt: Boolean(obj.isExempt ?? obj.is_exempt),
    });
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => {
      if (item && typeof item === "object") {
        pushObj(`sec-${idx}`, item as Record<string, unknown>);
      }
    });
    return entries;
  }

  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.sectionResults)) {
    record.sectionResults.forEach((item, idx) => {
      if (item && typeof item === "object") {
        pushObj(`sec-${idx}`, item as Record<string, unknown>);
      }
    });
    return entries;
  }

  const candidateMap =
    record.sections &&
    typeof record.sections === "object" &&
    !Array.isArray(record.sections)
      ? (record.sections as Record<string, unknown>)
      : record;

  const IGNORED_KEYS = new Set([
    "stageId",
    "stageTitle",
    "rawScore",
    "maxScore",
    "allSectionsRawScore",
    "allSectionsMaxScore",
    "meritScore",
    "meritMaxScore",
    "percentage",
    "scaledScore",
    "scaleTransform",
    "qualified",
    "qualifyingReasons",
    "countsTowardMerit",
    "shortlistRequiredPercentile",
    "shortlistEvaluated",
    "shortlistPassed",
    "adaptiveRoute",
    "exemptedSectionIds",
    "newlyExemptedSectionIds",
    "sectionTimeSec",
    "timeSplitTargetsMin",
    "errorLogs",
  ]);

  for (const [k, v] of Object.entries(candidateMap)) {
    if (IGNORED_KEYS.has(k)) continue;
    if (typeof v === "number" && Number.isFinite(v)) {
      entries.push({
        sectionKey: k,
        sectionTitle: knownSectionTitles.get(k) ?? k,
        score: v,
        rawScore: v,
        scaledScore: null,
        maxScore: null,
        percentage: null,
        scaleTransform: null,
        isExempt: false,
      });
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      pushObj(k, v as Record<string, unknown>);
    }
  }

  return entries;
}

function getAttemptNumericScore(attempt: ExamMockAttempt): number | null {
  if (
    typeof attempt.scaled_score === "number" &&
    Number.isFinite(attempt.scaled_score)
  ) {
    return round2(attempt.scaled_score);
  }
  if (typeof attempt.raw_score === "number" && Number.isFinite(attempt.raw_score)) {
    return round2(attempt.raw_score);
  }
  return null;
}

function resolveStageAggregationRule(
  windows: AttemptWindow[]
): AttemptAggregationRule {
  if (windows.length === 0) return "latest";
  if (windows.length === 1) return windows[0].aggregation_rule;

  // Prefer the last window's rule if customized, or any non-'latest' rule if trailing rows are defaults
  const lastRule = windows[windows.length - 1].aggregation_rule;
  if (lastRule !== "latest") return lastRule;
  const nonLatest = [...windows]
    .reverse()
    .find((w) => w.aggregation_rule !== "latest");
  return nonLatest ? nonLatest.aggregation_rule : "latest";
}

function computeStageSuperscore(
  attemptsDesc: ExamMockAttempt[],
  bestScore: number | null,
  stageSections: ExamSection[],
  knownSectionTitles: Map<string, string>
): number | null {
  if (attemptsDesc.length === 0) return null;

  const bestBySection = new Map<
    string,
    {
      bestScore: number;
      maxScore: number | null;
      scaleTransform: string | null;
    }
  >();

  for (const attempt of attemptsDesc) {
    const breakdown = parseAttemptSectionBreakdown(
      attempt.section_breakdown_json,
      knownSectionTitles
    );
    for (const sec of breakdown) {
      if (sec.score === null || !Number.isFinite(sec.score)) continue;
      const existing = bestBySection.get(sec.sectionKey);
      if (!existing || sec.score > existing.bestScore) {
        bestBySection.set(sec.sectionKey, {
          bestScore: sec.score,
          maxScore: sec.maxScore,
          scaleTransform: sec.scaleTransform,
        });
      }
    }
  }

  if (bestBySection.size === 0) {
    return bestScore;
  }

  const values = Array.from(bestBySection.values());
  const allPercentile = values.every((v) => v.scaleTransform === "percentile");
  if (allPercentile) {
    const avg = values.reduce((sum, v) => sum + v.bestScore, 0) / values.length;
    return round2(Math.min(100, avg));
  }

  const rawSum = values.reduce((sum, v) => sum + v.bestScore, 0);

  // Determine a clean scale-compatible cap when sectional max bounds are known
  const allHaveMax = values.every(
    (v) => v.maxScore !== null && v.maxScore > 0 && v.bestScore <= v.maxScore
  );
  let cap: number | null = null;
  if (allHaveMax) {
    cap = values.reduce((sum, v) => sum + (v.maxScore ?? 0), 0);
  } else {
    const stageMarksWeightSum = stageSections.reduce(
      (sum, s) => sum + (typeof s.marks_weight === "number" ? s.marks_weight : 0),
      0
    );
    const maxAttemptMaxScore = attemptsDesc.reduce((m, a) => {
      const val =
        typeof a.max_score === "number" && Number.isFinite(a.max_score)
          ? a.max_score
          : 0;
      return Math.max(m, val);
    }, 0);
    if (
      stageMarksWeightSum > 0 &&
      values.every((v) => v.scaleTransform === "raw" || v.scaleTransform === null)
    ) {
      cap =
        maxAttemptMaxScore > 0
          ? Math.max(stageMarksWeightSum, maxAttemptMaxScore)
          : stageMarksWeightSum;
    } else if (
      maxAttemptMaxScore > 0 &&
      values.every((v) => v.scaleTransform === "raw" || v.scaleTransform === null)
    ) {
      cap = maxAttemptMaxScore;
    }
  }

  const finalVal = cap !== null && cap > 0 ? Math.min(rawSum, cap) : rawSum;
  return round2(finalVal);
}

function evaluateStageExemptions(params: {
  windows: AttemptWindow[];
  attemptsDesc: ExamMockAttempt[];
  stageSections: ExamSection[];
  knownSectionTitles: Map<string, string>;
}): {
  exemptionMinPercent: number | null;
  exemptionValidAttempts: number | null;
  exemptedSections: StageExemptionStatus[];
  exemptedPaperCount: number;
} {
  const { windows, attemptsDesc, stageSections, knownSectionTitles } = params;

  // Read exemption policy from the stage's attempt windows (preferring non-null policy)
  const policyWin =
    [...windows]
      .reverse()
      .find((w) => w.exemption_min_percent !== null) ?? windows[0];
  const exemptionMinPercent =
    policyWin &&
    typeof policyWin.exemption_min_percent === "number" &&
    Number.isFinite(policyWin.exemption_min_percent)
      ? policyWin.exemption_min_percent
      : null;
  const exemptionValidAttempts =
    policyWin &&
    typeof policyWin.exemption_valid_attempts === "number" &&
    Number.isFinite(policyWin.exemption_valid_attempts)
      ? Math.max(0, Math.floor(policyWin.exemption_valid_attempts))
      : null;

  if (attemptsDesc.length === 0 || exemptionMinPercent === null) {
    const manualExempt = stageSections.filter((s) => s.is_exempt);
    return {
      exemptionMinPercent,
      exemptionValidAttempts,
      exemptedSections: manualExempt.map((s) => ({
        sectionId: s.id,
        sectionTitle: s.title,
        earnedPercent: exemptionMinPercent ?? 100,
        earnedAt: "",
        attemptsRemaining: exemptionValidAttempts,
      })),
      exemptedPaperCount: manualExempt.length,
    };
  }

  const activeBySection = new Map<string, StageExemptionStatus>();
  const seenSectionsInAttempts = new Set<string>();

  for (let idx = 0; idx < attemptsDesc.length; idx += 1) {
    const attempt = attemptsDesc[idx];
    const breakdown = parseAttemptSectionBreakdown(
      attempt.section_breakdown_json,
      knownSectionTitles
    );
    for (const sec of breakdown) {
      seenSectionsInAttempts.add(sec.sectionKey);
      if (activeBySection.has(sec.sectionKey)) continue;
      if (sec.isExempt || sec.percentage === null) continue;
      if (sec.percentage < exemptionMinPercent) continue;

      // idx === 0 means earned in the latest attempt (0 subsequent attempts elapsed).
      // idx < exemptionValidAttempts means it has not yet expired for the next sitting.
      if (exemptionValidAttempts === null || idx < exemptionValidAttempts) {
        activeBySection.set(sec.sectionKey, {
          sectionId: sec.sectionKey,
          sectionTitle: sec.sectionTitle,
          earnedPercent: round2(sec.percentage),
          earnedAt: attempt.created_at,
          attemptsRemaining:
            exemptionValidAttempts === null
              ? null
              : Math.max(0, exemptionValidAttempts - idx),
        });
      }
    }
  }

  // Also preserve manually flagged is_exempt sections with no contradicting attempt history
  for (const sec of stageSections) {
    if (
      sec.is_exempt &&
      !activeBySection.has(sec.id) &&
      !seenSectionsInAttempts.has(sec.id)
    ) {
      activeBySection.set(sec.id, {
        sectionId: sec.id,
        sectionTitle: sec.title,
        earnedPercent: exemptionMinPercent,
        earnedAt: "",
        attemptsRemaining: exemptionValidAttempts,
      });
    }
  }

  const exemptedSections = Array.from(activeBySection.values());
  return {
    exemptionMinPercent,
    exemptionValidAttempts,
    exemptedSections,
    exemptedPaperCount: exemptedSections.length,
  };
}

/**
 * Lists all attempt windows for a track and computes multi-attempt aggregation
 * ('latest', 'best_of', 'superscore') + paper exemption validity per stage.
 */
export async function listTrackAttemptWindows(
  trackId: string,
  opts?: { autoSeed?: boolean },
  dbOverride?: DbClient
): Promise<TrackAttemptWindowsPayload> {
  const db = dbOverride ?? (await getDbClient());
  const track = await db.queryOne<{ id: string }>(
    "SELECT id FROM goal_tracks WHERE id = ?",
    [trackId]
  );
  if (!track) {
    throw new PrepPlannerError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }

  const stages = await db.query<ExamStage>(
    "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC",
    [trackId]
  );

  if (opts?.autoSeed && stages.length > 0) {
    await seedDefaultAttemptWindows({ trackId, stages }, db);
  }

  const stageIds = stages.map((s) => s.id);
  const windows: AttemptWindow[] =
    stageIds.length > 0
      ? await db.query<AttemptWindow>(
          `SELECT aw.*, es.title AS stage_title
           FROM attempt_windows aw
           JOIN exam_stages es ON es.id = aw.stage_id
           WHERE aw.stage_id IN (${stageIds.map(() => "?").join(",")})
           ORDER BY es.order_index ASC, aw.order_index ASC`,
          stageIds
        )
      : [];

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
  const knownSectionTitles = new Map(sections.map((s) => [s.id, s.title]));

  const tieBreaker = db.dialect === "sqlite" ? "rowid" : "id";
  const rawAttempts = await db.query<
    Omit<ExamMockAttempt, "qualified"> & { qualified: number | null }
  >(
    `SELECT * FROM exam_mock_attempts
     WHERE track_id = ?
     ORDER BY created_at DESC, ${tieBreaker} DESC`,
    [trackId]
  );
  const attempts: ExamMockAttempt[] = rawAttempts.map((a) => ({
    ...a,
    qualified: a.qualified === null ? null : Boolean(a.qualified),
  }));

  const windowsByStage = new Map<string, AttemptWindow[]>();
  for (const w of windows) {
    const arr = windowsByStage.get(w.stage_id) ?? [];
    arr.push(w);
    windowsByStage.set(w.stage_id, arr);
  }

  const sectionsByStage = new Map<string, ExamSection[]>();
  for (const sec of sections) {
    const arr = sectionsByStage.get(sec.stage_id) ?? [];
    arr.push(sec);
    sectionsByStage.set(sec.stage_id, arr);
  }

  const attemptsByStage = new Map<string, ExamMockAttempt[]>();
  for (const att of attempts) {
    if (!att.stage_id) continue;
    const arr = attemptsByStage.get(att.stage_id) ?? [];
    arr.push(att);
    attemptsByStage.set(att.stage_id, arr);
  }

  const stageSummaries: StageAttemptSummary[] = stages.map((stage) => {
    const stageWindows = windowsByStage.get(stage.id) ?? [];
    const stageSections = sectionsByStage.get(stage.id) ?? [];
    const stageAttempts = attemptsByStage.get(stage.id) ?? [];

    const aggregationRule = resolveStageAggregationRule(stageWindows);
    const numericScores = stageAttempts
      .map(getAttemptNumericScore)
      .filter((s): s is number => s !== null);

    const latestScore = numericScores.length > 0 ? numericScores[0] : null;
    const bestScore =
      numericScores.length > 0 ? round2(Math.max(...numericScores)) : null;
    const superscore = computeStageSuperscore(
      stageAttempts,
      bestScore,
      stageSections,
      knownSectionTitles
    );

    let effectiveScore: number | null;
    switch (aggregationRule) {
      case "best_of":
        effectiveScore = bestScore;
        break;
      case "superscore":
        effectiveScore = superscore;
        break;
      case "latest":
      default:
        effectiveScore = latestScore;
        break;
    }

    const exemptions = evaluateStageExemptions({
      windows: stageWindows,
      attemptsDesc: stageAttempts,
      stageSections,
      knownSectionTitles,
    });

    return {
      stageId: stage.id,
      stageTitle: stage.title,
      aggregationRule,
      effectiveScore,
      latestScore,
      bestScore,
      superscore,
      exemptedPaperCount: exemptions.exemptedPaperCount,
      attemptCount: stageAttempts.length,
      exemptionMinPercent: exemptions.exemptionMinPercent,
      exemptionValidAttempts: exemptions.exemptionValidAttempts,
      exemptedSections: exemptions.exemptedSections,
    };
  });

  return { windows, stageSummaries };
}

const VALID_AGGREGATION_RULES = new Set<AttemptAggregationRule>([
  "latest",
  "best_of",
  "superscore",
]);

function normalizeOptionalDateInput(
  raw: string | null | undefined,
  fieldLabel: string
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const normalized = normalizeIsoDate(trimmed);
  if (!normalized) {
    throw new PrepPlannerError(
      `Invalid ${fieldLabel}: "${raw}". Expected YYYY-MM-DD.`,
      400,
      "INVALID_DATE"
    );
  }
  return normalized;
}

/**
 * Inserts or updates an attempt_windows row and optionally syncs aggregation_rule across the stage.
 */
export async function upsertAttemptWindow(
  input: UpsertAttemptWindowInput,
  dbOverride?: DbClient
): Promise<AttemptWindow> {
  const db = dbOverride ?? (await getDbClient());

  const stage = await db.queryOne<ExamStage>(
    "SELECT * FROM exam_stages WHERE id = ?",
    [input.stageId]
  );
  if (!stage) {
    throw new PrepPlannerError("Exam stage not found.", 404, "STAGE_NOT_FOUND");
  }
  if (input.trackId && stage.track_id !== input.trackId) {
    throw new PrepPlannerError(
      "Stage does not belong to this goal track.",
      404,
      "STAGE_NOT_FOUND"
    );
  }

  let existing: AttemptWindow | undefined;
  if (input.id) {
    existing =
      (await db.queryOne<AttemptWindow>(
        "SELECT * FROM attempt_windows WHERE id = ?",
        [input.id]
      )) ?? undefined;
    if (!existing) {
      throw new PrepPlannerError(
        "Attempt window not found.",
        404,
        "WINDOW_NOT_FOUND"
      );
    }
    const existingStage = await db.queryOne<{ track_id: string }>(
      "SELECT track_id FROM exam_stages WHERE id = ?",
      [existing.stage_id]
    );
    if (input.trackId && existingStage?.track_id !== input.trackId) {
      throw new PrepPlannerError(
        "Attempt window does not belong to this track.",
        404,
        "WINDOW_NOT_FOUND"
      );
    }
  }

  const label =
    input.label !== undefined
      ? String(input.label).trim()
      : existing?.label ?? "";
  if (!label) {
    throw new PrepPlannerError(
      "Attempt window label is required.",
      400,
      "INVALID_LABEL"
    );
  }

  const aggregationRule: AttemptAggregationRule =
    input.aggregationRule !== undefined
      ? input.aggregationRule
      : existing?.aggregation_rule ?? "latest";
  if (!VALID_AGGREGATION_RULES.has(aggregationRule)) {
    throw new PrepPlannerError(
      `Invalid aggregation_rule "${String(aggregationRule)}".`,
      400,
      "INVALID_AGGREGATION_RULE"
    );
  }

  const regStart = normalizeOptionalDateInput(
    input.registrationStart,
    "registration_start"
  );
  const regEnd = normalizeOptionalDateInput(
    input.registrationEnd,
    "registration_end"
  );
  const examDate = normalizeOptionalDateInput(input.examDate, "exam_date");

  const nextRegStart =
    regStart !== undefined ? regStart : existing?.registration_start ?? null;
  const nextRegEnd =
    regEnd !== undefined ? regEnd : existing?.registration_end ?? null;
  const nextExamDate =
    examDate !== undefined ? examDate : existing?.exam_date ?? null;

  let nextExemptionMin: number | null;
  if (input.exemptionMinPercent === undefined) {
    nextExemptionMin = existing?.exemption_min_percent ?? null;
  } else if (input.exemptionMinPercent === null) {
    nextExemptionMin = null;
  } else {
    const num = Number(input.exemptionMinPercent);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      throw new PrepPlannerError(
        "exemption_min_percent must be between 0 and 100.",
        400,
        "INVALID_EXEMPTION_PERCENT"
      );
    }
    nextExemptionMin = round2(num);
  }

  let nextValidAttempts: number | null;
  if (input.exemptionValidAttempts === undefined) {
    nextValidAttempts = existing?.exemption_valid_attempts ?? null;
  } else if (input.exemptionValidAttempts === null) {
    nextValidAttempts = null;
  } else {
    const num = Number(input.exemptionValidAttempts);
    if (!Number.isFinite(num) || num < 0) {
      throw new PrepPlannerError(
        "exemption_valid_attempts must be a non-negative integer.",
        400,
        "INVALID_EXEMPTION_ATTEMPTS"
      );
    }
    nextValidAttempts = Math.floor(num);
  }

  let windowId = existing?.id ?? newId();

  await db.transaction(async (tx) => {
    if (existing) {
      const nextOrderIndex =
        typeof input.orderIndex === "number" && Number.isFinite(input.orderIndex)
          ? Math.floor(input.orderIndex)
          : existing.order_index;

      await tx.execute(
        `UPDATE attempt_windows
         SET stage_id = ?, label = ?, registration_start = ?, registration_end = ?,
             exam_date = ?, aggregation_rule = ?, exemption_min_percent = ?,
             exemption_valid_attempts = ?, order_index = ?
         WHERE id = ?`,
        [
          stage.id,
          label,
          nextRegStart,
          nextRegEnd,
          nextExamDate,
          aggregationRule,
          nextExemptionMin,
          nextValidAttempts,
          nextOrderIndex,
          existing.id,
        ]
      );
      windowId = existing.id;
    } else {
      const maxOrderRow = await tx.queryOne<{ max_idx: number }>(
        "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM attempt_windows WHERE stage_id = ?",
        [stage.id]
      );
      const orderIndex =
        typeof input.orderIndex === "number" && Number.isFinite(input.orderIndex)
          ? Math.floor(input.orderIndex)
          : Number(maxOrderRow?.max_idx ?? -1) + 1;

      await tx.execute(
        `INSERT INTO attempt_windows (
          id, stage_id, label, registration_start, registration_end, exam_date,
          aggregation_rule, exemption_min_percent, exemption_valid_attempts, order_index
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          windowId,
          stage.id,
          label,
          nextRegStart,
          nextRegEnd,
          nextExamDate,
          aggregationRule,
          nextExemptionMin,
          nextValidAttempts,
          orderIndex,
        ]
      );
    }

    if (input.applyRuleToStage && input.aggregationRule !== undefined) {
      await tx.execute(
        "UPDATE attempt_windows SET aggregation_rule = ? WHERE stage_id = ?",
        [aggregationRule, stage.id]
      );
    }

    await tx.execute("UPDATE goal_tracks SET updated_at = ? WHERE id = ?", [
      nowIso(),
      stage.track_id,
    ]);
  });

  const saved = await db.queryOne<AttemptWindow>(
    `SELECT aw.*, es.title AS stage_title
     FROM attempt_windows aw
     JOIN exam_stages es ON es.id = aw.stage_id
     WHERE aw.id = ?`,
    [windowId]
  );
  if (!saved) {
    throw new PrepPlannerError(
      "Failed to retrieve saved attempt window.",
      500,
      "PERSISTENCE_ERROR"
    );
  }
  return saved;
}

/**
 * Deletes an attempt window owned by trackId.
 */
export async function deleteAttemptWindow(
  windowId: string,
  trackId: string,
  dbOverride?: DbClient
): Promise<{ deleted: boolean; windowId: string }> {
  const db = dbOverride ?? (await getDbClient());
  const existing = await db.queryOne<{ id: string }>(
    `SELECT aw.id
     FROM attempt_windows aw
     JOIN exam_stages es ON es.id = aw.stage_id
     WHERE aw.id = ? AND es.track_id = ?`,
    [windowId, trackId]
  );

  if (!existing) {
    throw new PrepPlannerError(
      "Attempt window not found for this track.",
      404,
      "WINDOW_NOT_FOUND"
    );
  }

  const res = await db.execute("DELETE FROM attempt_windows WHERE id = ?", [
    windowId,
  ]);
  return { deleted: res.changes > 0, windowId };
}
