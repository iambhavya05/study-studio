import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ExamCatalogCutoffBaseline,
  ExamCatalogEdge,
  ExamCatalogEntry,
  ExamCatalogNode,
  ExamCatalogSearchResult,
  ExamCatalogSection,
  ExamCatalogStage,
  ExamCatalogSubjectiveTemplate,
  SyllabusNodeKind,
  SyllabusRelationType,
} from "@/types/study-studio-v6-5";
import type {
  QuestionModality,
  StageKind,
  TimerMode,
} from "@/types/study-studio-v6";

const VALID_STAGE_KINDS = new Set<StageKind>([
  "objective",
  "subjective",
  "hybrid",
  "adaptive",
  "language_multimodal",
  "oral_viva",
  "practical_training",
]);

const VALID_TIMER_MODES = new Set<TimerMode>([
  "combined",
  "strict_sectional_lock",
  "per_module_adaptive",
  "multi_day_periods",
  "untimed_log",
]);

const VALID_MODALITIES = new Set<QuestionModality>([
  "mcq_single",
  "mcq_multi_partial",
  "numerical_tolerance",
  "passage_case_set",
  "matrix_match",
  "written_short",
  "written_essay",
  "listening_audio",
  "speaking_recorded",
  "oral_interview_viva",
]);

const VALID_NODE_KINDS = new Set<SyllabusNodeKind>([
  "knowledge_topic",
  "skill_competency",
]);

const VALID_RELATION_TYPES = new Set<SyllabusRelationType>([
  "prerequisite",
  "maps_to",
  "related",
]);

interface CatalogCacheEntry {
  signature: string;
  entries: ExamCatalogEntry[];
}

const catalogCacheByDir = new Map<string, CatalogCacheEntry>();

function isNonEmptyString(val: unknown): val is string {
  return typeof val === "string" && val.trim().length > 0;
}

function isFinitePositiveNumber(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val) && val > 0;
}

