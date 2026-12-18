"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Filter,
  GitBranch,
  GraduationCap,
  Loader2,
  Newspaper,
  Plus,
  RotateCcw,
} from "lucide-react";
import { CaDailyDeskDrawer } from "./CaDailyDeskDrawer";
import { CaEpaperJobsBanner } from "./CaEpaperJobsBanner";
import { CaIssueThreadsPanel } from "./CaIssueThreadsPanel";
import { CaUploadModal } from "./CaUploadModal";
import { useCaEpaperJobs } from "@/hooks/useCaEpaperJobs";
import type { Subject } from "@/lib/types";
import type {
  CaDaySummary,
  CaEntryStatus,
  CaSource,
} from "@/types/study-studio-v6";

export interface CurrentAffairsCalendarViewProps {
  subject: Subject;
  onJumpToChunk: (chunkId: string) => void;
  onOpenTestGenerator?: (prefill?: {
    dateFrom?: string;
    dateTo?: string;
    themes?: string[];
    publications?: string[];
  }) => void;
  onError?: (msg: string) => void;
}

interface CalendarApiPayload {
  monthGrid: {
    yearMonth: string;
    year: number;
    month: number;
    daysInMonth: number;
    firstWeekday: number;
    days: CaDaySummary[];
    missingDates: string[];
    totalEntries: number;
    activeDays: number;
  };
  yearHeatmap: {
    year: number;
    months: Array<{
      month: string;
      entryCount: number;
      verifiedCount: number;
      needsReviewCount: number;
      activeDays: number;
      daysInMonth: number;
    }>;
    days: CaDaySummary[];
    totalEntries: number;
    activeDays: number;
  };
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

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function currentUtcYearMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function statusCellStyle(status: CaDaySummary["dominantStatus"]): {
  card: string;
  dot: string;
  heatmap: string;
  label: string;
} {
  switch (status) {
    case "verified":
      return {
        card: "border-teal-300 bg-teal-50/75 hover:bg-teal-50",
        dot: "bg-[#0f766e]",
        heatmap: "bg-[#0f766e]",
        label: "Verified",
      };
    case "needs_review":
      return {
        card: "border-rose-300 bg-rose-50/75 hover:bg-rose-50",
        dot: "bg-rose-600",
        heatmap: "bg-rose-500",
        label: "Needs Review",
      };
    case "supposedly_consumed":
      return {
        card: "border-amber-300 bg-amber-50/75 hover:bg-amber-50",
        dot: "bg-amber-600",
        heatmap: "bg-amber-500",
        label: "Consumed",
      };
    case "reading":
      return {
        card: "border-sky-300 bg-sky-50/75 hover:bg-sky-50",
        dot: "bg-sky-600",
        heatmap: "bg-sky-500",
        label: "Reading",
      };
    case "unread":
      return {
        card: "border-[#d6cbbd] bg-[#f3efe9] hover:bg-[#ebe4da]",
        dot: "bg-[#78716c]",
        heatmap: "bg-[#9a3412]/70",
        label: "Unread",
      };
    default:
      return {
        card: "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]",
        dot: "bg-[#d6cbbd]",
        heatmap: "bg-[#ede8df]",
        label: "Empty",
      };
  }
}

export function CurrentAffairsCalendarView({
  subject,
  onJumpToChunk,
  onOpenTestGenerator,
  onError,
}: CurrentAffairsCalendarViewProps) {
  const uid = useId();
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);
  const [subView, setSubView] = useState<"calendar" | "threads">("calendar");
  const [activeMonth, setActiveMonth] = useState<string>(currentUtcYearMonth);
  const [activeYear, setActiveYear] = useState<number>(() =>
    new Date().getUTCFullYear()
  );

