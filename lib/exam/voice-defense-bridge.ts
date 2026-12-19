import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { resolveGeminiApiKey } from "@/lib/ai/quota";
import { getDbClient, type DbClient } from "@/lib/db/client";
import { getSetting, newId, nowIso } from "@/lib/db";
import { recomputeTrackSupplyCountsAndRollups } from "@/lib/exam/syllabus-graph";
import type { MaturityLevel } from "@/types/study-studio-v6-5";
import type { VoiceDefenseResult } from "@/types/study-studio-v6-7";

const REASONING_GEMINI_MODEL = "gemini-4-carbon";

const STOPWORDS = new Set([
  "that",
  "this",
  "with",
  "from",
  "they",
  "what",
  "when",
  "where",
  "which",
  "there",
  "their",
  "about",
  "into",
  "have",
  "will",
  "would",
  "could",
  "should",
  "been",
  "being",
  "only",
  "also",
  "such",
  "than",
  "then",
  "them",
  "some",
  "more",
  "most",
  "very",
  "under",
  "over",
  "between",
  "within",
  "through",
  "core",
  "topic",
  "node",
  "exam",
  "study",
]);

export class VoiceDefenseBridgeError extends Error {
  status: number;
  code: string;

  constructor(
    message: string,
    status = 400,
    code = "VOICE_DEFENSE_BRIDGE_ERROR"
  ) {
    super(message);
    this.name = "VoiceDefenseBridgeError";
    this.status = status;
    this.code = code;
  }
}

export interface VoiceDefenseTurn {
  speaker: "user" | "ai";
  transcript_text: string;
}

