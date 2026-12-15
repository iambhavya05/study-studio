"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  BookOpen,
  Calendar,
  ExternalLink,
  FileText,
  GitBranch,
  GraduationCap,
  Loader2,
  Newspaper,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { MarkdownView } from "./MarkdownView";
import type {
  CaEntry,
  CaEntryStatus,
  CaSource,
} from "@/types/study-studio-v6";

export interface CaDailyDeskDrawerProps {
  open: boolean;
  onClose: () => void;
  subjectId: string;
  date: string | null;
  onJumpToChunk: (chunkId: string) => void;
  onUploadForDate: (date: string) => void;
  onTestDateRange?: (prefill: {
    dateFrom: string;
    dateTo: string;
    themes?: string[];
    publications?: string[];
  }) => void;
  onEntriesChanged: () => void;
  onSelectThread?: (threadId: string) => void;
  onError?: (msg: string) => void;
  refreshNonce?: number;
}

const STATUS_META: Record<
  CaEntryStatus,
  { label: string; pillClass: string }
> = {
  unread: {
    label: "Unread",
    pillClass: "border-stone-300 bg-stone-100 text-stone-700",
  },
  reading: {
    label: "Reading",
    pillClass: "border-sky-300 bg-sky-50 text-sky-800",
  },
  supposedly_consumed: {
    label: "Consumed",
    pillClass: "border-amber-300 bg-amber-50 text-amber-900",
  },
  needs_review: {
    label: "Needs Review",
    pillClass: "border-rose-300 bg-rose-50 text-rose-800",
  },
  verified: {
    label: "Verified",
    pillClass: "border-teal-300 bg-teal-50 text-[#0f766e]",
  },
};

