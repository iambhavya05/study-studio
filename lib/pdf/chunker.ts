import type { PdfProcessChunk } from "@/types/study-studio-v4";

const TARGET_WORDS = 450;
const MAX_WORDS = 650;
const MIN_GROUP_WORDS = 300;

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

const CHAPTER_HEADING_RE =
  /^(?:PART|CHAPTER|UNIT|MODULE|BOOK|SCHEDULE|APPENDIX|ANNEXURE)\s+(?:[IVXLCDM]+|\d+|[A-Z])(?:\s*[:.\-–—]\s*.*)?$/i;

const HINDI_CHAPTER_HEADING_RE =
  /^(?:भाग|अध्याय|खंड|खण्ड|इकाई|परिशिष्ट|अनुसूची)\s*[-–—:.]?\s*(?:[IVXLCDM]+|\d+|[०-९]+|[क-हA-Za-z]+)(?:\s*[:.\-–—]\s*.*)?$/;

const TOPIC_HEADING_RE =
  /^(?:Article|Art\.|Section|Sec\.|Rule|Clause|Sub-section|Regulation)\s+\d+[A-Za-z0-9()\-]*(?:\s*[:.\-–—]\s*.*)?$/i;

const HINDI_TOPIC_HEADING_RE =
  /^(?:अनुच्छेद|धारा|नियम|उपबंध|प्रकरण|विषय)\s*[-–—:.]?\s*[०-९\d]+[क-हA-Za-z()\-]*(?:\s*[:.\-–—]\s*.*)?$/;

const ROMAN_HEADING_RE = /^[IVXLCDM]{1,6}\.\s+[^\d\s].{2,85}$/;

const NUMBERED_HEADING_RE =
  /^(?:\d+[A-Za-z]?|[०-९]+[क-ह]?)\.\s+\S.{2,90}$/;

function isShortSubtitleLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 90) return false;
  if (/[,;।.?!]$/.test(trimmed)) return false;
  if (countWords(trimmed) > 12) return false;
  // Exclude lines that are purely page numbers
  if (/^(?:page\s*)?\d+$/i.test(trimmed)) return false;
  return true;
}

function isAllCapsHeading(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 4 || trimmed.length > 85) return false;
  if (/[,;।.?!]$/.test(trimmed)) return false;
  const words = countWords(trimmed);
  if (words > 10) return false;
  const letters = trimmed.replace(/[^A-Za-z]/g, "");
  return letters.length >= 4 && letters === letters.toUpperCase();
}

function cleanHeadingLabel(raw: string): string {
  return raw
    .replace(/^#+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function deriveLeadingPhrase(text: string, maxWords = 7): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    const cleaned = line
      .replace(/^#+\s*/, "")
      .replace(/^[-*>•]\s*/, "")
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length < 4) continue;
    // Skip page markers
    if (/^--\s*\d+\s+of\s+\d+\s*--$/i.test(cleaned)) continue;

    const words = cleaned.split(/\s+/);
    const slice = words.slice(0, maxWords).join(" ").replace(/[,:;.\-–—]+$/, "");
    if (slice.length >= 3) {
      return words.length > maxWords ? `${slice}…` : slice;
    }
  }
  return "";
}

function splitOversizedParagraph(para: string, maxWords: number): string[] {
  if (countWords(para) <= maxWords) return [para];

  // Split on English (. ! ?) or Devanagari (। ॥) sentence boundaries
  const sentences =
    para.match(/[^.!?।॥]+[.!?।॥]+(?:\s+|$)|[^.!?।॥]+$/g) || [para];
  const out: string[] = [];
  let buf = "";

  for (const sentence of sentences) {
    const s = sentence.trim();
    if (!s) continue;
    const candidate = buf ? `${buf} ${s}` : s;
    if (countWords(candidate) > TARGET_WORDS && buf) {
      out.push(buf);
      buf = s;
    } else {
      buf = candidate;
    }
  }
  if (buf) out.push(buf);

  // Guard against a single sentence > maxWords with no punctuation
  const finalOut: string[] = [];
  for (const block of out) {
    if (countWords(block) <= maxWords) {
      finalOut.push(block);
    } else {
      const words = block.split(/\s+/);
      for (let i = 0; i < words.length; i += TARGET_WORDS) {
        finalOut.push(words.slice(i, i + TARGET_WORDS).join(" "));
      }
    }
  }
  return finalOut;
}

interface DetectedSection {
  chapterTitle: string;
  topicTitle: string;
  hasExplicitTopic: boolean;
  body: string;
}