function isValidHttpUrl(val: unknown): boolean {
  if (!isNonEmptyString(val)) return false;
  try {
    const parsed = new URL(val);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function resolveExamCatalogDirectory(catalogDir?: string): string {
  if (isNonEmptyString(catalogDir)) {
    return path.resolve(catalogDir.trim());
  }
  const envDir = process.env.STUDY_STUDIO_EXAM_CATALOG_DIR;
  if (isNonEmptyString(envDir)) {
    return path.resolve(envDir.trim());
  }
  const cwdCandidate = path.join(process.cwd(), "data", "exam-catalog");
  if (fs.existsSync(cwdCandidate)) {
    return cwdCandidate;
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir, "../../data/exam-catalog");
}

export function clearExamCatalogCache(): void {
  catalogCacheByDir.clear();
}

export function validateExamCatalogEntry(
  raw: unknown,
  sourceLabel = "entry"
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      valid: false,
      errors: [`${sourceLabel}: expected an object.`],
    };
  }

  const entry = raw as Partial<ExamCatalogEntry>;
  const label = isNonEmptyString(entry.slug)
    ? `${sourceLabel}(${entry.slug})`
    : sourceLabel;

  for (const field of [
    "slug",
    "name",
    "country",
    "category",
    "conducting_body",
    "primary_portal_domain",
  ] as const) {
    if (!isNonEmptyString(entry[field])) {
      errors.push(`${label}: '${field}' must be a non-empty string.`);
    }
  }

  if (!Array.isArray(entry.aliases) || entry.aliases.some((a) => typeof a !== "string")) {
    errors.push(`${label}: 'aliases' must be a string array.`);
  }

  if (
    !Array.isArray(entry.official_urls) ||
    entry.official_urls.length === 0 ||
    entry.official_urls.some((u) => !isValidHttpUrl(u))
  ) {
    errors.push(`${label}: 'official_urls' must contain at least one valid http(s) URL.`);
  }

  if (!isFinitePositiveNumber(entry.default_daily_minutes)) {
    errors.push(`${label}: 'default_daily_minutes' must be a positive finite number.`);
  }

  if (typeof entry.include_current_affairs !== "boolean") {
    errors.push(`${label}: 'include_current_affairs' must be a boolean.`);
  }

  const stageKeys = new Set<string>();
  if (!Array.isArray(entry.stages) || entry.stages.length === 0) {
    errors.push(`${label}: 'stages' must be a non-empty array.`);
  } else {
    entry.stages.forEach((stage: ExamCatalogStage, sIdx) => {
      if (!stage || typeof stage !== "object") {
        errors.push(`${label}: stages[${sIdx}] must be an object.`);
        return;
      }
      if (!isNonEmptyString(stage.stage_key)) {
        errors.push(`${label}: stages[${sIdx}].stage_key must be non-empty.`);
      } else if (stageKeys.has(stage.stage_key)) {
        errors.push(`${label}: duplicate stage_key '${stage.stage_key}'.`);
      } else {
        stageKeys.add(stage.stage_key);
      }
      if (!isNonEmptyString(stage.title)) {
        errors.push(`${label}: stages[${sIdx}].title must be non-empty.`);
      }
      if (!VALID_STAGE_KINDS.has(stage.stage_kind)) {
        errors.push(`${label}: stages[${sIdx}].stage_kind '${String(stage.stage_kind)}' is invalid.`);
      }
      if (!VALID_TIMER_MODES.has(stage.timer_mode)) {
        errors.push(`${label}: stages[${sIdx}].timer_mode '${String(stage.timer_mode)}' is invalid.`);
      }
      if (!stage.gate_rules || typeof stage.gate_rules !== "object") {
        errors.push(`${label}: stages[${sIdx}].gate_rules must be an object.`);
      }
      if (!Array.isArray(stage.sections) || stage.sections.length === 0) {
        errors.push(`${label}: stages[${sIdx}].sections must be a non-empty array.`);
      } else {
        stage.sections.forEach((sec: ExamCatalogSection, secIdx) => {
          if (!sec || typeof sec !== "object") {
            errors.push(`${label}: stages[${sIdx}].sections[${secIdx}] must be an object.`);
            return;
          }
          if (!isNonEmptyString(sec.section_key) || !isNonEmptyString(sec.title)) {
            errors.push(`${label}: stages[${sIdx}].sections[${secIdx}] requires section_key and title.`);
          }
          if (
            !Array.isArray(sec.modalities) ||
            sec.modalities.length === 0 ||
            sec.modalities.some((m) => !VALID_MODALITIES.has(m))
          ) {
            errors.push(`${label}: stages[${sIdx}].sections[${secIdx}].modalities contains invalid modality.`);
          }
          const sr = sec.scoring_rules;
          if (
            !sr ||
            typeof sr !== "object" ||
            typeof sr.correct_marks !== "number" ||
            !Number.isFinite(sr.correct_marks) ||
            typeof sr.wrong_penalty !== "number" ||
            !Number.isFinite(sr.wrong_penalty) ||
            typeof sr.blank_penalty !== "number" ||
            !Number.isFinite(sr.blank_penalty)
          ) {
            errors.push(`${label}: stages[${sIdx}].sections[${secIdx}].scoring_rules must have finite correct_marks, wrong_penalty, and blank_penalty.`);
          }
        });
      }
    });
  }

  const seenNodeKeys = new Set<string>();
  const allNodeKeys = new Set<string>();
  if (Array.isArray(entry.nodes)) {
    for (const n of entry.nodes) {
      if (n && typeof n === "object" && isNonEmptyString(n.node_key)) {
        allNodeKeys.add(n.node_key);
      }
    }
  }

  if (!Array.isArray(entry.nodes) || entry.nodes.length === 0) {
    errors.push(`${label}: 'nodes' must be a non-empty array.`);
  } else {
    entry.nodes.forEach((node: ExamCatalogNode, nIdx) => {
      if (!node || typeof node !== "object") {
        errors.push(`${label}: nodes[${nIdx}] must be an object.`);
        return;
      }
      if (!isNonEmptyString(node.node_key)) {
        errors.push(`${label}: nodes[${nIdx}].node_key must be non-empty.`);
      } else if (seenNodeKeys.has(node.node_key)) {
        errors.push(`${label}: duplicate node_key '${node.node_key}'.`);
      }
      if (!isNonEmptyString(node.title)) {
        errors.push(`${label}: nodes[${nIdx}].title must be non-empty.`);
      }
      if (!VALID_NODE_KINDS.has(node.node_kind)) {
        errors.push(`${label}: nodes[${nIdx}].node_kind '${String(node.node_kind)}' is invalid.`);
      }
      if (!isFinitePositiveNumber(node.weight)) {
        errors.push(`${label}: nodes[${nIdx}].weight must be > 0.`);
      }
      if (!isFinitePositiveNumber(node.estimated_minutes)) {
        errors.push(`${label}: nodes[${nIdx}].estimated_minutes must be > 0.`);
      }
      if (typeof node.order_index !== "number" || !Number.isFinite(node.order_index)) {
        errors.push(`${label}: nodes[${nIdx}].order_index must be a finite number.`);
      }
      if (node.parent_key !== null) {
        if (!isNonEmptyString(node.parent_key)) {
          errors.push(`${label}: nodes[${nIdx}].parent_key must be null or a non-empty string.`);
        } else if (!allNodeKeys.has(node.parent_key)) {
          errors.push(`${label}: nodes[${nIdx}].parent_key '${node.parent_key}' does not exist.`);
        } else if (!seenNodeKeys.has(node.parent_key)) {
          errors.push(`${label}: nodes[${nIdx}] ('${node.node_key}') appears before its parent_key '${node.parent_key}'.`);
        }
      }
      if (Array.isArray(node.stage_targets)) {
        node.stage_targets.forEach((st, stIdx) => {
          if (!stageKeys.has(st.stage_key)) {
            errors.push(`${label}: nodes[${nIdx}].stage_targets[${stIdx}].stage_key '${st.stage_key}' not found in stages.`);
          }
          if (!VALID_MODALITIES.has(st.required_modality)) {
            errors.push(`${label}: nodes[${nIdx}].stage_targets[${stIdx}].required_modality '${st.required_modality}' invalid.`);
          }
          if (!isNonEmptyString(st.target_bloom_level)) {
            errors.push(`${label}: nodes[${nIdx}].stage_targets[${stIdx}].target_bloom_level must be non-empty.`);
          }
        });
      }
      if (isNonEmptyString(node.node_key)) {
        seenNodeKeys.add(node.node_key);
      }
    });
  }

  if (!Array.isArray(entry.edges)) {
    errors.push(`${label}: 'edges' must be an array.`);
  } else {
    entry.edges.forEach((edge: ExamCatalogEdge, eIdx) => {
      if (!edge || typeof edge !== "object") {
        errors.push(`${label}: edges[${eIdx}] must be an object.`);
        return;
      }
      if (!allNodeKeys.has(edge.from_node_key) || !allNodeKeys.has(edge.to_node_key)) {
        errors.push(`${label}: edges[${eIdx}] references unknown node key.`);
      }
      if (edge.from_node_key === edge.to_node_key) {
        errors.push(`${label}: edges[${eIdx}] cannot be a self-loop on '${edge.from_node_key}'.`);
      }
      if (!VALID_RELATION_TYPES.has(edge.relation_type)) {
        errors.push(`${label}: edges[${eIdx}].relation_type '${String(edge.relation_type)}' is invalid.`);
      }
    });
  }

  if (entry.subjective_templates !== undefined) {
    if (!Array.isArray(entry.subjective_templates)) {
      errors.push(`${label}: 'subjective_templates' must be an array when provided.`);
    } else {
      entry.subjective_templates.forEach((tpl: ExamCatalogSubjectiveTemplate, tIdx) => {
        if (!isNonEmptyString(tpl.id) || !isNonEmptyString(tpl.title)) {
          errors.push(`${label}: subjective_templates[${tIdx}] requires id and title.`);
        }
        if (!stageKeys.has(tpl.stage_key)) {
          errors.push(`${label}: subjective_templates[${tIdx}].stage_key '${tpl.stage_key}' not found.`);
        }
      });
    }
  }

  if (entry.cutoff_baselines !== undefined) {
    if (!Array.isArray(entry.cutoff_baselines)) {
      errors.push(`${label}: 'cutoff_baselines' must be an array when provided.`);
    } else {
      entry.cutoff_baselines.forEach((cb: ExamCatalogCutoffBaseline, cIdx) => {
        if (!isNonEmptyString(cb.label) || !isNonEmptyString(cb.score_or_percent)) {
          errors.push(`${label}: cutoff_baselines[${cIdx}] requires label and score_or_percent.`);
        }
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

function extractEntriesPayload(parsed: unknown, fileName: string): unknown[] {
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.exams)) return obj.exams;
    if (Array.isArray(obj.entries)) return obj.entries;
  }
  throw new Error(
    `Invalid exam catalog file '${fileName}': expected a JSON array or an object with an 'exams' array.`
  );
}

export function loadExamCatalog(catalogDir?: string): ExamCatalogEntry[] {
  const dir = resolveExamCatalogDirectory(catalogDir);
  if (!fs.existsSync(dir)) {
    return [];
  }

  const fileNames = fs
    .readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".json"))
    .sort((a, b) => a.localeCompare(b));

  const sigParts: string[] = [];
  for (const name of fileNames) {
    const fullPath = path.join(dir, name);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;
    sigParts.push(`${name}:${stat.mtimeMs}:${stat.size}`);
  }
  const signature = sigParts.join("|");
  const cached = catalogCacheByDir.get(dir);
  if (cached && cached.signature === signature) {
    return cached.entries.slice();
  }

  const bySlug = new Map<string, ExamCatalogEntry>();
  for (const fileName of fileNames) {
    const fullPath = path.join(dir, fileName);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;

    const rawText = fs.readFileSync(fullPath, "utf8").replace(/^\uFEFF/, "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to parse catalog JSON '${fileName}': ${msg}`);
    }

    const items = extractEntriesPayload(parsed, fileName);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const check = validateExamCatalogEntry(item, `${fileName}[${i}]`);
      if (!check.valid) {
        throw new Error(
          `Exam catalog validation failed:\n${check.errors.join("\n")}`
        );
      }
      const entry = item as ExamCatalogEntry;
      bySlug.set(entry.slug, entry);
    }
  }

  const entries = Array.from(bySlug.values());
  catalogCacheByDir.set(dir, { signature, entries });
  return entries.slice();
}