function formatDisplayDate(iso: string | null): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function parseFacts(raw: string): string[] {
  try {
    const arr = JSON.parse(raw || "[]");
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function CaDailyDeskDrawer({
  open,
  onClose,
  subjectId,
  date,
  onJumpToChunk,
  onUploadForDate,
  onTestDateRange,
  onEntriesChanged,
  onSelectThread,
  onError,
  refreshNonce = 0,
}: CaDailyDeskDrawerProps) {
  const uid = useId();
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const requestKey = open && date ? `${subjectId}:${date}:${refreshNonce}` : "";
  const [loadedKey, setLoadedKey] = useState<string>("");
  const loading = Boolean(requestKey) && loadedKey !== requestKey;
  const [entries, setEntries] = useState<CaEntry[]>([]);
  const [sources, setSources] = useState<CaSource[]>([]);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Quick manual clip form
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickHeadline, setQuickHeadline] = useState("");
  const [quickPub, setQuickPub] = useState("The Hindu");
  const [quickTheme, setQuickTheme] = useState("Polity & Governance");
  const [quickSummary, setQuickSummary] = useState("");
  const [savingQuick, setSavingQuick] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !date) return;
    let cancelled = false;
    fetch(
      `/api/subjects/${subjectId}/current-affairs/entries?date=${encodeURIComponent(date)}`
    )
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load daily desk.");
        return data as { entries: CaEntry[]; sources: CaSource[] };
      })
      .then((data) => {
        if (!cancelled) {
          setEntries(data.entries || []);
          setSources(data.sources || []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onErrorRef.current?.(
            err instanceof Error ? err.message : "Failed to load daily entries."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(requestKey);
      });

    return () => {
      cancelled = true;
    };
  }, [open, date, subjectId, refreshNonce, requestKey]);

  if (!open || !date) return null;

  async function handleStatusChange(entryId: string, nextStatus: CaEntryStatus) {
    setUpdatingId(entryId);
    setEntries((prev) =>
      prev.map((e) => (e.id === entryId ? { ...e, status: nextStatus } : e))
    );
    try {
      const res = await fetch(`/api/current-affairs/entries/${entryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update status.");
      setEntries((prev) =>
        prev.map((e) => (e.id === entryId ? data.entry : e))
      );
      onEntriesChanged();
    } catch (err) {
      onError?.(
        err instanceof Error ? err.message : "Failed to update status."
      );
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleDeleteEntry(entryId: string) {
    setUpdatingId(entryId);
    try {
      const res = await fetch(`/api/current-affairs/entries/${entryId}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to delete entry.");
      setEntries((prev) => prev.filter((e) => e.id !== entryId));
      setConfirmDeleteId(null);
      onEntriesChanged();
    } catch (err) {
      onError?.(
        err instanceof Error ? err.message : "Failed to delete news entry."
      );
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleQuickAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!quickHeadline.trim() || !quickSummary.trim() || !date) return;
    setSavingQuick(true);
    try {
      const res = await fetch(
        `/api/subjects/${subjectId}/current-affairs/entries`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            headline: quickHeadline.trim(),
            publication_name: quickPub.trim() || "Manual Clip",
            theme: quickTheme.trim() || "General Affairs",
            summary_markdown: quickSummary.trim(),
            event_date: date,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save clip.");
      if (data.entry) {
        setEntries((prev) => [data.entry, ...prev]);
      }
      setQuickHeadline("");
      setQuickSummary("");
      setQuickAddOpen(false);
      onEntriesChanged();
    } catch (err) {
      onError?.(
        err instanceof Error ? err.message : "Failed to save news clip."
      );
    } finally {
      setSavingQuick(false);
    }
  }

  const verifiedCount = entries.filter((e) => e.status === "verified").length;
  const reviewCount = entries.filter((e) => e.status === "needs_review").length;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-[#1c1917]/35 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-title`}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-2xl flex-col border-l border-[#e5dfd5] bg-[#faf8f5] shadow-2xl"
      >
        {/* Drawer Header */}
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] bg-white px-5 py-4">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Daily News Desk · {date}</span>
            </div>
            <h2
              id={`${uid}-title`}
              className="mt-0.5 font-serif text-xl font-medium text-[#1c1917]"
            >
              {formatDisplayDate(date)}
            </h2>
            <p className="mt-0.5 text-xs text-[#57534e]">
              {entries.length} {entries.length === 1 ? "news item" : "news items"}
              {entries.length > 0 &&
                ` · ${verifiedCount} verified${reviewCount > 0 ? ` · ${reviewCount} needs review` : ""}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onUploadForDate(date)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292524]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Upload Newspaper
            </button>
            {onTestDateRange && entries.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onTestDateRange({
                    dateFrom: date,
                    dateTo: date,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412]/30 bg-[#fff7ed] px-3 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-[#ffedd5]"
              >
                <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                Test This Day
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close daily news desk"
              className="rounded-lg p-1.5 text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Uploaded Editions Strip */}
          {sources.length > 0 && (
            <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5">
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                <Newspaper className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
                <span>Uploaded Editions &amp; Compilations</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {sources.map((src) => (
                  <div
                    key={src.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-xs text-[#1c1917]"
                  >
                    <FileText className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                    <span className="font-medium">{src.publication_name}</span>
                    <span className="text-[10px] uppercase text-[#78716c]">
                      · {src.coverage_type} · {src.language}
                    </span>
                    {src.file_name && (
                      <span className="max-w-[140px] truncate text-[10px] text-[#78716c]">
                        ({src.file_name})
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Quick Add Single Clip */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white">
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-xs font-medium text-[#57534e]">
                Quick-log a single article or editorial clip for {date}
              </span>
              <button
                type="button"
                aria-expanded={quickAddOpen}
                onClick={() => setQuickAddOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-semibold text-[#1c1917] hover:bg-[#f3efe9]"
              >
                <Plus className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                {quickAddOpen ? "Hide Form" : "Quick Clip"}
              </button>
            </div>

            {quickAddOpen && (
              <form
                onSubmit={handleQuickAdd}
                className="space-y-2.5 border-t border-[#e5dfd5] p-3.5"
              >
                <div>
                  <label
                    htmlFor={`${uid}-qh`}
                    className="mb-1 block text-[11px] font-medium text-[#1c1917]"
                  >
                    Headline
                  </label>
                  <input
                    id={`${uid}-qh`}
                    type="text"
                    required
                    value={quickHeadline}
                    onChange={(e) => setQuickHeadline(e.target.value)}
                    placeholder="e.g., RBI Monetary Policy Committee Keeps Repo Rate at 6.5%"
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={`${uid}-qp`}
                      className="mb-1 block text-[11px] font-medium text-[#1c1917]"
                    >
                      Publication
                    </label>
                    <input
                      id={`${uid}-qp`}
                      type="text"
                      value={quickPub}
                      onChange={(e) => setQuickPub(e.target.value)}
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${uid}-qt`}
                      className="mb-1 block text-[11px] font-medium text-[#1c1917]"
                    >
                      Theme
                    </label>
                    <input
                      id={`${uid}-qt`}
                      type="text"
                      value={quickTheme}
                      onChange={(e) => setQuickTheme(e.target.value)}
                      className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label
                    htmlFor={`${uid}-qs`}
                    className="mb-1 block text-[11px] font-medium text-[#1c1917]"
                  >
                    Summary &amp; Key Facts
                  </label>
                  <textarea
                    id={`${uid}-qs`}
                    rows={3}
                    required
                    value={quickSummary}
                    onChange={(e) => setQuickSummary(e.target.value)}
                    placeholder="Capture key takeaways, constitutional articles, figures, or policy details…"
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingQuick}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
                  >
                    {savingQuick && (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    )}
                    Save Clip
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* News Entries List */}
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#57534e]">
              <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
              Loading daily news cards…
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white p-8 text-center">
              <Newspaper
                className="mx-auto h-8 w-8 text-[#a8a29e]"
                aria-hidden="true"
              />
              <h3 className="mt-2.5 font-serif text-lg font-medium text-[#1c1917]">
                No newspaper coverage logged for {date}
              </h3>
              <p className="mt-1 text-xs text-[#57534e]">
                Upload a daily newspaper PDF, e-paper image, web article URL, or
                paste a digest to populate this date.
              </p>
              <button
                type="button"
                onClick={() => onUploadForDate(date)}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Upload Newspaper for {date}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {entries.map((entry) => {
                const facts = parseFacts(entry.key_facts_json);
                const statusInfo =
                  STATUS_META[entry.status] ?? STATUS_META.unread;
                const statusSelectId = `${uid}-status-${entry.id}`;

                return (
                  <article
                    key={entry.id}
                    className="rounded-xl border border-[#e5dfd5] bg-white p-4 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-semibold text-[#1c1917]">
                          {entry.publication_name}
                        </span>
                        <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-[#9a3412]">
                          {entry.theme}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${
                            entry.relevance === "high"
                              ? "border-[#9a3412]/30 bg-[#fff7ed] text-[#9a3412]"
                              : entry.relevance === "medium"
                                ? "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                                : "border-stone-200 bg-stone-50 text-stone-500"
                          }`}
                        >
                          {entry.relevance} relevance
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <label htmlFor={statusSelectId} className="sr-only">
                          Status for {entry.headline}
                        </label>
                        <select
                          id={statusSelectId}
                          value={entry.status}
                          disabled={updatingId === entry.id}
                          onChange={(e) =>
                            void handleStatusChange(
                              entry.id,
                              e.target.value as CaEntryStatus
                            )
                          }
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold focus:outline-none ${statusInfo.pillClass}`}
                        >
                          <option value="unread">Unread</option>
                          <option value="reading">Reading</option>
                          <option value="supposedly_consumed">Consumed</option>
                          <option value="needs_review">Needs Review</option>
                          <option value="verified">Verified</option>
                        </select>

                        {confirmDeleteId === entry.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeleteEntry(entry.id)}
                              className="rounded border border-rose-300 bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-700"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[10px] text-[#57534e]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(entry.id)}
                            aria-label={`Delete ${entry.headline}`}
                            className="rounded p-1 text-[#a8a29e] hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <h3 className="mt-2.5 font-serif text-base font-medium leading-snug text-[#1c1917]">
                      {entry.headline}
                    </h3>

                    {entry.summary_markdown && (
                      <div className="mt-2 text-xs text-[#44403c]">
                        <MarkdownView
                          content={entry.summary_markdown}
                          variant="companion"
                        />
                      </div>
                    )}

                    {facts.length > 0 && (
                      <ul className="mt-2.5 space-y-1 rounded-lg border border-[#f3efe9] bg-[#faf8f5] px-3 py-2 text-[11px] text-[#44403c]">
                        {facts.slice(0, 4).map((fact, idx) => (
                          <li key={idx} className="flex items-start gap-1.5">
                            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#9a3412]" />
                            <span>{fact}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#f3efe9] pt-2.5">
                      {entry.issue_thread_id && onSelectThread ? (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectThread(entry.issue_thread_id!);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                        >
                          <GitBranch
                            className="h-3 w-3 text-[#0f766e]"
                            aria-hidden="true"
                          />
                          View Issue Thread
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#78716c]">
                          {entry.last_tested_at
                            ? `Last tested ${entry.last_tested_at.slice(0, 10)}`
                            : "Not tested yet"}
                        </span>
                      )}

                      {entry.chunk_id && (
                        <button
                          type="button"
                          onClick={() => {
                            onJumpToChunk(entry.chunk_id!);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d655e]"
                        >
                          <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                          Open in Full Reader
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
