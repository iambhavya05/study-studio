/**
 * Deterministic Kruti Dev 010 / 011 & DevLys -> Unicode Devanagari converter.
 * Also exports shared longest-match substitution and Devanagari matra/reph reordering
 * utilities used by the other legacy Devanagari font converters.
 */

export const SHORT_I_SENTINEL = "\uE001";
export const REPH_SENTINEL = "\uE002";

export type GlyphMappingEntry = readonly [legacy: string, unicode: string];

export interface CompiledGlyphTable {
  entries: GlyphMappingEntry[];
  maxLen: number;
  byFirstChar: Map<string, GlyphMappingEntry[]>;
}

/**
 * Compile a glyph mapping table sorted by descending legacy key length and indexed
 * by first character for O(1) prefix lookup during linear scanning.
 */
export function compileGlyphTable(
  rawEntries: ReadonlyArray<GlyphMappingEntry>
): CompiledGlyphTable {
  const deduped = new Map<string, string>();
  for (const [legacy, unicode] of rawEntries) {
    if (legacy && !deduped.has(legacy)) {
      deduped.set(legacy, unicode);
    }
  }

  const entries: GlyphMappingEntry[] = Array.from(deduped.entries()).sort(
    (a, b) => b[0].length - a[0].length
  );

  let maxLen = 1;
  const byFirstChar = new Map<string, GlyphMappingEntry[]>();
  for (const entry of entries) {
    const key = entry[0];
    if (key.length > maxLen) {
      maxLen = key.length;
    }
    const first = key[0];
    let bucket = byFirstChar.get(first);
    if (!bucket) {
      bucket = [];
      byFirstChar.set(first, bucket);
    }
    bucket.push(entry);
  }

  return { entries, maxLen, byFirstChar };
}

/**
 * Apply a compiled longest-match-first glyph mapping table without touching
 * already-valid Unicode Devanagari characters (\u0900-\u097F).
 */
export function applyGlyphTable(
  input: string,
  table: CompiledGlyphTable
): string {
  if (!input) return "";

  let out = "";
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    const code = ch.charCodeAt(0);

    // Preserve valid Unicode Devanagari code points untouched
    if (code >= 0x0900 && code <= 0x097f) {
      out += ch;
      i += 1;
      continue;
    }

    const candidates = table.byFirstChar.get(ch);
    let matched = false;
    if (candidates) {
      for (let j = 0; j < candidates.length; j++) {
        const [legacy, unicode] = candidates[j];
        if (input.startsWith(legacy, i)) {
          out += unicode;
          i += legacy.length;
          matched = true;
          break;
        }
      }
    }

    if (!matched) {
      out += ch;
      i += 1;
    }
  }

  return out;
}

const CONSONANT_BASE = "[\\u0915-\\u0939\\u0958-\\u095F]\\u093C?";
const CONSONANT_CLUSTER = `(?:${CONSONANT_BASE}(?:\\u094D${CONSONANT_BASE})*)`;
const TRAILING_MATRAS = "[\\u093E-\\u094C\\u0945-\\u0949\\u0955-\\u0957\\u0962-\\u0963]*";
const SHORT_I_RE = new RegExp(`${SHORT_I_SENTINEL}(${CONSONANT_CLUSTER})`, "g");
const REPH_RE = new RegExp(
  `(${CONSONANT_CLUSTER}${TRAILING_MATRAS})${REPH_SENTINEL}`,
  "g"
);

/**
 * Normalize halant+aa completions, composed independent vowels, short-i (ि)
 * placement, and reph (र्) placement into canonical Unicode Devanagari order.
 */
