"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import { ModalDialog } from "@/components/ModalDialog";
import type {
  ExamConfig,
  ExamProfile,
  FieldProvenance,
  LearningNode,
  NodeEdge,
  SubjectiveTemplateDefault,
} from "@/lib/exam/types";

export interface BlueprintSetupModalProps {
  open: boolean;
  onClose: () => void;
  activeProfile: ExamProfile | null;
  onSaved: (profile: ExamProfile) => void;
}

type ModalWorkflow = "edit" | "draft";

interface DraftPreviewState {
  profile: ExamProfile;
  nodes: LearningNode[];
  edges: NodeEdge[];
  field_provenance: Record<string, FieldProvenance>;
  used_ai: boolean;
  notes?: string[];
}

const EXAM_PRESETS = [
  "UPSC CSE",
  "RJS (Rajasthan Judicial Service)",
  "JEE Main & Advanced",
  "NEET UG",
  "GATE CS",
  "CUET PG Law",
  "NLSAT-LLB",
] as const;

function parseProfileConfig(profile: ExamProfile | null): ExamConfig {
  const fallback: ExamConfig = {
    delivery_mode: "offline_pen_paper",
    duration_minutes: 150,
    total_marks: 150,
    correct_marks: 1,
    wrong_penalty: 0.25,
    unanswered_penalty: 0.25,
    daily_target_minutes: 90,
    sections: [],
    subjective_templates: [],
  };
  if (!profile) return fallback;
  if (profile.config) return { ...fallback, ...profile.config };
  try {
    return {
      ...fallback,
      ...(JSON.parse(profile.config_json) as Partial<ExamConfig>),
    };
  } catch {
    return fallback;
  }
}

