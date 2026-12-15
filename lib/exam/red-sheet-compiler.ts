import type Database from "better-sqlite3";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { getDb, getSetting, newId, nowIso } from "@/lib/db";
import type { VibgyorColor } from "@/types/study-studio-v4";
import {
  ERROR_BUCKET_META,
  type AudioRevisionLanguage,
  type CorrectiveActionRemediationPlan,
  type CorrectiveActionStatus,
  type ErrorBucket,
  type RedSheetDocument,
} from "@/types/study-studio-v6-7";

const FAST_GEMINI_MODEL = "gemini-4-hydrogen";

export const VIBGYOR_PRIORITY_ORDER: readonly VibgyorColor[] = [
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "indigo",
  "violet",
] as const;

const VIBGYOR_PRIORITY_RANK: Record<VibgyorColor, number> = {
  red: 0,
  orange: 1,
  yellow: 2,
  green: 3,
  blue: 4,
  indigo: 5,
  violet: 6,
};

const VIBGYOR_ROLE_LABEL: Record<VibgyorColor, string> = {
  red: "Exception / Trap",
  orange: "Definition / Rule / Formula",
  yellow: "High-Yield Core",
  green: "Application / Example",
  blue: "Case Law / Citation",
  indigo: "Framework / Comparison",
  violet: "Cross-Link / Nuance",
};

const VALID_AUDIO_LANGUAGES = new Set<AudioRevisionLanguage>([
  "english",
  "hindi",
  "hinglish",
]);

export class RedSheetCompilerError extends Error {
  status: number;
  code: string;

  constructor(
    message: string,
    status = 400,
    code = "RED_SHEET_COMPILER_ERROR"
  ) {
    super(message);
    this.name = "RedSheetCompilerError";
    this.status = status;
    this.code = code;
  }
}

interface RawTrackRow {
  id: string;
  title: string;
  objective_statement: string;
  target_date: string | null;
}

interface RawNodeRow {
  id: string;
  track_id: string;
  subject_id: string | null;
  parent_id: string | null;
  title: string;
  description: string | null;
  node_kind: string;
  weight: number;
  maturity_level: number;
}

interface RawHighlightJoinedRow {
  id: string;
  subject_id: string;
  chunk_id: string;
  color: VibgyorColor;
  exact_text: string;
  prefix_context: string | null;
  suffix_context: string | null;
  start_offset: number;
  end_offset: number;
  note: string | null;
  created_at: string;
  updated_at: string;
  topic_title: string | null;
  chapter_title: string | null;
  source_page_ref: string | null;
  subject_title: string | null;
}

interface RawCorrectiveActionRow {
  id: string;
  track_id: string;
  stage_id: string | null;
  syllabus_node_id: string | null;
  error_bucket: ErrorBucket;
  root_cause_note: string;
  remediation_plan_json: string;
  status: CorrectiveActionStatus;
  verification_evidence_id: string | null;
  created_at: string;
  closed_at: string | null;
  node_title: string | null;
}

interface RawCaEntryRow {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  event_date: string;
  publication_name: string;
  headline: string;
  theme: string;
  summary_markdown: string;
  key_facts_json: string;
  relevance: string;
  status: string;
}

interface RawChunkSummaryRow {
  id: string;
  subject_id: string;
  chapter_title: string;
  topic_title: string;
  content_markdown: string;
  cleaned_text: string | null;
  source_page_ref: string | null;
}

interface RawRedSheetRow {
  id: string;
  track_id: string;
  syllabus_node_id: string | null;
  title: string;
  markdown_content: string;
  audio_summary_script: string | null;
  audio_language: string;
  source_highlight_ids_json: string;
  source_action_ids_json: string;
  updated_at: string;
  node_title?: string | null;
}

