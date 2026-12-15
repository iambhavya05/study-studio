"use client";

import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCheck2,
  FileText,
  Globe,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Unlock,
} from "lucide-react";
import type {
  ExamScoutBundle,
  ScoutExtractionDiagnostic,
  ScoutedPaperLink,
} from "@/types/study-studio-v6-5";

export interface ScoutPreviewCardProps {
  bundle: ExamScoutBundle | null;
  loading?: boolean;
  error?: string | null;
  onRefreshLive?: () => void;
  onApplyAll: (bundle: ExamScoutBundle) => void;
}

const PORTAL_STATUS_META: Record<
  ExamScoutBundle["portalStatus"],
  { label: string; badgeClass: string }
> = {
  ok: {
    label: "Live Official Verified",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  grounded: {
    label: "2-Pass Grounded",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  cached: {
    label: "Cached Official Bundle",
    badgeClass: "border-[#d6cfc4] bg-white text-[#57534e]",
  },
  offline_brochure_only: {
    label: "Brochure / Catalog Baseline",
    badgeClass: "border-amber-200 bg-amber-50 text-[#9a3412]",
  },
  portal_unreachable: {
    label: "Portal Unreachable (Safe Fallback)",
    badgeClass: "border-orange-200 bg-[#fff7ed] text-[#9a3412]",
  },
};

const PAPER_KIND_LABELS: Record<ScoutedPaperLink["kind"], string> = {
  notification: "Official Notification",
  brochure: "Information Brochure",
  syllabus: "Syllabus PDF",
  past_paper: "Past Paper",
  sample_paper: "Sample Paper",
  official_portal: "Official Portal",
};

const ACCESS_STATUS_META: Record<
  ScoutedPaperLink["accessStatus"],
  { label: string; className: string; isLocked: boolean }
> = {
  public: {
    label: "public",
    className: "border-teal-200 bg-teal-50 text-[#0f766e]",
    isLocked: false,
  },
  login_required: {
    label: "login_required",
    className: "border-amber-200 bg-amber-50 text-[#9a3412]",
    isLocked: true,
  },
  unverified: {
    label: "unverified",
    className: "border-[#d6cfc4] bg-white text-[#57534e]",
    isLocked: false,
  },
};

function toSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatDisplayDate(iso: string | null | undefined): string {
  if (!iso) return "TBD";
  const trimmed = iso.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return trimmed;
  const [, y, m, d] = match;
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (!Number.isFinite(dt.getTime())) return trimmed;
  const formatted = dt.toLocaleDateString("en-US", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${formatted} (${y}-${m}-${d})`;
}

function formatScoutedTimestamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function formatUrlHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const DIAGNOSTIC_KIND_LABELS: Record<
  ScoutExtractionDiagnostic["kind"],
  string
> = {
  pdf: "PDF",
  html: "HTML",
  text: "TEXT",
  brochure: "Brochure",
};

function formatDiagnosticSource(url: string): string {
  const trimmed = url.trim();
  if (!trimmed || trimmed === "brochure" || trimmed.startsWith("brochure://")) {
    return "Brochure";
  }
  if (trimmed === "text" || trimmed.startsWith("text://")) {
    return "Pasted text";
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, "");
    const tail = parsed.pathname.split("/").filter(Boolean).pop();
    if (tail && /\.pdf$/i.test(tail)) {
      return `${host}/${tail}`;
    }
    return host;
  } catch {
    return trimmed;
  }
}

function formatDiagnosticSummary(diag: ScoutExtractionDiagnostic): string {
  const kindLabel =
    DIAGNOSTIC_KIND_LABELS[diag.kind] ?? diag.kind.toUpperCase();
  const charsLabel = `${diag.charCount.toLocaleString("en-US")} chars`;
  const parts = [kindLabel, charsLabel];
  if (diag.ocrUsed) {
    parts.push(diag.ocrModel ? `Gemini OCR (${diag.ocrModel})` : "Gemini OCR");
  }
  return parts.join(" · ");
}

export function ScoutPreviewCard({
  bundle,
  loading = false,
  error = null,
  onRefreshLive,
  onApplyAll,
}: ScoutPreviewCardProps) {
  if (loading && !bundle) {
    return (
      <section
        aria-label="Official Exam Scout Preview"
        className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917]"
      >
        <div className="flex items-center gap-3">
          <Loader2
            className="h-4 w-4 animate-spin text-[#9a3412]"
            aria-hidden="true"
          />
          <div>
            <p className="text-sm font-semibold text-[#1c1917]">
              Scouting Official Exam Portal &amp; Notification PDFs…
            </p>
            <p className="text-xs text-[#57534e]">
              Extracting target exam dates, application deadlines, marking rules, and past papers.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (!bundle && !error) {
    return (
      <section
        aria-label="Official Exam Scout Preview"
        className="rounded-xl border border-dashed border-[#d6cfc4] bg-[#faf8f5] p-4 text-[#1c1917]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              Official Exam Scout
            </div>
            <p className="text-xs text-[#57534e]">
              Select an exam or enter an official portal URL to scout upcoming dates, brochures, marking schemes, and past papers.
            </p>
          </div>
          {onRefreshLive && (
            <button
              type="button"
              onClick={onRefreshLive}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412]/30 bg-white px-3 py-1.5 text-xs font-semibold text-[#9a3412] transition-colors hover:bg-[#fff7ed] disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh Live
            </button>
          )}
        </div>
      </section>
    );
  }

  if (!bundle && error) {
    return (
      <section
        aria-label="Official Exam Scout Preview"
        className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 text-[#1c1917]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#9a3412]"
              aria-hidden="true"
            />
            <div>
              <p className="text-sm font-semibold text-[#9a3412]">
                Live Scout Could Not Complete
              </p>
              <p className="mt-0.5 text-xs text-rose-900">{error}</p>
            </div>
          </div>
          {onRefreshLive && (
            <button
              type="button"
              onClick={onRefreshLive}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412] bg-white px-3 py-1.5 text-xs font-semibold text-[#9a3412] transition-colors hover:bg-[#fff7ed] disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh Live
            </button>
          )}
        </div>
      </section>
    );
  }

  // `bundle` is guaranteed non-null here
  const activeBundle = bundle!;
  const statusMeta =
    PORTAL_STATUS_META[activeBundle.portalStatus] ?? PORTAL_STATUS_META.ok;

  const notificationAndBrochureLinks = activeBundle.paperLinks.filter(
    (link) =>
      link.kind === "notification" ||
      link.kind === "brochure" ||
      link.kind === "syllabus" ||
      link.kind === "official_portal"
  );

  const pastAndSamplePaperLinks = activeBundle.paperLinks.filter(
    (link) => link.kind === "past_paper" || link.kind === "sample_paper"
  );

  const safeOfficialUrls = activeBundle.officialUrls
    .map((u) => toSafeHttpUrl(u))
    .filter((u): u is string => Boolean(u));

  const safeGroundingSources = activeBundle.groundingSources
    .map((src) => ({
      title: src.title || formatUrlHost(src.url),
      url: toSafeHttpUrl(src.url),
    }))
    .filter((src): src is { title: string; url: string } => Boolean(src.url));

  const extractionDiagnostics = activeBundle.extractionDiagnostics ?? [];

  return (
    <section
      aria-label="Official Exam Scout Preview"
      className="space-y-4 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917] shadow-xs"
    >
      {/* Header + Actions */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Scouted Official Bundle
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusMeta.badgeClass}`}
            >
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
              {statusMeta.label}
            </span>
            {activeBundle.fromCache && (
              <span className="rounded-full border border-[#d6cfc4] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                Cached ({formatScoutedTimestamp(activeBundle.scoutedAt)})
              </span>
            )}
          </div>
          <h3 className="font-serif text-base font-semibold text-[#1c1917]">
            {activeBundle.examName}
          </h3>
          {(activeBundle.conductingBody || activeBundle.examCycleSummary) && (
            <p className="text-xs text-[#57534e]">
              {[activeBundle.conductingBody, activeBundle.examCycleSummary]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRefreshLive && (
            <button
              type="button"
              onClick={onRefreshLive}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cfc4] bg-white px-3 py-1.5 text-xs font-semibold text-[#1c1917] transition-colors hover:border-[#9a3412]/50 hover:text-[#9a3412] disabled:opacity-50"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Refresh Live
            </button>
          )}
          <button
            type="button"
            onClick={() => onApplyAll(activeBundle)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#0f766e] bg-[#0f766e] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#115e59]"
          >
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Apply All to Wizard
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-[#9a3412]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {extractionDiagnostics.length > 0 && (
        <div
          aria-label="Extraction and OCR diagnostics"
          className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-2"
        >
          <p className="text-[10px] font-semibold uppercase tracking-wide text-[#57534e]">
            Source Extraction &amp; OCR Diagnostics
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {extractionDiagnostics.map((diag, idx) => {
              const hasIssue = Boolean(diag.warning) || diag.charCount === 0;
              const pillClass = hasIssue
                ? "border-amber-200 bg-amber-50 text-[#9a3412]"
                : diag.ocrUsed
                  ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                  : "border-[#d6cfc4] bg-[#faf8f5] text-[#57534e]";
              const sourceLabel = formatDiagnosticSource(diag.url);
              const summaryText = formatDiagnosticSummary(diag);

              return (
                <div
                  key={`${diag.url}-${diag.kind}-${idx}`}
                  title={diag.warning ? `${diag.url} — ${diag.warning}` : diag.url}
                  className={`inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${pillClass}`}
                >
                  {hasIssue ? (
                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                  ) : diag.ocrUsed ? (
                    <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                  ) : (
                    <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate font-semibold">{sourceLabel}:</span>
                  <span className="font-mono text-[10px]">{summaryText}</span>
                  {diag.warning && (
                    <span className="truncate text-[10px] font-normal opacity-90">
                      — {diag.warning}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Key Dates Grid */}
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <Calendar className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            Target Date
          </div>
          <p className="mt-1 font-mono text-xs font-semibold text-[#1c1917]">
            {formatDisplayDate(activeBundle.targetDate)}
          </p>
        </div>

        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <Clock className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Application Deadline
          </div>
          <p className="mt-1 font-mono text-xs font-semibold text-[#1c1917]">
            {formatDisplayDate(activeBundle.applicationDeadline)}
          </p>
        </div>
      </div>

      {activeBundle.dates.length > 0 && (
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            Detected Schedule Milestones
          </p>
          <ul className="mt-2 space-y-1.5">
            {activeBundle.dates.map((entry, idx) => {
              const safeSrc = toSafeHttpUrl(entry.sourceUrl);
              return (
                <li
                  key={`${entry.label}-${entry.date}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[#1c1917]">
                      {entry.label}
                    </span>
                    <span
                      className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
                        entry.verified
                          ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                          : "border-amber-200 bg-amber-50 text-[#9a3412]"
                      }`}
                    >
                      {entry.verified ? "Verified" : "Expected"}
                    </span>
                    {entry.isApplicationDeadline && (
                      <span className="rounded-full border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                        Deadline
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-[#57534e]">
                      {entry.date}
                    </span>
                    {safeSrc && (
                      <a
                        href={safeSrc}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#0f766e] hover:underline"
                      >
                        Source
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Official Notifications & Brochure PDFs */}
      {(notificationAndBrochureLinks.length > 0 || safeOfficialUrls.length > 0) && (
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <FileCheck2 className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            Verified Notification &amp; Brochure PDFs
          </div>
          <ul className="mt-2 space-y-1.5">
            {notificationAndBrochureLinks.map((link, idx) => {
              const safeHref = toSafeHttpUrl(link.url);
              const accessMeta = ACCESS_STATUS_META[link.accessStatus];
              return (
                <li
                  key={`${link.url}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#f0eae0] bg-[#faf8f5] px-2.5 py-1.5 text-xs"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="shrink-0 rounded border border-[#d6cfc4] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#57534e]">
                      {PAPER_KIND_LABELS[link.kind]}
                    </span>
                    {safeHref ? (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-w-0 items-center gap-1 truncate font-medium text-[#0f766e] hover:underline"
                      >
                        <span className="truncate">{link.title}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="truncate text-[#57534e]">{link.title}</span>
                    )}
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${accessMeta.className}`}
                  >
                    {accessMeta.isLocked ? (
                      <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <Unlock className="h-2.5 w-2.5" aria-hidden="true" />
                    )}
                    {accessMeta.label}
                  </span>
                </li>
              );
            })}

            {safeOfficialUrls.map((url) => (
              <li
                key={url}
                className="flex items-center justify-between gap-2 text-xs text-[#57534e]"
              >
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 truncate font-medium text-[#0f766e] hover:underline"
                >
                  <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{url}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Stages / Papers / Marking Rules Summary */}
      {activeBundle.stages.length > 0 && (
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <Layers className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Stages, Papers &amp; Marking Rules ({activeBundle.stages.length})
          </div>
          <div className="mt-2 space-y-2.5">
            {activeBundle.stages.map((stage, sIdx) => (
              <div
                key={`${stage.stageKey}-${sIdx}`}
                className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-[#1c1917]">
                      {stage.title}
                    </span>
                    <span className="rounded-full border border-[#d6cfc4] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                      {stage.stageKind}
                    </span>
                    <span className="rounded-full border border-[#d6cfc4] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                      {stage.timerMode.replace(/_/g, " ")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#57534e]">
                    {stage.durationMinutes !== null && (
                      <span>{stage.durationMinutes} min</span>
                    )}
                    {stage.stageDate && <span>{stage.stageDate}</span>}
                    {typeof stage.shortlistRatio === "number" && (
                      <span className="text-[#9a3412]">
                        Shortlist {(stage.shortlistRatio * 100).toFixed(0)}%
                      </span>
                    )}
                    {typeof stage.qualifyingMinPercent === "number" && (
                      <span className="text-[#0f766e]">
                        Qualifying ≥{stage.qualifyingMinPercent}%
                      </span>
                    )}
                  </div>
                </div>

                {stage.sections.length > 0 && (
                  <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                    {stage.sections.map((sec, secIdx) => (
                      <div
                        key={`${sec.sectionKey}-${secIdx}`}
                        className="rounded border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#1c1917]">
                            {sec.title}
                          </span>
                          {sec.isQualifyingOnly && (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                              Qualifying
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-[#57534e]">
                          {sec.questionCount !== null && (
                            <span>{sec.questionCount} Qs</span>
                          )}
                          {sec.marksWeight !== null && (
                            <span>{sec.marksWeight} Marks</span>
                          )}
                          <span className="text-[#0f766e]">
                            +{sec.correctMarks}
                          </span>
                          <span className="text-[#9a3412]">
                            -{sec.wrongPenalty} wrong
                          </span>
                          {sec.blankPenalty > 0 && (
                            <span className="text-rose-700">
                              -{sec.blankPenalty} blank
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Past & Sample Paper Links */}
      {pastAndSamplePaperLinks.length > 0 && (
        <div className="rounded-lg border border-[#e5dfd5] bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#57534e]">
            <FileText className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Past &amp; Sample Paper Links ({pastAndSamplePaperLinks.length})
          </div>
          <ul className="mt-2 space-y-1.5">
            {pastAndSamplePaperLinks.map((paper, idx) => {
              const safeHref = toSafeHttpUrl(paper.url);
              const accessMeta = ACCESS_STATUS_META[paper.accessStatus];
              return (
                <li
                  key={`${paper.url}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#f0eae0] bg-[#faf8f5] px-2.5 py-1.5 text-xs"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="shrink-0 rounded border border-[#d6cfc4] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#57534e]">
                      {PAPER_KIND_LABELS[paper.kind]}
                      {paper.year ? ` · ${paper.year}` : ""}
                    </span>
                    {safeHref ? (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-w-0 items-center gap-1 truncate font-medium text-[#0f766e] hover:underline"
                      >
                        <span className="truncate">{paper.title}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="truncate text-[#57534e]">
                        {paper.title}
                      </span>
                    )}
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${accessMeta.className}`}
                  >
                    {accessMeta.isLocked ? (
                      <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <Unlock className="h-2.5 w-2.5" aria-hidden="true" />
                    )}
                    {accessMeta.label}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Warnings, Notes & Grounding Sources */}
      {(activeBundle.warnings.length > 0 ||
        activeBundle.detectedNotes.length > 0 ||
        safeGroundingSources.length > 0) && (
        <div className="space-y-2 border-t border-[#e5dfd5] pt-2.5 text-xs text-[#57534e]">
          {activeBundle.warnings.map((w, idx) => (
            <div
              key={`warn-${idx}`}
              className="flex items-start gap-1.5 text-[#9a3412]"
            >
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
              <span>{w}</span>
            </div>
          ))}
          {activeBundle.detectedNotes.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[#57534e]">
              {activeBundle.detectedNotes.map((note, idx) => (
                <li key={`note-${idx}`}>{note}</li>
              ))}
            </ul>
          )}
          {safeGroundingSources.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-medium text-[#57534e]">
                Grounded citations:
              </span>
              {safeGroundingSources.map((src, idx) => (
                <a
                  key={`${src.url}-${idx}`}
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 rounded-full border border-[#d6cfc4] bg-white px-2 py-0.5 text-[10px] font-medium text-[#0f766e] hover:underline"
                >
                  {src.title}
                  <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
