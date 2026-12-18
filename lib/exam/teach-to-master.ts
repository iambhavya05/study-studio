import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { updateNodeMasteryWithFsrs } from "@/lib/exam/nlsat-scorer";
import type {
  ConfidenceLevel,
  LearningNode,
  TeachToMasterEvaluation,
} from "@/lib/exam/types";

export interface TeachToMasterTurn {
  speaker: "user" | "ai";
  transcript_text: string;
  timestamp_sec?: number;
}

export interface BuildTeachToMasterPromptInput {
  examName: string;
  node: LearningNode;
  referenceSummary?: string;
}

export interface EvaluateTeachToMasterInput {
  node: LearningNode;
  turns: TeachToMasterTurn[];
  referenceSummary?: string;
  examName?: string;
}

function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim()) as T;
      } catch {
        // continue
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Builds the system prompt for a 2-minute Voice Teach-to-Master oral defense:
 * 1) Student explains the concept from memory without notes
 * 2) AI probes with 1 targeted counterargument or boundary edge-case
 * 3) Student defends; AI assesses conceptual precision & confidence signal.
 */
export function buildTeachToMasterSystemPrompt(
  input: BuildTeachToMasterPromptInput
): string {
  const { examName, node, referenceSummary } = input;
  const refBlock = (referenceSummary || "").trim()
    ? referenceSummary!.trim().slice(0, 2500)
    : `${node.title}: ${node.description}`;

  return [
    `You are conducting a crisp 2-Minute "Teach-to-Master" Oral Defense for "${examName}".`,
    `Target Competency Node: "${node.title}" (Section: ${node.section_key}, Target Bloom Level: ${node.required_bloom_level}, Exam Weightage: ${node.exam_weightage}%).`,
    `Node Scope: ${node.description}`,
    ``,
    `2-MINUTE ORAL DEFENSE PROTOCOL:`,
    `- Turn 1 (0:00–0:50 — Closed-Book Explanation): Invite the student to explain "${node.title}" cleanly in their own words without notes—including its core rule/mechanism, when it applies, and one concrete example. Keep your opening cue to 1-2 spoken sentences.`,
    `- Turn 2 (0:50–1:30 — Single Targeted Probe): After their explanation, do NOT lecture or confirm everything yet. Raise EXACTLY ONE sharp counterargument, exception, or boundary edge-case directly testing whether they understand limits and nuances.`,
    `- Turn 3 (1:30–2:00 — Defense & Calibration): Evaluate how crisply they resolve your counterargument. Keep spoken responses to 2-3 natural sentences, note any remaining blind spot honestly, and wrap up.`,
    ``,
    `Reference Grounding (never reveal verbatim during the probe; use to verify accuracy):\n${refBlock}`,
  ].join("\n");
}

