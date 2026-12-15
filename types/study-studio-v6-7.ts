import type { MaturityLevel } from "@/types/study-studio-v6-5";

export type CoachingSkillSlug =
  | "cutoff-navigator"
  | "dynamic-pivot-coach"
  | "paper-craft-strategist"
  | "growing-syllabus-curator"
  | "spaced-revision-architect"
  | "error-autopsy-mentor";

export const COACHING_SKILL_SLUGS: readonly CoachingSkillSlug[] = [
  "cutoff-navigator",
  "dynamic-pivot-coach",
  "paper-craft-strategist",
  "growing-syllabus-curator",
  "spaced-revision-architect",
  "error-autopsy-mentor",
] as const;

export const COACHING_SKILL_META: Record<
  CoachingSkillSlug,
  {
    name: string;
    shortTitle: string;
    roleSummary: string;
    modelTier: "fast" | "reasoning";
  }
> = {
  "cutoff-navigator": {
    name: "Cut-Off Navigator",
    shortTitle: "Cut-Off ROI",
    roleSummary:
      "Surfaces the exact 2–3 high-ROI subjects/nodes unlocking +15 marks toward target cut-off + safety buffer.",
    modelTier: "fast",
  },
  "dynamic-pivot-coach": {
    name: "Dynamic Pivot Coach",
    shortTitle: "Dynamic Pivot",
    roleSummary:
      "Explains exact hour/score trade-offs across Compress, Reallocate, and Re-Sequence grounded in 6-Factor Fair Review.",
    modelTier: "fast",
  },
  "paper-craft-strategist": {
    name: "Paper-Craft Strategist",
    shortTitle: "Paper Craft",
    roleSummary:
      "Calibrates Pass 1/2/3 pacing, 50-50 elimination ROI, and attempt targets from your latest mock execution.",
    modelTier: "reasoning",
  },
  "growing-syllabus-curator": {
    name: "Growing-Syllabus Curator",
    shortTitle: "CA & Dynamic",
    roleSummary:
      "Links Current Affairs, amendments, and case law to static syllabus nodes and drafts a Monthly Digest.",
    modelTier: "fast",
  },
  "spaced-revision-architect": {
    name: "Spaced Revision Architect",
    shortTitle: "1d/7d/30d Recall",
    roleSummary:
      "Schedules 1d/7d/30d FSRS retention sweeps and Final-Weeks T-60->T-0 rapid revision passes.",
    modelTier: "fast",
  },
  "error-autopsy-mentor": {
    name: "Error-Autopsy Mentor",
    shortTitle: "Error Autopsy",
    roleSummary:
      "Converts recent mistakes & Dangerous Misconceptions into tomorrow's exact micro-remediation queue.",
    modelTier: "reasoning",
  },
};

export interface CoachingSkillManifest {
  slug: CoachingSkillSlug;
  name: string;
  trigger_boundary: string;
  model_tier: "fast" | "reasoning";
  output_schema: Record<string, unknown>;
  bodyMarkdown: string;
  filePath: string;
}

export interface CoachingSkillActionItem {
  title: string;
  rationale: string;
  priority: "high" | "medium" | "low";
  nodeId?: string | null;
  estimatedMinutes?: number;
  expectedMarksGain?: number;
}

export interface CoachingSkillOutput {
  skillSlug: CoachingSkillSlug;
  skillName: string;
  headline: string;
  summary: string;
  recommendations: CoachingSkillActionItem[];
  metricsSnapshot: Record<string, string | number | boolean | null>;
  nextSteps: string[];
  modelUsed: string;
  mode: "deterministic" | "ai_enriched";
  generatedAt: string;
}

export interface CoachingSkillRunRecord {
  id: string;
  track_id: string;
  skill_slug: CoachingSkillSlug;
  trigger_event: string;
  input_snapshot_json: string;
  output_json: string;
  model_used: string;
  created_at: string;
  output?: CoachingSkillOutput;
}

export type ErrorBucket =
  | "supply_gap"
  | "concept_decay"
  | "silly_misread"
  | "strategy_time_trap";

export const ERROR_BUCKET_META: Record<
  ErrorBucket,
  { label: string; shortLabel: string; description: string }
> = {
  supply_gap: {
    label: "Supply Gap",
    shortLabel: "Supply Gap",
    description: "Topic lacked authoritative reading notes or examples prior to testing.",
  },
  concept_decay: {
    label: "Concept Decay / Misconception",
    shortLabel: "Concept / Decay",
    description: "Core rule, exception, or mental model broke down under pressure.",
  },
  silly_misread: {
    label: "Silly Misread / Negation Trap",
    shortLabel: "Misread",
    description: "Missed 'NOT', unit, exception clause, or stem qualifier.",
  },
  strategy_time_trap: {
    label: "Strategy / Time Trap",
    shortLabel: "Time Trap",
    description: "Spent excessive time or fell into negative/blank penalty imbalance.",
  },
};

