import type Database from "better-sqlite3";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { getDb, getSetting, newId, nowIso } from "@/lib/db";
import type { VibgyorColor } from "@/types/study-studio-v4";
import {
  ERROR_BUCKET_META,
  type AudioRevisionLanguage,
  type AudioRevisionScript,
  type ErrorBucket,
} from "@/types/study-studio-v6-7";

const FAST_GEMINI_MODEL = "gemini-4-hydrogen";

const VIBGYOR_PRIORITY_RANK: Record<VibgyorColor, number> = {
  red: 0,
  orange: 1,
  yellow: 2,
  green: 3,
  blue: 4,
  indigo: 5,
  violet: 6,
};

export class AudioRevisionError extends Error {
  status: number;
  code: string;

  constructor(
    message: string,
    status = 400,
    code = "AUDIO_REVISION_ERROR"
  ) {
    super(message);
    this.name = "AudioRevisionError";
    this.status = status;
    this.code = code;
  }
}

interface RawTrackRow {
  id: string;
  title: string;
  objective_statement: string;
}

interface RawNodeRow {
  id: string;
  parent_id: string | null;
  subject_id: string | null;
  title: string;
  description: string | null;
  weight: number;
  maturity_level: number;
  order_index: number;
}

interface RawSheetRow {
  id: string;
  track_id: string;
  syllabus_node_id: string | null;
  title: string;
  markdown_content: string;
  audio_language: string;
}

interface RawHighlightRow {
  id: string;
  color: VibgyorColor;
  exact_text: string;
  note: string | null;
  topic_title: string | null;
}

interface RawActionRow {
  id: string;
  syllabus_node_id: string | null;
  error_bucket: ErrorBucket;
  root_cause_note: string;
  node_title: string | null;
}

function normalizeLanguage(
  raw?: string | null,
  fallback: AudioRevisionLanguage = "hinglish"
): AudioRevisionLanguage {
  if (raw === undefined || raw === null || raw.trim() === "") {
    return fallback;
  }
  const val = raw.trim().toLowerCase();
  if (val === "english") return "english";
  if (val === "hindi" || val === "hindi_devanagari") return "hindi";
  if (val === "hinglish") return "hinglish";
  throw new AudioRevisionError(
    `Unsupported language "${raw}". Expected english, hindi, or hinglish.`,
    400,
    "INVALID_LANGUAGE"
  );
}

function clampMinutes(raw?: number): number {
  if (raw === undefined || raw === null || !Number.isFinite(Number(raw))) {
    return 4;
  }
  return Math.min(15, Math.max(1, Math.round(Number(raw) * 10) / 10));
}

function makePlaceholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function cleanForSpeech(text: string | null | undefined, maxLen = 200): string {
  const cleaned = (text || "")
    .replace(/[#*_`>]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractSheetBulletsForSpeech(markdown: string, limit = 6): string[] {
  const lines = (markdown || "").replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const bullet = line.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
    if (!bullet) continue;
    const cleaned = cleanForSpeech(bullet[1], 180);
    if (cleaned.length >= 16) {
      out.push(cleaned);
    }
    if (out.length >= limit) break;
  }
  return out;
}

function estimateSpeakingMinutes(scriptText: string, maxMinutes: number): number {
  const words = scriptText.trim().split(/\s+/).filter(Boolean).length;
  const rawMinutes = Math.max(1, words / 135);
  const rounded = Math.round(rawMinutes * 10) / 10;
  return Math.min(maxMinutes, Math.max(1, rounded));
}

function buildEnglishScript(ctx: {
  trackTitle: string;
  focusNodes: RawNodeRow[];
  highlights: RawHighlightRow[];
  actions: RawActionRow[];
  sheetBullets: string[];
  sheetTitle: string | null;
}): string {
  const { trackTitle, focusNodes, highlights, actions, sheetBullets, sheetTitle } =
    ctx;
  const sections: string[] = [];

  sections.push(
    `Welcome to your Rapid Active-Recall Audio Revision for ${trackTitle}. Over the next few minutes, we are going to lock in your highest-weight weak and untested topics so they hold steady under exam pressure.`
  );

  if (focusNodes.length > 0) {
    const nodeIntro = focusNodes
      .map(
        (n, idx) =>
          `Topic ${idx + 1}: ${n.title}, currently at Maturity Level ${n.maturity_level} with weight ${Math.round(n.weight)}. ${n.description ? cleanForSpeech(n.description, 170) : "Focus on the core rule, boundary conditions, and one concrete application."}`
      )
      .join(" ");
    sections.push(
      `Let us begin with your priority focus nodes. ${nodeIntro}`
    );
  } else {
    sections.push(
      `All mapped syllabus nodes are currently above Level 2, so let us sharpen your core rules, exceptions, and recent highlights for rapid exam recall.`
    );
  }

  if (highlights.length > 0) {
    const hlLines = highlights.slice(0, 6).map((hl) => {
      const tag =
        hl.color === "red"
          ? "Critical trap and exception"
          : hl.color === "orange"
            ? "Core definition or rule"
            : hl.color === "blue"
              ? "Key case law or precedent"
              : "High-yield point";
      const topicPart = hl.topic_title ? ` from ${hl.topic_title}` : "";
      const notePart = hl.note ? ` Remember this cue: ${cleanForSpeech(hl.note, 110)}.` : "";
      return `${tag}${topicPart}: ${cleanForSpeech(hl.exact_text, 190)}.${notePart}`;
    });
    sections.push(
      `Now listen closely to your priority VIBGYOR highlights, starting with red traps and orange rules. ${hlLines.join(" ")}`
    );
  }

  if (actions.length > 0) {
    const trapLines = actions.slice(0, 4).map((act) => {
      const bucket = ERROR_BUCKET_META[act.error_bucket]?.label || act.error_bucket;
      const scope = act.node_title ? `on ${act.node_title}` : "in recent practice";
      return `Watch out for the ${bucket} trap ${scope}: ${cleanForSpeech(act.root_cause_note, 160)}.`;
    });
    sections.push(
      `Before moving on, let us clear your active corrective traps so the same mistake never repeats. ${trapLines.join(" ")}`
    );
  }

  if (sheetBullets.length > 0) {
    sections.push(
      `Drawing from your Red Sheet${sheetTitle ? ` titled ${sheetTitle}` : ""}, lock in these essential checkpoints: ${sheetBullets.slice(0, 4).join(" ")}`
    );
  }

  const recallPromptNodes =
    focusNodes.length > 0
      ? focusNodes.slice(0, 3).map((n) => n.title).join(", ")
      : trackTitle;
  sections.push(
    `Quick active-recall check. Pause for three seconds and state aloud the primary rule and main exception for ${recallPromptNodes}. Keep your definitions crisp, check for negation traps like "not" or "only", and verify your recall with a timed drill or 2-minute oral defense. You are ready—stay sharp and keep moving forward.`
  );

  return sections.join("\n\n");
}

function buildHindiScript(ctx: {
  trackTitle: string;
  focusNodes: RawNodeRow[];
  highlights: RawHighlightRow[];
  actions: RawActionRow[];
  sheetBullets: string[];
  sheetTitle: string | null;
}): string {
  const { trackTitle, focusNodes, highlights, actions, sheetBullets, sheetTitle } =
    ctx;
  const sections: string[] = [];

  sections.push(
    `नमस्ते! ${trackTitle} के त्वरित ऑडियो रिविज़न सत्र में आपका स्वागत है। अगले कुछ मिनटों में हम आपके सबसे महत्वपूर्ण और कमजोर टॉपिक्स को सक्रिय स्मरण (Active Recall) के माध्यम से मजबूत करेंगे ताकि परीक्षा के दबाव में कोई भी नियम या अपवाद न छूटे।`
  );

  if (focusNodes.length > 0) {
    const nodeIntro = focusNodes
      .map(
        (n, idx) =>
          `विषय ${idx + 1}: ${n.title} — वर्तमान परिपक्वता स्तर M${n.maturity_level} और भारांक ${Math.round(n.weight)}। ${n.description ? `मुख्य दायरा: ${cleanForSpeech(n.description, 160)}।` : "इसके मूल सिद्धांत, लागू होने की शर्तें और एक ठोस उदाहरण याद करें।"}`
      )
      .join(" ");
    sections.push(
      `सबसे पहले प्राथमिकता वाले कमजोर टॉपिक्स पर ध्यान दें। ${nodeIntro}`
    );
  } else {
    sections.push(
      `सभी सिलेबस टॉपिक्स का आधार तैयार है, इसलिए अब हम मुख्य नियमों, अपवादों और प्रमुख हाइलाइट्स का त्वरित दोहराव करेंगे।`
    );
  }

  if (highlights.length > 0) {
    const hlLines = highlights.slice(0, 6).map((hl) => {
      const roleHi =
        hl.color === "red"
          ? "महत्वपूर्ण अपवाद और ट्रैप"
          : hl.color === "orange"
            ? "मूल परिभाषा और नियम"
            : hl.color === "blue"
              ? "प्रमुख न्यायिक निर्णय या संदर्भ"
              : "उच्च-उपयोगी बिंदु";
      const topicPart = hl.topic_title ? ` (${hl.topic_title})` : "";
      const notePart = hl.note ? ` विशेष संकेत: ${cleanForSpeech(hl.note, 110)}।` : "";
      return `${roleHi}${topicPart}: ${cleanForSpeech(hl.exact_text, 190)}।${notePart}`;
    });
    sections.push(
      `अब अपने प्राथमिकता वाले हाइलाइट्स को ध्यान से सुनें। ${hlLines.join(" ")}`
    );
  }

  if (actions.length > 0) {
    const trapLines = actions.slice(0, 4).map((act) => {
      const scope = act.node_title ? `${act.node_title} में` : "पिछले अभ्यास में";
      return `${scope} सावधानी रखें: ${cleanForSpeech(act.root_cause_note, 160)}।`;
    });
    sections.push(
      `अब उन सक्रिय त्रुटि-संकेतों (Corrective Traps) को दोहराते हैं जिनसे परीक्षा में अंक कट सकते हैं। ${trapLines.join(" ")}`
    );
  }

  if (sheetBullets.length > 0) {
    sections.push(
      `आपकी रेड शीट${sheetTitle ? ` (${sheetTitle})` : ""} से प्रमुख बिंदु: ${sheetBullets.slice(0, 4).join(" ")}`
    );
  }

  const recallNames =
    focusNodes.length > 0
      ? focusNodes.slice(0, 3).map((n) => n.title).join(", ")
      : trackTitle;
  sections.push(
    `सक्रिय स्मरण अभ्यास: तीन सेकंड रुकें और बिना नोट्स देखे ${recallNames} का मुख्य नियम तथा उसका सबसे बड़ा अपवाद अपने शब्दों में दोहराएँ। प्रश्न पढ़ते समय "नहीं", "केवल" और "सिवाय" जैसे शब्दों पर विशेष ध्यान दें। अभ्यास जारी रखें, आप बिल्कुल सही दिशा में हैं।`
  );

  return sections.join("\n\n");
}

function buildHinglishScript(ctx: {
  trackTitle: string;
  focusNodes: RawNodeRow[];
  highlights: RawHighlightRow[];
  actions: RawActionRow[];
  sheetBullets: string[];
  sheetTitle: string | null;
}): string {
  const { trackTitle, focusNodes, highlights, actions, sheetBullets, sheetTitle } =
    ctx;
  const sections: string[] = [];

  sections.push(
    `Namaste! Chaliye shuru karte hain ${trackTitle} ka Rapid Active-Recall Audio Revision. Agle kuch minutes mein hum aapke high-weight weak topics, red-alert traps, aur crisp rules ko revise karenge taaki exam hall mein recall bilkul sharp rahe.`
  );

  if (focusNodes.length > 0) {
    const nodeIntro = focusNodes
      .map(
        (n, idx) =>
          `Focus Topic ${idx + 1}: ${n.title}, abhi Maturity Level M${n.maturity_level} par hai aur iska exam weight ${Math.round(n.weight)} hai. ${n.description ? `Core scope: ${cleanForSpeech(n.description, 165)}.` : "Iska basic principle, conditions aur ek clear example dimaag mein lock kijiye."}`
      )
      .join(" ");
    sections.push(
      `Sabse pehle un weak ya untested nodes par focus karte hain jo sabse zyada marks unlock karenge. ${nodeIntro}`
    );
  } else {
    sections.push(
      `Aapke syllabus nodes achhe level par hain, toh chaliye core definitions, exceptions aur recent highlights ka fast-track revision karte hain.`
    );
  }

  if (highlights.length > 0) {
    const hlLines = highlights.slice(0, 6).map((hl) => {
      const roleLabel =
        hl.color === "red"
          ? "Red-Alert Exception aur Trap"
          : hl.color === "orange"
            ? "Orange Core Definition aur Rule"
            : hl.color === "blue"
              ? "Blue Case Law aur Precedent"
              : "High-Yield Highlight";
      const topicPart = hl.topic_title ? ` (${hl.topic_title})` : "";
      const notePart = hl.note ? ` Yaad rakhne wala cue: ${cleanForSpeech(hl.note, 110)}.` : "";
      return `${roleLabel}${topicPart}: ${cleanForSpeech(hl.exact_text, 190)}.${notePart}`;
    });
    sections.push(
      `Ab dhyan se suniye aapke prioritized VIBGYOR highlights — pehle red traps, phir orange rules. ${hlLines.join(" ")}`
    );
  }

  if (actions.length > 0) {
    const trapLines = actions.slice(0, 4).map((act) => {
      const scope = act.node_title ? `${act.node_title} mein` : "recent mock mein";
      return `${scope} yeh mistake trap avoid karni hai: ${cleanForSpeech(act.root_cause_note, 160)}.`;
    });
    sections.push(
      `Ab check karte hain aapke active corrective traps jahan marks slip hone ka risk rehta hai. ${trapLines.join(" ")}`
    );
  }

  if (sheetBullets.length > 0) {
    sections.push(
      `Aapki Red Sheet${sheetTitle ? ` (${sheetTitle})` : ""} ke rapid checkpoints: ${sheetBullets.slice(0, 4).join(" ")}`
    );
  }

  const recallTarget =
    focusNodes.length > 0
      ? focusNodes.slice(0, 3).map((n) => n.title).join(", ")
      : trackTitle;
  sections.push(
    `Chaliye ek 3-second active recall check karte hain. Pause lijiye aur bina notes dekhe ${recallTarget} ka main rule aur uska key exception khud ko explain kijiye. Question stem mein "NOT", "ONLY", aur "EXCEPT" jaise trap words zaroor spot kijiye. Ab ek quick drill ya 2-minute voice defense dekar is topic ko M3 ya M4 par lock kar dijiye!`
  );

  return sections.join("\n\n");
}

async function maybeRefineAudioScriptWithAi(params: {
  draftScript: string;
  language: AudioRevisionLanguage;
  trackTitle: string;
  maxMinutes: number;
}): Promise<string | null> {
  const targetWords = Math.round(params.maxMinutes * 135);
  const langInstruction =
    params.language === "hindi"
      ? "Write strictly in natural spoken Hindi using Devanagari script (हिंदी), keeping technical/statutory exam terms clear and natural."
      : params.language === "hinglish"
        ? "Write in conversational Hinglish (natural Romanized Hindi mixed with exact English exam terms, just like a top Indian exam mentor speaking)."
        : "Write in crisp, engaging spoken English suited for competitive exam audio coaching.";

  const systemInstruction = [
    `You are an expert exam audio coach preparing a ${params.maxMinutes}-minute spoken revision script (~${targetWords} words) for "${params.trackTitle}".`,
    langInstruction,
    `Rules:`,
    `- Return clean spoken paragraphs ONLY — NO markdown headings (#), NO asterisks (**), NO bullet characters (-), NO code blocks.`,
    `- Keep every legal section, definition, exception, and corrective trap accurate to the draft without inventing external facts.`,
    `- Include brief natural active-recall pause cues.`,
  ].join("\n");

  const prompt = `Polish this audio revision script into smooth spoken narration:\n\n${params.draftScript}`;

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
          temperature: 0.35,
          maxOutputTokens: 2048,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const text = (res.text || "").trim();
      if (isValidRefinedScript(text, params.language)) {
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
        jsonDescription: `{ "scriptText": "string" }`,
        temperature: 0.35,
      });
      const parsed = JSON.parse(raw) as { scriptText?: unknown };
      if (
        typeof parsed.scriptText === "string" &&
        isValidRefinedScript(parsed.scriptText.trim(), params.language)
      ) {
        return parsed.scriptText.trim();
      }
    } catch {
      return null;
    }
  }

  return null;
}

