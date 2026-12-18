import { LOCAL_GUEST_USER_ID, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { sqlGroupConcat } from "@/lib/db/dialect";
import type { ChunkStatus } from "@/lib/types";
import type {
  CaDaySummary,
  CaEntry,
  CaEntryStatus,
  CaIssueThread,
  CaRelevance,
  CaSource,
} from "@/types/study-studio-v6";

export const CA_STATUS_PRECEDENCE: readonly CaEntryStatus[] = [
  "verified",
  "needs_review",
  "supposedly_consumed",
  "reading",
  "unread",
] as const;

export const VALID_CA_STATUSES = new Set<CaEntryStatus>(CA_STATUS_PRECEDENCE);

export const VALID_CA_RELEVANCES = new Set<CaRelevance>([
  "high",
  "medium",
  "low",
]);

const CA_TO_CHUNK_STATUS: Record<CaEntryStatus, ChunkStatus> = {
  unread: "unopened",
  reading: "in_progress",
  supposedly_consumed: "supposedly_consumed",
  needs_review: "needs_review",
  verified: "verified",
};

export function isValidCaStatus(val: unknown): val is CaEntryStatus {
  return (
    typeof val === "string" && VALID_CA_STATUSES.has(val as CaEntryStatus)
  );
}

export function isValidCaRelevance(val: unknown): val is CaRelevance {
  return (
    typeof val === "string" && VALID_CA_RELEVANCES.has(val as CaRelevance)
  );
}

export function isValidIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  return d <= getDaysInMonth(y, m);
}

export function isValidYearMonth(raw: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(raw)) return false;
  const [y, m] = raw.split("-").map(Number);
  return y >= 1990 && y <= 2100 && m >= 1 && m <= 12;
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function formatIsoDateUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function todayIsoDate(): string {
  return formatIsoDateUtc(new Date());
}

export function currentYearMonth(): string {
  return todayIsoDate().slice(0, 7);
}

/**
 * Enumerates every YYYY-MM-DD date from `dateFrom` through `dateTo` inclusive.
 * Caps at 400 days to guard against accidental huge ranges.
 */
