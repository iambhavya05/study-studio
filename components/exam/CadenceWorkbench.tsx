"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flame,
  Gauge,
  GitBranch,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  TrendingUp,
} from "lucide-react";
import type {
  CadenceBlock,
  CadenceBlockKind,
  CadenceHorizon,
  CriticalRiskItem,
  CriticalRiskSeverity,
  CutoffTrajectorySummary,
  EffortBucket,
  EffortToYieldReport,
} from "@/types/study-studio-v6-6";

export interface CadenceWorkbenchProps {
  trackId: string;
  refreshNonce?: number;
  onLaunchNode?: (
    nodeId: string,
    effortBucket: EffortBucket,
    blockId?: string
  ) => void;
  onOpenPivot?: () => void;
  onJumpToSyllabus?: () => void;
}

const HORIZON_TABS: Array<{ key: CadenceHorizon; label: string; hint: string }> = [
  { key: "daily", label: "Daily", hint: "Day-budgeted execution" },
  { key: "weekly", label: "Weekly", hint: "7-day sweep & sectional" },
  { key: "monthly", label: "Monthly", hint: "Cumulative digest & test" },
  { key: "quarterly", label: "Quarterly", hint: "Dress rehearsal mocks" },
  { key: "final_weeks", label: "Final Weeks", hint: "Rapid passes #2/#3/#4" },
];

const BLOCK_KIND_LABELS: Record<CadenceBlockKind, string> = {
  static_study: "Static Study",
  growing_syllabus: "Growing Syllabus / CA",
  spaced_revision: "Spaced Revision",
  dpp: "Daily Practice (DPP)",
  weekly_sectional: "Weekly Sectional",
  monthly_cumulative: "Monthly Cumulative",
  exam_slot_mock: "Exam-Slot Mock",
  red_sheet_review: "Red-Sheet Review",
};

const BUCKET_META: Record<
  EffortBucket,
  { label: string; barClass: string; badgeClass: string }