export function getExamCatalogEntryBySlug(
  slug: string,
  catalogDir?: string
): ExamCatalogEntry | null {
  const normalized = slug.trim().toLowerCase();
  if (!normalized) return null;
  const entries = loadExamCatalog(catalogDir);
  return (
    entries.find((entry) => entry.slug.toLowerCase() === normalized) ?? null
  );
}

export function toExamCatalogSearchResult(
  entry: ExamCatalogEntry,
  matchScore = 1000,
  matchedAlias: string | null = null
): ExamCatalogSearchResult {
  return {
    slug: entry.slug,
    name: entry.name,
    acronym: entry.acronym,
    country: entry.country,
    category: entry.category,
    conducting_body: entry.conducting_body,
    aliases: entry.aliases,
    official_urls: entry.official_urls,
    primary_portal_domain: entry.primary_portal_domain,
    stage_count: entry.stages.length,
    node_count: entry.nodes.length,
    include_current_affairs: entry.include_current_affairs,
    match_score: matchScore,
    matched_alias: matchedAlias,
  };
}

export function listExamCatalogSummaries(
  catalogDir?: string
): ExamCatalogSearchResult[] {
  return loadExamCatalog(catalogDir).map((entry) =>
    toExamCatalogSearchResult(entry, 1000, null)
  );
}

