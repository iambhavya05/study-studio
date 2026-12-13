import {
  VIBGYOR_PALETTE,
  type HighlightRecord,
} from "@/types/study-studio-v4";

export interface SnappedOffsets {
  start: number;
  end: number;
  exactText: string;
}

export interface HighlightAnchorData {
  exactText: string;
  prefixContext: string;
  suffixContext: string;
  startOffset: number;
  endOffset: number;
}

interface GraphemeCluster {
  start: number;
  end: number;
}

interface TextEntry {
  node: Text;
  start: number;
  end: number;
}

const CONTEXT_CHAR_LENGTH = 48;
const COMBINING_MARK_RE = /^\p{M}$/u;
const ZERO_WIDTH_JOINER = 0x200d;
const ZERO_WIDTH_NON_JOINER = 0x200c;

let cachedSegmenter: Intl.Segmenter | null | undefined;

function getHindiGraphemeSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      cachedSegmenter = new Intl.Segmenter("hi", { granularity: "grapheme" });
      return cachedSegmenter;
    } catch {
      cachedSegmenter = null;
      return null;
    }
  }
  cachedSegmenter = null;
  return null;
}

function isVariationSelector(cp: number): boolean {
  return (
    (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)
  );
}

function isClusterContinuation(text: string, index: number): number {
  const cp = text.codePointAt(index);
  if (cp === undefined) return 0;
  const charLen = cp > 0xffff ? 2 : 1;
  const ch = text.slice(index, index + charLen);
  if (
    COMBINING_MARK_RE.test(ch) ||
    cp === ZERO_WIDTH_NON_JOINER ||
    isVariationSelector(cp)
  ) {
    return charLen;
  }
  return 0;
}

/**
 * Segment text into UTF-16 offset spans for each grapheme cluster.
 * Uses `Intl.Segmenter("hi", { granularity: "grapheme" })` when available,
 * with a surrogate-pair and `\p{M}` combining-mark fallback so Devanagari
 * matras, anusvara, chandrabindu, visarga, and virama are never split.
 */
function getGraphemeClusters(text: string): GraphemeCluster[] {
  if (text.length === 0) return [];

  const segmenter = getHindiGraphemeSegmenter();
  if (segmenter) {
    const clusters: GraphemeCluster[] = [];
    for (const seg of segmenter.segment(text)) {
      clusters.push({
        start: seg.index,
        end: seg.index + seg.segment.length,
      });
    }
    return clusters;
  }

  const clusters: GraphemeCluster[] = [];
  let i = 0;
  while (i < text.length) {
    const start = i;
    const firstCp = text.codePointAt(i);
    i += firstCp !== undefined && firstCp > 0xffff ? 2 : 1;

    while (i < text.length) {
      const contLen = isClusterContinuation(text, i);
      if (contLen > 0) {
        i += contLen;
        continue;
      }
      if (text.codePointAt(i) === ZERO_WIDTH_JOINER) {
        i += 1;
        if (i < text.length) {
          const nextCp = text.codePointAt(i);
          i += nextCp !== undefined && nextCp > 0xffff ? 2 : 1;
          continue;
        }
      }
      break;
    }

    clusters.push({ start, end: i });
  }
  return clusters;
}

function findClusterIndexContaining(
  clusters: GraphemeCluster[],
  offset: number
): number {
  let lo = 0;
  let hi = clusters.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const c = clusters[mid];
    if (offset < c.start) {
      hi = mid - 1;
    } else if (offset >= c.end) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return Math.max(0, Math.min(clusters.length - 1, lo));
}

/**
 * Snap arbitrary UTF-16 offsets `[start, end)` outward to grapheme cluster
 * boundaries so combining marks (Devanagari matras, anusvara, virama, etc.)
 * and surrogate pairs are never split mid-cluster.
 */
