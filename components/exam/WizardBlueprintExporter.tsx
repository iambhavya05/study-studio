"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  FileJson,
  Printer,
} from "lucide-react";
import type { DomainCategory } from "@/lib/types";
import type {
  ExamCatalogEntry,
  ExamCatalogSection,
  ExamCatalogStage,
  ExamCatalogNode,
  ExamScoutBundle,
  MultimodalIntakeResult,
  RetentionBlueprintPlan,
  ScoutExtractionDiagnostic,
} from "@/types/study-studio-v6-5";
import type {
  GateRules,
  MilestoneBadgeType,
  QuestionModality,
  ScoringRules,
  StageKind,
  TimerMode,
} from "@/types/study-studio-v6";

export interface WizardExporterSubjectMapping {
  mode: "create" | "link" | "none";
  existing_subject_id: string | null;
  existing_subject_title?: string | null;
  new_subject_title: string;
  new_subject_objective?: string;
  domain_category: DomainCategory | string;
  is_current_affairs: boolean;
  syllabus_excerpt?: string;
}

export interface WizardExporterSection {
  section_key?: string;
  title: string;
  modalities: QuestionModality[];
  question_count: number | null;
  marks_weight: number | null;
  section_duration_minutes?: number | null;
  scoring_rules: ScoringRules;
  is_optional?: boolean;
  is_exempt?: boolean;
  subject_mapping?: WizardExporterSubjectMapping;
}

export interface WizardExporterStage {
  stage_key?: string;
  title: string;
  stage_kind: StageKind;
  stage_date: string | null;
  duration_minutes: number | null;
  timer_mode: TimerMode;
  gate_rules?: GateRules;
  sections: WizardExporterSection[];
}

export interface WizardExporterMilestone {
  title: string;
  event_date: string;
  date_end?: string | null;
  badge_type: MilestoneBadgeType;
  stage_index?: number | null;
}

export interface WizardCatalogDiffItem {
  scope: "exam" | "stage" | "section";
  path: string;
  field: string;
  label: string;
  catalogValue: unknown;
  wizardValue: unknown;
  changeType: "info" | "modified" | "added" | "removed";
}

export interface WizardCurrentAffairsAuditConfig {
  window_start: string | null;
  window_end: string | null;
  themes: string[];
  publications: string[];
  cadence: "daily" | "weekly" | "monthly";
}

export interface WizardAuditInput {
  exportedAt?: string;
  activeStep: 1 | 2 | 3 | 4;
  selectedCatalogSlug: string | null;
  catalogBaseline: ExamCatalogEntry | null;
  examName: string;
  objectiveStatement?: string;
  targetDate: string | null;
  dailyMins: number;
  urls: string[];
  pastedTextLength: number;
  selectedFileName?: string | null;
  includeCurrentAffairs: boolean;
  currentAffairsConfig?: WizardCurrentAffairsAuditConfig;
  stages: WizardExporterStage[];
  milestones?: WizardExporterMilestone[];
  extractedNotes?: string[];
  retentionPlan?: RetentionBlueprintPlan | null;
  prioritizedNodes?: ExamCatalogNode[];
  topicWeightBoostsCount?: number;
  scoutBundle?: ExamScoutBundle | null;
  intakeUploads?: MultimodalIntakeResult[];
  extractionDiagnostics?: ScoutExtractionDiagnostic[];
  existingSubjects?: Array<{ id: string; title: string }>;
}

export interface WizardAuditSnapshot {
  exportedAt: string;
  activeStep: 1 | 2 | 3 | 4;
  selectedCatalogSlug: string | null;
  catalogBaseline: ExamCatalogEntry | null;
  wizardState: {
    step1SourceAndDates: {
      examName: string;
      targetDate: string | null;
      dailyMins: number;
      urls: string[];
      pastedTextLength: number;
    };
    step2StagesAndCA: {
      objectiveStatement: string;
      includeCurrentAffairs: boolean;
      currentAffairsConfig: WizardCurrentAffairsAuditConfig;
      stages: Array<{
        stageIndex: number;
        stage_key?: string;
        title: string;
        stage_kind: StageKind;
        stage_date: string | null;
        duration_minutes: number | null;
        timer_mode: TimerMode;
        gate_rules: GateRules;
        sectionCount: number;
      }>;
      milestones: WizardExporterMilestone[];
    };
    step3ScoringAndSubjects: {
      stageCount: number;
      sectionCount: number;
      stages: Array<{
        stageIndex: number;
        stage_key?: string;
        stageTitle: string;
        stage_kind: StageKind;
        timer_mode: TimerMode;
        duration_minutes: number | null;
        sections: Array<
          WizardExporterSection & {
            sectionIndex: number;
          }
        >;
      }>;
    };
    step4RetentionBlueprint: {
      retentionPlan: RetentionBlueprintPlan | null;
      prioritizedNodes: Array<{
        node_key: string;
        title: string;
        node_kind?: string;
        weight: number;
        estimated_minutes?: number;
        section_key?: string;
        subject_title?: string;
      }>;
      topicWeightBoostsCount: number;
      cutoffBaselinesCount: number;
      subjectiveTemplatesCount: number;
      extractedNotes: string[];
    };
  };
  scoutBundle: ExamScoutBundle | null;
  intakeUploads: MultimodalIntakeResult[];
  extractionDiagnostics: ScoutExtractionDiagnostic[];
  diffVsCatalog: WizardCatalogDiffItem[];
}

export type WizardSliceExportInput =
  | {
      kind: "step";
      step: 1 | 2 | 3 | 4;
      input: WizardAuditInput;
      stageIndex?: number;
    }
  | {
      kind: "section";
      stageIndex: number;
      sectionIndex: number;
      stage?: WizardExporterStage;
      section?: WizardExporterSection;
      examName?: string | null;
      catalogSlug?: string | null;
      input?: WizardAuditInput;
    };

export interface WizardSliceAuditData {
  exportedAt: string;
  sliceKind: "step" | "section";
  sliceId: string;
  title: string;
  fileNameBase: string;
  examName: string;
  selectedCatalogSlug: string | null;
  data: Record<string, unknown>;
}

const DEFAULT_CA_CONFIG: WizardCurrentAffairsAuditConfig = {
  window_start: null,
  window_end: null,
  themes: [],
  publications: [],
  cadence: "daily",
};