function evaluateDeterministic(
  node: LearningNode,
  turns: TeachToMasterTurn[],
  referenceSummary?: string
): TeachToMasterEvaluation {
  const userTurns = turns.filter(
    (t) => t.speaker === "user" && t.transcript_text.trim().length > 0
  );
  if (userTurns.length === 0) {
    return {
      node_id: node.id,
      passed: false,
      confidence_signal: "low",
      clarity_score: 0,
      accuracy_score: 0,
      counterargument_handled: false,
      gaps_identified: [
        `No spoken explanation was recorded for "${node.title}".`,
      ],
      summary_feedback: `Record at least a 30-60 second explanation of "${node.title}" and respond to the follow-up probe to earn mastery credit.`,
    };
  }

  const combined = userTurns.map((t) => t.transcript_text).join(" ").trim();
  const lower = combined.toLowerCase();
  const words = lower.split(/\s+/).filter(Boolean);

  const refCorpus = `${node.title} ${node.description} ${referenceSummary || ""}`;
  const refTerms = Array.from(
    new Set(
      refCorpus
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4)
    )
  ).slice(0, 18);

  const termHits = refTerms.filter(
    (t) => lower.includes(t) || (t.length >= 6 && lower.includes(t.slice(0, 5)))
  ).length;
  const termCoverage =
    refTerms.length > 0 ? Math.min(1, termHits / Math.min(5, refTerms.length)) : 0.5;

  const hasReasoningStructure =
    /\b(?:because|therefore|however|unless|except|condition|rule|principle|example|means|implies|inference|premise|evidence|argument)\b/i.test(
      combined
    );
  const hasCounterHandling =
    userTurns.length >= 2 &&
    /\b(?:however|exception|unless|although|even if|counter|distinguish|depends|applies when|not when)\b/i.test(
      userTurns[userTurns.length - 1].transcript_text
    );
  const hedgingMatches = (
    combined.match(/\b(?:maybe|i guess|not sure|probably|forgot|um+|uh+)\b/gi) || []
  ).length;

  const wordScore = Math.min(1, words.length / 50);
  const accuracy_score = Math.round(
    Math.min(
      96,
      Math.max(
        20,
        termCoverage * 48 +
          wordScore * 24 +
          (hasReasoningStructure ? 18 : 6) +
          (hasCounterHandling ? 10 : 0)
      )
    )
  );
  const clarity_score = Math.round(
    Math.min(
      96,
      Math.max(
        25,
        wordScore * 45 +
          (hasReasoningStructure ? 30 : 10) +
          (hasCounterHandling ? 20 : 5) -
          Math.min(20, hedgingMatches * 6)
      )
    )
  );

  const counterargument_handled =
    hasCounterHandling || (userTurns.length >= 2 && accuracy_score >= 72);

  let confidence_signal: ConfidenceLevel = "medium";
  if (hedgingMatches >= 2 || accuracy_score < 55 || words.length < 22) {
    confidence_signal = "low";
  } else if (
    hedgingMatches === 0 &&
    accuracy_score >= 78 &&
    clarity_score >= 75 &&
    counterargument_handled
  ) {
    confidence_signal = "high";
  }

  const passed =
    accuracy_score >= 70 &&
    clarity_score >= 65 &&
    counterargument_handled &&
    confidence_signal !== "low";

  const gaps_identified: string[] = [];
  if (termCoverage < 0.45) {
    gaps_identified.push(
      `Cover the core elements of "${node.title}" explicitly (${node.description.slice(0, 100)}).`
    );
  }
  if (!counterargument_handled) {
    gaps_identified.push(
      "Address the boundary exception or counterargument directly during the rebuttal turn."
    );
  }
  if (words.length < 35) {
    gaps_identified.push(
      "Expand your closed-book explanation with a concrete illustrative scenario."
    );
  }

  const summary_feedback = passed
    ? `Strong oral defense on "${node.title}" (${accuracy_score}% accuracy, ${clarity_score}% clarity, ${confidence_signal} confidence). You explained the core mechanism cleanly and resolved the edge-case probe.`
    : `Needs reinforcement on "${node.title}" (${accuracy_score}% accuracy, ${clarity_score}% clarity). ${gaps_identified[0] || "Clarify the core rule and its primary exception without hedging."}`;

  return {
    node_id: node.id,
    passed,
    confidence_signal,
    clarity_score,
    accuracy_score,
    counterargument_handled,
    gaps_identified,
    summary_feedback,
  };
}

/**
 * Evaluates a completed Teach-to-Master oral defense session, assigns mastery &
 * confidence signals, and updates `node_mastery_fsrs` via `ts-fsrs`.
 */