export function snapOffsetsToGraphemes(
  text: string,
  start: number,
  end: number
): SnappedOffsets {
  if (!text || text.length === 0) {
    return { start: 0, end: 0, exactText: "" };
  }

  let s = Number.isFinite(start) ? Math.floor(start) : 0;
  let e = Number.isFinite(end) ? Math.floor(end) : 0;
  s = Math.max(0, Math.min(text.length, s));
  e = Math.max(0, Math.min(text.length, e));
  if (e < s) {
    [s, e] = [e, s];
  }

  const clusters = getGraphemeClusters(text);
  if (clusters.length === 0) {
    return { start: 0, end: 0, exactText: "" };
  }

  if (s === e) {
    if (s === text.length) {
      return { start: text.length, end: text.length, exactText: "" };
    }
    const idx = findClusterIndexContaining(clusters, s);
    const snapped = clusters[idx].start;
    return { start: snapped, end: snapped, exactText: "" };
  }

  const startClusterIdx = findClusterIndexContaining(clusters, s);
  const endClusterIdx = findClusterIndexContaining(clusters, e - 1);

  const snappedStart = clusters[startClusterIdx].start;
  const snappedEnd = clusters[endClusterIdx].end;

  return {
    start: snappedStart,
    end: snappedEnd,
    exactText: text.slice(snappedStart, snappedEnd),
  };
}

function isSkippableParent(node: Node): boolean {
  const parent = node.parentElement;
  if (!parent) return false;
  const tag = parent.tagName;
  return tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT";
}

function collectTextEntries(containerEl: HTMLElement): {
  entries: TextEntry[];
  plainText: string;
} {
  const doc = containerEl.ownerDocument;
  const walker = doc.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT);
  const entries: TextEntry[] = [];
  const parts: string[] = [];
  let offset = 0;

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    if (!isSkippableParent(textNode) && textNode.length > 0) {
      const val = textNode.nodeValue ?? "";
      const start = offset;
      const end = offset + val.length;
      entries.push({ node: textNode, start, end });
      parts.push(val);
      offset = end;
    }
    current = walker.nextNode();
  }

  return { entries, plainText: parts.join("") };
}

function resolveDomPointToOffset(
  entries: TextEntry[],
  plainTextLength: number,
  node: Node,
  offset: number
): number {
  if (node.nodeType === 3 /* Node.TEXT_NODE */) {
    const textNode = node as Text;
    for (const entry of entries) {
      if (entry.node === textNode) {
        return entry.start + Math.max(0, Math.min(offset, textNode.length));
      }
    }
  }

  const childNodes = node.childNodes;
  if (offset < childNodes.length) {
    const targetChild = childNodes[offset];
    for (const entry of entries) {
      if (entry.node === targetChild) {
        return entry.start;
      }
      const pos = targetChild.compareDocumentPosition(entry.node);
      if (
        (pos & 16 /* DOCUMENT_POSITION_CONTAINED_BY */) !== 0 ||
        (pos & 4 /* DOCUMENT_POSITION_FOLLOWING */) !== 0
      ) {
        return entry.start;
      }
    }
    return plainTextLength;
  }

  for (const entry of entries) {
    const pos = node.compareDocumentPosition(entry.node);
    if (
      (pos & 4 /* DOCUMENT_POSITION_FOLLOWING */) !== 0 &&
      (pos & 16 /* DOCUMENT_POSITION_CONTAINED_BY */) === 0
    ) {
      return entry.start;
    }
  }
  return plainTextLength;
}

/**
 * Create a grapheme-snapped highlight anchor with prefix/suffix context
 * from a live DOM Selection Range inside `containerEl`.
 */