function sanitizeSlugCandidate(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

export function slugifyBlueprintFilename(
  examName?: string | null,
  catalogSlug?: string | null
): string {
  const fromName = sanitizeSlugCandidate(examName);
  if (fromName) return fromName;
  const fromCatalog = sanitizeSlugCandidate(catalogSlug);
  if (fromCatalog) return fromCatalog;
  return "exam-blueprint";
}

function normNullableNumber(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  return value;
}

function normUrls(urls: string[] | null | undefined): string[] {
  if (!Array.isArray(urls)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normModalitiesKey(modalities: QuestionModality[] | undefined): string {
  if (!Array.isArray(modalities) || modalities.length === 0) return "";
  return Array.from(new Set(modalities)).sort().join(",");
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    (a === null || a === undefined) &&
    (b === null || b === undefined)
  ) {
    return true;
  }
  return false;
}

function findMatchingCatalogStage(
  catalogStages: ExamCatalogStage[],
  wizardStage: WizardExporterStage,
  stageIdx: number,
  usedCatalogIndices: Set<number>
): { stage: ExamCatalogStage | null; index: number } {
  if (wizardStage.stage_key) {
    const byKey = catalogStages.findIndex(
      (s, idx) => !usedCatalogIndices.has(idx) && s.stage_key === wizardStage.stage_key
    );
    if (byKey !== -1) {
      usedCatalogIndices.add(byKey);
      return { stage: catalogStages[byKey], index: byKey };
    }
  }
  const normTitle = wizardStage.title.trim().toLowerCase();
  const byTitle = catalogStages.findIndex(
    (s, idx) =>
      !usedCatalogIndices.has(idx) && s.title.trim().toLowerCase() === normTitle
  );
  if (byTitle !== -1) {
    usedCatalogIndices.add(byTitle);
    return { stage: catalogStages[byTitle], index: byTitle };
  }
  if (stageIdx < catalogStages.length && !usedCatalogIndices.has(stageIdx)) {
    usedCatalogIndices.add(stageIdx);
    return { stage: catalogStages[stageIdx], index: stageIdx };
  }
  return { stage: null, index: -1 };
}

function findMatchingCatalogSection(
  catalogSections: ExamCatalogSection[],
  wizardSection: WizardExporterSection,
  sectionIdx: number,
  usedCatalogIndices: Set<number>
): { section: ExamCatalogSection | null; index: number } {
  if (wizardSection.section_key) {
    const byKey = catalogSections.findIndex(
      (s, idx) =>
        !usedCatalogIndices.has(idx) && s.section_key === wizardSection.section_key
    );
    if (byKey !== -1) {
      usedCatalogIndices.add(byKey);
      return { section: catalogSections[byKey], index: byKey };
    }
  }
  const normTitle = wizardSection.title.trim().toLowerCase();
  const byTitle = catalogSections.findIndex(
    (s, idx) =>
      !usedCatalogIndices.has(idx) && s.title.trim().toLowerCase() === normTitle
  );
  if (byTitle !== -1) {
    usedCatalogIndices.add(byTitle);
    return { section: catalogSections[byTitle], index: byTitle };
  }
  if (sectionIdx < catalogSections.length && !usedCatalogIndices.has(sectionIdx)) {
    usedCatalogIndices.add(sectionIdx);
    return { section: catalogSections[sectionIdx], index: sectionIdx };
  }
  return { section: null, index: -1 };
}

export function computeCatalogDiffs(
  catalogBaseline: ExamCatalogEntry | null,
  state: {
    step1SourceAndDates: {
      examName: string;
      targetDate?: string | null;
      dailyMins: number;
      urls: string[];
      includeCurrentAffairs?: boolean;
    };
    stages: WizardExporterStage[];
  }
): WizardCatalogDiffItem[] {
  if (!catalogBaseline) return [];
  const diffs: WizardCatalogDiffItem[] = [];

  const wizardName = state.step1SourceAndDates.examName.trim();
  if (wizardName && wizardName !== catalogBaseline.name.trim()) {
    diffs.push({
      scope: "exam",
      path: "examName",
      field: "examName",
      label: "Exam Title",
      catalogValue: catalogBaseline.name,
      wizardValue: wizardName,
      changeType: "modified",
    });
  }

  const catalogDaily = catalogBaseline.default_daily_minutes || 120;
  if (state.step1SourceAndDates.dailyMins !== catalogDaily) {
    diffs.push({
      scope: "exam",
      path: "dailyMins",
      field: "daily_minutes",
      label: "Daily Study Minutes",
      catalogValue: catalogDaily,
      wizardValue: state.step1SourceAndDates.dailyMins,
      changeType: "modified",
    });
  }

  if (state.step1SourceAndDates.includeCurrentAffairs !== undefined) {
    const catCa = Boolean(catalogBaseline.include_current_affairs);
    const wizCa = Boolean(state.step1SourceAndDates.includeCurrentAffairs);
    if (catCa !== wizCa) {
      diffs.push({
        scope: "exam",
        path: "includeCurrentAffairs",
        field: "include_current_affairs",
        label: "Current Affairs Stream",
        catalogValue: catCa,
        wizardValue: wizCa,
        changeType: "modified",
      });
    }
  }

  const catUrls = normUrls(catalogBaseline.official_urls);
  const wizUrls = normUrls(state.step1SourceAndDates.urls);
  if (catUrls.join("|") !== wizUrls.join("|")) {
    diffs.push({
      scope: "exam",
      path: "urls",
      field: "official_urls",
      label: "Official URLs",
      catalogValue: catUrls,
      wizardValue: wizUrls,
      changeType: "modified",
    });
  }

  const usedStageIndices = new Set<number>();
  state.stages.forEach((wizStage, sIdx) => {
    const { stage: catStage } = findMatchingCatalogStage(
      catalogBaseline.stages,
      wizStage,
      sIdx,
      usedStageIndices
    );
    const stagePath = `stages[${sIdx}]`;

    if (!catStage) {
      diffs.push({
        scope: "stage",
        path: stagePath,
        field: "stage",
        label: `Added Stage "${wizStage.title}"`,
        catalogValue: null,
        wizardValue: wizStage.title,
        changeType: "added",
      });
      return;
    }

    if (wizStage.title.trim() !== catStage.title.trim()) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.title`,
        field: "title",
        label: `Stage ${sIdx + 1} Title`,
        catalogValue: catStage.title,
        wizardValue: wizStage.title,
        changeType: "modified",
      });
    }

    if (wizStage.stage_kind !== catStage.stage_kind) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.stage_kind`,
        field: "stage_kind",
        label: `${wizStage.title} · Stage Kind`,
        catalogValue: catStage.stage_kind,
        wizardValue: wizStage.stage_kind,
        changeType: "modified",
      });
    }

    if (wizStage.timer_mode !== catStage.timer_mode) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.timer_mode`,
        field: "timer_mode",
        label: `${wizStage.title} · Timer Mode`,
        catalogValue: catStage.timer_mode,
        wizardValue: wizStage.timer_mode,
        changeType: "modified",
      });
    }

    const catDur = normNullableNumber(catStage.duration_minutes);
    const wizDur = normNullableNumber(wizStage.duration_minutes);
    if (!sameValue(catDur, wizDur)) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.duration_minutes`,
        field: "duration_minutes",
        label: `${wizStage.title} · Duration (min)`,
        catalogValue: catDur,
        wizardValue: wizDur,
        changeType: "modified",
      });
    }

    if (catStage.stage_date && wizStage.stage_date !== catStage.stage_date) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.stage_date`,
        field: "stage_date",
        label: `${wizStage.title} · Stage Date`,
        catalogValue: catStage.stage_date,
        wizardValue: wizStage.stage_date,
        changeType: "modified",
      });
    }

    const catGate = catStage.gate_rules ?? {};
    const wizGate = wizStage.gate_rules ?? {};
    const catQual = normNullableNumber(catGate.qualifying_min_percent);
    const wizQual = normNullableNumber(wizGate.qualifying_min_percent);
    if (!sameValue(catQual, wizQual)) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.gate_rules.qualifying_min_percent`,
        field: "qualifying_min_percent",
        label: `${wizStage.title} · Qualifying Min %`,
        catalogValue: catQual,
        wizardValue: wizQual,
        changeType: "modified",
      });
    }

    const catShortlist = normNullableNumber(catGate.shortlist_ratio);
    const wizShortlist = normNullableNumber(wizGate.shortlist_ratio);
    if (!sameValue(catShortlist, wizShortlist)) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.gate_rules.shortlist_ratio`,
        field: "shortlist_ratio",
        label: `${wizStage.title} · Shortlist Ratio`,
        catalogValue: catShortlist,
        wizardValue: wizShortlist,
        changeType: "modified",
      });
    }

    const catExemption = normNullableNumber(catGate.exemption_threshold);
    const wizExemption = normNullableNumber(wizGate.exemption_threshold);
    if (!sameValue(catExemption, wizExemption)) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.gate_rules.exemption_threshold`,
        field: "exemption_threshold",
        label: `${wizStage.title} · Gate Exemption Threshold`,
        catalogValue: catExemption,
        wizardValue: wizExemption,
        changeType: "modified",
      });
    }

    const catMerit = catGate.counts_toward_merit !== false;
    const wizMerit = wizGate.counts_toward_merit !== false;
    if (catMerit !== wizMerit) {
      diffs.push({
        scope: "stage",
        path: `${stagePath}.gate_rules.counts_toward_merit`,
        field: "counts_toward_merit",
        label: `${wizStage.title} · Counts Toward Merit`,
        catalogValue: catMerit,
        wizardValue: wizMerit,
        changeType: "modified",
      });
    }

    const usedSecIndices = new Set<number>();
    wizStage.sections.forEach((wizSec, secIdx) => {
      const { section: catSec } = findMatchingCatalogSection(
        catStage.sections,
        wizSec,
        secIdx,
        usedSecIndices
      );
      const secPath = `${stagePath}.sections[${secIdx}]`;

      if (!catSec) {
        diffs.push({
          scope: "section",
          path: secPath,
          field: "section",
          label: `${wizStage.title} › Added Section "${wizSec.title}"`,
          catalogValue: null,
          wizardValue: wizSec.title,
          changeType: "added",
        });
        return;
      }

      if (wizSec.title.trim() !== catSec.title.trim()) {
        diffs.push({
          scope: "section",
          path: `${secPath}.title`,
          field: "title",
          label: `${wizStage.title} › Section ${secIdx + 1} Title`,
          catalogValue: catSec.title,
          wizardValue: wizSec.title,
          changeType: "modified",
        });
      }

      const catQ = normNullableNumber(catSec.question_count);
      const wizQ = normNullableNumber(wizSec.question_count);
      if (!sameValue(catQ, wizQ)) {
        diffs.push({
          scope: "section",
          path: `${secPath}.question_count`,
          field: "question_count",
          label: `${wizStage.title} › ${wizSec.title} · Question Count`,
          catalogValue: catQ,
          wizardValue: wizQ,
          changeType: "modified",
        });
      }

      const catW = normNullableNumber(catSec.marks_weight);
      const wizW = normNullableNumber(wizSec.marks_weight);
      if (!sameValue(catW, wizW)) {
        diffs.push({
          scope: "section",
          path: `${secPath}.marks_weight`,
          field: "marks_weight",
          label: `${wizStage.title} › ${wizSec.title} · Marks Weight`,
          catalogValue: catW,
          wizardValue: wizW,
          changeType: "modified",
        });
      }

      const catSecDur = normNullableNumber(catSec.section_duration_minutes);
      const wizSecDur = normNullableNumber(wizSec.section_duration_minutes);
      if (!sameValue(catSecDur, wizSecDur)) {
        diffs.push({
          scope: "section",
          path: `${secPath}.section_duration_minutes`,
          field: "section_duration_minutes",
          label: `${wizStage.title} › ${wizSec.title} · Section Duration (min)`,
          catalogValue: catSecDur,
          wizardValue: wizSecDur,
          changeType: "modified",
        });
      }

      const catMods: QuestionModality[] =
        catSec.modalities.length > 0 ? catSec.modalities : ["mcq_single"];
      if (normModalitiesKey(catMods) !== normModalitiesKey(wizSec.modalities)) {
        diffs.push({
          scope: "section",
          path: `${secPath}.modalities`,
          field: "modalities",
          label: `${wizStage.title} › ${wizSec.title} · Modalities`,
          catalogValue: catMods,
          wizardValue: wizSec.modalities,
          changeType: "modified",
        });
      }

      const cs = catSec.scoring_rules;
      const ws = wizSec.scoring_rules;
      if (ws.correct_marks !== cs.correct_marks) {
        diffs.push({
          scope: "section",
          path: `${secPath}.scoring_rules.correct_marks`,
          field: "correct_marks",
          label: `${wizStage.title} › ${wizSec.title} · Correct Marks`,
          catalogValue: cs.correct_marks,
          wizardValue: ws.correct_marks,
          changeType: "modified",
        });
      }
      if (ws.wrong_penalty !== cs.wrong_penalty) {
        diffs.push({
          scope: "section",
          path: `${secPath}.scoring_rules.wrong_penalty`,
          field: "wrong_penalty",
          label: `${wizStage.title} › ${wizSec.title} · Wrong Penalty`,
          catalogValue: cs.wrong_penalty,
          wizardValue: ws.wrong_penalty,
          changeType: "modified",
        });
      }
      if (ws.blank_penalty !== cs.blank_penalty) {
        diffs.push({
          scope: "section",
          path: `${secPath}.scoring_rules.blank_penalty`,
          field: "blank_penalty",
          label: `${wizStage.title} › ${wizSec.title} · Blank Penalty`,
          catalogValue: cs.blank_penalty,
          wizardValue: ws.blank_penalty,
          changeType: "modified",
        });
      }

      const catQualOnly = Boolean(cs.is_qualifying_only);
      const wizQualOnly = Boolean(ws.is_qualifying_only);
      if (catQualOnly !== wizQualOnly) {
        diffs.push({
          scope: "section",
          path: `${secPath}.scoring_rules.is_qualifying_only`,
          field: "is_qualifying_only",
          label: `${wizStage.title} › ${wizSec.title} · Qualifying Only`,
          catalogValue: catQualOnly,
          wizardValue: wizQualOnly,
          changeType: "modified",
        });
      }

      const catSecCut = normNullableNumber(cs.sectional_cutoff);
      const wizSecCut = normNullableNumber(ws.sectional_cutoff);
      if (!sameValue(catSecCut, wizSecCut)) {
        diffs.push({
          scope: "section",
          path: `${secPath}.scoring_rules.sectional_cutoff`,
          field: "sectional_cutoff",
          label: `${wizStage.title} › ${wizSec.title} · Sectional Cutoff`,
          catalogValue: catSecCut,
          wizardValue: wizSecCut,
          changeType: "modified",
        });
      }

      const catPartial = cs.partial_credit_rule ?? "all_or_nothing";
      const wizPartial = ws.partial_credit_rule ?? "all_or_nothing";
      if (catPartial !== wizPartial) {
        diffs.push({
          scope: "section",
          path: `${secPath}.scoring_rules.partial_credit_rule`,
          field: "partial_credit_rule",
          label: `${wizStage.title} › ${wizSec.title} · Partial Credit Rule`,
          catalogValue: catPartial,
          wizardValue: wizPartial,
          changeType: "modified",
        });
      }

      const catScale = cs.scale_transform ?? "raw";
      const wizScale = ws.scale_transform ?? "raw";
      if (catScale !== wizScale) {
        diffs.push({
          scope: "section",
          path: `${secPath}.scoring_rules.scale_transform`,
          field: "scale_transform",
          label: `${wizStage.title} › ${wizSec.title} · Scale Transform`,
          catalogValue: catScale,
          wizardValue: wizScale,
          changeType: "modified",
        });
      }

      if (Boolean(catSec.is_optional) !== Boolean(wizSec.is_optional)) {
        diffs.push({
          scope: "section",
          path: `${secPath}.is_optional`,
          field: "is_optional",
          label: `${wizStage.title} › ${wizSec.title} · Optional`,
          catalogValue: Boolean(catSec.is_optional),
          wizardValue: Boolean(wizSec.is_optional),
          changeType: "modified",
        });
      }

      if (Boolean(catSec.is_exempt) !== Boolean(wizSec.is_exempt)) {
        diffs.push({
          scope: "section",
          path: `${secPath}.is_exempt`,
          field: "is_exempt",
          label: `${wizStage.title} › ${wizSec.title} · Pre-Exempt`,
          catalogValue: Boolean(catSec.is_exempt),
          wizardValue: Boolean(wizSec.is_exempt),
          changeType: "modified",
        });
      }
    });

    catStage.sections.forEach((catSec, cSecIdx) => {
      if (!usedSecIndices.has(cSecIdx)) {
        diffs.push({
          scope: "section",
          path: `${stagePath}.sections`,
          field: "section",
          label: `${wizStage.title} › Removed Catalog Section "${catSec.title}"`,
          catalogValue: catSec.title,
          wizardValue: null,
          changeType: "removed",
        });
      }
    });
  });

  catalogBaseline.stages.forEach((catStage, cIdx) => {
    if (!usedStageIndices.has(cIdx)) {
      diffs.push({
        scope: "stage",
        path: "stages",
        field: "stage",
        label: `Removed Catalog Stage "${catStage.title}"`,
        catalogValue: catStage.title,
        wizardValue: null,
        changeType: "removed",
      });
    }
  });

  return diffs;
}

