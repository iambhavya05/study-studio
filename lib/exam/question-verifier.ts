import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { resolveGeminiApiKey } from "@/lib/ai/quota";
import { getDbClient } from "@/lib/db/client";
import { getSetting } from "@/lib/db";
import type {
  ExamConfig,
  ExamProfile,
  LearningNode,
  QuestionOrigin,
  VerifiedMCQDraft,
} from "@/lib/exam/types";
import type { BloomLevel } from "@/lib/types";

export const MAX_VERIFIER_RETRIES = 2;
export const BLIND_SOLVER_MODEL = "gemini-4-carbon";
let blindModelQuotaBlockedUntilMs = 0;
let blindModelProbeInFlight: Promise<string> | null = null;

export interface GenerateVerifiedMCQsInput {
  examProfile: ExamProfile;
  node: LearningNode;
  count: number;
  origin?: QuestionOrigin;
  difficulty?: "easy" | "medium" | "hard";
  avoidStems?: string[];
  sourceContext?: string;
  requirePassage?: boolean;
  /** Optional cap on how many items use live 2-pass AI (remainder filled deterministically). */
  maxAiQuestions?: number;
}

export interface BlindSolverOutput {
  chosen_index: 0 | 1 | 2 | 3;
  confidence: "low" | "medium" | "high";
  is_ambiguous: boolean;
  defensible_indices: number[];
  solvable_without_passage: boolean;
  reasoning: string;
}

export interface Pass1DraftRaw {
  passage: string;
  question_stem: string;
  options: [string, string, string, string];
  correct_index: 0 | 1 | 2 | 3;
  rationale: string;
  distractor_notes: [string, string, string, string];
}

const PASSAGE_DEPENDENT_SECTIONS = new Set([
  "part-a-rc",
  "part-a-cr",
  "part-b-legal",
  "rc",
  "cr",
  "legal",
]);

function parseConfigSafe(profile: ExamProfile): ExamConfig | null {
  if (profile.config) return profile.config;
  try {
    return JSON.parse(profile.config_json) as ExamConfig;
  } catch {
    return null;
  }
}

