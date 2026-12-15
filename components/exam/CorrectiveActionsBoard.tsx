"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Filter,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Target,
} from "lucide-react";
import { ModalDialog } from "@/components/ModalDialog";
import {
  ERROR_BUCKET_META,
  type CorrectiveAction,
  type CorrectiveActionStatus,
  type ErrorBucket,
} from "@/types/study-studio-v6-7";
import type { MaturityLevel } from "@/types/study-studio-v6-5";

export interface CorrectiveActionsBoardProps {
  trackId: string;
  refreshNonce?: number;
  onActionVerified?: () => void;
}

type StatusGroupFilter = "all" | "open" | "active_review" | "verified_closed";
type BucketFilter = "all" | ErrorBucket;

const BUCKET_ORDER: readonly ErrorBucket[] = [
  "supply_gap",
  "concept_decay",
  "silly_misread",
  "strategy_time_trap",
];

const BUCKET_BADGE_STYLES: Record<ErrorBucket, string> = {
  supply_gap: "border-amber-300 bg-amber-50 text-amber-900",
  concept_decay: "border-orange-300 bg-[#fff7ed] text-[#9a3412]",
  silly_misread: "border-stone-300 bg-stone-100 text-[#1c1917]",
  strategy_time_trap: "border-rose-300 bg-rose-50 text-rose-900",
};

const STATUS_META: Record<
  CorrectiveActionStatus,
  { label: string; pillClass: string }
> = {
  open: {
    label: "Open",
    pillClass: "border-orange-200 bg-[#fff7ed] text-[#9a3412]",
  },
  in_progress: {
    label: "In Progress",
    pillClass: "border-amber-200 bg-amber-50 text-amber-900",
  },
  awaiting_verification: {
    label: "Awaiting Verification",
    pillClass: "border-stone-300 bg-stone-100 text-[#1c1917]",
  },
  verified_closed: {
    label: "Verified Closed",
    pillClass: "border-teal-200 bg-teal-50 text-[#0f766e]",
  },
};