export function buildWizardAuditSnapshot(
  input: WizardAuditInput
): WizardAuditSnapshot {
  const exportedAt = input.exportedAt || new Date().toISOString();
  const urls = normUrls(input.urls);
  const pastedTextLength = Math.max(
    0,
    Math.floor(Number(input.pastedTextLength) || 0)
  );
  const subjectById = new Map(
    (input.existingSubjects ?? []).map((s) => [s.id, s.title])
  );

  const step1SourceAndDates = {
    examName: input.examName.trim() || input.catalogBaseline?.name || "",
    targetDate: input.targetDate || null,
    dailyMins: Number.isFinite(input.dailyMins) ? input.dailyMins : 120,
    urls,
    pastedTextLength,
  };

  const caCfg: WizardCurrentAffairsAuditConfig = {
    window_start: input.currentAffairsConfig?.window_start ?? null,
    window_end: input.currentAffairsConfig?.window_end ?? null,
    themes: [...(input.currentAffairsConfig?.themes ?? [])],
    publications: [...(input.currentAffairsConfig?.publications ?? [])],
    cadence: input.currentAffairsConfig?.cadence ?? DEFAULT_CA_CONFIG.cadence,
  };

  const stages = input.stages ?? [];

  const step2StagesAndCA = {
    objectiveStatement: input.objectiveStatement ?? "",
    includeCurrentAffairs: Boolean(input.includeCurrentAffairs),
    currentAffairsConfig: caCfg,
    stages: stages.map((st, idx) => ({
      stageIndex: idx,
      ...(st.stage_key ? { stage_key: st.stage_key } : {}),
      title: st.title,
      stage_kind: st.stage_kind,
      stage_date: st.stage_date,
      duration_minutes: st.duration_minutes,
      timer_mode: st.timer_mode,
      gate_rules: { ...(st.gate_rules ?? {}) },
      sectionCount: st.sections.length,
    })),
    milestones: (input.milestones ?? []).map((m) => ({
      title: m.title,
      event_date: m.event_date,
      date_end: m.date_end ?? null,
      badge_type: m.badge_type,
      stage_index: m.stage_index ?? null,
    })),
  };

  const totalSectionCount = stages.reduce(
    (acc, st) => acc + st.sections.length,
    0
  );

  const step3ScoringAndSubjects = {
    stageCount: stages.length,
    sectionCount: totalSectionCount,
    stages: stages.map((st, sIdx) => ({
      stageIndex: sIdx,
      ...(st.stage_key ? { stage_key: st.stage_key } : {}),
      stageTitle: st.title,
      stage_kind: st.stage_kind,
      timer_mode: st.timer_mode,
      duration_minutes: st.duration_minutes,
      sections: st.sections.map((sec, secIdx) => {
        const mapping = sec.subject_mapping
          ? {
              ...sec.subject_mapping,
              existing_subject_title:
                sec.subject_mapping.existing_subject_title ??
                (sec.subject_mapping.existing_subject_id
                  ? subjectById.get(sec.subject_mapping.existing_subject_id) ??
                    null
                  : null),
            }
          : undefined;
        return {
          sectionIndex: secIdx,
          ...sec,
          modalities: [...sec.modalities],
          scoring_rules: { ...sec.scoring_rules },
          ...(mapping ? { subject_mapping: mapping } : {}),
        };
      }),
    })),
  };

  const prioritizedNodes = (input.prioritizedNodes ?? []).map((n) => ({
    node_key: n.node_key,
    title: n.title,
    node_kind: n.node_kind,
    weight: n.weight,
    estimated_minutes: n.estimated_minutes,
    section_key: n.section_key,
    subject_title: n.subject_title,
  }));

  const step4RetentionBlueprint = {
    retentionPlan: input.retentionPlan ?? null,
    prioritizedNodes,
    topicWeightBoostsCount: input.topicWeightBoostsCount ?? 0,
    cutoffBaselinesCount: input.catalogBaseline?.cutoff_baselines?.length ?? 0,
    subjectiveTemplatesCount:
      input.catalogBaseline?.subjective_templates?.length ?? 0,
    extractedNotes: [...(input.extractedNotes ?? [])],
  };

  const scoutBundle = input.scoutBundle ?? null;
  const intakeUploads = [...(input.intakeUploads ?? [])];
  const extractionDiagnostics = [
    ...(input.extractionDiagnostics ??
      scoutBundle?.extractionDiagnostics ??
      []),
  ];

  const diffVsCatalog = computeCatalogDiffs(input.catalogBaseline, {
    step1SourceAndDates: {
      ...step1SourceAndDates,
      includeCurrentAffairs: Boolean(input.includeCurrentAffairs),
    },
    stages,
  });

  return {
    exportedAt,
    activeStep: input.activeStep,
    selectedCatalogSlug: input.selectedCatalogSlug,
    catalogBaseline: input.catalogBaseline,
    wizardState: {
      step1SourceAndDates,
      step2StagesAndCA,
      step3ScoringAndSubjects,
      step4RetentionBlueprint,
    },
    scoutBundle,
    intakeUploads,
    extractionDiagnostics,
    diffVsCatalog,
  };
}