function ProvenancePill({ status }: { status?: FieldProvenance }) {
  const isOfficial = status === "official";
  return (
    <span
      className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
        isOfficial
          ? "border-teal-200 bg-teal-50 text-[#0f766e]"
          : "border-amber-200 bg-amber-50 text-[#9a3412]"
      }`}
    >
      {isOfficial ? "Official" : "AI-Inferred"}
    </span>
  );
}

export function BlueprintSetupModal({
  open,
  onClose,
  activeProfile,
  onSaved,
}: BlueprintSetupModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Exam Blueprint & Template Setup"
      subtitle="Edit active exam dates, penalties & Part B rubrics, or draft a verified exam blueprint"
      maxWidthClass="max-w-3xl"
    >
      {open ? (
        <BlueprintSetupContent
          key={activeProfile?.id ?? "no-profile"}
          onClose={onClose}
          activeProfile={activeProfile}
          onSaved={onSaved}
        />
      ) : null}
    </ModalDialog>
  );
}

function BlueprintSetupContent({
  onClose,
  activeProfile,
  onSaved,
}: Omit<BlueprintSetupModalProps, "open">) {
  const [workflow, setWorkflow] = useState<ModalWorkflow>(
    activeProfile ? "edit" : "draft"
  );
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Edit existing profile state
  const [editExamDate, setEditExamDate] = useState(
    activeProfile?.exam_date ?? ""
  );
  const [editDeadline, setEditDeadline] = useState(
    activeProfile?.application_deadline ?? ""
  );
  const [editConfig, setEditConfig] = useState<ExamConfig>(() =>
    parseProfileConfig(activeProfile)
  );

  // Draft new exam blueprint state
  const [examNameInput, setExamNameInput] = useState("");
  const [cycleYearInput, setCycleYearInput] = useState("2027");
  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [notificationInput, setNotificationInput] = useState("");
  const [draftPreview, setDraftPreview] = useState<DraftPreviewState | null>(
    null
  );

  function updateTemplateField(
    list: SubjectiveTemplateDefault[],
    index: number,
    patch: Partial<SubjectiveTemplateDefault>
  ): SubjectiveTemplateDefault[] {
    return list.map((tpl, i) => {
      if (i !== index) return tpl;
      const merged = { ...tpl, ...patch };
      const qCount = Math.max(1, Number(merged.question_count) || 1);
      const mpq = Math.max(0, Number(merged.marks_per_question) || 0);
      return {
        ...merged,
        question_count: qCount,
        marks_per_question: mpq,
        total_marks: Number((qCount * mpq).toFixed(2)),
      };
    });
  }

  function updateCriterionField(
    list: SubjectiveTemplateDefault[],
    tplIdx: number,
    critIdx: number,
    patch: Partial<SubjectiveTemplateDefault["rubric"][number]>
  ): SubjectiveTemplateDefault[] {
    return list.map((tpl, i) => {
      if (i !== tplIdx) return tpl;
      return {
        ...tpl,
        rubric: tpl.rubric.map((c, j) => (j === critIdx ? { ...c, ...patch } : c)),
      };
    });
  }

  function addNewTemplate(list: SubjectiveTemplateDefault[]): SubjectiveTemplateDefault[] {
    const id = `custom-partb-${list.length + 1}`;
    return [
      ...list,
      {
        id,
        title: "New Subjective Section",
        part_key: `part_b_custom_${list.length + 1}`,
        question_count: 1,
        marks_per_question: 10,
        total_marks: 10,
        word_limit: 250,
        editable: true,
        provenance: "official",
        rubric: [
          {
            key: "clarity",
            label: "Analytical Clarity",
            max_marks: 5,
            description: "Clear structure and reasoned thesis.",
          },
          {
            key: "precision",
            label: "Principle Application",
            max_marks: 5,
            description: "Accurate reasoning within prompt rules.",
          },
        ],
      },
    ];
  }

  async function handleSaveEditConfig() {
    if (!activeProfile) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/exam/blueprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_config",
          profileId: activeProfile.id,
          config: editConfig,
          exam_date: editExamDate.trim() || null,
          application_deadline: editDeadline.trim() || null,
        }),
      });
      const data = (await res.json()) as {
        profile?: ExamProfile;
        error?: string;
      };
      if (!res.ok || !data.profile) {
        throw new Error(data.error || `Failed to save blueprint (${res.status})`);
      }
      onSaved(data.profile);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not save exam blueprint."
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateDraft() {
    const trimmed = examNameInput.trim();
    if (!trimmed) {
      setErrorMsg("Enter an exam name (e.g., UPSC CSE, RJS, JEE, NEET, GATE).");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const parsedYear = Number(cycleYearInput);
      const res = await fetch("/api/exam/blueprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "draft",
          examName: trimmed,
          cycleYear: Number.isInteger(parsedYear) ? parsedYear : undefined,
          sourceUrl: sourceUrlInput.trim() || undefined,
          notificationText: notificationInput.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        draft?: DraftPreviewState;
        error?: string;
      };
      if (!res.ok || !data.draft) {
        throw new Error(data.error || `Failed to draft blueprint (${res.status})`);
      }
      setDraftPreview(data.draft);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to generate draft blueprint."
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmAndSaveDraft() {
    if (!draftPreview) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/exam/blueprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirm",
          draft: draftPreview,
          profile: draftPreview.profile,
          nodes: draftPreview.nodes,
          edges: draftPreview.edges,
        }),
      });
      const data = (await res.json()) as {
        profile?: ExamProfile;
        error?: string;
      };
      if (!res.ok || !data.profile) {
        throw new Error(
          data.error || `Failed to confirm blueprint (${res.status})`
        );
      }
      onSaved(data.profile);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save blueprint."
      );
    } finally {
      setBusy(false);
    }
  }

  const draftConfig = draftPreview
    ? parseProfileConfig(draftPreview.profile)
    : null;

  return (
    <div className="space-y-4 text-[#1c1917]">
        {/* Workflow Switcher */}
        <div
          role="tablist"
          aria-label="Blueprint setup workflow"
          className="grid grid-cols-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-1"
        >
          <button
            type="button"
            role="tab"
            disabled={!activeProfile}
            aria-selected={workflow === "edit"}
            onClick={() => setWorkflow("edit")}
            className={`rounded-lg py-2 text-xs font-semibold transition-colors disabled:opacity-40 ${
              workflow === "edit"
                ? "bg-white text-[#1c1917] shadow-2xs"
                : "text-[#57534e]"
            }`}
          >
            Edit Active Exam &amp; Part B Templates
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workflow === "draft"}
            onClick={() => setWorkflow("draft")}
            className={`rounded-lg py-2 text-xs font-semibold transition-colors ${
              workflow === "draft"
                ? "bg-white text-[#1c1917] shadow-2xs"
                : "text-[#57534e]"
            }`}
          >
            Draft New Exam Blueprint (Human-in-the-Loop)
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-700" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* WORKFLOW 1: EDIT CURRENT PROFILE & PART B TEMPLATES */}
        {workflow === "edit" && activeProfile && (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-[11px] font-semibold text-[#57534e]">
                  Exam Date
                </label>
                <input
                  type="date"
                  value={editExamDate}
                  onChange={(e) => setEditExamDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#57534e]">
                  Application Deadline
                </label>
                <input
                  type="date"
                  value={editDeadline}
                  onChange={(e) => setEditDeadline(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#57534e]">
                  Daily Target (min)
                </label>
                <input
                  type="number"
                  min={15}
                  max={600}
                  value={editConfig.daily_target_minutes ?? 90}
                  onChange={(e) =>
                    setEditConfig((prev) => ({
                      ...prev,
                      daily_target_minutes: Number(e.target.value) || 90,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
            </div>

            {/* Part A Scoring & Unanswered Penalty */}
            <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5 space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
                Part A Scoring &amp; Penalty Rules
              </h3>
              <div className="grid gap-3 sm:grid-cols-4">
                <div>
                  <label className="block text-[11px] text-[#57534e]">
                    Correct (+)
                  </label>
                  <input
                    type="number"
                    step={0.25}
                    value={editConfig.correct_marks}
                    onChange={(e) =>
                      setEditConfig((prev) => ({
                        ...prev,
                        correct_marks: Number(e.target.value) || 0,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#57534e]">
                    Wrong Penalty (-)
                  </label>
                  <input
                    type="number"
                    step={0.05}
                    value={editConfig.wrong_penalty}
                    onChange={(e) =>
                      setEditConfig((prev) => ({
                        ...prev,
                        wrong_penalty: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#9a3412]">
                    Unanswered Penalty (-)
                  </label>
                  <input
                    type="number"
                    step={0.05}
                    value={editConfig.unanswered_penalty}
                    onChange={(e) =>
                      setEditConfig((prev) => ({
                        ...prev,
                        unanswered_penalty: Math.max(
                          0,
                          Number(e.target.value) || 0
                        ),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#57534e]">
                    Duration (min)
                  </label>
                  <input
                    type="number"
                    value={editConfig.duration_minutes}
                    onChange={(e) =>
                      setEditConfig((prev) => ({
                        ...prev,
                        duration_minutes: Math.max(
                          10,
                          Number(e.target.value) || 60
                        ),
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Editable Part B Subjective Templates */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                  Editable Part B Subjective Templates
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    setEditConfig((prev) => ({
                      ...prev,
                      subjective_templates: addNewTemplate(
                        prev.subjective_templates ?? []
                      ),
                    }))
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-xs font-semibold text-[#0f766e] hover:bg-teal-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Template
                </button>
              </div>

              {(editConfig.subjective_templates ?? []).map((tpl, tplIdx) => (
                <div
                  key={tpl.id}
                  className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <input
                      type="text"
                      value={tpl.title}
                      onChange={(e) =>
                        setEditConfig((prev) => ({
                          ...prev,
                          subjective_templates: updateTemplateField(
                            prev.subjective_templates ?? [],
                            tplIdx,
                            { title: e.target.value }
                          ),
                        }))
                      }
                      aria-label="Template title"
                      className="min-w-0 flex-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-xs font-semibold"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setEditConfig((prev) => ({
                          ...prev,
                          subjective_templates: (
                            prev.subjective_templates ?? []
                          ).filter((_, idx) => idx !== tplIdx),
                        }))
                      }
                      aria-label="Remove template"
                      className="rounded p-1 text-[#57534e] hover:bg-rose-50 hover:text-rose-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-4">
                    <div>
                      <label className="block text-[10px] text-[#57534e]">
                        Questions
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={tpl.question_count}
                        onChange={(e) =>
                          setEditConfig((prev) => ({
                            ...prev,
                            subjective_templates: updateTemplateField(
                              prev.subjective_templates ?? [],
                              tplIdx,
                              { question_count: Number(e.target.value) || 1 }
                            ),
                          }))
                        }
                        className="mt-0.5 w-full rounded border border-[#e5dfd5] px-2 py-1 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#57534e]">
                        Marks / Q
                      </label>
                      <input
                        type="number"
                        step={0.5}
                        min={1}
                        value={tpl.marks_per_question}
                        onChange={(e) =>
                          setEditConfig((prev) => ({
                            ...prev,
                            subjective_templates: updateTemplateField(
                              prev.subjective_templates ?? [],
                              tplIdx,
                              {
                                marks_per_question: Number(e.target.value) || 0,
                              }
                            ),
                          }))
                        }
                        className="mt-0.5 w-full rounded border border-[#e5dfd5] px-2 py-1 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#57534e]">
                        Total Marks
                      </label>
                      <div className="mt-1 font-mono text-xs font-semibold text-[#0f766e]">
                        {tpl.total_marks}
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#57534e]">
                        Word Limit
                      </label>
                      <input
                        type="number"
                        value={tpl.word_limit ?? ""}
                        placeholder="Optional"
                        onChange={(e) =>
                          setEditConfig((prev) => ({
                            ...prev,
                            subjective_templates: updateTemplateField(
                              prev.subjective_templates ?? [],
                              tplIdx,
                              {
                                word_limit: e.target.value
                                  ? Number(e.target.value)
                                  : undefined,
                              }
                            ),
                          }))
                        }
                        className="mt-0.5 w-full rounded border border-[#e5dfd5] px-2 py-1 font-mono text-xs"
                      />
                    </div>
                  </div>

                  {/* Rubric Criteria */}
                  <div className="space-y-1.5 border-t border-[#e5dfd5] pt-2">
                    <div className="flex items-center justify-between text-[11px] font-medium text-[#57534e]">
                      <span>Rubric Criteria</span>
                      <button
                        type="button"
                        onClick={() =>
                          setEditConfig((prev) => ({
                            ...prev,
                            subjective_templates: updateTemplateField(
                              prev.subjective_templates ?? [],
                              tplIdx,
                              {
                                rubric: [
                                  ...tpl.rubric,
                                  {
                                    key: `crit_${tpl.rubric.length + 1}`,
                                    label: "New Criterion",
                                    max_marks: 2,
                                    description: "Describe grading expectation",
                                  },
                                ],
                              }
                            ),
                          }))
                        }
                        className="text-[#0f766e] hover:underline"
                      >
                        + Add Criterion
                      </button>
                    </div>

                    {tpl.rubric.map((crit, critIdx) => (
                      <div
                        key={`${crit.key}-${critIdx}`}
                        className="flex flex-wrap items-center gap-2 text-xs"
                      >
                        <input
                          type="text"
                          value={crit.label}
                          onChange={(e) =>
                            setEditConfig((prev) => ({
                              ...prev,
                              subjective_templates: updateCriterionField(
                                prev.subjective_templates ?? [],
                                tplIdx,
                                critIdx,
                                { label: e.target.value }
                              ),
                            }))
                          }
                          className="w-40 rounded border border-[#e5dfd5] px-2 py-1 text-xs"
                        />
                        <input
                          type="number"
                          step={0.5}
                          value={crit.max_marks}
                          onChange={(e) =>
                            setEditConfig((prev) => ({
                              ...prev,
                              subjective_templates: updateCriterionField(
                                prev.subjective_templates ?? [],
                                tplIdx,
                                critIdx,
                                { max_marks: Number(e.target.value) || 0 }
                              ),
                            }))
                          }
                          className="w-16 rounded border border-[#e5dfd5] px-2 py-1 font-mono text-xs"
                        />
                        <input
                          type="text"
                          value={crit.description}
                          onChange={(e) =>
                            setEditConfig((prev) => ({
                              ...prev,
                              subjective_templates: updateCriterionField(
                                prev.subjective_templates ?? [],
                                tplIdx,
                                critIdx,
                                { description: e.target.value }
                              ),
                            }))
                          }
                          className="min-w-0 flex-1 rounded border border-[#e5dfd5] px-2 py-1 text-xs"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#e5dfd5] bg-white px-4 py-2 text-xs font-medium text-[#57534e]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveEditConfig}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>Save Exam Settings</span>
              </button>
            </div>
          </div>
        )}

        {/* WORKFLOW 2: DRAFT NEW EXAM BLUEPRINT (HUMAN-IN-THE-LOOP) */}
        {workflow === "draft" && (
          <div className="space-y-4">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-[#57534e]">
                Quick Exam Presets
              </label>
              <div className="flex flex-wrap gap-1.5">
                {EXAM_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setExamNameInput(preset)}
                    className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[11px] font-medium text-[#1c1917] hover:border-[#9a3412]/50 hover:bg-[#fff7ed]"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-[#57534e]">
                  Exam Name *
                </label>
                <input
                  type="text"
                  value={examNameInput}
                  onChange={(e) => setExamNameInput(e.target.value)}
                  placeholder="e.g., UPSC CSE, RJS, JEE, NEET, GATE, CUET PG"
                  className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 text-xs focus:border-[#9a3412] focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#57534e]">
                  Cycle Year
                </label>
                <input
                  type="number"
                  value={cycleYearInput}
                  onChange={(e) => setCycleYearInput(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 font-mono text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#57534e]">
                Official Notification URL (optional)
              </label>
              <input
                type="url"
                value={sourceUrlInput}
                onChange={(e) => setSourceUrlInput(e.target.value)}
                placeholder="https://..."
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 text-xs focus:border-[#9a3412] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#57534e]">
                Paste Official Notification / Syllabus Brochure (optional)
              </label>
              <textarea
                rows={4}
                value={notificationInput}
                onChange={(e) => setNotificationInput(e.target.value)}
                placeholder="Paste official dates, marking rules, negative marking, or section syllabus to mark extracted fields as Official instead of AI-Inferred..."
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5 text-xs focus:border-[#9a3412] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={handleGenerateDraft}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>Generate Draft Blueprint</span>
              </button>
            </div>

            {/* Human-in-the-Loop Draft Review Panel */}
            {draftPreview && draftConfig && (
              <div className="space-y-4 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] pb-2.5">
                  <div>
                    <h3 className="flex items-center gap-1.5 font-serif text-sm font-semibold text-[#1c1917]">
                      <FileCheck2 className="h-4 w-4 text-[#0f766e]" />
                      Draft Blueprint Preview — Review Before Saving
                    </h3>
                    <p className="text-[11px] text-[#57534e]">
                      Fields tagged{" "}
                      <strong className="text-[#0f766e]">Official</strong> came
                      from your official text/URL;{" "}
                      <strong className="text-[#9a3412]">AI-Inferred</strong>{" "}
                      fields should be verified before committing.
                    </p>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#57534e]">
                        Exam Title
                      </span>
                      <ProvenancePill
                        status={draftPreview.field_provenance.name}
                      />
                    </div>
                    <input
                      type="text"
                      value={draftPreview.profile.name}
                      onChange={(e) =>
                        setDraftPreview((prev) =>
                          prev
                            ? {
                                ...prev,
                                profile: { ...prev.profile, name: e.target.value },
                              }
                            : prev
                        )
                      }
                      className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#57534e]">
                        Conducting Body
                      </span>
                      <ProvenancePill
                        status={draftPreview.field_provenance.conducting_body}
                      />
                    </div>
                    <input
                      type="text"
                      value={draftPreview.profile.conducting_body}
                      onChange={(e) =>
                        setDraftPreview((prev) =>
                          prev
                            ? {
                                ...prev,
                                profile: {
                                  ...prev.profile,
                                  conducting_body: e.target.value,
                                },
                              }
                            : prev
                        )
                      }
                      className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#57534e]">
                        Exam Date
                      </span>
                      <ProvenancePill
                        status={draftPreview.field_provenance.exam_date}
                      />
                    </div>
                    <input
                      type="date"
                      value={draftPreview.profile.exam_date ?? ""}
                      onChange={(e) =>
                        setDraftPreview((prev) =>
                          prev
                            ? {
                                ...prev,
                                profile: {
                                  ...prev.profile,
                                  exam_date: e.target.value || null,
                                },
                              }
                            : prev
                        )
                      }
                      className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#57534e]">
                        Application Deadline
                      </span>
                      <ProvenancePill
                        status={
                          draftPreview.field_provenance.application_deadline
                        }
                      />
                    </div>
                    <input
                      type="date"
                      value={draftPreview.profile.application_deadline ?? ""}
                      onChange={(e) =>
                        setDraftPreview((prev) =>
                          prev
                            ? {
                                ...prev,
                                profile: {
                                  ...prev.profile,
                                  application_deadline: e.target.value || null,
                                },
                              }
                            : prev
                        )
                      }
                      className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#57534e]">
                        Duration (min) &amp; Total Marks
                      </span>
                      <ProvenancePill
                        status={draftPreview.field_provenance.duration_minutes}
                      />
                    </div>
                    <div className="mt-1 grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        aria-label="Draft duration minutes"
                        value={draftConfig.duration_minutes}
                        onChange={(e) =>
                          setDraftPreview((prev) => {
                            if (!prev) return prev;
                            const nextCfg: ExamConfig = {
                              ...draftConfig,
                              duration_minutes: Math.max(
                                10,
                                Number(e.target.value) || 60
                              ),
                            };
                            return {
                              ...prev,
                              profile: {
                                ...prev.profile,
                                config: nextCfg,
                                config_json: JSON.stringify(nextCfg),
                              },
                            };
                          })
                        }
                        className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2 py-1.5 font-mono text-xs"
                      />
                      <input
                        type="number"
                        aria-label="Draft total marks"
                        value={draftConfig.total_marks}
                        onChange={(e) =>
                          setDraftPreview((prev) => {
                            if (!prev) return prev;
                            const nextCfg: ExamConfig = {
                              ...draftConfig,
                              total_marks: Math.max(
                                1,
                                Number(e.target.value) || 100
                              ),
                            };
                            return {
                              ...prev,
                              profile: {
                                ...prev.profile,
                                config: nextCfg,
                                config_json: JSON.stringify(nextCfg),
                              },
                            };
                          })
                        }
                        className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2 py-1.5 font-mono text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#57534e]">
                        Correct (+) / Wrong (-)
                      </span>
                      <ProvenancePill
                        status={draftPreview.field_provenance.wrong_penalty}
                      />
                    </div>
                    <div className="mt-1 grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step={0.25}
                        aria-label="Draft correct marks"
                        value={draftConfig.correct_marks}
                        onChange={(e) =>
                          setDraftPreview((prev) => {
                            if (!prev) return prev;
                            const nextCfg: ExamConfig = {
                              ...draftConfig,
                              correct_marks: Number(e.target.value) || 1,
                            };
                            return {
                              ...prev,
                              profile: {
                                ...prev.profile,
                                config: nextCfg,
                                config_json: JSON.stringify(nextCfg),
                              },
                            };
                          })
                        }
                        className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2 py-1.5 font-mono text-xs"
                      />
                      <input
                        type="number"
                        step={0.05}
                        aria-label="Draft wrong penalty"
                        value={draftConfig.wrong_penalty}
                        onChange={(e) =>
                          setDraftPreview((prev) => {
                            if (!prev) return prev;
                            const nextCfg: ExamConfig = {
                              ...draftConfig,
                              wrong_penalty: Math.max(
                                0,
                                Number(e.target.value) || 0
                              ),
                            };
                            return {
                              ...prev,
                              profile: {
                                ...prev.profile,
                                config: nextCfg,
                                config_json: JSON.stringify(nextCfg),
                              },
                            };
                          })
                        }
                        className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2 py-1.5 font-mono text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#57534e]">
                        Unanswered Penalty
                      </span>
                      <ProvenancePill
                        status={
                          draftPreview.field_provenance.unanswered_penalty
                        }
                      />
                    </div>
                    <input
                      type="number"
                      step={0.05}
                      value={draftConfig.unanswered_penalty}
                      onChange={(e) =>
                        setDraftPreview((prev) => {
                          if (!prev) return prev;
                          const nextCfg: ExamConfig = {
                            ...draftConfig,
                            unanswered_penalty: Math.max(
                              0,
                              Number(e.target.value) || 0
                            ),
                          };
                          return {
                            ...prev,
                            profile: {
                              ...prev.profile,
                              config: nextCfg,
                              config_json: JSON.stringify(nextCfg),
                            },
                          };
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>

                {/* Drafted Learning Nodes Preview */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-[#57534e]">
                      Drafted Syllabus &amp; Competency Nodes (
                      {draftPreview.nodes.length})
                    </span>
                    <ProvenancePill
                      status={draftPreview.field_provenance.sections}
                    />
                  </div>
                  <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                    {draftPreview.nodes.map((n, idx) => (
                      <div
                        key={n.id}
                        className="flex items-center gap-2 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                      >
                        <input
                          type="text"
                          value={n.title}
                          onChange={(e) =>
                            setDraftPreview((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    nodes: prev.nodes.map((node, j) =>
                                      j === idx
                                        ? { ...node, title: e.target.value }
                                        : node
                                    ),
                                  }
                                : prev
                            )
                          }
                          className="min-w-0 flex-1 bg-transparent font-medium text-[#1c1917] focus:outline-none"
                        />
                        <span className="shrink-0 font-mono text-[10px] text-[#57534e]">
                          {Math.round(n.exam_weightage)}% · {n.kind}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleConfirmAndSaveDraft}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0d5f59] disabled:opacity-60"
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    <span>Confirm &amp; Save Blueprint to SQLite</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
  );
}