export function enumerateDatesInRange(
  dateFrom: string,
  dateTo: string,
  maxDays = 400
): string[] {
  if (!isValidIsoDate(dateFrom) || !isValidIsoDate(dateTo)) return [];
  if (dateFrom > dateTo) return [];

  const [y1, m1, d1] = dateFrom.split("-").map(Number);
  const [y2, m2, d2] = dateTo.split("-").map(Number);
  const cursor = new Date(Date.UTC(y1, m1 - 1, d1));
  const end = new Date(Date.UTC(y2, m2 - 1, d2));

  const out: string[] = [];
  while (cursor.getTime() <= end.getTime() && out.length < maxDays) {
    out.push(formatIsoDateUtc(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/**
 * Computes the dominant per-day status from entry status counts.
 * Uses the prevailing status count and resolves ties strictly in order:
 * `verified > needs_review > supposedly_consumed > reading > unread > empty`.
 */
export function computeDominantDayStatus(counts: {
  verifiedCount: number;
  needsReviewCount: number;
  consumedCount: number;
  readingCount: number;
  unreadCount: number;
}): "empty" | CaEntryStatus {
  const total =
    counts.verifiedCount +
    counts.needsReviewCount +
    counts.consumedCount +
    counts.readingCount +
    counts.unreadCount;
  if (total <= 0) return "empty";

  const ranked: Array<{ status: CaEntryStatus; count: number }> = [
    { status: "verified", count: counts.verifiedCount },
    { status: "needs_review", count: counts.needsReviewCount },
    { status: "supposedly_consumed", count: counts.consumedCount },
    { status: "reading", count: counts.readingCount },
    { status: "unread", count: counts.unreadCount },
  ];

  let best = ranked[0];
  for (let i = 1; i < ranked.length; i++) {
    if (ranked[i].count > best.count) {
      best = ranked[i];
    }
  }
  return best.status;
}

export function createEmptyDaySummary(date: string): CaDaySummary {
  return {
    date,
    entryCount: 0,
    publications: [],
    themes: [],
    verifiedCount: 0,
    needsReviewCount: 0,
    consumedCount: 0,
    readingCount: 0,
    unreadCount: 0,
    dominantStatus: "empty",
  };
}

export type CaSummaryEntryLike = Pick<
  CaEntry,
  "event_date" | "publication_name" | "theme" | "status"
>;

export function aggregateDaySummaries(
  entries: CaSummaryEntryLike[]
): Map<string, CaDaySummary> {
  const acc = new Map<
    string,
    {
      entryCount: number;
      publications: Set<string>;
      themes: Set<string>;
      verifiedCount: number;
      needsReviewCount: number;
      consumedCount: number;
      readingCount: number;
      unreadCount: number;
    }
  >();

  for (const entry of entries) {
    if (!isValidIsoDate(entry.event_date)) continue;
    let bucket = acc.get(entry.event_date);
    if (!bucket) {
      bucket = {
        entryCount: 0,
        publications: new Set(),
        themes: new Set(),
        verifiedCount: 0,
        needsReviewCount: 0,
        consumedCount: 0,
        readingCount: 0,
        unreadCount: 0,
      };
      acc.set(entry.event_date, bucket);
    }

    bucket.entryCount += 1;
    if (entry.publication_name?.trim()) {
      bucket.publications.add(entry.publication_name.trim());
    }
    if (entry.theme?.trim()) {
      bucket.themes.add(entry.theme.trim());
    }

    switch (entry.status) {
      case "verified":
        bucket.verifiedCount += 1;
        break;
      case "needs_review":
        bucket.needsReviewCount += 1;
        break;
      case "supposedly_consumed":
        bucket.consumedCount += 1;
        break;
      case "reading":
        bucket.readingCount += 1;
        break;
      default:
        bucket.unreadCount += 1;
        break;
    }
  }

  const out = new Map<string, CaDaySummary>();
  for (const [date, b] of acc.entries()) {
    out.set(date, {
      date,
      entryCount: b.entryCount,
      publications: Array.from(b.publications).sort(),
      themes: Array.from(b.themes).sort(),
      verifiedCount: b.verifiedCount,
      needsReviewCount: b.needsReviewCount,
      consumedCount: b.consumedCount,
      readingCount: b.readingCount,
      unreadCount: b.unreadCount,
      dominantStatus: computeDominantDayStatus(b),
    });
  }
  return out;
}

export function computeMissingDates(params: {
  coveredDates: Iterable<string>;
  dateFrom: string;
  dateTo: string;
}): string[] {
  const covered = new Set<string>();
  for (const d of params.coveredDates) {
    if (isValidIsoDate(d)) covered.add(d);
  }
  return enumerateDatesInRange(params.dateFrom, params.dateTo).filter(
    (d) => !covered.has(d)
  );
}

export interface CaMonthGridResult {
  yearMonth: string;
  year: number;
  month: number;
  daysInMonth: number;
  firstWeekday: number; // 0 = Sun .. 6 = Sat
  days: CaDaySummary[];
  missingDates: string[];
  totalEntries: number;
  activeDays: number;
}

export function buildMonthGrid(params: {
  yearMonth: string;
  entries: CaSummaryEntryLike[];
  missingWindowStart?: string | null;
  missingWindowEnd?: string | null;
}): CaMonthGridResult {
  const safeYm = isValidYearMonth(params.yearMonth)
    ? params.yearMonth
    : currentYearMonth();
  const [year, month] = safeYm.split("-").map(Number);
  const daysInMonth = getDaysInMonth(year, month);
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();

  const monthEntries = params.entries.filter((e) =>
    e.event_date.startsWith(`${safeYm}-`)
  );
  const summaryMap = aggregateDaySummaries(monthEntries);

  const days: CaDaySummary[] = [];
  let totalEntries = 0;
  let activeDays = 0;

  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${safeYm}-${String(d).padStart(2, "0")}`;
    const summary = summaryMap.get(iso) ?? createEmptyDaySummary(iso);
    days.push(summary);
    totalEntries += summary.entryCount;
    if (summary.entryCount > 0) activeDays += 1;
  }

  const monthStart = `${safeYm}-01`;
  const monthEnd = `${safeYm}-${String(daysInMonth).padStart(2, "0")}`;
  const today = todayIsoDate();
  const defaultEnd =
    safeYm === today.slice(0, 7)
      ? today
      : safeYm < today.slice(0, 7)
        ? monthEnd
        : monthStart;

  const rangeStart =
    params.missingWindowStart && isValidIsoDate(params.missingWindowStart)
      ? params.missingWindowStart
      : monthStart;
  const rangeEnd =
    params.missingWindowEnd && isValidIsoDate(params.missingWindowEnd)
      ? params.missingWindowEnd
      : defaultEnd;

  const allSummaryMap = aggregateDaySummaries(params.entries);
  const missingDates =
    rangeStart <= rangeEnd
      ? computeMissingDates({
          coveredDates: allSummaryMap.keys(),
          dateFrom: rangeStart,
          dateTo: rangeEnd,
        })
      : [];

  return {
    yearMonth: safeYm,
    year,
    month,
    daysInMonth,
    firstWeekday,
    days,
    missingDates,
    totalEntries,
    activeDays,
  };
}

export interface CaYearHeatmapMonthSummary {
  month: string; // YYYY-MM
  entryCount: number;
  verifiedCount: number;
  needsReviewCount: number;
  activeDays: number;
  daysInMonth: number;
}

export interface CaYearHeatmapResult {
  year: number;
  months: CaYearHeatmapMonthSummary[];
  days: CaDaySummary[];
  totalEntries: number;
  activeDays: number;
}

export function buildYearHeatmap(params: {
  year: number;
  entries: CaSummaryEntryLike[];
}): CaYearHeatmapResult {
  const year =
    Number.isInteger(params.year) && params.year >= 1990 && params.year <= 2100
      ? params.year
      : new Date().getUTCFullYear();
  const yearPrefix = `${year}-`;
  const yearEntries = params.entries.filter((e) =>
    e.event_date.startsWith(yearPrefix)
  );
  const summaryMap = aggregateDaySummaries(yearEntries);

  const months: CaYearHeatmapMonthSummary[] = [];
  const days: CaDaySummary[] = [];
  let totalEntries = 0;
  let activeDays = 0;

  for (let m = 1; m <= 12; m++) {
    const ym = `${year}-${String(m).padStart(2, "0")}`;
    const dim = getDaysInMonth(year, m);
    let mEntries = 0;
    let mVerified = 0;
    let mReview = 0;
    let mActive = 0;

    for (let d = 1; d <= dim; d++) {
      const iso = `${ym}-${String(d).padStart(2, "0")}`;
      const summary = summaryMap.get(iso) ?? createEmptyDaySummary(iso);
      days.push(summary);
      mEntries += summary.entryCount;
      mVerified += summary.verifiedCount;
      mReview += summary.needsReviewCount;
      if (summary.entryCount > 0) mActive += 1;
    }

    months.push({
      month: ym,
      entryCount: mEntries,
      verifiedCount: mVerified,
      needsReviewCount: mReview,
      activeDays: mActive,
      daysInMonth: dim,
    });
    totalEntries += mEntries;
    activeDays += mActive;
  }

  return {
    year,
    months,
    days,
    totalEntries,
    activeDays,
  };
}

// ---------------- TOPIC TOKENS & ISSUE THREAD LINKING ----------------

const ENGLISH_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "these", "those",
  "into", "over", "under", "amid", "after", "before", "between", "against",
  "about", "above", "below", "through", "during", "within", "without", "across",
  "says", "said", "told", "new", "more", "most", "some", "many", "such",
  "also", "been", "being", "have", "has", "had", "will", "would", "could",
  "should", "shall", "may", "might", "can", "are", "was", "were", "not",
  "its", "their", "our", "your", "india", "indian", "govt", "government",
  "ministry", "minister", "union", "state", "states", "national", "center",
  "centre", "central", "news", "editorial", "report", "reports", "update",
  "today", "week", "month", "year", "years", "first", "second", "third",
  "launches", "launched", "launch", "announces", "announced", "approves",
  "approved", "holds", "held", "sets", "set", "key", "highlights",
]);

const HINDI_STOPWORDS = new Set([
  "का", "के", "की", "को", "में", "से", "पर", "ने", "और", "एवं", "तथा",
  "या", "एक", "यह", "वह", "इस", "उस", "इन", "उन", "है", "हैं", "था", "थी",
  "थे", "हो", "हुआ", "हुई", "हुए", "किया", "गया", "गई", "कहा", "लिए", "द्वारा",
  "साथ", "बाद", "पहले", "नए", "नई", "नया", "भी", "ही", "तो", "कि", "जो",
  "भारत", "सरकार", "केंद्र", "राज्य", "मंत्रालय", "मंत्री", "देश", "आज",
]);

const UPPER_SHORT_ACRONYMS = new Set([
  "AI", "UN", "EU", "US", "UK", "SC", "HC", "EC", "PM", "CM", "G7", "G20",
  "RBI", "GDP", "GST", "IMF", "WTO", "WHO", "COP", "ISRO", "DRDO", "SEBI",
  "NITI", "CBI", "ED", "NIA", "BRICS", "NATO", "ASEAN", "QUAD", "UPI", "CBDC",
  "MSP", "FDI", "EV", "5G", "6G",
]);

export function extractTopicTokens(text: string): string[] {
  const cleaned = (text || "")
    .replace(/[`*_#>\[\]()]/g, " ")
    .replace(/[.,;:!?'"“”‘’/\\|—–\-]+/g, " ")
    .trim();
  if (!cleaned) return [];

  const rawWords = cleaned.split(/\s+/).filter(Boolean);
  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const w of rawWords) {
    const upper = w.toUpperCase();
    const isDevanagari = /[\u0900-\u097F]/.test(w);
    const lower = w.toLowerCase();

    if (isDevanagari) {
      if (w.length < 2 || HINDI_STOPWORDS.has(w)) continue;
      if (!seen.has(w)) {
        seen.add(w);
        tokens.push(w);
      }
      continue;
    }

    if (/^\d+$/.test(lower)) continue;
    if (UPPER_SHORT_ACRONYMS.has(upper)) {
      if (!seen.has(lower)) {
        seen.add(lower);
        tokens.push(lower);
      }
      continue;
    }

    if (lower.length < 3 || ENGLISH_STOPWORDS.has(lower)) continue;
    // Light stem normalization for common plurals/gerunds
    const normalized =
      lower.length > 5 && lower.endsWith("ies")
        ? `${lower.slice(0, -3)}y`
        : lower.length > 4 && lower.endsWith("s") && !lower.endsWith("ss")
          ? lower.slice(0, -1)
          : lower;

    if (normalized.length < 3 || ENGLISH_STOPWORDS.has(normalized)) continue;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      tokens.push(normalized);
    }
  }

  return tokens;
}

export function deriveThreadTitleFromHeadline(
  headline: string,
  theme: string
): string {
  const cleaned = headline
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/\(\d{4}-\d{2}-\d{2}\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length <= 6) {
    return cleaned || `${theme} Thread`;
  }
  // Keep up to 6 meaningful words for a concise continuing thread label
  return words.slice(0, 6).join(" ").replace(/[,:;.\-–—]+$/, "");
}

function tokenOverlapScore(
  entryTokens: string[],
  candidateTokens: string[],
  sameTheme: boolean
): { sharedCount: number; jaccard: number; score: number } {
  if (entryTokens.length === 0 || candidateTokens.length === 0) {
    return { sharedCount: 0, jaccard: 0, score: 0 };
  }
  const setA = new Set(entryTokens);
  const setB = new Set(candidateTokens);
  let shared = 0;
  for (const t of setA) {
    if (setB.has(t)) shared += 1;
  }
  if (shared === 0) return { sharedCount: 0, jaccard: 0, score: 0 };
  const union = new Set([...setA, ...setB]).size;
  const jaccard = union > 0 ? shared / union : 0;
  const score = jaccard + (sameTheme ? 0.14 : 0) + (shared >= 2 ? 0.15 : 0);
  return { sharedCount: shared, jaccard, score };
}

// ---------------- DB QUERIES & MUTATIONS ----------------

export interface CaEntryFilters {
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  publication?: string;
  publications?: string[];
  language?: string;
  theme?: string;
  themes?: string[];
  status?: CaEntryStatus;
  unverifiedOnly?: boolean;
  issueThreadId?: string;
  search?: string;
  userId?: string | null;
}

export type CaEntryWithSourceMeta = CaEntry & {
  source_language?: string;
  source_format?: string;
  coverage_type?: string;
};

export async function listCaSources(
  subjectId: string,
  userId?: string | null
): Promise<CaSource[]> {
  const db = await getDbClient();
  if (userId) {
    return db.query<CaSource>(
      `SELECT * FROM ca_sources
         WHERE subject_id = ? AND user_id = ?
         ORDER BY edition_date DESC, created_at DESC`,
      [subjectId, userId]
    );
  }
  return db.query<CaSource>(
    `SELECT * FROM ca_sources
       WHERE subject_id = ?
       ORDER BY edition_date DESC, created_at DESC`,
    [subjectId]
  );
}

export async function listCaEntries(
  subjectId: string,
  filters: CaEntryFilters = {}
): Promise<CaEntryWithSourceMeta[]> {
  const db = await getDbClient();
  const clauses: string[] = ["e.subject_id = ?"];
  const params: unknown[] = [subjectId];

  if (filters.userId) {
    clauses.push("e.user_id = ?");
    params.push(filters.userId);
  }
  if (filters.date && isValidIsoDate(filters.date)) {
    clauses.push("e.event_date = ?");
    params.push(filters.date);
  }
  if (filters.dateFrom && isValidIsoDate(filters.dateFrom)) {
    clauses.push("e.event_date >= ?");
    params.push(filters.dateFrom);
  }
  if (filters.dateTo && isValidIsoDate(filters.dateTo)) {
    clauses.push("e.event_date <= ?");
    params.push(filters.dateTo);
  }
  if (filters.publication?.trim()) {
    clauses.push("LOWER(e.publication_name) = LOWER(?)");
    params.push(filters.publication.trim());
  }
  if (filters.publications && filters.publications.length > 0) {
    const cleanPubs = filters.publications.map((p) => p.trim()).filter(Boolean);
    if (cleanPubs.length > 0) {
      clauses.push(
        `LOWER(e.publication_name) IN (${cleanPubs.map(() => "LOWER(?)").join(",")})`
      );
      params.push(...cleanPubs);
    }
  }
  if (filters.language?.trim()) {
    clauses.push("LOWER(cs.language) = LOWER(?)");
    params.push(filters.language.trim());
  }
  if (filters.theme?.trim()) {
    clauses.push("LOWER(e.theme) = LOWER(?)");
    params.push(filters.theme.trim());
  }
  if (filters.themes && filters.themes.length > 0) {
    const cleanThemes = filters.themes.map((t) => t.trim()).filter(Boolean);
    if (cleanThemes.length > 0) {
      clauses.push(
        `LOWER(e.theme) IN (${cleanThemes.map(() => "LOWER(?)").join(",")})`
      );
      params.push(...cleanThemes);
    }
  }
  if (filters.status && isValidCaStatus(filters.status)) {
    clauses.push("e.status = ?");
    params.push(filters.status);
  }
  if (filters.unverifiedOnly) {
    clauses.push("e.status != 'verified'");
  }
  if (filters.issueThreadId?.trim()) {
    clauses.push("e.issue_thread_id = ?");
    params.push(filters.issueThreadId.trim());
  }
  if (filters.search?.trim()) {
    const q = `%${filters.search.trim()}%`;
    clauses.push(
      "(e.headline LIKE ? OR e.summary_markdown LIKE ? OR e.publication_name LIKE ?)"
    );
    params.push(q, q, q);
  }

  return db.query<CaEntryWithSourceMeta>(
    `SELECT e.*,
              cs.language AS source_language,
              cs.source_format AS source_format,
              cs.coverage_type AS coverage_type
       FROM ca_entries e
       JOIN ca_sources cs ON cs.id = e.ca_source_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY e.event_date DESC, e.created_at DESC`,
    params
  );
}

export async function getCaEntry(
  entryId: string
): Promise<CaEntryWithSourceMeta | null> {
  const db = await getDbClient();
  const row =
    (await db.queryOne<CaEntryWithSourceMeta>(
      `SELECT e.*,
              cs.language AS source_language,
              cs.source_format AS source_format,
              cs.coverage_type AS coverage_type
       FROM ca_entries e
       JOIN ca_sources cs ON cs.id = e.ca_source_id
       WHERE e.id = ?`,
      [entryId]
    )) ?? undefined;
  return row ?? null;
}

export async function recomputeIssueThreadStats(
  threadId: string
): Promise<CaIssueThread | null> {
  const db = await getDbClient();
  const thread =
    (await db.queryOne<CaIssueThread>(
      "SELECT * FROM ca_issue_threads WHERE id = ?",
      [threadId]
    )) ?? undefined;
  if (!thread) return null;

  const stats = await db.queryOne<{
    cnt: number | string;
    min_date: string | null;
    max_date: string | null;
  }>(
    `SELECT COUNT(*) AS cnt,
              MIN(event_date) AS min_date,
              MAX(event_date) AS max_date
       FROM ca_entries
       WHERE issue_thread_id = ?`,
    [threadId]
  );

  const cnt = Number(stats?.cnt ?? 0);
  if (cnt <= 0 || !stats?.min_date || !stats?.max_date) {
    await db.execute("DELETE FROM ca_issue_threads WHERE id = ?", [threadId]);
    return null;
  }

  const ts = nowIso();
  await db.execute(
    `UPDATE ca_issue_threads
     SET first_date = ?, latest_date = ?, entry_count = ?, updated_at = ?
     WHERE id = ?`,
    [stats.min_date, stats.max_date, cnt, ts, threadId]
  );

  return (await db.queryOne<CaIssueThread>(
    "SELECT * FROM ca_issue_threads WHERE id = ?",
    [threadId]
  ))!;
}

/**
 * Matches a newly extracted CA entry against existing `ca_issue_threads` in the
 * same subject using normalized headline + key-fact topic tokens and theme, or
 * creates a new thread if no existing continuing thread matches.
 */
export async function linkEntryToIssueThread(params: {
  subjectId: string;
  userId?: string | null;
  headline: string;
  theme: string;
  eventDate: string;
  keyFacts?: string[];
  summaryMarkdown?: string;
}): Promise<CaIssueThread> {
  const db = await getDbClient();
  const effectiveUserId = params.userId?.trim() || LOCAL_GUEST_USER_ID;
  const entryTokens = extractTopicTokens(
    [
      params.headline,
      ...(params.keyFacts ?? []).slice(0, 3),
    ].join(" ")
  );

  const existingThreads = await db.query<
    CaIssueThread & { entry_headlines?: string | null }
  >(
    `SELECT t.*,
              (SELECT ${sqlGroupConcat("e.headline", "' | '", db.dialect)}
               FROM ca_entries e
               WHERE e.issue_thread_id = t.id) AS entry_headlines
       FROM ca_issue_threads t
       WHERE t.subject_id = ?
       ORDER BY t.latest_date DESC, t.entry_count DESC`,
    [params.subjectId]
  );

  let bestThread: CaIssueThread | null = null;
  let bestScore = 0;

  for (const t of existingThreads) {
    const candidateTokens = extractTopicTokens(
      `${t.title} ${t.entry_headlines || ""}`
    );
    const sameTheme = t.theme.toLowerCase() === params.theme.toLowerCase();
    const { sharedCount, jaccard, score } = tokenOverlapScore(
      entryTokens,
      candidateTokens,
      sameTheme
    );

    const isStrongMatch =
      sharedCount >= 2 ||
      (sharedCount >= 1 && jaccard >= 0.25 && sameTheme);

    if (isStrongMatch && score > bestScore) {
      bestScore = score;
      bestThread = t;
    }
  }

  const ts = nowIso();
  if (bestThread) {
    const nextFirst =
      params.eventDate < bestThread.first_date
        ? params.eventDate
        : bestThread.first_date;
    const nextLatest =
      params.eventDate > bestThread.latest_date
        ? params.eventDate
        : bestThread.latest_date;

    await db.execute(
      `UPDATE ca_issue_threads
       SET first_date = ?, latest_date = ?, entry_count = entry_count + 1, updated_at = ?
       WHERE id = ?`,
      [nextFirst, nextLatest, ts, bestThread.id]
    );

    return (await db.queryOne<CaIssueThread>(
      "SELECT * FROM ca_issue_threads WHERE id = ?",
      [bestThread.id]
    ))!;
  }

  const id = newId();
  const title = deriveThreadTitleFromHeadline(params.headline, params.theme);
  await db.execute(
    `INSERT INTO ca_issue_threads (
      id, user_id, subject_id, title, theme, first_date, latest_date, entry_count, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [
      id,
      effectiveUserId,
      params.subjectId,
      title,
      params.theme,
      params.eventDate,
      params.eventDate,
      ts,
    ]
  );

  return (await db.queryOne<CaIssueThread>(
    "SELECT * FROM ca_issue_threads WHERE id = ?",
    [id]
  ))!;
}

export async function updateCaEntry(
  entryId: string,
  patch: {
    status?: CaEntryStatus;
    headline?: string;
    theme?: string;
    relevance?: CaRelevance;
    summary_markdown?: string;
    key_facts?: string[];
    event_date?: string;
    publication_name?: string;
    issue_thread_id?: string | null;
    last_tested_at?: string | null;
  }
): Promise<CaEntryWithSourceMeta | null> {
  const existing = await getCaEntry(entryId);
  if (!existing) return null;

  const db = await getDbClient();
  const ts = nowIso();
  const nextStatus =
    patch.status && isValidCaStatus(patch.status)
      ? patch.status
      : existing.status;
  const nextHeadline =
    patch.headline !== undefined && patch.headline.trim()
      ? patch.headline.trim()
      : existing.headline;
  const nextTheme =
    patch.theme !== undefined && patch.theme.trim()
      ? patch.theme.trim()
      : existing.theme;
  const nextRelevance =
    patch.relevance && isValidCaRelevance(patch.relevance)
      ? patch.relevance
      : existing.relevance;
  const nextSummary =
    patch.summary_markdown !== undefined
      ? patch.summary_markdown.trim()
      : existing.summary_markdown;
  const nextKeyFacts =
    patch.key_facts !== undefined
      ? JSON.stringify(patch.key_facts)
      : existing.key_facts_json;
  const nextEventDate =
    patch.event_date && isValidIsoDate(patch.event_date)
      ? patch.event_date
      : existing.event_date;
  const nextPublication =
    patch.publication_name !== undefined && patch.publication_name.trim()
      ? patch.publication_name.trim()
      : existing.publication_name;
  const nextThreadId =
    patch.issue_thread_id !== undefined
      ? patch.issue_thread_id
      : existing.issue_thread_id;
  const nextTestedAt =
    patch.last_tested_at !== undefined
      ? patch.last_tested_at
      : existing.last_tested_at;

  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE ca_entries
       SET headline = ?, theme = ?, relevance = ?, status = ?, summary_markdown = ?,
           key_facts_json = ?, event_date = ?, publication_name = ?,
           issue_thread_id = ?, last_tested_at = ?, updated_at = ?
       WHERE id = ?`,
      [
        nextHeadline,
        nextTheme,
        nextRelevance,
        nextStatus,
        nextSummary,
        nextKeyFacts,
        nextEventDate,
        nextPublication,
        nextThreadId,
        nextTestedAt,
        ts,
        entryId,
      ]
    );

    if (patch.status !== undefined && existing.chunk_id) {
      await tx.execute(
        "UPDATE chunks SET status = ?, last_read_at = COALESCE(last_read_at, ?) WHERE id = ?",
        [CA_TO_CHUNK_STATUS[nextStatus], ts, existing.chunk_id]
      );
    }
  });

  if (
    existing.issue_thread_id &&
    (existing.issue_thread_id !== nextThreadId ||
      existing.event_date !== nextEventDate)
  ) {
    await recomputeIssueThreadStats(existing.issue_thread_id);
  }
  if (nextThreadId) {
    await recomputeIssueThreadStats(nextThreadId);
  }

  return getCaEntry(entryId);
}

export async function deleteCaEntry(entryId: string): Promise<boolean> {
  const existing = await getCaEntry(entryId);
  if (!existing) return false;

  const db = await getDbClient();
  const deleted = await db.transaction(async (tx) => {
    const res = await tx.execute("DELETE FROM ca_entries WHERE id = ?", [
      entryId,
    ]);
    if (res.changes > 0) {
      await tx.execute(
        `UPDATE ca_sources
         SET entry_count = (SELECT COUNT(*) FROM ca_entries WHERE ca_source_id = ca_sources.id)
         WHERE id = ?`,
        [existing.ca_source_id]
      );
    }
    return res.changes > 0;
  });

  if (deleted && existing.issue_thread_id) {
    await recomputeIssueThreadStats(existing.issue_thread_id);
  }
  return deleted;
}

export interface CaIssueThreadWithEntries extends CaIssueThread {
  entries: CaEntryWithSourceMeta[];
}

export async function listCaIssueThreads(
  subjectId: string,
  options?: { theme?: string; minEntries?: number; userId?: string | null }
): Promise<CaIssueThreadWithEntries[]> {
  const db = await getDbClient();
  const clauses: string[] = ["subject_id = ?"];
  const params: unknown[] = [subjectId];

  if (options?.userId) {
    clauses.push("user_id = ?");
    params.push(options.userId);
  }
  if (options?.theme?.trim()) {
    clauses.push("LOWER(theme) = LOWER(?)");
    params.push(options.theme.trim());
  }

  const threads = await db.query<CaIssueThread>(
    `SELECT * FROM ca_issue_threads
       WHERE ${clauses.join(" AND ")}
       ORDER BY (CASE WHEN entry_count > 1 THEN 0 ELSE 1 END) ASC, latest_date DESC, entry_count DESC`,
    params
  );

  if (threads.length === 0) return [];

  const allEntries = await listCaEntries(subjectId, {
    userId: options?.userId,
  });
  const byThread = new Map<string, CaEntryWithSourceMeta[]>();
  for (const e of allEntries) {
    if (!e.issue_thread_id) continue;
    const list = byThread.get(e.issue_thread_id) ?? [];
    list.push(e);
    byThread.set(e.issue_thread_id, list);
  }

  const minEntries = Math.max(1, options?.minEntries ?? 1);
  const result: CaIssueThreadWithEntries[] = [];

  for (const t of threads) {
    const entries = (byThread.get(t.id) ?? []).sort((a, b) =>
      a.event_date !== b.event_date
        ? a.event_date.localeCompare(b.event_date)
        : a.created_at.localeCompare(b.created_at)
    );
    if (entries.length < minEntries) continue;
    result.push({
      ...t,
      entry_count: entries.length,
      entries,
    });
  }

  return result;
}

export interface CaCalendarResponse {
  monthGrid: CaMonthGridResult;
  yearHeatmap: CaYearHeatmapResult;
  missingDates: string[];
  configuredRange: { dateFrom: string; dateTo: string };
  facets: {
    publications: string[];
    languages: string[];
    themes: string[];
  };
  sources: CaSource[];
  totals: {
    totalEntries: number;
    filteredEntries: number;
    activeDays: number;
    verifiedEntries: number;
    needsReviewEntries: number;
    unverifiedEntries: number;
    missingDatesCount: number;
  };
  latestEntryDate: string | null;
}

export async function getCaCalendarData(
  subjectId: string,
  opts: {
    month?: string;
    year?: number;
    dateFrom?: string;
    dateTo?: string;
    publication?: string;
    language?: string;
    theme?: string;
    status?: CaEntryStatus;
    userId?: string | null;
  } = {}
): Promise<CaCalendarResponse> {
  const allEntries = await listCaEntries(subjectId, { userId: opts.userId });
  const sources = await listCaSources(subjectId, opts.userId);

  const pubSet = new Set<string>();
  const langSet = new Set<string>();
  const themeSet = new Set<string>();
  let latestEntryDate: string | null = null;

  for (const s of sources) {
    if (s.language?.trim()) langSet.add(s.language.trim());
  }
  for (const e of allEntries) {
    if (e.publication_name?.trim()) pubSet.add(e.publication_name.trim());
    if (e.theme?.trim()) themeSet.add(e.theme.trim());
    if (!latestEntryDate || e.event_date > latestEntryDate) {
      latestEntryDate = e.event_date;
    }
  }

  const filteredEntries = await listCaEntries(subjectId, {
    userId: opts.userId,
    publication: opts.publication,
    language: opts.language,
    theme: opts.theme,
    status: opts.status,
  });

  const targetMonth =
    opts.month && isValidYearMonth(opts.month)
      ? opts.month
      : currentYearMonth();
  const targetYear =
    opts.year && Number.isInteger(opts.year)
      ? opts.year
      : Number(targetMonth.slice(0, 4));

  const [ymY, ymM] = targetMonth.split("-").map(Number);
  const dim = getDaysInMonth(ymY, ymM);
  const monthStart = `${targetMonth}-01`;
  const monthEnd = `${targetMonth}-${String(dim).padStart(2, "0")}`;
  const today = todayIsoDate();

  const defaultRangeEnd =
    targetMonth === today.slice(0, 7)
      ? today
      : targetMonth < today.slice(0, 7)
        ? monthEnd
        : monthStart;

  const rangeFrom =
    opts.dateFrom && isValidIsoDate(opts.dateFrom) ? opts.dateFrom : monthStart;
  const rangeTo =
    opts.dateTo && isValidIsoDate(opts.dateTo) ? opts.dateTo : defaultRangeEnd;

  const monthGrid = buildMonthGrid({
    yearMonth: targetMonth,
    entries: filteredEntries,
    missingWindowStart: rangeFrom,
    missingWindowEnd: rangeTo,
  });

  const yearHeatmap = buildYearHeatmap({
    year: targetYear,
    entries: filteredEntries,
  });

  const missingDates =
    rangeFrom <= rangeTo
      ? computeMissingDates({
          coveredDates: filteredEntries.map((e) => e.event_date),
          dateFrom: rangeFrom,
          dateTo: rangeTo,
        })
      : [];

  const verifiedEntries = filteredEntries.filter(
    (e) => e.status === "verified"
  ).length;
  const needsReviewEntries = filteredEntries.filter(
    (e) => e.status === "needs_review"
  ).length;
  const unverifiedEntries = filteredEntries.length - verifiedEntries;

  return {
    monthGrid,
    yearHeatmap,
    missingDates,
    configuredRange: { dateFrom: rangeFrom, dateTo: rangeTo },
    facets: {
      publications: Array.from(pubSet).sort(),
      languages: Array.from(langSet).sort(),
      themes: Array.from(themeSet).sort(),
    },
    sources,
    totals: {
      totalEntries: allEntries.length,
      filteredEntries: filteredEntries.length,
      activeDays: new Set(filteredEntries.map((e) => e.event_date)).size,
      verifiedEntries,
      needsReviewEntries,
      unverifiedEntries,
      missingDatesCount: missingDates.length,
    },
    latestEntryDate,
  };
}