function mdCell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) {
    if (value.length === 0) return "—";
    return value
      .map((v) => String(v))
      .join(", ")
      .replace(/\|/g, "\\|")
      .replace(/\r?\n+/g, " ");
  }
  const str = String(value).trim();
  if (!str) return "—";
  return str.replace(/\|/g, "\\|").replace(/\r?\n+/g, " ");
}

function formatScoringSummary(sr: ScoringRules): string {
  const parts = [`+${sr.correct_marks}`, `-${sr.wrong_penalty} wrong`];
  if (sr.blank_penalty > 0) {
    parts.push(`-${sr.blank_penalty} blank`);
  }
  return parts.join(" / ");
}

function formatSubjectMappingSummary(
  mapping: WizardExporterSubjectMapping | undefined
): string {
  if (!mapping) return "Default";
  if (mapping.mode === "create") {
    return `Create: ${mapping.new_subject_title || "Untitled"}${
      mapping.is_current_affairs ? " (CA)" : ""
    } [${mapping.domain_category}]`;
  }
  if (mapping.mode === "link") {
    return `Link: ${
      mapping.existing_subject_title ||
      mapping.existing_subject_id ||
      "Existing Subject"
    }${mapping.is_current_affairs ? " (CA)" : ""}`;
  }
  return "None";
}

function formatDiagnosticsMarkdownSection(
  diagnostics: ScoutExtractionDiagnostic[]
): string[] {
  const lines: string[] = ["### PDF / HTML Extraction & OCR Diagnostics", ""];
  if (diagnostics.length === 0) {
    lines.push("_No extraction diagnostics recorded._", "");
    return lines;
  }
  lines.push(
    "| Source / URL | Kind | Chars | OCR Used | OCR Model | Warning |",
    "| --- | --- | ---: | --- | --- | --- |"
  );
  for (const d of diagnostics) {
    lines.push(
      `| ${mdCell(d.url)} | ${mdCell(d.kind.toUpperCase())} | ${d.charCount.toLocaleString("en-US")} | ${d.ocrUsed ? "Yes" : "No"} | ${mdCell(d.ocrModel)} | ${mdCell(d.warning)} |`
    );
  }
  lines.push("");
  return lines;
}

function formatDiffsMarkdownSection(
  catalogBaseline: ExamCatalogEntry | null,
  diffs: WizardCatalogDiffItem[]
): string[] {
  const lines: string[] = ["## Catalog Baseline Diffs", ""];
  if (!catalogBaseline) {
    lines.push("_No catalog baseline selected (custom or blank structure)._", "");
    return lines;
  }
  if (diffs.length === 0) {
    lines.push(
      `_Matches verified catalog baseline \`${catalogBaseline.slug}\` (${catalogBaseline.name}) with 0 overrides._`,
      ""
    );
    return lines;
  }
  lines.push(
    `Comparing current wizard draft against verified catalog \`${catalogBaseline.slug}\` (**${diffs.length}** difference(s)):`,
    "",
    "| Scope | Field | Catalog Baseline | Current Wizard | Change |",
    "| --- | --- | --- | --- | --- |"
  );
  for (const diff of diffs) {
    lines.push(
      `| ${mdCell(diff.scope)} | ${mdCell(diff.label)} | ${mdCell(diff.catalogValue)} | ${mdCell(diff.wizardValue)} | ${mdCell(diff.changeType)} |`
    );
  }
  lines.push("");
  return lines;
}

function formatStep1MarkdownLines(snapshot: WizardAuditSnapshot): string[] {
  const s1 = snapshot.wizardState.step1SourceAndDates;
  const lines: string[] = [
    "## Step 1 — Source, Dates & Grounded Scout",
    "",
    `- **Exam Name:** ${s1.examName || "Untitled Exam Track"}`,
    `- **Target Date:** ${s1.targetDate || "TBD"}`,
    `- **Daily Target:** ${s1.dailyMins} min/day`,
    `- **Pasted Brochure / Syllabus Text Length:** ${s1.pastedTextLength.toLocaleString("en-US")} chars`,
    `- **Official URLs (${s1.urls.length}):** ${
      s1.urls.length > 0 ? s1.urls.join(", ") : "None"
    }`,
    "",
  ];

  if (snapshot.scoutBundle) {
    const sb = snapshot.scoutBundle;
    lines.push(
      "### Official Exam Scout Bundle",
      "",
      `- **Portal Status:** ${sb.portalStatus}${sb.fromCache ? " (cached)" : ""}`,
      `- **Conducting Body:** ${sb.conductingBody || "—"}`,
      `- **Scouted Target Date:** ${sb.targetDate || "TBD"}`,
      `- **Application Deadline:** ${sb.applicationDeadline || "TBD"}`,
      `- **Paper / Notice Links:** ${sb.paperLinks.length}`,
      ""
    );
    if (sb.warnings.length > 0) {
      lines.push("**Scout Warnings:**");
      for (const w of sb.warnings) {
        lines.push(`- ${w}`);
      }
      lines.push("");
    }
  }

  lines.push(...formatDiagnosticsMarkdownSection(snapshot.extractionDiagnostics));

  if (snapshot.intakeUploads.length > 0) {
    lines.push(
      "### Multimodal Intake Uploads",
      "",
      "| Kind | Source Type | File / URL | Nodes | Milestones | Boosts | Model |",
      "| --- | --- | --- | ---: | ---: | ---: | --- |"
    );
    for (const u of snapshot.intakeUploads) {
      lines.push(
        `| ${mdCell(u.intakeKind)} | ${mdCell(u.sourceType)} | ${mdCell(u.fileName || u.sourceUrl || "Text input")} | ${u.syllabusNodes.length} | ${u.milestones.length} | ${u.topicWeightBoosts.length} | ${mdCell(u.modelUsed)} |`
      );
    }
    lines.push("");
  }

  return lines;
}

function formatStep2MarkdownLines(snapshot: WizardAuditSnapshot): string[] {
  const s2 = snapshot.wizardState.step2StagesAndCA;
  const lines: string[] = [
    "## Step 2 — Stages, Gate Rules & Current Affairs",
    "",
    `- **Objective Statement:** ${s2.objectiveStatement || "—"}`,
    `- **Current Affairs Stream:** ${s2.includeCurrentAffairs ? "Enabled" : "Disabled"}`,
  ];

  if (s2.includeCurrentAffairs) {
    const ca = s2.currentAffairsConfig;
    lines.push(
      `- **CA Window:** ${ca.window_start || "—"} → ${ca.window_end || "—"} (${ca.cadence})`,
      `- **CA Themes:** ${ca.themes.length > 0 ? ca.themes.join(", ") : "—"}`,
      `- **CA Publications:** ${ca.publications.length > 0 ? ca.publications.join(", ") : "—"}`
    );
  }
  lines.push("");

  if (s2.stages.length > 0) {
    lines.push(
      "### Stage Pipeline",
      "",
      "| # | Stage | Kind | Timer Mode | Stage Date | Duration (min) | Qualifying % | Shortlist | Counts to Merit | Sections |",
      "| ---: | --- | --- | --- | --- | ---: | ---: | ---: | --- | ---: |"
    );
    s2.stages.forEach((st, idx) => {
      lines.push(
        `| ${idx + 1} | ${mdCell(st.title)} | ${mdCell(st.stage_kind)} | ${mdCell(st.timer_mode)} | ${mdCell(st.stage_date)} | ${mdCell(st.duration_minutes)} | ${mdCell(st.gate_rules.qualifying_min_percent)} | ${mdCell(st.gate_rules.shortlist_ratio)} | ${st.gate_rules.counts_toward_merit === false ? "No" : "Yes"} | ${st.sectionCount} |`
      );
    });
    lines.push("");
  } else {
    lines.push("_No stages drafted yet._", "");
  }

  if (s2.milestones.length > 0) {
    lines.push(
      "### Timeline Milestones",
      "",
      "| Milestone | Date | Badge | Stage Index |",
      "| --- | --- | --- | --- |"
    );
    for (const m of s2.milestones) {
      lines.push(
        `| ${mdCell(m.title)} | ${mdCell(m.event_date)} | ${mdCell(m.badge_type)} | ${m.stage_index !== null && m.stage_index !== undefined ? m.stage_index + 1 : "—"} |`
      );
    }
    lines.push("");
  }

  return lines;
}

