export type AIProviderId =
  | "gemini"
  | "openai"
  | "anthropic"
  | "openai_compatible";

export interface ModelCatalogEntry {
  id: string;
  provider: AIProviderId;
  family: string;
  label: string;
  contextLimit: string;
  outputLimit: string;
  tier: string;
  abilities: string[];
  summary: string;
}

export const AI_PROVIDERS: {
  id: AIProviderId;
  label: string;
  shortLabel: string;
  description: string;
  requiresKey: boolean;
  keyPlaceholder: string;
  defaultModel: string;
}[] = [
  {
    id: "gemini",
    label: "Google Gemini",
    shortLabel: "Gemini",
    description:
      "Full multimodal support: Gemini Helium & Gemini 4 reasoning (1M context), Vision OCR, Natural TTS (3.8), Storyboard Images (3.1), and Gemini 4 Live Voice.",
    requiresKey: true,
    keyPlaceholder: "AIza...",
    defaultModel: "gemini-helium",
  },
  {
    id: "openai",
    label: "OpenAI",
    shortLabel: "OpenAI",
    description:
      "GPT-4.1 & o-series models for explanations, doubts, Vision OCR, Bloom's tests, and grading.",
    requiresKey: true,
    keyPlaceholder: "sk-...",
    defaultModel: "gpt-4.1-mini",
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    shortLabel: "Claude",
    description:
      "Claude 4 Sonnet/Opus & Haiku for editorial explanations, Legal/Philosophical critique, Vision OCR, and grading.",
    requiresKey: true,
    keyPlaceholder: "sk-ant-...",
    defaultModel: "claude-sonnet-4-20250514",
  },
  {
    id: "openai_compatible",
    label: "Local / Custom",
    shortLabel: "Local / Custom",
    description:
      "Run completely offline with Ollama, LM Studio, vLLM, or any OpenAI-compatible endpoint.",
    requiresKey: false,
    keyPlaceholder: "Optional (e.g., ollama)",
    defaultModel: "llama3.2",
  },
];

