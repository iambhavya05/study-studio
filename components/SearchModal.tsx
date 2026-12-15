"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  FileText,
  Lightbulb,
  Loader2,
  Mic,
  Search,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import type { SearchHit } from "@/lib/types";

interface SearchModalProps {
  open: boolean;
  onClose: () => void;
  currentSubjectId?: string;
  onJumpToChunk?: (chunkId: string, hit: SearchHit) => void;
}

function SnippetText({ snippet }: { snippet: string }) {
  const parts = snippet.split(/(\[\[MARK\]\].*?\[\[\/MARK\]\])/g);
  return (
    <>
      {parts.map((part, idx) => {
        if (part.startsWith("[[MARK]]") && part.endsWith("[[/MARK]]")) {
          const inner = part.slice(8, -9);
          return (
            <mark
              key={idx}
              className="rounded bg-amber-200/80 px-0.5 font-medium text-[#1c1917]"
            >
              {inner}
            </mark>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </>
  );
}

const ENTITY_META: Record<
  SearchHit["entity_type"],
  { label: string; badgeClass: string; Icon: typeof BookOpen }
> = {
  chunk: {
    label: "Chunk",
    badgeClass: "bg-stone-100 text-stone-700 border-stone-200",
    Icon: BookOpen,
  },
  note: {
    label: "Note",
    badgeClass: "bg-teal-50 text-teal-800 border-teal-200",
    Icon: FileText,
  },
  explanation: {
    label: "Explanation",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
    Icon: Lightbulb,
  },
  anomaly: {
    label: "Anomaly",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
    Icon: AlertTriangle,
  },
  live_turn: {
    label: "Voice",
    badgeClass: "bg-violet-50 text-violet-800 border-violet-200",
    Icon: Mic,
  },
  ca_entry: {
    label: "Current Affairs",
    badgeClass: "bg-orange-50 text-[#9a3412] border-orange-200",
    Icon: CalendarDays,
  },
};

export function SearchModal({
  open,
  onClose,
  currentSubjectId,
  onJumpToChunk,
}: SearchModalProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [scopeOverride, setScopeOverride] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchHit[]>([]);

  const scopeCurrentOnly = scopeOverride ?? Boolean(currentSubjectId);
  const visibleResults = query.trim() ? results : [];
  const isSearching = loading && open && Boolean(query.trim());

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ q: trimmed });
        if (scopeCurrentOnly && currentSubjectId) {
          params.set("subjectId", currentSubjectId);
        }
        const res = await fetch(`/api/search?${params.toString()}`, {
          signal: controller.signal,
        });
        const data = (await res.json()) as { results?: SearchHit[] };
        if (!controller.signal.aborted) {
          setResults(data.results || []);
        }
      } catch (err) {
        if (
          (err as Error)?.name === "AbortError" ||
          controller.signal.aborted
        ) {
          return;
        }
        setResults([]);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, scopeCurrentOnly, currentSubjectId, open]);

  function handleSelectHit(hit: SearchHit) {
    onClose();
    if (
      currentSubjectId &&
      hit.subject_id === currentSubjectId &&
      hit.chunk_id &&
      onJumpToChunk
    ) {
      onJumpToChunk(hit.chunk_id, hit);
    } else if (hit.chunk_id) {
      router.push(
        `/subjects/${hit.subject_id}?chunk=${encodeURIComponent(hit.chunk_id)}`
      );
    } else {
      router.push(`/subjects/${hit.subject_id}`);
    }
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Search Knowledge Engine (FTS5)"
      subtitle="Instant full-text search across chunks, notes, explanations, and flagged anomalies."
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (visibleResults.length > 0) {
              handleSelectHit(visibleResults[0]);
            }
          }}
          className="flex items-center gap-2"
        >
          <label htmlFor="global-fts-search" className="sr-only">
            Search knowledge index
          </label>
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#78716c]" />
            <input
              id="global-fts-search"
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (visibleResults.length > 0) {
                    handleSelectHit(visibleResults[0]);
                  }
                }
              }}
              placeholder="Search concepts, quotes, handwritten OCR notes, explanations…"
              className="w-full rounded-lg border border-[#d6cbbd] bg-[#faf8f5] py-2.5 pl-9 pr-3 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={visibleResults.length === 0}
            className="rounded-lg bg-[#1c1917] px-3 py-2.5 text-xs font-medium text-white disabled:opacity-40"
          >
            Jump
          </button>
        </form>

        {currentSubjectId && (
          <div className="flex items-center gap-4 text-xs text-[#57534e]">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={scopeCurrentOnly}
                onChange={(e) => setScopeOverride(e.target.checked)}
                className="accent-[#9a3412]"
              />
              Search current subject only
            </label>
          </div>
        )}

        <div className="max-h-[52dvh] space-y-2 overflow-y-auto pt-1">
          {isSearching && (
            <div className="flex items-center gap-2 py-6 text-xs text-[#57534e]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Searching SQLite FTS5 index…
            </div>
          )}

          {!isSearching && query.trim() && visibleResults.length === 0 && (
            <div className="rounded-lg border border-dashed border-[#d6cbbd] p-6 text-center text-sm text-[#57534e]">
              No matches found for &ldquo;{query.trim()}&rdquo;.
            </div>
          )}

          {!isSearching && !query.trim() && (
            <div className="rounded-lg border border-dashed border-[#d6cbbd] p-6 text-center text-xs text-[#78716c]">
              Type keywords to search across every ingested chunk, note, AI
              explanation, and anomaly. Press <kbd className="rounded border px-1 py-0.5">Enter</kbd> to jump to the top hit.
            </div>
          )}

          {visibleResults.map((hit) => {
            const meta = ENTITY_META[hit.entity_type];
            const Icon = meta.Icon;
            return (
              <button
                key={`${hit.entity_type}-${hit.entity_id}`}
                type="button"
                onClick={() => handleSelectHit(hit)}
                className="w-full rounded-lg border border-[#e5dfd5] bg-white p-3 text-left transition-colors hover:border-[#9a3412]/50 hover:bg-[#faf8f5]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
                    >
                      <Icon className="h-3 w-3" />
                      {meta.label}
                    </span>
                    <span className="text-sm font-medium text-[#1c1917]">
                      {hit.title}
                    </span>
                  </div>
                  <span className="text-[11px] text-[#78716c]">
                    {hit.subject_title}
                  </span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#57534e]">
                  <SnippetText snippet={hit.snippet} />
                </p>
              </button>
            );
          })}
        </div>
      </div>
    </ModalDialog>
  );
}