function formatStep3MarkdownLines(
  snapshot: WizardAuditSnapshot,
  stageIndexFilter?: number
): string[] {
  const s3 = snapshot.wizardState.step3ScoringAndSubjects;
  const lines: string[] = [
    "## Step 3 — Sections, Modalities, Scoring & Subject Mappings",
    "",
  ];

  const targetStages =
    stageIndexFilter !== undefined && s3.stages[stageIndexFilter]
      ? [s3.stages[stageIndexFilter]]
      : s3.stages;

  if (targetStages.length === 0) {
    lines.push("_No sections configured yet._", "");
    return lines;
  }

  lines.push(
    "| Stage | Section | Modalities | Qs | Marks | Dur (min) | Scoring (+ / -wrong / -blank) | Partial Credit | Scale | Cutoff / Flags | Subject Mapping |",
    "| --- | --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | --- |"
  );

  for (const st of targetStages) {
    for (const sec of st.sections) {
      const flags: string[] = [];
      if (sec.scoring_rules.sectional_cutoff != null) {
        flags.push(`Cutoff ${sec.scoring_rules.sectional_cutoff}`);
      }
      if (sec.scoring_rules.is_qualifying_only) flags.push("Qualifying");
      if (sec.is_optional) flags.push("Optional");
      if (sec.is_exempt) flags.push("Exempt");
      lines.push(
        `| ${mdCell(st.stageTitle)} | ${mdCell(sec.title)} | ${mdCell(sec.modalities)} | ${mdCell(sec.question_count)} | ${mdCell(sec.marks_weight)} | ${mdCell(sec.section_duration_minutes)} | ${mdCell(formatScoringSummary(sec.scoring_rules))} | ${mdCell(sec.scoring_rules.partial_credit_rule ?? "all_or_nothing")} | ${mdCell(sec.scoring_rules.scale_transform ?? "raw")} | ${mdCell(flags.join(", ") || "—")} | ${mdCell(formatSubjectMappingSummary(sec.subject_mapping))} |`
      );
    }
  }
  lines.push("");

  return lines;
}

function formatStep4MarkdownLines(snapshot: WizardAuditSnapshot): string[] {
  const s4 = snapshot.wizardState.step4RetentionBlueprint;
  const lines: string[] = [
    "## Step 4 — Horizon-Adaptive Retention Blueprint",
    "",
  ];

  if (s4.retentionPlan) {
    const rp = s4.retentionPlan;
    lines.push(
      `- **Horizon Tier:** ${rp.horizonTier}`,
      `- **Days to Next Milestone:** ${rp.daysToNextMilestone}d`,
      `- **Timezone / Anchor:** ${rp.timezone} (${rp.anchorIsoNow})`,
      `- **New-Syllabus Freeze Date:** ${rp.freezeDate}`,
      `- **Spaced Intervals:** ${rp.spacedIntervalsLabel}`,
      `- **Evaluation Cadence:** ${rp.evaluationCadence}`,
      ""
    );

    if (rp.phases.length > 0) {
      lines.push(
        "### Retention Phases",
        "",
        "| # | Phase | Kind | Start | End | Share % | Focus Note |",
        "| ---: | --- | --- | --- | --- | ---: | --- |"
      );
      rp.phases.forEach((phase, idx) => {
        lines.push(
          `| ${idx + 1} | ${mdCell(phase.title)} | ${mdCell(phase.kind)} | ${mdCell(phase.startDate)} | ${mdCell(phase.endDate)} | ${phase.sharePercent}% | ${mdCell(phase.focusNote)} |`
        );
      });
      lines.push("");
    }

    if (rp.milestoneReadinessTargets.length > 0) {
      lines.push(
        "### Milestone Readiness Targets",
        "",
        "| Milestone | Date | Target Syllabus Units |",
        "| --- | --- | ---: |"
      );
      for (const t of rp.milestoneReadinessTargets) {
        lines.push(
          `| ${mdCell(t.milestoneTitle)} | ${mdCell(t.date)} | ${t.nodeCount} |`
        );
      }
      lines.push("");
    }
  } else {
    lines.push("_Retention blueprint not yet computed._", "");
  }

  if (s4.prioritizedNodes.length > 0) {
    lines.push(
      `### Prioritized Syllabus Nodes (${s4.prioritizedNodes.length} total, showing top ${Math.min(12, s4.prioritizedNodes.length)})`,
      ""
    );
    for (const n of s4.prioritizedNodes.slice(0, 12)) {
      lines.push(
        `- **${n.title}** (weight: ${n.weight}${n.estimated_minutes ? `, ~${n.estimated_minutes} min` : ""})`
      );
    }
    lines.push("");
  }

  if (s4.extractedNotes.length > 0) {
    lines.push("### Blueprint Notes", "");
    for (const note of s4.extractedNotes) {
      lines.push(`- ${note}`);
    }
    lines.push("");
  }

  return lines;
}

export function formatWizardAuditMarkdown(snapshot: WizardAuditSnapshot): string {
  const examTitle =
    snapshot.wizardState.step1SourceAndDates.examName ||
    snapshot.catalogBaseline?.name ||
    "Untitled Exam Blueprint";

  const lines: string[] = [
    `# Exam Blueprint Audit: ${examTitle}`,
    "",
    `- **Exported At:** ${snapshot.exportedAt}`,
    `- **Active Step:** Step ${snapshot.activeStep} of 4`,
    `- **Selected Catalog Slug:** ${snapshot.selectedCatalogSlug ?? "Custom / Unlinked"}`,
    "",
    ...formatStep1MarkdownLines(snapshot),
    ...formatStep2MarkdownLines(snapshot),
    ...formatStep3MarkdownLines(snapshot),
    ...formatStep4MarkdownLines(snapshot),
    ...formatDiffsMarkdownSection(
      snapshot.catalogBaseline,
      snapshot.diffVsCatalog
    ),
  ];

  return lines.join("\n").trimEnd() + "\n";
}

function resolveSectionSliceContext(
  slice: Extract<WizardSliceExportInput, { kind: "section" }>
): {
  exportedAt: string;
  examName: string;
  selectedCatalogSlug: string | null;
  stage: WizardExporterStage | null;
  section: WizardExporterSection | null;
  catalogSectionBaseline: ExamCatalogSection | null;
  diffs: WizardCatalogDiffItem[];
} {
  const exportedAt = slice.input?.exportedAt || new Date().toISOString();
  const examName =
    slice.examName?.trim() ||
    slice.input?.examName.trim() ||
    slice.input?.catalogBaseline?.name ||
    "";
  const selectedCatalogSlug =
    slice.catalogSlug ?? slice.input?.selectedCatalogSlug ?? null;
  const stage = slice.stage ?? slice.input?.stages[slice.stageIndex] ?? null;
  const section =
    slice.section ?? stage?.sections[slice.sectionIndex] ?? null;

  let catalogSectionBaseline: ExamCatalogSection | null = null;
  let diffs: WizardCatalogDiffItem[] = [];

  if (slice.input?.catalogBaseline && stage && section) {
    const usedStages = new Set<number>();
    const { stage: catStage } = findMatchingCatalogStage(
      slice.input.catalogBaseline.stages,
      stage,
      slice.stageIndex,
      usedStages
    );
    if (catStage) {
      const usedSecs = new Set<number>();
      const { section: catSec } = findMatchingCatalogSection(
        catStage.sections,
        section,
        slice.sectionIndex,
        usedSecs
      );
      catalogSectionBaseline = catSec;
    }

    const prefix = `stages[${slice.stageIndex}].sections[${slice.sectionIndex}]`;
    const allDiffs = computeCatalogDiffs(slice.input.catalogBaseline, {
      step1SourceAndDates: {
        examName,
        targetDate: slice.input.targetDate,
        dailyMins: slice.input.dailyMins,
        urls: slice.input.urls,
        includeCurrentAffairs: slice.input.includeCurrentAffairs,
      },
      stages: slice.input.stages,
    });
    diffs = allDiffs.filter((d) => d.path.startsWith(prefix));
  }

  return {
    exportedAt,
    examName,
    selectedCatalogSlug,
    stage,
    section,
    catalogSectionBaseline,
    diffs,
  };
}

