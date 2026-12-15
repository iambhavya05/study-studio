"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileUp,
  Globe,
  Layers,
  Loader2,
  Plus,
  Rocket,
  Sliders,
  Sparkles,
  Trash2,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import { ExamTimelineStrip } from "./ExamTimelineStrip";
import { STUDY_DOMAINS } from "@/lib/domains";
import type { DomainCategory, Subject } from "@/lib/types";
import type {
  GateRules,
  GoalTrack,
  MilestoneBadgeType,
  PartialCreditRule,
  QuestionModality,
  ScaleTransform,
  ScoringRules,
  StageKind,
  TimerMode,
} from "@/types/study-studio-v6";

export interface ExamPrepWizardModalProps {
  open: boolean;
  onClose: () => void;
  existingSubjects?: Subject[];
  onCreated?: (track: GoalTrack) => void;
}

interface WizardMilestoneDraft {
  title: string;
  event_date: string;
  date_end: string | null;
  badge_type: MilestoneBadgeType;
  stage_index: number | null;
}

interface WizardSubjectMapping {
  mode: "create" | "link" | "none";
  existing_subject_id: string | null;
  new_subject_title: string;
  new_subject_objective: string;
  domain_category: DomainCategory;
  is_current_affairs: boolean;
  syllabus_excerpt: string;
}

interface WizardSectionDraft {
  title: string;
  modalities: QuestionModality[];
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes: number | null;
  scoring_rules: ScoringRules;
  is_optional: boolean;
  is_exempt: boolean;
  subject_mapping: WizardSubjectMapping;
}

interface WizardStageDraft {
  title: string;
  stage_kind: StageKind;
  stage_date: string | null;
  duration_minutes: number | null;
  timer_mode: TimerMode;
  gate_rules: GateRules;
  sections: WizardSectionDraft[];
}

interface WizardBlueprint {
  examName: string;
  objectiveStatement: string;
  targetDate: string | null;
  dailyMinutes: number;
  includeCurrentAffairs: boolean;
  currentAffairsConfig: {
    window_start: string | null;
    window_end: string | null;
    themes: string[];
    publications: string[];
    cadence: "daily" | "weekly" | "monthly";
  };
  stages: WizardStageDraft[];
  milestones: WizardMilestoneDraft[];
  extractedNotes: string[];
  sourceSummary?: {
    sourceUrl: string | null;
    extractedChars: number;
    parserMode: "ai" | "deterministic";
  };
}

const STAGE_KINDS: { value: StageKind; label: string }[] = [
  { value: "objective", label: "Objective" },
  { value: "subjective", label: "Subjective / Written" },
  { value: "hybrid", label: "Hybrid (Objective + Subjective)" },
  { value: "adaptive", label: "Adaptive Modules" },
  { value: "language_multimodal", label: "Language Multimodal" },
  { value: "oral_viva", label: "Oral / Interview / Viva" },
  { value: "practical_training", label: "Practical / Clinical" },
];

const TIMER_MODES: { value: TimerMode; label: string }[] = [
  { value: "combined", label: "Combined Stage Timer" },
  { value: "strict_sectional_lock", label: "Strict Sectional Lock" },
  { value: "per_module_adaptive", label: "Per-Module Adaptive" },
  { value: "multi_day_periods", label: "Multi-Day Periods" },
  { value: "untimed_log", label: "Untimed Log" },
];

const MODALITIES: { value: QuestionModality; label: string }[] = [
  { value: "mcq_single", label: "MCQ Single Choice" },
  { value: "mcq_multi_partial", label: "MCQ Multi-Correct" },
  { value: "numerical_tolerance", label: "Numerical / Tolerance" },
  { value: "passage_case_set", label: "Passage / Case Set" },
  { value: "matrix_match", label: "Matrix / Column Match" },
  { value: "written_short", label: "Written Short Answer" },
  { value: "written_essay", label: "Written Essay" },
  { value: "listening_audio", label: "Listening Audio" },
  { value: "speaking_recorded", label: "Speaking Recorded" },
  { value: "oral_interview_viva", label: "Oral Interview / Viva" },
];

const PARTIAL_CREDIT_RULES: { value: PartialCreditRule; label: string }[] = [
  { value: "all_or_nothing", label: "All or Nothing" },
  { value: "exact", label: "Exact Match" },
  { value: "subset_no_wrong", label: "Subset (No Wrong Option)" },
  { value: "proportional", label: "Proportional Partial Credit" },
];

const SCALE_TRANSFORMS: { value: ScaleTransform; label: string }[] = [
  { value: "raw", label: "Raw Marks" },
  { value: "scaled_band", label: "Scaled Band" },
  { value: "composite", label: "Composite Score" },
  { value: "percentile", label: "Percentile (0–100)" },
  { value: "stanine", label: "Stanine (1–9)" },
];

const MILESTONE_BADGES: { value: MilestoneBadgeType; label: string }[] = [
  { value: "official", label: "Official" },
  { value: "expected", label: "Expected" },
  { value: "milestone", label: "Milestone" },
  { value: "deliverable", label: "Deliverable" },
  { value: "personal", label: "Personal" },
];

function createEmptySection(examName: string, idx: number): WizardSectionDraft {
  const title = `Section ${idx + 1}`;
  return {
    title,
    modalities: ["mcq_single"],
    question_count: 25,
    marks_weight: 50,
    section_duration_minutes: null,
    scoring_rules: {
      correct_marks: 1,
      wrong_penalty: 0.25,
      blank_penalty: 0,
      partial_credit_rule: "all_or_nothing",
      numerical_tolerance: 0.01,
      is_qualifying_only: false,
      sectional_cutoff: null,
      exemption_threshold: null,
      scale_transform: "raw",
      scale_min: null,
      scale_max: null,
      adaptive_routing: null,
    },
    is_optional: false,
    is_exempt: false,
    subject_mapping: {
      mode: "create",
      existing_subject_id: null,
      new_subject_title: title,
      new_subject_objective: `Master ${title} for ${examName || "this exam"}.`,
      domain_category: "other",
      is_current_affairs: false,
      syllabus_excerpt: "",
    },
  };
}

function createEmptyStage(examName: string, idx: number): WizardStageDraft {
  const today = new Date().toISOString().slice(0, 10);
  return {
    title: `Stage ${idx + 1}`,
    stage_kind: "objective",
    stage_date: today,
    duration_minutes: 120,
    timer_mode: "combined",
    gate_rules: {
      qualifying_min_percent: null,
      shortlist_ratio: null,
      counts_toward_merit: true,
      exemption_threshold: null,
    },
    sections: [createEmptySection(examName, 0)],
  };
}

