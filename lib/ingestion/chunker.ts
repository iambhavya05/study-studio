export interface ChunkDraft {
  chapter_title: string;
  topic_title: string;
  content_markdown: string;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function deriveTopicTitle(markdown: string, fallbackIndex: number): string {
  const lines = markdown
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    const cleaned = line
      .replace(/^#+\s*/, "")
      .replace(/^[-*>]\s*/, "")
      .replace(/[*_`]/g, "")
      .trim();
    if (cleaned.length >= 6) {
      const words = cleaned.split(/\s+/).slice(0, 7).join(" ");
      return words.length < cleaned.length ? `${words}…` : words;
    }
  }
  return `Section ${fallbackIndex}`;
}

function splitLongTextIntoParagraphs(text: string): string[] {
  const rawParas = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const result: string[] = [];
  for (const para of rawParas) {
    if (countWords(para) <= 550) {
      result.push(para);
      continue;
    }
    // Split oversized single-block paragraphs on sentence boundaries
    const sentences = para.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) || [para];
    let buf = "";
    for (const s of sentences) {
      const candidate = buf ? `${buf} ${s.trim()}` : s.trim();
      if (countWords(candidate) > 420 && buf) {
        result.push(buf);
        buf = s.trim();
      } else {
        buf = candidate;
      }
    }
    if (buf) result.push(buf);
  }
  return result;
}

/**
 * Segments raw or structured Markdown into bite-sized Chapter -> Topic chunks
 * targeting ~300-600 words each.
 */
export function chunkMarkdown(
  markdownInput: string,
  defaultTitle = "General"
): ChunkDraft[] {
  const normalized = markdownInput
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!normalized) {
    return [];
  }

  const lines = normalized.split("\n");
  interface RawSection {
    chapter: string;
    topic: string;
    lines: string[];
  }

  const sections: RawSection[] = [];
  let currentChapter = defaultTitle;
  let currentTopic = "";
  let buffer: string[] = [];
  let inCodeFence = false;

  const flushSection = () => {
    const body = buffer.join("\n").trim();
    buffer = [];
    if (!body) return;
    sections.push({
      chapter: currentChapter,
      topic: currentTopic || deriveTopicTitle(body, sections.length + 1),
      lines: [body],
    });
  };

  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      inCodeFence = !inCodeFence;
      buffer.push(line);
      continue;
    }
    if (!inCodeFence) {
      const h1 = line.match(/^#\s+(.+)$/);
      if (h1) {
        flushSection();
        currentChapter = h1[1].trim();
        currentTopic = "";
        continue;
      }
      const h2 = line.match(/^##\s+(.+)$/);
      if (h2) {
        flushSection();
        currentTopic = h2[1].trim();
        continue;
      }
    }
    buffer.push(line);
  }
  flushSection();

  if (sections.length === 0) {
    sections.push({
      chapter: defaultTitle,
      topic: deriveTopicTitle(normalized, 1),
      lines: [normalized],
    });
  }

  // Split any section > 600 words into bite-sized parts (~350-550 words)
  const sizedChunks: ChunkDraft[] = [];
  const TARGET_WORDS = 420;
  const MAX_WORDS = 600;
  const MIN_WORDS = 90;

  for (const sec of sections) {
    const body = sec.lines.join("\n").trim();
    const totalWords = countWords(body);

    if (totalWords <= MAX_WORDS) {
      sizedChunks.push({
        chapter_title: sec.chapter,
        topic_title: sec.topic,
        content_markdown: body,
      });
      continue;
    }

    const paragraphs = splitLongTextIntoParagraphs(body);
    let partIdx = 1;
    let partParas: string[] = [];
    let partWords = 0;

    for (const para of paragraphs) {
      const pw = countWords(para);
      if (partWords > 0 && partWords + pw > TARGET_WORDS && partWords >= 260) {
        sizedChunks.push({
          chapter_title: sec.chapter,
          topic_title: `${sec.topic} (Part ${partIdx})`,
          content_markdown: partParas.join("\n\n"),
        });
        partIdx++;
        partParas = [para];
        partWords = pw;
      } else {
        partParas.push(para);
        partWords += pw;
      }
    }
    if (partParas.length > 0) {
      sizedChunks.push({
        chapter_title: sec.chapter,
        topic_title:
          partIdx === 1 ? sec.topic : `${sec.topic} (Part ${partIdx})`,
        content_markdown: partParas.join("\n\n"),
      });
    }
  }

  // Merge tiny trailing chunks within the same chapter if combined <= MAX_WORDS
  const finalChunks: ChunkDraft[] = [];
  for (const chunk of sizedChunks) {
    const prev = finalChunks[finalChunks.length - 1];
    if (
      prev &&
      prev.chapter_title === chunk.chapter_title &&
      countWords(chunk.content_markdown) < MIN_WORDS &&
      countWords(prev.content_markdown) + countWords(chunk.content_markdown) <=
        MAX_WORDS
    ) {
      prev.content_markdown = `${prev.content_markdown}\n\n### ${chunk.topic_title}\n\n${chunk.content_markdown}`;
    } else {
      finalChunks.push(chunk);
    }
  }

  return finalChunks;
}
