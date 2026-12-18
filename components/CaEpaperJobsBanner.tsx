"use client";

import { useId, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Loader2,
  Pause,
  Play,
  XCircle,
} from "lucide-react";
import {
  getJobPageMap,
  getJobStageTimings,
} from "@/hooks/useCaEpaperJobs";
import type {
  CaGateStatus,
  CaIngestionJob,
  CaJobStatus,
  CaPageGateEntry,
} from "@/lib/current-affairs/epaper-types";

export interface CaEpaperJobsBannerProps {
  jobs: CaIngestionJob[];
  elapsedSecondsByJobId: Record<string, number>;
  onResumeJob: (jobId: string) => Promise<void> | void;
  onPauseJob?: (jobId: string) => Promise<void> | void;
  onCancelJob: (jobId: string) => Promise<void> | void;
}

const PIPELINE_STEPS = [
  { id: "gate", label: "Gate" },
  { id: "layout", label: "Layout" },
  { id: "bind", label: "Bind" },
  { id: "score", label: "Score" },
  { id: "save", label: "Save" },
] as const;

const JOB_STATUS_STYLE: Record<CaJobStatus, string> = {
  queued: "border-stone-300 bg-stone-100 text-stone-700",
  running: "border-sky-300 bg-sky-50 text-sky-800",
  paused: "border-amber-300 bg-amber-50 text-amber-900",
  completed: "border-teal-300 bg-teal-50 text-[#0f766e]",
  cancelled: "border-stone-300 bg-stone-100 text-stone-600",
  failed: "border-rose-300 bg-rose-50 text-rose-800",
};

const GATE_STATUS_STYLE: Record<CaGateStatus, string> = {
  eligible: "border-teal-200 bg-teal-50 text-[#0f766e]",
  needs_layout: "border-amber-200 bg-amber-50 text-amber-900",
  skipped_ad: "border-stone-200 bg-stone-100 text-stone-600",
  skipped_promo: "border-stone-200 bg-stone-100 text-stone-600",
  skipped_section: "border-stone-200 bg-stone-100 text-stone-600",
};

function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function summarizeGateCounts(pageMap: CaPageGateEntry[]): Record<CaGateStatus, number> {
  const counts: Record<CaGateStatus, number> = {
    eligible: 0,
    needs_layout: 0,
    skipped_ad: 0,
    skipped_promo: 0,
    skipped_section: 0,
  };
  for (const page of pageMap) {
    if (page.gate_status in counts) {
      counts[page.gate_status] += 1;
    }
  }
  return counts;
}

function isNonTerminalStatus(status: CaJobStatus): boolean {
  return status === "queued" || status === "running" || status === "paused";
}

function resolveStageIndex(currentStage: string | null | undefined): number {
  const normalized = (currentStage || "gate").toLowerCase();
  const idx = PIPELINE_STEPS.findIndex((s) => s.id === normalized);
  return idx >= 0 ? idx : 0;
}