function detectSections(
  text: string,
  defaultTitle: string
): DetectedSection[] {
  const normalized = text
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const sections: DetectedSection[] = [];

  let currentChapter = defaultTitle;
  let currentTopic = "";
  let hasExplicitTopic = false;
  let buffer: string[] = [];
  let inCodeFence = false;

  const flush = () => {
    const body = buffer.join("\n").trim();
    buffer = [];
    if (!body) {
      if (hasExplicitTopic && currentTopic) {
        sections.push({
          chapterTitle: currentChapter,
          topicTitle: currentTopic,
          hasExplicitTopic: false,
          body: `### ${currentTopic}`,
        });
      }
      return;
    }
    const derived =
      currentTopic || deriveLeadingPhrase(body) || currentChapter;
    sections.push({
      chapterTitle: currentChapter,
      topicTitle: derived,
      hasExplicitTopic,
      body,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      buffer.push(rawLine);
      continue;
    }

    if (inCodeFence) {
      buffer.push(rawLine);
      continue;
    }

    // 1. Markdown H1
    const mdH1 = trimmed.match(/^#\s+(.+)$/);
    if (mdH1) {
      flush();
      currentChapter = cleanHeadingLabel(mdH1[1]);
      currentTopic = "";
      hasExplicitTopic = false;
      continue;
    }

    // 2. Markdown H2 / H3
    const mdH2 = trimmed.match(/^#{2,3}\s+(.+)$/);
    if (mdH2) {
      flush();
      currentTopic = cleanHeadingLabel(mdH2[1]);
      hasExplicitTopic = true;
      continue;
    }

    // 3. Structural Chapter headings (PART / CHAPTER / भाग / अध्याय)
    if (
      CHAPTER_HEADING_RE.test(trimmed) ||
      HINDI_CHAPTER_HEADING_RE.test(trimmed)
    ) {
      flush();
      let title = cleanHeadingLabel(trimmed);
      // Merge immediate short subtitle line if chapter label lacks descriptive text
      const nextNonEmpty = lines[i + 1]?.trim();
      if (
        nextNonEmpty &&
        !/[:\-–—]/.test(title) &&
        !TOPIC_HEADING_RE.test(nextNonEmpty) &&
        !HINDI_TOPIC_HEADING_RE.test(nextNonEmpty) &&
        isShortSubtitleLine(nextNonEmpty)
      ) {
        title = `${title} — ${cleanHeadingLabel(nextNonEmpty)}`;
        i += 1;
      }
      currentChapter = title;
      currentTopic = "";
      hasExplicitTopic = false;
      continue;
    }

    // 4. Structural Topic headings (Article / Section / अनुच्छेद / धारा / Roman / Numbered / ALL CAPS)
    const isTopicHeading =
      TOPIC_HEADING_RE.test(trimmed) ||
      HINDI_TOPIC_HEADING_RE.test(trimmed) ||
      ROMAN_HEADING_RE.test(trimmed) ||
      (NUMBERED_HEADING_RE.test(trimmed) && !/[,;।.?!]$/.test(trimmed)) ||
      isAllCapsHeading(trimmed);

    if (isTopicHeading) {
      flush();
      let topic = cleanHeadingLabel(trimmed);
      // If e.g. "Article 21" is followed immediately by a short title line, append it
      const nextNonEmpty = lines[i + 1]?.trim();
      if (
        (TOPIC_HEADING_RE.test(trimmed) ||
          HINDI_TOPIC_HEADING_RE.test(trimmed)) &&
        nextNonEmpty &&
        !/[:\-–—]/.test(topic) &&
        !TOPIC_HEADING_RE.test(nextNonEmpty) &&
        !HINDI_TOPIC_HEADING_RE.test(nextNonEmpty) &&
        !CHAPTER_HEADING_RE.test(nextNonEmpty) &&
        !HINDI_CHAPTER_HEADING_RE.test(nextNonEmpty) &&
        isShortSubtitleLine(nextNonEmpty)
      ) {
        topic = `${topic} — ${cleanHeadingLabel(nextNonEmpty)}`;
        i += 1;
      }
      currentTopic = topic;
      hasExplicitTopic = true;
      continue;
    }

    buffer.push(rawLine);
  }

  flush();
  return sections;
}

function buildDistinctSplitTitle(
  baseTopic: string,
  sliceText: string,
  sliceIndex: number
): string {
  const snippet = deriveLeadingPhrase(sliceText, 5);
  if (sliceIndex === 0) {
    return baseTopic;
  }
  if (snippet && snippet.toLowerCase() !== baseTopic.toLowerCase()) {
    // Strip trailing ellipsis if we compose a clean descriptive label
    const cleanBase = baseTopic.replace(/…$/, "");
    if (snippet.startsWith(cleanBase)) {
      return snippet;
    }
    return `${cleanBase} — ${snippet}`;
  }
  return `${baseTopic} (Section ${sliceIndex + 1})`;
}

function extractHeadingAnchor(topicTitle: string): string {
  const m = topicTitle.match(
    /^((?:Article|Art\.|Section|Sec\.|Rule|अनुच्छेद|धारा|नियम)\s+[०-९\d]+[A-Za-zक-ह()\-]*)/i
  );
  return m ? m[1] : topicTitle;
}

/**
 * Structure-aware chunker for Devanagari, English, and bilingual PDF documents.
 * Detects chapter/article/section headings and produces ~350–650 word chunks
 * with meaningful titles (never repetitive `(Part 1)...(Part N)` labels).
 */
export function chunkDocumentStructure(
  text: string,
  defaultTitle = "Document"
): PdfProcessChunk[] {
  const sections = detectSections(text, defaultTitle);
  if (sections.length === 0) {
    return [];
  }

  // First, split any oversized section into <= MAX_WORDS slices with meaningful titles
  interface DraftChunk {
    chapterTitle: string;
    topicTitle: string;
    lastTopicTitle: string;
    hasExplicitTopic: boolean;
    contentMarkdown: string;
    wordCount: number;
  }

  const expanded: DraftChunk[] = [];

  for (const sec of sections) {
    const words = countWords(sec.body);
    if (words <= MAX_WORDS) {
      const headingPrefix = sec.hasExplicitTopic
        ? `### ${sec.topicTitle}\n\n`
        : "";
      const content = `${headingPrefix}${sec.body}`.trim();
      expanded.push({
        chapterTitle: sec.chapterTitle,
        topicTitle: sec.topicTitle,
        lastTopicTitle: sec.topicTitle,
        hasExplicitTopic: sec.hasExplicitTopic,
        contentMarkdown: content,
        wordCount: countWords(content),
      });
      continue;
    }

    const rawParas = sec.body
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);

    const paragraphs: string[] = [];
    for (const para of rawParas) {
      paragraphs.push(...splitOversizedParagraph(para, MAX_WORDS));
    }

    let currentParas: string[] = [];
    let currentWords = 0;
    let sliceIdx = 0;

    const pushSlice = () => {
      if (currentParas.length === 0) return;
      const sliceBody = currentParas.join("\n\n");
      const title = buildDistinctSplitTitle(
        sec.topicTitle,
        sliceBody,
        sliceIdx
      );
      const headingPrefix =
        sliceIdx === 0 && sec.hasExplicitTopic
          ? `### ${sec.topicTitle}\n\n`
          : "";
      const content = `${headingPrefix}${sliceBody}`.trim();
      expanded.push({
        chapterTitle: sec.chapterTitle,
        topicTitle: title,
        lastTopicTitle: title,
        hasExplicitTopic: sec.hasExplicitTopic,
        contentMarkdown: content,
        wordCount: countWords(content),
      });
      sliceIdx += 1;
      currentParas = [];
      currentWords = 0;
    };

    for (const para of paragraphs) {
      const pw = countWords(para);
      if (
        currentWords > 0 &&
        currentWords + pw > TARGET_WORDS &&
        currentWords >= 280
      ) {
        pushSlice();
      }
      currentParas.push(para);
      currentWords += pw;
    }
    pushSlice();
  }

  // Group small adjacent sections within the same chapter into ~350–650 word chunks
  const grouped: DraftChunk[] = [];
  for (const item of expanded) {
    const prev = grouped[grouped.length - 1];
    if (
      prev &&
      prev.chapterTitle === item.chapterTitle &&
      prev.wordCount < MIN_GROUP_WORDS &&
      (item.wordCount < MIN_GROUP_WORDS || prev.wordCount < 80) &&
      prev.wordCount + item.wordCount <= MAX_WORDS
    ) {
      prev.contentMarkdown = `${prev.contentMarkdown}\n\n${item.contentMarkdown}`;
      prev.wordCount = countWords(prev.contentMarkdown);
      if (
        item.hasExplicitTopic &&
        item.topicTitle !== prev.topicTitle &&
        item.topicTitle !== prev.lastTopicTitle
      ) {
        prev.lastTopicTitle = item.topicTitle;
        const firstAnchor = extractHeadingAnchor(prev.topicTitle.split(" – ")[0]);
        const lastAnchor = extractHeadingAnchor(item.topicTitle);
        if (firstAnchor !== lastAnchor) {
          prev.topicTitle = `${firstAnchor} – ${lastAnchor}`;
        }
      }
    } else {
      grouped.push({ ...item });
    }
  }

  // Merge any tiny trailing chunk within the same chapter if it fits <= MAX_WORDS
  const merged: DraftChunk[] = [];
  for (const item of grouped) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.chapterTitle === item.chapterTitle &&
      item.wordCount < 140 &&
      prev.wordCount + item.wordCount <= MAX_WORDS
    ) {
      prev.contentMarkdown = `${prev.contentMarkdown}\n\n${item.contentMarkdown}`;
      prev.wordCount = countWords(prev.contentMarkdown);
      if (item.hasExplicitTopic && item.topicTitle !== prev.lastTopicTitle) {
        const firstAnchor = extractHeadingAnchor(prev.topicTitle.split(" – ")[0]);
        const lastAnchor = extractHeadingAnchor(item.topicTitle);
        if (firstAnchor !== lastAnchor) {
          prev.topicTitle = `${firstAnchor} – ${lastAnchor}`;
        }
      }
    } else {
      merged.push(item);
    }
  }

  return merged.map((chunk, index) => ({
    chapterTitle: chunk.chapterTitle,
    topicTitle: chunk.topicTitle,
    contentMarkdown: chunk.contentMarkdown,
    orderIndex: index,
  }));
}