export function buildSliceAuditData(
  slice: WizardSliceExportInput
): WizardSliceAuditData {
  if (slice.kind === "section") {
    const ctx = resolveSectionSliceContext(slice);
    const slug = slugifyBlueprintFilename(
      ctx.examName,
      ctx.selectedCatalogSlug
    );
    const sectionSlug = sanitizeSlugCandidate(
      ctx.section?.section_key ||
        ctx.section?.title ||
        `stage-${slice.stageIndex + 1}-section-${slice.sectionIndex + 1}`
    );
    return {
      exportedAt: ctx.exportedAt,
      sliceKind: "section",
      sliceId: `stage-${slice.stageIndex + 1}-section-${slice.sectionIndex + 1}`,
      title: `Section Audit: ${ctx.section?.title || `Section ${slice.sectionIndex + 1}`}`,
      fileNameBase: `${slug}-${sectionSlug || `section-${slice.sectionIndex + 1}`}`,
      examName: ctx.examName,
      selectedCatalogSlug: ctx.selectedCatalogSlug,
      data: {
        stageIndex: slice.stageIndex,
        sectionIndex: slice.sectionIndex,
        stage: ctx.stage
          ? {
              stage_key: ctx.stage.stage_key,
              title: ctx.stage.title,
              stage_kind: ctx.stage.stage_kind,
              timer_mode: ctx.stage.timer_mode,
              duration_minutes: ctx.stage.duration_minutes,
              stage_date: ctx.stage.stage_date,
            }
          : null,
        section: ctx.section,
        catalogSectionBaseline: ctx.catalogSectionBaseline,
        diffVsCatalog: ctx.diffs,
      },
    };
  }

  const snapshot = buildWizardAuditSnapshot(slice.input);
  const slug = slugifyBlueprintFilename(
    snapshot.wizardState.step1SourceAndDates.examName,
    snapshot.selectedCatalogSlug
  );

  if (slice.step === 1) {
    return {
      exportedAt: snapshot.exportedAt,
      sliceKind: "step",
      sliceId: "step-1",
      title: "Step 1: Source, Dates & Grounded Scout",
      fileNameBase: `${slug}-step-1-source`,
      examName: snapshot.wizardState.step1SourceAndDates.examName,
      selectedCatalogSlug: snapshot.selectedCatalogSlug,
      data: {
        step1SourceAndDates: snapshot.wizardState.step1SourceAndDates,
        scoutBundle: snapshot.scoutBundle,
        extractionDiagnostics: snapshot.extractionDiagnostics,
        intakeUploads: snapshot.intakeUploads,
      },
    };
  }

  if (slice.step === 2) {
    return {
      exportedAt: snapshot.exportedAt,
      sliceKind: "step",
      sliceId: "step-2",
      title: "Step 2: Stages, Gate Rules & Current Affairs",
      fileNameBase: `${slug}-step-2-stages-ca`,
      examName: snapshot.wizardState.step1SourceAndDates.examName,
      selectedCatalogSlug: snapshot.selectedCatalogSlug,
      data: {
        step2StagesAndCA: snapshot.wizardState.step2StagesAndCA,
        diffVsCatalog: snapshot.diffVsCatalog.filter(
          (d) => d.scope !== "section"
        ),
      },
    };
  }

  if (slice.step === 3) {
    const activeStage =
      slice.stageIndex !== undefined
        ? snapshot.wizardState.step3ScoringAndSubjects.stages[slice.stageIndex] ??
          null
        : null;
    return {
      exportedAt: snapshot.exportedAt,
      sliceKind: "step",
      sliceId: "step-3",
      title: "Step 3: Scoring Formulas, Modalities & Subject Mappings",
      fileNameBase: `${slug}-step-3-scoring`,
      examName: snapshot.wizardState.step1SourceAndDates.examName,
      selectedCatalogSlug: snapshot.selectedCatalogSlug,
      data: {
        stageIndexFilter: slice.stageIndex ?? null,
        activeStage,
        step3ScoringAndSubjects: snapshot.wizardState.step3ScoringAndSubjects,
        diffVsCatalog: snapshot.diffVsCatalog.filter(
          (d) => d.scope === "section"
        ),
      },
    };
  }

  return {
    exportedAt: snapshot.exportedAt,
    sliceKind: "step",
    sliceId: "step-4",
    title: "Step 4: Horizon Retention Blueprint & Review",
    fileNameBase: `${slug}-step-4-retention`,
    examName: snapshot.wizardState.step1SourceAndDates.examName,
    selectedCatalogSlug: snapshot.selectedCatalogSlug,
    data: {
      step4RetentionBlueprint: snapshot.wizardState.step4RetentionBlueprint,
      milestones: snapshot.wizardState.step2StagesAndCA.milestones,
      diffVsCatalog: snapshot.diffVsCatalog,
    },
  };
}

export function formatSliceMarkdown(slice: WizardSliceExportInput): string {
  if (slice.kind === "section") {
    const ctx = resolveSectionSliceContext(slice);
    const sec = ctx.section;
    const stageTitle = ctx.stage?.title || `Stage ${slice.stageIndex + 1}`;
    if (!sec) {
      return `# Section Audit\n\n_Section not found at Stage ${slice.stageIndex + 1}, Section ${slice.sectionIndex + 1}._\n`;
    }
    const sr = sec.scoring_rules;
    const lines: string[] = [
      `# Section Audit: ${sec.title}`,
      "",
      `- **Exam:** ${ctx.examName || "Untitled Exam Track"}`,
      `- **Parent Stage:** ${stageTitle}${ctx.stage ? ` (${ctx.stage.stage_kind}, ${ctx.stage.timer_mode})` : ""}`,
      `- **Question Count:** ${sec.question_count ?? "TBD"}`,
      `- **Max Marks / Weight:** ${sec.marks_weight ?? "TBD"}`,
      `- **Section Duration:** ${sec.section_duration_minutes != null ? `${sec.section_duration_minutes} min` : "Combined / Shared"}`,
      `- **Modalities:** ${sec.modalities.join(", ")}`,
      `- **Scoring Formula:** ${formatScoringSummary(sr)} (partial: ${sr.partial_credit_rule ?? "all_or_nothing"}, scale: ${sr.scale_transform ?? "raw"})`,
      `- **Flags:** Qualifying Only=${sr.is_qualifying_only ? "Yes" : "No"}, Optional=${sec.is_optional ? "Yes" : "No"}, Exempt=${sec.is_exempt ? "Yes" : "No"}${sr.sectional_cutoff != null ? `, Cutoff=${sr.sectional_cutoff}` : ""}`,
      `- **Subject Mapping:** ${formatSubjectMappingSummary(sec.subject_mapping)}`,
      "",
    ];
    if (sec.subject_mapping?.syllabus_excerpt?.trim()) {
      lines.push(
        "## Syllabus Excerpt",
        "",
        sec.subject_mapping.syllabus_excerpt.trim(),
        ""
      );
    }
    if (ctx.diffs.length > 0) {
      lines.push(
        "## Catalog Overrides in This Section",
        "",
        "| Field | Catalog Baseline | Current Wizard |",
        "| --- | --- | --- |"
      );
      for (const d of ctx.diffs) {
        lines.push(
          `| ${mdCell(d.label)} | ${mdCell(d.catalogValue)} | ${mdCell(d.wizardValue)} |`
        );
      }
      lines.push("");
    }
    return lines.join("\n").trimEnd() + "\n";
  }

  const snapshot = buildWizardAuditSnapshot(slice.input);
  const examName =
    snapshot.wizardState.step1SourceAndDates.examName ||
    snapshot.catalogBaseline?.name ||
    "Untitled Exam Track";

  const header = [
    `# ${examName} — Step ${slice.step} Export`,
    "",
    `- **Exported At:** ${snapshot.exportedAt}`,
    `- **Catalog Slug:** ${snapshot.selectedCatalogSlug ?? "Custom / Unlinked"}`,
    "",
  ];

  if (slice.step === 1) {
    return [...header, ...formatStep1MarkdownLines(snapshot)]
      .join("\n")
      .trimEnd() + "\n";
  }
  if (slice.step === 2) {
    return [
      ...header,
      ...formatStep2MarkdownLines(snapshot),
      ...formatDiffsMarkdownSection(
        snapshot.catalogBaseline,
        snapshot.diffVsCatalog.filter((d) => d.scope !== "section")
      ),
    ]
      .join("\n")
      .trimEnd() + "\n";
  }
  if (slice.step === 3) {
    return [
      ...header,
      ...formatStep3MarkdownLines(snapshot, slice.stageIndex),
      ...formatDiffsMarkdownSection(
        snapshot.catalogBaseline,
        snapshot.diffVsCatalog.filter((d) => d.scope === "section")
      ),
    ]
      .join("\n")
      .trimEnd() + "\n";
  }

  return [
    ...header,
    ...formatStep4MarkdownLines(snapshot),
    ...formatDiffsMarkdownSection(
      snapshot.catalogBaseline,
      snapshot.diffVsCatalog
    ),
  ]
    .join("\n")
    .trimEnd() + "\n";
}

