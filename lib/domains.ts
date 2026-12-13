import type {
  BloomLevel,
  DomainCategory,
  LanguageMode,
  SimulationRole,
} from "./types";

export interface DomainInfo {
  id: DomainCategory;
  group: "Core Triad" | "Extended Domains";
  label: string;
  subtitle: string;
  aiFraming: string;
  badgeClass: string;
}

export const STUDY_DOMAINS: DomainInfo[] = [
  {
    id: "medical",
    group: "Core Triad",
    label: "Medical",
    subtitle: "Biological / Inner Study / Life Studies",
    aiFraming:
      "Use precise anatomical, physiological, and biochemical clarity. Distinguish mechanisms from symptoms, define clinical terminology cleanly, and highlight safety/contraindication nuances.",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
  },
  {
    id: "legal",
    group: "Core Triad",
    label: "Legal",
    subtitle: "Clear Communication / Co-ordinating / Social / Organising Study",
    aiFraming:
      "Use clause-level precision, clear definitions, elements of rules/tests, burden of proof, exceptions, and real-world coordination/organizational implications.",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  {
    id: "infra",
    group: "Core Triad",
    label: "Infra",
    subtitle: "Engineering / Outer Studies — interactions with the outside world",
    aiFraming:
      "Reason from first principles, physical/systems constraints, failure modes, trade-offs, inputs/outputs, and concrete architectural mechanics.",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  {
    id: "grooming_fashion",
    group: "Extended Domains",
    label: "Grooming & Fashion",
    subtitle: "Proportions, materials, hygiene, styling & personal presentation",
    aiFraming:
      "Focus on actionable principles of fit, proportion, color harmony, fabric/skin-care chemistry, maintenance routines, and contextual appropriateness.",
    badgeClass: "bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200",
  },
  {
    id: "motor_skills_sports",
    group: "Extended Domains",
    label: "Motor Skills & Sports",
    subtitle: "Body movements, exercises, drills & biomechanics",
    aiFraming:
      "Break movements down into kinetic chain cues, posture, breathing, common form errors, progressive drills, and injury-prevention guardrails.",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  {
    id: "philosophical_stories",
    group: "Extended Domains",
    label: "Philosophical & Stories",
    subtitle: "Fictional, real, conceptual & narrative inquiry",
    aiFraming:
      "Clarify underlying theses, thought experiments, narrative arcs, character motivations, philosophical tensions, and historical/conceptual context.",
    badgeClass: "bg-violet-50 text-violet-800 border-violet-200",
  },
  {
    id: "other",
    group: "Extended Domains",
    label: "Other",
    subtitle: "General interdisciplinary or custom study focus",
    aiFraming:
      "Provide clear, structured, first-principles explanations anchored to the learner's concrete study objective.",
    badgeClass: "bg-stone-100 text-stone-700 border-stone-200",
  },
];

export const DOMAIN_MAP: Record<DomainCategory, DomainInfo> = Object.fromEntries(
  STUDY_DOMAINS.map((d) => [d.id, d])
) as Record<DomainCategory, DomainInfo>;

export function isValidDomain(val: unknown): val is DomainCategory {
  return typeof val === "string" && val in DOMAIN_MAP;
}

export const LANGUAGE_MODES: {
  id: LanguageMode;
  label: string;
  shortLabel: string;
  instruction: string;
}[] = [
  {
    id: "english",
    label: "English",
    shortLabel: "English",
    instruction:
      "Respond in clear, simple, natural English with crisp examples.",
  },
  {
    id: "hindi_devanagari",
    label: "Hindi (हिन्दी)",
    shortLabel: "हिन्दी",
    instruction:
      "Respond in clear, natural Hindi written in Devanagari script (हिन्दी देवनागरी). Keep technical terms accurate (with Devanagari explanation or standard bracketed English term only where essential).",
  },
  {
    id: "hindi_latin",
    label: "Hindi (Latin / Romanized)",
    shortLabel: "Hindi (Latin)",
    instruction:
      "Respond in conversational Hindi written in the Latin/Roman script (e.g., 'Iska matlab yeh hai ki...'). Avoid Devanagari script.",
  },
  {
    id: "hinglish",
    label: "Hinglish",
    shortLabel: "Hinglish",
    instruction:
      "Respond in natural Hinglish (Roman script mixing conversational Hindi grammar with clear English technical/key terms, as Indian students/professionals naturally explain concepts to each other).",
  },
];

export const LANGUAGE_MODE_MAP = Object.fromEntries(
  LANGUAGE_MODES.map((m) => [m.id, m])
) as Record<LanguageMode, (typeof LANGUAGE_MODES)[number]>;

export function isValidLanguageMode(val: unknown): val is LanguageMode {
  return typeof val === "string" && val in LANGUAGE_MODE_MAP;
}

export const BLOOM_LEVELS: {
  id: BloomLevel;
  label: string;
  description: string;
  badgeClass: string;
}[] = [
  {
    id: "remember",
    label: "Remember",
    description: "Recall definitions, facts, sequences",
    badgeClass: "bg-stone-100 text-stone-700 border-stone-200",
  },
  {
    id: "understand",
    label: "Understand",
    description: "Explain in own words, compare, classify",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  {
    id: "apply",
    label: "Apply",
    description: "Solve a concrete scenario using the material",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  {
    id: "analyze",
    label: "Analyze",
    description: "Break down cause/effect, spot contradictions, dissect structure",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  {
    id: "evaluate",
    label: "Evaluate",
    description: "Critique, weigh trade-offs, defend a judgment",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
  },
  {
    id: "create",
    label: "Create",
    description: "Design, synthesize, draft an original framework/argument",
    badgeClass: "bg-violet-50 text-violet-800 border-violet-200",
  },
];

export const BLOOM_MAP = Object.fromEntries(
  BLOOM_LEVELS.map((b) => [b.id, b])
) as Record<BloomLevel, (typeof BLOOM_LEVELS)[number]>;

export function isValidBloomLevel(val: unknown): val is BloomLevel {
  return typeof val === "string" && val in BLOOM_MAP;
}

export interface SimulationPersona {
  id: SimulationRole;
  label: string;
  modeTitle: string;
  description: string;
  promptStyle: string;
}

export const SIMULATION_PERSONAS: SimulationPersona[] = [
  {
    id: "general_interviewer",
    label: "Standard Interview / Viva",
    modeTitle: "Standard Interview / Viva",
    description:
      "Structured oral examination probing definitions, conceptual clarity, and applied reasoning.",
    promptStyle:
      "Conduct a crisp, structured oral viva. Ask one focused question at a time, follow up on vague answers, and test whether the candidate truly grasps the underlying concepts.",
  },
  {
    id: "legal_judge",
    label: "Legal Representation — Judge",
    modeTitle: "Legal Representation Simulator",
    description:
      "Presiding Judge testing courtroom presentation, statutory/clause precision, and precedent defense.",
    promptStyle:
      "You are a sharp Presiding Judge in a courtroom/arbitration hearing. Address the user as Counsel. Interrupt politely if arguments drift, demand exact statutory/clause precision, probe burden of proof, and challenge weak analogies.",
  },
  {
    id: "legal_opposing_counsel",
    label: "Legal Representation — Opposing Counsel",
    modeTitle: "Legal Representation Simulator",
    description:
      "Opposing Counsel raising sharp objections, counter-readings, and cross-examination traps.",
    promptStyle:
      "You are formidable Opposing Counsel conducting sharp cross-examination and rebuttal. Raise pointed objections, surface factual/procedural gaps, and force the user to defend their interpretation crisply under pressure.",
  },
  {
    id: "medical_attending",
    label: "Medical Clinical Viva (Attending)",
    modeTitle: "Medical Clinical Viva",
    description:
      "Attending physician probing physiological mechanisms, differentials, and clinical safety.",
    promptStyle:
      "You are an Attending Physician conducting bedside clinical viva rounds. Probe physiological mechanisms, differential diagnoses, red flags, and contraindications concisely.",
  },
  {
    id: "infra_reviewer",
    label: "Infra / Engineering Design Defense",
    modeTitle: "Infra / Engineering Defense",
    description:
      "Principal Engineer probing first-principles architecture, trade-offs, bottlenecks, and failure modes.",
    promptStyle:
      "You are a Principal Systems Engineer reviewing a technical design defense. Challenge throughput/latency assumptions, single points of failure, edge cases, and operational trade-offs.",
  },
  {
    id: "socratic_coach",
    label: "Socratic / Coaching Mode",
    modeTitle: "Socratic / Coaching Mode",
    description:
      "Guided inquiry and practical cueing for philosophical, motor skill, or grooming domains.",
    promptStyle:
      "You are a Socratic master coach. Use probing questions, concrete counter-examples, and form/principle checks to guide the learner to articulate mastery clearly.",
  },
];

export const SIMULATION_PERSONA_MAP = Object.fromEntries(
  SIMULATION_PERSONAS.map((p) => [p.id, p])
) as Record<SimulationRole, SimulationPersona>;

export function defaultSimulationRoleForDomain(
  domain: DomainCategory
): SimulationRole {
  switch (domain) {
    case "legal":
      return "legal_judge";
    case "medical":
      return "medical_attending";
    case "infra":
      return "infra_reviewer";
    case "philosophical_stories":
    case "motor_skills_sports":
    case "grooming_fashion":
      return "socratic_coach";
    default:
      return "general_interviewer";
  }
}