  // Filters & coverage window
  const [publicationFilter, setPublicationFilter] = useState("");
  const [languageFilter, setLanguageFilter] = useState("");
  const [themeFilter, setThemeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | CaEntryStatus>("");
  const [windowFrom, setWindowFrom] = useState("");
  const [windowTo, setWindowTo] = useState("");

  const [refreshNonce, setRefreshNonce] = useState(0);
  const requestKey = [
    subject.id,
    activeMonth,
    activeYear,
    publicationFilter,
    languageFilter,
    themeFilter,
    statusFilter,
    windowFrom,
    windowTo,
    refreshNonce,
  ].join("|");
  const [data, setData] = useState<CalendarApiPayload | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const loading = loadedKey !== requestKey;

  // Modals / Drawers
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadInitialDate, setUploadInitialDate] = useState<string | undefined>(
    undefined
  );
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);

  const triggerRefresh = useCallback(() => {
    setRefreshNonce((n) => n + 1);
  }, []);

  const epaperJobs = useCaEpaperJobs(subject.id, {
    onJobCompleted: triggerRefresh,
    onError,
  });

  useEffect(() => {
    let cancelled = false;

    const qs = new URLSearchParams();
    qs.set("month", activeMonth);
    qs.set("year", String(activeYear));
    if (publicationFilter) qs.set("publication", publicationFilter);
    if (languageFilter) qs.set("language", languageFilter);
    if (themeFilter) qs.set("theme", themeFilter);
    if (statusFilter) qs.set("status", statusFilter);
    if (windowFrom) qs.set("dateFrom", windowFrom);
    if (windowTo) qs.set("dateTo", windowTo);

    fetch(`/api/subjects/${subject.id}/current-affairs/calendar?${qs.toString()}`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Failed to load CA calendar.");
        return json as CalendarApiPayload;
      })
      .then((payload) => {
        if (!cancelled) {
          setData(payload);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onErrorRef.current?.(
            err instanceof Error
              ? err.message
              : "Failed to load current affairs calendar."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(requestKey);
      });

    return () => {
      cancelled = true;
    };
  }, [
    subject.id,
    activeMonth,
    activeYear,
    publicationFilter,
    languageFilter,
    themeFilter,
    statusFilter,
    windowFrom,
    windowTo,
    refreshNonce,
    requestKey,
  ]);

  const missingSet = useMemo(
    () => new Set(data?.missingDates || []),
    [data]
  );

  const heatmapByMonth = useMemo(() => {
    const map = new Map<string, CaDaySummary[]>();
    if (!data?.yearHeatmap) return map;
    for (const day of data.yearHeatmap.days) {
      const ym = day.date.slice(0, 7);
      const list = map.get(ym) ?? [];
      list.push(day);
      map.set(ym, list);
    }
    return map;
  }, [data]);

  const hasActiveFilters = Boolean(
    publicationFilter ||
      languageFilter ||
      themeFilter ||
      statusFilter ||
      windowFrom ||
      windowTo
  );

  function resetFilters() {
    setPublicationFilter("");
    setLanguageFilter("");
    setThemeFilter("");
    setStatusFilter("");
    setWindowFrom("");
    setWindowTo("");
  }

  function handleStepMonth(delta: number) {
    const nextYm = shiftYearMonth(activeMonth, delta);
    setActiveMonth(nextYm);
    setActiveYear(Number(nextYm.slice(0, 4)));
  }

  function handleJumpToMonth(ym: string) {
    setActiveMonth(ym);
    setActiveYear(Number(ym.slice(0, 4)));
  }

  function handleOpenTestRange() {
    const fallbackFrom = `${activeMonth}-01`;
    const fallbackTo =
      data?.monthGrid.days[data.monthGrid.days.length - 1]?.date ||
      fallbackFrom;
    onOpenTestGenerator?.({
      dateFrom: data?.configuredRange.dateFrom || fallbackFrom,
      dateTo: data?.configuredRange.dateTo || fallbackTo,
      themes: themeFilter ? [themeFilter] : undefined,
      publications: publicationFilter ? [publicationFilter] : undefined,
    });
  }

  const monthIdx = Number(activeMonth.slice(5, 7)) - 1;
  const monthLabel = `${MONTH_NAMES[monthIdx] || activeMonth} ${activeMonth.slice(0, 4)}`;
  const verifiedPct =
    data && data.totals.filteredEntries > 0
      ? Math.round(
          (data.totals.verifiedEntries / data.totals.filteredEntries) * 100
        )
      : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Top Banner */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] p-5">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
            <Newspaper className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Current Affairs Stream</span>
          </div>
          <h2 className="mt-1 font-serif text-2xl font-medium tracking-tight text-[#1c1917]">
            {subject.title} — Calendar &amp; Issue Threads
          </h2>
          <p className="mt-1 text-xs text-[#57534e]">
            Daily newspapers, weekly/monthly compilations, e-paper clippings, and
            evolving storylines anchored to their exact dates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setUploadInitialDate(selectedDate || undefined);
              setUploadOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#292524]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Upload Newspaper
          </button>

          <button
            type="button"
            onClick={handleOpenTestRange}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412]/30 bg-[#fff7ed] px-3.5 py-2 text-xs font-semibold text-[#9a3412] hover:bg-[#ffedd5]"
          >
            <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
            Test Date Range / Unverified News
          </button>
        </div>
      </div>

      {/* E-Paper Dissection Jobs Banner */}
      <CaEpaperJobsBanner
        jobs={epaperJobs.jobs}
        elapsedSecondsByJobId={epaperJobs.elapsedSecondsByJobId}
        onResumeJob={epaperJobs.resumeJob}
        onPauseJob={epaperJobs.pauseJob}
        onCancelJob={epaperJobs.cancelJob}
      />

      {/* View Switcher + Metrics Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Current Affairs views"
          className="inline-flex rounded-xl border border-[#e5dfd5] bg-[#f3efe9]/70 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subView === "calendar"}
            onClick={() => setSubView("calendar")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              subView === "calendar"
                ? "bg-white text-[#1c1917] shadow-xs"
                : "text-[#57534e] hover:text-[#1c1917]"
            }`}
          >
            <CalendarIcon className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Calendar &amp; Heatmap
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subView === "threads"}
            onClick={() => setSubView("threads")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              subView === "threads"
                ? "bg-white text-[#1c1917] shadow-xs"
                : "text-[#57534e] hover:text-[#1c1917]"
            }`}
          >
            <GitBranch className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            Issue Threads
          </button>
        </div>

        {data && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1 text-[#1c1917]">
              <strong>{data.totals.filteredEntries}</strong> items
            </span>
            <span className="rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1 text-[#1c1917]">
              <strong>{data.totals.activeDays}</strong> active days
            </span>
            <span className="rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[#0f766e]">
              <strong>{verifiedPct}%</strong> verified (
              {data.totals.verifiedEntries})
            </span>
            {data.totals.needsReviewEntries > 0 && (
              <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-800">
                <strong>{data.totals.needsReviewEntries}</strong> needs review
              </span>
            )}
          </div>
        )}
      </div>

      {subView === "threads" ? (
        <CaIssueThreadsPanel
          subjectId={subject.id}
          selectedThreadId={selectedThreadId}
          onSelectThread={setSelectedThreadId}
          onJumpToChunk={onJumpToChunk}
          onTestThread={(prefill) => onOpenTestGenerator?.(prefill)}
          onEntriesChanged={triggerRefresh}
          onError={onError}
          refreshNonce={refreshNonce}
        />
      ) : (
        <div className="space-y-4">
          {/* Filters & Range Controls */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
                <Filter className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
                <span>Filter Coverage &amp; Missing Dates Window</span>
              </div>
              <div className="flex items-center gap-2">
                {data?.latestEntryDate &&
                  data.latestEntryDate.slice(0, 7) !== activeMonth && (
                    <button
                      type="button"
                      onClick={() =>
                        handleJumpToMonth(data.latestEntryDate!.slice(0, 7))
                      }
                      className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-medium text-[#9a3412] hover:bg-amber-100"
                    >
                      Jump to latest news ({data.latestEntryDate.slice(0, 7)})
                    </button>
                  )}
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 text-[11px] font-medium text-[#57534e] hover:text-[#1c1917]"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
              <div>
                <label
                  htmlFor={`${uid}-pub`}
                  className="mb-1 block text-[11px] font-medium text-[#57534e]"
                >
                  Publication
                </label>
                <select
                  id={`${uid}-pub`}
                  value={publicationFilter}
                  onChange={(e) => setPublicationFilter(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                >
                  <option value="">All Publications</option>
                  {(data?.facets.publications || []).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor={`${uid}-lang`}
                  className="mb-1 block text-[11px] font-medium text-[#57534e]"
                >
                  Language
                </label>
                <select
                  id={`${uid}-lang`}
                  value={languageFilter}
                  onChange={(e) => setLanguageFilter(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                >
                  <option value="">All Languages</option>
                  {(data?.facets.languages || []).map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor={`${uid}-theme`}
                  className="mb-1 block text-[11px] font-medium text-[#57534e]"
                >
                  Theme
                </label>
                <select
                  id={`${uid}-theme`}
                  value={themeFilter}
                  onChange={(e) => setThemeFilter(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                >
                  <option value="">All Themes</option>
                  {(data?.facets.themes || []).map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor={`${uid}-status`}
                  className="mb-1 block text-[11px] font-medium text-[#57534e]"
                >
                  Status
                </label>
                <select
                  id={`${uid}-status`}
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as "" | CaEntryStatus)
                  }
                  className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                >
                  <option value="">All Statuses</option>
                  <option value="unread">Unread</option>
                  <option value="reading">Reading</option>
                  <option value="supposedly_consumed">Consumed</option>
                  <option value="needs_review">Needs Review</option>
                  <option value="verified">Verified</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor={`${uid}-wfrom`}
                  className="mb-1 block text-[11px] font-medium text-[#57534e]"
                >
                  Gap Window From
                </label>
                <input
                  id={`${uid}-wfrom`}
                  type="date"
                  value={windowFrom}
                  onChange={(e) => setWindowFrom(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor={`${uid}-wto`}
                  className="mb-1 block text-[11px] font-medium text-[#57534e]"
                >
                  Gap Window To
                </label>
                <input
                  id={`${uid}-wto`}
                  type="date"
                  value={windowTo}
                  onChange={(e) => setWindowTo(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Year Coverage Heatmap */}
          {data && (
            <section className="rounded-xl border border-[#e5dfd5] bg-white p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    {data.yearHeatmap.year} Coverage Heatmap
                  </h3>
                  <span className="text-[11px] text-[#78716c]">
                    {data.yearHeatmap.activeDays} days covered ·{" "}
                    {data.yearHeatmap.totalEntries} items
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <div className="hidden items-center gap-2 text-[10px] text-[#57534e] sm:flex">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[#ede8df]" />
                      Empty
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[#9a3412]/70" />
                      Unread
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2.5 w-2.5 rounded-xs bg-amber-500" />
                      Consumed
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2.5 w-2.5 rounded-xs bg-rose-500" />
                      Review
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[#0f766e]" />
                      Verified
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setActiveYear((y) => y - 1)}
                    aria-label="Previous year"
                    className="rounded border border-[#e5dfd5] p-1 text-[#57534e] hover:bg-[#faf8f5]"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="min-w-[3rem] text-center text-xs font-semibold text-[#1c1917]">
                    {activeYear}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveYear((y) => y + 1)}
                    aria-label="Next year"
                    className="rounded border border-[#e5dfd5] p-1 text-[#57534e] hover:bg-[#faf8f5]"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {data.yearHeatmap.months.map((mSummary, idx) => {
                  const mDays = heatmapByMonth.get(mSummary.month) || [];
                  const isSelectedMonth = mSummary.month === activeMonth;
                  return (
                    <div
                      key={mSummary.month}
                      className={`rounded-lg border p-2 transition-colors ${
                        isSelectedMonth
                          ? "border-[#9a3412] bg-[#fff7ed]/45"
                          : "border-[#e5dfd5] bg-[#faf8f5]/50"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleJumpToMonth(mSummary.month)}
                        className="mb-1.5 flex w-full items-center justify-between text-[11px] font-semibold text-[#1c1917] hover:text-[#9a3412]"
                      >
                        <span>{MONTH_SHORT[idx]}</span>
                        <span className="text-[10px] font-normal text-[#78716c]">
                          {mSummary.entryCount}
                        </span>
                      </button>
                      <div className="grid grid-cols-7 gap-0.5">
                        {mDays.map((day) => {
                          const style = statusCellStyle(day.dominantStatus);
                          return (
                            <button
                              key={day.date}
                              type="button"
                              title={`${day.date}: ${day.entryCount} items (${style.label})`}
                              aria-label={`${day.date}: ${day.entryCount} items`}
                              onClick={() => {
                                handleJumpToMonth(mSummary.month);
                                setSelectedDate(day.date);
                              }}
                              className={`h-2.5 w-full rounded-[2px] ${style.heatmap} transition-opacity hover:opacity-80`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Month Calendar Grid */}
          <section className="rounded-xl border border-[#e5dfd5] bg-white p-4">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleStepMonth(-1)}
                  aria-label="Previous month"
                  className="rounded-lg border border-[#d6cbbd] bg-white p-1.5 text-[#1c1917] hover:bg-[#faf8f5]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <h3 className="min-w-[10.5rem] text-center font-serif text-lg font-medium text-[#1c1917]">
                  {monthLabel}
                </h3>
                <button
                  type="button"
                  onClick={() => handleStepMonth(1)}
                  aria-label="Next month"
                  className="rounded-lg border border-[#d6cbbd] bg-white p-1.5 text-[#1c1917] hover:bg-[#faf8f5]"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleJumpToMonth(currentUtcYearMonth())}
                  className="ml-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#57534e] hover:text-[#1c1917]"
                >
                  Today
                </button>
              </div>

              {loading && (
                <div className="flex items-center gap-1.5 text-xs text-[#78716c]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9a3412]" />
                  Syncing…
                </div>
              )}
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
              {WEEKDAY_LABELS.map((wd) => (
                <div key={wd} className="py-1">
                  {wd}
                </div>
              ))}
            </div>

            {data && (
              <div className="mt-1 grid grid-cols-7 gap-1.5">
                {Array.from({ length: data.monthGrid.firstWeekday }).map(
                  (_, idx) => (
                    <div
                      key={`pad-${idx}`}
                      aria-hidden="true"
                      className="min-h-[76px] rounded-xl border border-transparent bg-[#faf8f5]/40"
                    />
                  )
                )}

                {data.monthGrid.days.map((day) => {
                  const style = statusCellStyle(day.dominantStatus);
                  const isMissingInWindow =
                    day.entryCount === 0 && missingSet.has(day.date);
                  const dayNum = Number(day.date.slice(8, 10));
                  const isSelected = selectedDate === day.date;

                  return (
                    <button
                      key={day.date}
                      type="button"
                      onClick={() => setSelectedDate(day.date)}
                      className={`flex min-h-[82px] flex-col justify-between rounded-xl border p-2 text-left transition-all ${
                        isSelected
                          ? "ring-2 ring-[#9a3412] ring-offset-1"
                          : ""
                      } ${
                        isMissingInWindow
                          ? "border-dashed border-amber-300 bg-amber-50/35 hover:bg-amber-50/70"
                          : style.card
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-1">
                        <span className="text-xs font-semibold text-[#1c1917]">
                          {dayNum}
                        </span>
                        {day.entryCount > 0 ? (
                          <span
                            className={`h-2 w-2 rounded-full ${style.dot}`}
                            title={style.label}
                          />
                        ) : isMissingInWindow ? (
                          <span className="text-[9px] font-medium text-amber-800">
                            Gap
                          </span>
                        ) : null}
                      </div>

                      {day.entryCount > 0 ? (
                        <div className="space-y-1">
                          <div className="text-[11px] font-semibold text-[#1c1917]">
                            {day.entryCount}{" "}
                            {day.entryCount === 1 ? "item" : "items"}
                          </div>
                          {day.publications.length > 0 && (
                            <div className="truncate text-[10px] text-[#57534e]">
                              {day.publications[0]}
                              {day.publications.length > 1
                                ? ` +${day.publications.length - 1}`
                                : ""}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[10px] text-[#a8a29e]">
                          {isMissingInWindow ? "No edition" : "—"}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Missing Dates Gap Indicator Strip */}
          {data && (
            <section className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertCircle
                    className={`h-4 w-4 ${
                      data.missingDates.length > 0
                        ? "text-[#9a3412]"
                        : "text-[#0f766e]"
                    }`}
                    aria-hidden="true"
                  />
                  <div>
                    <h3 className="text-xs font-semibold text-[#1c1917]">
                      Missing Dates Gap Indicator ({data.configuredRange.dateFrom}{" "}
                      to {data.configuredRange.dateTo})
                    </h3>
                    <p className="text-[11px] text-[#57534e]">
                      {data.missingDates.length === 0
                        ? "Complete coverage across every day in this window!"
                        : `${data.missingDates.length} uncovered ${
                            data.missingDates.length === 1 ? "date" : "dates"
                          } — click any date below to upload an edition or clip.`}
                    </p>
                  </div>
                </div>
              </div>

              {data.missingDates.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {data.missingDates.slice(0, 31).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setSelectedDate(d)}
                      className="rounded-md border border-amber-200 bg-white px-2 py-1 font-mono text-[11px] font-medium text-[#9a3412] hover:bg-[#fff7ed]"
                    >
                      {d}
                    </button>
                  ))}
                  {data.missingDates.length > 31 && (
                    <span className="self-center px-1 text-[11px] text-[#78716c]">
                      +{data.missingDates.length - 31} more dates
                    </span>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* Daily Desk Drawer */}
      <CaDailyDeskDrawer
        open={Boolean(selectedDate)}
        onClose={() => setSelectedDate(null)}
        subjectId={subject.id}
        date={selectedDate}
        onJumpToChunk={onJumpToChunk}
        onUploadForDate={(d) => {
          setUploadInitialDate(d);
          setUploadOpen(true);
        }}
        onTestDateRange={(prefill) => onOpenTestGenerator?.(prefill)}
        onEntriesChanged={triggerRefresh}
        onSelectThread={(threadId) => {
          setSelectedThreadId(threadId);
          setSubView("threads");
        }}
        onError={onError}
        refreshNonce={refreshNonce}
      />

      {/* Upload Modal */}
      <CaUploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        subjectId={subject.id}
        initialDate={uploadInitialDate}
        onUploaded={(result) => {
          const firstDate = result.entries?.[0]?.event_date;
          if (firstDate) {
            const ym = firstDate.slice(0, 7);
            setActiveMonth(ym);
            setActiveYear(Number(ym.slice(0, 4)));
            setSelectedDate(firstDate);
          }
          triggerRefresh();
        }}
        onStartEpaperJob={async ({
          file,
          includeSportPages,
          editionDate,
          publicationName,
        }) => {
          await epaperJobs.createJobFromFile({
            file,
            subjectId: subject.id,
            includeSportPages,
            editionDate,
            publicationName,
          });
        }}
        onError={onError}
      />
    </div>
  );
}