interface DrillQuestion {
  id: string;
  tag: string;
  prompt: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rotateOptions(
  correctOption: string,
  distractors: [string, string, string],
  targetIndex: number
): { options: string[]; correctIndex: number } {
  const safeIndex = ((targetIndex % 4) + 4) % 4;
  const result = new Array<string>(4);
  let dIdx = 0;
  for (let i = 0; i < 4; i += 1) {
    if (i === safeIndex) {
      result[i] = correctOption;
    } else {
      result[i] = distractors[dIdx];
      dIdx += 1;
    }
  }
  return { options: result, correctIndex: safeIndex };
}

function buildVerificationDrillQuestions(
  action: CorrectiveAction
): DrillQuestion[] {
  const topic = action.node_title?.trim() || "this syllabus competency";
  const hint =
    action.remediation_plan?.targetChunkHint?.trim() ||
    `the authoritative rule set for ${topic}`;
  const firstStep =
    action.remediation_plan?.steps?.[0]?.trim() ||
    `Verify the core principle in ${topic} against primary notes.`;
  const rootSnippet = action.root_cause_note.trim().slice(0, 140);
  const seed = hashSeed(`${action.id}:${action.error_bucket}:${topic}`);

  const bucketFocus =
    action.error_bucket === "supply_gap"
      ? {
          q2Tag: "Primary Source Check",
          q2Prompt: `Before answering unseen exam items on "${topic}", which source-grounding check closes a Supply Gap reliably?`,
          q2Correct:
            "Anchor the rule directly to verbatim statutory/primary source excerpts and note one explicit exception.",
          q2Distractors: [
            "Rely on a vague memory of secondary summaries without checking primary wording.",
            "Skip source mapping and memorize only the answer key letter from one past question.",
            "Guess based on surface tone without verifying definitions.",
          ] as [string, string, string],
        }
      : action.error_bucket === "silly_misread"
        ? {
            q2Tag: "Negation & Qualifier Trap",
            q2Prompt: `A question stem on "${topic}" asks: "Which of the following statements is LEAST defensible EXCEPT under an explicit statutory proviso?" How must you frame your selection?`,
            q2Correct:
              "Decompose double qualifiers (LEAST + EXCEPT) first and test each choice literally against the core rule.",
            q2Distractors: [
              "Pick the first statement that looks broadly true in general life.",
              "Ignore 'EXCEPT' and treat the prompt as a standard true-statement check.",
              "Eliminate options solely by length before reading the stem's polarity.",
            ] as [string, string, string],
          }
        : action.error_bucket === "strategy_time_trap"
          ? {
              q2Tag: "Pacing & EV Discipline",
              q2Prompt: `You encounter a dense multi-layered trap on "${topic}" at 55 seconds during Pass 1 with negative marking active. What preserves net score EV?`,
              q2Correct:
                "Flag and skip cleanly before 60s, bank sure-shot marks in Pass 1, and revisit only if 50-50 elimination yields positive EV.",
              q2Distractors: [
                "Spend 3+ minutes stubbornly re-reading until sunk-cost bias forces a wild guess.",
                "Select an arbitrary option immediately with zero elimination.",
                "Abandon Pass 1 pacing across the rest of the section to force closure on one item.",
              ] as [string, string, string],
            }
          : {
              q2Tag: "Exception & Boundary Rule",
              q2Prompt: `When testing conceptual mastery of "${topic}" (${hint}), what distinguishes a genuine rule from a distractor trap?`,
              q2Correct:
                "Checking whether the fact pattern satisfies every necessary precondition before applying the rule or its narrow exception.",
              q2Distractors: [
                "Assuming the general rule applies automatically whenever familiar keywords appear.",
                "Treating an exception as broader than the parent principle.",
                "Applying an unrelated analogy even when statutory preconditions fail.",
              ] as [string, string, string],
            };

  const q1Set = rotateOptions(
    `Isolate the exact condition raised in your autopsy ("${rootSnippet}") and verify the controlling rule against ${hint}.`,
    [
      "Skim past the mistake without articulating why the distractor looked tempting.",
      "Memorize the question number rather than the underlying principle.",
      "Assume the next mock will not test the boundary condition again.",
    ],
    (seed + 1) % 4
  );

  const q2Set = rotateOptions(
    bucketFocus.q2Correct,
    bucketFocus.q2Distractors,
    (seed + 2) % 4
  );

  const q3Set = rotateOptions(
    "Apply the controlling principle element-by-element to the given facts, testing any statutory/conceptual proviso before concluding.",
    [
      "Jump straight to the desired outcome and backfill reasons afterward.",
      "Reverse the burden or threshold condition so an edge case overrides the main rule.",
      "Import unstated external facts that contradict the prompt.",
    ],
    (seed + 3) % 4
  );

  const q4Set = rotateOptions(
    "Compare the two surviving options strictly on the operative qualifier in the stem and eliminate the one that over-generalizes.",
    [
      "Choose whichever option repeats the exact buzzword from the prompt regardless of logic.",
      "Pick randomly between the two without checking scope words like 'always' or 'only'.",
      "Switch away from your reasoned choice purely out of second-guessing.",
    ],
    (seed + 0) % 4
  );

  const q5Set = rotateOptions(
    `Execute "${firstStep}" and verify recall accuracy (>= ${action.remediation_plan?.passAccuracyThreshold ?? 80}%) on fresh unseen items.`,
    [
      "Mark the corrective action closed immediately without running any verification check.",
      "Review only passively by highlighting the same line again without testing recall.",
      "Defer verification indefinitely until the night before the final exam.",
    ],
    (seed + 2) % 4
  );

  return [
    {
      id: "q1",
      tag: "Root-Cause Isolation",
      prompt: `For "${topic}" (${ERROR_BUCKET_META[action.error_bucket].shortLabel}), which action directly resolves the diagnosed root cause?`,
      ...q1Set,
      explanation: `Closing a ${ERROR_BUCKET_META[action.error_bucket].label} item requires verifying the exact failure condition against ${hint}.`,
    },
    {
      id: "q2",
      tag: bucketFocus.q2Tag,
      prompt: bucketFocus.q2Prompt,
      ...q2Set,
      explanation: `This directly targets the ${ERROR_BUCKET_META[action.error_bucket].shortLabel} failure pattern.`,
    },
    {
      id: "q3",
      tag: "Controlled Scenario Check",
      prompt: `In an unseen problem on "${topic}", two facts trigger the base principle while a third fact tests a boundary clause. What is the valid reasoning path?`,
      ...q3Set,
      explanation:
        "Testing every precondition and boundary proviso in order prevents over-generalization traps.",
    },
    {
      id: "q4",
      tag: "50-50 Discriminator Check",
      prompt: `You have narrowed an item on "${topic}" down to two plausible choices. Which elimination criterion gives the highest accuracy?`,
      ...q4Set,
      explanation:
        "Operative stem qualifiers and scope boundaries cleanly separate accurate rules from over-broad distractors.",
    },
    {
      id: "q5",
      tag: "Verification Standard",
      prompt: `Before promoting "${topic}" to verified readiness, which completion check meets your remediation plan?`,
      ...q5Set,
      explanation:
        "Closure requires active execution of the remediation step followed by independent >= 80% verification.",
    },
  ];
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const trimmed = iso.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : trimmed;
}

export function CorrectiveActionsBoard({
  trackId,
  refreshNonce = 0,
  onActionVerified,
}: CorrectiveActionsBoardProps) {
  const [actions, setActions] = useState<CorrectiveAction[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [manualRefreshCount, setManualRefreshCount] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusGroupFilter>("all");
  const [bucketFilter, setBucketFilter] = useState<BucketFilter>("all");
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  // Create quick autopsy action form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newBucket, setNewBucket] = useState<ErrorBucket>("concept_decay");
  const [newRootCause, setNewRootCause] = useState("");
  const [newChunkHint, setNewChunkHint] = useState("");
  const [creating, setCreating] = useState(false);

  // 5-Q Verification Drill modal state
  const [drillAction, setDrillAction] = useState<CorrectiveAction | null>(null);

  const requestKey = `${trackId}:${refreshNonce}:${manualRefreshCount}`;
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    fetch(`/api/tracks/${encodeURIComponent(trackId)}/corrective-actions`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            body?.error || `Failed to load corrective actions (${res.status})`
          );
        }
        return (await res.json()) as { actions?: CorrectiveAction[] };
      })
      .then((payload) => {
        if (!active) return;
        setActions(Array.isArray(payload.actions) ? payload.actions : []);
        setErrorMsg(null);
        setLoadedKey(requestKey);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Could not load corrective actions."
        );
        setLoadedKey(requestKey);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [trackId, requestKey]);

  const counts = useMemo(() => {
    const open = actions.filter((a) => a.status === "open").length;
    const activeReview = actions.filter(
      (a) =>
        a.status === "in_progress" || a.status === "awaiting_verification"
    ).length;
    const verifiedClosed = actions.filter(
      (a) => a.status === "verified_closed"
    ).length;
    return { total: actions.length, open, activeReview, verifiedClosed };
  }, [actions]);

  const filteredByBucket = useMemo(() => {
    if (bucketFilter === "all") return actions;
    return actions.filter((a) => a.error_bucket === bucketFilter);
  }, [actions, bucketFilter]);

  const openItems = useMemo(
    () => filteredByBucket.filter((a) => a.status === "open"),
    [filteredByBucket]
  );
  const activeReviewItems = useMemo(
    () =>
      filteredByBucket.filter(
        (a) =>
          a.status === "in_progress" || a.status === "awaiting_verification"
      ),
    [filteredByBucket]
  );
  const closedItems = useMemo(
    () => filteredByBucket.filter((a) => a.status === "verified_closed"),
    [filteredByBucket]
  );

  async function handleStatusChange(
    actionId: string,
    nextStatus: Exclude<CorrectiveActionStatus, "verified_closed">
  ) {
    setBusyActionId(actionId);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/corrective-actions`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actionId, status: nextStatus }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        action?: CorrectiveAction;
        error?: string;
      } | null;
      if (!res.ok || !data?.action) {
        throw new Error(
          data?.error || `Failed to update status (${res.status})`
        );
      }
      setActions((prev) =>
        prev.map((item) => (item.id === actionId ? data.action! : item))
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not update corrective action status."
      );
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleCreateAction(e: FormEvent) {
    e.preventDefault();
    const note = newRootCause.trim();
    if (!note) return;

    setCreating(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/corrective-actions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            errorBucket: newBucket,
            rootCauseNote: note,
            remediationPlan: newChunkHint.trim()
              ? { targetChunkHint: newChunkHint.trim() }
              : undefined,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        action?: CorrectiveAction;
        error?: string;
      } | null;
      if (!res.ok || !data?.action) {
        throw new Error(
          data?.error || `Failed to log corrective action (${res.status})`
        );
      }
      setActions((prev) => {
        const exists = prev.some((a) => a.id === data.action!.id);
        if (exists) {
          return prev.map((a) => (a.id === data.action!.id ? data.action! : a));
        }
        return [data.action!, ...prev];
      });
      setNewRootCause("");
      setNewChunkHint("");
      setShowCreateForm(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not create corrective action."
      );
    } finally {
      setCreating(false);
    }
  }

  function handleActionUpdatedFromDrill(
    updatedAction: CorrectiveAction,
    verifiedPassed: boolean
  ) {
    setActions((prev) =>
      prev.map((item) => (item.id === updatedAction.id ? updatedAction : item))
    );
    if (verifiedPassed) {
      onActionVerified?.();
    }
  }

  const renderActionCard = (action: CorrectiveAction) => {
    const bucketMeta = ERROR_BUCKET_META[action.error_bucket];
    const statusMeta = STATUS_META[action.status];
    const plan = action.remediation_plan;
    const threshold = plan?.passAccuracyThreshold ?? 80;
    const isClosed = action.status === "verified_closed";
    const isBusy = busyActionId === action.id;

    return (
      <article
        key={action.id}
        className={`rounded-xl border p-3.5 transition-colors ${
          isClosed
            ? "border-teal-200/80 bg-teal-50/35"
            : "border-[#e5dfd5] bg-white"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${BUCKET_BADGE_STYLES[action.error_bucket]}`}
              >
                {bucketMeta.shortLabel}
              </span>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusMeta.pillClass}`}
              >
                {statusMeta.label}
              </span>
              {action.stage_title && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
                  <Layers className="h-3 w-3" aria-hidden="true" />
                  {action.stage_title}
                </span>
              )}
              {action.deadline_date && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[10px] text-[#57534e]">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  Due {formatShortDate(action.deadline_date)}
                </span>
              )}
            </div>

            <h3 className="flex items-center gap-1.5 font-serif text-sm font-semibold text-[#1c1917]">
              <Target
                className={`h-3.5 w-3.5 shrink-0 ${
                  isClosed ? "text-[#0f766e]" : "text-[#9a3412]"
                }`}
                aria-hidden="true"
              />
              <span className="truncate">
                {action.node_title || "Track-Wide Remediation"}
              </span>
            </h3>
          </div>

          {!isClosed ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {action.status === "open" && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleStatusChange(action.id, "in_progress")}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-[11px] font-medium text-[#1c1917] transition-colors hover:border-[#9a3412]/40 hover:bg-[#fff7ed] disabled:opacity-50"
                >
                  <Play className="h-3 w-3 text-[#9a3412]" aria-hidden="true" />
                  Start
                </button>
              )}
              {action.status === "in_progress" && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    void handleStatusChange(action.id, "awaiting_verification")
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-[11px] font-medium text-[#1c1917] transition-colors hover:border-[#0f766e]/40 hover:bg-teal-50 disabled:opacity-50"
                >
                  Ready to Verify
                </button>
              )}
              <button
                type="button"
                onClick={() => setDrillAction(action)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#7c2d12]"
              >
                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Take 5-Q Verification Drill
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0f766e]">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Verified Closed
            </span>
          )}
        </div>

        <p className="mt-2 text-xs leading-relaxed text-[#1c1917]">
          <span className="font-semibold text-[#57534e]">Root cause: </span>
          {action.root_cause_note}
        </p>

        {plan && (plan.targetChunkHint || plan.steps.length > 0) && (
          <div className="mt-2.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-[#1c1917]">
                <BookOpen
                  className="h-3 w-3 text-[#0f766e]"
                  aria-hidden="true"
                />
                {plan.targetChunkHint || "Remediation Steps"}
              </span>
              <span className="font-mono text-[10px] font-semibold text-[#57534e]">
                Gate: &ge; {threshold}%
              </span>
            </div>
            {plan.steps.length > 0 && (
              <ul className="mt-1.5 space-y-1 text-[11px] text-[#57534e]">
                {plan.steps.map((stepText, idx) => (
                  <li key={`${action.id}-step-${idx}`} className="flex gap-1.5">
                    <span className="font-mono text-[10px] font-semibold text-[#9a3412]">
                      {idx + 1}.
                    </span>
                    <span>{stepText}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {isClosed && action.verification_evidence_id && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[#0f766e]">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              Evidence:{" "}
              <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] border border-teal-200">
                {action.verification_evidence_id}
              </code>
            </span>
            {action.closed_at && (
              <span className="text-[#57534e]">
                · Closed {formatShortDate(action.closed_at)}
              </span>
            )}
          </div>
        )}
      </article>
    );
  };

  const showOpenGroup = statusFilter === "all" || statusFilter === "open";
  const showActiveGroup =
    statusFilter === "all" || statusFilter === "active_review";
  const showClosedGroup =
    statusFilter === "all" || statusFilter === "verified_closed";

  return (
    <section
      aria-label="Evidence-Gated Corrective Actions Board"
      className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4 text-[#1c1917]"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5dfd5] pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck
              className="h-4 w-4 text-[#9a3412]"
              aria-hidden="true"
            />
            <h2 className="font-serif text-base font-semibold text-[#1c1917]">
              Corrective Actions Board
            </h2>
            {!loading && (
              <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5 text-[11px] font-medium text-[#57534e]">
                {counts.open + counts.activeReview} active ·{" "}
                {counts.verifiedClosed} closed
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[#57534e]">
            Autopsy mistakes stay open until closed by an independent &ge;80%
            verification drill, timed mock, or oral defense.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreateForm((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
          >
            <Plus className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
            Log Autopsy Action
          </button>

          <button
            type="button"
            onClick={() => setManualRefreshCount((c) => c + 1)}
            disabled={loading}
            aria-label="Refresh corrective actions"
            className="inline-flex items-center justify-center rounded-lg border border-[#e5dfd5] bg-white p-1.5 text-[#57534e] transition-colors hover:text-[#1c1917] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {showCreateForm && (
        <form
          onSubmit={(e) => void handleCreateAction(e)}
          className="mt-3 rounded-xl border border-[#e5dfd5] bg-white p-3.5 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[#9a3412]">
              New Error-Autopsy Action
            </h3>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="text-xs text-[#57534e] hover:text-[#1c1917]"
            >
              Cancel
            </button>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">Error Bucket *</span>
              <select
                value={newBucket}
                onChange={(e) => setNewBucket(e.target.value as ErrorBucket)}
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              >
                {BUCKET_ORDER.map((bucket) => (
                  <option key={bucket} value={bucket}>
                    {ERROR_BUCKET_META[bucket].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs">
              <span className="font-medium text-[#1c1917]">
                Target Source / Section Hint
              </span>
              <input
                type="text"
                value={newChunkHint}
                onChange={(e) => setNewChunkHint(e.target.value)}
                placeholder="e.g., Contract Act Sec 23–25 exceptions"
                className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
              />
            </label>
          </div>
          <label className="block text-xs">
            <span className="font-medium text-[#1c1917]">
              Root Cause Diagnosis *
            </span>
            <textarea
              required
              rows={2}
              value={newRootCause}
              onChange={(e) => setNewRootCause(e.target.value)}
              placeholder="What broke down under exam conditions, and what exact rule/trap must be re-verified?"
              className="mt-1 w-full rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#1c1917] outline-none focus:border-[#9a3412]"
            />
          </label>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creating || !newRootCause.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {creating && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              Save Corrective Action
            </button>
          </div>
        </form>
      )}

      {/* Filter Bars */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Corrective action status groups"
          className="flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              { key: "all", label: `All (${counts.total})` },
              { key: "open", label: `Open (${counts.open})` },
              {
                key: "active_review",
                label: `In Progress & Awaiting (${counts.activeReview})`,
              },
              {
                key: "verified_closed",
                label: `Verified Closed (${counts.verifiedClosed})`,
              },
            ] as const
          ).map((tab) => {
            const active = statusFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.key)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "border-[#1c1917] bg-[#1c1917] text-white"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Filter
            className="mr-0.5 h-3.5 w-3.5 text-[#57534e]"
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={() => setBucketFilter("all")}
            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              bucketFilter === "all"
                ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
            }`}
          >
            All Buckets
          </button>
          {BUCKET_ORDER.map((bucket) => {
            const active = bucketFilter === bucket;
            return (
              <button
                key={bucket}
                type="button"
                onClick={() => setBucketFilter(bucket)}
                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                {ERROR_BUCKET_META[bucket].shortLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Body */}
      {loading && actions.length === 0 ? (
        <div className="mt-4 flex items-center justify-center gap-2 rounded-xl border border-dashed border-[#e5dfd5] bg-white py-8 text-xs text-[#57534e]">
          <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" />
          Loading corrective actions...
        </div>
      ) : filteredByBucket.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-[#e5dfd5] bg-white px-4 py-6 text-center">
          <CheckCircle2
            className="mx-auto h-6 w-6 text-[#0f766e]"
            aria-hidden="true"
          />
          <p className="mt-2 text-sm font-medium text-[#1c1917]">
            No corrective actions match this view
          </p>
          <p className="mt-1 text-xs text-[#57534e]">
            Mistakes logged from mock autopsies or Dangerous Misconceptions
            appear here for evidence-gated verification.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {showOpenGroup && openItems.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9a3412]">
                  Open ({openItems.length})
                </h3>
              </div>
              <div className="space-y-2.5">
                {openItems.map(renderActionCard)}
              </div>
            </div>
          )}

          {showActiveGroup && activeReviewItems.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-900">
                  In Progress &amp; Awaiting Verification (
                  {activeReviewItems.length})
                </h3>
              </div>
              <div className="space-y-2.5">
                {activeReviewItems.map(renderActionCard)}
              </div>
            </div>
          )}

          {showClosedGroup && closedItems.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#0f766e]">
                  Verified Closed ({closedItems.length})
                </h3>
              </div>
              <div className="space-y-2.5">
                {closedItems.map(renderActionCard)}
              </div>
            </div>
          )}

          {((statusFilter === "open" && openItems.length === 0) ||
            (statusFilter === "active_review" &&
              activeReviewItems.length === 0) ||
            (statusFilter === "verified_closed" &&
              closedItems.length === 0)) && (
            <div className="rounded-xl border border-dashed border-[#e5dfd5] bg-white px-4 py-5 text-center text-xs text-[#57534e]">
              No corrective actions in this status group yet.
            </div>
          )}
        </div>
      )}

      {/* 5-Q Verification Drill Modal */}
      <ModalDialog
        open={Boolean(drillAction)}
        onClose={() => setDrillAction(null)}
        title="5-Question Verification Drill"
        subtitle={
          drillAction
            ? `${drillAction.node_title || "Track-Wide Remediation"} · ${ERROR_BUCKET_META[drillAction.error_bucket].label}`
            : undefined
        }
        maxWidthClass="max-w-2xl"
      >
        {drillAction ? (
          <VerificationDrillModalBody
            key={drillAction.id}
            action={drillAction}
            onClose={() => setDrillAction(null)}
            onResult={handleActionUpdatedFromDrill}
          />
        ) : null}
      </ModalDialog>
    </section>
  );
}

interface DrillSubmissionState {
  passed: boolean;
  accuracyPercent: number;
  correctCount: number;
  requiredThreshold: number;
  message: string;
  promotedNodeId: string | null;
  stageMaturityLevel: MaturityLevel | null;
}

function VerificationDrillModalBody({
  action,
  onClose,
  onResult,
}: {
  action: CorrectiveAction;
  onClose: () => void;
  onResult: (updated: CorrectiveAction, passed: boolean) => void;
}) {
  const questions = useMemo(
    () => buildVerificationDrillQuestions(action),
    [action]
  );
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submission, setSubmission] = useState<DrillSubmissionState | null>(
    null
  );

  const answeredCount = Object.keys(answers).length;
  const allAnswered = answeredCount === questions.length;
  const threshold = action.remediation_plan?.passAccuracyThreshold ?? 80;

  async function handleSubmitDrill() {
    if (!allAnswered || submitting) return;
    setSubmitting(true);
    setSubmitError(null);

    let correctCount = 0;
    for (const q of questions) {
      if (answers[q.id] === q.correctIndex) {
        correctCount += 1;
      }
    }
    const accuracyPercent = Math.round((correctCount / questions.length) * 100);
    const evidenceId = `vdrill-${action.id.slice(0, 8)}-${Date.now().toString(36)}`;

    try {
      const res = await fetch(
        `/api/corrective-actions/${encodeURIComponent(action.id)}/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            verificationEvidenceId: evidenceId,
            evidenceType: "verification_drill",
            accuracyPercent,
            totalQuestions: questions.length,
            stageId: action.stage_id,
            notes: `5-Q Verification Drill (${correctCount}/${questions.length})`,
          }),
        }
      );

      const data = (await res.json().catch(() => null)) as {
        action?: CorrectiveAction;
        promotedNodeId?: string | null;
        stageMaturityLevel?: MaturityLevel | null;
        requiredThreshold?: number;
        achievedAccuracy?: number;
        error?: string;
      } | null;

      if (res.status === 422 && data?.action) {
        onResult(data.action, false);
        setSubmission({
          passed: false,
          accuracyPercent: data.achievedAccuracy ?? accuracyPercent,
          correctCount,
          requiredThreshold: data.requiredThreshold ?? threshold,
          message:
            data.error ||
            `Scored ${accuracyPercent}% (below ${threshold}% gate). Status moved to Awaiting Verification.`,
          promotedNodeId: null,
          stageMaturityLevel: null,
        });
        return;
      }

      if (!res.ok || !data?.action) {
        throw new Error(
          data?.error || `Verification request failed (${res.status})`
        );
      }

      onResult(data.action, true);
      setSubmission({
        passed: true,
        accuracyPercent,
        correctCount,
        requiredThreshold: threshold,
        message: `Passed verification (${correctCount}/${questions.length} · ${accuracyPercent}%). Corrective action is now Verified Closed.`,
        promotedNodeId: data.promotedNodeId ?? null,
        stageMaturityLevel: data.stageMaturityLevel ?? null,
      });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Failed to submit drill."
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleRetry() {
    setAnswers({});
    setSubmission(null);
    setSubmitError(null);
  }

  return (
    <div className="space-y-4 text-[#1c1917]">
      {/* Context Banner */}
      <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-[#1c1917]">
            Target Gate: &ge; {threshold}% ({Math.ceil((threshold / 100) * 5)}/5
            correct)
          </span>
          <span className="font-mono text-[11px] text-[#57534e]">
            {answeredCount}/{questions.length} answered
          </span>
        </div>
        <p className="mt-1 text-[#57534e]">
          <strong className="text-[#1c1917]">Root cause:</strong>{" "}
          {action.root_cause_note}
        </p>
      </div>

      {submitError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{submitError}</span>
        </div>
      )}

      {submission && (
        <div
          className={`rounded-xl border p-3.5 text-xs ${
            submission.passed
              ? "border-teal-300 bg-teal-50 text-[#0f766e]"
              : "border-orange-300 bg-[#fff7ed] text-[#9a3412]"
          }`}
        >
          <div className="flex items-start gap-2">
            {submission.passed ? (
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
            )}
            <div className="space-y-1">
              <p className="font-semibold">{submission.message}</p>
              {submission.passed && submission.promotedNodeId && (
                <p className="text-[#1c1917]">
                  Syllabus mastery promoted to{" "}
                  <strong className="font-mono">
                    M{submission.stageMaturityLevel ?? 3}
                  </strong>
                  {action.stage_title ? ` (${action.stage_title})` : ""}.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Questions */}
      <div className="space-y-3.5">
        {questions.map((q, qIdx) => {
          const selected = answers[q.id];
          const isLocked = Boolean(submission);
          return (
            <fieldset
              key={q.id}
              className="rounded-xl border border-[#e5dfd5] bg-white p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[#9a3412]">
                  Question {qIdx + 1} of {questions.length}
                </span>
                <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e]">
                  {q.tag}
                </span>
              </div>
              <legend className="mt-1.5 text-xs font-semibold leading-relaxed text-[#1c1917]">
                {q.prompt}
              </legend>

              <div className="mt-2.5 space-y-1.5">
                {q.options.map((opt, oIdx) => {
                  const isChosen = selected === oIdx;
                  const isRight = q.correctIndex === oIdx;
                  const letter = String.fromCharCode(65 + oIdx);

                  let optionStyle =
                    "border-[#e5dfd5] bg-[#faf8f5] text-[#1c1917] hover:border-[#9a3412]/50";
                  if (submission) {
                    if (isRight) {
                      optionStyle =
                        "border-teal-400 bg-teal-50 text-[#0f766e] font-medium";
                    } else if (isChosen && !isRight) {
                      optionStyle = "border-rose-300 bg-rose-50 text-rose-900";
                    } else {
                      optionStyle = "border-[#e5dfd5] bg-white text-[#57534e]";
                    }
                  } else if (isChosen) {
                    optionStyle =
                      "border-[#9a3412] bg-[#fff7ed] text-[#9a3412] font-medium";
                  }

                  return (
                    <label
                      key={`${q.id}-opt-${oIdx}`}
                      className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${optionStyle} ${
                        isLocked ? "cursor-default" : ""
                      }`}
                    >
                      <input
                        type="radio"
                        name={`drill-${action.id}-${q.id}`}
                        value={oIdx}
                        checked={isChosen}
                        disabled={isLocked}
                        onChange={() =>
                          setAnswers((prev) => ({ ...prev, [q.id]: oIdx }))
                        }
                        className="mt-0.5 accent-[#9a3412]"
                      />
                      <span>
                        <strong className="mr-1 font-mono">{letter}.</strong>
                        {opt}
                      </span>
                    </label>
                  );
                })}
              </div>

              {submission && (
                <p className="mt-2 rounded-lg bg-[#faf8f5] px-2.5 py-1.5 text-[11px] text-[#57534e]">
                  <strong className="text-[#1c1917]">Takeaway:</strong>{" "}
                  {q.explanation}
                </p>
              )}
            </fieldset>
          );
        })}
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#e5dfd5] pt-3">
        {!submission ? (
          <>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#57534e] hover:text-[#1c1917]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!allAnswered || submitting}
              onClick={() => void handleSubmitDrill()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {submitting && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              Submit 5-Q Verification Drill
            </button>
          </>
        ) : submission.passed ? (
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#115e59]"
          >
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Done &amp; Return to Board
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#57534e] hover:text-[#1c1917]"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry 5-Q Drill
            </button>
          </>
        )}
      </div>
    </div>
  );
}