export function reorderDevanagari(mapped: string): string {
  let text = mapped;

  // 1. Half consonant + vertical bar ('ा') forms full consonant
  text = text.replace(/\u094D\u093E/g, "");

  // 2. Vowel & matra compositions produced by multi-key legacy sequences
  text = text
    .replace(/\u0907\uE002/g, "\u0908") // इ + Z -> ई
    .replace(/\u0905\u093E\u0945/g, "\u0911") // अ + ा + ॅ -> ऑ
    .replace(/\u0905\u0949/g, "\u0911") // अ + ॉ -> ऑ
    .replace(/\u0905\u094B/g, "\u0913") // अ + ो -> ओ
    .replace(/\u0905\u094C/g, "\u0914") // अ + ौ -> औ
    .replace(/\u0905\u093E\u0947/g, "\u0913") // अ + ा + े -> ओ
    .replace(/\u0905\u093E\u0948/g, "\u0914") // अ + ा + ै -> औ
    .replace(/\u0905\u093E/g, "\u0906") // अ + ा -> आ
    .replace(/\u0906\u0945/g, "\u0911") // आ + ॅ -> ऑ
    .replace(/\u0906\u0947/g, "\u0913") // आ + े -> ओ
    .replace(/\u0906\u0948/g, "\u0914") // आ + ै -> औ
    .replace(/\u090F\u0947/g, "\u0910") // ए + े -> ऐ
    .replace(/\u090F\u0948/g, "\u0910") // ए + ै -> ऐ
    .replace(/\u093E\u0947/g, "\u094B") // ा + े -> ो
    .replace(/\u093E\u0948/g, "\u094C") // ा + ै -> ौ
    .replace(/\u093E\u0945/g, "\u0949"); // ा + ॅ -> ॉ

  // Ensure nukta precedes vowel signs if typed after a matra
  text = text.replace(
    /([\u0915-\u0939])([\u093E-\u094C\u0945-\u0949\u0962-\u0963]+)\u093C/g,
    "$1\u093C$2"
  );

  // 3. Move visual short-i matra (ि) after the following consonant / conjunct
  text = text.replace(SHORT_I_RE, "$1\u093F");
  text = text.replaceAll(SHORT_I_SENTINEL, "\u093F");

  // 4. Move visual reph (र्) before the preceding consonant cluster + matras
  text = text.replace(REPH_RE, "\u0930\u094D$1");
  text = text.replaceAll(REPH_SENTINEL, "\u0930\u094D");

  return text;
}