> = {
  acquire: {
    label: "Acquire",
    barClass: "bg-[#9a3412]",
    badgeClass: "border-orange-200 bg-[#fff7ed] text-[#9a3412]",
  },
  consolidate: {
    label: "Consolidate",
    barClass: "bg-[#0f766e]",
    badgeClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
  verify: {
    label: "Verify",
    barClass: "bg-amber-600",
    badgeClass: "border-amber-200 bg-amber-50 text-amber-900",
  },
  sharpen: {
    label: "Sharpen",
    barClass: "bg-[#1c1917]",
    badgeClass: "border-stone-300 bg-stone-100 text-[#1c1917]",
  },
};

const RISK_SEVERITY_STYLES: Record<
  CriticalRiskSeverity,
  { container: string; pill: string; label: string }
> = {
  critical: {
    container: "border-rose-300 bg-rose-50/80 text-rose-950",
    pill: "border-rose-300 bg-rose-100 text-rose-900",
    label: "Critical",
  },
  high: {
    container: "border-orange-300 bg-[#fff7ed] text-[#7c2d12]",
    pill: "border-orange-300 bg-orange-100 text-[#9a3412]",
    label: "High",
  },
  medium: {
    container: "border-amber-300 bg-amber-50 text-amber-950",
    pill: "border-amber-300 bg-amber-100 text-amber-900",
    label: "Medium",
  },
};

async function extractApiError(
  res: Response,
  fallback: string
): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body?.error || `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

function parseBlockYieldLabel(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { label?: unknown };
    return typeof parsed.label === "string" && parsed.label.trim()
      ? parsed.label.trim()
      : null;
  } catch {
    return null;
  }
}

function formatRiskSnapshot(risk: CriticalRiskItem): string {
  try {
    const snap = JSON.parse(risk.metric_snapshot_json) as Record<
      string,
      unknown
    >;
    if (risk.risk_kind === "qualifying_gate_floor") {
      const proj = snap.projectedPercent ?? "?";
      const req = snap.requiredWithMarginPercent ?? "?";
      const mock =
        snap.latestMockPercent !== null && snap.latestMockPercent !== undefined
          ? ` · Mock ${snap.latestMockPercent}%`
          : "";
      return `Proj ${proj}% vs ${req}% floor+margin${mock}`;
    }
    if (risk.risk_kind === "supply_gap_high_weight") {
      return `Weight ${snap.weight ?? "?"} (median ${snap.medianWeight ?? "?"}) · 0 sources`;
    }
    if (risk.risk_kind === "retention_decay") {
      return `M${snap.maturityLevel ?? 3} · ${snap.daysWithoutReview ?? ">14"}d stale`;
    }
    if (risk.risk_kind === "ca_backlog") {
      const d = snap.daysSinceLastActivity;
      return d !== null && d !== undefined
        ? `${d}d without CA update (>7d)`
        : "No CA entries or cadence logged";
    }
    if (risk.risk_kind === "speed_deficit") {
      return `${snap.avgSecPerQ ?? "?"}s/q vs ${snap.examBenchmarkSecPerQ ?? "?"}s bench (${snap.speedRatio ?? "?"}x)`;
    }
    return "";
  } catch {
    return "";
  }
}

function formatNumber(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return Number.isInteger(val) ? String(val) : val.toFixed(digits);
}

const SEVERITY_RANK: Record<CriticalRiskSeverity, number> = {
  critical: 3,
  high: 2,
  medium: 1,
};

function isSupplyGapRisk(risk: CriticalRiskItem): boolean {
  const kind = String(risk.risk_kind ?? "").toLowerCase();
  if (
    kind === "supply_gap_high_weight" ||
    kind === "supply_gap" ||
    kind === "zero_source" ||
    kind.includes("supply_gap")
  ) {
    return true;
  }
  return /0[- ]*sources?|supply\s*gap|need\s*study\s*material/i.test(
    risk.title ?? ""
  );
}

function getHighestSeverity(risks: CriticalRiskItem[]): CriticalRiskSeverity {
  let best: CriticalRiskSeverity = "medium";
  for (const r of risks) {
    if ((SEVERITY_RANK[r.severity] ?? 0) > (SEVERITY_RANK[best] ?? 0)) {
      best = r.severity;
    }
  }
  return best;
}

interface WorkbenchPayloadState {
  loadedTrackId: string | null;
  summary: CutoffTrajectorySummary | null;
  criticalRisks: CriticalRiskItem[];
  blocks: CadenceBlock[];
  effortReport: EffortToYieldReport | null;
}

export function CadenceWorkbench({
  trackId,
  refreshNonce,
  onLaunchNode,
  onOpenPivot,
  onJumpToSyllabus,
}: CadenceWorkbenchProps) {
  const [data, setData] = useState<WorkbenchPayloadState>({
    loadedTrackId: null,
    summary: null,
    criticalRisks: [],
    blocks: [],
    effortReport: null,
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [manualLoading, setManualLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [activeHorizon, setActiveHorizon] = useState<CadenceHorizon>("daily");
  const [localReloadKey, setLocalReloadKey] = useState(0);
  const [supplyGapExpanded, setSupplyGapExpanded] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const encodedId = encodeURIComponent(trackId);

    Promise.all([
      fetch(`/api/tracks/${encodedId}/cutoff-roi`, {
        cache: "no-store",
        signal: controller.signal,
      }).then(async (res) => {
        if (!res.ok) {
          throw new Error(
            await extractApiError(res, "Failed to load Cut-Off ROI")
          );
        }
        return res.json() as Promise<{
          summary: CutoffTrajectorySummary;
          criticalRisks: CriticalRiskItem[];
        }>;
      }),
      fetch(`/api/tracks/${encodedId}/cadence`, {
        cache: "no-store",
        signal: controller.signal,
      }).then(async (res) => {
        if (!res.ok) {
          throw new Error(
            await extractApiError(res, "Failed to load cadence blocks")
          );
        }
        return res.json() as Promise<{ blocks: CadenceBlock[] }>;
      }),
      fetch(`/api/tracks/${encodedId}/effort-ledger`, {
        cache: "no-store",
        signal: controller.signal,
      }).then(async (res) => {
        if (!res.ok) {
          throw new Error(
            await extractApiError(res, "Failed to load effort ledger")
          );
        }
        return res.json() as Promise<
          { report?: EffortToYieldReport } & EffortToYieldReport
        >;
      }),
    ])
      .then(([roiPayload, cadencePayload, effortPayload]) => {
        if (controller.signal.aborted) return;
        setData({
          loadedTrackId: trackId,
          summary: roiPayload.summary,
          criticalRisks: roiPayload.criticalRisks ?? [],
          blocks: cadencePayload.blocks ?? [],
          effortReport: effortPayload.report ?? effortPayload,
        });
        setErrorMsg(null);
        setManualLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        if (controller.signal.aborted) return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Could not load Cut-Off & Cadence workbench."
        );
        setManualLoading(false);
      });

    return () => controller.abort();
  }, [trackId, refreshNonce, localReloadKey]);

  const isLoading = data.loadedTrackId !== trackId && !errorMsg;
  const { summary, criticalRisks, blocks, effortReport } = data;

  const openRisks = useMemo(
    () => criticalRisks.filter((r) => r.status !== "resolved"),
    [criticalRisks]
  );

  const { supplyGapRisks, nonSupplyGapRisks } = useMemo(() => {
    const supply: CriticalRiskItem[] = [];
    const other: CriticalRiskItem[] = [];
    for (const risk of openRisks) {
      if (isSupplyGapRisk(risk)) {
        supply.push(risk);
      } else {
        other.push(risk);
      }
    }
    return { supplyGapRisks: supply, nonSupplyGapRisks: other };
  }, [openRisks]);

  const blocksByHorizon = useMemo(() => {
    const grouped: Record<CadenceHorizon, CadenceBlock[]> = {
      daily: [],
      weekly: [],
      monthly: [],
      quarterly: [],
      final_weeks: [],
    };
    for (const blk of blocks) {
      if (grouped[blk.horizon]) {
        grouped[blk.horizon].push(blk);
      }
    }
    return grouped;
  }, [blocks]);

  const activeBlocks = blocksByHorizon[activeHorizon] ?? [];

  function triggerReload() {
    setManualLoading(true);
    setLocalReloadKey((prev) => prev + 1);
  }

  function handleJumpToSyllabus() {
    if (onJumpToSyllabus) {
      onJumpToSyllabus();
      return;
    }
    if (typeof document !== "undefined") {
      const targetHeading = Array.from(document.querySelectorAll("h2")).find(
        (h) => /official syllabus/i.test(h.textContent ?? "")
      );
      (targetHeading?.closest("section") ?? targetHeading)?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  }

  async function handleRegenerateCadence() {
    setBusyAction("generate");
    setErrorMsg(null);
    setStatusNote(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/cadence`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "generate", horizon: "all" }),
        }
      );
      if (!res.ok) {
        throw new Error(
          await extractApiError(res, "Failed to regenerate cadence")
        );
      }
      const payload = (await res.json()) as { blocks: CadenceBlock[] };
      setData((prev) => ({ ...prev, blocks: payload.blocks ?? [] }));
      setStatusNote(
        `Generated ${payload.blocks?.length ?? 0} scaled blocks across all 5 horizons.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not regenerate cadence."
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRolloverPending() {
    setBusyAction("rollover");
    setErrorMsg(null);
    setStatusNote(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/cadence`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "rollover" }),
        }
      );
      if (!res.ok) {
        throw new Error(
          await extractApiError(res, "Failed to roll over pending blocks")
        );
      }
      const payload = (await res.json()) as {
        rolledOverCount: number;
        blocks: CadenceBlock[];
      };
      setData((prev) => ({ ...prev, blocks: payload.blocks ?? [] }));
      setStatusNote(
        payload.rolledOverCount > 0
          ? `Rolled over ${payload.rolledOverCount} overdue daily block(s) into catch-up queue.`
          : "No overdue daily blocks from prior dates needed rollover."
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not roll over blocks."
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleLaunchBlock(block: CadenceBlock) {
    const targetNodeId =
      block.syllabus_node_ids?.[0] ?? summary?.topRoiNodes?.[0]?.nodeId ?? "";

    if (block.status === "pending") {
      setBusyAction(`launch:${block.id}`);
      try {
        const res = await fetch(
          `/api/tracks/${encodeURIComponent(trackId)}/cadence`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ blockId: block.id, status: "in_progress" }),
          }
        );
        if (res.ok) {
          const payload = (await res.json()) as { block: CadenceBlock };
          setData((prev) => ({
            ...prev,
            blocks: prev.blocks.map((b) =>
              b.id === block.id ? payload.block : b
            ),
          }));
        }
      } catch {
        // Non-blocking: still launch the node callback
      } finally {
        setBusyAction(null);
      }
    }

    onLaunchNode?.(targetNodeId, block.effort_bucket, block.id);
  }

  async function handleCompleteBlock(block: CadenceBlock) {
    setBusyAction(`complete:${block.id}`);
    setErrorMsg(null);
    setStatusNote(null);
    try {
      const patchRes = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/cadence`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            blockId: block.id,
            status: "completed",
            actualMinutes: block.planned_minutes,
          }),
        }
      );
      if (!patchRes.ok) {
        throw new Error(
          await extractApiError(patchRes, "Failed to complete block")
        );
      }
      const patchPayload = (await patchRes.json()) as { block: CadenceBlock };

      // Log corresponding effort ledger event so 4-bucket bar updates immediately
      let nextReport = data.effortReport;
      const ledgerRes = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/effort-ledger`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            syllabusNodeId: block.syllabus_node_ids?.[0] ?? null,
            cadenceBlockId: block.id,
            effortBucket: block.effort_bucket,
            activeSeconds: Math.max(60, block.planned_minutes * 60),
          }),
        }
      );
      if (ledgerRes.ok) {
        const ledgerPayload = (await ledgerRes.json()) as {
          report?: EffortToYieldReport;
        };
        if (ledgerPayload.report) {
          nextReport = ledgerPayload.report;
        }
      }

      setData((prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) =>
          b.id === block.id ? patchPayload.block : b
        ),
        effortReport: nextReport,
      }));
      setStatusNote(
        `Completed ${BLOCK_KIND_LABELS[block.block_kind] ?? block.block_kind} (${block.planned_minutes}m logged to ${BUCKET_META[block.effort_bucket].label}).`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not mark block completed."
      );
    } finally {
      setBusyAction(null);
    }
  }

  // Overall Cut-Off Gauge Calculations
  const gaugeMax = useMemo(() => {
    if (!summary) return 100;
    const stagesTotal = summary.stages.reduce((acc, s) => acc + s.maxScore, 0);
    const maxBaseline = Math.max(
      100,
      stagesTotal,
      summary.overallTargetScore ?? 0,
      summary.overallProjectedScore
    );
    return maxBaseline > 0 ? maxBaseline : 100;
  }, [summary]);

  const projectedGaugePct = summary
    ? Math.min(100, Math.max(0, (summary.overallProjectedScore / gaugeMax) * 100))
    : 0;
  const targetGaugePct =
    summary && summary.overallTargetScore !== null
      ? Math.min(100, Math.max(0, (summary.overallTargetScore / gaugeMax) * 100))
      : null;

  const speedRatioOverall =
    effortReport?.avgSecPerQ &&
    effortReport?.examBenchmarkSecPerQ &&
    effortReport.examBenchmarkSecPerQ > 0
      ? Math.round(
          (effortReport.avgSecPerQ / effortReport.examBenchmarkSecPerQ) * 100
        ) / 100
      : null;

  return (
    <section
      aria-label="Cut-off trajectory and cadence workbench"
      className="space-y-4 rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917] shadow-xs"
    >
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e5dfd5] pb-3">
        <div className="min-w-[min(100%,280px)] flex-1">
          <div className="flex items-center gap-2">
            <Gauge className="h-4 w-4 shrink-0 text-[#9a3412]" aria-hidden="true" />
            <h2 className="font-serif text-base font-semibold tracking-tight text-[#1c1917]">
              Cut-Off Trajectory &amp; Execution Cadence
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-[#57534e]">
            Deterministic ROI prioritization, prerequisite promotion, risk guardrails, and weekday/weekend cadence blocks.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction !== null || isLoading}
            onClick={handleRegenerateCadence}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:border-[#9a3412]/40 hover:bg-[#fff7ed] disabled:opacity-50"
          >
            {busyAction === "generate" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9a3412]" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#9a3412]" />
            )}
            Scale Plan
          </button>

          <button
            type="button"
            disabled={busyAction !== null || isLoading}
            onClick={handleRolloverPending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:border-[#0f766e]/40 hover:bg-teal-50/60 disabled:opacity-50"
          >
            {busyAction === "rollover" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0f766e]" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5 text-[#0f766e]" />
            )}
            Roll Over Pending
          </button>

          {onOpenPivot && (
            <button
              type="button"
              onClick={onOpenPivot}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#9a3412] bg-[#9a3412] px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Dynamic Pivot
            </button>
          )}

          <button
            type="button"
            onClick={triggerReload}
            disabled={manualLoading || isLoading}
            aria-label="Refresh Cut-Off and Cadence workbench"
            className="inline-flex items-center justify-center rounded-lg border border-[#e5dfd5] bg-white p-1.5 text-[#57534e] transition-colors hover:text-[#1c1917] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${manualLoading ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
        >
          {errorMsg}
        </div>
      )}

      {statusNote && (
        <div className="rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-[#0f766e]">
          {statusNote}
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-[#e5dfd5] bg-white py-12 text-xs text-[#57534e]">
          <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
          Computing Cut-Off ROI, risk register, and cadence blocks...
        </div>
      ) : (
        <>
          {/* 1. Cut-Off Margin Gauge */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-[#0f766e]" aria-hidden="true" />
                <span className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                  Cut-Off Margin Gauge
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-[#1c1917]">
                  Projected{" "}
                  <strong>{formatNumber(summary?.overallProjectedScore)}</strong>
                  {summary?.overallTargetScore !== null &&
                    summary?.overallTargetScore !== undefined && (
                      <>
                        {" "}
                        / Target{" "}
                        <strong>
                          {formatNumber(summary.overallTargetScore)}
                        </strong>
                      </>
                    )}
                </span>

                {summary?.overallMargin !== null &&
                summary?.overallMargin !== undefined ? (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                      summary.overallMargin >= 0
                        ? "border-teal-200 bg-teal-50 text-[#0f766e]"
                        : "border-orange-200 bg-[#fff7ed] text-[#9a3412]"
                    }`}
                  >
                    <TrendingUp className="h-3 w-3" aria-hidden="true" />
                    {summary.overallMargin >= 0 ? "+" : ""}
                    {formatNumber(summary.overallMargin)} margin
                  </span>
                ) : (
                  <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-0.5 text-[11px] text-[#57534e]">
                    No target cut-off configured
                  </span>
                )}
              </div>
            </div>

            {/* Gauge Progress Bar with Target Marker */}
            <div className="relative h-3 w-full overflow-hidden rounded-full bg-stone-100 border border-[#e5dfd5]">
              <div
                className={`h-full transition-all ${
                  (summary?.overallMargin ?? 0) >= 0
                    ? "bg-[#0f766e]"
                    : "bg-[#9a3412]"
                }`}
                style={{ width: `${projectedGaugePct}%` }}
              />
              {targetGaugePct !== null && (
                <div
                  title={`Target Cut-Off + Safety Buffer (${formatNumber(summary?.overallTargetScore)})`}
                  className="absolute inset-y-0 w-0.5 bg-[#1c1917]"
                  style={{ left: `${targetGaugePct}%` }}
                />
              )}
            </div>

            {/* Stage Breakdown Pills */}
            {summary && summary.stages.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {summary.stages.map((st) => {
                  const hasTarget = st.targetScore !== null;
                  const ahead = (st.marginVsTarget ?? 0) >= 0;
                  return (
                    <div
                      key={st.stageId}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs"
                    >
                      <span className="font-semibold text-[#1c1917]">
                        {st.stageTitle}
                      </span>
                      <span className="font-mono text-[11px] text-[#57534e]">
                        {formatNumber(st.currentProjectedScore)} /{" "}
                        {formatNumber(st.maxScore, 0)}
                      </span>
                      {st.historicalCutoff !== null && (
                        <span className="font-mono text-[11px] text-[#57534e]">
                          Cutoff {formatNumber(st.historicalCutoff)} +{" "}
                          {formatNumber(st.safetyBuffer)} buf
                        </span>
                      )}
                      {hasTarget && st.marginVsTarget !== null && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                            ahead
                              ? "bg-teal-100 text-[#0f766e]"
                              : "bg-orange-100 text-[#9a3412]"
                          }`}
                        >
                          {ahead ? "+" : ""}
                          {formatNumber(st.marginVsTarget)}
                        </span>
                      )}
                      {st.daysRemaining !== null && (
                        <span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-[#57534e]">
                          <CalendarClock className="h-3 w-3" />
                          {st.daysRemaining}d
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Top ROI Priority Queue Preview */}
            {summary && summary.topRoiNodes.length > 0 && (
              <div className="border-t border-[#e5dfd5] pt-2.5">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                  <span>Top Cut-Off ROI Queue</span>
                  <span>
                    {summary.topRoiNodes.length} leaf node
                    {summary.topRoiNodes.length === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {summary.topRoiNodes.slice(0, 6).map((node) => (
                    <div
                      key={node.nodeId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-[#1c1917]">
                          {node.title}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#57534e]">
                          <span className="font-semibold text-[#9a3412]">
                            ROI {formatNumber(node.roiScore)}
                          </span>
                          <span>+{formatNumber(node.expectedMarksGain)}m</span>
                          <span>M{node.effectiveStageMaturity}</span>
                          {node.promotedForPrerequisiteOfNodeIds.length > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-teal-50 px-1 text-[#0f766e]">
                              <GitBranch className="h-2.5 w-2.5" />
                              Promoted
                            </span>
                          )}
                          {node.blockedByPrerequisiteIds.length > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1 text-amber-900">
                              Prereq wait
                            </span>
                          )}
                        </div>
                      </div>
                      {onLaunchNode && (
                        <button
                          type="button"
                          onClick={() => onLaunchNode(node.nodeId, "acquire")}
                          title={`Launch ${node.title}`}
                          className="shrink-0 rounded-md border border-[#e5dfd5] bg-white p-1 text-[#9a3412] transition-colors hover:bg-[#fff7ed]"
                        >
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 2. Critical-Risk Strip */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                <AlertOctagon
                  className="h-4 w-4 text-[#9a3412]"
                  aria-hidden="true"
                />
                Critical-Risk Strip
              </span>
              <span className="shrink-0 font-mono text-[11px] text-[#57534e]">
                {openRisks.length} open
              </span>
            </div>

            {openRisks.length === 0 ? (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-medium text-[#0f766e]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                No open critical risks
              </div>
            ) : (
              <div className="space-y-2">
                {supplyGapRisks.length > 0 &&
                  (() => {
                    const topSeverity = getHighestSeverity(supplyGapRisks);
                    const barStyle =
                      RISK_SEVERITY_STYLES[topSeverity] ??
                      RISK_SEVERITY_STYLES.high;
                    const count = supplyGapRisks.length;
                    return (
                      <div
                        className={`rounded-xl border px-3 py-2 text-xs ${barStyle.container}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-[min(100%,240px)] flex-1 items-center gap-2">
                            <AlertTriangle
                              className="h-3.5 w-3.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span
                              className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none ${barStyle.pill}`}
                            >
                              {barStyle.label}
                            </span>
                            <span className="min-w-0 font-medium">
                              {count} high-weight syllabus{" "}
                              {count === 1 ? "topic needs" : "topics need"} study
                              material (0 sources)
                            </span>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={handleJumpToSyllabus}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-current/25 bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-[#9a3412] transition-colors hover:bg-white"
                            >
                              Fix in Syllabus tab →
                            </button>
                            <button
                              type="button"
                              aria-expanded={supplyGapExpanded}
                              onClick={() =>
                                setSupplyGapExpanded((prev) => !prev)
                              }
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-current/20 bg-white/70 px-2 py-1 text-[11px] font-medium text-[#1c1917] transition-colors hover:bg-white"
                            >
                              {supplyGapExpanded ? (
                                <>
                                  <ChevronUp
                                    className="h-3 w-3 shrink-0"
                                    aria-hidden="true"
                                  />
                                  Hide
                                </>
                              ) : (
                                <>
                                  <ChevronDown
                                    className="h-3 w-3 shrink-0"
                                    aria-hidden="true"
                                  />
                                  Show details ({count})
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        {supplyGapExpanded && (
                          <div className="mt-2 flex flex-wrap gap-1.5 border-t border-current/15 pt-2">
                            {supplyGapRisks.map((risk) => {
                              const riskStyle =
                                RISK_SEVERITY_STYLES[risk.severity] ??
                                RISK_SEVERITY_STYLES.high;
                              const snapshotText = formatRiskSnapshot(risk);
                              const displayTitle =
                                risk.node_title?.trim() || risk.title;
                              return (
                                <div
                                  key={risk.id}
                                  title={
                                    snapshotText
                                      ? `${risk.title} · ${snapshotText}`
                                      : risk.title
                                  }
                                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-current/20 bg-white/90 px-2.5 py-0.5 text-[11px] text-[#1c1917]"
                                >
                                  <span
                                    className={`shrink-0 rounded-full border px-1.5 py-0 text-[9px] font-semibold uppercase leading-4 ${riskStyle.pill}`}
                                  >
                                    {riskStyle.label}
                                  </span>
                                  <span className="min-w-0 truncate font-medium">
                                    {displayTitle}
                                  </span>
                                  {snapshotText && (
                                    <span className="shrink-0 font-mono text-[10px] text-[#57534e]">
                                      · {snapshotText}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                {nonSupplyGapRisks.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {nonSupplyGapRisks.map((risk) => {
                      const style =
                        RISK_SEVERITY_STYLES[risk.severity] ??
                        RISK_SEVERITY_STYLES.high;
                      const snapshotText = formatRiskSnapshot(risk);
                      return (
                        <div
                          key={risk.id}
                          title={
                            snapshotText
                              ? `${risk.title} · ${snapshotText}`
                              : risk.title
                          }
                          className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${style.container}`}
                        >
                          <AlertTriangle
                            className="h-3 w-3 shrink-0"
                            aria-hidden="true"
                          />
                          <span
                            className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none ${style.pill}`}
                          >
                            {style.label}
                          </span>
                          <span className="min-w-0 truncate font-medium">
                            {risk.title}
                            {snapshotText ? (
                              <span className="ml-1.5 font-mono text-[11px] font-normal opacity-80">
                                · {snapshotText}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 3. 4-Bucket Effort Split Bar */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Activity
                  className="h-4 w-4 shrink-0 text-[#9a3412]"
                  aria-hidden="true"
                />
                <span className="text-xs font-semibold uppercase tracking-wider text-[#57534e]">
                  4-Bucket Effort Split &amp; Speed Telemetry
                </span>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-xs">
                <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[11px] text-[#1c1917]">
                  <Clock className="h-3 w-3 text-[#57534e]" />
                  {formatNumber(effortReport?.totalActiveHours ?? 0)}h active
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[11px] text-[#0f766e]">
                  {formatNumber(effortReport?.verifiedMaturityPoints ?? 0, 0)}m
                  pts ({formatNumber(effortReport?.maturityGainPerHour ?? 0)}/hr)
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${
                    speedRatioOverall !== null && speedRatioOverall > 1.25
                      ? "border-orange-300 bg-[#fff7ed] text-[#9a3412]"
                      : "border-teal-200 bg-teal-50 text-[#0f766e]"
                  }`}
                >
                  <Flame className="h-3 w-3" aria-hidden="true" />
                  {effortReport?.avgSecPerQ !== null &&
                  effortReport?.avgSecPerQ !== undefined
                    ? `${formatNumber(effortReport.avgSecPerQ)}s/q`
                    : "No speed data"}
                  {effortReport?.examBenchmarkSecPerQ
                    ? ` vs ${formatNumber(effortReport.examBenchmarkSecPerQ)}s bench`
                    : ""}
                  {speedRatioOverall !== null ? ` (${speedRatioOverall}x)` : ""}
                </span>
              </div>
            </div>

            {/* Stacked 4-Bucket Bar */}
            <div className="flex h-2 w-full overflow-hidden rounded-full border border-[#e5dfd5] bg-stone-100">
              {(effortReport?.buckets ?? []).map((b) => {
                if (b.sharePercent <= 0) return null;
                return (
                  <div
                    key={b.bucket}
                    title={`${b.label}: ${b.sharePercent}% (${b.activeMinutes}m)`}
                    className={`${BUCKET_META[b.bucket].barClass} h-full transition-all`}
                    style={{ width: `${b.sharePercent}%` }}
                  />
                );
              })}
            </div>

            {/* 4 Bucket Breakdown Pills */}
            <div className="grid grid-cols-2 gap-1.5 md:grid-cols-4">
              {(
                effortReport?.buckets ??
                (["acquire", "consolidate", "verify", "sharpen"] as const).map(
                  (bucket) => ({
                    bucket,
                    label: BUCKET_META[bucket].label,
                    activeMinutes: 0,
                    sharePercent: 0,
                    questionsAttempted: 0,
                  })
                )
              ).map((b) => (
                <div
                  key={b.bucket}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${BUCKET_META[b.bucket].barClass}`}
                    />
                    <span className="truncate font-medium text-[#1c1917]">
                      {b.label}
                    </span>
                  </div>
                  <div className="shrink-0 whitespace-nowrap text-right font-mono text-[11px] text-[#57534e]">
                    <span className="font-semibold text-[#1c1917]">
                      {formatNumber(b.sharePercent)}%
                    </span>{" "}
                    · {Math.round(b.activeMinutes)}m
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 4. Horizon Tabs + Cadence Blocks */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] pb-2.5">
              <div
                role="tablist"
                aria-label="Cadence execution horizons"
                className="flex flex-wrap gap-1.5"
              >
                {HORIZON_TABS.map((tab) => {
                  const selected = activeHorizon === tab.key;
                  const count = blocksByHorizon[tab.key]?.length ?? 0;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveHorizon(tab.key)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        selected
                          ? "border-[#9a3412] bg-[#9a3412] text-white"
                          : "border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917] hover:bg-[#fff7ed]"
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                          selected
                            ? "bg-white/20 text-white"
                            : "bg-white text-[#57534e]"
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <span className="inline-flex items-center gap-1 text-[11px] text-[#57534e]">
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                {HORIZON_TABS.find((t) => t.key === activeHorizon)?.hint}
              </span>
            </div>

            {activeBlocks.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#e5dfd5] bg-[#faf8f5] px-4 py-6 text-center text-xs text-[#57534e]">
                No blocks scheduled in this horizon yet. Click{" "}
                <strong>Scale Plan</strong> above to generate horizon blocks.
              </div>
            ) : (
              <div className="space-y-2">
                {activeBlocks.map((block) => {
                  const bucketStyle = BUCKET_META[block.effort_bucket];
                  const customLabel = parseBlockYieldLabel(
                    block.yield_delta_json
                  );
                  const isCompleted = block.status === "completed";
                  const isRolled = block.status === "rolled_over";
                  const isBusyComplete = busyAction === `complete:${block.id}`;
                  const isBusyLaunch = busyAction === `launch:${block.id}`;

                  return (
                    <div
                      key={block.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${
                        isCompleted
                          ? "border-teal-200 bg-teal-50/40"
                          : isRolled
                            ? "border-stone-200 bg-stone-50 opacity-75"
                            : "border-[#e5dfd5] bg-[#faf8f5]"
                      }`}
                    >
                      <div className="min-w-[min(100%,260px)] flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-[#1c1917]">
                            {customLabel ||
                              BLOCK_KIND_LABELS[block.block_kind] ||
                              block.block_kind}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${bucketStyle.badgeClass}`}
                          >
                            {bucketStyle.label}
                          </span>
                          <span className="font-mono text-[11px] text-[#57534e]">
                            {block.scheduled_date} · {block.planned_minutes}m
                            {block.actual_minutes > 0
                              ? ` (${block.actual_minutes}m logged)`
                              : ""}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium capitalize ${
                              isCompleted
                                ? "bg-teal-100 text-[#0f766e]"
                                : block.status === "in_progress"
                                  ? "bg-orange-100 text-[#9a3412]"
                                  : isRolled
                                    ? "bg-stone-200 text-stone-700"
                                    : "bg-white text-[#57534e] border border-[#e5dfd5]"
                            }`}
                          >
                            {block.status.replace("_", " ")}
                          </span>
                        </div>

                        {block.node_titles && block.node_titles.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {block.node_titles.map((title, idx) => (
                              <span
                                key={`${block.id}-${idx}`}
                                className="rounded-md border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] text-[#57534e]"
                              >
                                {title}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {!isCompleted && !isRolled && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleLaunchBlock(block)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#9a3412]/30 bg-white px-2.5 py-1 text-xs font-medium text-[#9a3412] transition-colors hover:bg-[#fff7ed] disabled:opacity-50"
                            >
                              {isBusyLaunch ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Play className="h-3 w-3" />
                              )}
                              Launch Block
                            </button>

                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleCompleteBlock(block)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#0f766e] px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-[#0d5f59] disabled:opacity-50"
                            >
                              {isBusyComplete ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3 w-3" />
                              )}
                              Mark Complete
                            </button>
                          </>
                        )}

                        {isCompleted && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#0f766e]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Done
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