interface RawNodeRow {
  id: string;
  track_id: string;
  subject_id: string | null;
  title: string;
  description: string | null;
  maturity_level: number;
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

function clampScore(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function scoreToMaturity(overallScore: number, passed: boolean): MaturityLevel {
  if (passed) {
    return overallScore >= 85 ? 4 : 3;
  }
  if (overallScore >= 50) return 2;
  if (overallScore >= 25) return 1;
  return 0;
}

/**
 * Formats the 2-minute closed-book oral defense system prompt for a track's
 * syllabus node (0:00–0:50 closed-book explanation -> 0:50–1:30 single sharp
 * counterargument/exception probe -> 1:30–2:00 precision grade & calibration).
 */
export function buildTrackVoiceDefensePrompt(params: {
  trackTitle: string;
  syllabusNodeTitle: string;
  syllabusNodeDescription?: string | null;
  stageTitle?: string | null;
  referenceHighlights?: string[];
  correctiveNotes?: string[];
}): string {
  const trackTitle = (params.trackTitle || "Exam Track").trim();
  const nodeTitle = (params.syllabusNodeTitle || "Core Topic").trim();
  const stageLine = params.stageTitle?.trim()
    ? `Target Exam Stage: "${params.stageTitle.trim()}"`
    : null;
  const scopeLine = params.syllabusNodeDescription?.trim()
    ? params.syllabusNodeDescription.trim().slice(0, 1200)
    : `Core mechanisms, conditions, exceptions, and exam applications of ${nodeTitle}.`;

  const highlights = (params.referenceHighlights || [])
    .map((h) => h.trim())
    .filter(Boolean)
    .slice(0, 6);
  const correctiveNotes = (params.correctiveNotes || [])
    .map((c) => c.trim())
    .filter(Boolean)
    .slice(0, 4);

  const lines: string[] = [
    `You are conducting a strict, supportive 2-Minute Closed-Book Oral Defense ("Teach-to-Master") for "${trackTitle}".`,
    stageLine || "",
    `Syllabus Node Under Defense: "${nodeTitle}"`,
    `Syllabus Scope: ${scopeLine}`,
    ``,
    `2-MINUTE CLOSED-BOOK PROTOCOL:`,
    `- 0:00–0:50 (Closed-Book Explanation): Ask the student to explain "${nodeTitle}" strictly from memory without notes—covering its governing rule/definition, necessary conditions, and one concrete exam example. Keep your opening cue to 1–2 crisp spoken sentences.`,
    `- 0:50–1:30 (1 Sharp Counterargument / Exception Probe): Do NOT lecture or give away answers yet. Pose EXACTLY ONE sharp counterargument, exception, or boundary edge-case (especially testing known traps or exceptions) to verify whether they truly understand limits rather than rote buzzwords.`,
    `- 1:30–2:00 (Precision Grade & Calibration): Evaluate how cleanly they defended the counterargument, assign a concise precision verdict (accuracy, clarity, precision), state any missing nuance honestly, and wrap up in 2–3 spoken sentences.`,
  ].filter((l) => l !== "");

  if (highlights.length > 0) {
    lines.push(
      "",
      `Reference Highlights Grounding (use to verify facts; never read verbatim during probe):`,
      ...highlights.map((h) => `- ${h.slice(0, 260)}`)
    );
  }

  if (correctiveNotes.length > 0) {
    lines.push(
      "",
      `Known Blind-Spots / Corrective Traps to Probe:`,
      ...correctiveNotes.map((c) => `- ${c.slice(0, 220)}`)
    );
  }

  return lines.join("\n");
}

function extractReferenceTerms(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
  return Array.from(new Set(words)).slice(0, 24);
}

function extractCounterQuestion(
  turns: VoiceDefenseTurn[],
  nodeTitle: string
): string {
  const aiQuestions = turns
    .filter((t) => t.speaker === "ai" && t.transcript_text.trim().length > 0)
    .map((t) => t.transcript_text.trim());

  const probe = [...aiQuestions]
    .reverse()
    .find(
      (q) =>
        /\?/.test(q) &&
        /\b(exception|however|counter|what if|unless|edge|distinguish|suppose|trap|limit|contradict|why|how)\b/i.test(
          q
        )
    );
  if (probe) return probe;

  const anyQuestion = [...aiQuestions].reverse().find((q) => /\?/.test(q));
  if (anyQuestion) return anyQuestion;

  return `What primary exception, boundary condition, or counterargument limits "${nodeTitle}"?`;
}

function evaluateVoiceDefenseDeterministically(params: {
  trackId: string;
  stageId?: string | null;
  syllabusNodeId?: string | null;
  nodeTitle: string;
  turns: VoiceDefenseTurn[];
  referenceCorpus: string;
}): Omit<
  VoiceDefenseResult,
  "verificationEvidenceId" | "closedCorrectiveActionIds"
> {
  const { trackId, stageId, syllabusNodeId, nodeTitle, turns, referenceCorpus } =
    params;

  const userTurns = turns.filter(
    (t) => t.speaker === "user" && t.transcript_text.trim().length > 0
  );
  const aiTurns = turns.filter(
    (t) => t.speaker === "ai" && t.transcript_text.trim().length > 0
  );
  const counterQuestion = extractCounterQuestion(turns, nodeTitle);

  if (userTurns.length === 0) {
    return {
      trackId,
      stageId: stageId ?? null,
      syllabusNodeId: syllabusNodeId ?? null,
      nodeTitle,
      passed: false,
      clarityScore: 0,
      accuracyScore: 0,
      precisionScore: 0,
      overallScore: 0,
      counterQuestion,
      counterargumentHandled: false,
      gapsIdentified: [
        `No spoken defense transcript was captured for "${nodeTitle}".`,
      ],
      summaryFeedback: `Explain "${nodeTitle}" closed-book and defend at least one exception/counterargument to earn oral verification.`,
      recommendedMaturity: 1,
    };
  }

  const combined = userTurns.map((t) => t.transcript_text.trim()).join(" ");
  const lower = combined.toLowerCase();
  const words = lower.split(/\s+/).filter(Boolean);

  const refTerms = extractReferenceTerms(referenceCorpus);
  const termHits = refTerms.filter(
    (term) =>
      lower.includes(term) ||
      (term.length >= 6 && lower.includes(term.slice(0, 5)))
  ).length;

  const denominator = Math.min(6, Math.max(1, refTerms.length));
  const termCoverage =
    refTerms.length > 0 ? Math.min(1, termHits / denominator) : 0.6;

  const hasReasoningStructure =
    /\b(because|therefore|rule|principle|condition|requires|means|implies|example|instance|applies|section|article|provision|doctrine|mechanism|must|only when)\b/i.test(
      combined
    );

  const hasConcreteSpecificity =
    /\b(example|instance|suppose|scenario|case|section|article|clause|exception|proviso|void|invalid|valid|damages|consideration|threshold|percentage|duty|right)\b/i.test(
      combined
    ) || /\d+/.test(combined);

  const hasExceptionLanguage =
    /\b(however|exception|unless|although|even if|counter|distinguish|depends|applies when|not when|proviso|void|invalid|nevertheless|despite|fails when|but if|save where|except)\b/i.test(
      combined
    );

  const hedgingMatches = (
    combined.match(
      /\b(maybe|i guess|not sure|don'?t know|forgot|no idea|probably|um+|uh+)\b/gi
    ) || []
  ).length;

  const lastUserText = userTurns[userTurns.length - 1].transcript_text.trim();
  const lastUserWords = lastUserText.split(/\s+/).filter(Boolean).length;
  const admittedIgnoranceInRebuttal =
    /\b(don'?t know|not sure|forgot|no idea|cannot recall)\b/i.test(
      lastUserText
    ) && !/\b(however|exception|unless|because|rule)\b/i.test(lastUserText);

  const hasRebuttalMarkers =
    /\b(however|exception|unless|although|even if|counter|distinguish|depends|applies when|not when|proviso|void|invalid|nevertheless|despite|limit|only if|fails when|but if|except|yes|no,)\b/i.test(
      lastUserText
    );

  let counterargumentHandled = false;
  if (userTurns.length >= 2) {
    counterargumentHandled =
      !admittedIgnoranceInRebuttal &&
      (hasRebuttalMarkers || (lastUserWords >= 12 && termCoverage >= 0.35));
  } else if (aiTurns.length <= 1) {
    counterargumentHandled =
      !admittedIgnoranceInRebuttal &&
      hasExceptionLanguage &&
      words.length >= 36 &&
      hedgingMatches === 0 &&
      termCoverage >= 0.4;
  }

  const wordDepth = Math.min(1, words.length / 55);

  const accuracyScore = clampScore(
    Math.min(
      98,
      Math.max(
        15,
        termCoverage * 48 +
          wordDepth * 22 +
          (hasReasoningStructure ? 16 : 4) +
          (counterargumentHandled ? 12 : 0) -
          Math.min(24, hedgingMatches * 8)
      )
    )
  );

  const clarityScore = clampScore(
    Math.min(
      98,
      Math.max(
        20,
        wordDepth * 42 +
          (hasReasoningStructure ? 28 : 8) +
          (counterargumentHandled ? 18 : 4) +
          (userTurns.length >= 2 ? 8 : 0) -
          Math.min(24, hedgingMatches * 7)
      )
    )
  );

  const precisionScore = clampScore(
    Math.min(
      98,
      Math.max(
        18,
        termCoverage * 38 +
          (hasConcreteSpecificity ? 26 : 6) +
          (hasExceptionLanguage ? 20 : 4) +
          (counterargumentHandled ? 14 : 0) -
          Math.min(24, hedgingMatches * 8)
      )
    )
  );

  const overallScore = clampScore(
    accuracyScore * 0.45 + precisionScore * 0.3 + clarityScore * 0.25
  );

  const passed =
    overallScore >= 70 &&
    accuracyScore >= 68 &&
    clarityScore >= 65 &&
    counterargumentHandled;

  const gapsIdentified: string[] = [];
  if (termCoverage < 0.45) {
    gapsIdentified.push(
      `Include the essential statutory/conceptual elements of "${nodeTitle}" explicitly.`
    );
  }
  if (!counterargumentHandled) {
    gapsIdentified.push(
      "Directly resolve the boundary exception or counterargument during your rebuttal turn."
    );
  }
  if (!hasConcreteSpecificity) {
    gapsIdentified.push(
      "Anchor the closed-book explanation with a concrete statutory citation or worked scenario."
    );
  }
  if (words.length < 32) {
    gapsIdentified.push(
      "Expand the explanation beyond brief summary points so core reasoning is testable."
    );
  }
  if (hedgingMatches >= 2) {
    gapsIdentified.push(
      "Eliminate hedging phrases ('maybe', 'not sure') by locking down the governing rule and its proviso."
    );
  }

  const recommendedMaturity = scoreToMaturity(overallScore, passed);

  const summaryFeedback = passed
    ? `Passed oral defense for "${nodeTitle}" (${overallScore}/100: ${accuracyScore}% accuracy, ${precisionScore}% precision, ${clarityScore}% clarity). You articulated the core rule cleanly and resolved the boundary counterargument, earning Maturity Level M${recommendedMaturity}.`
    : `Needs reinforcement on "${nodeTitle}" (${overallScore}/100: ${accuracyScore}% accuracy, ${precisionScore}% precision, ${clarityScore}% clarity). ${gapsIdentified[0] || "Tighten the governing rule and explicitly defend its primary exception without hedging."}`;

  return {
    trackId,
    stageId: stageId ?? null,
    syllabusNodeId: syllabusNodeId ?? null,
    nodeTitle,
    passed,
    clarityScore,
    accuracyScore,
    precisionScore,
    overallScore,
    counterQuestion,
    counterargumentHandled,
    gapsIdentified,
    summaryFeedback,
    recommendedMaturity,
  };
}

async function maybeEvaluateVoiceDefenseWithAi(params: {
  trackId: string;
  stageId?: string | null;
  syllabusNodeId?: string | null;
  nodeTitle: string;
  turns: VoiceDefenseTurn[];
  referenceCorpus: string;
  defaultCounterQuestion: string;
}): Promise<Omit<
  VoiceDefenseResult,
  "verificationEvidenceId" | "closedCorrectiveActionIds"
> | null> {
  const transcript = params.turns
    .map(
      (t, i) =>
        `Turn ${i + 1} (${t.speaker === "user" ? "ASPIRANT" : "EXAMINER"}): ${t.transcript_text}`
    )
    .join("\n");

  const systemInstruction = [
    `You are grading a 2-minute closed-book oral defense on "${params.nodeTitle}".`,
    `Reference Grounding:\n${params.referenceCorpus.slice(0, 3000)}`,
    `Score strictly (0-100):`,
    `- accuracyScore: faithfulness to rules, definitions, and absence of doctrinal errors.`,
    `- precisionScore: handling of exact conditions, exceptions, citations, and concrete examples.`,
    `- clarityScore: coherent closed-book structure without rambling or hedging.`,
    `- counterargumentHandled (boolean): true ONLY if the aspirant resolved the examiner's counterargument or boundary exception.`,
    `- overallScore: weighted integer 0-100.`,
    `- passed (boolean): true ONLY if overallScore >= 70 AND accuracyScore >= 68 AND clarityScore >= 65 AND counterargumentHandled === true.`,
    `- counterQuestion: exact counterargument/probe asked (or "${params.defaultCounterQuestion}").`,
    `- gapsIdentified: concise array of specific conceptual gaps or omissions.`,
    `- summaryFeedback: 2-3 actionable sentences.`,
  ].join("\n");

  const prompt = `Grade this 2-minute oral defense transcript:\n\n${transcript}`;

  let raw = "";
  const geminiKey = (await resolveGeminiApiKey())?.apiKey || "";
  const configuredProvider = ((await getSetting("ai_provider")) || "gemini").trim();

  if (geminiKey && configuredProvider === "gemini") {
    try {
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: { retryOptions: { attempts: 1 } },
      });
      const res = await ai.models.generateContent({
        model: REASONING_GEMINI_MODEL,
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: {
          systemInstruction,
          temperature: 0.15,
          maxOutputTokens: 1536,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              passed: { type: Type.BOOLEAN },
              clarityScore: { type: Type.INTEGER },
              accuracyScore: { type: Type.INTEGER },
              precisionScore: { type: Type.INTEGER },
              overallScore: { type: Type.INTEGER },
              counterQuestion: { type: Type.STRING },
              counterargumentHandled: { type: Type.BOOLEAN },
              gapsIdentified: { type: Type.ARRAY, items: { type: Type.STRING } },
              summaryFeedback: { type: Type.STRING },
            },
            required: [
              "passed",
              "clarityScore",
              "accuracyScore",
              "precisionScore",
              "overallScore",
              "counterQuestion",
              "counterargumentHandled",
              "gapsIdentified",
              "summaryFeedback",
            ],
          },
        },
      });
      raw = (res.text || "").trim();
    } catch {
      raw = "";
    }
  } else if (await hasConfiguredApiKey()) {
    try {
      raw = await completeStructuredJson({
        systemInstruction,
        prompt,
        jsonDescription: `{ "passed": boolean, "clarityScore": number, "accuracyScore": number, "precisionScore": number, "overallScore": number, "counterQuestion": "string", "counterargumentHandled": boolean, "gapsIdentified": ["string"], "summaryFeedback": "string" }`,
        temperature: 0.15,
      });
    } catch {
      raw = "";
    }
  }

  if (!raw) return null;
  const parsed = parseJsonSafe<Partial<VoiceDefenseResult>>(raw);
  if (
    !parsed ||
    typeof parsed.accuracyScore !== "number" ||
    typeof parsed.clarityScore !== "number"
  ) {
    return null;
  }

  const accuracyScore = clampScore(parsed.accuracyScore);
  const clarityScore = clampScore(parsed.clarityScore);
  const precisionScore = clampScore(
    parsed.precisionScore ?? Math.round((accuracyScore + clarityScore) / 2)
  );
  const overallScore = clampScore(
    parsed.overallScore ??
      accuracyScore * 0.45 + precisionScore * 0.3 + clarityScore * 0.25
  );
  const counterargumentHandled = Boolean(parsed.counterargumentHandled);
  const passed =
    Boolean(parsed.passed) &&
    overallScore >= 70 &&
    accuracyScore >= 68 &&
    clarityScore >= 65 &&
    counterargumentHandled;

  const recommendedMaturity = scoreToMaturity(overallScore, passed);

  return {
    trackId: params.trackId,
    stageId: params.stageId ?? null,
    syllabusNodeId: params.syllabusNodeId ?? null,
    nodeTitle: params.nodeTitle,
    passed,
    clarityScore,
    accuracyScore,
    precisionScore,
    overallScore,
    counterQuestion:
      String(parsed.counterQuestion || "").trim() || params.defaultCounterQuestion,
    counterargumentHandled,
    gapsIdentified: Array.isArray(parsed.gapsIdentified)
      ? parsed.gapsIdentified.map((g) => String(g).trim()).filter(Boolean)
      : [],
    summaryFeedback:
      String(parsed.summaryFeedback || "").trim() ||
      `Scored ${overallScore}/100 (${accuracyScore}% accuracy, ${precisionScore}% precision, ${clarityScore}% clarity).`,
    recommendedMaturity,
  };
}