function parseJsonObjectSafe<T>(raw: string): T | null {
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
        // continue to brace scan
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

function normalizeStemKey(stem: string): string {
  return stem
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isBloomLevelValid(val: string): val is BloomLevel {
  return (
    val === "remember" ||
    val === "understand" ||
    val === "apply" ||
    val === "analyze" ||
    val === "evaluate" ||
    val === "create"
  );
}

async function loadLinkedSourceContext(
  nodeId: string,
  maxChars = 3500
): Promise<string> {
  try {
    const db = await getDbClient();
    const rows = await db.query<{
      chapter_title: string;
      topic_title: string;
      body: string;
      source_page_ref: string | null;
    }>(
      `SELECT c.chapter_title, c.topic_title,
              COALESCE(c.cleaned_text, c.content_markdown) AS body,
              c.source_page_ref
       FROM node_chunk_links ncl
       JOIN chunks c ON c.id = ncl.chunk_id
       WHERE ncl.node_id = ?
       ORDER BY ncl.relevance_score DESC, ncl.created_at DESC
       LIMIT 4`,
      [nodeId]
    );

    if (rows.length === 0) return "";
    return rows
      .map((r) => {
        const ref = r.source_page_ref ? ` [${r.source_page_ref}]` : "";
        return `### ${r.chapter_title} — ${r.topic_title}${ref}\n${(r.body || "").slice(0, 900)}`;
      })
      .join("\n\n")
      .slice(0, maxChars);
  } catch {
    return "";
  }
}

function shouldExpectPassage(
  node: LearningNode,
  requirePassage?: boolean
): boolean {
  if (typeof requirePassage === "boolean") return requirePassage;
  const sec = (node.section_key || "").toLowerCase();
  if (PASSAGE_DEPENDENT_SECTIONS.has(sec)) return true;
  return (
    sec.includes("rc") ||
    sec.includes("cr") ||
    sec.includes("legal") ||
    sec.includes("comprehension") ||
    sec.includes("reasoning")
  );
}

function isValidDraftShape(raw: Partial<Pass1DraftRaw> | null): raw is Pass1DraftRaw {
  if (!raw) return false;
  if (typeof raw.question_stem !== "string" || raw.question_stem.trim().length < 12) {
    return false;
  }
  if (!Array.isArray(raw.options) || raw.options.length !== 4) {
    return false;
  }
  const cleanOpts = raw.options.map((o) => String(o ?? "").trim());
  if (cleanOpts.some((o) => o.length === 0)) return false;
  if (new Set(cleanOpts.map((o) => o.toLowerCase())).size < 4) return false;
  const idx = Number(raw.correct_index);
  if (!Number.isInteger(idx) || idx < 0 || idx > 3) return false;
  return true;
}

async function runPass1Generator(params: {
  examProfile: ExamProfile;
  config: ExamConfig | null;
  node: LearningNode;
  difficulty: "easy" | "medium" | "hard";
  expectPassage: boolean;
  sourceContext: string;
  avoidStems: string[];
  rejectionFeedback: string | null;
  slotIndex?: number;
}): Promise<Pass1DraftRaw | null> {
  const {
    examProfile,
    config,
    node,
    difficulty,
    expectPassage,
    sourceContext,
    avoidStems,
    rejectionFeedback,
    slotIndex,
  } = params;

  const noPriorKnowledge = Boolean(config?.no_prior_domain_knowledge_required);
  const caWindowMonths = config?.rolling_ca_window_months;
  const isCaSection = (node.section_key || "").toLowerCase().includes("ca");

  const systemInstruction = [
    `You are an elite competitive exam item writer creating a single high-discrimination MCQ for "${examProfile.name}" (${examProfile.conducting_body}, Cycle ${examProfile.cycle_year}).`,
    `Target Competency/Node: "${node.title}" (Section: ${node.section_key}, Target Bloom Level: ${node.required_bloom_level}, Weightage: ${node.exam_weightage}%).`,
    `Node Description: ${node.description}`,
    `Difficulty: ${difficulty.toUpperCase()}.`,
    noPriorKnowledge && !isCaSection
      ? `CRITICAL BLUEPRINT RULE: This exam requires NO prior technical/legal knowledge. Any rule, principle, or factual premise needed to solve the question MUST be self-contained inside the passage or stem.`
      : "",
    isCaSection && caWindowMonths
      ? `Current Affairs Focus: Anchor facts in major Indian/global developments within the rolling ${caWindowMonths}-month exam window, testing conceptual/institutional significance rather than trivial trivia.`
      : "",
    expectPassage
      ? `Passage Requirement: Write a crisp, dense 110-190 word stimulus passage. The question MUST depend on analyzing the passage (NOT solvable from outside general knowledge alone).`
      : `Passage: Provide a brief contextual stimulus (40-100 words) when reasoning requires it, or empty string "" for standalone knowledge/CA recall.`,
    `Distractor Quality: All 4 options MUST be plausible, parallel in length/tone, and only ONE option may be unambiguously defensible.`,
    rejectionFeedback
      ? `ADVERSARIAL VERIFIER FEEDBACK FROM PREVIOUS ATTEMPT (MUST FIX): ${rejectionFeedback}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const avoidText =
    avoidStems.length > 0
      ? `\n\nDo NOT repeat or closely paraphrase any of these stems:\n${avoidStems
          .slice(-12)
          .map((s) => `- ${s.slice(0, 140)}`)
          .join("\n")}`
      : "";

  const prompt = [
    `Generate 1 rigorous 4-option MCQ for node "${node.title}"${typeof slotIndex === "number" ? ` (Item variant #${slotIndex + 1} — choose a distinct scenario/angle)` : ""}.`,
    sourceContext
      ? `Grounding Study Context:\n${sourceContext}`
      : `Use official "${examProfile.name}" blueprint standards for section "${node.section_key}".`,
    avoidText,
  ]
    .filter(Boolean)
    .join("\n\n");

  const raw = await completeStructuredJson({
    systemInstruction,
    prompt,
    jsonDescription: `{ "passage": "string", "question_stem": "string", "options": ["A", "B", "C", "D"], "correct_index": 0|1|2|3, "rationale": "string", "distractor_notes": ["why A", "why B", "why C", "why D"] }`,
    temperature: 0.45,
  });

  const parsed = parseJsonObjectSafe<Partial<Pass1DraftRaw>>(raw);
  if (!isValidDraftShape(parsed)) return null;

  return {
    passage: String(parsed.passage || "").trim(),
    question_stem: parsed.question_stem.trim(),
    options: [
      String(parsed.options[0]).trim(),
      String(parsed.options[1]).trim(),
      String(parsed.options[2]).trim(),
      String(parsed.options[3]).trim(),
    ],
    correct_index: Number(parsed.correct_index) as 0 | 1 | 2 | 3,
    rationale:
      String(parsed.rationale || "").trim() ||
      "Grounded directly in the stated premise and exam blueprint.",
    distractor_notes: Array.isArray(parsed.distractor_notes)
      ? [
          String(parsed.distractor_notes[0] || ""),
          String(parsed.distractor_notes[1] || ""),
          String(parsed.distractor_notes[2] || ""),
          String(parsed.distractor_notes[3] || ""),
        ]
      : ["", "", "", ""],
  };
}

/**
 * Pass 2 Blind Solver: receives ONLY { passage, question_stem, options }
 * — strictly NO correct_index and NO rationale — using Gemini 4 Carbon reasoning tier
 * when a Gemini key is configured, falling back cleanly to completeStructuredJson.
 */
export async function runBlindSolverPass(input: {
  passage: string;
  question_stem: string;
  options: [string, string, string, string];
}): Promise<BlindSolverOutput | null> {
  const systemInstruction = [
    `You are an adversarial, blind exam solver and ambiguity auditor.`,
    `You are given ONLY a passage (if any), a question_stem, and 4 options [0, 1, 2, 3]. You have NO answer key.`,
    `Tasks:`,
    `1. Solve the question rigorously from first principles and the given text alone.`,
    `2. Check whether MORE THAN ONE option is defensible (is_ambiguous = true, list all defensible_indices).`,
    `3. If a passage is provided, test whether the question can be answered accurately purely from outside world knowledge without reading the passage (solvable_without_passage = true if the passage is decorative/redundant). If passage is empty, set solvable_without_passage = false.`,
  ].join("\n");

  const blindPayload = JSON.stringify({
    passage: input.passage,
    question_stem: input.question_stem,
    options: input.options.map((text, index) => ({ index, text })),
  });

  const geminiKey = (await resolveGeminiApiKey())?.apiKey || "";
  const configuredProvider = ((await getSetting("ai_provider")) || "gemini").trim();
  let rawText = "";

  if (
    geminiKey &&
    configuredProvider === "gemini" &&
    Date.now() >= blindModelQuotaBlockedUntilMs
  ) {
    const attemptBlindModel = async (): Promise<string> => {
      try {
        const ai = new GoogleGenAI({
          apiKey: geminiKey,
          httpOptions: { retryOptions: { attempts: 1 } },
        });
        const res = await ai.models.generateContent({
          model: BLIND_SOLVER_MODEL,
          contents: [{ role: "user", parts: [{ text: blindPayload }] }],
          config: {
            systemInstruction,
            temperature: 0.1,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                chosen_index: { type: Type.INTEGER },
                confidence: { type: Type.STRING, enum: ["low", "medium", "high"] },
                is_ambiguous: { type: Type.BOOLEAN },
                defensible_indices: {
                  type: Type.ARRAY,
                  items: { type: Type.INTEGER },
                },
                solvable_without_passage: { type: Type.BOOLEAN },
                reasoning: { type: Type.STRING },
              },
              required: [
                "chosen_index",
                "confidence",
                "is_ambiguous",
                "defensible_indices",
                "solvable_without_passage",
                "reasoning",
              ],
            },
          },
        });
        return (res.text || "").trim();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? "");
        if (/429|RESOURCE_EXHAUSTED|quota|limit:\s*0/i.test(msg)) {
          blindModelQuotaBlockedUntilMs = Date.now() + 5 * 60_000;
        }
        return "";
      }
    };

    if (blindModelProbeInFlight) {
      await blindModelProbeInFlight.catch(() => "");
    }
    if (Date.now() >= blindModelQuotaBlockedUntilMs) {
      const promise = attemptBlindModel();
      blindModelProbeInFlight = promise;
      try {
        rawText = await promise;
      } finally {
        if (blindModelProbeInFlight === promise) {
          blindModelProbeInFlight = null;
        }
      }
    }
  }

  if (!rawText && (await hasConfiguredApiKey())) {
    try {
      rawText = await completeStructuredJson({
        systemInstruction,
        prompt: blindPayload,
        jsonDescription: `{ "chosen_index": 0|1|2|3, "confidence": "low"|"medium"|"high", "is_ambiguous": boolean, "defensible_indices": [0..3], "solvable_without_passage": boolean, "reasoning": "string" }`,
        temperature: 0.1,
      });
    } catch {
      rawText = "";
    }
  }

  if (!rawText) return null;
  const parsed = parseJsonObjectSafe<Partial<BlindSolverOutput>>(rawText);
  if (!parsed) return null;

  const chosen = Number(parsed.chosen_index);
  if (!Number.isInteger(chosen) || chosen < 0 || chosen > 3) return null;

  const defensible = Array.isArray(parsed.defensible_indices)
    ? Array.from(
        new Set(
          parsed.defensible_indices
            .map(Number)
            .filter((n) => Number.isInteger(n) && n >= 0 && n <= 3)
        )
      )
    : [chosen];

  const confidence: "low" | "medium" | "high" =
    parsed.confidence === "high" ||
    parsed.confidence === "medium" ||
    parsed.confidence === "low"
      ? parsed.confidence
      : "medium";

  return {
    chosen_index: chosen as 0 | 1 | 2 | 3,
    confidence,
    is_ambiguous: Boolean(parsed.is_ambiguous),
    defensible_indices: defensible.length > 0 ? defensible : [chosen],
    solvable_without_passage: Boolean(parsed.solvable_without_passage),
    reasoning: String(parsed.reasoning || "").trim(),
  };
}

export function evaluateBlindSolverGate(
  draft: { passage: string; correct_index: 0 | 1 | 2 | 3 },
  blind: BlindSolverOutput,
  expectPassage: boolean
): { passed: boolean; reason: string | null } {
  if (blind.chosen_index !== draft.correct_index) {
    return {
      passed: false,
      reason: `Blind Solver chose option ${blind.chosen_index} instead of key ${draft.correct_index}: ${blind.reasoning}`,
    };
  }
  if (blind.is_ambiguous || blind.defensible_indices.length > 1) {
    return {
      passed: false,
      reason: `Blind Solver flagged ambiguity across indices [${blind.defensible_indices.join(", ")}]: ${blind.reasoning}`,
    };
  }
  const hasMeaningfulPassage = draft.passage.trim().length >= 40;
  if ((expectPassage || hasMeaningfulPassage) && hasMeaningfulPassage && blind.solvable_without_passage) {
    return {
      passed: false,
      reason: `Blind Solver reported question is solvable without reading the passage: ${blind.reasoning}`,
    };
  }
  return { passed: true, reason: null };
}

interface CuratedFallbackItem {
  sectionPattern: string;
  bloom: BloomLevel;
  passage: string;
  question_stem: string;
  options: [string, string, string, string];
  correct_index: 0 | 1 | 2 | 3;
  rationale: string;
}

const CURATED_NLSAT_BANK: CuratedFallbackItem[] = [
  // Part A — Reading Comprehension
  {
    sectionPattern: "rc",
    bloom: "analyze",
    passage:
      "Constitutional morality is not a mere sentimental reverence for the text of a charter; rather, it demands an active discipline among public institutions to subordinate partisan expediency to procedural fairness. Where majoritarian impulses seek immediate outcomes by bypassing deliberative safeguards, constitutional morality insists that the legitimacy of state action depends as much on how power is exercised as on the desirability of the end sought.",
    question_stem:
      "Which of the following best captures the central distinction drawn by the author in the passage?",
    options: [
      "Substantive policy outcomes are always less important than judicial review.",
      "Legitimate governance requires adherence to procedural safeguards rather than merely achieving popular outcomes.",
      "Constitutional morality prohibits elected legislatures from enacting majoritarian policies.",
      "Public institutions must avoid all policy debates that involve partisan disagreements.",
    ],
    correct_index: 1,
    rationale:
      "The passage explicitly contrasts bypassing deliberative safeguards for immediate outcomes with exercising power through procedural fairness.",
  },
  {
    sectionPattern: "rc",
    bloom: "evaluate",
    passage:
      "Proponents of algorithmic sentencing tools argue that statistical risk scores eliminate the erratic leniency or harshness of individual judges. Yet historical arrest records embedded in training datasets often mirror uneven policing practices across neighborhoods rather than differences in underlying offending. Treating a predictive score as an objective mirror of future conduct therefore risks laundering historical disparities into seemingly neutral mathematical outputs.",
    question_stem:
      "In the author's view, what is the primary vulnerability of algorithmic sentencing tools?",
    options: [
      "Judges refuse to rely on mathematical probabilities when deciding sentences.",
      "Statistical models cannot process large volumes of historical arrest records.",
      "Biased input histories can disguise structural disparities behind an appearance of mathematical neutrality.",
      "Algorithmic tools consistently recommend harsher penalties than any human judge.",
    ],
    correct_index: 2,
    rationale:
      "The passage warns that historical disparities in arrest records get 'laundered' into 'seemingly neutral mathematical outputs'.",
  },
  {
    sectionPattern: "rc",
    bloom: "understand",
    passage:
      "Literary translation is often mischaracterized as a transparent pane of glass through which an original work passes untouched. Every syntactic choice—whether to preserve an idiom's jarring literalness or domesticate it into familiar cadence—embeds an interpretive judgment. A translation that reads effortlessly is not necessarily the most faithful; sometimes smooth prose erases the deliberate friction of the source text.",
    question_stem:
      "The author mentions 'deliberate friction of the source text' primarily in order to:",
    options: [
      "Challenge the assumption that fluency in the target language guarantees a faithful translation.",
      "Argue that idioms should never be translated into another language.",
      "Demonstrate that literal word-for-word translation is superior to all alternatives.",
      "Explain why readers prefer unfamiliar cadences over smooth prose.",
    ],
    correct_index: 0,
    rationale:
      "The final sentence links smooth prose to erasing deliberate source friction, directly challenging the equating of effortless reading with faithfulness.",
  },
  {
    sectionPattern: "rc",
    bloom: "analyze",
    passage:
      "Urban water planners frequently assume that expanding reservoir capacity permanently solves municipal scarcity. However, when supply visibly rises, agricultural and industrial users often defer conservation investments and shift toward water-intensive practices. Within a decade, demand expands to absorb the newly created buffer, leaving cities equally vulnerable to the next prolonged drought—a dynamic economists term the supply-demand feedback trap.",
    question_stem:
      "Which inference is most strongly supported by the passage?",
    options: [
      "Reservoirs inevitably lose physical storage capacity through siltation within ten years.",
      "Supply expansion without parallel demand management can reproduce scarcity rather than cure it.",
      "Industrial users consume more urban water than agricultural users during droughts.",
      "Economists oppose building any municipal water infrastructure in drought-prone regions.",
    ],
    correct_index: 1,
    rationale:
      "Because visible supply increases deter conservation and induce water-intensive expansion, demand grows to erase the new buffer.",
  },
  {
    sectionPattern: "rc",
    bloom: "evaluate",
    passage:
      "Early defenders of open-access scholarly journals predicted that removing subscription paywalls would immediately democratize research participation globally. While readership undeniably broadened, shifting publication costs onto author-processing charges created a fresh barrier: scholars at underfunded institutions can now read cutting-edge studies freely, yet remain priced out of publishing their own findings in prestigious venues.",
    question_stem:
      "What is the author's overall assessment of the shift to author-paid open-access publishing?",
    options: [
      "It failed to increase global readership of scholarly research.",
      "It eliminated financial inequalities across all academic institutions.",
      "It solved access to consumption of knowledge while relocating the financial barrier to knowledge production.",
      "It proved that subscription paywalls were preferable for underfunded scholars.",
    ],
    correct_index: 2,
    rationale:
      "The passage credits open access with broadening readership while noting that author-processing charges block underfunded scholars from publishing.",
  },

  // Part A — Critical Reasoning
  {
    sectionPattern: "cr",
    bloom: "analyze",
    passage:
      "A municipal transport authority notes that bus ridership rose 18% in the six months after it replaced cash ticketing with contactless smart cards. The authority concludes that commuters prefer contactless payment technology over cash fares. However, during the same six-month period, the city tripled dedicated bus-only lanes and imposed peak-hour congestion tolls on private cars.",
    question_stem:
      "Which of the following most accurately identifies the flaw in the authority's conclusion?",
    options: [
      "It generalizes from a six-month sample to permanent commuter behavior.",
      "It overlooks alternative causal factors that occurred concurrently with contactless ticketing.",
      "It assumes that bus riders also own private cars subject to congestion tolls.",
      "It fails to consider whether contactless card readers increased bus maintenance costs.",
    ],
    correct_index: 1,
    rationale:
      "Bus-only lanes and congestion tolls provide strong alternative explanations for the 18% ridership rise during the same interval.",
  },
  {
    sectionPattern: "cr",
    bloom: "evaluate",
    passage:
      "Editorial: Several universities have eliminated standardized entrance scores to boost socioeconomic diversity. Yet admissions data show that non-test criteria—such as unpaid internships, legacy interviews, and curated recommendation letters—correlate even more strongly with family wealth than standardized exams. Therefore, dropping standardized scores without reforming holistic criteria will worsen, rather than improve, socioeconomic equity.",
    question_stem:
      "Which assumption is necessary for the editorial's conclusion to hold?",
    options: [
      "Standardized test coaching is equally affordable for applicants from all income brackets.",
      "Universities that drop test scores will shift greater admissions weight onto the non-test criteria cited.",
      "Socioeconomic diversity is the sole legitimate objective of university admissions.",
      "Students from wealthier households refuse to apply to test-optional universities.",
    ],
    correct_index: 1,
    rationale:
      "For dropping tests to worsen equity, admissions officers must reallocate weight toward those wealth-correlated non-test criteria.",
  },
  {
    sectionPattern: "cr",
    bloom: "apply",
    passage:
      "A public health study found that cities installing brightly lit pedestrian crossings experienced a 22% decline in nighttime collisions at those intersections. Critics warn, however, that drivers who slow down at brightly lit crossings subsequently drive faster on adjacent unlit streets to make up lost time, causing collisions elsewhere.",
    question_stem:
      "Which of the following findings, if true, would most seriously WEAKEN the critics' warning?",
    options: [
      "Pedestrians prefer crossing streets at brightly lit intersections even during daytime.",
      "Citywide nighttime pedestrian collisions across both lit and unlit streets declined by 20% after the crossings were installed.",
      "Brightly lit crossings consume slightly more municipal electricity than standard streetlights.",
      "Drivers frequently use navigation apps that alert them before entering busy intersections.",
    ],
    correct_index: 1,
    rationale:
      "If citywide collisions (combining lit and unlit streets) fell by 20%, the drop at lit crossings was not offset by rising collisions on unlit streets.",
  },
  {
    sectionPattern: "cr",
    bloom: "analyze",
    passage:
      "Only statutes enacted through bicameral assent and presidential signature constitute valid primary legislation. Executive notifications issued under delegated authority can operationalize existing statutes, but they cannot create new criminal offences unless expressly authorized by primary legislation. Notification X establishes a new fine without any authorizing clause in its parent Act.",
    question_stem:
      "If all statements in the passage are true, which of the following MUST be true?",
    options: [
      "Notification X is valid primary legislation if signed by the President.",
      "All executive notifications that impose monetary penalties are unconstitutional.",
      "If a new fine constitutes a criminal offence, Notification X exceeds valid delegated authority.",
      "The parent Act of Notification X lacked bicameral assent when originally passed.",
    ],
    correct_index: 2,
    rationale:
      "Notification X lacks an authorizing clause in its parent Act; hence if the fine is a criminal offence, it violates the rule against creating offences without express statutory authorization.",
  },
  {
    sectionPattern: "cr",
    bloom: "evaluate",
    passage:
      "Paradox: Over the past decade, average battery prices for electric vehicles fell by more than 60%, yet the median retail price of new electric cars sold in the domestic market increased by 12% over the same period.",
    question_stem:
      "Which of the following, if true, best resolves the apparent paradox?",
    options: [
      "Consumer demand shifted strongly toward larger luxury electric SUVs equipped with much larger battery packs and advanced driver-assistance hardware.",
      "Gasoline prices remained volatile during the second half of the decade.",
      "Battery manufacturers reduced factory defect rates through automated quality inspection.",
      "Several domestic automakers began exporting compact electric sedans to neighboring markets.",
    ],
    correct_index: 0,
    rationale:
      "Even when per-kWh battery cost drops 60%, shifting the sales mix toward much larger packs and luxury hardware raises median vehicle price.",
  },

  // Part A — Current Affairs & General Knowledge
  {
    sectionPattern: "ca",
    bloom: "understand",
    passage:
      "In 2024, India replaced its colonial-era criminal statutes with three harmonized enactments: the Bharatiya Nyaya Sanhita (BNS), the Bharatiya Nagarik Suraksha Sanhita (BNSS), and the Bharatiya Sakshya Adhiniyam (BSA). Among major structural updates, electronic and digital records were explicitly elevated to primary evidence parity alongside traditional paper documents, and zero-FIR procedures along with mandatory forensic visits for offences punishable with seven years or more were codified.",
    question_stem:
      "According to the passage, which statute among India's new criminal laws specifically governs the admissibility and evidentiary status of electronic records?",
    options: [
      "Bharatiya Nyaya Sanhita (BNS), which replaces the Code of Criminal Procedure.",
      "Bharatiya Sakshya Adhiniyam (BSA), which succeeds the Indian Evidence Act.",
      "Bharatiya Nagarik Suraksha Sanhita (BNSS), which defines substantive offences.",
      "Information Technology (Amendment) Code, 2024.",
    ],
    correct_index: 1,
    rationale:
      "In the triad described (substantive penal law BNS, criminal procedure BNSS, evidence law BSA), the Bharatiya Sakshya Adhiniyam governs evidence.",
  },
  {
    sectionPattern: "ca",
    bloom: "analyze",
    passage:
      "A five-judge Constitution Bench of the Supreme Court invalidated the Electoral Bonds Scheme in 2024, holding that anonymous corporate political donations infringed voters' fundamental right to information under Article 19(1)(a). The Bench rejected the argument that donor privacy outweighed electoral transparency, emphasizing that unlimited corporate contributions risk quid pro quo policy capture.",
    question_stem:
      "Based on the passage, what was the core constitutional rationale behind striking down the Electoral Bonds Scheme?",
    options: [
      "Parliament lacked legislative competence under the Seventh Schedule to regulate political parties.",
      "Voter access to information about political funding is protected under Article 19(1)(a) and was disproportionately curtailed.",
      "Corporate entities are barred by Article 14 from participating in any civic association.",
      "The Reserve Bank of India failed to audit electoral bond denominations.",
    ],
    correct_index: 1,
    rationale:
      "The passage explicitly grounds the invalidation in voters' Article 19(1)(a) right to information and the proportionality balance over donor anonymity.",
  },
  {
    sectionPattern: "ca",
    bloom: "understand",
    passage:
      "Under India's Digital Personal Data Protection Act, 2023 (DPDPA), entities determining the purpose and means of processing personal data are classified as 'Data Fiduciaries', while individuals to whom the data relates are 'Data Principals'. Processing generally requires free, specific, informed, and unambiguous consent, subject to strictly enumerated 'legitimate uses' such as statutory compliance or medical emergencies.",
    question_stem:
      "In the framework described in the passage, an individual whose personal data is collected and processed by a digital platform is legally termed a:",
    options: [
      "Data Fiduciary",
      "Consent Manager",
      "Data Principal",
      "Data Processor",
    ],
    correct_index: 2,
    rationale:
      "The passage directly defines individuals to whom personal data relates as 'Data Principals'.",
  },
  {
    sectionPattern: "ca",
    bloom: "analyze",
    passage:
      "Under Article 105(2) of the Constitution of India and its state counterpart Article 194(2), legislators enjoy immunity from court proceedings in respect of anything said or any vote given inside the legislature. In 2024, a seven-judge Supreme Court Bench overruled a 1998 precedent, clarifying that accepting a bribe to cast a vote or deliver a speech is an offence completed upon agreement/acceptance and is NOT shielded by parliamentary privilege.",
    question_stem:
      "Why did the 2024 seven-judge Bench conclude that legislative immunity does not protect bribery linked to a speech or vote?",
    options: [
      "Because Article 105(2) applies only to Rajya Sabha proceedings and not state assemblies.",
      "Because bribery is independent of protected legislative speech/voting and completes upon the corrupt bargain, falling outside parliamentary privilege.",
      "Because Parliament repealed Article 105(2) through a constitutional amendment in 2024.",
      "Because criminal courts have automatic jurisdiction over every debate inside Parliament.",
    ],
    correct_index: 1,
    rationale:
      "The passage notes that the offence is completed upon corrupt agreement/acceptance and is therefore not shielded by privilege for speeches or votes.",
  },
  {
    sectionPattern: "ca",
    bloom: "understand",
    passage:
      "The Reserve Bank of India's Monetary Policy Committee (MPC), constituted under the amended RBI Act, 1934, operates under a flexible inflation-targeting framework with a statutory consumer price inflation target of 4% within a tolerance band of +/- 2%. The six-member committee comprises three RBI officials and three external members appointed by the Central Government, with the RBI Governor holding a casting vote in the event of a tie.",
    question_stem:
      "Under the institutional structure outlined in the passage, what happens if the six members of the MPC split 3-3 on a policy repo rate decision?",
    options: [
      "The repo rate automatically stays unchanged until the next quarter.",
      "The Union Finance Minister exercises a tie-breaking vote.",
      "The RBI Governor exercises a second or casting vote to break the tie.",
      "The decision is deferred to a joint parliamentary committee.",
    ],
    correct_index: 2,
    rationale:
      "The passage states that the RBI Governor holds a casting vote in the event of a 3-3 tie.",
  },

  // Part B / Legal Aptitude (Zero Prior Legal Knowledge)
  {
    sectionPattern: "legal",
    bloom: "apply",
    passage:
      "Principle: A person who brings onto their land, for non-natural use, something likely to cause mischief if it escapes is strictly liable for all direct damage caused by its escape, even if they took reasonable care. Exception: Liability does not arise if the escape was caused solely by an unforeseeable Act of God or the claimant's own fault.\n\nFacts: Meridian Textiles built a large underground chemical dye reservoir on its residential-zone factory plot. During an ordinary monsoon evening, a municipal contractor's routine trenching near the boundary vibrated the reservoir wall, cracking an aging joint and flooding Priya's adjacent basement with toxic dye.",
    question_stem:
      "Applying ONLY the stated principle and exception, is Meridian Textiles strictly liable to Priya?",
    options: [
      "No, because Meridian took reasonable care and did not hire the municipal contractor.",
      "Yes, because storing industrial chemical dye on the plot is a non-natural use that escaped and caused direct damage, and neither exception applies.",
      "No, because monsoon rain qualifies as an unforeseeable Act of God.",
      "Yes, solely because the reservoir was built underground rather than above ground.",
    ],
    correct_index: 1,
    rationale:
      "Storing industrial dye in bulk is a non-natural use likely to cause mischief on escape; an ordinary monsoon and routine contractor work are neither unforeseeable Act of God nor Priya's fault.",
  },
  {
    sectionPattern: "legal",
    bloom: "apply",
    passage:
      "Principle: A display of goods with price tags in a shop or catalog is an invitation to treat, not an offer. A binding contract is formed only when a customer's offer to purchase at that price is accepted by the seller.\n\nFacts: An electronics store mistakenly listed a laptop at Rs. 4,500 instead of Rs. 45,000 in its window display. Aarav walked inside, placed Rs. 4,500 on the billing counter, and demanded the laptop. The store manager noticed the typo before scanning the barcode and refused to sell at Rs. 4,500.",
    question_stem:
      "Applying strictly the given principle, did a binding contract arise between Aarav and the store?",
    options: [
      "Yes, because the window price tag constituted a binding offer that Aarav accepted by tendering cash.",
      "No, because the display was only an invitation to treat, and the manager refused Aarav's offer before acceptance.",
      "Yes, unless the store manager had placed a disclaimer sign next to the window.",
      "No, solely because Rs. 4,500 is below the statutory minimum price for laptops.",
    ],
    correct_index: 1,
    rationale:
      "Under the principle, the display is an invitation to treat; Aarav made the offer at the counter, which the manager declined prior to acceptance.",
  },
  {
    sectionPattern: "legal",
    bloom: "analyze",
    passage:
      "Principle: Defamation requires publication of a false statement of fact to at least one third party that lowers a living person's reputation. Truth is a complete defense. Statements sent solely in a sealed private message addressed exclusively to the subject do not satisfy publication.\n\nFacts: Meera sent an email solely to Rohan accusing Rohan of embezzling club funds, an allegation that was factually false. Rohan angrily forwarded Meera's email to twenty club members to demand an apology from Meera.",
    question_stem:
      "Applying ONLY the stated principle, can Meera be held liable for defamation?",
    options: [
      "Yes, because the accusation of embezzlement was factually false and damaged Rohan's standing.",
      "No, unless Meera intended or directly published the statement to a third party rather than sending it exclusively to Rohan.",
      "Yes, because emails are automatically considered public broadcasts.",
      "No, because truth is never required when emails are exchanged between club members.",
    ],
    correct_index: 1,
    rationale:
      "Meera transmitted the statement solely to Rohan; publication to third parties was triggered by Rohan's own forwarding, not Meera's publication.",
  },
  {
    sectionPattern: "legal",
    bloom: "evaluate",
    passage:
      "Principle: An employer is vicariously liable for wrongful acts committed by an employee 'in the course of employment'—including unauthorized methods of performing authorized duties—but is NOT liable for an independent detour wholly unrelated to the employer's work.\n\nFacts: A courier driver, strictly instructed never to carry passengers and never to smoke near parcels, lit a cigarette while unloading insured medical boxes at a clinic, igniting packaging foam and destroying the clinic's storage shed.",
    question_stem:
      "Under the given principle, is the courier company vicariously liable for the shed damage?",
    options: [
      "No, because smoking was explicitly prohibited by company rules.",
      "Yes, because the driver was performing his authorized duty (unloading parcels) in an unauthorized, negligent manner.",
      "No, because lighting a cigarette is an independent personal act unrelated to driving.",
      "Yes, only if the clinic had signed an indemnity agreement with the driver.",
    ],
    correct_index: 1,
    rationale:
      "The principle covers unauthorized methods of carrying out authorized duties; unloading parcels at the clinic was squarely within the course of employment.",
  },

  // Part B — Essay / Analytical Writing Concepts
  {
    sectionPattern: "essay",
    bloom: "evaluate",
    passage:
      "In a 500-word analytical essay, a candidate writes: 'AI regulation is definitely necessary because technology always poses dangers. First, AI can automate jobs. Second, deepfakes confuse voters. Third, tech companies earn huge profits. In conclusion, governments must ban dangerous AI immediately.' While grammatically clean, the essay never addresses why innovation advocates oppose blanket bans or how risk-tiered rules differ from outright prohibition.",
    question_stem:
      "Which structural flaw most weakens this essay under an NLSAT Analytical Writing rubric?",
    options: [
      "The essay uses numbered transition words instead of rhetorical questions.",
      "It states a sweeping conclusion without engaging the strongest counterarguments or narrowing its thesis to a defensible policy mechanism.",
      "It mentions economic profits alongside electoral disinformation in the same essay.",
      "It keeps its word count under 500 words rather than exceeding the limit.",
    ],
    correct_index: 1,
    rationale:
      "High-scoring analytical essays require a nuanced thesis and active engagement with counterarguments/trade-offs rather than one-sided assertions.",
  },
];

function buildContextSynthesizedQuestion(params: {
  node: LearningNode;
  examProfile: ExamProfile;
  sourceContext: string;
  origin: QuestionOrigin;
  idx: number;
}): VerifiedMCQDraft {
  const { node, examProfile, sourceContext, origin, idx } = params;
  const cleanContext = sourceContext.replace(/\s+/g, " ").trim();
  const excerpt = cleanContext
    ? cleanContext.slice(0, 420)
    : `${node.title}: ${node.description} Within the ${examProfile.name} blueprint (${node.section_key}), candidates are evaluated at the ${node.required_bloom_level} level on structural precision, edge-case discernment, and avoidance of unsupported leaps.`;

  const variant = idx % 3;
  const stem =
    variant === 0
      ? `In the context of "${node.title}" described in the passage, which approach best satisfies the ${node.required_bloom_level} competency requirement?`
      : variant === 1
        ? `Based strictly on the passage regarding "${node.title}", which statement reflects an accurate analytical inference?`
        : `Which pitfall would most directly undermine performance on "${node.title}" according to the passage?`;

  const optionsPool: Array<{
    opts: [string, string, string, string];
    correct: 0 | 1 | 2 | 3;
    rationale: string;
  }> = [
    {
      opts: [
        `Relying on external unstated assumptions instead of testing each element stated in the prompt`,
        `Extracting the governing rule/claim directly from the passage and testing necessary conditions`,
        `Treating every correlated detail as sufficient proof without verifying boundary exceptions`,
        `Skipping counter-checks when an option sounds superficially familiar`,
      ],
      correct: 1,
      rationale: `At the ${node.required_bloom_level} level for "${node.title}", disciplined extraction of conditions and boundary checks outperforms intuition or outside assumptions.`,
    },
    {
      opts: [
        `Every claim in the passage remains valid even when its stated limiting conditions are violated`,
        `Sound conclusions for "${node.title}" must remain anchored to the premises and qualifications explicitly stated`,
        `Familiar terminology automatically overrides structural contradictions within the stimulus`,
        `Surface length of an answer choice determines its logical validity`,
      ],
      correct: 1,
      rationale: `The passage centers on "${node.title}" (${node.description.slice(0, 140)}), requiring fidelity to explicit premises and qualifications.`,
    },
    {
      opts: [
        `Verifying whether an exception defeats the general rule before concluding`,
        `Checking how a counterargument tests the boundary of the primary claim`,
        `Conflating a plausible-sounding generalization with what the passage actually establishes`,
        `Mapping each factual premise cleanly to the stated criterion`,
      ],
      correct: 2,
      rationale: `Conflating plausible generalizations with passage-grounded evidence is the classic trap tested in ${examProfile.name} (${node.section_key}).`,
    },
  ];

  const chosen = optionsPool[variant];
  return {
    passage: excerpt,
    question_stem: stem,
    options: chosen.opts,
    correct_index: chosen.correct,
    rationale: chosen.rationale,
    distractor_notes: chosen.opts.map((_, i) =>
      i === chosen.correct
        ? "Correct: directly grounded in passage criteria."
        : "Distractor: introduces unsupported leap or reverses boundary condition."
    ),
    node_ids: [node.id],
    section_key: node.section_key,
    bloom_level: isBloomLevelValid(String(node.required_bloom_level))
      ? node.required_bloom_level
      : "analyze",
    question_origin: origin,
    verification_status: "unverified",
    verifier_attempts: 0,
    verifier_notes:
      "Deterministic blueprint-grounded fallback (AI offline or verification retries exhausted).",
  };
}

export function buildDeterministicFallbackMCQs(params: {
  examProfile: ExamProfile;
  node: LearningNode;
  count: number;
  origin: QuestionOrigin;
  avoidStems?: string[];
  sourceContext?: string;
}): VerifiedMCQDraft[] {
  const { examProfile, node, count, origin, sourceContext } = params;
  const avoidSet = new Set((params.avoidStems || []).map(normalizeStemKey));
  const sec = (node.section_key || "").toLowerCase();

  const matchingBank = CURATED_NLSAT_BANK.filter((item) => {
    if (sec.includes(item.sectionPattern)) return true;
    return false;
  });
  const pool =
    matchingBank.length > 0
      ? [...matchingBank, ...CURATED_NLSAT_BANK.filter((x) => !matchingBank.includes(x))]
      : CURATED_NLSAT_BANK;

  const out: VerifiedMCQDraft[] = [];
  for (const item of pool) {
    if (out.length >= count) break;
    const key = normalizeStemKey(item.question_stem);
    if (avoidSet.has(key)) continue;
    avoidSet.add(key);

    out.push({
      passage: item.passage,
      question_stem: item.question_stem,
      options: [...item.options] as [string, string, string, string],
      correct_index: item.correct_index,
      rationale: item.rationale,
      distractor_notes: item.options.map((_, i) =>
        i === item.correct_index
          ? item.rationale
          : "Distractor: misreads scope, injects outside assumption, or inverts the passage's qualification."
      ),
      node_ids: [node.id],
      section_key: node.section_key,
      bloom_level: isBloomLevelValid(String(node.required_bloom_level))
        ? node.required_bloom_level
        : item.bloom,
      question_origin: origin,
      verification_status: "unverified",
      verifier_attempts: 0,
      verifier_notes:
        "Deterministic NLSAT curated fallback (AI unconfigured or verification budget exceeded).",
    });
  }

  let synthIdx = 0;
  while (out.length < count) {
    const synth = buildContextSynthesizedQuestion({
      node,
      examProfile,
      sourceContext: sourceContext || "",
      origin,
      idx: synthIdx++,
    });
    const key = normalizeStemKey(synth.question_stem);
    if (!avoidSet.has(key)) {
      avoidSet.add(key);
      out.push(synth);
    } else {
      synth.question_stem = `${synth.question_stem} (Variant ${synthIdx})`;
      out.push(synth);
    }
  }

  return out;
}

/**
 * Generates and adversarially verifies MCQs using a 2-pass pipeline:
 * Pass 1 (Generator) -> Pass 2 (Blind Solver on gemini-4-carbon / structured JSON, no answer key).
 * Auto-rejects and regenerates up to MAX_VERIFIER_RETRIES = 2 per question when
 * Blind Solver disagrees, sees 2+ defensible answers, or solves without the passage.
 */
export async function generateVerifiedMCQs(
  input: GenerateVerifiedMCQsInput
): Promise<VerifiedMCQDraft[]> {
  const count = Math.max(1, Math.min(75, Math.round(input.count || 1)));
  const origin: QuestionOrigin = input.origin ?? "ai_generated";
  const difficulty = input.difficulty ?? "medium";
  const config = parseConfigSafe(input.examProfile);
  const expectPassage = shouldExpectPassage(input.node, input.requirePassage);
  const sourceContext =
    (input.sourceContext || "").trim() ||
    (await loadLinkedSourceContext(input.node.id));

  const avoidStems = [...(input.avoidStems || [])];
  const avoidSet = new Set(avoidStems.map(normalizeStemKey));

  const geminiKey = (await resolveGeminiApiKey())?.apiKey || "";
  const canUseAi = (await hasConfiguredApiKey()) || Boolean(geminiKey);
  const aiTargetCount = canUseAi
    ? Math.min(count, input.maxAiQuestions ?? count)
    : 0;

  const verifiedResults: VerifiedMCQDraft[] = [];

  const workerTasks = Array.from({ length: aiTargetCount }, async (_, slotIdx) => {
    let accepted: VerifiedMCQDraft | null = null;
    let rejectionFeedback: string | null = null;
    let attempts = 0;

    for (let retry = 0; retry <= MAX_VERIFIER_RETRIES; retry++) {
      attempts = retry + 1;
      try {
        const draft = await runPass1Generator({
          examProfile: input.examProfile,
          config,
          node: input.node,
          difficulty,
          expectPassage,
          sourceContext,
          avoidStems,
          rejectionFeedback,
          slotIndex: slotIdx,
        });

        if (!draft) {
          rejectionFeedback =
            "Previous JSON output was malformed or had duplicate/empty options.";
          continue;
        }

        const stemKey = normalizeStemKey(draft.question_stem);
        if (avoidSet.has(stemKey)) {
          rejectionFeedback =
            "Stem duplicated an existing question. Write a genuinely distinct question.";
          continue;
        }

        const blind = await runBlindSolverPass({
          passage: draft.passage,
          question_stem: draft.question_stem,
          options: draft.options,
        });

        if (!blind) {
          rejectionFeedback =
            "Blind Solver could not parse a clear decision; make stem and options crisper.";
          continue;
        }

        const gate = evaluateBlindSolverGate(draft, blind, expectPassage);
        if (!gate.passed) {
          rejectionFeedback = gate.reason;
          continue;
        }

        avoidSet.add(stemKey);
        avoidStems.push(draft.question_stem);

        accepted = {
          passage: draft.passage,
          question_stem: draft.question_stem,
          options: draft.options,
          correct_index: draft.correct_index,
          rationale: draft.rationale,
          distractor_notes: draft.distractor_notes,
          node_ids: [input.node.id],
          section_key: input.node.section_key,
          bloom_level: isBloomLevelValid(String(input.node.required_bloom_level))
            ? input.node.required_bloom_level
            : "analyze",
          question_origin: origin,
          verification_status: "ai_verified",
          verifier_attempts: attempts,
          verifier_notes: `Verified by Blind Solver (${blind.confidence} confidence): ${blind.reasoning.slice(0, 180)}`,
        };
        break;
      } catch (err) {
        rejectionFeedback =
          err instanceof Error ? err.message : "Transient AI verification error.";
      }
    }

    return accepted;
  });

  const settled = await Promise.all(workerTasks);
  for (const item of settled) {
    if (item) verifiedResults.push(item);
  }

  if (verifiedResults.length < count) {
    const remaining = count - verifiedResults.length;
    const fallbacks = buildDeterministicFallbackMCQs({
      examProfile: input.examProfile,
      node: input.node,
      count: remaining,
      origin,
      avoidStems,
      sourceContext,
    });
    verifiedResults.push(...fallbacks);
  }

  return verifiedResults.slice(0, count);
}