function ExamPrepWizardInner({
  onClose,
  existingSubjects,
  onCreated,
}: Omit<ExamPrepWizardModalProps, "open">) {
  const router = useRouter();
  const baseId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [fetchedSubjects, setFetchedSubjects] = useState<Subject[]>([]);
  const subjectsList =
    existingSubjects && existingSubjects.length > 0
      ? existingSubjects
      : fetchedSubjects;

  useEffect(() => {
    if (existingSubjects && existingSubjects.length > 0) {
      return;
    }
    let active = true;
    fetch("/api/subjects")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { subjects?: Subject[] } | null) => {
        if (active && Array.isArray(data?.subjects)) {
          setFetchedSubjects(data.subjects);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [existingSubjects]);

  // Step 1 state
  const [examName, setExamName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [brochureText, setBrochureText] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [showManualOverrides, setShowManualOverrides] = useState(false);
  const [manualStageCount, setManualStageCount] = useState(1);
  const [manualTimerMode, setManualTimerMode] =
    useState<TimerMode>("combined");
  const [manualIncludeCa, setManualIncludeCa] = useState(false);
  const [manualTargetDate, setManualTargetDate] = useState("");
  const [manualDailyMinutes, setManualDailyMinutes] = useState(120);
  const [manualCorrectMarks, setManualCorrectMarks] = useState(1);
  const [manualWrongPenalty, setManualWrongPenalty] = useState(0.25);

  const [drafting, setDrafting] = useState(false);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [blueprint, setBlueprint] = useState<WizardBlueprint | null>(null);

  // Step 2 & 3 interactive controls
  const [expandedGateStage, setExpandedGateStage] = useState<number | null>(
    null
  );
  const [activeStageIdx, setActiveStageIdx] = useState(0);
  const [themesText, setThemesText] = useState("");
  const [publicationsText, setPublicationsText] = useState("");
  const [newMilestoneTitle, setNewMilestoneTitle] = useState("");
  const [newMilestoneDate, setNewMilestoneDate] = useState("");
  const [newMilestoneBadge, setNewMilestoneBadge] =
    useState<MilestoneBadgeType>("milestone");

  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const urlHintId = `${baseId}-url-hint`;
  const manualPanelId = `${baseId}-manual-panel`;
  const caHintId = `${baseId}-ca-hint`;

  function applyBlueprint(bp: WizardBlueprint) {
    setBlueprint(bp);
    setThemesText((bp.currentAffairsConfig.themes || []).join(", "));
    setPublicationsText((bp.currentAffairsConfig.publications || []).join(", "));
    setActiveStageIdx(0);
    setExpandedGateStage(null);
  }

  async function handleDraftBlueprint(useAi = true) {
    if (
      !examName.trim() &&
      !sourceUrl.trim() &&
      !brochureText.trim() &&
      !selectedFile &&
      !showManualOverrides
    ) {
      setError(
        "Enter an exam/goal name, official URL, brochure text/PDF, or open manual settings."
      );
      return;
    }

    setDrafting(true);
    setError(null);
    setDraftNote(null);

    try {
      const manualConfig = {
        ...(showManualOverrides
          ? {
              stageCount: manualStageCount,
              timerMode: manualTimerMode,
              includeCurrentAffairs: manualIncludeCa,
              defaultScoring: {
                correct_marks: manualCorrectMarks,
                wrong_penalty: manualWrongPenalty,
                blank_penalty: 0,
              },
            }
          : {}),
        ...(manualTargetDate ? { targetDate: manualTargetDate } : {}),
        dailyMinutes: manualDailyMinutes,
      };

      let res: Response;
      if (selectedFile) {
        const fd = new FormData();
        fd.set("examName", examName.trim());
        fd.set("sourceUrl", sourceUrl.trim());
        fd.set("brochureText", brochureText.trim());
        fd.set("manualConfig", JSON.stringify(manualConfig));
        fd.set("useAi", useAi ? "true" : "false");
        fd.set("file", selectedFile);
        res = await fetch("/api/tracks/exam-blueprint", {
          method: "POST",
          body: fd,
        });
      } else {
        res = await fetch("/api/tracks/exam-blueprint", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            examName: examName.trim(),
            sourceUrl: sourceUrl.trim(),
            brochureText: brochureText.trim(),
            manualConfig,
            useAi,
          }),
        });
      }

      const data = (await res.json()) as {
        blueprint?: WizardBlueprint;
        usedAi?: boolean;
        error?: string;
      };
      if (!res.ok || !data.blueprint) {
        throw new Error(data.error || "Failed to synthesize exam blueprint.");
      }

      applyBlueprint(data.blueprint);
      const firstNotice = data.blueprint.extractedNotes?.[0];
      const baseNote = data.usedAi
        ? "Synthesized adaptive blueprint with AI — customize any stage, scoring formula, or subject below."
        : "Generated editable deterministic blueprint — customize any stage, scoring formula, or subject below.";
      setDraftNote(
        firstNotice && /scanned|url fetch|ocr|first 5/i.test(firstNotice)
          ? `${baseNote} (${firstNotice})`
          : baseNote
      );
      setStep(2);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to draft blueprint."
      );
    } finally {
      setDrafting(false);
    }
  }

  function handleStartBlankManual() {
    setError(null);
    const name = examName.trim() || "Custom Exam Track";
    const today = new Date().toISOString().slice(0, 10);
    const target = manualTargetDate || today;
    const stages = Array.from(
      { length: Math.max(1, Math.min(6, manualStageCount)) },
      (_, idx) => ({
        ...createEmptyStage(name, idx),
        timer_mode: manualTimerMode,
      })
    );
    applyBlueprint({
      examName: name,
      objectiveStatement: `Complete all stages and reach verified mastery for ${name}.`,
      targetDate: target,
      dailyMinutes: manualDailyMinutes,
      includeCurrentAffairs: manualIncludeCa,
      currentAffairsConfig: {
        window_start: manualIncludeCa ? today : null,
        window_end: manualIncludeCa ? target : null,
        themes: manualIncludeCa
          ? ["Policy & Governance", "Economy", "Science & Tech"]
          : [],
        publications: manualIncludeCa ? ["Primary Daily"] : [],
        cadence: "daily",
      },
      stages,
      milestones: [
        {
          title: `${name} Target Assessment`,
          event_date: target,
          date_end: null,
          badge_type: "expected",
          stage_index: 0,
        },
      ],
      extractedNotes: ["Created from clean manual primitive builder."],
    });
    setStep(2);
  }

  function updateStage(
    stageIdx: number,
    updater: (s: WizardStageDraft) => WizardStageDraft
  ) {
    setBlueprint((prev) => {
      if (!prev) return prev;
      const stages = prev.stages.map((st, idx) =>
        idx === stageIdx ? updater(st) : st
      );
      return { ...prev, stages };
    });
  }

  function moveStage(stageIdx: number, dir: -1 | 1) {
    setBlueprint((prev) => {
      if (!prev) return prev;
      const target = stageIdx + dir;
      if (target < 0 || target >= prev.stages.length) return prev;
      const stages = [...prev.stages];
      const [moved] = stages.splice(stageIdx, 1);
      stages.splice(target, 0, moved);
      return { ...prev, stages };
    });
  }

  function updateSection(
    stageIdx: number,
    secIdx: number,
    updater: (sec: WizardSectionDraft) => WizardSectionDraft
  ) {
    updateStage(stageIdx, (st) => ({
      ...st,
      sections: st.sections.map((sec, idx) =>
        idx === secIdx ? updater(sec) : sec
      ),
    }));
  }

  async function handleLaunchTrack() {
    if (!blueprint) return;
    if (!blueprint.examName.trim()) {
      setError("Exam track title is required.");
      return;
    }

    setLaunching(true);
    setError(null);

    try {
      const themes = themesText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const publications = publicationsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const payload = {
        track_type: "exam" as const,
        title: blueprint.examName.trim(),
        objective_statement: blueprint.objectiveStatement.trim(),
        target_date: blueprint.targetDate || null,
        daily_minutes: blueprint.dailyMinutes,
        config: {
          includeCurrentAffairs: blueprint.includeCurrentAffairs,
          currentAffairs: {
            ...blueprint.currentAffairsConfig,
            themes,
            publications,
          },
          sourceSummary: blueprint.sourceSummary ?? null,
        },
        stages: blueprint.stages.map((st, idx) => ({
          ...st,
          order_index: idx,
          sections: st.sections.map((sec, secIdx) => ({
            ...sec,
            order_index: secIdx,
          })),
        })),
        milestones: blueprint.milestones.map((m, idx) => ({
          ...m,
          order_index: idx,
        })),
      };

      const res = await fetch("/api/tracks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        track?: GoalTrack;
        error?: string;
      };
      if (!res.ok || !data.track) {
        throw new Error(data.error || "Failed to create exam track.");
      }

      const createdTrack = data.track;
      onClose();
      if (onCreated) {
        onCreated(createdTrack);
      } else {
        router.push(`/tracks/${createdTrack.id}`);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to launch exam track."
      );
    } finally {
      setLaunching(false);
    }
  }

  const stepTitles: { num: 1 | 2 | 3 | 4; label: string }[] = [
    { num: 1, label: "Source & Draft" },
    { num: 2, label: "Stages & CA" },
    { num: 3, label: "Scoring & Subjects" },
    { num: 4, label: "Review & Launch" },
  ];

  const currentStage =
    blueprint && blueprint.stages[activeStageIdx]
      ? blueprint.stages[activeStageIdx]
      : blueprint?.stages[0] ?? null;
  const resolvedActiveStageIdx =
    blueprint && blueprint.stages[activeStageIdx] ? activeStageIdx : 0;

  return (
    <div className="space-y-4">
      {/* Stepper bar */}
      <nav aria-label="Exam wizard steps" className="grid grid-cols-4 gap-1.5">
        {stepTitles.map((s) => {
          const isCurrent = step === s.num;
          const isAccessible = s.num === 1 || blueprint !== null;
          return (
            <button
              key={s.num}
              type="button"
              disabled={!isAccessible}
              aria-current={isCurrent ? "step" : undefined}
              onClick={() => isAccessible && setStep(s.num)}
              className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-45 ${
                isCurrent
                  ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                  : step > s.num
                    ? "border-teal-200 bg-teal-50/70 text-[#0f766e]"
                    : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
              }`}
            >
              <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-white text-[10px] font-bold text-[#1c1917]">
                {s.num}
              </span>
              <span className="hidden truncate sm:inline">{s.label}</span>
            </button>
          );
        })}
      </nav>

      {draftNote && (
        <div
          role="status"
          className="rounded-lg border border-teal-200 bg-teal-50/80 px-3 py-2 text-xs text-[#0f766e]"
        >
          {draftNote}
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

      {/* STEP 1 */}
      {step === 1 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={`${baseId}-exam-name`}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Exam / Certification Name
              </label>
              <input
                id={`${baseId}-exam-name`}
                type="text"
                value={examName}
                onChange={(e) => setExamName(e.target.value)}
                placeholder="e.g., Bar Exam, Medical Licensing, Cloud Architect, Civil Services"
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor={`${baseId}-target-date`}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Target Date
                </label>
                <input
                  id={`${baseId}-target-date`}
                  type="date"
                  value={manualTargetDate}
                  onChange={(e) => setManualTargetDate(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor={`${baseId}-daily-mins`}
                  className="mb-1 block text-xs font-semibold text-[#1c1917]"
                >
                  Daily Mins
                </label>
                <input
                  id={`${baseId}-daily-mins`}
                  type="number"
                  min={15}
                  max={720}
                  value={manualDailyMinutes}
                  onChange={(e) =>
                    setManualDailyMinutes(Number(e.target.value) || 120)
                  }
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-2 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor={`${baseId}-source-url`}
              className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[#1c1917]"
            >
              <Globe className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              Official Notification / Brochure URLs (Optional)
            </label>
            <textarea
              id={`${baseId}-source-url`}
              rows={2}
              aria-describedby={urlHintId}
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder={"https://example.org/exam-notification\nhttps://example.org/syllabus"}
              className="w-full resize-y rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
            />
            <p id={urlHintId} className="mt-1 text-[11px] text-[#57534e]">
              Enter one or up to 5 public URLs (newline or comma separated) — safely extracted server-side to infer stages, timers, negative marking, and subjects.
            </p>
          </div>

          <div className="space-y-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={`${baseId}-brochure-text`}
                className="text-xs font-semibold text-[#1c1917]"
              >
                Brochure / Exam Pattern / Syllabus Text or File
              </label>

              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  id={`${baseId}-brochure-file`}
                  type="file"
                  accept=".pdf,.docx,.txt,.md,.markdown"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setSelectedFile(f);
                  }}
                  className="sr-only"
                  tabIndex={-1}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                >
                  <FileUp className="h-3.5 w-3.5 text-[#9a3412]" />
                  {selectedFile ? selectedFile.name : "Upload PDF / DOCX / TXT"}
                </button>
                {selectedFile && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFile(null);
                      if (fileInputRef.current) fileInputRef.current.value = "";
                    }}
                    className="rounded-md px-2 py-1 text-xs text-[#57534e] hover:bg-rose-50 hover:text-rose-700"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>

            <textarea
              id={`${baseId}-brochure-text`}
              rows={4}
              value={brochureText}
              onChange={(e) => setBrochureText(e.target.value)}
              placeholder="Paste exam stages, section weights, negative marking rules, qualifying cutoffs, adaptive modules, oral viva, or current affairs notes..."
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
            />
          </div>

          <div className="rounded-xl border border-[#e5dfd5] bg-white">
            <button
              type="button"
              aria-expanded={showManualOverrides}
              aria-controls={manualPanelId}
              onClick={() => setShowManualOverrides((v) => !v)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-[#1c1917] hover:bg-[#faf8f5]"
            >
              <span className="inline-flex items-center gap-2">
                <Sliders className="h-3.5 w-3.5 text-[#9a3412]" />
                Manual Pattern Overrides (Optional)
              </span>
              {showManualOverrides ? (
                <ChevronUp className="h-4 w-4 text-[#57534e]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#57534e]" />
              )}
            </button>
            {showManualOverrides && (
              <div
                id={manualPanelId}
                className="grid grid-cols-1 gap-3 border-t border-[#e5dfd5] p-3.5 sm:grid-cols-2"
              >
                <div>
                  <label
                    htmlFor={`${baseId}-manual-stages`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Number of Stages
                  </label>
                  <input
                    id={`${baseId}-manual-stages`}
                    type="number"
                    min={1}
                    max={6}
                    value={manualStageCount}
                    onChange={(e) =>
                      setManualStageCount(
                        Math.max(1, Math.min(6, Number(e.target.value) || 1))
                      )
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-manual-timer`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Default Timer Mode
                  </label>
                  <select
                    id={`${baseId}-manual-timer`}
                    value={manualTimerMode}
                    onChange={(e) =>
                      setManualTimerMode(e.target.value as TimerMode)
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                  >
                    {TIMER_MODES.map((tm) => (
                      <option key={tm.value} value={tm.value}>
                        {tm.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-manual-correct`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Correct Marks
                  </label>
                  <input
                    id={`${baseId}-manual-correct`}
                    type="number"
                    step="0.25"
                    value={manualCorrectMarks}
                    onChange={(e) =>
                      setManualCorrectMarks(Number(e.target.value) || 1)
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-manual-wrong`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Wrong Penalty
                  </label>
                  <input
                    id={`${baseId}-manual-wrong`}
                    type="number"
                    min={0}
                    step="0.05"
                    value={manualWrongPenalty}
                    onChange={(e) =>
                      setManualWrongPenalty(Math.max(0, Number(e.target.value) || 0))
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                  />
                </div>
                <div className="flex items-center gap-2 sm:col-span-2">
                  <input
                    id={`${baseId}-manual-ca`}
                    type="checkbox"
                    checked={manualIncludeCa}
                    onChange={(e) => setManualIncludeCa(e.target.checked)}
                    className="h-4 w-4 rounded border-[#d6cbbd] accent-[#9a3412]"
                  />
                  <label
                    htmlFor={`${baseId}-manual-ca`}
                    className="text-xs font-medium text-[#1c1917]"
                  >
                    Include temporal Current Affairs Calendar stream
                  </label>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={handleStartBlankManual}
              className="rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              Start Blank Manual Structure
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={drafting}
                onClick={() => handleDraftBlueprint(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-xs font-semibold text-[#1c1917] hover:bg-[#f3efe9] disabled:opacity-50"
              >
                <Layers className="h-3.5 w-3.5 text-[#9a3412]" />
                Deterministic Draft
              </button>
              <button
                type="button"
                disabled={drafting}
                onClick={() => handleDraftBlueprint(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524] disabled:opacity-50"
              >
                {drafting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                )}
                Draft Blueprint
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2 */}
      {step === 2 && blueprint && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor={`${baseId}-bp-title`}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Track Title
              </label>
              <input
                id={`${baseId}-bp-title`}
                type="text"
                value={blueprint.examName}
                onChange={(e) =>
                  setBlueprint({ ...blueprint, examName: e.target.value })
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-sm text-[#1c1917]"
              />
            </div>
            <div>
              <label
                htmlFor={`${baseId}-bp-target`}
                className="mb-1 block text-xs font-semibold text-[#1c1917]"
              >
                Target Date
              </label>
              <input
                id={`${baseId}-bp-target`}
                type="date"
                value={blueprint.targetDate || ""}
                onChange={(e) =>
                  setBlueprint({
                    ...blueprint,
                    targetDate: e.target.value || null,
                  })
                }
                className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor={`${baseId}-bp-obj`}
              className="mb-1 block text-xs font-semibold text-[#1c1917]"
            >
              Concrete Goal Statement
            </label>
            <textarea
              id={`${baseId}-bp-obj`}
              rows={2}
              value={blueprint.objectiveStatement}
              onChange={(e) =>
                setBlueprint({
                  ...blueprint,
                  objectiveStatement: e.target.value,
                })
              }
              className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs text-[#1c1917]"
            />
          </div>

          {/* Stages Editor */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#78716c]">
                Stage Pipeline ({blueprint.stages.length})
              </h2>
              <button
                type="button"
                onClick={() =>
                  setBlueprint((prev) =>
                    prev
                      ? {
                          ...prev,
                          stages: [
                            ...prev.stages,
                            createEmptyStage(prev.examName, prev.stages.length),
                          ],
                        }
                      : prev
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
              >
                <Plus className="h-3 w-3" />
                Add Stage
              </button>
            </div>

            {blueprint.stages.map((st, sIdx) => {
              const gateOpen = expandedGateStage === sIdx;
              const gatePanelId = `${baseId}-gate-${sIdx}`;
              return (
                <div
                  key={`stage-${sIdx}`}
                  className="space-y-2.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#9a3412]">
                      Stage {sIdx + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={sIdx === 0}
                        onClick={() => moveStage(sIdx, -1)}
                        aria-label={`Move stage ${sIdx + 1} up`}
                        className="rounded p-1 text-[#57534e] hover:bg-white disabled:opacity-40"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={sIdx === blueprint.stages.length - 1}
                        onClick={() => moveStage(sIdx, 1)}
                        aria-label={`Move stage ${sIdx + 1} down`}
                        className="rounded p-1 text-[#57534e] hover:bg-white disabled:opacity-40"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      {blueprint.stages.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setBlueprint((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    stages: prev.stages.filter(
                                      (_, i) => i !== sIdx
                                    ),
                                  }
                                : prev
                            )
                          }
                          aria-label={`Remove stage ${sIdx + 1}`}
                          className="rounded p-1 text-[#57534e] hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`${baseId}-st-title-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Stage Title
                      </label>
                      <input
                        id={`${baseId}-st-title-${sIdx}`}
                        type="text"
                        value={st.title}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            title: e.target.value,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-st-kind-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Stage Kind
                      </label>
                      <select
                        id={`${baseId}-st-kind-${sIdx}`}
                        value={st.stage_kind}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            stage_kind: e.target.value as StageKind,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#1c1917]"
                      >
                        {STAGE_KINDS.map((k) => (
                          <option key={k.value} value={k.value}>
                            {k.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-st-timer-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Timer Mode
                      </label>
                      <select
                        id={`${baseId}-st-timer-${sIdx}`}
                        value={st.timer_mode}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            timer_mode: e.target.value as TimerMode,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#1c1917]"
                      >
                        {TIMER_MODES.map((tm) => (
                          <option key={tm.value} value={tm.value}>
                            {tm.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-st-date-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Stage Date
                      </label>
                      <input
                        id={`${baseId}-st-date-${sIdx}`}
                        type="date"
                        value={st.stage_date || ""}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            stage_date: e.target.value || null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#1c1917]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-st-dur-${sIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Duration (min)
                      </label>
                      <input
                        id={`${baseId}-st-dur-${sIdx}`}
                        type="number"
                        min={5}
                        value={st.duration_minutes ?? ""}
                        onChange={(e) =>
                          updateStage(sIdx, (cur) => ({
                            ...cur,
                            duration_minutes: e.target.value
                              ? Number(e.target.value)
                              : null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs text-[#1c1917]"
                      />
                    </div>
                    <div className="flex items-end sm:col-span-2">
                      <button
                        type="button"
                        aria-expanded={gateOpen}
                        aria-controls={gatePanelId}
                        onClick={() =>
                          setExpandedGateStage(gateOpen ? null : sIdx)
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                      >
                        {gateOpen ? "Hide Gate Rules" : "Configure Gate Rules"}
                        {gateOpen ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {gateOpen && (
                    <div
                      id={gatePanelId}
                      className="grid grid-cols-1 gap-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5 sm:grid-cols-4"
                    >
                      <div>
                        <label
                          htmlFor={`${baseId}-gate-qual-${sIdx}`}
                          className="mb-1 block text-[11px] text-[#57534e]"
                        >
                          Qualifying Min %
                        </label>
                        <input
                          id={`${baseId}-gate-qual-${sIdx}`}
                          type="number"
                          min={0}
                          max={100}
                          value={st.gate_rules.qualifying_min_percent ?? ""}
                          onChange={(e) =>
                            updateStage(sIdx, (cur) => ({
                              ...cur,
                              gate_rules: {
                                ...cur.gate_rules,
                                qualifying_min_percent: e.target.value
                                  ? Number(e.target.value)
                                  : null,
                              },
                            }))
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-gate-short-${sIdx}`}
                          className="mb-1 block text-[11px] text-[#57534e]"
                        >
                          Shortlist Ratio (x)
                        </label>
                        <input
                          id={`${baseId}-gate-short-${sIdx}`}
                          type="number"
                          step="0.5"
                          min={0}
                          value={st.gate_rules.shortlist_ratio ?? ""}
                          onChange={(e) =>
                            updateStage(sIdx, (cur) => ({
                              ...cur,
                              gate_rules: {
                                ...cur.gate_rules,
                                shortlist_ratio: e.target.value
                                  ? Number(e.target.value)
                                  : null,
                              },
                            }))
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-gate-ex-${sIdx}`}
                          className="mb-1 block text-[11px] text-[#57534e]"
                        >
                          Exemption Threshold
                        </label>
                        <input
                          id={`${baseId}-gate-ex-${sIdx}`}
                          type="number"
                          min={0}
                          value={st.gate_rules.exemption_threshold ?? ""}
                          onChange={(e) =>
                            updateStage(sIdx, (cur) => ({
                              ...cur,
                              gate_rules: {
                                ...cur.gate_rules,
                                exemption_threshold: e.target.value
                                  ? Number(e.target.value)
                                  : null,
                              },
                            }))
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div className="flex items-center gap-2 pt-4">
                        <input
                          id={`${baseId}-gate-merit-${sIdx}`}
                          type="checkbox"
                          checked={st.gate_rules.counts_toward_merit !== false}
                          onChange={(e) =>
                            updateStage(sIdx, (cur) => ({
                              ...cur,
                              gate_rules: {
                                ...cur.gate_rules,
                                counts_toward_merit: e.target.checked,
                              },
                            }))
                          }
                          className="h-4 w-4 accent-[#9a3412]"
                        />
                        <label
                          htmlFor={`${baseId}-gate-merit-${sIdx}`}
                          className="text-xs text-[#1c1917]"
                        >
                          Counts to Merit
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Current Affairs Stream Config */}
          <div className="space-y-2.5 rounded-xl border border-[#e5dfd5] bg-white p-3.5">
            <div className="flex items-center gap-2">
              <input
                id={`${baseId}-ca-toggle`}
                type="checkbox"
                aria-describedby={caHintId}
                checked={blueprint.includeCurrentAffairs}
                onChange={(e) =>
                  setBlueprint({
                    ...blueprint,
                    includeCurrentAffairs: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-[#d6cbbd] accent-[#0f766e]"
              />
              <label
                htmlFor={`${baseId}-ca-toggle`}
                className="text-xs font-semibold text-[#1c1917]"
              >
                Enable Temporal Current Affairs Calendar Stream
              </label>
            </div>
            <p id={caHintId} className="text-[11px] text-[#57534e]">
              Attaches a calendar-driven newspaper/digest Subject (`subject_mode: current_affairs`) with date-range testing and issue threads.
            </p>

            {blueprint.includeCurrentAffairs && (
              <div className="grid grid-cols-1 gap-2 border-t border-[#f3efe9] pt-2.5 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor={`${baseId}-ca-start`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Coverage Window Start
                  </label>
                  <input
                    id={`${baseId}-ca-start`}
                    type="date"
                    value={blueprint.currentAffairsConfig.window_start || ""}
                    onChange={(e) =>
                      setBlueprint({
                        ...blueprint,
                        currentAffairsConfig: {
                          ...blueprint.currentAffairsConfig,
                          window_start: e.target.value || null,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] px-2 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-ca-end`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Coverage Window End
                  </label>
                  <input
                    id={`${baseId}-ca-end`}
                    type="date"
                    value={blueprint.currentAffairsConfig.window_end || ""}
                    onChange={(e) =>
                      setBlueprint({
                        ...blueprint,
                        currentAffairsConfig: {
                          ...blueprint.currentAffairsConfig,
                          window_end: e.target.value || null,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] px-2 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-ca-cadence`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Digest Cadence
                  </label>
                  <select
                    id={`${baseId}-ca-cadence`}
                    value={blueprint.currentAffairsConfig.cadence}
                    onChange={(e) =>
                      setBlueprint({
                        ...blueprint,
                        currentAffairsConfig: {
                          ...blueprint.currentAffairsConfig,
                          cadence: e.target.value as
                            | "daily"
                            | "weekly"
                            | "monthly",
                        },
                      })
                    }
                    className="w-full rounded-lg border border-[#d6cbbd] px-2 py-1.5 text-xs"
                  >
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label
                    htmlFor={`${baseId}-ca-themes`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Custom Themes (comma-separated)
                  </label>
                  <input
                    id={`${baseId}-ca-themes`}
                    type="text"
                    value={themesText}
                    onChange={(e) => setThemesText(e.target.value)}
                    placeholder="Policy, Economy, Science & Tech, Environment"
                    className="w-full rounded-lg border border-[#d6cbbd] px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${baseId}-ca-pubs`}
                    className="mb-1 block text-[11px] font-medium text-[#57534e]"
                  >
                    Publications (comma-separated)
                  </label>
                  <input
                    id={`${baseId}-ca-pubs`}
                    type="text"
                    value={publicationsText}
                    onChange={(e) => setPublicationsText(e.target.value)}
                    placeholder="Primary Daily, Digest"
                    className="w-full rounded-lg border border-[#d6cbbd] px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Timeline Milestones */}
          <div className="space-y-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#1c1917]">
              <Calendar className="h-3.5 w-3.5 text-[#9a3412]" />
              Timeline Milestones ({blueprint.milestones.length})
            </div>
            <div className="space-y-1.5">
              {blueprint.milestones.map((m, idx) => (
                <div
                  key={`ms-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-[#faf8f5] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[#9a3412]">
                      {m.badge_type}
                    </span>
                    <span className="font-medium text-[#1c1917]">
                      {m.title}
                    </span>
                    <span className="text-[#57534e]">{m.event_date}</span>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove milestone ${m.title}`}
                    onClick={() =>
                      setBlueprint({
                        ...blueprint,
                        milestones: blueprint.milestones.filter(
                          (_, i) => i !== idx
                        ),
                      })
                    }
                    className="rounded p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-4">
              <div className="sm:col-span-2">
                <label
                  htmlFor={`${baseId}-ms-title`}
                  className="sr-only"
                >
                  New milestone title
                </label>
                <input
                  id={`${baseId}-ms-title`}
                  type="text"
                  value={newMilestoneTitle}
                  onChange={(e) => setNewMilestoneTitle(e.target.value)}
                  placeholder="Milestone title (e.g., Form deadline)"
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor={`${baseId}-ms-date`} className="sr-only">
                  Milestone date
                </label>
                <input
                  id={`${baseId}-ms-date`}
                  type="date"
                  value={newMilestoneDate}
                  onChange={(e) => setNewMilestoneDate(e.target.value)}
                  className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                />
              </div>
              <div className="flex gap-1.5">
                <select
                  aria-label="Milestone badge type"
                  value={newMilestoneBadge}
                  onChange={(e) =>
                    setNewMilestoneBadge(e.target.value as MilestoneBadgeType)
                  }
                  className="flex-1 rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                >
                  {MILESTONE_BADGES.map((b) => (
                    <option key={b.value} value={b.value}>
                      {b.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    if (!newMilestoneTitle.trim() || !newMilestoneDate) return;
                    setBlueprint({
                      ...blueprint,
                      milestones: [
                        ...blueprint.milestones,
                        {
                          title: newMilestoneTitle.trim(),
                          event_date: newMilestoneDate,
                          date_end: null,
                          badge_type: newMilestoneBadge,
                          stage_index: null,
                        },
                      ],
                    });
                    setNewMilestoneTitle("");
                    setNewMilestoneDate("");
                  }}
                  className="rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-between border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524]"
            >
              Sections &amp; Scoring
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 3 */}
      {step === 3 && blueprint && currentStage && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {blueprint.stages.map((st, idx) => (
                <button
                  key={`tab-st-${idx}`}
                  type="button"
                  aria-pressed={resolvedActiveStageIdx === idx}
                  onClick={() => setActiveStageIdx(idx)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                    resolvedActiveStageIdx === idx
                      ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                      : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                  }`}
                >
                  {idx + 1}. {st.title} ({st.sections.length})
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                updateStage(resolvedActiveStageIdx, (st) => ({
                  ...st,
                  sections: [
                    ...st.sections,
                    createEmptySection(blueprint.examName, st.sections.length),
                  ],
                }))
              }
              className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
            >
              <Plus className="h-3 w-3" />
              Add Section
            </button>
          </div>

          <div className="space-y-3">
            {currentStage.sections.map((sec, secIdx) => {
              const sr = sec.scoring_rules;
              const map = sec.subject_mapping;
              return (
                <div
                  key={`sec-${resolvedActiveStageIdx}-${secIdx}`}
                  className="space-y-3 rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#1c1917]">
                      Section {secIdx + 1}: {sec.title}
                    </span>
                    {currentStage.sections.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Remove section ${sec.title}`}
                        onClick={() =>
                          updateStage(resolvedActiveStageIdx, (st) => ({
                            ...st,
                            sections: st.sections.filter((_, i) => i !== secIdx),
                          }))
                        }
                        className="rounded p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`${baseId}-sec-t-${secIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Section Title
                      </label>
                      <input
                        id={`${baseId}-sec-t-${secIdx}`}
                        type="text"
                        value={sec.title}
                        onChange={(e) =>
                          updateSection(resolvedActiveStageIdx, secIdx, (c) => ({
                            ...c,
                            title: e.target.value,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-sec-q-${secIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Questions
                      </label>
                      <input
                        id={`${baseId}-sec-q-${secIdx}`}
                        type="number"
                        min={1}
                        value={sec.question_count ?? ""}
                        onChange={(e) =>
                          updateSection(resolvedActiveStageIdx, secIdx, (c) => ({
                            ...c,
                            question_count: e.target.value
                              ? Number(e.target.value)
                              : null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-sec-w-${secIdx}`}
                        className="mb-1 block text-[11px] font-medium text-[#57534e]"
                      >
                        Max Marks / Weight
                      </label>
                      <input
                        id={`${baseId}-sec-w-${secIdx}`}
                        type="number"
                        step="0.5"
                        value={sec.marks_weight ?? ""}
                        onChange={(e) =>
                          updateSection(resolvedActiveStageIdx, secIdx, (c) => ({
                            ...c,
                            marks_weight: e.target.value
                              ? Number(e.target.value)
                              : null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6cbbd] bg-white px-2 py-1.5 text-xs"
                      />
                    </div>
                  </div>

                  {/* 10 Modalities */}
                  <fieldset className="space-y-1.5">
                    <legend className="text-[11px] font-semibold text-[#57534e]">
                      Question Modalities
                    </legend>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {MODALITIES.map((mod) => {
                        const checked = sec.modalities.includes(mod.value);
                        const modId = `${baseId}-mod-${secIdx}-${mod.value}`;
                        return (
                          <div
                            key={mod.value}
                            className="flex items-center gap-1.5 rounded border border-[#e5dfd5] bg-white px-2 py-1"
                          >
                            <input
                              id={modId}
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...sec.modalities, mod.value]
                                  : sec.modalities.filter(
                                      (m) => m !== mod.value
                                    );
                                updateSection(
                                  resolvedActiveStageIdx,
                                  secIdx,
                                  (c) => ({
                                    ...c,
                                    modalities:
                                      next.length > 0 ? next : ["mcq_single"],
                                  })
                                );
                              }}
                              className="h-3.5 w-3.5 accent-[#9a3412]"
                            />
                            <label
                              htmlFor={modId}
                              className="text-[11px] text-[#1c1917]"
                            >
                              {mod.label}
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </fieldset>

                  {/* Algebraic Scoring Formula */}
                  <div className="space-y-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5">
                    <div className="text-[11px] font-semibold text-[#9a3412]">
                      Algebraic Scoring &amp; Gate Rules
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-cor-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Correct Marks (+)
                        </label>
                        <input
                          id={`${baseId}-sc-cor-${secIdx}`}
                          type="number"
                          step="0.25"
                          value={sr.correct_marks}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  correct_marks: Number(e.target.value) || 0,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-wrg-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Wrong Penalty (-)
                        </label>
                        <input
                          id={`${baseId}-sc-wrg-${secIdx}`}
                          type="number"
                          min={0}
                          step="0.05"
                          value={sr.wrong_penalty}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  wrong_penalty: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-blk-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Blank Penalty (-)
                        </label>
                        <input
                          id={`${baseId}-sc-blk-${secIdx}`}
                          type="number"
                          min={0}
                          step="0.05"
                          value={sr.blank_penalty}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  blank_penalty: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-part-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Partial Credit Rule
                        </label>
                        <select
                          id={`${baseId}-sc-part-${secIdx}`}
                          value={sr.partial_credit_rule || "all_or_nothing"}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  partial_credit_rule: e.target
                                    .value as PartialCreditRule,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-1.5 py-1 text-xs"
                        >
                          {PARTIAL_CREDIT_RULES.map((p) => (
                            <option key={p.value} value={p.value}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-scale-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Scale Transform
                        </label>
                        <select
                          id={`${baseId}-sc-scale-${secIdx}`}
                          value={sr.scale_transform || "raw"}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  scale_transform: e.target
                                    .value as ScaleTransform,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-1.5 py-1 text-xs"
                        >
                          {SCALE_TRANSFORMS.map((st) => (
                            <option key={st.value} value={st.value}>
                              {st.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-cut-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Sectional Cutoff
                        </label>
                        <input
                          id={`${baseId}-sc-cut-${secIdx}`}
                          type="number"
                          step="0.5"
                          value={sr.sectional_cutoff ?? ""}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  sectional_cutoff: e.target.value
                                    ? Number(e.target.value)
                                    : null,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`${baseId}-sc-ex-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Exemption Threshold
                        </label>
                        <input
                          id={`${baseId}-sc-ex-${secIdx}`}
                          type="number"
                          step="0.5"
                          value={sr.exemption_threshold ?? ""}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                scoring_rules: {
                                  ...c.scoring_rules,
                                  exemption_threshold: e.target.value
                                    ? Number(e.target.value)
                                    : null,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        />
                      </div>
                      <div className="flex flex-col justify-center gap-1 pt-2">
                        <div className="flex items-center gap-1.5">
                          <input
                            id={`${baseId}-sc-qual-${secIdx}`}
                            type="checkbox"
                            checked={Boolean(sr.is_qualifying_only)}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  scoring_rules: {
                                    ...c.scoring_rules,
                                    is_qualifying_only: e.target.checked,
                                  },
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[#9a3412]"
                          />
                          <label
                            htmlFor={`${baseId}-sc-qual-${secIdx}`}
                            className="text-[11px] text-[#1c1917]"
                          >
                            Qualifying Only
                          </label>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            id={`${baseId}-sc-exempt-${secIdx}`}
                            type="checkbox"
                            checked={sec.is_exempt}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  is_exempt: e.target.checked,
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[#0f766e]"
                          />
                          <label
                            htmlFor={`${baseId}-sc-exempt-${secIdx}`}
                            className="text-[11px] text-[#1c1917]"
                          >
                            Pre-Exempt
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Subject Mapping */}
                  <div className="space-y-2 rounded-lg border border-[#e5dfd5] bg-white p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[#0f766e]">
                        Subject Workspace Mapping
                      </span>
                      <div className="flex items-center gap-1.5">
                        {(["create", "link", "none"] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            aria-pressed={map.mode === m}
                            onClick={() =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    mode: m,
                                    existing_subject_id:
                                      m === "link"
                                        ? c.subject_mapping.existing_subject_id ||
                                          subjectsList[0]?.id ||
                                          null
                                        : null,
                                  },
                                })
                              )
                            }
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                              map.mode === m
                                ? "border-[#0f766e] bg-teal-50 text-[#0f766e]"
                                : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                            }`}
                          >
                            {m === "create"
                              ? "Create New"
                              : m === "link"
                                ? "Link Existing"
                                : "None"}
                          </button>
                        ))}
                      </div>
                    </div>

                    {map.mode === "create" && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor={`${baseId}-sub-title-${secIdx}`}
                            className="mb-0.5 block text-[10px] text-[#57534e]"
                          >
                            New Subject Title
                          </label>
                          <input
                            id={`${baseId}-sub-title-${secIdx}`}
                            type="text"
                            value={map.new_subject_title}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    new_subject_title: e.target.value,
                                  },
                                })
                              )
                            }
                            className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`${baseId}-sub-dom-${secIdx}`}
                            className="mb-0.5 block text-[10px] text-[#57534e]"
                          >
                            Domain Lens
                          </label>
                          <select
                            id={`${baseId}-sub-dom-${secIdx}`}
                            value={map.domain_category}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    domain_category: e.target
                                      .value as DomainCategory,
                                  },
                                })
                              )
                            }
                            className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                          >
                            {STUDY_DOMAINS.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="flex items-center gap-2 sm:col-span-2">
                          <input
                            id={`${baseId}-sub-ca-${secIdx}`}
                            type="checkbox"
                            checked={map.is_current_affairs}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    is_current_affairs: e.target.checked,
                                  },
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[#0f766e]"
                          />
                          <label
                            htmlFor={`${baseId}-sub-ca-${secIdx}`}
                            className="text-[11px] font-medium text-[#1c1917]"
                          >
                            Current Affairs Calendar Stream (subject_mode: current_affairs)
                          </label>
                        </div>
                      </div>
                    )}

                    {map.mode === "link" && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${baseId}-sub-exist-${secIdx}`}
                          className="mb-0.5 block text-[10px] text-[#57534e]"
                        >
                          Choose Existing Subject
                        </label>
                        <select
                          id={`${baseId}-sub-exist-${secIdx}`}
                          value={map.existing_subject_id || ""}
                          onChange={(e) =>
                            updateSection(
                              resolvedActiveStageIdx,
                              secIdx,
                              (c) => ({
                                ...c,
                                subject_mapping: {
                                  ...c.subject_mapping,
                                  existing_subject_id: e.target.value || null,
                                },
                              })
                            )
                          }
                          className="w-full rounded border border-[#d6cbbd] px-2 py-1 text-xs"
                        >
                          <option value="">-- Select a Subject --</option>
                          {subjectsList.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.title} ({s.domain_category})
                              {s.subject_mode === "current_affairs"
                                ? " · Current Affairs"
                                : ""}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-2">
                          <input
                            id={`${baseId}-sub-link-ca-${secIdx}`}
                            type="checkbox"
                            checked={map.is_current_affairs}
                            onChange={(e) =>
                              updateSection(
                                resolvedActiveStageIdx,
                                secIdx,
                                (c) => ({
                                  ...c,
                                  subject_mapping: {
                                    ...c.subject_mapping,
                                    is_current_affairs: e.target.checked,
                                  },
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[#0f766e]"
                          />
                          <label
                            htmlFor={`${baseId}-sub-link-ca-${secIdx}`}
                            className="text-[11px] text-[#1c1917]"
                          >
                            Mark linked subject as Current Affairs Calendar stream
                          </label>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-between border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <button
              type="button"
              onClick={() => setStep(4)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524]"
            >
              Review &amp; Launch
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 4 */}
      {step === 4 && blueprint && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="font-serif text-lg font-semibold text-[#1c1917]">
                  {blueprint.examName}
                </h2>
                <p className="mt-0.5 text-xs text-[#57534e]">
                  {blueprint.objectiveStatement}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                <span className="rounded-full border border-[#e5dfd5] bg-white px-2.5 py-0.5 font-medium text-[#1c1917]">
                  {blueprint.dailyMinutes} min/day
                </span>
                {blueprint.includeCurrentAffairs && (
                  <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 font-semibold text-[#0f766e]">
                    Current Affairs Calendar Enabled
                  </span>
                )}
              </div>
            </div>
          </div>

          <ExamTimelineStrip
            stages={blueprint.stages}
            milestones={blueprint.milestones.map((m) => ({
              ...m,
              is_completed: false,
            }))}
            targetDate={blueprint.targetDate}
          />

          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#78716c]">
              Sections, Scoring &amp; Linked Workspaces
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {blueprint.stages.flatMap((st, sIdx) =>
                st.sections.map((sec, secIdx) => (
                  <div
                    key={`rev-${sIdx}-${secIdx}`}
                    className="rounded-xl border border-[#e5dfd5] bg-white p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[10px] font-medium text-[#78716c]">
                          {st.title}
                        </div>
                        <div className="font-semibold text-[#1c1917]">
                          {sec.title}
                        </div>
                      </div>
                      <span className="rounded bg-[#fff7ed] px-1.5 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                        +{sec.scoring_rules.correct_marks} / -
                        {sec.scoring_rules.wrong_penalty}
                        {sec.scoring_rules.blank_penalty > 0
                          ? ` / -${sec.scoring_rules.blank_penalty} blank`
                          : ""}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-[#57534e]">
                      <span>{sec.modalities.join(", ")}</span>
                      <span>·</span>
                      <span>{sec.scoring_rules.scale_transform || "raw"}</span>
                      {sec.scoring_rules.is_qualifying_only && (
                        <span className="font-semibold text-[#0f766e]">
                          · Qualifying
                        </span>
                      )}
                      {sec.is_exempt && (
                        <span className="font-semibold text-[#0f766e]">
                          · Exempt
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1 text-[11px] text-[#0f766e]">
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      {sec.subject_mapping.mode === "create"
                        ? `New Subject: ${sec.subject_mapping.new_subject_title}${sec.subject_mapping.is_current_affairs ? " (CA Stream)" : ""}`
                        : sec.subject_mapping.mode === "link"
                          ? `Link Existing Subject`
                          : "No subject workspace linked"}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="flex justify-between border-t border-[#e5dfd5] pt-3">
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <button
              type="button"
              disabled={launching}
              onClick={handleLaunchTrack}
              className="inline-flex items-center gap-2 rounded-lg bg-[#9a3412] px-5 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {launching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Rocket className="h-3.5 w-3.5" />
              )}
              Launch Exam Command Center
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ExamPrepWizardModal({
  open,
  onClose,
  existingSubjects,
  onCreated,
}: ExamPrepWizardModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Universal Exam Preparation Wizard"
      subtitle="Compose any exam dynamically from stages, gates, timers, 10 question modalities, algebraic scoring, and optional Current Affairs."
      maxWidthClass="max-w-3xl"
    >
      {open && (
        <ExamPrepWizardInner
          onClose={onClose}
          existingSubjects={existingSubjects}
          onCreated={onCreated}
        />
      )}
    </ModalDialog>
  );
}