function escapeHtml(raw: unknown): string {
  const str = raw === null || raw === undefined ? "" : String(raw);
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildPrintableBlueprintHtml(
  snapshot: WizardAuditSnapshot
): string {
  const s1 = snapshot.wizardState.step1SourceAndDates;
  const s2 = snapshot.wizardState.step2StagesAndCA;
  const s3 = snapshot.wizardState.step3ScoringAndSubjects;
  const s4 = snapshot.wizardState.step4RetentionBlueprint;
  const examTitle =
    s1.examName || snapshot.catalogBaseline?.name || "Exam Blueprint Audit";

  const stageRowsHtml =
    s2.stages.length > 0
      ? s2.stages
          .map(
            (st, idx) => `
          <tr>
            <td>${idx + 1}</td>
            <td><strong>${escapeHtml(st.title)}</strong></td>
            <td>${escapeHtml(st.stage_kind)}</td>
            <td>${escapeHtml(st.timer_mode.replace(/_/g, " "))}</td>
            <td>${escapeHtml(st.stage_date || "TBD")}</td>
            <td>${st.duration_minutes != null ? `${st.duration_minutes} min` : "—"}</td>
            <td>${st.gate_rules.qualifying_min_percent != null ? `${st.gate_rules.qualifying_min_percent}%` : "—"}${st.gate_rules.shortlist_ratio != null ? ` · ${st.gate_rules.shortlist_ratio}x` : ""}${st.gate_rules.counts_toward_merit === false ? " · Non-merit" : ""}</td>
          </tr>`
          )
          .join("")
      : `<tr><td colspan="7" class="muted">No stages drafted yet.</td></tr>`;

  const milestoneRowsHtml =
    s2.milestones.length > 0
      ? s2.milestones
          .map(
            (m) => `
          <tr>
            <td>${escapeHtml(m.title)}</td>
            <td>${escapeHtml(m.event_date)}</td>
            <td><span class="pill">${escapeHtml(m.badge_type)}</span></td>
            <td>${m.stage_index != null ? `Stage ${m.stage_index + 1}` : "—"}</td>
          </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No milestones recorded.</td></tr>`;

  const sectionsHtml =
    s3.stages.length > 0
      ? s3.stages
          .map(
            (st) => `
          <div class="stage-card">
            <div class="stage-head">
              <strong>Stage ${st.stageIndex + 1}: ${escapeHtml(st.stageTitle)}</strong>
              <span class="pill">${escapeHtml(st.stage_kind)} · ${escapeHtml(st.timer_mode.replace(/_/g, " "))}${st.duration_minutes != null ? ` · ${st.duration_minutes} min` : ""}</span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Section</th>
                  <th>Modalities</th>
                  <th>Qs / Marks</th>
                  <th>Scoring Formula</th>
                  <th>Flags &amp; Cutoffs</th>
                  <th>Subject Workspace</th>
                </tr>
              </thead>
              <tbody>
                ${st.sections
                  .map((sec) => {
                    const flags: string[] = [];
                    if (sec.scoring_rules.sectional_cutoff != null) {
                      flags.push(`Cutoff ${sec.scoring_rules.sectional_cutoff}`);
                    }
                    if (sec.scoring_rules.is_qualifying_only) flags.push("Qualifying");
                    if (sec.is_optional) flags.push("Optional");
                    if (sec.is_exempt) flags.push("Exempt");
                    return `
                      <tr>
                        <td><strong>${escapeHtml(sec.title)}</strong>${sec.section_duration_minutes != null ? `<div class="muted">${sec.section_duration_minutes} min</div>` : ""}</td>
                        <td>${escapeHtml(sec.modalities.join(", "))}</td>
                        <td>${sec.question_count ?? "—"} Qs / ${sec.marks_weight ?? "—"} Marks</td>
                        <td>${escapeHtml(formatScoringSummary(sec.scoring_rules))}<div class="muted">${escapeHtml(sec.scoring_rules.partial_credit_rule ?? "all_or_nothing")} · ${escapeHtml(sec.scoring_rules.scale_transform ?? "raw")}</div></td>
                        <td>${escapeHtml(flags.join(", ") || "Standard")}</td>
                        <td>${escapeHtml(formatSubjectMappingSummary(sec.subject_mapping))}</td>
                      </tr>`;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>`
          )
          .join("")
      : `<p class="muted">No sections configured yet.</p>`;

  const diagnosticsHtml =
    snapshot.extractionDiagnostics.length > 0
      ? `<table>
          <thead>
            <tr><th>Source</th><th>Kind</th><th>Chars</th><th>OCR</th><th>Warning</th></tr>
          </thead>
          <tbody>
            ${snapshot.extractionDiagnostics
              .map(
                (d) => `
              <tr>
                <td>${escapeHtml(d.url)}</td>
                <td>${escapeHtml(d.kind.toUpperCase())}</td>
                <td>${d.charCount.toLocaleString("en-US")}</td>
                <td>${d.ocrUsed ? escapeHtml(d.ocrModel ? `Gemini OCR (${d.ocrModel})` : "Yes") : "No"}</td>
                <td>${escapeHtml(d.warning || "—")}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>`
      : `<p class="muted">No extraction or OCR diagnostics recorded.</p>`;

  const retentionHtml = s4.retentionPlan
    ? `
      <div class="meta-grid">
        <div class="meta-box"><span>Horizon Tier</span><strong>${escapeHtml(s4.retentionPlan.horizonTier)}</strong></div>
        <div class="meta-box"><span>Days to Milestone</span><strong>${s4.retentionPlan.daysToNextMilestone}d</strong></div>
        <div class="meta-box"><span>Syllabus Freeze Date</span><strong>${escapeHtml(s4.retentionPlan.freezeDate)}</strong></div>
        <div class="meta-box"><span>Spaced Intervals</span><strong>${escapeHtml(s4.retentionPlan.spacedIntervalsLabel)}</strong></div>
      </div>
      <p><strong>Evaluation Cadence:</strong> ${escapeHtml(s4.retentionPlan.evaluationCadence)}</p>
      <table>
        <thead>
          <tr><th>#</th><th>Phase</th><th>Window</th><th>Share</th><th>Focus</th></tr>
        </thead>
        <tbody>
          ${s4.retentionPlan.phases
            .map(
              (p, i) => `
            <tr>
              <td>${i + 1}</td>
              <td><strong>${escapeHtml(p.title)}</strong> <span class="muted">(${escapeHtml(p.kind)})</span></td>
              <td>${escapeHtml(p.startDate)} → ${escapeHtml(p.endDate)}</td>
              <td>${p.sharePercent}%</td>
              <td>${escapeHtml(p.focusNote)}</td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>`
    : `<p class="muted">Retention blueprint not yet computed.</p>`;

  const diffsHtml =
    !snapshot.catalogBaseline
      ? `<p class="muted">Custom blueprint — no catalog baseline selected.</p>`
      : snapshot.diffVsCatalog.length === 0
        ? `<p class="teal">Matches verified catalog baseline <strong>${escapeHtml(snapshot.catalogBaseline.slug)}</strong> with 0 overrides.</p>`
        : `<table>
            <thead>
              <tr><th>Scope</th><th>Field</th><th>Catalog Baseline</th><th>Current Wizard</th><th>Change</th></tr>
            </thead>
            <tbody>
              ${snapshot.diffVsCatalog
                .map(
                  (d) => `
                <tr>
                  <td>${escapeHtml(d.scope)}</td>
                  <td>${escapeHtml(d.label)}</td>
                  <td>${escapeHtml(Array.isArray(d.catalogValue) ? d.catalogValue.join(", ") : d.catalogValue ?? "—")}</td>
                  <td>${escapeHtml(Array.isArray(d.wizardValue) ? d.wizardValue.join(", ") : d.wizardValue ?? "—")}</td>
                  <td><span class="pill">${escapeHtml(d.changeType)}</span></td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(examTitle)} — Full Blueprint</title>
  <style>
    @page { margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: #faf8f5;
      color: #1c1917;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 12px;
      line-height: 1.5;
    }
    .doc {
      max-width: 900px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #e5dfd5;
      border-radius: 12px;
      padding: 24px;
    }
    header {
      border-bottom: 2px solid #e5dfd5;
      padding-bottom: 14px;
      margin-bottom: 18px;
    }
    h1 {
      margin: 0 0 4px;
      font-family: Georgia, Cambria, serif;
      font-size: 22px;
      color: #1c1917;
    }
    h2 {
      margin: 20px 0 8px;
      padding-bottom: 4px;
      border-bottom: 1px solid #e5dfd5;
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #9a3412;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      margin: 10px 0 12px;
    }
    .meta-box {
      border: 1px solid #e5dfd5;
      background: #faf8f5;
      border-radius: 8px;
      padding: 8px 10px;
    }
    .meta-box span {
      display: block;
      font-size: 10px;
      text-transform: uppercase;
      color: #57534e;
    }
    .meta-box strong {
      font-size: 12px;
      color: #1c1917;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 8px 0 12px;
      font-size: 11px;
    }
    th, td {
      border: 1px solid #e5dfd5;
      padding: 6px 8px;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #faf8f5;
      color: #57534e;
      font-weight: 600;
    }
    .stage-card {
      border: 1px solid #e5dfd5;
      border-radius: 8px;
      padding: 10px 12px;
      margin-bottom: 12px;
      break-inside: avoid;
    }
    .stage-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }
    .pill {
      display: inline-block;
      border: 1px solid #d6cfc4;
      background: #faf8f5;
      border-radius: 999px;
      padding: 1px 7px;
      font-size: 10px;
      color: #57534e;
    }
    .muted { color: #57534e; font-size: 11px; }
    .teal { color: #0f766e; font-weight: 600; }
    ul { margin: 4px 0 10px; padding-left: 18px; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .doc { border: none; padding: 0; max-width: none; }
    }
  </style>
</head>
<body>
  <main class="doc">
    <header>
      <div class="muted">Universal Exam Preparation Wizard · Full Blueprint Audit</div>
      <h1>${escapeHtml(examTitle)}</h1>
      <div class="muted">
        Exported ${escapeHtml(snapshot.exportedAt)} · Catalog: ${escapeHtml(snapshot.selectedCatalogSlug ?? "Custom / Unlinked")} · Active Step: ${snapshot.activeStep}/4
      </div>
    </header>

    <h2>Step 1 · Source, Dates &amp; Scout Diagnostics</h2>
    <div class="meta-grid">
      <div class="meta-box"><span>Exam Name</span><strong>${escapeHtml(examTitle)}</strong></div>
      <div class="meta-box"><span>Target Date</span><strong>${escapeHtml(s1.targetDate || "TBD")}</strong></div>
      <div class="meta-box"><span>Daily Study Target</span><strong>${s1.dailyMins} min/day</strong></div>
      <div class="meta-box"><span>Pasted Brochure Text</span><strong>${s1.pastedTextLength.toLocaleString("en-US")} chars</strong></div>
    </div>
    <p><strong>Official URLs:</strong> ${s1.urls.length > 0 ? s1.urls.map(escapeHtml).join(" · ") : "None"}</p>
    ${snapshot.scoutBundle ? `<p><strong>Scout Status:</strong> <span class="teal">${escapeHtml(snapshot.scoutBundle.portalStatus)}</span>${snapshot.scoutBundle.applicationDeadline ? ` · Application Deadline: <strong>${escapeHtml(snapshot.scoutBundle.applicationDeadline)}</strong>` : ""}</p>` : ""}
    ${diagnosticsHtml}

    <h2>Step 2 · Stages, Gate Rules &amp; Current Affairs</h2>
    <p><strong>Objective:</strong> ${escapeHtml(s2.objectiveStatement || "—")}</p>
    <p><strong>Current Affairs Stream:</strong> ${s2.includeCurrentAffairs ? `Enabled (${escapeHtml(s2.currentAffairsConfig.cadence)} · ${escapeHtml(s2.currentAffairsConfig.window_start || "—")} to ${escapeHtml(s2.currentAffairsConfig.window_end || "—")})` : "Disabled"}</p>
    <table>
      <thead>
        <tr><th>#</th><th>Stage</th><th>Kind</th><th>Timer</th><th>Date</th><th>Duration</th><th>Gate Rules</th></tr>
      </thead>
      <tbody>${stageRowsHtml}</tbody>
    </table>
    <table>
      <thead>
        <tr><th>Milestone</th><th>Date</th><th>Badge</th><th>Stage</th></tr>
      </thead>
      <tbody>${milestoneRowsHtml}</tbody>
    </table>

    <h2>Step 3 · Sections, Modalities, Scoring &amp; Subject Workspaces</h2>
    ${sectionsHtml}

    <h2>Step 4 · Horizon-Adaptive Retention Blueprint</h2>
    ${retentionHtml}
    ${
      s4.prioritizedNodes.length > 0
        ? `<p><strong>Top Prioritized Syllabus Nodes (${s4.prioritizedNodes.length} total):</strong> ${s4.prioritizedNodes
            .slice(0, 10)
            .map((n) => `${escapeHtml(n.title)} (w:${n.weight})`)
            .join(", ")}</p>`
        : ""
    }

    <h2>Catalog Baseline Diffs</h2>
    ${diffsHtml}
  </main>
</body>
</html>`;
}

function triggerJsonDownload(fileName: string, payload: unknown): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea copy fallback
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

function printHtmlViaHiddenIframe(html: string): boolean {
  if (typeof document === "undefined") return false;
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    document.body.removeChild(iframe);
    return false;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const win = iframe.contentWindow;
  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } finally {
      setTimeout(() => {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
      }, 1500);
    }
  }, 150);

  return true;
}

export interface WizardBlueprintExporterProps {
  input: WizardAuditInput;
}

export function WizardBlueprintExporter({
  input,
}: WizardBlueprintExporterProps) {
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const printTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (printTimerRef.current) clearTimeout(printTimerRef.current);
    };
  }, []);

  function handleDownloadFullJson() {
    const snapshot = buildWizardAuditSnapshot(input);
    const slug = slugifyBlueprintFilename(
      snapshot.wizardState.step1SourceAndDates.examName,
      snapshot.selectedCatalogSlug
    );
    triggerJsonDownload(`${slug}-wizard-audit.json`, snapshot);
  }

  async function handleCopyMarkdown() {
    const snapshot = buildWizardAuditSnapshot(input);
    const markdown = formatWizardAuditMarkdown(snapshot);
    const ok = await copyTextWithFallback(markdown);
    if (ok) {
      setCopiedMarkdown(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedMarkdown(false);
      }, 2000);
    }
  }

  function handlePrintFullBlueprint() {
    if (typeof window === "undefined") return;
    const snapshot = buildWizardAuditSnapshot(input);
    const html = buildPrintableBlueprintHtml(snapshot);
    const printWin = window.open("", "_blank", "width=960,height=780");
    if (printWin) {
      printWin.document.open();
      printWin.document.write(html);
      printWin.document.close();
      setTimeout(() => {
        printWin.focus();
        printWin.print();
      }, 150);
      setPrintNotice(null);
      return;
    }

    const fallbackOk = printHtmlViaHiddenIframe(html);
    setPrintNotice(
      fallbackOk
        ? "Pop-up blocked — launched printable blueprint frame."
        : "Pop-up blocked — allow pop-ups or copy Markdown to print."
    );
    if (printTimerRef.current) clearTimeout(printTimerRef.current);
    printTimerRef.current = setTimeout(() => {
      setPrintNotice(null);
    }, 4000);
  }

  return (
    <div
      role="region"
      aria-label="Wizard blueprint export controls"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-[#1c1917]"
    >
      <div className="flex items-center gap-2 text-[11px] font-medium text-[#57534e]">
        <span className="font-semibold uppercase tracking-wider text-[#9a3412]">
          Blueprint Export
        </span>
        {printNotice && (
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-[#9a3412]">
            {printNotice}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={handleDownloadFullJson}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cfc4] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1c1917] transition-colors hover:border-[#9a3412]/50 hover:text-[#9a3412]"
        >
          <Download className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
          Download Full Audit JSON
        </button>

        <button
          type="button"
          onClick={() => void handleCopyMarkdown()}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
            copiedMarkdown
              ? "border-teal-300 bg-teal-50 text-[#0f766e]"
              : "border-[#d6cfc4] bg-white text-[#1c1917] hover:border-[#0f766e]/50 hover:text-[#0f766e]"
          }`}
        >
          {copiedMarkdown ? (
            <>
              <Check className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
              Copied!
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
              Copy Review Markdown
            </>
          )}
        </button>

        <button
          type="button"
          onClick={handlePrintFullBlueprint}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#1c1917] bg-[#1c1917] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#292524]"
        >
          <Printer className="h-3.5 w-3.5 text-amber-200" aria-hidden="true" />
          Print Full Blueprint
        </button>
      </div>
    </div>
  );
}

export interface WizardSliceExportButtonsProps {
  slice: WizardSliceExportInput;
  compact?: boolean;
}

export function WizardSliceExportButtons({
  slice,
  compact = false,
}: WizardSliceExportButtonsProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const sliceLabel =
    slice.kind === "step"
      ? `Step ${slice.step}`
      : slice.section?.title || `Section ${slice.sectionIndex + 1}`;

  function handleDownloadJson() {
    const auditData = buildSliceAuditData(slice);
    triggerJsonDownload(`${auditData.fileNameBase}.json`, auditData);
  }

  async function handleCopyMd() {
    const md = formatSliceMarkdown(slice);
    const ok = await copyTextWithFallback(md);
    if (ok) {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
      }, 2000);
    }
  }

  const sizeClasses = compact
    ? "px-1.5 py-0.5 text-[10px]"
    : "px-2 py-1 text-[11px]";

  return (
    <div className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={handleDownloadJson}
        aria-label={`Download ${sliceLabel} JSON`}
        title={`Download ${sliceLabel} JSON`}
        className={`inline-flex items-center gap-1 rounded-md border border-[#d6cfc4] bg-white font-medium text-[#1c1917] transition-colors hover:border-[#9a3412]/50 hover:text-[#9a3412] ${sizeClasses}`}
      >
        <FileJson className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
        JSON
      </button>

      <button
        type="button"
        onClick={() => void handleCopyMd()}
        aria-label={`Copy ${sliceLabel} Markdown`}
        title={`Copy ${sliceLabel} Markdown`}
        className={`inline-flex items-center gap-1 rounded-md border font-medium transition-colors ${sizeClasses} ${
          copied
            ? "border-teal-300 bg-teal-50 text-[#0f766e]"
            : "border-[#d6cfc4] bg-white text-[#1c1917] hover:border-[#0f766e]/50 hover:text-[#0f766e]"
        }`}
      >
        {copied ? (
          <>
            <Check className="h-3 w-3 text-[#0f766e]" aria-hidden="true" />
            Copied!
          </>
        ) : (
          <>
            <Copy className="h-3 w-3 text-[#0f766e]" aria-hidden="true" />
            Copy .md
          </>
        )}
      </button>
    </div>
  );
}
