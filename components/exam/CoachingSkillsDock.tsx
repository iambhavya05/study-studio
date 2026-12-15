"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BookOpenCheck,
  CheckCircle2,
  Clock,
  Compass,
  Cpu,
  FileText,
  Gauge,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Target,
  Zap,
} from "lucide-react";
import { MarkdownView } from "@/components/MarkdownView";
import { ModalDialog } from "@/components/ModalDialog";
import {
  COACHING_SKILL_META,
  COACHING_SKILL_SLUGS,
  type CoachingSkillActionItem,
  type CoachingSkillManifest,
  type CoachingSkillOutput,
  type CoachingSkillRunRecord,
  type CoachingSkillSlug,
} from "@/types/study-studio-v6-7";

export interface CoachingSkillsDockProps {
  trackId: string;
  refreshNonce?: number;
}

const SKILL_ICONS: Record<CoachingSkillSlug, ReactNode> = {
  "cutoff-navigator": <Target className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />,
  "dynamic-pivot-coach": (
    <SlidersHorizontal className="h-4 w-4 text-[#0f766e]" aria-hidden="true" />
  ),
  "paper-craft-strategist": (
    <Gauge className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
  ),
  "growing-syllabus-curator": (
    <BookOpenCheck className="h-4 w-4 text-[#0f766e]" aria-hidden="true" />
  ),
  "spaced-revision-architect": (
    <Clock className="h-4 w-4 text-[#0f766e]" aria-hidden="true" />
  ),
  "error-autopsy-mentor": (
    <ShieldAlert className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
  ),
};

const PRIORITY_STYLES: Record<CoachingSkillActionItem["priority"], string> = {
  high: "border-orange-300 bg-[#fff7ed] text-[#9a3412]",
  medium: "border-teal-200 bg-teal-50 text-[#0f766e]",
  low: "border-[#d6cfc4] bg-[#faf8f5] text-[#57534e]",
};