function isValidRefinedScript(
  text: string,
  language: AudioRevisionLanguage
): boolean {
  if (!text || text.length < 140) return false;
  if (language === "hindi" && !/[\u0900-\u097F]/.test(text)) {
    return false;
  }
  return true;
}

/**
 * Builds a 3–5 minute spoken audio revision script targeting weak/untested
 * leaf `syllabus_nodes` (`maturity_level <= 2`, ranked by weight), plus
 * selected/latest Red Sheet content and prioritized VIBGYOR highlights.
 * Persists `audio_summary_script` and `audio_language` on `red_sheets` when a sheet is used.
 */
export async function generateWeakNodeAudioRevision(
  params: {
    trackId: string;
    redSheetId?: string | null;
    language?: AudioRevisionLanguage;
    maxMinutes?: number;
    useAi?: boolean;
  },
  dbOverride?: Database.Database
): Promise<AudioRevisionScript> {
  const db = dbOverride ?? getDb();
  const trackId = (params.trackId || "").trim();
  if (!trackId) {
    throw new AudioRevisionError("trackId is required.", 400, "MISSING_TRACK_ID");
  }

  const track = db
    .prepare(
      "SELECT id, title, objective_statement FROM goal_tracks WHERE id = ? LIMIT 1"
    )
    .get(trackId) as RawTrackRow | undefined;
  if (!track) {
    throw new AudioRevisionError("Goal track not found.", 404, "TRACK_NOT_FOUND");
  }

  const requestedSheetId = (params.redSheetId || "").trim() || null;
  let targetSheet: RawSheetRow | undefined;
  if (requestedSheetId) {
    targetSheet = db
      .prepare(
        `SELECT id, track_id, syllabus_node_id, title, markdown_content, audio_language
         FROM red_sheets WHERE id = ? AND track_id = ? LIMIT 1`
      )
      .get(requestedSheetId, trackId) as RawSheetRow | undefined;
    if (!targetSheet) {
      throw new AudioRevisionError(
        "Red Sheet not found on this track.",
        404,
        "RED_SHEET_NOT_FOUND"
      );
    }
  } else {
    targetSheet = db
      .prepare(
        `SELECT id, track_id, syllabus_node_id, title, markdown_content, audio_language
         FROM red_sheets WHERE track_id = ? ORDER BY updated_at DESC LIMIT 1`
      )
      .get(trackId) as RawSheetRow | undefined;
  }

  const fallbackLang: AudioRevisionLanguage =
    targetSheet?.audio_language === "english" ||
    targetSheet?.audio_language === "hindi" ||
    targetSheet?.audio_language === "hinglish"
      ? targetSheet.audio_language
      : "hinglish";
  const language = normalizeLanguage(params.language, fallbackLang);
  const maxMinutes = clampMinutes(params.maxMinutes);

  const allNodes = db
    .prepare(
      `SELECT id, parent_id, subject_id, title, description, weight, maturity_level, order_index
       FROM syllabus_nodes
       WHERE track_id = ?
       ORDER BY weight DESC, maturity_level ASC, order_index ASC`
    )
    .all(trackId) as RawNodeRow[];

  const parentIds = new Set(
    allNodes.map((n) => n.parent_id).filter((id): id is string => Boolean(id))
  );
  const leafNodes = allNodes.filter((n) => !parentIds.has(n.id));

  let candidateWeakNodes = leafNodes.filter((n) => n.maturity_level <= 2);
  if (candidateWeakNodes.length === 0) {
    candidateWeakNodes = allNodes.filter((n) => n.maturity_level <= 2);
  }
  if (candidateWeakNodes.length === 0) {
    candidateWeakNodes = [...leafNodes].sort((a, b) => {
      if (a.maturity_level !== b.maturity_level) {
        return a.maturity_level - b.maturity_level;
      }
      return b.weight - a.weight;
    });
  } else {
    // Rank weakest/untested leaf nodes by weight DESC, then lowest maturity ASC
    candidateWeakNodes = [...candidateWeakNodes].sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      if (a.maturity_level !== b.maturity_level) {
        return a.maturity_level - b.maturity_level;
      }
      return a.order_index - b.order_index;
    });
  }

  const maxFocusCount = Math.min(5, Math.max(3, Math.round(maxMinutes)));
  const focusNodes = candidateWeakNodes.slice(0, maxFocusCount);
  const focusNodeIds = focusNodes.map((n) => n.id);
  const focusNodeTitles = focusNodes.map((n) => n.title);

  // Gather subject & chunk scope for highlights
  const trackSubjectRows = db
    .prepare("SELECT subject_id FROM track_subjects WHERE track_id = ?")
    .all(trackId) as Array<{ subject_id: string }>;
  const sectionSubjectRows = db
    .prepare(
      "SELECT DISTINCT subject_id FROM exam_sections WHERE track_id = ? AND subject_id IS NOT NULL"
    )
    .all(trackId) as Array<{ subject_id: string }>;

  const subjectIds = Array.from(
    new Set([
      ...focusNodes
        .map((n) => n.subject_id)
        .filter((id): id is string => Boolean(id)),
      ...trackSubjectRows.map((r) => r.subject_id),
      ...sectionSubjectRows.map((r) => r.subject_id),
    ])
  );

  const linkedChunkIds =
    focusNodeIds.length > 0
      ? (db
          .prepare(
            `SELECT target_id FROM syllabus_node_links
             WHERE syllabus_node_id IN (${makePlaceholders(focusNodeIds.length)})
               AND link_type IN ('chunk', 'video_segment')`
          )
          .all(...focusNodeIds) as Array<{ target_id: string }>).map(
          (r) => r.target_id
        )
      : [];

  const highlightMap = new Map<string, RawHighlightRow>();
  if (linkedChunkIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT h.id, h.color, h.exact_text, h.note, c.topic_title
         FROM highlights h
         LEFT JOIN chunks c ON c.id = h.chunk_id
         WHERE h.chunk_id IN (${makePlaceholders(linkedChunkIds.length)})`
      )
      .all(...linkedChunkIds) as RawHighlightRow[];
    for (const r of rows) highlightMap.set(r.id, r);
  }
  if (subjectIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT h.id, h.color, h.exact_text, h.note, c.topic_title
         FROM highlights h
         LEFT JOIN chunks c ON c.id = h.chunk_id
         WHERE h.subject_id IN (${makePlaceholders(subjectIds.length)})`
      )
      .all(...subjectIds) as RawHighlightRow[];
    for (const r of rows) {
      if (!highlightMap.has(r.id)) highlightMap.set(r.id, r);
    }
  }

  const highlights = Array.from(highlightMap.values()).sort(
    (a, b) =>
      (VIBGYOR_PRIORITY_RANK[a.color] ?? 99) -
      (VIBGYOR_PRIORITY_RANK[b.color] ?? 99)
  );

  const actions = db
    .prepare(
      `SELECT ca.id, ca.syllabus_node_id, ca.error_bucket, ca.root_cause_note, sn.title AS node_title
       FROM corrective_actions ca
       LEFT JOIN syllabus_nodes sn ON sn.id = ca.syllabus_node_id
       WHERE ca.track_id = ? AND ca.status != 'verified_closed'
       ORDER BY ca.created_at DESC
       LIMIT 6`
    )
    .all(trackId) as RawActionRow[];

  const prioritizedActions =
    focusNodeIds.length > 0
      ? [
          ...actions.filter(
            (a) => a.syllabus_node_id && focusNodeIds.includes(a.syllabus_node_id)
          ),
          ...actions.filter(
            (a) => !a.syllabus_node_id || !focusNodeIds.includes(a.syllabus_node_id)
          ),
        ]
      : actions;

  const sheetBullets = targetSheet
    ? extractSheetBulletsForSpeech(targetSheet.markdown_content, 6)
    : [];

  const templateContext = {
    trackTitle: track.title,
    focusNodes,
    highlights,
    actions: prioritizedActions,
    sheetBullets,
    sheetTitle: targetSheet?.title ?? null,
  };

  let scriptText =
    language === "hindi"
      ? buildHindiScript(templateContext)
      : language === "hinglish"
        ? buildHinglishScript(templateContext)
        : buildEnglishScript(templateContext);

  let mode: AudioRevisionScript["mode"] = "deterministic";

  if (params.useAi !== false && hasConfiguredApiKey()) {
    const refined = await maybeRefineAudioScriptWithAi({
      draftScript: scriptText,
      language,
      trackTitle: track.title,
      maxMinutes,
    });
    if (refined) {
      scriptText = refined;
      mode = "ai_enriched";
    }
  }

  const ts = nowIso();
  if (targetSheet) {
    db.prepare(
      `UPDATE red_sheets
       SET audio_summary_script = ?, audio_language = ?, updated_at = ?
       WHERE id = ? AND track_id = ?`
    ).run(scriptText, language, ts, targetSheet.id, trackId);
  }

  const langTitle =
    language === "hindi"
      ? "Hindi Audio Revision"
      : language === "hinglish"
        ? "Hinglish Audio Revision"
        : "English Audio Revision";

  return {
    id: newId(),
    trackId,
    redSheetId: targetSheet?.id ?? null,
    title: `${track.title} — ${langTitle}`,
    language,
    scriptText,
    estimatedDurationMinutes: estimateSpeakingMinutes(scriptText, maxMinutes),
    focusNodeIds,
    focusNodeTitles,
    highlightsIncluded: highlights.length,
    audioUrl: null,
    generatedAt: ts,
    mode,
  };
}