function normalizeSearchText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compactSearchText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function tokenizeSearchText(text: string): string[] {
  const norm = normalizeSearchText(text);
  return norm ? norm.split(" ") : [];
}

function isOrderedSubsequence(needle: string, haystack: string): boolean {
  if (!needle || needle.length > haystack.length) return false;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) {
      ni++;
    }
  }
  return ni === needle.length;
}

function damerauLevenshteinDistance(
  a: string,
  b: string,
  maxDistance: number
): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDistance) return maxDistance + 1;
  if (a === b) return 0;

  const dp: number[][] = Array.from({ length: lenA + 1 }, () =>
    new Array<number>(lenB + 1).fill(0)
  );
  for (let i = 0; i <= lenA; i++) dp[i][0] = i;
  for (let j = 0; j <= lenB; j++) dp[0][j] = j;

  for (let i = 1; i <= lenA; i++) {
    let rowMin = maxDistance + 1;
    for (let j = 1; j <= lenB; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
  }

  return dp[lenA][lenB];
}

function scoreCatalogEntryMatch(
  entry: ExamCatalogEntry,
  normQ: string,
  compactQ: string,
  qTokens: string[]
): { score: number; matchedAlias: string | null } {
  const normSlug = normalizeSearchText(entry.slug);
  const compactSlug = compactSearchText(entry.slug);
  const normAcronym = entry.acronym ? normalizeSearchText(entry.acronym) : "";
  const compactAcronym = entry.acronym ? compactSearchText(entry.acronym) : "";
  const normName = normalizeSearchText(entry.name);
  const compactName = compactSearchText(entry.name);

  let bestScore = 0;
  let matchedAlias: string | null = null;

  const consider = (candidateScore: number, aliasUsed: string | null) => {
    if (candidateScore > bestScore) {
      bestScore = candidateScore;
      matchedAlias = aliasUsed;
    }
  };

  // 1. Exact matches across slug, acronym, aliases, and name
  if (normSlug === normQ || compactSlug === compactQ) {
    consider(1000, null);
  }
  if (normAcronym && (normAcronym === normQ || compactAcronym === compactQ)) {
    consider(995, null);
  }
  if (normName === normQ || compactName === compactQ) {
    consider(975, null);
  }

  const normalizedAliases = entry.aliases.map((raw) => ({
    raw,
    norm: normalizeSearchText(raw),
    compact: compactSearchText(raw),
    tokens: tokenizeSearchText(raw),
  }));

  for (const alias of normalizedAliases) {
    if (!alias.norm && !alias.compact) continue;
    if (alias.norm === normQ || alias.compact === compactQ) {
      consider(985, alias.raw);
    }
  }

  // 2. Prefix matches across slug, acronym, name, and aliases
  if (
    compactQ.length >= 2 &&
    (normSlug.startsWith(normQ) || compactSlug.startsWith(compactQ))
  ) {
    consider(870, null);
  }
  if (
    compactQ.length >= 2 &&
    normAcronym &&
    (normAcronym.startsWith(normQ) || compactAcronym.startsWith(compactQ))
  ) {
    consider(865, null);
  }
  if (
    compactQ.length >= 2 &&
    (normName.startsWith(normQ) || compactName.startsWith(compactQ))
  ) {
    consider(845, null);
  }
  for (const alias of normalizedAliases) {
    if (
      compactQ.length >= 2 &&
      (alias.norm.startsWith(normQ) || alias.compact.startsWith(compactQ))
    ) {
      consider(830, alias.raw);
    }
  }

  // 3. Token-level exact and prefix matches in acronym / name / aliases
  const nameTokens = tokenizeSearchText(entry.name);
  const acronymTokens = entry.acronym ? tokenizeSearchText(entry.acronym) : [];
  const primaryTokens = [...acronymTokens, ...nameTokens];

  if (qTokens.length === 1) {
    const qt = qTokens[0];
    if (primaryTokens.some((t) => t === qt)) {
      consider(755, null);
    } else if (qt.length >= 2 && primaryTokens.some((t) => t.startsWith(qt))) {
      consider(660, null);
    }
    for (const alias of normalizedAliases) {
      if (alias.tokens.some((t) => t === qt)) {
        consider(745, alias.raw);
      } else if (qt.length >= 2 && alias.tokens.some((t) => t.startsWith(qt))) {
        consider(645, alias.raw);
      }
    }
  }

  // 4. Multi-token matching across name + acronym + aliases + country + category + body
  const normCountry = normalizeSearchText(entry.country);
  const normCategory = normalizeSearchText(entry.category);
  const normBody = normalizeSearchText(entry.conducting_body);
  const allDocTokens = new Set<string>([
    ...primaryTokens,
    ...normalizedAliases.flatMap((a) => a.tokens),
    ...tokenizeSearchText(entry.country),
    ...tokenizeSearchText(entry.category),
    ...tokenizeSearchText(entry.conducting_body),
  ]);
  const combinedNorm = [
    normSlug,
    normAcronym,
    normName,
    ...normalizedAliases.map((a) => a.norm),
    normCountry,
    normCategory,
    normBody,
  ]
    .filter(Boolean)
    .join(" ");

  if (qTokens.length >= 2) {
    let exactOrPrefixCount = 0;
    let substringCount = 0;
    for (const qt of qTokens) {
      let matchedToken = false;
      for (const dt of allDocTokens) {
        if (dt === qt || (qt.length >= 2 && dt.startsWith(qt))) {
          matchedToken = true;
          break;
        }
      }
      if (matchedToken) {
        exactOrPrefixCount++;
        substringCount++;
      } else if (combinedNorm.includes(qt)) {
        substringCount++;
      }
    }
    if (exactOrPrefixCount === qTokens.length) {
      consider(720 + Math.min(40, qTokens.length * 10), null);
    } else if (substringCount === qTokens.length) {
      consider(520 + Math.min(40, qTokens.length * 10), null);
    } else if (exactOrPrefixCount > 0) {
      consider(
        310 + Math.round((exactOrPrefixCount / qTokens.length) * 120),
        null
      );
    }
  }

  // 5. Substring matches (single-token or multi-token phrase)
  if (compactQ.length >= 2) {
    if (normName.includes(normQ) || compactName.includes(compactQ)) {
      consider(430, null);
    }
    if (
      normAcronym &&
      (normAcronym.includes(normQ) || compactAcronym.includes(compactQ))
    ) {
      consider(435, null);
    }
    for (const alias of normalizedAliases) {
      if (alias.norm.includes(normQ) || alias.compact.includes(compactQ)) {
        consider(420, alias.raw);
      }
    }
    if (
      normCountry.includes(normQ) ||
      normCategory.includes(normQ) ||
      normBody.includes(normQ)
    ) {
      consider(260, null);
    }
  }

  // 6. Fuzzy Damerau-Levenshtein edit distance for typos (queries >= 4 compact chars)
  if (bestScore < 350 && compactQ.length >= 4) {
    const maxDist = compactQ.length >= 6 ? 2 : 1;
    const candidates: Array<{ text: string; alias: string | null }> = [
      { text: compactSlug, alias: null },
      ...(compactAcronym ? [{ text: compactAcronym, alias: null }] : []),
      ...nameTokens
        .filter((t) => t.length >= 4)
        .map((t) => ({ text: t, alias: null })),
      ...normalizedAliases.flatMap((a) => [
        { text: a.compact, alias: a.raw },
        ...a.tokens
          .filter((t) => t.length >= 4)
          .map((t) => ({ text: t, alias: a.raw })),
      ]),
    ];

    for (const cand of candidates) {
      if (!cand.text) continue;
      const d = damerauLevenshteinDistance(compactQ, cand.text, maxDist);
      if (d <= maxDist) {
        consider(300 - d * 65, cand.alias);
      }
    }
  }

  // 7. Ordered subsequence match (for >= 3 compact chars)
  if (bestScore === 0 && compactQ.length >= 3) {
    const seqTargets: Array<{ text: string; alias: string | null }> = [
      { text: compactSlug, alias: null },
      ...(compactAcronym ? [{ text: compactAcronym, alias: null }] : []),
      { text: compactName, alias: null },
      ...normalizedAliases.map((a) => ({ text: a.compact, alias: a.raw })),
    ];
    for (const target of seqTargets) {
      if (isOrderedSubsequence(compactQ, target.text)) {
        const density = Math.round(
          (compactQ.length / Math.max(compactQ.length, target.text.length)) * 50
        );
        consider(140 + density, target.alias);
      }
    }
  }

  return { score: bestScore, matchedAlias };
}