function formatRunTimestamp(iso?: string | null): string {
  if (!iso) return "Not run yet";
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatMetricLabel(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatMetricValue(val: string | number | boolean | null): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  return String(val);
}

function parseOutputSafely(
  run?: CoachingSkillRunRecord | null
): CoachingSkillOutput | null {
  if (!run) return null;
  if (run.output && typeof run.output === "object") {
    return run.output;
  }
  if (!run.output_json) return null;
  try {
    return JSON.parse(run.output_json) as CoachingSkillOutput;
  } catch {
    return null;
  }
}

export function CoachingSkillsDock({
  trackId,
  refreshNonce = 0,
}: CoachingSkillsDockProps) {
  const [manifests, setManifests] = useState<CoachingSkillManifest[]>([]);
  const [latestBySlug, setLatestBySlug] = useState<
    Partial<Record<CoachingSkillSlug, CoachingSkillRunRecord>>
  >({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [executionMode, setExecutionMode] = useState<"offline" | "ai">("offline");
  const [runningSlug, setRunningSlug] = useState<CoachingSkillSlug | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<CoachingSkillSlug | null>(null);
  const [modalMode, setModalMode] = useState<"output" | "playbook" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    void fetch(
      `/api/tracks/${encodeURIComponent(trackId)}/skills/cutoff-navigator/run?scope=all`,
      { signal: controller.signal }
    )
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            payload?.error || `Failed to load coaching skills (${res.status})`
          );
        }
        return (await res.json()) as {
          manifests?: CoachingSkillManifest[];
          latestBySlug?: Partial<Record<CoachingSkillSlug, CoachingSkillRunRecord>>;
        };
      })
      .then((data) => {
        if (!active) return;
        setManifests(Array.isArray(data.manifests) ? data.manifests : []);
        setLatestBySlug(data.latestBySlug ?? {});
        setLoadError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : "Could not load modular coaching skills."
        );
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [trackId, refreshNonce]);

  const manifestBySlug = useMemo(() => {
    const map: Partial<Record<CoachingSkillSlug, CoachingSkillManifest>> = {};
    for (const m of manifests) {
      map[m.slug] = m;
    }
    return map;
  }, [manifests]);

  const handleRefresh = useCallback(async () => {
    setLoadError(null);
    setLoading(true);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/skills/cutoff-navigator/run?scope=all`
      );
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          payload?.error || `Failed to refresh coaching skills (${res.status})`
        );
      }
      const data = (await res.json()) as {
        manifests?: CoachingSkillManifest[];
        latestBySlug?: Partial<Record<CoachingSkillSlug, CoachingSkillRunRecord>>;
      };
      setManifests(Array.isArray(data.manifests) ? data.manifests : []);
      setLatestBySlug(data.latestBySlug ?? {});
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Could not refresh coaching skills."
      );
    } finally {
      setLoading(false);
    }
  }, [trackId]);

  const handleRunSkill = useCallback(
    async (slug: CoachingSkillSlug) => {
      setRunningSlug(slug);
      setRunError(null);
      try {
        const res = await fetch(
          `/api/tracks/${encodeURIComponent(trackId)}/skills/${encodeURIComponent(slug)}/run`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              triggerEvent: "manual_dock",
              useAi: executionMode === "ai",
            }),
          }
        );
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            payload?.error || `Failed to run skill (${res.status})`
          );
        }
        const data = (await res.json()) as {
          run: CoachingSkillRunRecord;
          output: CoachingSkillOutput;
        };
        const hydratedRun: CoachingSkillRunRecord = {
          ...data.run,
          output: data.output ?? data.run.output,
        };
        setLatestBySlug((prev) => ({
          ...prev,
          [slug]: hydratedRun,
        }));
        setSelectedSlug(slug);
        setModalMode("output");
      } catch (err) {
        setRunError(
          err instanceof Error ? err.message : "Skill execution failed."
        );
      } finally {
        setRunningSlug(null);
      }
    },
    [executionMode, trackId]
  );

  const inspectedSlug = selectedSlug;
  const inspectedRun = inspectedSlug ? latestBySlug[inspectedSlug] ?? null : null;
  const inspectedOutput = parseOutputSafely(inspectedRun);
  const inspectedManifest = inspectedSlug
    ? manifestBySlug[inspectedSlug] ?? null
    : null;

  const activeInlineSlug = useMemo(() => {
    if (selectedSlug && latestBySlug[selectedSlug]) return selectedSlug;
    return COACHING_SKILL_SLUGS.find((s) => Boolean(latestBySlug[s])) ?? null;
  }, [latestBySlug, selectedSlug]);
  const activeInlineOutput = activeInlineSlug
    ? parseOutputSafely(latestBySlug[activeInlineSlug])
    : null;

  return (
    <section
      aria-label="Modular Coaching Skills Dock"
      className="rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] p-4 sm:p-5 text-[#1c1917]"
    >
      {/* Header */}
      <div className="flex flex-col gap-2.5 border-b border-[#e5dfd5] pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-[#9a3412]/25 bg-[#fff7ed] px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[#9a3412]">
              <Compass className="h-3 w-3" aria-hidden="true" />
              Mentor Skills
            </span>
            <span className="text-xs text-[#57534e]">
              6 modular playbooks · Offline telemetry + optional AI
            </span>
          </div>
          <h2 className="mt-1 font-serif text-lg font-semibold tracking-tight text-[#1c1917]">
            Coaching Skills Dock
          </h2>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Skill execution mode"
            className="inline-flex rounded-lg border border-[#e5dfd5] bg-white p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={executionMode === "offline"}
              onClick={() => setExecutionMode("offline")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                executionMode === "offline"
                  ? "bg-[#1c1917] text-white"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <Cpu className="h-3 w-3" aria-hidden="true" />
              Offline
            </button>
            <button
              type="button"
              aria-pressed={executionMode === "ai"}
              onClick={() => setExecutionMode("ai")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                executionMode === "ai"
                  ? "bg-[#0f766e] text-white"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              AI Enriched
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:border-[#d6cfc4] hover:bg-[#f3efe9] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
        >
          {loadError}
        </div>
      )}

      {runError && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
        >
          {runError}
        </div>
      )}

      {/* 6-Card Skill Grid (2-column × 3-row compact layout) */}
      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        {COACHING_SKILL_SLUGS.map((slug) => {
          const meta = COACHING_SKILL_META[slug];
          const manifest = manifestBySlug[slug];
          const run = latestBySlug[slug];
          const output = parseOutputSafely(run);
          const tier = manifest?.model_tier ?? meta.modelTier;
          const isRunning = runningSlug === slug;
          const isSelected = activeInlineSlug === slug;
          const skillTitle = manifest?.name ?? meta.name;

          return (
            <article
              key={slug}
              className={`flex flex-col justify-between gap-1.5 rounded-xl border bg-white px-3 py-2.5 transition-colors ${
                isSelected
                  ? "border-[#9a3412]/50 ring-1 ring-[#9a3412]/15"
                  : "border-[#e5dfd5] hover:border-[#d6cfc4]"
              }`}
            >
              {/* Top Row: Icon + Skill Name + Fast/Reasoning tier badge + compact Run button */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#e5dfd5] bg-[#faf8f5]">
                    {SKILL_ICONS[slug]}
                  </span>
                  <h3
                    className="truncate text-[13px] font-semibold text-[#1c1917]"
                    title={`${skillTitle} · ${meta.shortTitle}`}
                  >
                    {skillTitle}
                  </h3>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
                      tier === "reasoning"
                        ? "border-orange-200 bg-[#fff7ed] text-[#9a3412]"
                        : "border-teal-200 bg-teal-50 text-[#0f766e]"
                    }`}
                  >
                    {tier === "reasoning" ? (
                      <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <Zap className="h-2.5 w-2.5" aria-hidden="true" />
                    )}
                    {tier === "reasoning" ? "Reasoning" : "Fast"}
                  </span>

                  <button
                    type="button"
                    onClick={() => void handleRunSkill(slug)}
                    disabled={runningSlug !== null}
                    aria-label={`Run Skill: ${skillTitle} (${executionMode === "ai" ? "AI" : "Offline"})`}
                    title={`Run Skill (${executionMode === "ai" ? "AI Enriched" : "Offline"})`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#9a3412] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-50"
                  >
                    {isRunning ? (
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <Play className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>
                      {isRunning ? "Running..." : "Run"}
                      {!isRunning && (
                        <span className="sr-only">
                          {" "}
                          Skill ({executionMode === "ai" ? "AI" : "Offline"})
                        </span>
                      )}
                    </span>
                  </button>
                </div>
              </div>

              {/* Middle Row: Crisp 1–2 line summary or latest headline */}
              <p
                className={`line-clamp-2 min-h-[2rem] text-xs leading-4 ${
                  output ? "font-medium text-[#1c1917]" : "text-[#57534e]"
                }`}
                title={output ? output.headline : meta.roleSummary}
              >
                {output ? output.headline : meta.roleSummary}
              </p>

              {/* Footer Row: Last-run timestamp + compact View Output / Playbook triggers */}
              <div className="flex items-center justify-between gap-2 border-t border-[#f0ebe3] pt-1.5 text-[11px]">
                <div className="flex min-w-0 items-center gap-1.5 text-[#57534e]">
                  {output && (
                    <span className="shrink-0 rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 text-[10px] font-medium text-[#57534e]">
                      {output.mode === "ai_enriched" ? "AI" : "Offline"}
                    </span>
                  )}
                  <span className="truncate">
                    {formatRunTimestamp(run?.created_at)}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {output && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSlug(slug);
                        setModalMode("output");
                      }}
                      aria-label={`View Output for ${skillTitle}`}
                      title="Inspect full skill output"
                      className="inline-flex items-center gap-1 rounded-md border border-[#0f766e]/30 bg-teal-50/70 px-2 py-0.5 text-[11px] font-semibold text-[#0f766e] transition-colors hover:bg-teal-100/70"
                    >
                      View Output
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSlug(slug);
                      setModalMode("playbook");
                    }}
                    title="Preview skill playbook markdown"
                    aria-label={`Preview ${skillTitle} playbook`}
                    className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-medium text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
                  >
                    <FileText className="h-3 w-3" aria-hidden="true" />
                    Playbook
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {/* Compact Active Brief Strip */}
      {activeInlineSlug && activeInlineOutput && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-white px-3.5 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#0f766e]">
              Active Brief · {activeInlineOutput.skillName}
            </span>
            <p
              className="truncate text-xs font-medium text-[#1c1917]"
              title={activeInlineOutput.headline}
            >
              {activeInlineOutput.headline}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setSelectedSlug(activeInlineSlug);
                setModalMode("playbook");
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              <FileText className="h-3 w-3" aria-hidden="true" />
              Playbook
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedSlug(activeInlineSlug);
                setModalMode("output");
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#1c1917] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#292524]"
            >
              Open Full Analysis
            </button>
          </div>
        </div>
      )}

      {/* Inspectable Output / Playbook Modal */}
      <ModalDialog
        open={modalMode !== null && inspectedSlug !== null}
        onClose={() => setModalMode(null)}
        title={
          modalMode === "playbook"
            ? `${inspectedManifest?.name ?? (inspectedSlug ? COACHING_SKILL_META[inspectedSlug].name : "Skill")} — Playbook`
            : inspectedOutput?.skillName ??
              (inspectedSlug ? COACHING_SKILL_META[inspectedSlug].name : "Coaching Skill Output")
        }
        subtitle={
          modalMode === "playbook"
            ? inspectedManifest?.filePath ?? `lib/agents/skills/${inspectedSlug}.md`
            : inspectedOutput
              ? `${inspectedOutput.mode === "ai_enriched" ? `AI Enriched (${inspectedOutput.modelUsed})` : "Deterministic Offline"} · ${formatRunTimestamp(inspectedOutput.generatedAt)}`
              : undefined
        }
        maxWidthClass="max-w-3xl"
      >
        {inspectedSlug && (
          <div className="space-y-4 text-[#1c1917]">
            {/* Modal Mode Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] pb-3">
              <div className="inline-flex rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5 text-xs">
                <button
                  type="button"
                  disabled={!inspectedOutput}
                  onClick={() => setModalMode("output")}
                  className={`rounded-md px-3 py-1 font-medium transition-colors disabled:opacity-40 ${
                    modalMode === "output"
                      ? "bg-[#1c1917] text-white"
                      : "text-[#57534e] hover:text-[#1c1917]"
                  }`}
                >
                  Run Output
                </button>
                <button
                  type="button"
                  onClick={() => setModalMode("playbook")}
                  className={`rounded-md px-3 py-1 font-medium transition-colors ${
                    modalMode === "playbook"
                      ? "bg-[#0f766e] text-white"
                      : "text-[#57534e] hover:text-[#1c1917]"
                  }`}
                >
                  Skill Playbook (.md)
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleRunSkill(inspectedSlug)}
                disabled={runningSlug !== null}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-50"
              >
                {runningSlug === inspectedSlug ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Re-run ({executionMode === "ai" ? "AI" : "Offline"})
              </button>
            </div>

            {modalMode === "output" && inspectedOutput && (
              <div className="space-y-4">
                <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
                  <h3 className="font-serif text-base font-semibold text-[#1c1917]">
                    {inspectedOutput.headline}
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#57534e]">
                    {inspectedOutput.summary}
                  </p>
                </div>

                {/* Metrics Snapshot */}
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    Metrics Snapshot
                  </h4>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {Object.entries(inspectedOutput.metricsSnapshot).map(
                      ([key, val]) => (
                        <div
                          key={key}
                          className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-2"
                        >
                          <div className="text-[10px] font-medium text-[#57534e]">
                            {formatMetricLabel(key)}
                          </div>
                          <div className="mt-0.5 text-sm font-semibold text-[#1c1917]">
                            {formatMetricValue(val)}
                          </div>
                        </div>
                      )
                    )}
                  </div>
                </div>

                {/* Recommendations */}
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    Actionable Recommendations
                  </h4>
                  <div className="mt-2 space-y-2.5">
                    {inspectedOutput.recommendations.map((rec, idx) => (
                      <div
                        key={`${rec.title}-${idx}`}
                        className="rounded-xl border border-[#e5dfd5] bg-white p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[#1c1917]">
                            {rec.title}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${PRIORITY_STYLES[rec.priority]}`}
                            >
                              {rec.priority}
                            </span>
                            {typeof rec.estimatedMinutes === "number" && (
                              <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                                {rec.estimatedMinutes}m
                              </span>
                            )}
                            {typeof rec.expectedMarksGain === "number" &&
                              rec.expectedMarksGain > 0 && (
                                <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-[#0f766e]">
                                  +{rec.expectedMarksGain} marks
                                </span>
                              )}
                          </div>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-[#57534e]">
                          {rec.rationale}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Next Steps */}
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                    Next Steps
                  </h4>
                  <ul className="mt-2 space-y-1.5">
                    {inspectedOutput.nextSteps.map((step, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-xs text-[#1c1917]"
                      >
                        <CheckCircle2
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0f766e]"
                          aria-hidden="true"
                        />
                        <span>{step}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            {modalMode === "playbook" && (
              <div className="space-y-4">
                {inspectedManifest ? (
                  <>
                    <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#1c1917]">
                          slug: {inspectedManifest.slug}
                        </span>
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                            inspectedManifest.model_tier === "reasoning"
                              ? "border-orange-200 bg-[#fff7ed] text-[#9a3412]"
                              : "border-teal-200 bg-teal-50 text-[#0f766e]"
                          }`}
                        >
                          model_tier: {inspectedManifest.model_tier}
                        </span>
                      </div>
                      <p className="text-[#57534e]">
                        <strong className="text-[#1c1917]">
                          Trigger Boundary:
                        </strong>{" "}
                        {inspectedManifest.trigger_boundary}
                      </p>
                    </div>

                    <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
                      <MarkdownView
                        content={inspectedManifest.bodyMarkdown}
                        variant="companion"
                      />
                    </div>
                  </>
                ) : (
                  <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-xs text-[#57534e]">
                    Playbook metadata is still loading. Click Refresh if needed.
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </ModalDialog>
    </section>
  );
}
