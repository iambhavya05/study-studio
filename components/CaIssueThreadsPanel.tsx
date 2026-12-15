"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CalendarRange,
  Check,
  Edit3,
  ExternalLink,
  GitBranch,
  GraduationCap,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { MarkdownView } from "./MarkdownView";
import type {
  CaEntry,
  CaEntryStatus,
  CaIssueThread,
} from "@/types/study-studio-v6";

interface CaIssueThreadItem extends CaIssueThread {
  entries: CaEntry[];
}

export interface CaIssueThreadsPanelProps {
  subjectId: string;
  selectedThreadId?: string | null;
  onSelectThread?: (threadId: string | null) => void;
  onJumpToChunk: (chunkId: string) => void;
  onTestThread?: (prefill: {
    dateFrom: string;
    dateTo: string;
    themes?: string[];
  }) => void;
  onEntriesChanged: () => void;
  onError?: (msg: string) => void;
  refreshNonce?: number;
}

const STATUS_BADGE: Record<CaEntryStatus, string> = {
  unread: "border-stone-300 bg-stone-100 text-stone-700",
  reading: "border-sky-300 bg-sky-50 text-sky-800",
  supposedly_consumed: "border-amber-300 bg-amber-50 text-amber-900",
  needs_review: "border-rose-300 bg-rose-50 text-rose-800",
  verified: "border-teal-300 bg-teal-50 text-[#0f766e]",
};

