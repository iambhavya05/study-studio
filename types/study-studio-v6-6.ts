import type { MaturityLevel } from "@/types/study-studio-v6-5";

export type ObjectiveLifecycleState =
  | "draft"
  | "defined"
  | "awaiting_agreement"
  | "active"
  | "under_review"
  | "revision_proposed"
  | "closed";

export type ObjectiveRevisionType =
  | "scope"
  | "timeline"
  | "measurement"
  | "ownership"
  | "strategic";

export type PivotStrategy = "compress" | "reallocate" | "re_sequence";
export type ObjectiveRevisionPivotStrategy = PivotStrategy | "manual";

export interface FairReviewFactorDetail {
  selected: boolean;
  score?: number;
  note?: string;
}

export type FairReviewFactorValue = boolean | FairReviewFactorDetail;

export interface FairReviewFactors {
  effort: FairReviewFactorValue;
  capability: FairReviewFactorValue;
  resources: FairReviewFactorValue;
  externalDependencies: FairReviewFactorValue;
  objectiveClarity: FairReviewFactorValue;
  changedCircumstances: FairReviewFactorValue;
  summary?: string;
}

export type FairReviewFactorKey =
  | "effort"
  | "capability"
  | "resources"
  | "externalDependencies"
  | "objectiveClarity"
  | "changedCircumstances";

export const FAIR_REVIEW_FACTOR_META: Array<{
  key: FairReviewFactorKey;
  label: string;
  chipLabel: string;
  description: string;
}> = [
  {
    key: "effort",
    label: "Effort & Consistency",
    chipLabel: "Effort",
    description: "Whether planned weekday/weekend study hours matched realistic energy and output.",
  },
  {
    key: "capability",
    label: "Skill / Concept Mastery",
    chipLabel: "Skill / Concept",
    description: "Conceptual gaps, prerequisite bottlenecks, or speed deficits encountered on tough items.",
  },
  {
    key: "resources",
    label: "Missing Sources & Materials",
    chipLabel: "Missing Sources",
    description: "0-source supply gaps, outdated materials, or unresolved provenance conflicts.",
  },
  {
    key: "externalDependencies",
    label: "External Dependencies",
    chipLabel: "External Dependency",
    description: "Official portal delays, date shifts, university/work commitments, or test availability.",
  },
  {
    key: "objectiveClarity",
    label: "Objective & Scope Clarity",
    chipLabel: "Unclear Scope",
    description: "Ambiguous topic boundaries, overly broad weekly targets, or unclear rubric criteria.",
  },
  {
    key: "changedCircumstances",
    label: "Changed Week / Schedule",
    chipLabel: "Changed Week / Schedule",
    description: "Unexpected illness, travel, work crunch, or shifted exam windows requiring recalibration.",
  },
];

