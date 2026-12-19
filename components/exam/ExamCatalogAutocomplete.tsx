"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  Check,
  Globe,
  Layers,
  Loader2,
  Plus,
  Search,
  X,
} from "lucide-react";
import type {
  ExamCatalogEntry,
  ExamCatalogSearchResult,
} from "@/types/study-studio-v6-5";

export interface ExamCatalogAutocompleteProps {
  value: string;
  onChange: (val: string) => void;
  selectedSlug?: string | null;
  onSelectCatalogEntry: (
    entry: ExamCatalogEntry | null,
    rawQuery: string
  ) => void;
  placeholder?: string;
  inputId?: string;
  disabled?: boolean;
}

export function ExamCatalogAutocomplete({
  value,
  onChange,
  selectedSlug = null,
  onSelectCatalogEntry,
  placeholder = "Search exam (e.g., IAS, SAT, JEE)",
  inputId,
  disabled = false,
}: ExamCatalogAutocompleteProps) {
  const generatedId = useId();
  const resolvedInputId = inputId || `${generatedId}-input`;
  const listboxId = `${generatedId}-listbox`;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const [isOpen, setIsOpen] = useState(false);
  const [results, setResults] = useState<ExamCatalogSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectingSlug, setSelectingSlug] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const trimmedQuery = value.trim();
  const showCustomOption = trimmedQuery.length > 0;
  const totalOptions = results.length + (showCustomOption ? 1 : 0);

  function cancelSearchRequest() {
    searchSeqRef.current += 1;
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
  }

  function cancelDetailRequest() {
    detailSeqRef.current += 1;
    detailAbortRef.current?.abort();
    detailAbortRef.current = null;
  }

  // Abort any in-flight search or detail request on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      searchSeqRef.current += 1;
      detailSeqRef.current += 1;
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
      detailAbortRef.current?.abort();
      detailAbortRef.current = null;
    };
  }, []);

  // Close dropdown on outside pointer click
  useEffect(() => {
    function handleOutsidePointerDown(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        cancelSearchRequest();
        cancelDetailRequest();
        setSearching(false);
        setSelectingSlug(null);
        setIsOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener("mousedown", handleOutsidePointerDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsidePointerDown);
    };
  }, []);

  // Debounced search fetch whenever dropdown is open or query changes while open
  useEffect(() => {
    if (!isOpen || disabled) {
      cancelSearchRequest();
      return;
    }

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const seq = ++searchSeqRef.current;

    const timer = window.setTimeout(() => {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== searchSeqRef.current
      ) {
        return;
      }
      setSearching(true);
      setFetchError(null);
      const url = `/api/exam-catalog/search?q=${encodeURIComponent(trimmedQuery)}&limit=14`;
      fetch(url, { signal: controller.signal })
        .then(async (res) => {
          const rawText = await res.text();
          let data: {
            results?: ExamCatalogSearchResult[];
            error?: string;
          } = {};
          if (rawText.trim().startsWith("{")) {
            try {
              data = JSON.parse(rawText) as {
                results?: ExamCatalogSearchResult[];
                error?: string;
              };
            } catch {
              data = {};
            }
          }
          if (
            !mountedRef.current ||
            controller.signal.aborted ||
            seq !== searchSeqRef.current
          ) {
            return;
          }
          if (!res.ok) {
            throw new Error(data.error || "Failed to search exam catalog.");
          }
          const nextResults = Array.isArray(data.results) ? data.results : [];
          setResults(nextResults);
          setActiveIndex((prev) => {
            const count = nextResults.length + (trimmedQuery.length > 0 ? 1 : 0);
            if (count === 0) return -1;
            if (prev >= 0 && prev < count) return prev;
            return 0;
          });
        })
        .catch((err: unknown) => {
          if (
            !mountedRef.current ||
            controller.signal.aborted ||
            seq !== searchSeqRef.current ||
            (err instanceof DOMException && err.name === "AbortError") ||
            (err instanceof Error && err.name === "AbortError")
          ) {
            return;
          }
          setFetchError(
            err instanceof Error ? err.message : "Could not load catalog."
          );
        })
        .finally(() => {
          if (searchAbortRef.current === controller) {
            searchAbortRef.current = null;
          }
          if (
            mountedRef.current &&
            !controller.signal.aborted &&
            seq === searchSeqRef.current
          ) {
            setSearching(false);
          }
        });
    }, trimmedQuery ? 140 : 0);

    return () => {
      window.clearTimeout(timer);
      if (seq === searchSeqRef.current) {
        searchSeqRef.current += 1;
      }
      controller.abort();
      if (searchAbortRef.current === controller) {
        searchAbortRef.current = null;
      }
    };
  }, [isOpen, trimmedQuery, disabled]);

  // Keep highlighted option scrolled into view
  useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    const el = optionRefs.current[activeIndex];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, isOpen]);

  async function selectCatalogItem(item: ExamCatalogSearchResult) {
    if (disabled) return;
    cancelSearchRequest();
    cancelDetailRequest();
    setSearching(false);

    const controller = new AbortController();
    detailAbortRef.current = controller;
    const seq = ++detailSeqRef.current;

    setSelectingSlug(item.slug);
    setFetchError(null);

    try {
      const res = await fetch(
        `/api/exam-catalog/search?slug=${encodeURIComponent(item.slug)}`,
        { signal: controller.signal }
      );
      const rawText = await res.text();
      let data: {
        entry?: ExamCatalogEntry | null;
        error?: string;
      } = {};
      if (rawText.trim().startsWith("{")) {
        try {
          data = JSON.parse(rawText) as {
            entry?: ExamCatalogEntry | null;
            error?: string;
          };
        } catch {
          data = {};
        }
      }
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== detailSeqRef.current
      ) {
        return;
      }
      if (!res.ok || !data.entry) {
        throw new Error(data.error || `Could not load "${item.name}".`);
      }
      onChange(data.entry.name);
      onSelectCatalogEntry(data.entry, item.name);
      setIsOpen(false);
      setActiveIndex(-1);
    } catch (err: unknown) {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== detailSeqRef.current ||
        (err instanceof DOMException && err.name === "AbortError") ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setFetchError(
        err instanceof Error ? err.message : "Failed to load exam details."
      );
    } finally {
      if (detailAbortRef.current === controller) {
        detailAbortRef.current = null;
      }
      if (
        mountedRef.current &&
        !controller.signal.aborted &&
        seq === detailSeqRef.current
      ) {
        setSelectingSlug(null);
      }
    }
  }

  function selectCustomExam() {
    if (disabled || !trimmedQuery) return;
    cancelSearchRequest();
    cancelDetailRequest();
    setSearching(false);
    setSelectingSlug(null);
    setFetchError(null);
    onChange(trimmedQuery);
    onSelectCatalogEntry(null, trimmedQuery);
    setIsOpen(false);
    setActiveIndex(-1);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (disabled) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(totalOptions > 0 ? 0 : -1);
        return;
      }
      if (totalOptions > 0) {
        setActiveIndex((prev) => (prev + 1) % totalOptions);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(totalOptions > 0 ? totalOptions - 1 : -1);
        return;
      }
      if (totalOptions > 0) {
        setActiveIndex((prev) =>
          prev <= 0 ? totalOptions - 1 : prev - 1
        );
      }
      return;
    }

    if (event.key === "Escape") {
      if (isOpen) {
        event.preventDefault();
        cancelSearchRequest();
        cancelDetailRequest();
        setSearching(false);
        setSelectingSlug(null);
        setIsOpen(false);
        setActiveIndex(-1);
      }
      return;
    }

    if (event.key === "Enter" && isOpen && totalOptions > 0 && activeIndex >= 0) {
      event.preventDefault();
      if (activeIndex < results.length) {
        void selectCatalogItem(results[activeIndex]);
      } else if (showCustomOption && activeIndex === results.length) {
        selectCustomExam();
      }
    }
  }

  const activeDescendantId =
    isOpen && activeIndex >= 0 && activeIndex < totalOptions
      ? `${generatedId}-opt-${activeIndex}`
      : undefined;

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="relative flex items-center">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 h-4 w-4 text-[#57534e]"
        />
        <input
          ref={inputRef}
          id={resolvedInputId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-haspopup="listbox"
          aria-activedescendant={activeDescendantId}
          autoComplete="off"
          disabled={disabled}
          value={value}
          placeholder={placeholder}
          onFocus={() => {
            if (!disabled) {
              setIsOpen(true);
            }
          }}
          onChange={(e) => {
            cancelDetailRequest();
            setSelectingSlug(null);
            setFetchError(null);
            onChange(e.target.value);
            if (!isOpen) {
              setIsOpen(true);
            }
          }}
          onKeyDown={handleKeyDown}
          className={`w-full rounded-xl border border-[#e5dfd5] bg-[#faf8f5] py-2.5 pl-9 ${
            value.length > 0 || searching || selectingSlug ? "pr-16" : "pr-4"
          } text-sm text-[#1c1917] placeholder:text-[var(--muted-foreground)] transition-colors duration-75 focus:border-[var(--accent)] focus:bg-[var(--surface)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/25 disabled:cursor-not-allowed disabled:opacity-60`}
        />

        <div className="absolute right-2.5 flex items-center gap-1.5">
          {(searching || selectingSlug) && (
            <Loader2
              aria-label="Loading exam catalog"
              className="h-4 w-4 animate-spin [animation-duration:650ms] text-[#9a3412]"
            />
          )}
          {value.length > 0 && !disabled && (
            <button
              type="button"
              aria-label="Clear exam search"
              onClick={() => {
                cancelSearchRequest();
                cancelDetailRequest();
                setSearching(false);
                setSelectingSlug(null);
                setFetchError(null);
                setResults([]);
                onChange("");
                onSelectCatalogEntry(null, "");
                setActiveIndex(-1);
                setIsOpen(true);
                inputRef.current?.focus();
              }}
              className="rounded-md p-1 text-[#57534e] transition-colors duration-75 hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {fetchError && (
        <p
          role="status"
          className="mt-1.5 text-xs font-medium text-[#9a3412]"
        >
          {fetchError}
        </p>
      )}

      {isOpen && !disabled && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Exam catalog suggestions"
          className="absolute z-50 mt-1.5 max-h-80 w-full overflow-y-auto rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-1.5 shadow-lg shadow-[#1c1917]/10"
        >
          {results.length === 0 && !searching && !showCustomOption && (
            <div className="px-3 py-4 text-center text-xs text-[#57534e]">
              Type an exam name, acronym, or alias to search the global catalog.
            </div>
          )}

          {results.map((item, idx) => {
            const isHighlighted = idx === activeIndex;
            const isSelected = selectedSlug === item.slug;
            const isBusy = selectingSlug === item.slug;
            const showMatchedAlias =
              Boolean(item.matched_alias) &&
              item.matched_alias!.toLowerCase() !== item.name.toLowerCase();

            return (
              <button
                key={item.slug}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                id={`${generatedId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={isHighlighted || isSelected}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => void selectCatalogItem(item)}
                className={`flex w-full flex-col gap-1.5 rounded-lg px-3 py-2.5 text-left transition-none ${
                  isHighlighted
                    ? "bg-[var(--accent-soft)] text-[#1c1917] ring-1 ring-[var(--accent)]/45"
                    : isSelected
                      ? "bg-white text-[#1c1917] ring-1 ring-[var(--border-strong)]"
                      : "text-[#1c1917] hover:bg-white"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-[#1c1917]">
                        {item.name}
                      </span>
                      {showMatchedAlias && (
                        <span className="inline-flex items-center rounded-md border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[11px] font-medium text-[#9a3412]">
                          Alias: {item.matched_alias}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                    {isBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
                    ) : isSelected ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                        <Check className="h-3 w-3" />
                        Selected
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#57534e]">
                  <span className="inline-flex items-center rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 font-medium text-[#1c1917]">
                    {item.country} · {item.category}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#f3efe9] px-2 py-0.5 font-mono text-[11px] text-[#57534e]">
                    <Globe className="h-3 w-3 text-[#9a3412]" />
                    {item.primary_portal_domain}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] text-[#57534e]">
                    <Layers className="h-3 w-3 text-[#57534e]" />
                    {item.stage_count} {item.stage_count === 1 ? "stage" : "stages"} ·{" "}
                    {item.node_count} {item.node_count === 1 ? "node" : "nodes"}
                  </span>
                </div>
              </button>
            );
          })}

          {showCustomOption && (
            <button
              ref={(el) => {
                optionRefs.current[results.length] = el;
              }}
              id={`${generatedId}-opt-${results.length}`}
              type="button"
              role="option"
              aria-selected={activeIndex === results.length}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActiveIndex(results.length)}
              onClick={selectCustomExam}
              className={`mt-1 flex w-full items-center gap-2 rounded-lg border border-dashed px-3 py-2.5 text-left text-sm transition-none ${
                activeIndex === results.length
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[#9a3412]"
                  : "border-[#d6cbbd] bg-white text-[#9a3412] hover:bg-[#fff7ed]"
              }`}
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span className="truncate font-medium">
                Create custom exam &ldquo;{trimmedQuery}&rdquo;
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