export function searchExamCatalog(
  query: string,
  limit = 15,
  catalogDir?: string
): ExamCatalogSearchResult[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit || 15)));
  const entries = loadExamCatalog(catalogDir);
  const trimmed = query.trim();

  if (!trimmed) {
    return entries
      .slice(0, safeLimit)
      .map((entry) => toExamCatalogSearchResult(entry, 1000, null));
  }

  const normQ = normalizeSearchText(trimmed);
  const compactQ = compactSearchText(trimmed);
  const qTokens = tokenizeSearchText(trimmed);

  if (!normQ && !compactQ) {
    return entries
      .slice(0, safeLimit)
      .map((entry) => toExamCatalogSearchResult(entry, 1000, null));
  }

  const scored: ExamCatalogSearchResult[] = [];
  for (const entry of entries) {
    const { score, matchedAlias } = scoreCatalogEntryMatch(
      entry,
      normQ,
      compactQ,
      qTokens
    );
    if (score > 0) {
      scored.push(toExamCatalogSearchResult(entry, score, matchedAlias));
    }
  }

  scored.sort((a, b) => {
    if (b.match_score !== a.match_score) {
      return b.match_score - a.match_score;
    }
    return a.name.localeCompare(b.name);
  });

  return scored.slice(0, safeLimit);
}