export interface ObjectiveRecord {
  id: string;
  track_id: string;
  parent_objective_id: string | null;
  stage_id: string | null;
  syllabus_node_id: string | null;
  title: string;
  intent: string | null;
  owner_role: string;
  lifecycle_state: ObjectiveLifecycleState;
  historical_cutoff: number | null;
  safety_buffer: number;
  target_score: number | null;
  current_projected_score: number;
  active_version_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ObjectiveVersion {
  id: string;
  objective_id: string;
  version_number: number;
  scope_json: string;
  start_date: string;
  target_date: string;
  daily_minutes_weekday: number;
  daily_minutes_weekend: number;
  measurement_rules_json: string;
  created_at: string;
}

export interface ObjectiveRevisionImpactSummary {
  affectedChildObjectiveIds: string[];
  cascadeCount: number;
  previousTargetDate?: string | null;
  nextTargetDate?: string | null;
  previousDailyMinutesWeekday?: number;
  nextDailyMinutesWeekday?: number;
  previousDailyMinutesWeekend?: number;
  nextDailyMinutesWeekend?: number;
  hoursReallocated?: number;
  nodesMovedCount?: number;
  projectedMarginDelta?: number;
  notes?: string;
}

export interface ObjectiveRevision {
  id: string;
  objective_id: string;
  from_version_id: string | null;
  to_version_id: string;
  revision_type: ObjectiveRevisionType;
  pivot_strategy: ObjectiveRevisionPivotStrategy;
  trigger_reason: string;
  impact_summary_json: string;
  fair_review_factors_json: string;
  approved_at: string;
  from_version_number?: number | null;
  to_version_number?: number | null;
}

export interface ObjectiveWithHierarchy extends ObjectiveRecord {
  active_version: ObjectiveVersion | null;
  revisions_count: number;
  stage_title?: string | null;
  children: ObjectiveWithHierarchy[];
}

export type AttemptAggregationRule = "latest" | "best_of" | "superscore";

export interface AttemptWindow {
  id: string;
  stage_id: string;
  label: string;
  registration_start: string | null;
  registration_end: string | null;
  exam_date: string | null;
  aggregation_rule: AttemptAggregationRule;
  exemption_min_percent: number | null;
  exemption_valid_attempts: number | null;
  order_index: number;
  stage_title?: string;
}

export type PrepPhaseKind =
  | "integrated_foundation"
  | "stage_sprint"
  | "revision_mock"
  | "peak_recall"
  | "practical_training";

export type DeadlineMode =
  | "normal"
  | "intensive"
  | "final_revision"
  | "last_7_days"
  | "last_24_hours";

export interface PrepPhase {
  id: string;
  track_id: string;
  title: string;
  phase_kind: PrepPhaseKind;
  deadline_mode: DeadlineMode;
  focus_stage_id: string | null;
  start_date: string;
  end_date: string;
  stage_mix_json: string;
  order_index: number;
  focus_stage_title?: string | null;
  stage_mix?: Record<string, number>;
}

export type CadenceHorizon =
  | "daily"
  | "weekly"
  | "monthly"
  | "quarterly"
  | "final_weeks";

export type CadenceBlockKind =
  | "static_study"
  | "growing_syllabus"
  | "spaced_revision"
  | "dpp"
  | "weekly_sectional"
  | "monthly_cumulative"
  | "exam_slot_mock"
  | "red_sheet_review";

export type EffortBucket = "acquire" | "consolidate" | "verify" | "sharpen";

export type CadenceBlockStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "rolled_over";

export interface CadenceBlock {
  id: string;
  track_id: string;
  objective_id: string | null;
  horizon: CadenceHorizon;
  block_kind: CadenceBlockKind;
  effort_bucket: EffortBucket;
  scheduled_date: string;
  planned_minutes: number;
  actual_minutes: number;
  syllabus_node_ids_json: string;
  status: CadenceBlockStatus;
  yield_delta_json: string;
  completed_at: string | null;
  syllabus_node_ids?: string[];
  node_titles?: string[];
}

export interface CutoffRoiNodeRank {
  nodeId: string;
  title: string;
  parentTitle: string | null;
  subjectId: string | null;
  nodeKind: "knowledge_topic" | "skill_competency";
  weight: number;
  maturityLevel: MaturityLevel;
  effectiveStageMaturity: number;
  urgencyFactor: number;
  estimatedHours: number;
  roiScore: number;
  expectedMarksGain: number;
  sourceCount: number;
  blockedByPrerequisiteIds: string[];
  promotedForPrerequisiteOfNodeIds: string[];
}

export interface CutoffStageProjection {
  stageId: string;
  stageTitle: string;
  stageKind: string;
  maxScore: number;
  historicalCutoff: number | null;
  safetyBuffer: number;
  targetScore: number | null;
  currentProjectedScore: number;
  marginVsTarget: number | null;
  weightedReadinessRatio: number;
  daysRemaining: number | null;
}

export interface CutoffTrajectorySummary {
  trackId: string;
  overallProjectedScore: number;
  overallTargetScore: number | null;
  overallMargin: number | null;
  stages: CutoffStageProjection[];
  topRoiNodes: CutoffRoiNodeRank[];
}

export type CriticalRiskKind =
  | "qualifying_gate_floor"
  | "supply_gap_high_weight"
  | "retention_decay"
  | "ca_backlog"
  | "speed_deficit";

export type CriticalRiskSeverity = "medium" | "high" | "critical";
export type CriticalRiskStatus = "open" | "mitigated" | "resolved";

export interface CriticalRiskItem {
  id: string;
  track_id: string;
  stage_id: string | null;
  syllabus_node_id: string | null;
  risk_kind: CriticalRiskKind;
  severity: CriticalRiskSeverity;
  title: string;
  metric_snapshot_json: string;
  status: CriticalRiskStatus;
  detected_at: string;
  resolved_at: string | null;
  stage_title?: string | null;
  node_title?: string | null;
}

export interface EffortLedgerEvent {
  id: string;
  track_id: string;
  syllabus_node_id: string | null;
  cadence_block_id: string | null;
  effort_bucket: EffortBucket;
  active_seconds: number;
  questions_attempted: number;
  avg_sec_per_q: number | null;
  exam_benchmark_sec_per_q: number | null;
  recorded_at: string;
}

export interface EffortBucketBreakdown {
  bucket: EffortBucket;
  label: string;
  activeSeconds: number;
  activeMinutes: number;
  sharePercent: number;
  questionsAttempted: number;
  avgSecPerQ: number | null;
  benchmarkSecPerQ: number | null;
  speedRatio: number | null;
}

export interface EffortToYieldReport {
  trackId: string;
  totalActiveSeconds: number;
  totalActiveHours: number;
  totalQuestionsAttempted: number;
  avgSecPerQ: number | null;
  examBenchmarkSecPerQ: number | null;
  verifiedMaturityPoints: number;
  maturityGainPerHour: number;
  projectedCutoffMarginDelta: number;
  buckets: EffortBucketBreakdown[];
}

export interface PivotProposalOption {
  strategy: PivotStrategy;
  title: string;
  summary: string;
  hoursSavedWeekly: number;
  hoursReallocatedWeekly: number;
  nodesFocusedCount: number;
  nodesDeferredCount: number;
  projectedCutoffMarginDelta: number;
  newDailyMinutesWeekday: number;
  newDailyMinutesWeekend: number;
  targetDate: string;
  preserveTargetDate: boolean;
  affectedNodeIds: string[];
  affectedSubjectIds: string[];
  proposedScopeChanges: Record<string, unknown>;
  recommendedReason: string;
}

export interface PivotProposalBundle {
  trackId: string;
  rootObjectiveId: string | null;
  shouldSuggestPivot: boolean;
  triggerReasons: string[];
  telemetrySnapshot: {
    weeklyCompletionRate: number;
    openCriticalRiskCount: number;
    overallMargin: number | null;
    pendingNoticeDiffCount: number;
    rolledOverCount: number;
  };
  options: PivotProposalOption[];
}