export type CorrectiveActionStatus =
  | "open"
  | "in_progress"
  | "awaiting_verification"
  | "verified_closed";

export interface CorrectiveActionRemediationPlan {
  targetChunkHint?: string;
  drillQuestionCount?: number;
  passAccuracyThreshold?: number;
  suggestedActivity?: "revise_source" | "verification_drill" | "oral_defense" | "timed_mock";
  steps: string[];
}

export interface CorrectiveAction {
  id: string;
  track_id: string;
  stage_id: string | null;
  syllabus_node_id: string | null;
  source_attempt_id: string | null;
  error_bucket: ErrorBucket;
  root_cause_note: string;
  remediation_plan_json: string;
  deadline_date: string | null;
  status: CorrectiveActionStatus;
  verification_evidence_id: string | null;
  created_at: string;
  closed_at: string | null;
  node_title?: string | null;
  stage_title?: string | null;
  remediation_plan?: CorrectiveActionRemediationPlan;
}

export type AttemptConfidenceTier = "sure_shot" | "fifty_fifty" | "wild_guess";

export type QuestionOriginBadge =
  | "official_sample"
  | "past_paper"
  | "third_party"
  | "ai_generated";

export interface ConfidenceAccuracyMatrix {
  sureShot: { total: number; correct: number; incorrect: number; accuracyPct: number };
  fiftyFifty: { total: number; correct: number; incorrect: number; accuracyPct: number };
  wildGuess: { total: number; correct: number; incorrect: number; accuracyPct: number };
  blankCount: number;
  dangerousMisconceptionsCount: number;
  evDeltaFiftyFifty: number;
  evDeltaWildGuess: number;
  blankPenaltyMarksLost: number;
  negativeMarksLost: number;
  recoverableBlankMarks: number;
}

export interface PaperCraftTelemetry {
  id: string;
  track_id: string;
  stage_id: string | null;
  mock_attempt_id: string | null;
  pass1_seconds: number;
  pass2_seconds: number;
  pass3_seconds: number;
  sure_shot_count: number;
  sure_shot_correct: number;
  fifty_fifty_count: number;
  fifty_fifty_correct: number;
  wild_guess_count: number;
  wild_guess_correct: number;
  blank_count: number;
  blank_penalty_marks_lost: number;
  negative_marks_lost: number;
  ev_delta_fifty_fifty: number;
  dangerous_misconceptions_count: number;
  avg_sec_per_q: number;
  exam_benchmark_sec_per_q: number;
  created_at: string;
  stage_title?: string | null;
  pass_split_pct?: {
    pass1: number;
    pass2: number;
    pass3: number;
  };
  matrix?: ConfidenceAccuracyMatrix;
  origin_breakdown?: Record<QuestionOriginBadge, number>;
  advisories?: string[];
}

export interface RedSheetDocument {
  id: string;
  track_id: string;
  syllabus_node_id: string | null;
  title: string;
  markdown_content: string;
  audio_summary_script: string | null;
  audio_language: AudioRevisionLanguage | string;
  source_highlight_ids_json: string;
  source_action_ids_json: string;
  updated_at: string;
  node_title?: string | null;
  source_highlight_ids?: string[];
  source_action_ids?: string[];
  anki_csv?: string;
}

export type AudioRevisionLanguage = "english" | "hindi" | "hinglish";

export interface AudioRevisionScript {
  id?: string;
  trackId: string;
  redSheetId?: string | null;
  title: string;
  language: AudioRevisionLanguage;
  scriptText: string;
  estimatedDurationMinutes: number;
  focusNodeIds: string[];
  focusNodeTitles: string[];
  highlightsIncluded: number;
  audioUrl?: string | null;
  generatedAt: string;
  mode: "deterministic" | "ai_enriched";
}

export interface VoiceDefenseResult {
  trackId: string;
  stageId?: string | null;
  syllabusNodeId?: string | null;
  nodeTitle: string;
  passed: boolean;
  clarityScore: number;
  accuracyScore: number;
  precisionScore: number;
  overallScore: number;
  counterQuestion: string;
  counterargumentHandled: boolean;
  gapsIdentified: string[];
  summaryFeedback: string;
  recommendedMaturity: MaturityLevel;
  verificationEvidenceId?: string | null;
  closedCorrectiveActionIds?: string[];
}

export interface LeisureChallengeOffer {
  trackId: string;
  unlocked: boolean;
  dailyBlocksTotal: number;
  dailyBlocksCompleted: number;
  completionPercent: number;
  plannedDailyMinutes: number;
  completedDailyMinutes: number;
  remainingMinutes: number;
  title: string;
  description: string;
  targetBloomLevel: string;
  estimatedMinutes: number;
  recommendedNodeId: string | null;
  recommendedNodeTitle: string | null;
  challengePrompts: string[];
}