/**
 * Evaluates a 2-minute closed-book Voice Defense transcript deterministically
 * (with optional BYOK Gemini reasoning upgrade). When `passed === true && syllabusNodeId`
 * and `autoUpdateMastery !== false`:
 * - Promotes `stage_node_targets.stage_maturity_level` (`stageId` or all stage targets
 *   for `syllabusNodeId`) cleanly to `>= 3` (`4` if `overallScore >= 85`).
 * - Updates `syllabus_nodes` maturity and rollups cleanly.
 * - Closes matching `open`/`in_progress`/`awaiting_verification` `corrective_actions`
 *   for that node when `overallScore >= 70` (setting `verification_evidence_id`,
 *   `status = 'verified_closed'`, `closed_at`).
 */
export async function evaluateTrackVoiceDefense(
  params: {
    trackId: string;
    stageId?: string | null;
    syllabusNodeId?: string | null;
    nodeTitle: string;
    turns: VoiceDefenseTurn[];
    referenceSummary?: string;
    autoUpdateMastery?: boolean;
    useAi?: boolean;
  },
  dbOverride?: DbClient
): Promise<VoiceDefenseResult> {
  const db = dbOverride ?? (await getDbClient());
  const trackId = (params.trackId || "").trim();
  if (!trackId) {
    throw new VoiceDefenseBridgeError(
      "trackId is required.",
      400,
      "MISSING_TRACK_ID"
    );
  }

  const trackRow = await db.queryOne<{ id: string; title: string }>(
    "SELECT id, title FROM goal_tracks WHERE id = ? LIMIT 1",
    [trackId]
  );
  if (!trackRow) {
    throw new VoiceDefenseBridgeError(
      "Goal track not found.",
      404,
      "TRACK_NOT_FOUND"
    );
  }

  const stageId = (params.stageId || "").trim() || null;
  if (stageId) {
    const stageRow = await db.queryOne<{ id: string }>(
      "SELECT id FROM exam_stages WHERE id = ? AND track_id = ? LIMIT 1",
      [stageId, trackId]
    );
    if (!stageRow) {
      throw new VoiceDefenseBridgeError(
        "Stage not found on this track.",
        404,
        "STAGE_NOT_FOUND"
      );
    }
  }

  const syllabusNodeId = (params.syllabusNodeId || "").trim() || null;
  let nodeRow: RawNodeRow | undefined;
  if (syllabusNodeId) {
    nodeRow =
      (await db.queryOne<RawNodeRow>(
        `SELECT id, track_id, subject_id, title, description, maturity_level
         FROM syllabus_nodes WHERE id = ? AND track_id = ? LIMIT 1`,
        [syllabusNodeId, trackId]
      )) ?? undefined;
    if (!nodeRow) {
      throw new VoiceDefenseBridgeError(
        "Syllabus node not found on this track.",
        404,
        "NODE_NOT_FOUND"
      );
    }
  }

  const effectiveNodeTitle =
    (params.nodeTitle || "").trim() || nodeRow?.title || "Target Topic";
  const turns = Array.isArray(params.turns) ? params.turns : [];

  // Enrich reference corpus with node description & linked chunk/highlight context
  const referenceParts: string[] = [
    effectiveNodeTitle,
    nodeRow?.description || "",
    params.referenceSummary || "",
  ];

  if (nodeRow) {
    const linkedChunks = await db.query<{ topic_title: string; body: string }>(
      `SELECT c.topic_title, COALESCE(c.cleaned_text, c.content_markdown) AS body
       FROM syllabus_node_links snl
       JOIN chunks c ON c.id = snl.target_id
       WHERE snl.syllabus_node_id = ? AND snl.link_type IN ('chunk', 'video_segment')
       LIMIT 4`,
      [nodeRow.id]
    );
    for (const c of linkedChunks) {
      referenceParts.push(`${c.topic_title}: ${c.body.slice(0, 450)}`);
    }

    if (nodeRow.subject_id) {
      const hls = await db.query<{
        exact_text: string;
        note: string | null;
      }>(
        `SELECT exact_text, note FROM highlights
         WHERE subject_id = ?
         ORDER BY created_at DESC LIMIT 6`,
        [nodeRow.subject_id]
      );
      for (const h of hls) {
        referenceParts.push(`${h.exact_text} ${h.note || ""}`);
      }
    }
  }

  const referenceCorpus = referenceParts.filter(Boolean).join("\n");
  const deterministic = evaluateVoiceDefenseDeterministically({
    trackId,
    stageId,
    syllabusNodeId,
    nodeTitle: effectiveNodeTitle,
    turns,
    referenceCorpus,
  });

  const userTurns = turns.filter(
    (t) => t.speaker === "user" && t.transcript_text.trim().length > 0
  );

  let evaluation = deterministic;
  if (
    params.useAi !== false &&
    (await hasConfiguredApiKey()) &&
    userTurns.length > 0
  ) {
    const aiEval = await maybeEvaluateVoiceDefenseWithAi({
      trackId,
      stageId,
      syllabusNodeId,
      nodeTitle: effectiveNodeTitle,
      turns,
      referenceCorpus,
      defaultCounterQuestion: deterministic.counterQuestion,
    });
    if (aiEval) {
      evaluation = aiEval;
    }
  }

  let verificationEvidenceId: string | null = null;
  const closedCorrectiveActionIds: string[] = [];

  if (
    evaluation.passed &&
    syllabusNodeId &&
    nodeRow &&
    params.autoUpdateMastery !== false
  ) {
    const ts = nowIso();
    const targetMaturity: MaturityLevel =
      evaluation.overallScore >= 85 ? 4 : 3;
    verificationEvidenceId = `vd_${newId()}`;

    await db.transaction(async (tx) => {
      if (stageId) {
        const existingTarget = await tx.queryOne<{
          id: string;
          stage_maturity_level: number;
          stage_verified_percent: number;
        }>(
          `SELECT id, stage_maturity_level, stage_verified_percent
           FROM stage_node_targets
           WHERE stage_id = ? AND syllabus_node_id = ?
           LIMIT 1`,
          [stageId, syllabusNodeId]
        );

        if (existingTarget) {
          const nextMaturity = Math.max(
            Number(existingTarget.stage_maturity_level ?? 0),
            targetMaturity
          );
          const nextPercent = Math.max(
            Number(existingTarget.stage_verified_percent ?? 0),
            evaluation.overallScore
          );
          await tx.execute(
            `UPDATE stage_node_targets
             SET stage_maturity_level = ?,
                 stage_verified_percent = ?,
                 last_verified_at = ?
             WHERE id = ?`,
            [nextMaturity, nextPercent, ts, existingTarget.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO stage_node_targets (
              id, stage_id, syllabus_node_id, required_modality, target_bloom_level,
              stage_maturity_level, stage_verified_percent, last_verified_at
            ) VALUES (?, ?, ?, 'oral_interview_viva', 'evaluate', ?, ?, ?)`,
            [
              newId(),
              stageId,
              syllabusNodeId,
              targetMaturity,
              evaluation.overallScore,
              ts,
            ]
          );
        }
      } else {
        await tx.execute(
          `UPDATE stage_node_targets
           SET stage_maturity_level = CASE
                 WHEN stage_maturity_level < ? THEN ?
                 ELSE stage_maturity_level
               END,
               stage_verified_percent = CASE
                 WHEN stage_verified_percent < ? THEN ?
                 ELSE stage_verified_percent
               END,
               last_verified_at = ?
           WHERE syllabus_node_id = ?
             AND stage_id IN (SELECT id FROM exam_stages WHERE track_id = ?)`,
          [
            targetMaturity,
            targetMaturity,
            evaluation.overallScore,
            evaluation.overallScore,
            ts,
            syllabusNodeId,
            trackId,
          ]
        );
      }

      // Promote node maturity floor cleanly and recompute parent rollups
      const nextNodeMaturity = Math.max(
        Number(nodeRow!.maturity_level ?? 0),
        targetMaturity
      );
      await tx.execute(
        `UPDATE syllabus_nodes
         SET maturity_level = ?,
             accuracy_percent = CASE
               WHEN accuracy_percent < ? THEN ?
               ELSE accuracy_percent
             END,
             updated_at = ?
         WHERE id = ? AND track_id = ?`,
        [
          nextNodeMaturity,
          evaluation.overallScore,
          evaluation.overallScore,
          ts,
          syllabusNodeId,
          trackId,
        ]
      );

      await recomputeTrackSupplyCountsAndRollups(trackId, tx);

      // Close matching open / in_progress / awaiting_verification corrective actions
      if (evaluation.overallScore >= 70) {
        const matchingActions = stageId
          ? await tx.query<{ id: string }>(
              `SELECT id FROM corrective_actions
               WHERE track_id = ?
                 AND syllabus_node_id = ?
                 AND status IN ('open', 'in_progress', 'awaiting_verification')
                 AND (stage_id = ? OR stage_id IS NULL)`,
              [trackId, syllabusNodeId, stageId]
            )
          : await tx.query<{ id: string }>(
              `SELECT id FROM corrective_actions
               WHERE track_id = ?
                 AND syllabus_node_id = ?
                 AND status IN ('open', 'in_progress', 'awaiting_verification')`,
              [trackId, syllabusNodeId]
            );

        for (const act of matchingActions) {
          await tx.execute(
            `UPDATE corrective_actions
             SET status = 'verified_closed',
                 verification_evidence_id = ?,
                 closed_at = ?
             WHERE id = ?`,
            [verificationEvidenceId, ts, act.id]
          );
          closedCorrectiveActionIds.push(act.id);
        }
      }
    });
  }

  return {
    ...evaluation,
    verificationEvidenceId,
    closedCorrectiveActionIds,
  };
}