function normalizeAudioLanguage(
  raw?: string | null
): AudioRevisionLanguage {
  const val = (raw || "").trim().toLowerCase();
  if (val === "english") return "english";
  if (val === "hindi" || val === "hindi_devanagari") return "hindi";
  if (val === "hinglish") return "hinglish";
  if (!val) return "hinglish";
  throw new RedSheetCompilerError(
    `Unsupported audioLanguage "${raw}". Expected english, hindi, or hinglish.`,
    400,
    "INVALID_AUDIO_LANGUAGE"
  );
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((v) => String(v)).filter(Boolean);
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function safeParseRemediationPlan(
  raw: string | null | undefined
): CorrectiveActionRemediationPlan {
  if (!raw) return { steps: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<CorrectiveActionRemediationPlan>;
    return {
      targetChunkHint:
        typeof parsed.targetChunkHint === "string"
          ? parsed.targetChunkHint
          : undefined,
      drillQuestionCount:
        typeof parsed.drillQuestionCount === "number"
          ? parsed.drillQuestionCount
          : undefined,
      passAccuracyThreshold:
        typeof parsed.passAccuracyThreshold === "number"
          ? parsed.passAccuracyThreshold
          : undefined,
      suggestedActivity: parsed.suggestedActivity,
      steps: Array.isArray(parsed.steps)
        ? parsed.steps.map((s) => String(s).trim()).filter(Boolean)
        : [],
    };
  } catch {
    return { steps: [] };
  }
}

function cleanSingleLine(text: string | null | undefined, maxLen = 220): string {
  const cleaned = (text || "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function slugifyTag(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || "general";
}

/**
 * Escapes a single CSV field strictly according to RFC 4180:
 * doubles embedded quotes (`""`) and encloses fields containing commas,
 * double quotes, CR, or LF in double quotes.
 */
function escapeCsvField(value: string): string {
  const normalized = (value ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (/[",\n\r]/.test(normalized) || /^\s|\s$/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

/**
 * Generates an RFC 4180 CSV (`Front,Back,Tags`) from a Red Sheet's markdown
 * sections, bullet rules, highlights, corrective traps, and optional extra items.
 */
export function buildRedSheetAnkiCsv(
  doc: {
    title: string;
    markdown_content: string;
    node_title?: string | null;
  },
  extraItems?: Array<{ front: string; back: string; tags?: string }>
): string {
  const cards: Array<{ front: string; back: string; tags: string }> = [];
  const seenFronts = new Set<string>();

  const baseTag = `red_sheet ${slugifyTag(doc.node_title || doc.title)}`;

  const pushCard = (frontRaw: string, backRaw: string, tagsRaw?: string) => {
    const front = cleanSingleLine(stripMarkdownFormatting(frontRaw), 320);
    const back = cleanSingleLine(stripMarkdownFormatting(backRaw), 600);
    if (!front || !back) return;
    if (front.toLowerCase() === back.toLowerCase()) return;
    const dedupKey = front.toLowerCase();
    if (seenFronts.has(dedupKey)) return;
    seenFronts.add(dedupKey);
    const tags = (tagsRaw || baseTag).trim().replace(/\s+/g, " ");
    cards.push({ front, back, tags });
  };

  const lines = (doc.markdown_content || "").replace(/\r\n/g, "\n").split("\n");
  let currentSection = "Core Revision";
  const sectionParagraphs = new Map<string, string[]>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = line.match(/^#{2,4}\s+(.+)$/);
    if (headingMatch) {
      currentSection = stripMarkdownFormatting(headingMatch[1]);
      continue;
    }

    if (line.startsWith("# ") || line.startsWith(">")) {
      continue;
    }

    const bulletMatch = line.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
    if (bulletMatch) {
      const content = bulletMatch[1].trim();
      const sectionTag = `${baseTag} ${slugifyTag(currentSection)}`;

      // Pattern 1: Highlight bullet: **[COLOR · Role]** "exact text" — _Note: ..._ (topic)
      const hlMatch = content.match(
        /^\*\*\[([A-Z]+)\s*[·-]\s*([^\]]+)\]\*\*\s*[""“]?(.+?)[""”]?(?:\s+—\s+_Note:\s*([^_]+)_)?(?:\s*\(([^)]+)\))?$/
      );
      if (hlMatch) {
        const [, colorName, roleLabel, exactTextRaw, noteRaw, topicRaw] = hlMatch;
        const exactText = stripMarkdownFormatting(exactTextRaw);
        const noteText = noteRaw ? stripMarkdownFormatting(noteRaw) : "";
        const topicText = topicRaw ? stripMarkdownFormatting(topicRaw) : "";
        if (noteText) {
          pushCard(
            `[${colorName} · ${roleLabel}] ${noteText}${topicText ? ` (${topicText})` : ""}`,
            exactText,
            `${sectionTag} vibgyor_${colorName.toLowerCase()}`
          );
        } else {
          const cueSplit = exactText.match(/^([^:]{4,90}):\s+(.{8,})$/);
          if (cueSplit) {
            pushCard(
              `[${colorName} · ${roleLabel}] ${cueSplit[1].trim()}`,
              cueSplit[2].trim(),
              `${sectionTag} vibgyor_${colorName.toLowerCase()}`
            );
          } else {
            const words = exactText.split(/\s+/);
            const prefix = words.slice(0, Math.min(5, Math.max(3, Math.floor(words.length / 3)))).join(" ");
            pushCard(
              `[${colorName} · ${roleLabel}${topicText ? ` · ${topicText}` : ""}] Recall rule starting with "${prefix}..."`,
              exactText,
              `${sectionTag} vibgyor_${colorName.toLowerCase()}`
            );
          }
        }
        continue;
      }

      // Pattern 2: Q: ... | A: ... or Question -> Answer
      const qaMatch = content.match(/^Q:\s*(.+?)\s*(?:\||->|A:)\s*(?:A:\s*)?(.+)$/i);
      if (qaMatch) {
        pushCard(qaMatch[1], qaMatch[2], sectionTag);
        continue;
      }

      // Pattern 3: **Label**: Body  OR  Label: Body  OR  Label — Body
      const boldColonMatch = content.match(/^\*\*([^*]{2,140})\*\*[:\s—–-]+(.+)$/);
      if (boldColonMatch) {
        const label = stripMarkdownFormatting(boldColonMatch[1]);
        const body = stripMarkdownFormatting(boldColonMatch[2]);
        pushCard(`[${currentSection}] ${label}`, body, sectionTag);
        continue;
      }

      const plainSepMatch = content.match(/^([^:—–]{3,110})(?::\s+|\s+[—–]\s+)(.{8,})$/);
      if (plainSepMatch) {
        const label = stripMarkdownFormatting(plainSepMatch[1]);
        const body = stripMarkdownFormatting(plainSepMatch[2]);
        pushCard(`[${currentSection}] ${label}`, body, sectionTag);
        continue;
      }

      // Pattern 4: Generic bullet fallback
      const plain = stripMarkdownFormatting(content);
      if (plain.length >= 12) {
        const words = plain.split(/\s+/);
        const cue = words.slice(0, Math.min(6, Math.max(3, Math.floor(words.length / 3)))).join(" ");
        pushCard(
          `[${currentSection}] ${doc.node_title || doc.title}: Complete key point "${cue}..."`,
          plain,
          sectionTag
        );
      }
      continue;
    }

    const cleanedPara = stripMarkdownFormatting(line);
    if (cleanedPara.length >= 16) {
      const list = sectionParagraphs.get(currentSection) ?? [];
      list.push(cleanedPara);
      sectionParagraphs.set(currentSection, list);
    }
  }

  // Ensure sections with prose paragraphs but no bullets still produce summary cards
  for (const [sec, paras] of sectionParagraphs.entries()) {
    const joined = paras.join(" ");
    if (joined.length >= 20) {
      pushCard(
        `[${sec}] Key synthesis for ${doc.node_title || doc.title}`,
        joined,
        `${baseTag} ${slugifyTag(sec)}`
      );
    }
  }

  if (Array.isArray(extraItems)) {
    for (const item of extraItems) {
      if (item && item.front && item.back) {
        pushCard(item.front, item.back, item.tags || baseTag);
      }
    }
  }

  const rows: string[] = ["Front,Back,Tags"];
  for (const c of cards) {
    rows.push(
      [
        escapeCsvField(c.front),
        escapeCsvField(c.back),
        escapeCsvField(c.tags),
      ].join(",")
    );
  }

  return rows.join("\r\n");
}

function hydrateRedSheetRow(row: RawRedSheetRow): RedSheetDocument {
  const nodeTitle = row.node_title ?? null;
  return {
    id: row.id,
    track_id: row.track_id,
    syllabus_node_id: row.syllabus_node_id ?? null,
    title: row.title,
    markdown_content: row.markdown_content,
    audio_summary_script: row.audio_summary_script ?? null,
    audio_language: VALID_AUDIO_LANGUAGES.has(
      row.audio_language as AudioRevisionLanguage
    )
      ? (row.audio_language as AudioRevisionLanguage)
      : "hinglish",
    source_highlight_ids_json: row.source_highlight_ids_json || "[]",
    source_action_ids_json: row.source_action_ids_json || "[]",
    updated_at: row.updated_at,
    node_title: nodeTitle,
    source_highlight_ids: safeParseStringArray(row.source_highlight_ids_json),
    source_action_ids: safeParseStringArray(row.source_action_ids_json),
    anki_csv: buildRedSheetAnkiCsv({
      title: row.title,
      markdown_content: row.markdown_content,
      node_title: nodeTitle,
    }),
  };
}

export function getRedSheetById(
  sheetId: string,
  dbOverride?: Database.Database
): RedSheetDocument | null {
  const db = dbOverride ?? getDb();
  const cleanId = (sheetId || "").trim();
  if (!cleanId) return null;
  const row = db
    .prepare(
      `SELECT rs.*, sn.title AS node_title
       FROM red_sheets rs
       LEFT JOIN syllabus_nodes sn ON sn.id = rs.syllabus_node_id
       WHERE rs.id = ?
       LIMIT 1`
    )
    .get(cleanId) as RawRedSheetRow | undefined;
  return row ? hydrateRedSheetRow(row) : null;
}

export function listTrackRedSheets(
  trackId: string,
  dbOverride?: Database.Database
): RedSheetDocument[] {
  const db = dbOverride ?? getDb();
  const cleanTrackId = (trackId || "").trim();
  if (!cleanTrackId) {
    throw new RedSheetCompilerError("trackId is required.", 400, "MISSING_TRACK_ID");
  }
  const rows = db
    .prepare(
      `SELECT rs.*, sn.title AS node_title
       FROM red_sheets rs
       LEFT JOIN syllabus_nodes sn ON sn.id = rs.syllabus_node_id
       WHERE rs.track_id = ?
       ORDER BY rs.updated_at DESC`
    )
    .all(cleanTrackId) as RawRedSheetRow[];
  return rows.map(hydrateRedSheetRow);
}

function collectDescendantNodeIds(
  allNodes: RawNodeRow[],
  rootId: string
): string[] {
  const byParent = new Map<string, string[]>();
  for (const n of allNodes) {
    if (n.parent_id) {
      const list = byParent.get(n.parent_id) ?? [];
      list.push(n.id);
      byParent.set(n.parent_id, list);
    }
  }
  const visited = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const children = byParent.get(cur) ?? [];
    for (const childId of children) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return Array.from(visited);
}

function makePlaceholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function buildDeterministicRedSheetMarkdown(params: {
  track: RawTrackRow;
  focusNode: RawNodeRow | null;
  sheetTitle: string;
  audioLanguage: AudioRevisionLanguage;
  highlights: RawHighlightJoinedRow[];
  actions: RawCorrectiveActionRow[];
  caEntries: RawCaEntryRow[];
  chunks: RawChunkSummaryRow[];
  allNodes: RawNodeRow[];
}): {
  markdown: string;
  usedHighlightIds: string[];
  usedActionIds: string[];
} {
  const {
    track,
    focusNode,
    sheetTitle,
    audioLanguage,
    highlights,
    actions,
    caEntries,
    chunks,
    allNodes,
  } = params;

  const sortedHighlights = [...highlights].sort((a, b) => {
    const rankDiff =
      (VIBGYOR_PRIORITY_RANK[a.color] ?? 99) -
      (VIBGYOR_PRIORITY_RANK[b.color] ?? 99);
    if (rankDiff !== 0) return rankDiff;
    return (b.updated_at || b.created_at || "").localeCompare(
      a.updated_at || a.created_at || ""
    );
  });

  const usedHighlightIds = sortedHighlights.map((h) => h.id);
  const usedActionIds = actions.map((a) => a.id);

  // 1. Definitions & Core Rules
  const definitionBullets: string[] = [];
  const ruleColors = new Set<VibgyorColor>(["orange", "yellow", "indigo", "green"]);
  for (const h of sortedHighlights) {
    if (!ruleColors.has(h.color)) continue;
    const topic = h.topic_title || h.subject_title || focusNode?.title || "Core Rule";
    const text = cleanSingleLine(h.exact_text, 220);
    const note = h.note ? ` — _${cleanSingleLine(h.note, 110)}_` : "";
    definitionBullets.push(
      `- **${topic} [${h.color.toUpperCase()}]**: ${text}${note}`
    );
    if (definitionBullets.length >= 6) break;
  }

  if (focusNode?.description?.trim()) {
    definitionBullets.unshift(
      `- **${focusNode.title} (Syllabus Scope)**: ${cleanSingleLine(focusNode.description, 220)}`
    );
  } else if (definitionBullets.length < 3) {
    for (const n of allNodes
      .filter((node) => node.description && node.description.trim().length > 0)
      .slice(0, 3)) {
      definitionBullets.push(
        `- **${n.title}**: ${cleanSingleLine(n.description, 200)}`
      );
    }
  }

  if (definitionBullets.length < 3) {
    for (const c of chunks.slice(0, 3 - definitionBullets.length)) {
      const body = cleanSingleLine(c.cleaned_text || c.content_markdown, 200);
      if (body) {
        definitionBullets.push(
          `- **${c.topic_title} (${c.chapter_title})**: ${body}`
        );
      }
    }
  }

  if (definitionBullets.length === 0) {
    definitionBullets.push(
      `- **${focusNode?.title || track.title} Core Framework**: Review primary statutory rules, foundational definitions, and high-weight mechanisms before attempting timed drills.`
    );
  }

  // 2. Exceptions & Traps
  const exceptionBullets: string[] = [];
  const exceptionRe =
    /\b(exception|proviso|unless|except|notwithstanding|trap|pitfall|never|only if|however|contrary|exclude|bar|void|invalid|override|limitation)\b/i;

  for (const h of sortedHighlights) {
    if (
      h.color === "red" ||
      exceptionRe.test(h.exact_text) ||
      (h.note && exceptionRe.test(h.note))
    ) {
      const topic = h.topic_title || h.subject_title || "Critical Boundary";
      const note = h.note ? ` — _Trap Note: ${cleanSingleLine(h.note, 110)}_` : "";
      exceptionBullets.push(
        `- **${topic} [${h.color.toUpperCase()} Trap]**: ${cleanSingleLine(h.exact_text, 210)}${note}`
      );
      if (exceptionBullets.length >= 5) break;
    }
  }

  for (const act of actions) {
    if (
      act.error_bucket === "silly_misread" ||
      act.error_bucket === "concept_decay"
    ) {
      const nodeLabel = act.node_title || focusNode?.title || "Exam Concept";
      exceptionBullets.push(
        `- **${ERROR_BUCKET_META[act.error_bucket].shortLabel} (${nodeLabel})**: ${cleanSingleLine(act.root_cause_note, 190)}`
      );
      if (exceptionBullets.length >= 7) break;
    }
  }

  if (exceptionBullets.length === 0) {
    exceptionBullets.push(
      `- **Negation & Proviso Check**: Watch for "NOT", "ONLY", "EXCEPT", and strict statutory provisos that invert the general rule.`
    );
  }

  // 3. VIBGYOR High-Yield Highlights
  const highlightBullets: string[] = [];
  for (const h of sortedHighlights.slice(0, 14)) {
    const role = VIBGYOR_ROLE_LABEL[h.color] || "High-Yield";
    const locParts = [h.topic_title, h.source_page_ref]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(" · ");
    const locSuffix = locParts ? ` (${locParts})` : "";
    const notePart = h.note ? ` — _Note: ${cleanSingleLine(h.note, 120)}_` : "";
    highlightBullets.push(
      `- **[${h.color.toUpperCase()} · ${role}]** "${cleanSingleLine(h.exact_text, 220)}"${notePart}${locSuffix}`
    );
  }
  if (highlightBullets.length === 0) {
    highlightBullets.push(
      `- **[YELLOW · High-Yield Core]** No VIBGYOR highlights captured yet — mark key definitions (Orange), exceptions (Red), and case law (Blue) in the reader to auto-populate this sheet.`
    );
  }

  // 4. Active Corrective Traps
  const openActions = actions.filter((a) => a.status !== "verified_closed");
  const closedActions = actions.filter((a) => a.status === "verified_closed");
  const orderedActions = [...openActions, ...closedActions.slice(0, 3)];
  const actionBullets: string[] = [];

  for (const act of orderedActions.slice(0, 8)) {
    const bucketLabel =
      ERROR_BUCKET_META[act.error_bucket]?.shortLabel || act.error_bucket;
    const plan = safeParseRemediationPlan(act.remediation_plan_json);
    const nextFix =
      plan.steps[0] ||
      (plan.targetChunkHint
        ? `Revise ${plan.targetChunkHint} & pass ${plan.passAccuracyThreshold ?? 80}% verification drill`
        : "Complete targeted reading + 5-Q verification drill");
    const statusTag =
      act.status === "verified_closed"
        ? "Verified Closed"
        : act.status === "awaiting_verification"
          ? "Awaiting Verification"
          : act.status === "in_progress"
            ? "In Progress"
            : "Open";
    const nodeLabel = act.node_title || focusNode?.title || "General Track";
    actionBullets.push(
      `- **${bucketLabel} · ${nodeLabel} [${statusTag}]**: ${cleanSingleLine(act.root_cause_note, 180)} — _Fix: ${cleanSingleLine(nextFix, 110)}_`
    );
  }
  if (actionBullets.length === 0) {
    actionBullets.push(
      `- **Zero Open Corrective Traps**: No active error traps logged for this scope. Keep verifying weak nodes via timed drills or oral defense.`
    );
  }

  // 5. Current Affairs & Case Links
  const caAndCaseBullets: string[] = [];
  for (const ca of caEntries.slice(0, 6)) {
    let keyFact = "";
    try {
      const parsedFacts = JSON.parse(ca.key_facts_json) as unknown;
      if (Array.isArray(parsedFacts) && parsedFacts.length > 0) {
        keyFact = cleanSingleLine(String(parsedFacts[0]), 120);
      }
    } catch {
      // ignore
    }
    const detail =
      keyFact || cleanSingleLine(stripMarkdownFormatting(ca.summary_markdown), 160);
    caAndCaseBullets.push(
      `- **${ca.headline} (${ca.publication_name} · ${ca.event_date})**: ${detail}`
    );
  }

  for (const h of sortedHighlights) {
    if (h.color !== "blue" && h.color !== "violet") continue;
    if (caAndCaseBullets.length >= 8) break;
    const topic = h.topic_title || h.subject_title || "Precedent";
    caAndCaseBullets.push(
      `- **Case / Cross-Link (${topic})**: ${cleanSingleLine(h.exact_text, 190)}${h.note ? ` — _${cleanSingleLine(h.note, 90)}_` : ""}`
    );
  }

  if (caAndCaseBullets.length === 0) {
    caAndCaseBullets.push(
      `- **Current Affairs & Case Integration**: Link recent Current Affairs entries or mark Blue case-law highlights to connect dynamic developments to static rules.`
    );
  }

  const scopeLabel = focusNode ? focusNode.title : "Full Exam Track";
  const langBadge =
    audioLanguage === "hindi"
      ? "Hindi (Devanagari)"
      : audioLanguage === "hinglish"
        ? "Hinglish"
        : "English";

  const markdown = [
    `# Rapid Revision Red Sheet — ${sheetTitle}`,
    "",
    `> **Track:** ${track.title} · **Scope:** ${scopeLabel} · **Audio Mode:** ${langBadge} · **Sources:** ${sortedHighlights.length} highlights · ${actions.length} traps · ${caEntries.length} CA items`,
    "",
    "## Definitions & Core Rules",
    ...definitionBullets,
    "",
    "## Exceptions & Traps",
    ...exceptionBullets,
    "",
    "## VIBGYOR High-Yield Highlights",
    ...highlightBullets,
    "",
    "## Active Corrective Traps",
    ...actionBullets,
    "",
    "## Current Affairs & Case Links",
    ...caAndCaseBullets,
  ].join("\n");

  return { markdown, usedHighlightIds, usedActionIds };
}

async function maybeRefineRedSheetWithAi(params: {
  draftMarkdown: string;
  trackTitle: string;
  scopeTitle: string;
}): Promise<string | null> {
  const systemInstruction = [
    `You are an elite competitive exam editor compressing revision notes into a razor-sharp 1-page Rapid Revision Red Sheet for "${params.trackTitle}" (${params.scopeTitle}).`,
    `Preserve ALL 5 exact H2 markdown headings in order:`,
    `1. ## Definitions & Core Rules`,
    `2. ## Exceptions & Traps`,
    `3. ## VIBGYOR High-Yield Highlights`,
    `4. ## Active Corrective Traps`,
    `5. ## Current Affairs & Case Links`,
    `Keep every bullet crisp and high-yield using "**Label**: Concise rule/fact" format so flashcards extract cleanly.`,
    `Do NOT invent facts, statutes, cases, or dates not present in the draft. Keep the total sheet compact (~1 page printable). Return ONLY markdown.`,
  ].join("\n");

  const prompt = `Tighten and polish this Rapid Revision Red Sheet draft while preserving all source facts, VIBGYOR priority tags, corrective traps, and CA/case links:\n\n${params.draftMarkdown}`;

  const geminiKey = (getSetting("gemini_api_key") || "").trim();
  const configuredProvider = (getSetting("ai_provider") || "gemini").trim();

  if (geminiKey && configuredProvider === "gemini") {
    try {
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: { retryOptions: { attempts: 1 } },
      });
      const res = await ai.models.generateContent({
        model: FAST_GEMINI_MODEL,
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: {
          systemInstruction,
          temperature: 0.2,
          maxOutputTokens: 2048,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const text = (res.text || "").trim();
      if (isValidRefinedRedSheet(text)) {
        return text;
      }
    } catch {
      return null;
    }
    return null;
  }

  if (hasConfiguredApiKey()) {
    try {
      const raw = await completeStructuredJson({
        systemInstruction,
        prompt,
        jsonDescription: `{ "markdown": "string" }`,
        temperature: 0.2,
      });
      const parsed = JSON.parse(raw) as { markdown?: unknown };
      if (
        typeof parsed.markdown === "string" &&
        isValidRefinedRedSheet(parsed.markdown.trim())
      ) {
        return parsed.markdown.trim();
      }
    } catch {
      return null;
    }
  }

  return null;
}

function isValidRefinedRedSheet(markdown: string): boolean {
  if (!markdown || markdown.length < 140) return false;
  const required = [
    "Definitions & Core Rules",
    "Exceptions & Traps",
    "VIBGYOR High-Yield Highlights",
    "Active Corrective Traps",
    "Current Affairs & Case Links",
  ];
  const matched = required.filter((h) => markdown.includes(h)).length;
  return matched >= 4;
}

/**
 * Compiles a structured 1-page Rapid Revision Red Sheet from VIBGYOR highlights
 * (prioritizing Red -> Orange -> Yellow -> Green -> Blue -> Indigo -> Violet),
 * open/recently closed corrective actions, linked CA entries, and syllabus nodes.
 * Persists into `red_sheets` and returns `RedSheetDocument` including `.anki_csv`.
 */
export async function compileTrackRedSheet(params: {
  trackId: string;
  syllabusNodeId?: string | null;
  title?: string;
  audioLanguage?: AudioRevisionLanguage;
  useAi?: boolean;
}): Promise<RedSheetDocument> {
  const db = getDb();
  const trackId = (params.trackId || "").trim();
  if (!trackId) {
    throw new RedSheetCompilerError("trackId is required.", 400, "MISSING_TRACK_ID");
  }

  const track = db
    .prepare(
      `SELECT id, title, objective_statement, target_date
       FROM goal_tracks WHERE id = ? LIMIT 1`
    )
    .get(trackId) as RawTrackRow | undefined;
  if (!track) {
    throw new RedSheetCompilerError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }

  const audioLanguage = normalizeAudioLanguage(params.audioLanguage);
  const requestedNodeId = (params.syllabusNodeId || "").trim() || null;

  const allNodes = db
    .prepare(
      `SELECT id, track_id, subject_id, parent_id, title, description, node_kind, weight, maturity_level
       FROM syllabus_nodes WHERE track_id = ? ORDER BY order_index ASC, title ASC`
    )
    .all(trackId) as RawNodeRow[];

  let focusNode: RawNodeRow | null = null;
  if (requestedNodeId) {
    focusNode = allNodes.find((n) => n.id === requestedNodeId) ?? null;
    if (!focusNode) {
      throw new RedSheetCompilerError(
        "Syllabus node not found on this track.",
        404,
        "NODE_NOT_FOUND"
      );
    }
  }

  // Collect all track-linked subjects from track_subjects, exam_sections, and syllabus_nodes
  const trackSubjectRows = db
    .prepare("SELECT subject_id FROM track_subjects WHERE track_id = ?")
    .all(trackId) as Array<{ subject_id: string }>;
  const sectionSubjectRows = db
    .prepare(
      "SELECT DISTINCT subject_id FROM exam_sections WHERE track_id = ? AND subject_id IS NOT NULL"
    )
    .all(trackId) as Array<{ subject_id: string }>;
  const nodeSubjectRows = allNodes
    .map((n) => n.subject_id)
    .filter((id): id is string => Boolean(id));

  const trackSubjectIds = Array.from(
    new Set([
      ...trackSubjectRows.map((r) => r.subject_id),
      ...sectionSubjectRows.map((r) => r.subject_id),
      ...nodeSubjectRows,
    ])
  );

  // Resolve target node scope (node + descendants if node specified, else all track nodes)
  const scopedNodeIds = focusNode
    ? collectDescendantNodeIds(allNodes, focusNode.id)
    : allNodes.map((n) => n.id);

  const nodeLinks =
    scopedNodeIds.length > 0
      ? (db
          .prepare(
            `SELECT link_type, target_id
             FROM syllabus_node_links
             WHERE syllabus_node_id IN (${makePlaceholders(scopedNodeIds.length)})`
          )
          .all(...scopedNodeIds) as Array<{ link_type: string; target_id: string }>)
      : [];

  const directLinkedChunkIds = Array.from(
    new Set(
      nodeLinks
        .filter((l) => l.link_type === "chunk" || l.link_type === "video_segment")
        .map((l) => l.target_id)
    )
  );
  const linkedMaterialIds = Array.from(
    new Set(
      nodeLinks
        .filter((l) => l.link_type === "material")
        .map((l) => l.target_id)
    )
  );
  const linkedCaIds = Array.from(
    new Set(
      nodeLinks
        .filter((l) => l.link_type === "ca_entry")
        .map((l) => l.target_id)
    )
  );

  const materialChunkIds =
    linkedMaterialIds.length > 0
      ? (db
          .prepare(
            `SELECT id FROM chunks
             WHERE material_id IN (${makePlaceholders(linkedMaterialIds.length)})
                OR source_id IN (${makePlaceholders(linkedMaterialIds.length)})`
          )
          .all(...linkedMaterialIds, ...linkedMaterialIds) as Array<{ id: string }>).map(
          (r) => r.id
        )
      : [];

  const linkedChunkIds = Array.from(
    new Set([...directLinkedChunkIds, ...materialChunkIds])
  );

  const focusNodeSubjectIds = focusNode
    ? Array.from(
        new Set(
          scopedNodeIds
            .map((nid) => allNodes.find((n) => n.id === nid)?.subject_id)
            .filter((sid): sid is string => Boolean(sid))
        )
      )
    : trackSubjectIds;

  // Query highlights prioritized by chunk links, then subject scope
  const highlightMap = new Map<string, RawHighlightJoinedRow>();
  const selectHighlightSql = `
    SELECT h.*, c.topic_title, c.chapter_title, c.source_page_ref, s.title AS subject_title
    FROM highlights h
    LEFT JOIN chunks c ON c.id = h.chunk_id
    LEFT JOIN subjects s ON s.id = h.subject_id
  `;

  if (linkedChunkIds.length > 0) {
    const chunkHls = db
      .prepare(
        `${selectHighlightSql}
         WHERE h.chunk_id IN (${makePlaceholders(linkedChunkIds.length)})`
      )
      .all(...linkedChunkIds) as RawHighlightJoinedRow[];
    for (const hl of chunkHls) highlightMap.set(hl.id, hl);
  }

  const subjectFilterIds =
    focusNode && focusNodeSubjectIds.length > 0
      ? focusNodeSubjectIds
      : !focusNode || highlightMap.size === 0
        ? trackSubjectIds
        : [];

  if (subjectFilterIds.length > 0) {
    const subjHls = db
      .prepare(
        `${selectHighlightSql}
         WHERE h.subject_id IN (${makePlaceholders(subjectFilterIds.length)})`
      )
      .all(...subjectFilterIds) as RawHighlightJoinedRow[];
    for (const hl of subjHls) {
      if (!highlightMap.has(hl.id)) {
        highlightMap.set(hl.id, hl);
      }
    }
  }

  // Also pull highlights from chunks linked to the node if highlightMap is still empty in track scope
  const highlights = Array.from(highlightMap.values());

  // Pull open and recently closed corrective actions
  const allTrackActions = db
    .prepare(
      `SELECT ca.*, sn.title AS node_title
       FROM corrective_actions ca
       LEFT JOIN syllabus_nodes sn ON sn.id = ca.syllabus_node_id
       WHERE ca.track_id = ?
       ORDER BY
         CASE ca.status
           WHEN 'open' THEN 0
           WHEN 'in_progress' THEN 1
           WHEN 'awaiting_verification' THEN 2
           ELSE 3
         END ASC,
         ca.created_at DESC`
    )
    .all(trackId) as RawCorrectiveActionRow[];

  const scopedActions = focusNode
    ? allTrackActions.filter(
        (a) =>
          (a.syllabus_node_id && scopedNodeIds.includes(a.syllabus_node_id)) ||
          a.syllabus_node_id === null
      )
    : allTrackActions;

  // Pull linked CA entries + high-relevance CA entries on track subjects
  const caMap = new Map<string, RawCaEntryRow>();
  if (linkedCaIds.length > 0) {
    const linkedCas = db
      .prepare(
        `SELECT id, subject_id, chunk_id, event_date, publication_name, headline, theme, summary_markdown, key_facts_json, relevance, status
         FROM ca_entries
         WHERE id IN (${makePlaceholders(linkedCaIds.length)})
         ORDER BY event_date DESC`
      )
      .all(...linkedCaIds) as RawCaEntryRow[];
    for (const ca of linkedCas) caMap.set(ca.id, ca);
  }
  const caSubjectScope =
    focusNode && focusNodeSubjectIds.length > 0
      ? focusNodeSubjectIds
      : trackSubjectIds;
  if (caSubjectScope.length > 0) {
    const subjCas = db
      .prepare(
        `SELECT id, subject_id, chunk_id, event_date, publication_name, headline, theme, summary_markdown, key_facts_json, relevance, status
         FROM ca_entries
         WHERE subject_id IN (${makePlaceholders(caSubjectScope.length)})
         ORDER BY CASE relevance WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END ASC, event_date DESC
         LIMIT 10`
      )
      .all(...caSubjectScope) as RawCaEntryRow[];
    for (const ca of subjCas) {
      if (!caMap.has(ca.id)) caMap.set(ca.id, ca);
    }
  }
  const caEntries = Array.from(caMap.values());

  // Pull chunk summaries for definition fallback
  let chunks: RawChunkSummaryRow[] = [];
  if (linkedChunkIds.length > 0) {
    chunks = db
      .prepare(
        `SELECT id, subject_id, chapter_title, topic_title, content_markdown, cleaned_text, source_page_ref
         FROM chunks
         WHERE id IN (${makePlaceholders(linkedChunkIds.length)})
         ORDER BY order_index ASC
         LIMIT 8`
      )
      .all(...linkedChunkIds) as RawChunkSummaryRow[];
  } else if (caSubjectScope.length > 0) {
    chunks = db
      .prepare(
        `SELECT id, subject_id, chapter_title, topic_title, content_markdown, cleaned_text, source_page_ref
         FROM chunks
         WHERE subject_id IN (${makePlaceholders(caSubjectScope.length)})
         ORDER BY order_index ASC
         LIMIT 6`
      )
      .all(...caSubjectScope) as RawChunkSummaryRow[];
  }

  const defaultTitle = focusNode
    ? `${focusNode.title} — Red Sheet`
    : `${track.title} — Rapid Revision Red Sheet`;
  const sheetTitle = (params.title || "").trim() || defaultTitle;

  const deterministic = buildDeterministicRedSheetMarkdown({
    track,
    focusNode,
    sheetTitle,
    audioLanguage,
    highlights,
    actions: scopedActions,
    caEntries,
    chunks,
    allNodes,
  });

  let finalMarkdown = deterministic.markdown;
  if (params.useAi !== false && hasConfiguredApiKey()) {
    const aiMarkdown = await maybeRefineRedSheetWithAi({
      draftMarkdown: deterministic.markdown,
      trackTitle: track.title,
      scopeTitle: focusNode?.title || "Full Track",
    });
    if (aiMarkdown) {
      finalMarkdown = aiMarkdown;
    }
  }

  const ts = nowIso();
  const existingRow = focusNode
    ? (db
        .prepare(
          `SELECT * FROM red_sheets
           WHERE track_id = ? AND syllabus_node_id = ?
           ORDER BY updated_at DESC LIMIT 1`
        )
        .get(trackId, focusNode.id) as RawRedSheetRow | undefined)
    : (db
        .prepare(
          `SELECT * FROM red_sheets
           WHERE track_id = ? AND syllabus_node_id IS NULL
             AND (title = ? OR ? = '')
           ORDER BY updated_at DESC LIMIT 1`
        )
        .get(trackId, sheetTitle, (params.title || "").trim()) as
        | RawRedSheetRow
        | undefined);

  let targetId: string;
  if (existingRow) {
    targetId = existingRow.id;
    db.prepare(
      `UPDATE red_sheets
       SET title = ?,
           markdown_content = ?,
           audio_language = ?,
           source_highlight_ids_json = ?,
           source_action_ids_json = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      sheetTitle,
      finalMarkdown,
      audioLanguage,
      JSON.stringify(deterministic.usedHighlightIds),
      JSON.stringify(deterministic.usedActionIds),
      ts,
      targetId
    );
  } else {
    targetId = newId();
    db.prepare(
      `INSERT INTO red_sheets (
        id, track_id, syllabus_node_id, title, markdown_content,
        audio_summary_script, audio_language,
        source_highlight_ids_json, source_action_ids_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
    ).run(
      targetId,
      trackId,
      focusNode ? focusNode.id : null,
      sheetTitle,
      finalMarkdown,
      audioLanguage,
      JSON.stringify(deterministic.usedHighlightIds),
      JSON.stringify(deterministic.usedActionIds),
      ts
    );
  }

  const saved = getRedSheetById(targetId, db);
  if (!saved) {
    throw new RedSheetCompilerError(
      "Failed to retrieve compiled Red Sheet.",
      500,
      "PERSISTENCE_ERROR"
    );
  }
  return saved;
}
