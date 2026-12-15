"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Award,
  CalendarClock,
  CheckCircle2,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  TrendingUp,
} from "lucide-react";
import type {
  AttemptAggregationRule,
  AttemptWindow,
} from "@/types/study-studio-v6-6";

export interface AttemptWindowsManagerProps {
  trackId: string;
  stages?: Array<{ id: string; title: string }>;
  refreshNonce?: number;
  onUpdated?: () => void;
}

interface StageExemptionStatus {
  sectionId: string;
  sectionTitle: string;
  earnedPercent: number;
  earnedAt: string;
  attemptsRemaining: number | null;
}

interface StageAttemptSummary {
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

interface AttemptWindowsPayload {
  windows: AttemptWindow[];
  stageSummaries: StageAttemptSummary[];
}

const RULE_OPTIONS: Array<{
  value: AttemptAggregationRule;
  label: string;
  hint: string;
}> = [
  { value: "latest", label: "Latest", hint: "Uses most recent attempt" },
  { value: "best_of", label: "Best Of", hint: "Highest overall attempt" },
  {
    value: "superscore",
    label: "Superscore",
    hint: "Sum of best sectional scores",
  },
];

function formatScore(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return Number.isInteger(val) ? String(val) : val.toFixed(2);
}

export function AttemptWindowsManager({
  trackId,
  stages = [],
  refreshNonce,
  onUpdated,
}: AttemptWindowsManagerProps) {
  const requestKey = `${trackId}:${refreshNonce ?? 0}`;
  const [payload, setPayload] = useState<AttemptWindowsPayload | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Add Attempt Window inline form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newStageId, setNewStageId] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newExamDate, setNewExamDate] = useState("");
  const [newRegStart, setNewRegStart] = useState("");
  const [newRegEnd, setNewRegEnd] = useState("");
  const [newRule, setNewRule] = useState<AttemptAggregationRule>("latest");

  // Local exemption policy draft inputs keyed by stageId
  const [exemptionDrafts, setExemptionDrafts] = useState<
    Record<string, { minPercent: string; validAttempts: string }>
  >({});

  const loading = loadedKey !== requestKey;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    fetch(`/api/tracks/${encodeURIComponent(trackId)}/attempt-windows`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            errBody?.error || `Failed to load attempt windows (${res.status})`
          );
        }
        return (await res.json()) as AttemptWindowsPayload;
      })
      .then((data) => {
        if (!active) return;
        setPayload(data);
        setErrorMsg(null);
        setLoadedKey(requestKey);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Could not load attempt windows."
        );
        setLoadedKey(requestKey);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [trackId, requestKey]);

  const stageChoices = useMemo(() => {
    if (payload && payload.stageSummaries.length > 0) {
      return payload.stageSummaries.map((s) => ({
        id: s.stageId,
        title: s.stageTitle,
      }));
    }
    return stages;
  }, [payload, stages]);

  const windowsByStage = useMemo(() => {
    const map = new Map<string, AttemptWindow[]>();
    for (const win of payload?.windows ?? []) {
      const arr = map.get(win.stage_id) ?? [];
      arr.push(win);
      map.set(win.stage_id, arr);
    }
    return map;
  }, [payload]);

  function getExemptionDraft(summary: StageAttemptSummary) {
    const existing = exemptionDrafts[summary.stageId];
    if (existing) return existing;
    return {
      minPercent:
        summary.exemptionMinPercent !== null &&
        summary.exemptionMinPercent !== undefined
          ? String(summary.exemptionMinPercent)
          : "",
      validAttempts:
        summary.exemptionValidAttempts !== null &&
        summary.exemptionValidAttempts !== undefined
          ? String(summary.exemptionValidAttempts)
          : "",
    };
  }

  async function handleRuleChange(
    stageId: string,
    rule: AttemptAggregationRule
  ) {
    setBusyKey(`rule:${stageId}`);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/attempt-windows`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stageId,
            aggregation_rule: rule,
            applyRuleToStage: true,
          }),
        }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          errBody?.error || `Failed to update rule (${res.status})`
        );
      }
      const next = (await res.json()) as AttemptWindowsPayload;
      setPayload({
        windows: next.windows,
        stageSummaries: next.stageSummaries,
      });
      onUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update aggregation rule."
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveExemptionPolicy(summary: StageAttemptSummary) {
    const draft = getExemptionDraft(summary);
    setBusyKey(`exempt:${summary.stageId}`);
    setErrorMsg(null);
    try {
      const minPct = draft.minPercent.trim()
        ? Number(draft.minPercent.trim())
        : null;
      const validAtt = draft.validAttempts.trim()
        ? Number(draft.validAttempts.trim())
        : null;

      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/attempt-windows`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stageId: summary.stageId,
            exemption_min_percent: minPct,
            exemption_valid_attempts: validAtt,
          }),
        }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          errBody?.error || `Failed to save exemption policy (${res.status})`
        );
      }
      const next = (await res.json()) as AttemptWindowsPayload;
      setPayload({
        windows: next.windows,
        stageSummaries: next.stageSummaries,
      });
      onUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Failed to save exemption threshold."
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleAddWindowSubmit(e: React.FormEvent) {
    e.preventDefault();
    const targetStageId = newStageId || stageChoices[0]?.id || "";
    const trimmedLabel = newLabel.trim();
    if (!targetStageId || !trimmedLabel) return;

    setBusyKey("add-window");
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/attempt-windows`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stageId: targetStageId,
            label: trimmedLabel,
            exam_date: newExamDate.trim() || null,
            registration_start: newRegStart.trim() || null,
            registration_end: newRegEnd.trim() || null,
            aggregation_rule: newRule,
          }),
        }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          errBody?.error || `Failed to create attempt window (${res.status})`
        );
      }
      const next = (await res.json()) as AttemptWindowsPayload;
      setPayload({
        windows: next.windows,
        stageSummaries: next.stageSummaries,
      });
      setNewLabel("");
      setNewExamDate("");
      setNewRegStart("");
      setNewRegEnd("");
      setShowAddForm(false);
      onUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not add attempt window."
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUpdateWindowDate(win: AttemptWindow, examDate: string) {
    setBusyKey(`win-date:${win.id}`);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/attempt-windows`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            windowId: win.id,
            exam_date: examDate.trim() || null,
          }),
        }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(errBody?.error || `Update failed (${res.status})`);
      }
      const next = (await res.json()) as AttemptWindowsPayload;
      setPayload({
        windows: next.windows,
        stageSummaries: next.stageSummaries,
      });
      onUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update attempt date."
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteWindow(windowId: string) {
    setBusyKey(`del:${windowId}`);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/attempt-windows?windowId=${encodeURIComponent(windowId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(errBody?.error || `Delete failed (${res.status})`);
      }
      const next = (await res.json()) as AttemptWindowsPayload;
      setPayload({
        windows: next.windows,
        stageSummaries: next.stageSummaries,
      });
      onUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to delete attempt window."
      );
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section
      aria-label="Exam Attempt Windows and Multi-Attempt Aggregation"
      className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917] shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e5dfd5] pb-3">
        <div>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
            Multi-Session Attempt Windows
          </span>
          <h3 className="mt-0.5 font-serif text-base font-semibold text-[#1c1917]">
            Score Aggregation &amp; Paper Exemption Policy
          </h3>
        </div>

        <button
          type="button"
          onClick={() => {
            if (!newStageId && stageChoices[0]) {
              setNewStageId(stageChoices[0].id);
            }
            setShowAddForm((prev) => !prev);
          }}
          disabled={stageChoices.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#0f766e] bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#0d5f59] disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Add Attempt Window
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {errorMsg}
        </div>
      )}

      {/* Add Attempt Window Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddWindowSubmit}
          className="mt-3 grid grid-cols-1 gap-3 rounded-xl border border-[#e5dfd5] bg-white p-3.5 sm:grid-cols-2 lg:grid-cols-3"
        >
          <div>
            <label className="block text-[11px] font-semibold text-[#57534e]">
              Exam Stage
            </label>
            <select
              value={newStageId || stageChoices[0]?.id || ""}
              onChange={(e) => setNewStageId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
            >
              {stageChoices.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#57534e]">
              Session Label
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Session 2 — April Cycle"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#57534e]">
              Exam Date
            </label>
            <input
              type="date"
              value={newExamDate}
              onChange={(e) => setNewExamDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 font-mono text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#57534e]">
              Registration Opens
            </label>
            <input
              type="date"
              value={newRegStart}
              onChange={(e) => setNewRegStart(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 font-mono text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#57534e]">
              Registration Closes
            </label>
            <input
              type="date"
              value={newRegEnd}
              onChange={(e) => setNewRegEnd(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 font-mono text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#57534e]">
              Aggregation Rule
            </label>
            <select
              value={newRule}
              onChange={(e) =>
                setNewRule(e.target.value as AttemptAggregationRule)
              }
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
            >
              {RULE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-end gap-2 sm:col-span-2 lg:col-span-3">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey === "add-window" || !newLabel.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {busyKey === "add-window" && (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              )}
              Save Attempt Window
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="mt-4 flex items-center gap-2 py-4 text-xs text-[#57534e]">
          <Loader2 className="h-4 w-4 animate-spin text-[#0f766e]" />
          Loading attempt windows &amp; multi-session scores...
        </div>
      ) : !payload || payload.stageSummaries.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-[#e5dfd5] bg-white px-4 py-5 text-center text-xs text-[#57534e]">
          No exam stages configured for this track yet.
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {payload.stageSummaries.map((summary) => {
            const stageWindows = windowsByStage.get(summary.stageId) ?? [];
            const draft = getExemptionDraft(summary);
            const ruleBusy = busyKey === `rule:${summary.stageId}`;
            const exemptBusy = busyKey === `exempt:${summary.stageId}`;

            return (
              <div
                key={summary.stageId}
                className="rounded-xl border border-[#e5dfd5] bg-white p-3.5"
              >
                {/* Stage header + aggregation selector */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#f0ebe3] pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-serif text-sm font-semibold text-[#1c1917]">
                        {summary.stageTitle}
                      </h4>
                      <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[11px] text-[#57534e]">
                        {summary.attemptCount ?? 0} attempt
                        {summary.attemptCount === 1 ? "" : "s"} logged
                      </span>
                      {summary.exemptedPaperCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-[#0f766e]">
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                          {summary.exemptedPaperCount} exempted paper
                          {summary.exemptedPaperCount === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Rule segmented buttons */}
                  <div
                    role="group"
                    aria-label={`Aggregation rule for ${summary.stageTitle}`}
                    className="inline-flex items-center rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-0.5"
                  >
                    {RULE_OPTIONS.map((opt) => {
                      const active = summary.aggregationRule === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={ruleBusy}
                          title={opt.hint}
                          onClick={() =>
                            handleRuleChange(summary.stageId, opt.value)
                          }
                          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                            active
                              ? "bg-[#9a3412] text-white shadow-2xs"
                              : "text-[#57534e] hover:text-[#1c1917]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Score KPI cards */}
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-[#9a3412]/25 bg-[#fff7ed] px-3 py-2">
                    <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#9a3412]">
                      <TrendingUp className="h-3 w-3" aria-hidden="true" />
                      Effective Score
                    </div>
                    <div className="mt-0.5 font-mono text-base font-bold text-[#1c1917]">
                      {formatScore(summary.effectiveScore)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-[#57534e]">
                      Latest Attempt
                    </div>
                    <div className="mt-0.5 font-mono text-base font-semibold text-[#1c1917]">
                      {formatScore(summary.latestScore)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-[#57534e]">
                      Best Single Sitting
                    </div>
                    <div className="mt-0.5 font-mono text-base font-semibold text-[#1c1917]">
                      {formatScore(summary.bestScore)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-2">
                    <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#0f766e]">
                      <Award className="h-3 w-3" aria-hidden="true" />
                      Superscore
                    </div>
                    <div className="mt-0.5 font-mono text-base font-bold text-[#0f766e]">
                      {formatScore(summary.superscore)}
                    </div>
                  </div>
                </div>

                {/* Exemption policy controls */}
                <div className="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-[#f0ebe3] bg-[#faf8f5] px-3 py-2.5">
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wide text-[#57534e]">
                      Exemption Min %
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      placeholder="e.g. 60"
                      value={draft.minPercent}
                      onChange={(e) =>
                        setExemptionDrafts((prev) => ({
                          ...prev,
                          [summary.stageId]: {
                            ...draft,
                            minPercent: e.target.value,
                          },
                        }))
                      }
                      className="mt-1 w-24 rounded-md border border-[#e5dfd5] bg-white px-2 py-1 font-mono text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wide text-[#57534e]">
                      Valid Attempts
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={20}
                      step={1}
                      placeholder="e.g. 3"
                      value={draft.validAttempts}
                      onChange={(e) =>
                        setExemptionDrafts((prev) => ({
                          ...prev,
                          [summary.stageId]: {
                            ...draft,
                            validAttempts: e.target.value,
                          },
                        }))
                      }
                      className="mt-1 w-24 rounded-md border border-[#e5dfd5] bg-white px-2 py-1 font-mono text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={exemptBusy}
                    onClick={() => handleSaveExemptionPolicy(summary)}
                    className="inline-flex items-center gap-1 rounded-md border border-[#0f766e] bg-white px-2.5 py-1 text-xs font-semibold text-[#0f766e] transition-colors hover:bg-teal-50 disabled:opacity-50"
                  >
                    {exemptBusy ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    Save Exemption Rule
                  </button>

                  {summary.exemptedSections &&
                    summary.exemptedSections.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pl-1">
                        {summary.exemptedSections.map((ex) => (
                          <span
                            key={ex.sectionId}
                            className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] text-[#0f766e]"
                          >
                            {ex.sectionTitle} ({ex.earnedPercent}%)
                            {ex.attemptsRemaining !== null && (
                              <span className="font-mono opacity-80">
                                · {ex.attemptsRemaining} left
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                </div>

                {/* Attempt windows list */}
                <div className="mt-3 space-y-1.5">
                  {stageWindows.length === 0 ? (
                    <p className="text-xs text-[#57534e]">
                      No attempt windows configured yet for this stage.
                    </p>
                  ) : (
                    stageWindows.map((win) => (
                      <div
                        key={win.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#f0ebe3] bg-white px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-[#1c1917]">
                            {win.label}
                          </div>
                          {(win.registration_start || win.registration_end) && (
                            <div className="mt-0.5 font-mono text-[11px] text-[#57534e]">
                              Reg: {win.registration_start ?? "—"} to{" "}
                              {win.registration_end ?? "—"}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <label className="text-[11px] text-[#57534e]">
                            Exam:
                          </label>
                          <input
                            type="date"
                            aria-label={`Exam date for ${win.label}`}
                            value={win.exam_date ?? ""}
                            disabled={busyKey === `win-date:${win.id}`}
                            onChange={(e) =>
                              handleUpdateWindowDate(win, e.target.value)
                            }
                            className="rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2 py-1 font-mono text-xs text-[#1c1917] focus:border-[#0f766e] focus:outline-none"
                          />
                          <button
                            type="button"
                            aria-label={`Delete ${win.label}`}
                            disabled={busyKey === `del:${win.id}`}
                            onClick={() => handleDeleteWindow(win.id)}
                            className="rounded-md p-1 text-[#57534e] transition-colors hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