const KRUTIDEV_MAPPINGS: GlyphMappingEntry[] = [
  // Multi-character vowels, nukta forms, and common ligatures
  ["vkS", "औ"],
  ["vks", "ओ"],
  ["vkW", "ऑ"],
  ["vk", "आ"],
  ["bZ", "ई"],
  [",s", "ऐ"],
  ["d+", "क़"],
  ["[k+", "ख़"],
  ["[+", "ख़्"],
  ["x+", "ग़"],
  ["X+", "ग़्"],
  ["t+", "ज़"],
  ["T+", "ज़्"],
  ["M+", "ड़"],
  ["<+", "ढ़"],
  ["Q+", "फ़"],
  ["¶+", "फ़्"],
  ["kS", "ौ"],
  ["ks", "ो"],
  ["kW", "ॉ"],

  // Uppercase / shifted ASCII & Remington ligatures
  ["A", "।"],
  ["B", "ठ"],
  ["C", "ब्"],
  ["D", "क्"],
  ["E", "म्"],
  ["F", "थ्"],
  ["G", "ळ"],
  ["H", "भ्"],
  ["I", "प्"],
  ["J", "श्र"],
  ["K", "ज्ञ"],
  ["L", "स्"],
  ["M", "ड"],
  ["N", "छ"],
  ["O", "व्"],
  ["P", "च्"],
  ["Q", "फ"],
  ["R", "त्"],
  ["S", "ै"],
  ["T", "ज्"],
  ["U", "न्"],
  ["V", "ट"],
  ["W", "ॅ"],
  ["X", "ग्"],
  ["Y", "ल्"],
  ["Z", REPH_SENTINEL],

  // Lowercase ASCII
  ["a", "ं"],
  ["b", "इ"],
  ["c", "ब"],
  ["d", "क"],
  ["e", "म"],
  ["f", SHORT_I_SENTINEL],
  ["g", "ह"],
  ["h", "ी"],
  ["i", "प"],
  ["j", "र"],
  ["k", "ा"],
  ["l", "स"],
  ["m", "उ"],
  ["n", "द"],
  ["o", "व"],
  ["p", "च"],
  ["q", "ु"],
  ["r", "त"],
  ["s", "े"],
  ["t", "ज"],
  ["u", "न"],
  ["v", "अ"],
  ["w", "ू"],
  ["x", "ग"],
  ["y", "ल"],
  ["z", "्र"],

  // ASCII punctuation slots in Kruti Dev 010 / 011 / DevLys
  ["~", "्"],
  ["`", "ृ"],
  ["#", "रु"],
  ["%", "ः"],
  ["^", "‘"],
  ["&", "-"],
  ["*", "’"],
  ["(", ";"],
  [")", "द्ध"],
  ["_", "."],
  ["=", "त्र"],
  ["{", "क्ष्"],
  ["}", "द्व"],
  ["[", "ख्"],
  ["]", ","],
  ["\\", "?"],
  ["|", "द्य्"],
  [";", "य"],
  [":", "रू"],
  ["'", "श्"],
  ['"', "ष्"],
  [",", "ए"],
  ["<", "ढ"],
  [".", "ण्"],
  [">", "झ"],
  ["?", "घ्"],
  ["@", "/"],

  // Extended Windows-1252 / Latin-1 slots used by Kruti Dev 010/011 & DevLys
  ["¡", "ँ"],
  ["¢", "्र"],
  ["£", "ख"],
  ["¤", "र्"],
  ["¥", "घ"],
  ["¦", "्र"],
  ["§", "ः"],
  ["¨", "ँ"],
  ["©", "्र"],
  ["ª", "्र"],
  ["«", "्र"],
  ["¬", "र्"],
  ["®", "र"],
  ["¯", "ऊ"],
  ["°", "ण"],
  ["±", "±"],
  ["²", "²"],
  ["³", "³"],
  ["´", "ँ"],
  ["µ", "झ"],
  ["¶", "फ्"],
  ["·", "ं"],
  ["¸", "ं"],
  ["¹", "्"],
  ["º", "स"],
  ["»", "त्र"],
  ["¼", "("],
  ["½", ")"],
  ["¾", "="],
  ["¿", "?"],
  ["À", "ह्"],
  ["Á", "ह्"],
  ["Â", "ह्"],
  ["Ã", "त्त्"],
  ["Ä", "ऊ"],
  ["Å", "ऊ"],
  ["Æ", "द्र"],
  ["Ç", "प्र"],
  ["È", "ध्"],
  ["É", "भ्"],
  ["Ê", "ष्"],
  ["Ë", "स्"],
  ["Ì", "ह्"],
  ["Í", "प्र"],
  ["Î", "्र"],
  ["Ï", "क्र"],
  ["Ð", "द"],
  ["Ñ", "कृ"],
  ["Ò", "द्म"],
  ["Ó", "द्य"],
  ["Ô", "द्व"],
  ["Õ", "क्त"],
  ["Ö", "ष्ट"],
  ["×", "×"],
  ["Ø", "क्र"],
  ["Ù", "त्त्"],
  ["Ú", "फ़"],
  ["Û", "श्व्"],
  ["Ü", "श्व्"],
  ["Ý", "हृ"],
  ["Þ", "ह्र"],
  ["ß", "ह्"],
  ["à", "ह्"],
  ["á", "ह्"],
  ["â", "ह्म्"],
  ["ã", "ह्य"],
  ["ä", "ह्ल"],
  ["å", "ह्व"],
  ["æ", "द्र"],
  ["ç", "प्र"],
  ["è", "ध्"],
  ["é", "भ्"],
  ["ê", "द्ध"],
  ["ë", "ष्"],
  ["ì", "स्"],
  ["í", "द्ध"],
  ["î", "ट्ठ"],
  ["ï", "ट्ट"],
  ["ð", "ड्ड"],
  ["ñ", "ढ्ढ"],
  ["ò", "द्म"],
  ["ó", "द्य"],
  ["ô", "द्व"],
  ["õ", "क्त"],
  ["ö", "ष्ट"],
  ["ø", "ष्ठ"],
  ["ù", "ह्ण"],
  ["ú", "फ़"],
  ["û", "श्व"],
  ["ü", "हृ"],
  ["ý", "ह्र"],
  ["þ", "क्क"],
  ["ÿ", "ह्य"],
  ["–", "-"],
  ["—", "—"],
  ["‘", "‘"],
  ["’", "’"],
  ["“", "“"],
  ["”", "”"],
  ["•", "•"],
  ["…", "…"],
  ["™", "त्त्"],
  ["š", "श्"],
  ["›", "त्र"],
  ["œ", "क्ष"],
  ["Ÿ", "ल्"],
  ["€", "।"],
  ["‚", "ए"],
  ["ƒ", "फ"],
  ["„", "ष्"],
  ["†", "त्"],
  ["‡", "द्"],
  ["ˆ", "ँ"],
  ["‰", "ः"],
  ["Š", "श्"],
  ["‹", "त्र"],
  ["Œ", "क्ष"],
  ["Ž", "झ"],
];

const KRUTIDEV_TABLE = compileGlyphTable(KRUTIDEV_MAPPINGS);

/**
 * Convert legacy Kruti Dev 010/011 or DevLys encoded text to Unicode Devanagari.
 */
export function convertKrutiDevToUnicode(input: string): string {
  if (!input) return "";
  const mapped = applyGlyphTable(input, KRUTIDEV_TABLE);
  return reorderDevanagari(mapped);
}