export const MODEL_CATALOG: ModelCatalogEntry[] = [
  // Gemini Helium & Gemini 4 Family
  {
    id: "gemini-helium",
    provider: "gemini",
    family: "Gemini 4 & Helium Family",
    label: "Gemini Helium (Fast Everyday)",
    contextLimit: "1,048,576 tokens (1M)",
    outputLimit: "65,536 tokens (64K)",
    tier: "Speed & Everyday",
    abilities: [
      "Fast Explanations & Hinglish",
      "Real-Time Doubts",
      "Vision OCR",
      "Bloom's Quizzes",
      "Free-tier Friendly",
    ],
    summary:
      "High-speed everyday workhorse for rapid bite-sized explanations, instant translations, OCR, and high-volume study sessions.",
  },
  {
    id: "gemini-4-neon",
    provider: "gemini",
    family: "Gemini 4 & Helium Family",
    label: "Gemini 4 Neon (Balanced Depth)",
    contextLimit: "1,048,576 tokens (1M)",
    outputLimit: "65,536 tokens (64K)",
    tier: "Balanced Mid-Tier",
    abilities: [
      "Multi-Chapter Synthesis",
      "Staged Visual Diagrams",
      "Balanced Bloom's Tests",
      "Sharp Viva Cross-Questions",
      "Vision OCR",
    ],
    summary:
      "Balanced depth and responsiveness for building Words-to-Paragraphs diagrams, applied Bloom's scenarios, and live interview simulations.",
  },
  {
    id: "gemini-4-carbon",
    provider: "gemini",
    family: "Gemini 4 & Helium Family",
    label: "Gemini 4 Carbon (Flagship Reasoning)",
    contextLimit: "1,048,576 tokens (1M)",
    outputLimit: "65,536 tokens (64K)",
    tier: "Deep Frontier Reasoning",
    abilities: [
      "Hard-Mode Legal/Medical/Infra",
      "Deep Anomaly Detection",
      "Strict Rubric Grading",
      "Long-Document Synthesis",
      "Complex Simulations",
    ],
    summary:
      "Flagship deep-thinking model unlocked for rigorous Legal courtroom rebuttals, clinical differentials, systems failure critique, and multi-chapter exams.",
  },

  // OpenAI
  {
    id: "gpt-4.1",
    provider: "openai",
    family: "OpenAI",
    label: "GPT-4.1 (Flagship 1M Context)",
    contextLimit: "1,047,576 tokens (1M)",
    outputLimit: "32,768 tokens",
    tier: "Flagship",
    abilities: [
      "1M Syllabus Context",
      "Vision OCR",
      "Strict JSON Grading",
      "Deep Synthesis",
    ],
    summary:
      "High-precision instruction following across massive multi-chapter syllabi and detailed grading rubrics.",
  },
  {
    id: "gpt-4.1-mini",
    provider: "openai",
    family: "OpenAI",
    label: "GPT-4.1 mini (Fast & Economical)",
    contextLimit: "1,047,576 tokens (1M)",
    outputLimit: "32,768 tokens",
    tier: "Fast Balanced",
    abilities: [
      "Fast Explanations",
      "Vision OCR",
      "Study Notes",
      "Bloom's Quizzes",
    ],
    summary:
      "Fast, low-cost OpenAI model with 1M context for everyday reading and quizzes.",
  },
  {
    id: "o4-mini",
    provider: "openai",
    family: "OpenAI",
    label: "o4-mini (Analytical Reasoning)",
    contextLimit: "200,000 tokens",
    outputLimit: "100,000 tokens",
    tier: "Reasoning",
    abilities: [
      "Step-by-Step Proofs",
      "Infra & Medical Logic",
      "Hard Evaluate/Analyze Tests",
    ],
    summary:
      "Reasoning-first model suited for quantitative derivations, debugging mental models, and hard Bloom's evaluations.",
  },

  // Anthropic Claude
  {
    id: "claude-sonnet-4-20250514",
    provider: "anthropic",
    family: "Anthropic Claude",
    label: "Claude Sonnet 4 (Balanced Editorial)",
    contextLimit: "200,000 tokens",
    outputLimit: "64,000 tokens",
    tier: "Balanced",
    abilities: [
      "Clear Editorial Prose",
      "Legal & Philosophical Critique",
      "Vision OCR",
      "Structured Grading",
    ],
    summary:
      "Exceptional clarity for nuanced legal/philosophical cross-questioning, essay grading, and structured study notes.",
  },
  {
    id: "claude-opus-4-20250514",
    provider: "anthropic",
    family: "Anthropic Claude",
    label: "Claude Opus 4 (Deepest Critique)",
    contextLimit: "200,000 tokens",
    outputLimit: "32,000 tokens",
    tier: "Flagship Reasoning",
    abilities: [
      "Deepest Critique",
      "Hard Courtroom Simulations",
      "Vision OCR",
      "Complex Grading",
    ],
    summary:
      "Anthropic's flagship model for subtle contradictions, rigorous opposing-counsel simulations, and hard synthesis.",
  },
  {
    id: "claude-3-5-haiku-20241022",
    provider: "anthropic",
    family: "Anthropic Claude",
    label: "Claude 3.5 Haiku (Fast)",
    contextLimit: "200,000 tokens",
    outputLimit: "8,192 tokens",
    tier: "Speed",
    abilities: ["Instant Explanations", "Quick Study Notes", "Vision OCR"],
    summary: "Fast, crisp responses for everyday reading and note generation.",
  },

  // Local / OpenAI-Compatible presets
  {
    id: "llama3.2",
    provider: "openai_compatible",
    family: "Local / Custom",
    label: "Llama 3.2 (Ollama Local)",
    contextLimit: "128,000 tokens (hardware dependent)",
    outputLimit: "4K–8K tokens",
    tier: "100% Offline Local",
    abilities: [
      "Zero API Cost",
      "100% Private Local Data",
      "Explanations & Doubts",
      "Study Notes",
    ],
    summary:
      "Run privately on your own GPU/CPU via Ollama (`http://localhost:11434/v1`) or LM Studio.",
  },
  {
    id: "qwen2.5:14b",
    provider: "openai_compatible",
    family: "Local / Custom",
    label: "Qwen 2.5 14B (Local Reasoning & Multilingual)",
    contextLimit: "32K–128K tokens (config dependent)",
    outputLimit: "8K tokens",
    tier: "100% Offline Local",
    abilities: [
      "Strong Local JSON",
      "Multilingual Study",
      "Bloom's Quiz Generation",
      "Zero API Cost",
    ],
    summary:
      "Strong open-weights model for structured JSON tests, grading, and multilingual explanations locally.",
  },
  {
    id: "gemma3:12b",
    provider: "openai_compatible",
    family: "Local / Custom",
    label: "Gemma 3 12B (Local Multimodal)",
    contextLimit: "128,000 tokens",
    outputLimit: "8K tokens",
    tier: "100% Offline Local",
    abilities: [
      "Local Explanations & Notes",
      "Vision-capable (when enabled)",
      "Zero API Cost",
    ],
    summary:
      "Google's open-weights Gemma 3 running locally on your machine via Ollama or LM Studio.",
  },
];

// Keep backward-compatible export for any existing imports
export const AVAILABLE_GEMINI_MODELS = MODEL_CATALOG.filter(
  (m) => m.provider === "gemini"
);

export const LOCAL_ENDPOINT_PRESETS = [
  { label: "Ollama", url: "http://localhost:11434/v1" },
  { label: "LM Studio", url: "http://localhost:1234/v1" },
  { label: "vLLM / LocalAI", url: "http://localhost:8000/v1" },
] as const;

export function normalizeDeprecatedGeminiModel(modelId?: string | null): string {
  const trimmed = (modelId || "").trim();
  if (!trimmed) return "gemini-helium";
  if (trimmed === "gemini-2.5-pro") return "gemini-4-carbon";
  if (trimmed === "gemini-4-hydrogen" || trimmed.startsWith("gemini-2.5-")) {
    return "gemini-helium";
  }
  return trimmed;
}

export function findCatalogModel(modelId: string): ModelCatalogEntry | null {
  return MODEL_CATALOG.find((m) => m.id === modelId) ?? null;
}

export function getModelsForProvider(
  provider: AIProviderId
): ModelCatalogEntry[] {
  return MODEL_CATALOG.filter((m) => m.provider === provider);
}

export function isValidAIProvider(val: unknown): val is AIProviderId {
  return (
    val === "gemini" ||
    val === "openai" ||
    val === "anthropic" ||
    val === "openai_compatible"
  );
}