export function createHighlightAnchorFromRange(
  containerEl: HTMLElement,
  range: Range
): HighlightAnchorData | null {
  if (!containerEl || !range || range.collapsed) return null;
  if (
    !containerEl.contains(range.startContainer) ||
    !containerEl.contains(range.endContainer)
  ) {
    return null;
  }

  const { entries, plainText } = collectTextEntries(containerEl);
  if (plainText.length === 0) return null;

  const rawStart = resolveDomPointToOffset(
    entries,
    plainText.length,
    range.startContainer,
    range.startOffset
  );
  const rawEnd = resolveDomPointToOffset(
    entries,
    plainText.length,
    range.endContainer,
    range.endOffset
  );

  if (rawEnd <= rawStart) return null;

  const snapped = snapOffsetsToGraphemes(plainText, rawStart, rawEnd);
  if (!snapped.exactText || snapped.exactText.trim().length === 0) {
    return null;
  }

  const prefixWindowStart = Math.max(0, snapped.start - CONTEXT_CHAR_LENGTH);
  const snappedPrefixStart =
    prefixWindowStart === 0
      ? 0
      : snapOffsetsToGraphemes(plainText, prefixWindowStart, snapped.start)
          .start;
  const prefixContext = plainText.slice(snappedPrefixStart, snapped.start);

  const suffixWindowEnd = Math.min(
    plainText.length,
    snapped.end + CONTEXT_CHAR_LENGTH
  );
  const snappedSuffixEnd =
    suffixWindowEnd === plainText.length
      ? plainText.length
      : snapOffsetsToGraphemes(plainText, snapped.end, suffixWindowEnd).end;
  const suffixContext = plainText.slice(snapped.end, snappedSuffixEnd);

  return {
    exactText: snapped.exactText,
    prefixContext,
    suffixContext,
    startOffset: snapped.start,
    endOffset: snapped.end,
  };
}

function commonSuffixLength(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  let matched = 0;
  while (
    matched < len &&
    a.charCodeAt(a.length - 1 - matched) ===
      b.charCodeAt(b.length - 1 - matched)
  ) {
    matched += 1;
  }
  return matched;
}

function commonPrefixLength(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  let matched = 0;
  while (matched < len && a.charCodeAt(matched) === b.charCodeAt(matched)) {
    matched += 1;
  }
  return matched;
}

function scoreCandidate(
  text: string,
  candidateStart: number,
  candidateEnd: number,
  prefixContext: string | null,
  suffixContext: string | null,
  expectedStartOffset: number
): number {
  let score = 0;
  if (prefixContext) {
    const before = text.slice(
      Math.max(0, candidateStart - prefixContext.length),
      candidateStart
    );
    const matchedPrefix = commonSuffixLength(before, prefixContext);
    score += matchedPrefix * 2;
    if (matchedPrefix === prefixContext.length) score += 20;
  }
  if (suffixContext) {
    const after = text.slice(
      candidateEnd,
      Math.min(text.length, candidateEnd + suffixContext.length)
    );
    const matchedSuffix = commonPrefixLength(after, suffixContext);
    score += matchedSuffix * 2;
    if (matchedSuffix === suffixContext.length) score += 20;
  }
  score -= Math.abs(candidateStart - expectedStartOffset) * 0.001;
  return score;
}

function buildNormalizedWhitespaceMap(text: string): {
  normalized: string;
  startMap: number[];
  endMap: number[];
} {
  let normalized = "";
  const startMap: number[] = [];
  const endMap: number[] = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      const wsStart = i;
      while (i < text.length && /\s/.test(text[i])) {
        i += 1;
      }
      if (normalized.length > 0 && i < text.length) {
        normalized += " ";
        startMap.push(wsStart);
        endMap.push(i);
      }
    } else {
      normalized += text[i];
      startMap.push(i);
      endMap.push(i + 1);
      i += 1;
    }
  }
  return { normalized, startMap, endMap };
}

/**
 * Recover the character `[start, end)` range of a persisted highlight in `plainText`,
 * using exact offset match first, then verbatim exact_text + prefix/suffix context
 * scoring, and finally a whitespace-normalized fallback.
 */
