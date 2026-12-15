"use client";

import { useEffect, useId, useState } from "react";
import {
  Briefcase,
  FlaskConical,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import type { Subject } from "@/lib/types";
import type { GoalTrack, ResearchApproachStatus } from "@/types/study-studio-v6";

export interface NewTrackWizardModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (track: GoalTrack) => void;
  initialTrackType?: "research" | "work";
  existingSubjects?: Subject[];
}

interface InitialApproachDraft {
  title: string;
  hypothesis: string;
  status: ResearchApproachStatus;
}

const PHD_STAGE_OPTIONS = [
  "Literature Review",
  "Problem Formulation",
  "Approaches & Experiments",
  "Synthesis & Writing",
  "Defense Viva",
] as const;

function NewTrackWizardForm({
  onClose,
  onCreated,
  initialTrackType = "research",
  existingSubjects,
}: Omit<NewTrackWizardModalProps, "open">) {
  const uid = useId();

  const [trackType, setTrackType] = useState<"research" | "work">(
    initialTrackType
  );
  const [title, setTitle] = useState("");
  const [objectiveStatement, setObjectiveStatement] = useState("");
  const [constraints, setConstraints] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [milestoneTitle, setMilestoneTitle] = useState("");
  const [dailyMinutes, setDailyMinutes] = useState(120);
  const [researchStage, setResearchStage] =
    useState<string>("Literature Review");

  // Initial competing approaches for Research Track
  const [approaches, setApproaches] = useState<InitialApproachDraft[]>([
    { title: "", hypothesis: "", status: "exploring" },
  ]);

  // Existing subjects for linking
  const [subjectsList, setSubjectsList] = useState<Subject[]>(
    existingSubjects ?? []
  );
  const [loadingSubjects, setLoadingSubjects] = useState(
    !existingSubjects || existingSubjects.length === 0
  );
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<string[]>([]);

  // Work objective auto-factor option
  const [autoFactorOnLaunch, setAutoFactorOnLaunch] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [submitStep, setSubmitStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (existingSubjects && existingSubjects.length > 0) {
      return;
    }
    const controller = new AbortController();
    fetch("/api/subjects", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { subjects?: Subject[] } | null) => {
        if (data && Array.isArray(data.subjects)) {
          setSubjectsList(data.subjects);
        }
      })
      .catch(() => {})
      .finally(() => {
        setLoadingSubjects(false);
      });

    return () => controller.abort();
  }, [existingSubjects]);

  function addApproachRow() {
    setApproaches((prev) => [
      ...prev,
      { title: "", hypothesis: "", status: "exploring" },
    ]);
  }

  function updateApproachRow(
    idx: number,
    patch: Partial<InitialApproachDraft>
  ) {
    setApproaches((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, ...patch } : row))
    );
  }

  function removeApproachRow(idx: number) {
    setApproaches((prev) => prev.filter((_, i) => i !== idx));
  }

  function toggleSubject(subjectId: string, checked: boolean) {
    setSelectedSubjectIds((prev) =>
      checked
        ? Array.from(new Set([...prev, subjectId]))
        : prev.filter((id) => id !== subjectId)
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError("Please enter a title for this track.");
      return;
    }
    if (trackType === "work" && !objectiveStatement.trim()) {
      setError("Please enter a concrete work objective statement.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setSubmitStep(
      trackType === "research"
        ? "Creating Research Track…"
        : "Creating Work Objective…"
    );

    try {
      const cleanedApproaches =
        trackType === "research"
          ? approaches
              .filter((a) => a.title.trim().length > 0)
              .map((a, idx) => ({
                title: a.title.trim(),
                hypothesis: a.hypothesis.trim(),
                status: a.status,
                order_index: idx,
              }))
          : [];

      const milestonesPayload =
        targetDate.trim().length > 0
          ? [
              {
                title:
                  milestoneTitle.trim() ||
                  (trackType === "research"
                    ? "Target Research Milestone"
                    : "Target Delivery Deadline"),
                event_date: targetDate.trim(),
                badge_type:
                  trackType === "work" ? ("deliverable" as const) : ("milestone" as const),
              },
            ]
          : [];

      const configPayload =
        trackType === "research"
          ? { researchStage }
          : {
              ...(constraints.trim() ? { constraints: constraints.trim() } : {}),
            };

      const createRes = await fetch("/api/tracks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          track_type: trackType,
          title: title.trim(),
          objective_statement: objectiveStatement.trim(),
          target_date: targetDate.trim() || null,
          daily_minutes: Math.min(1440, Math.max(15, dailyMinutes || 120)),
          config: configPayload,
          subject_links: selectedSubjectIds.map((sid, idx) => ({
            subject_id: sid,
            role_label:
              trackType === "research" ? "Theory Foundation" : "Prerequisite",
            order_index: idx,
          })),
          milestones: milestonesPayload,
          ...(cleanedApproaches.length > 0
            ? { approaches: cleanedApproaches }
            : {}),
        }),
      });

      const createData = (await createRes.json()) as {
        track?: GoalTrack;
        error?: string;
      };
      if (!createRes.ok || !createData.track) {
        throw new Error(createData.error || "Failed to create goal track.");
      }

      let finalTrack = createData.track;

      if (trackType === "work" && autoFactorOnLaunch) {
        setSubmitStep("Factoring Work Objective into Required Study Subjects…");
        const factorRes = await fetch(
          `/api/tracks/${encodeURIComponent(finalTrack.id)}/factor-subjects`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              objective_statement: objectiveStatement.trim(),
              constraints: constraints.trim(),
              auto_create_missing: true,
              selected_existing_ids: selectedSubjectIds,
            }),
          }
        );
        if (factorRes.ok) {
          const factorData = (await factorRes.json()) as {
            track?: GoalTrack;
          };
          if (factorData.track) {
            finalTrack = factorData.track;
          }
        }
      }

      onCreated(finalTrack);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create goal track."
      );
    } finally {
      setSubmitting(false);
      setSubmitStep(null);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Track Type Switcher */}
      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
          Track Mode
        </legend>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label
            className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
              trackType === "research"
                ? "border-[#9a3412] bg-[#fff7ed]"
                : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
            }`}
          >
            <input
              type="radio"
              name="track_type"
              value="research"
              checked={trackType === "research"}
              onChange={() => setTrackType("research")}
              className="sr-only"
            />
            <FlaskConical
              className={`mt-0.5 h-4 w-4 shrink-0 ${
                trackType === "research" ? "text-[#9a3412]" : "text-[#78716c]"
              }`}
              aria-hidden="true"
            />
            <div>
              <div className="text-sm font-semibold text-[#1c1917]">
                Research / PhD Track
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-[#57534e]">
                5-stage PhD workflow, competing approaches matrix, mixed
                artifact vault &amp; Defense Viva.
              </div>
            </div>
          </label>

          <label
            className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
              trackType === "work"
                ? "border-[#0f766e] bg-teal-50/70"
                : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
            }`}
          >
            <input
              type="radio"
              name="track_type"
              value="work"
              checked={trackType === "work"}
              onChange={() => setTrackType("work")}
              className="sr-only"
            />
            <Briefcase
              className={`mt-0.5 h-4 w-4 shrink-0 ${
                trackType === "work" ? "text-[#0f766e]" : "text-[#78716c]"
              }`}
              aria-hidden="true"
            />
            <div>
              <div className="text-sm font-semibold text-[#1c1917]">
                Work Objective Track
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-[#57534e]">
                Factor an engineering or work goal into required Study Subjects
                &amp; theory-gated deliverables.
              </div>
            </div>
          </label>
        </div>
      </fieldset>

      {/* Core Metadata */}
      <div>
        <label
          htmlFor={`${uid}-track-title`}
          className="mb-1 block text-xs font-medium text-[#1c1917]"
        >
          {trackType === "research"
            ? "Research Track Title"
            : "Work Objective Title"}
        </label>
        <input
          id={`${uid}-track-title`}
          type="text"
          required
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={
            trackType === "research"
              ? "e.g., Sub-quadratic Sparse Attention for Long-Horizon PDEs"
              : "e.g., Multi-Region Zero-Downtime Ledger Migration"
          }
          className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />
      </div>

      <div>
        <label
          htmlFor={`${uid}-track-obj`}
          className="mb-1 block text-xs font-medium text-[#1c1917]"
        >
          {trackType === "research"
            ? "Problem Statement & Core Research Question"
            : "Concrete Objective Statement"}
        </label>
        <textarea
          id={`${uid}-track-obj`}
          rows={3}
          required={trackType === "work"}
          value={objectiveStatement}
          onChange={(e) => setObjectiveStatement(e.target.value)}
          placeholder={
            trackType === "research"
              ? "What gap in prior work are you testing, and what falsifiable criterion resolves it?"
              : "Describe the target system/deliverable, domain requirements, and concrete definition of done..."
          }
          className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />
      </div>

      {trackType === "work" && (
        <div>
          <label
            htmlFor={`${uid}-track-constraints`}
            className="mb-1 block text-xs font-medium text-[#1c1917]"
          >
            Constraints &amp; Guardrails (optional)
          </label>
          <input
            id={`${uid}-track-constraints`}
            type="text"
            value={constraints}
            onChange={(e) => setConstraints(e.target.value)}
            placeholder="e.g., PostgreSQL 16, strict idempotency, SOC2 audit log, < 50ms p99"
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
          />
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label
            htmlFor={`${uid}-track-date`}
            className="mb-1 block text-xs font-medium text-[#1c1917]"
          >
            {trackType === "research"
              ? "Target Milestone Date"
              : "Deadline / Target Date"}
          </label>
          <input
            id={`${uid}-track-date`}
            type="date"
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value)}
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor={`${uid}-ms-title`}
            className="mb-1 block text-xs font-medium text-[#1c1917]"
          >
            Milestone Label (if dated)
          </label>
          <input
            id={`${uid}-ms-title`}
            type="text"
            value={milestoneTitle}
            onChange={(e) => setMilestoneTitle(e.target.value)}
            placeholder={
              trackType === "research"
                ? "e.g., Qualifying Defense"
                : "e.g., Production Cutover"
            }
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor={`${uid}-daily-mins`}
            className="mb-1 block text-xs font-medium text-[#1c1917]"
          >
            Daily Budget (min)
          </label>
          <input
            id={`${uid}-daily-mins`}
            type="number"
            min={15}
            max={720}
            value={dailyMinutes}
            onChange={(e) => setDailyMinutes(Number(e.target.value) || 120)}
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
        </div>
      </div>

      {/* Research-specific: Initial Stage & Competing Approaches */}
      {trackType === "research" && (
        <div className="space-y-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3.5">
          <div>
            <label
              htmlFor={`${uid}-phd-stage`}
              className="mb-1 block text-xs font-semibold text-[#1c1917]"
            >
              Initial PhD Workflow Stage
            </label>
            <select
              id={`${uid}-phd-stage`}
              value={researchStage}
              onChange={(e) => setResearchStage(e.target.value)}
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
            >
              {PHD_STAGE_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#1c1917]">
                Optional Initial Competing Approaches
              </span>
              <button
                type="button"
                onClick={addApproachRow}
                className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
              >
                <Plus className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                Add Approach
              </button>
            </div>

            {approaches.map((ap, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 gap-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5 sm:grid-cols-12"
              >
                <div className="sm:col-span-5">
                  <label
                    htmlFor={`${uid}-ap-t-${idx}`}
                    className="mb-0.5 block text-[10px] font-medium text-[#57534e]"
                  >
                    Approach Title
                  </label>
                  <input
                    id={`${uid}-ap-t-${idx}`}
                    type="text"
                    value={ap.title}
                    onChange={(e) =>
                      updateApproachRow(idx, { title: e.target.value })
                    }
                    placeholder="e.g., Baseline A: Spectral Kernel"
                    className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs text-[#1c1917]"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label
                    htmlFor={`${uid}-ap-h-${idx}`}
                    className="mb-0.5 block text-[10px] font-medium text-[#57534e]"
                  >
                    Hypothesis
                  </label>
                  <input
                    id={`${uid}-ap-h-${idx}`}
                    type="text"
                    value={ap.hypothesis}
                    onChange={(e) =>
                      updateApproachRow(idx, { hypothesis: e.target.value })
                    }
                    placeholder="Expected mechanism or speedup..."
                    className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs text-[#1c1917]"
                  />
                </div>
                <div className="flex items-end justify-between gap-1 sm:col-span-2">
                  <div className="flex-1">
                    <label
                      htmlFor={`${uid}-ap-s-${idx}`}
                      className="mb-0.5 block text-[10px] font-medium text-[#57534e]"
                    >
                      Status
                    </label>
                    <select
                      id={`${uid}-ap-s-${idx}`}
                      value={ap.status}
                      onChange={(e) =>
                        updateApproachRow(idx, {
                          status: e.target.value as ResearchApproachStatus,
                        })
                      }
                      className="w-full rounded border border-[#d6cbbd] px-1.5 py-1 text-[11px] text-[#1c1917]"
                    >
                      <option value="exploring">Exploring</option>
                      <option value="active">Active</option>
                    </select>
                  </div>
                  {approaches.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeApproachRow(idx)}
                      aria-label="Remove approach row"
                      className="rounded p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Link Existing Subjects Checklist */}
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-semibold text-[#1c1917]">
          Link Existing Study Subjects (optional)
        </legend>
        {loadingSubjects ? (
          <div className="flex items-center gap-2 py-2 text-xs text-[#57534e]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            Loading your Study Subjects…
          </div>
        ) : subjectsList.length === 0 ? (
          <p className="rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5] p-2.5 text-xs text-[#57534e]">
            No existing Study Subjects yet — you can link or auto-create them
            inside the track workspace.
          </p>
        ) : (
          <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5">
            {subjectsList.map((s) => {
              const chkId = `${uid}-subj-${s.id}`;
              return (
                <div key={s.id} className="flex items-center gap-2">
                  <input
                    id={chkId}
                    type="checkbox"
                    checked={selectedSubjectIds.includes(s.id)}
                    onChange={(e) => toggleSubject(s.id, e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[#d6cbbd] accent-[#9a3412]"
                  />
                  <label htmlFor={chkId} className="text-xs text-[#1c1917]">
                    {s.title}{" "}
                    <span className="text-[10px] text-[#0f766e]">
                      ({Math.round(s.verified_percent ?? 0)}% verified)
                    </span>
                  </label>
                </div>
              );
            })}
          </div>
        )}
      </fieldset>

      {/* Work Objective Auto-Factor Option */}
      {trackType === "work" && (
        <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3">
          <div className="flex items-start gap-2.5">
            <input
              id={`${uid}-auto-factor`}
              type="checkbox"
              checked={autoFactorOnLaunch}
              onChange={(e) => setAutoFactorOnLaunch(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[#d6cbbd] accent-[#0f766e]"
            />
            <label
              htmlFor={`${uid}-auto-factor`}
              className="text-xs leading-relaxed text-[#1c1917]"
            >
              <span className="inline-flex items-center gap-1 font-semibold text-[#0f766e]">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Auto-Factor into Required Study Subjects immediately upon
                creation
              </span>
              <span className="block text-[11px] text-[#57534e]">
                Automatically decomposes your objective &amp; constraints into
                prerequisite Study Subjects and theory-gated deliverables.
              </span>
            </label>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {error}
        </div>
      )}

      {submitStep && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-amber-200 bg-[#fff7ed] px-3 py-2 text-xs text-[#9a3412]"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          <span>{submitStep}</span>
        </div>
      )}

      <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-4">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-3.5 py-2 text-sm font-medium text-[#57534e] hover:bg-[#f3efe9]"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-4 py-2 text-sm font-medium text-white hover:bg-[#292524] disabled:opacity-50"
        >
          {submitting && (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          )}
          {trackType === "research"
            ? "Create Research Track"
            : autoFactorOnLaunch
              ? "Create & Auto-Factor Track"
              : "Create Work Objective"}
        </button>
      </div>
    </form>
  );
}

export function NewTrackWizardModal({
  open,
  onClose,
  onCreated,
  initialTrackType = "research",
  existingSubjects,
}: NewTrackWizardModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="New Research Track or Work Objective"
      subtitle="Launch a PhD research workflow or decompose a concrete work goal into required theory subjects."
      maxWidthClass="max-w-2xl"
    >
      {open && (
        <NewTrackWizardForm
          onClose={onClose}
          onCreated={onCreated}
          initialTrackType={initialTrackType}
          existingSubjects={existingSubjects}
        />
      )}
    </ModalDialog>
  );
}