export function CaIssueThreadsPanel({
  subjectId,
  selectedThreadId,
  onSelectThread,
  onJumpToChunk,
  onTestThread,
  onEntriesChanged,
  onError,
  refreshNonce = 0,
}: CaIssueThreadsPanelProps) {
  const uid = useId();
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const requestKey = `${subjectId}:${refreshNonce}`;
  const [loadedKey, setLoadedKey] = useState<string>("");
  const loading = loadedKey !== requestKey;
  const [threads, setThreads] = useState<CaIssueThreadItem[]>([]);
  const [onlyMultiEntry, setOnlyMultiEntry] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(
    null
  );
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [savingRename, setSavingRename] = useState(false);

  const activeThreadId =
    selectedThreadId !== undefined ? selectedThreadId : internalSelectedId;

  function chooseThread(id: string | null) {
    setInternalSelectedId(id);
    onSelectThread?.(id);
  }

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/subjects/${subjectId}/current-affairs/threads`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load issue threads.");
        return data as { threads: CaIssueThreadItem[] };
      })
      .then((data) => {
        if (!cancelled) {
          const list = data.threads || [];
          setThreads(list);
          if (list.length > 0) {
            setInternalSelectedId((curr) =>
              curr && list.some((t) => t.id === curr) ? curr : list[0].id
            );
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onErrorRef.current?.(
            err instanceof Error ? err.message : "Failed to load issue threads."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(requestKey);
      });

    return () => {
      cancelled = true;
    };
  }, [subjectId, refreshNonce, requestKey]);

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return threads.filter((t) => {
      if (onlyMultiEntry && t.entry_count < 2) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.theme.toLowerCase().includes(q) ||
        t.entries.some((e) => e.headline.toLowerCase().includes(q))
      );
    });
  }, [threads, onlyMultiEntry, searchQuery]);

  const activeThread = useMemo(() => {
    return (
      filteredThreads.find((t) => t.id === activeThreadId) ||
      filteredThreads[0] ||
      null
    );
  }, [filteredThreads, activeThreadId]);

  async function handleStatusChange(entryId: string, nextStatus: CaEntryStatus) {
    setThreads((prev) =>
      prev.map((t) => ({
        ...t,
        entries: t.entries.map((e) =>
          e.id === entryId ? { ...e, status: nextStatus } : e
        ),
      }))
    );
    try {
      const res = await fetch(`/api/current-affairs/entries/${entryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update status.");
      onEntriesChanged();
    } catch (err) {
      onError?.(
        err instanceof Error ? err.message : "Failed to update entry status."
      );
    }
  }

  async function handleRenameSubmit(threadId: string) {
    if (!editTitle.trim()) return;
    setSavingRename(true);
    try {
      const res = await fetch(
        `/api/subjects/${subjectId}/current-affairs/threads`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "rename",
            threadId,
            title: editTitle.trim(),
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to rename thread.");
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId ? { ...t, title: data.thread.title } : t
        )
      );
      setEditingThreadId(null);
    } catch (err) {
      onError?.(
        err instanceof Error ? err.message : "Failed to rename thread."
      );
    } finally {
      setSavingRename(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-[#e5dfd5] bg-white py-16 text-xs text-[#57534e]">
        <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
        Loading evolving issue threads…
      </div>
    );
  }

  if (threads.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white p-10 text-center">
        <GitBranch
          className="mx-auto h-8 w-8 text-[#a8a29e]"
          aria-hidden="true"
        />
        <h3 className="mt-3 font-serif text-lg font-medium text-[#1c1917]">
          No Issue Threads linked yet
        </h3>
        <p className="mx-auto mt-1 max-w-md text-xs text-[#57534e]">
          As you upload newspapers or compilations across dates, related
          developments (e.g., RBI Monetary Policy Cycle, Supreme Court rulings)
          automatically group into chronological storylines here.
        </p>
      </div>
    );
  }

  const continuingCount = threads.filter((t) => t.entry_count >= 2).length;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left Thread Selector */}
      <aside className="space-y-3 rounded-xl border border-[#e5dfd5] bg-white p-3.5 lg:col-span-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
              Issue Threads ({filteredThreads.length})
            </h3>
            <p className="text-[11px] text-[#78716c]">
              {continuingCount} multi-date continuing{" "}
              {continuingCount === 1 ? "storyline" : "storylines"}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              id={`${uid}-multi`}
              type="checkbox"
              checked={onlyMultiEntry}
              onChange={(e) => setOnlyMultiEntry(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#d6cbbd] accent-[#9a3412]"
            />
            <label
              htmlFor={`${uid}-multi`}
              className="text-[11px] font-medium text-[#1c1917]"
            >
              2+ articles only
            </label>
          </div>
        </div>

        <div className="relative">
          <label htmlFor={`${uid}-search`} className="sr-only">
            Filter issue threads
          </label>
          <Search
            className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[#a8a29e]"
            aria-hidden="true"
          />
          <input
            id={`${uid}-search`}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search storylines, themes, or headlines…"
            className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] py-1.5 pr-3 pl-8 text-xs text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
          />
        </div>

        <div className="max-h-[540px] space-y-2 overflow-y-auto pr-1">
          {filteredThreads.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#78716c]">
              No storylines match your current filter.
            </p>
          ) : (
            filteredThreads.map((t) => {
              const selected = activeThread?.id === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => chooseThread(t.id)}
                  className={`w-full rounded-xl border p-3 text-left transition-colors ${
                    selected
                      ? "border-[#9a3412] bg-[#fff7ed]/75"
                      : "border-[#e5dfd5] bg-[#faf8f5]/50 hover:bg-[#faf8f5]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-semibold text-[#1c1917]">
                      {t.title}
                    </span>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        t.entry_count >= 2
                          ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                          : "border-[#e5dfd5] bg-white text-[#57534e]"
                      }`}
                    >
                      {t.entry_count}{" "}
                      {t.entry_count === 1 ? "item" : "updates"}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[#57534e]">
                    <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-medium text-[#9a3412]">
                      {t.theme}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <CalendarRange className="h-3 w-3" aria-hidden="true" />
                      {t.first_date === t.latest_date
                        ? t.first_date
                        : `${t.first_date} → ${t.latest_date}`}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Chronological Timeline */}
      <section className="rounded-xl border border-[#e5dfd5] bg-white p-4 lg:col-span-7">
        {!activeThread ? (
          <div className="py-12 text-center text-xs text-[#78716c]">
            Select an issue thread on the left to inspect its chronological
            evolution.
          </div>
        ) : (
          <div className="space-y-4">
            <header className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#57534e]">
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 font-medium text-[#9a3412]">
                    {activeThread.theme}
                  </span>
                  <span>
                    {activeThread.first_date === activeThread.latest_date
                      ? activeThread.first_date
                      : `${activeThread.first_date} to ${activeThread.latest_date}`}
                  </span>
                  <span>· {activeThread.entries.length} linked articles</span>
                </div>

                {editingThreadId === activeThread.id ? (
                  <div className="mt-2 flex items-center gap-2">
                    <label htmlFor={`${uid}-rename`} className="sr-only">
                      Rename issue thread
                    </label>
                    <input
                      id={`${uid}-rename`}
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="flex-1 rounded-lg border border-[#d6cbbd] px-2.5 py-1 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={savingRename}
                      onClick={() => void handleRenameSubmit(activeThread.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#1c1917] px-2.5 py-1 text-xs font-semibold text-white"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingThreadId(null)}
                      className="rounded-lg border border-[#e5dfd5] p-1 text-[#57534e]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="mt-1 flex items-center gap-2">
                    <h3 className="font-serif text-xl font-medium text-[#1c1917]">
                      {activeThread.title}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setEditTitle(activeThread.title);
                        setEditingThreadId(activeThread.id);
                      }}
                      aria-label="Rename issue thread"
                      className="rounded p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {onTestThread && (
                <button
                  type="button"
                  onClick={() =>
                    onTestThread({
                      dateFrom: activeThread.first_date,
                      dateTo: activeThread.latest_date,
                      themes: [activeThread.theme],
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412]/30 bg-[#fff7ed] px-3 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-[#ffedd5]"
                >
                  <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                  Test This Storyline
                </button>
              )}
            </header>

            <ol className="relative space-y-4 border-l-2 border-[#e5dfd5] pl-5">
              {activeThread.entries.map((entry) => {
                const statusSelectId = `${uid}-thread-st-${entry.id}`;
                return (
                  <li key={entry.id} className="relative">
                    <span
                      aria-hidden="true"
                      className={`absolute top-1.5 -left-[27px] h-3 w-3 rounded-full border-2 border-white ${
                        entry.status === "verified"
                          ? "bg-[#0f766e]"
                          : entry.status === "needs_review"
                            ? "bg-rose-600"
                            : "bg-[#9a3412]"
                      }`}
                    />
                    <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/55 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="font-mono font-semibold text-[#9a3412]">
                            {entry.event_date}
                          </span>
                          <span className="text-[#78716c]">·</span>
                          <span className="rounded border border-[#e5dfd5] bg-white px-1.5 py-0.5 font-medium text-[#1c1917]">
                            {entry.publication_name}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <label htmlFor={statusSelectId} className="sr-only">
                            Status for {entry.headline}
                          </label>
                          <select
                            id={statusSelectId}
                            value={entry.status}
                            onChange={(e) =>
                              void handleStatusChange(
                                entry.id,
                                e.target.value as CaEntryStatus
                              )
                            }
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold focus:outline-none ${STATUS_BADGE[entry.status]}`}
                          >
                            <option value="unread">Unread</option>
                            <option value="reading">Reading</option>
                            <option value="supposedly_consumed">Consumed</option>
                            <option value="needs_review">Needs Review</option>
                            <option value="verified">Verified</option>
                          </select>
                        </div>
                      </div>

                      <h4 className="mt-1.5 font-serif text-base font-medium text-[#1c1917]">
                        {entry.headline}
                      </h4>

                      {entry.summary_markdown && (
                        <div className="mt-1.5 text-xs text-[#44403c]">
                          <MarkdownView
                            content={entry.summary_markdown}
                            variant="companion"
                          />
                        </div>
                      )}

                      {entry.chunk_id && (
                        <div className="mt-2.5 flex justify-end">
                          <button
                            type="button"
                            onClick={() => onJumpToChunk(entry.chunk_id!)}
                            className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-[#0f766e] hover:bg-teal-100"
                          >
                            <BookOpen className="h-3 w-3" aria-hidden="true" />
                            Open in Full Reader
                            <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </section>
    </div>
  );
}