export function resolveHighlightRange(
  plainText: string,
  highlight: Pick<
    HighlightRecord,
    | "exact_text"
    | "prefix_context"
    | "suffix_context"
    | "start_offset"
    | "end_offset"
  >
): { start: number; end: number } | null {
  const exact = highlight.exact_text;
  if (!plainText || !exact) return null;

  // 1. Direct offset verification
  if (
    Number.isInteger(highlight.start_offset) &&
    Number.isInteger(highlight.end_offset) &&
    highlight.start_offset >= 0 &&
    highlight.end_offset <= plainText.length &&
    highlight.end_offset > highlight.start_offset &&
    plainText.slice(highlight.start_offset, highlight.end_offset) === exact
  ) {
    const snapped = snapOffsetsToGraphemes(
      plainText,
      highlight.start_offset,
      highlight.end_offset
    );
    return { start: snapped.start, end: snapped.end };
  }

  // 2. Verbatim search with context disambiguation
  const matches: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= plainText.length - exact.length) {
    const idx = plainText.indexOf(exact, searchFrom);
    if (idx === -1) break;
    matches.push(idx);
    searchFrom = idx + 1;
  }

  if (matches.length > 0) {
    let bestIdx = matches[0];
    if (matches.length > 1) {
      let bestScore = -Infinity;
      for (const idx of matches) {
        const score = scoreCandidate(
          plainText,
          idx,
          idx + exact.length,
          highlight.prefix_context,
          highlight.suffix_context,
          highlight.start_offset
        );
        if (score > bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }
    }
    const snapped = snapOffsetsToGraphemes(
      plainText,
      bestIdx,
      bestIdx + exact.length
    );
    return { start: snapped.start, end: snapped.end };
  }

  // 3. Whitespace-normalized fallback
  const normalizedExact = exact.trim().replace(/\s+/g, " ");
  if (!normalizedExact) return null;

  const { normalized, startMap, endMap } =
    buildNormalizedWhitespaceMap(plainText);
  const normMatches: number[] = [];
  let normFrom = 0;
  while (normFrom <= normalized.length - normalizedExact.length) {
    const idx = normalized.indexOf(normalizedExact, normFrom);
    if (idx === -1) break;
    normMatches.push(idx);
    normFrom = idx + 1;
  }

  if (normMatches.length === 0) return null;

  const normPrefix = highlight.prefix_context
    ? highlight.prefix_context.trim().replace(/\s+/g, " ")
    : null;
  const normSuffix = highlight.suffix_context
    ? highlight.suffix_context.trim().replace(/\s+/g, " ")
    : null;

  let bestNormIdx = normMatches[0];
  if (normMatches.length > 1) {
    let bestScore = -Infinity;
    for (const idx of normMatches) {
      const origApprox = startMap[idx] ?? 0;
      const score = scoreCandidate(
        normalized,
        idx,
        idx + normalizedExact.length,
        normPrefix,
        normSuffix,
        highlight.start_offset
      );
      const tieBroken = score - Math.abs(origApprox - highlight.start_offset) * 0.0001;
      if (tieBroken > bestScore) {
        bestScore = tieBroken;
        bestNormIdx = idx;
      }
    }
  }

  const origStart = startMap[bestNormIdx];
  const origEnd = endMap[bestNormIdx + normalizedExact.length - 1];
  if (origStart === undefined || origEnd === undefined || origEnd <= origStart) {
    return null;
  }

  const snapped = snapOffsetsToGraphemes(plainText, origStart, origEnd);
  return { start: snapped.start, end: snapped.end };
}

function unwrapHighlightMarks(containerEl: HTMLElement): void {
  const marks = Array.from(
    containerEl.querySelectorAll("mark[data-highlight-id]")
  );
  if (marks.length === 0) return;

  // Unwrap innermost marks first (reverse document order)
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mark = marks[i];
    const parent = mark.parentNode;
    if (!parent) continue;
    const frag = mark.ownerDocument.createDocumentFragment();
    while (mark.firstChild) {
      frag.appendChild(mark.firstChild);
    }
    parent.replaceChild(frag, mark);
  }

  containerEl.normalize();
}

function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function setHighlightGroupHoverState(
  containerEl: HTMLElement,
  highlightId: string,
  hovered: boolean,
  isActive: boolean,
  bgRgba: string,
  hoverBgRgba: string,
  ringHex: string
): void {
  const segments = containerEl.querySelectorAll<HTMLElement>(
    `mark[data-highlight-id="${escapeCssAttrValue(highlightId)}"]`
  );
  for (const seg of segments) {
    seg.style.backgroundColor = hovered || isActive ? hoverBgRgba : bgRgba;
    seg.style.boxShadow =
      isActive || hovered ? `0 0 0 1.5px ${ringHex}` : "none";
  }
}

