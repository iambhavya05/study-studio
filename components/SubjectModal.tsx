"use client";

import { useId, useRef, useState } from "react";
import {
  CheckCircle2,
  Clock,
  FileUp,
  Layers,
  Loader2,
  Scale,
  Sparkles,
  Trash2,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import { BLOOM_MAP, STUDY_DOMAINS } from "@/lib/domains";
import type {
  DomainCategory,
  Subject,
  SyllabusBlueprint,
  SyllabusQuestionFormat,
} from "@/lib/types";

interface SubjectModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: (subject: Subject) => void;
  initialSubject?: Subject | null;
}

const FORMAT_LABELS: Record<SyllabusQuestionFormat, string> = {
  mcq: "MCQ / Objective",
  subjective_short: "Subjective Short Answer",
  essay: "Structured Essay",
  mixed: "Mixed Subjective",
  practical: "Practical / Applied",
};

function parseInitialBlueprint(subject?: Subject | null): SyllabusBlueprint | null {
  if (!subject?.syllabus_meta_json) return null;
  try {
    const parsed = JSON.parse(subject.syllabus_meta_json) as SyllabusBlueprint;
    return parsed && Array.isArray(parsed.parts) ? parsed : null;
  } catch {
    return null;
  }
}

function SubjectForm({
  onClose,
  onSaved,
  initialSubject,
}: Omit<SubjectModalProps, "open">) {
  const formId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [title, setTitle] = useState(initialSubject?.title || "");
  const [objective, setObjective] = useState(initialSubject?.objective || "");
  const [domain, setDomain] = useState<DomainCategory>(
    initialSubject?.domain_category || "infra"
  );
  const [syllabusText, setSyllabusText] = useState(
    initialSubject?.syllabus_text || ""
  );
  const [autoBreakdown, setAutoBreakdown] = useState(!initialSubject);
  const [replaceExisting, setReplaceExisting] = useState(!initialSubject);
  const [previewBlueprint, setPreviewBlueprint] =
    useState<SyllabusBlueprint | null>(() =>
      parseInitialBlueprint(initialSubject)
    );
  const [previewing, setPreviewing] = useState(false);
  const [previewNote, setPreviewNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coreTriad = STUDY_DOMAINS.filter((d) => d.group === "Core Triad");
  const extended = STUDY_DOMAINS.filter((d) => d.group === "Extended Domains");

  const syllabusHintId = `${formId}-syllabus-hint`;
  const autoBreakId = `${formId}-auto-break`;
  const replaceExistingId = `${formId}-replace-existing`;

  async function handlePreviewBreakdown(useAi = false) {
    const trimmed = syllabusText.trim();
    if (!trimmed) {
      setPreviewNote("Paste syllabus text above first to preview Parts & Topics.");
      return;
    }
    setPreviewing(true);
    setPreviewNote(null);
    setError(null);
    try {
      const res = await fetch("/api/subjects/preview-syllabus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          syllabus_text: trimmed,
          title: title.trim(),
          objective: objective.trim(),
          domain_category: domain,
          use_ai: useAi,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Unable to parse syllabus.");
      }
      setPreviewBlueprint(data.blueprint as SyllabusBlueprint);
      if (useAi && data.blueprint?.parserMode !== "ai_refined") {
        setPreviewNote(
          "AI key not active — generated deterministic Part & Topic breakdown."
        );
      }
    } catch (err) {
      setPreviewNote(
        err instanceof Error ? err.message : "Failed to preview breakdown."
      );
    } finally {
      setPreviewing(false);
    }
  }

  async function handleSyllabusFilePick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setSyllabusText(text);
      setPreviewBlueprint(null);
      setPreviewNote(`Loaded ${file.name}. Click Preview Breakdown to inspect.`);
    } catch {
      setPreviewNote("Could not read text from the selected file.");
    } finally {
      e.target.value = "";
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !objective.trim()) {
      setError("Please enter both a target subject and a concrete objective.");
      return;
    }
    setSaving(true);
    setError(null);

    try {
      const url = initialSubject
        ? `/api/subjects/${initialSubject.id}`
        : "/api/subjects";
      const method = initialSubject ? "PATCH" : "POST";
      const hasSyllabus = syllabusText.trim().length > 0;
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          objective: objective.trim(),
          domain_category: domain,
          syllabus_text: hasSyllabus ? syllabusText.trim() : null,
          autoBreakdownSyllabus: hasSyllabus ? autoBreakdown : false,
          ...(initialSubject
            ? { replaceExistingObjectives: replaceExisting }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save subject.");
      onSaved(data.subject);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save subject.");
    } finally {
      setSaving(false);
    }
  }

  const totalParsedTopics =
    previewBlueprint?.parts.reduce((s, p) => s + p.topics.length, 0) ?? 0;

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="subject-title"
          className="mb-1.5 block text-sm font-medium text-[#1c1917]"
        >
          Target Subject
        </label>
        <input
          id="subject-title"
          name="title"
          type="text"
          autoFocus
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g., Renal Physiology, Contract Law Remedies, Distributed Consensus"
          className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />
      </div>

      <div>
        <label
          htmlFor="subject-objective"
          className="mb-1.5 block text-sm font-medium text-[#1c1917]"
        >
          Concrete Objective
        </label>
        <textarea
          id="subject-objective"
          name="objective"
          rows={2}
          required
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          placeholder="e.g., Master nephron filtration mechanisms and trace clinical electrolyte imbalances without confusion"
          className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-[#1c1917]">
          Study Domain (7-Domain Taxonomy)
        </legend>

        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
            Core Triad
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {coreTriad.map((d) => {
              const selected = domain === d.id;
              return (
                <label
                  key={d.id}
                  className={`cursor-pointer rounded-lg border p-2.5 transition-colors ${
                    selected
                      ? "border-[#9a3412] bg-[#fff7ed]"
                      : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
                  }`}
                >
                  <input
                    type="radio"
                    name="domain_category"
                    value={d.id}
                    checked={selected}
                    onChange={() => setDomain(d.id)}
                    className="sr-only"
                  />
                  <div className="text-sm font-semibold text-[#1c1917]">
                    {d.label}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug text-[#57534e]">
                    {d.subtitle}
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
            Extended Domains
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {extended.map((d) => {
              const selected = domain === d.id;
              return (
                <label
                  key={d.id}
                  className={`cursor-pointer rounded-lg border p-2.5 transition-colors ${
                    selected
                      ? "border-[#9a3412] bg-[#fff7ed]"
                      : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
                  }`}
                >
                  <input
                    type="radio"
                    name="domain_category"
                    value={d.id}
                    checked={selected}
                    onChange={() => setDomain(d.id)}
                    className="sr-only"
                  />
                  <div className="text-sm font-semibold text-[#1c1917]">
                    {d.label}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug text-[#57534e]">
                    {d.subtitle}
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      </fieldset>

      {/* Optional Syllabus & Breakdown Box */}
      <div className="space-y-2.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/80 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <label
              htmlFor="subject-syllabus"
              className="text-sm font-medium text-[#1c1917]"
            >
              Syllabus / Exam Pattern
            </label>
            <span className="rounded-full border border-[#d6cbbd] bg-white px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#57534e]">
              Optional
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.markdown"
              onChange={handleSyllabusFilePick}
              className="hidden"
              tabIndex={-1}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              <FileUp className="h-3 w-3 text-[#57534e]" />
              Load .txt/.md
            </button>
            {syllabusText.trim().length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSyllabusText("");
                  setPreviewBlueprint(null);
                  setPreviewNote(null);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-1 text-[11px] font-medium text-[#57534e] hover:bg-rose-50 hover:text-rose-700"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
        </div>

        <p id={syllabusHintId} className="text-[11px] leading-relaxed text-[#57534e]">
          Paste an exam syllabus or course outline with Parts, Units, Modules, marks, and
          topics. We&apos;ll extract exam rules and break it down to track progress Part-wise &amp;
          Topic-wise.
        </p>

        <textarea
          id="subject-syllabus"
          name="syllabus_text"
          rows={4}
          aria-describedby={syllabusHintId}
          value={syllabusText}
          onChange={(e) => {
            setSyllabusText(e.target.value);
            if (previewBlueprint) {
              setPreviewBlueprint(null);
            }
          }}
          placeholder={`e.g., Part A (75 MCQs · 75 Marks · -0.25 negative): Reading and Comprehension, General Awareness, Critical Reasoning\nPart B (Subjective · 75 Marks): Legal Aptitude/Reasoning, Analytical Ability (Essay)`}
          style={{
            fieldSizing: "content",
            height: "auto",
            minBlockSize: "4.5lh",
            maxBlockSize: "12lh",
          }}
          className="w-full resize-y rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs leading-relaxed text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <input
                id={autoBreakId}
                name="autoBreakdownSyllabus"
                type="checkbox"
                checked={autoBreakdown}
                onChange={(e) => setAutoBreakdown(e.target.checked)}
                disabled={syllabusText.trim().length === 0}
                className="h-4 w-4 rounded border-[#d6cbbd] accent-[#9a3412] disabled:opacity-50"
              />
              <label
                htmlFor={autoBreakId}
                className="text-xs font-medium text-[#1c1917]"
              >
                Auto-break down into Part-wise &amp; Topic-wise milestones
              </label>
            </div>

            {initialSubject && autoBreakdown && syllabusText.trim().length > 0 && (
              <div className="flex items-center gap-2 pl-6">
                <input
                  id={replaceExistingId}
                  name="replaceExistingObjectives"
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#d6cbbd] accent-[#9a3412]"
                />
                <label
                  htmlFor={replaceExistingId}
                  className="text-[11px] text-[#57534e]"
                >
                  Replace existing Journey milestones (uncheck to append)
                </label>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={previewing || syllabusText.trim().length === 0}
              onClick={() => handlePreviewBreakdown(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-semibold text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-45"
            >
              {previewing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Layers className="h-3.5 w-3.5 text-[#9a3412]" />
              )}
              Preview Breakdown
            </button>
            <button
              type="button"
              disabled={previewing || syllabusText.trim().length === 0}
              onClick={() => handlePreviewBreakdown(true)}
              title="Use configured AI model (if key set) to refine structure"
              className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-[#9a3412] hover:bg-amber-100 disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5" />
              AI Refine
            </button>
          </div>
        </div>

        {previewNote && (
          <p role="status" className="text-[11px] text-[#57534e]">
            {previewNote}
          </p>
        )}

        {previewBlueprint && previewBlueprint.parts.length > 0 && (
          <div className="mt-2 space-y-2 rounded-lg border border-[#e5dfd5] bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f3efe9] pb-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[#1c1917]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#0f766e]" />
                <span>
                  {previewBlueprint.examName || "Syllabus"} Blueprint:{" "}
                  {previewBlueprint.parts.length}{" "}
                  {previewBlueprint.parts.length === 1 ? "Part" : "Parts"} ·{" "}
                  {totalParsedTopics}{" "}
                  {totalParsedTopics === 1 ? "Topic" : "Topics"}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                {previewBlueprint.durationMinutes && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-medium text-[#57534e]">
                    <Clock className="h-2.5 w-2.5 text-[#9a3412]" />
                    {previewBlueprint.durationMinutes} min
                  </span>
                )}
                {previewBlueprint.totalMarks && (
                  <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 font-semibold text-[#0f766e]">
                    {previewBlueprint.totalMarks} Total Marks
                  </span>
                )}
              </div>
            </div>

            {previewBlueprint.tieBreakerRule && (
              <div className="flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-950">
                <Scale className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9a3412]" />
                <span>
                  <strong>Tie-Breaker:</strong> {previewBlueprint.tieBreakerRule}
                </span>
              </div>
            )}

            <div className="space-y-1.5">
              {previewBlueprint.parts.map((part, pIdx) => (
                <details
                  key={`${part.title}-${pIdx}`}
                  open
                  className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5]/60 px-2.5 py-2"
                >
                  <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#1c1917]">
                    <span>{part.title}</span>
                    <span className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium">
                      {part.marks !== null && part.marks !== undefined && (
                        <span className="rounded-full border border-[#d6cbbd] bg-white px-2 py-0.5 text-[#1c1917]">
                          {part.marks} Marks
                        </span>
                      )}
                      {part.negativeMarkingPerWrong !== null &&
                        part.negativeMarkingPerWrong !== undefined && (
                          <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-rose-800">
                            -{part.negativeMarkingPerWrong} wrong
                            {part.negativeMarkingUnanswered
                              ? ` / -${part.negativeMarkingUnanswered} skip`
                              : ""}
                          </span>
                        )}
                      {part.isTieBreaker && (
                        <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-900">
                          Tie-Breaker
                        </span>
                      )}
                    </span>
                  </summary>

                  {part.topics.length > 0 && (
                    <ul className="mt-2 space-y-1 border-t border-[#e5dfd5] pt-2 pl-2">
                      {part.topics.map((topic, tIdx) => {
                        const bloom =
                          BLOOM_MAP[topic.targetBloomLevel] || BLOOM_MAP.apply;
                        const fmt = topic.format || part.format;
                        return (
                          <li
                            key={`${topic.title}-${tIdx}`}
                            className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                          >
                            <span className="font-medium text-[#1c1917]">
                              {tIdx + 1}. {topic.title}
                            </span>
                            <span className="flex items-center gap-1.5 text-[10px]">
                              {topic.marks !== null &&
                                topic.marks !== undefined && (
                                  <span className="text-[#57534e]">
                                    ~{topic.marks}m weight
                                  </span>
                                )}
                              <span className="rounded border border-[#e5dfd5] bg-white px-1.5 py-0.5 text-[#57534e]">
                                {FORMAT_LABELS[fmt] || fmt}
                              </span>
                              <span
                                className={`rounded-full border px-1.5 py-0.5 capitalize ${bloom.badgeClass}`}
                              >
                                {topic.targetBloomLevel}
                              </span>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </details>
              ))}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {error}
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
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-4 py-2 text-sm font-medium text-white hover:bg-[#292524] disabled:opacity-50"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {initialSubject ? "Save Changes" : "Create Study Subject"}
        </button>
      </div>
    </form>
  );
}

export function SubjectModal({
  open,
  onClose,
  onSaved,
  initialSubject,
}: SubjectModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      closeOnBackdrop={false}
      title={initialSubject ? "Edit Study Subject" : "New Study Subject"}
      subtitle="Set your target subject, concrete study objective, optional syllabus breakdown, and domain lens."
      maxWidthClass="max-w-2xl"
    >
      {open && (
        <SubjectForm
          onClose={onClose}
          onSaved={onSaved}
          initialSubject={initialSubject}
        />
      )}
    </ModalDialog>
  );
}