export async function evaluateTeachToMasterSession(
  input: EvaluateTeachToMasterInput
): Promise<TeachToMasterEvaluation> {
  const { node, turns, referenceSummary, examName } = input;
  const userTurns = turns.filter(
    (t) => t.speaker === "user" && t.transcript_text.trim().length > 0
  );

  let evaluation: TeachToMasterEvaluation | null = null;

  if ((await hasConfiguredApiKey()) && userTurns.length > 0) {
    try {
      const transcript = turns
        .map((t, idx) => {
          const sec = typeof t.timestamp_sec === "number" ? `[${t.timestamp_sec}s] ` : "";
          return `Turn ${idx + 1} ${sec}${t.speaker === "user" ? "STUDENT" : "EXAMINER"}: ${t.transcript_text}`;
        })
        .join("\n");

      const systemInstruction = [
        `You are grading a 2-minute Teach-to-Master oral defense for ${examName || "competitive exam"} on competency node "${node.title}".`,
        `Node Description: ${node.description}`,
        `Required Bloom Level: ${node.required_bloom_level}.`,
        referenceSummary ? `Reference Summary:\n${referenceSummary.slice(0, 2400)}` : "",
        `Score strictly:`,
        `- accuracy_score (0-100): conceptual precision, faithfulness to rule/elements, absence of fatal errors.`,
        `- clarity_score (0-100): structured closed-book explanation, absence of rambling.`,
        `- counterargument_handled (boolean): whether student successfully resolved the examiner's edge-case/counterargument probe.`,
        `- confidence_signal ("low" | "medium" | "high"): based on decisiveness vs hedging/guessing.`,
        `- passed (boolean): true ONLY if accuracy_score >= 70 AND clarity_score >= 65 AND counterargument_handled === true.`,
        `- gaps_identified: concise list of specific missing elements or misconceptions (empty if none).`,
        `- summary_feedback: 2-3 actionable sentences.`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const raw = await completeStructuredJson({
        systemInstruction,
        prompt: `Oral Defense Transcript:\n\n${transcript}`,
        jsonDescription: `{ "passed": boolean, "confidence_signal": "low"|"medium"|"high", "clarity_score": number, "accuracy_score": number, "counterargument_handled": boolean, "gaps_identified": ["string"], "summary_feedback": "string" }`,
        temperature: 0.15,
      });

      const parsed = parseJsonSafe<Partial<TeachToMasterEvaluation>>(raw);
      if (
        parsed &&
        typeof parsed.accuracy_score === "number" &&
        typeof parsed.clarity_score === "number"
      ) {
        const accuracy = Math.min(100, Math.max(0, Math.round(parsed.accuracy_score)));
        const clarity = Math.min(100, Math.max(0, Math.round(parsed.clarity_score)));
        const counterHandled = Boolean(parsed.counterargument_handled);
        const confidence: ConfidenceLevel =
          parsed.confidence_signal === "high" ||
          parsed.confidence_signal === "medium" ||
          parsed.confidence_signal === "low"
            ? parsed.confidence_signal
            : accuracy >= 80 && counterHandled
              ? "high"
              : accuracy >= 65
                ? "medium"
                : "low";
        const passed =
          typeof parsed.passed === "boolean"
            ? parsed.passed && accuracy >= 65
            : accuracy >= 70 && clarity >= 65 && counterHandled;

        evaluation = {
          node_id: node.id,
          passed,
          confidence_signal: confidence,
          clarity_score: clarity,
          accuracy_score: accuracy,
          counterargument_handled: counterHandled,
          gaps_identified: Array.isArray(parsed.gaps_identified)
            ? parsed.gaps_identified.map((g) => String(g).trim()).filter(Boolean)
            : [],
          summary_feedback:
            String(parsed.summary_feedback || "").trim() ||
            `Scored ${accuracy}% accuracy and ${clarity}% clarity.`,
        };
      }
    } catch {
      evaluation = null;
    }
  }

  if (!evaluation) {
    evaluation = evaluateDeterministic(node, turns, referenceSummary);
  }

  updateNodeMasteryWithFsrs({
    nodeId: node.id,
    isCorrect: evaluation.passed,
    confidenceLevel: evaluation.confidence_signal,
    forceExamReady:
      evaluation.passed && evaluation.confidence_signal !== "low",
    forceShaky: !evaluation.passed || evaluation.confidence_signal === "low",
  });

  return evaluation;
}