/**
 * Wrap resolved highlight ranges inside `containerEl` with `<mark data-highlight-id="...">`
 * elements styled with VIBGYOR translucent fills and hover/focus affordances.
 * Returns a cleanup function that unwraps all highlight marks and normalizes text nodes.
 */
export function applyHighlightsToDom(
  containerEl: HTMLElement,
  highlights: HighlightRecord[],
  activeHighlightId?: string | null
): () => void {
  unwrapHighlightMarks(containerEl);

  if (!containerEl || highlights.length === 0) {
    return () => unwrapHighlightMarks(containerEl);
  }

  const initial = collectTextEntries(containerEl);
  if (initial.plainText.length === 0) {
    return () => unwrapHighlightMarks(containerEl);
  }

  const resolved: {
    highlight: HighlightRecord;
    start: number;
    end: number;
  }[] = [];

  for (const hl of highlights) {
    const range = resolveHighlightRange(initial.plainText, hl);
    if (range && range.end > range.start) {
      resolved.push({ highlight: hl, start: range.start, end: range.end });
    }
  }

  resolved.sort((a, b) => a.start - b.start || b.end - a.end);

  const doc = containerEl.ownerDocument;

  for (const item of resolved) {
    const { highlight, start, end } = item;
    const palette = VIBGYOR_PALETTE[highlight.color] ?? VIBGYOR_PALETTE.yellow;
    const isActive = activeHighlightId === highlight.id;

    const { entries } = collectTextEntries(containerEl);
    for (const entry of entries) {
      if (entry.end <= start) continue;
      if (entry.start >= end) break;

      const overlapStart = Math.max(entry.start, start);
      const overlapEnd = Math.min(entry.end, end);
      if (overlapEnd <= overlapStart) continue;

      const localStart = overlapStart - entry.start;
      const localEnd = overlapEnd - entry.start;

      if (localEnd < entry.node.length) {
        entry.node.splitText(localEnd);
      }
      const targetNode =
        localStart > 0 ? entry.node.splitText(localStart) : entry.node;

      const mark = doc.createElement("mark");
      mark.setAttribute("data-highlight-id", highlight.id);
      mark.setAttribute("data-highlight-color", highlight.color);
      mark.tabIndex = 0;
      mark.title = highlight.note
        ? `${palette.label}: ${highlight.note}`
        : `${palette.label} highlight — click to edit or add note`;

      mark.style.backgroundColor = isActive
        ? palette.hoverBgRgba
        : palette.bgRgba;
      mark.style.color = "inherit";
      mark.style.borderBottom = isActive
        ? `2px solid ${palette.borderHex}`
        : `1.5px solid ${palette.borderHex}`;
      mark.style.borderRadius = "2px";
      mark.style.paddingBlock = "0.04em";
      mark.style.cursor = "pointer";
      mark.style.outline = "none";
      mark.style.transition =
        "background-color 140ms ease, box-shadow 140ms ease";
      mark.style.boxShadow = isActive ? `0 0 0 1.5px ${palette.ringHex}` : "none";

      const onEnter = () =>
        setHighlightGroupHoverState(
          containerEl,
          highlight.id,
          true,
          isActive,
          palette.bgRgba,
          palette.hoverBgRgba,
          palette.ringHex
        );
      const onLeave = () =>
        setHighlightGroupHoverState(
          containerEl,
          highlight.id,
          false,
          isActive,
          palette.bgRgba,
          palette.hoverBgRgba,
          palette.ringHex
        );

      mark.addEventListener("mouseenter", onEnter);
      mark.addEventListener("mouseleave", onLeave);
      mark.addEventListener("focus", onEnter);
      mark.addEventListener("blur", onLeave);

      const parent = targetNode.parentNode;
      if (parent) {
        parent.insertBefore(mark, targetNode);
        mark.appendChild(targetNode);
      }
    }
  }

  return () => unwrapHighlightMarks(containerEl);
}