export function CaEpaperJobsBanner({
  jobs,
  elapsedSecondsByJobId,
  onResumeJob,
  onPauseJob,
  onCancelJob,
}: CaEpaperJobsBannerProps) {
  const uid = useId();
  const [bannerExpanded, setBannerExpanded] = useState(true);
  const [expandedPageMapIds, setExpandedPageMapIds] = useState<
    Record<string, boolean>
  >({});
  const [busyActionByJobId, setBusyActionByJobId] = useState<
    Record<string, "resume" | "pause" | "cancel" | undefined>
  >({});

  if (jobs.length === 0) {
    return null;
  }

  const visibleJobs = jobs.slice(0, 6);
  const activeCount = jobs.filter((j) => isNonTerminalStatus(j.status)).length;
  const runningCount = jobs.filter((j) => j.status === "running").length;
  const panelContentId = `${uid}-panel-content`;

  function togglePageMap(jobId: string) {
    setExpandedPageMapIds((prev) => ({
      ...prev,
      [jobId]: !prev[jobId],
    }));
  }

  async function runAction(
    jobId: string,
    kind: "resume" | "pause" | "cancel",
    fn: (id: string) => Promise<void> | void
  ) {
    setBusyActionByJobId((prev) => ({ ...prev, [jobId]: kind }));
    try {
      await fn(jobId);
    } finally {
      setBusyActionByJobId((prev) => ({ ...prev, [jobId]: undefined }));
    }
  }

  return (
    <section
      aria-label="E-Paper ingestion jobs"
      className="rounded-xl border border-[#e5dfd5] bg-white shadow-2xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <FileText className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-[#1c1917]">
            E-Paper Stage A Gate ({jobs.length}{" "}
            {jobs.length === 1 ? "job" : "jobs"})
          </h3>
          {runningCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-800">
              <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
              {runningCount} running
            </span>
          ) : activeCount > 0 ? (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
              {activeCount} active
            </span>
          ) : (
            <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
              All caught up
            </span>
          )}
        </div>

        <button
          type="button"
          aria-expanded={bannerExpanded}
          aria-controls={panelContentId}
          onClick={() => setBannerExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#57534e] hover:text-[#1c1917]"
        >
          {bannerExpanded ? (
            <>
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              Collapse
            </>
          ) : (
            <>
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              Expand
            </>
          )}
        </button>
      </div>

      {bannerExpanded && (
        <div
          id={panelContentId}
          className="space-y-3 border-t border-[#e5dfd5] bg-[#faf8f5]/45 p-3.5"
        >
          {visibleJobs.map((job) => {
            const pageMap = getJobPageMap(job);
            const timings = getJobStageTimings(job);
            const counts = summarizeGateCounts(pageMap);
            const actionablePages = counts.eligible + counts.needs_layout;
            const totalBatches = Math.max(
              1,
              typeof timings.total_batches === "number" &&
                timings.total_batches > 0
                ? timings.total_batches
                : actionablePages > 0
                  ? Math.ceil(actionablePages / 3)
                  : 1
            );
            const rawBatchIndex =
              typeof timings.batch_index === "number" && timings.batch_index >= 0
                ? timings.batch_index
                : 0;
            const completedBatches =
              job.status === "completed"
                ? totalBatches
                : Math.min(totalBatches, rawBatchIndex);
            const elapsedSeconds = elapsedSecondsByJobId[job.id] ?? 0;
            const elapsedFormatted = formatMmSs(elapsedSeconds);
            const nonTerminal = isNonTerminalStatus(job.status);
            const activeStepIdx = resolveStageIndex(job.current_stage);
            const isPageMapOpen = Boolean(expandedPageMapIds[job.id]);
            const busyKind = busyActionByJobId[job.id];
            const fileName = job.file_name || "E-Paper PDF";
            const progressId = `${uid}-progress-${job.id}`;
            const pageMapId = `${uid}-pagemap-${job.id}`;

            const statusSummary =
              job.status === "completed"
                ? `Stage A Gate complete (${completedBatches}/${totalBatches} batches · ${pageMap.length} pages)`
                : job.status === "running"
                  ? `Stage A Gate running — batch ${completedBatches} of ${totalBatches}`
                  : job.status === "paused"
                    ? `Paused at batch ${completedBatches} of ${totalBatches}`
                    : job.status === "queued"
                      ? `Queued (${pageMap.length} pages gated)`
                      : job.status === "cancelled"
                        ? `Cancelled at batch ${completedBatches} of ${totalBatches}`
                        : `Failed at batch ${completedBatches} of ${totalBatches}`;

            return (
              <article
                key={job.id}
                className="space-y-2.5 rounded-lg border border-[#e5dfd5] bg-white p-3"
              >
                {/* Top Row: Filename, Status Badge, Timer, Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${JOB_STATUS_STYLE[job.status]}`}
                    >
                      {job.status === "running" && (
                        <Loader2
                          className="h-3 w-3 animate-spin"
                          aria-hidden="true"
                        />
                      )}
                      {job.status}
                    </span>
                    <span
                      title={fileName}
                      className="max-w-[260px] truncate text-xs font-semibold text-[#1c1917] sm:max-w-sm"
                    >
                      {fileName}
                    </span>
                    <span
                      aria-label={`Elapsed time ${elapsedFormatted}`}
                      aria-live="off"
                      className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#57534e]"
                    >
                      <Clock className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                      {elapsedFormatted}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {nonTerminal && (
                      <>
                        <button
                          type="button"
                          disabled={busyKind === "resume" || busyKind === "cancel"}
                          onClick={() => runAction(job.id, "resume", onResumeJob)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#9a3412]/40 bg-[#fff7ed] px-2.5 py-1 text-[11px] font-semibold text-[#9a3412] hover:bg-[#ffedd5] disabled:opacity-50"
                        >
                          <Play className="h-3 w-3" aria-hidden="true" />
                          Resume
                        </button>
                        {onPauseJob && job.status === "running" && (
                          <button
                            type="button"
                            disabled={Boolean(busyKind)}
                            onClick={() => runAction(job.id, "pause", onPauseJob)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1 text-[11px] font-medium text-[#57534e] hover:bg-[#faf8f5] disabled:opacity-50"
                          >
                            <Pause className="h-3 w-3" aria-hidden="true" />
                            Pause
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyKind === "cancel"}
                          onClick={() => runAction(job.id, "cancel", onCancelJob)}
                          className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                        >
                          <XCircle className="h-3 w-3" aria-hidden="true" />
                          Cancel
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Native <progress> bar + live polite status */}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <label
                      htmlFor={progressId}
                      className="font-medium text-[#57534e]"
                    >
                      Batch progress
                    </label>
                    <span
                      role="status"
                      aria-live="polite"
                      className="font-medium text-[#57534e]"
                    >
                      {statusSummary}
                    </span>
                  </div>
                  <progress
                    id={progressId}
                    value={completedBatches}
                    max={totalBatches}
                    aria-label={`Progress for ${fileName}: ${completedBatches} of ${totalBatches} batches`}
                    className={`block h-2 w-full appearance-none overflow-hidden rounded-full bg-[#ede8df] [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-[#ede8df] [&::-webkit-progress-value]:rounded-full [&::-moz-progress-bar]:rounded-full ${
                      job.status === "completed"
                        ? "accent-[#0f766e] [&::-moz-progress-bar]:bg-[#0f766e] [&::-webkit-progress-value]:bg-[#0f766e]"
                        : "accent-[#9a3412] [&::-moz-progress-bar]:bg-[#9a3412] [&::-webkit-progress-value]:bg-[#9a3412]"
                    }`}
                  />
                </div>

                {/* 5-step indicator + Stage A summary chips + Page Map toggle */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <ol
                      aria-label="Pipeline stages"
                      className="flex flex-wrap items-center gap-1 text-[10px]"
                    >
                      {PIPELINE_STEPS.map((step, idx) => {
                        const isDone =
                          job.status === "completed" && idx <= activeStepIdx;
                        const isCurrent =
                          job.status !== "completed" && idx === activeStepIdx;
                        return (
                          <li key={step.id} className="inline-flex items-center gap-1">
                            {idx > 0 && (
                              <span aria-hidden="true" className="text-[#a8a29e]">
                                →
                              </span>
                            )}
                            <span
                              className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium ${
                                isDone
                                  ? "border border-teal-300 bg-teal-50 text-[#0f766e]"
                                  : isCurrent
                                    ? "border border-[#9a3412] bg-[#fff7ed] font-semibold text-[#9a3412]"
                                    : "border border-[#e5dfd5] bg-[#faf8f5] text-[#a8a29e]"
                              }`}
                            >
                              {isDone && (
                                <Check className="h-2.5 w-2.5" aria-hidden="true" />
                              )}
                              {step.label}
                            </span>
                          </li>
                        );
                      })}
                    </ol>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 text-[10px]">
                    {(
                      [
                        "eligible",
                        "needs_layout",
                        "skipped_ad",
                        "skipped_promo",
                        "skipped_section",
                      ] as const
                    ).map((key) => {
                      const count = counts[key];
                      return (
                        <span
                          key={key}
                          className={`rounded-full border px-2 py-0.5 font-medium ${
                            count > 0
                              ? GATE_STATUS_STYLE[key]
                              : "border-[#e5dfd5] bg-[#faf8f5] text-[#a8a29e]"
                          }`}
                        >
                          {key}: {count}
                        </span>
                      );
                    })}

                    <button
                      type="button"
                      aria-expanded={isPageMapOpen}
                      aria-controls={pageMapId}
                      onClick={() => togglePageMap(job.id)}
                      className="ml-1 inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-semibold text-[#1c1917] hover:bg-[#f3efe9]"
                    >
                      {isPageMapOpen ? (
                        <ChevronUp className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3 w-3" aria-hidden="true" />
                      )}
                      Page Map ({pageMap.length})
                    </button>
                  </div>
                </div>

                {job.error_message && (
                  <p
                    role="alert"
                    className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800"
                  >
                    {job.error_message}
                  </p>
                )}

                {/* Expandable Page Map Preview */}
                {isPageMapOpen && (
                  <div
                    id={pageMapId}
                    className="max-h-64 overflow-auto rounded-lg border border-[#e5dfd5] bg-[#faf8f5]"
                  >
                    {pageMap.length === 0 ? (
                      <p className="p-3 text-xs text-[#57534e]">
                        No extracted pages available yet.
                      </p>
                    ) : (
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead className="sticky top-0 bg-[#f3efe9] text-[10px] font-semibold uppercase tracking-wider text-[#57534e]">
                          <tr>
                            <th scope="col" className="px-2.5 py-1.5">
                              pdf_page
                            </th>
                            <th scope="col" className="px-2.5 py-1.5">
                              printed_page
                            </th>
                            <th scope="col" className="px-2.5 py-1.5">
                              section_header
                            </th>
                            <th scope="col" className="px-2.5 py-1.5">
                              gate_status
                            </th>
                            <th scope="col" className="px-2.5 py-1.5 text-right">
                              word_count
                            </th>
                            <th scope="col" className="px-2.5 py-1.5">
                              needs_review
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#e5dfd5] bg-white">
                          {pageMap.map((entry) => (
                            <tr
                              key={entry.pdf_page}
                              title={entry.gate_reason}
                              className="hover:bg-[#faf8f5]"
                            >
                              <td className="px-2.5 py-1.5 font-mono font-semibold text-[#1c1917]">
                                {entry.pdf_page}
                              </td>
                              <td className="px-2.5 py-1.5 font-mono text-[#1c1917]">
                                {entry.printed_page !== null &&
                                entry.printed_page !== undefined
                                  ? String(entry.printed_page)
                                  : "—"}
                                {entry.printed_label &&
                                entry.printed_label !==
                                  String(entry.printed_page ?? "") && (
                                  <span className="ml-1 text-[10px] text-[#78716c]">
                                    ({entry.printed_label})
                                  </span>
                                )}
                              </td>
                              <td className="px-2.5 py-1.5 text-[#57534e]">
                                {entry.section_header || "—"}
                              </td>
                              <td className="px-2.5 py-1.5">
                                <span
                                  className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-medium ${GATE_STATUS_STYLE[entry.gate_status]}`}
                                >
                                  {entry.gate_status}
                                </span>
                              </td>
                              <td className="px-2.5 py-1.5 text-right font-mono text-[#1c1917]">
                                {entry.word_count}
                              </td>
                              <td className="px-2.5 py-1.5">
                                {entry.needs_review ? (
                                  <span className="inline-block rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-800">
                                    needs_review
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-[#78716c]">
                                    false
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
