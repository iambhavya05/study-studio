import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { isValidBloomLevel } from "@/lib/domains";
import type {
  BloomLevel,
  DomainCategory,
  SyllabusBlueprint,
  SyllabusPartBlueprint,
  SyllabusQuestionFormat,
  SyllabusTopicBlueprint,
} from "@/lib/types";

export interface ParseSyllabusOptions {
  subjectTitle?: string;
  subjectObjective?: string;
  domain?: DomainCategory;
  useAi?: boolean;
}

const ADMIN_META_PREFIX_RE =
  /^(?:note|eligibility|duration|marking\s+scheme|negative\s+marking|warning|important|instructions?|general\s+instructions?|reservation|admission\s+process)\s*:/i;

const ADMIN_PROSE_RE =
  /\b(?:all\s+candidates|candidates\s+(?:shall|will|must|seeking)|each\s+question\s+(?:will|shall|carries)|marks\s+(?:shall|will)\s+be\s+(?:deducted|awarded)|break\s+the\s+tie|tie\s+between|aggregate\s+score|determine\s+their\s+rank|reservation\s+policy|single\s+question\s+paper|comprising\s+two\s+parts|seeking\s+admission|applicable\s+to|duration\s+of\s+\d+\s*(?:minutes|mins|hours)|attempt\s+both\s+parts|maximum\s+of\s+\d+(?:\.\d+)?\s*marks)\b/i;

const SECTION_HEADING_RE =
  /^(?:#{1,4}\s*)?(?:\*{1,2})?(Part|Paper|Section|Unit|Module|Component|Stage)\s+([IVX0-9]+|[A-Z])(?:\s*[:\-–—.]\s*(.*)|\s*\(([^)]+)\))?(?:\*{1,2})?$/i;

function normalizeWhitespace(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/\u00a0/g, " ").trim();
}

function stripBulletPrefix(line: string): {
  text: string;
  wasBulleted: boolean;
} {
  const m = line.match(
    /^\s*(?:[-*•◦▪‣]|\d{1,2}[.)]|\([a-z0-9]{1,3}\)|[a-z]\))\s+(.+)$/i
  );
  if (m) {
    return { text: m[1].trim(), wasBulleted: true };
  }
  return { text: line.trim(), wasBulleted: false };
}

function extractInlineMarksAndCount(text: string): {
  cleanText: string;
  marks: number | null;
  questionCount: number | null;
} {
  let clean = text.trim();
  let marks: number | null = null;
  let questionCount: number | null = null;

  const marksParen = clean.match(
    /[\[(]\s*(\d+(?:\.\d+)?)\s*(?:marks?|pts?|points?)\s*[\])]/i
  );
  if (marksParen) {
    marks = Number(marksParen[1]);
    clean = clean.replace(marksParen[0], "").trim();
  } else {
    const trailingMarks = clean.match(
      /[–—-]\s*(\d+(?:\.\d+)?)\s*(?:marks?|pts?|points?)\s*$/i
    );
    if (trailingMarks) {
      marks = Number(trailingMarks[1]);
      clean = clean.replace(trailingMarks[0], "").trim();
    }
  }

  const qCountParen = clean.match(
    /[\[(]\s*(\d+)\s*(?:mcqs?|questions?|qs?)\s*[\])]/i
  );
  if (qCountParen) {
    questionCount = Number(qCountParen[1]);
    clean = clean.replace(qCountParen[0], "").trim();
  }

  return {
    cleanText: clean.replace(/[:\-–—\s]+$/, "").trim(),
    marks: Number.isFinite(marks) ? marks : null,
    questionCount: Number.isFinite(questionCount) ? questionCount : null,
  };
}

function inferFormatFromText(text: string): SyllabusQuestionFormat {
  const lower = text.toLowerCase();
  const hasMcq =
    /\bmultiple[- ]choice\b|\bmcq\b|\bmcqs\b|\bobjective\b/.test(lower);
  const hasEssay = /\bessay\b|\bdissertation\b/.test(lower);
  const hasShort =
    /\bshort\s+answers?\b|\bproblem[- ]based\b|\bcase\s+study\b|\bsubjective\b/.test(
      lower
    );
  const hasPractical = /\bpractical\b|\bdrills?\b|\bclinical\b|\blab\b/.test(
    lower
  );

  if (hasMcq && (hasEssay || hasShort)) return "mixed";
  if (hasMcq) return "mcq";
  if (hasEssay && !hasShort) return "essay";
  if (hasShort && hasEssay) return "mixed";
  if (hasShort) return "subjective_short";
  if (hasPractical) return "practical";
  return "mixed";
}

function inferBloomForTopic(
  title: string,
  description: string,
  format: SyllabusQuestionFormat
): BloomLevel {
  const text = `${title} ${description}`.toLowerCase();
  if (/\bessay\b|\bwrite\b|\bstructure\b|\bcogent\b|\bsynthesis\b/.test(text)) {
    return "create";
  }
  if (format === "essay") return "create";
  if (
    /\bcritical\s+reasoning\b|\banalytical\b|\blogical\b|\bargumen|\bevaluate\b/.test(
      text
    )
  ) {
    return "analyze";
  }
  if (
    /\blegal\s+aptitude\b|\bproblem[- ]based\b|\bapplication\b|\bcase\b|\bsolving\b/.test(
      text
    ) ||
    format === "subjective_short"
  ) {
    return "apply";
  }
  if (
    /\bgeneral\s+awareness\b|\bcurrent\s+affairs\b|\bfacts?\b|\bhistory\b|\bgk\b|\bterminology\b|\bdefinitions?\b/.test(
      text
    )
  ) {
    return "remember";
  }
  if (/\breading\b|\bcomprehension\b|\bfoundation\b|\bprinciples?\b/.test(text)) {
    return "understand";
  }
  return format === "mcq" ? "understand" : "apply";
}

function summarizePartMetrics(
  partTitle: string,
  bodyLines: string[],
  tieBreakerRule: string | null
): {
  marks: number | null;
  questionCount: number | null;
  negativeMarkingPerWrong: number | null;
  negativeMarkingUnanswered: number | null;
  format: SyllabusQuestionFormat;
  isTieBreaker: boolean;
  notes: string | null;
} {
  const headerMeta = extractInlineMarksAndCount(partTitle);
  const nonBulletJoined = bodyLines
    .filter((l) => !/^\s*(?:[-*•◦▪‣]|\d{1,2}[.)]|\([a-z0-9]{1,3}\)|[a-z]\))\s+/i.test(l))
    .join(" ");
  const joined = bodyLines.join(" ");

  let marks: number | null = headerMeta.marks;
  if (marks === null) {
    const searchText = nonBulletJoined || joined;
    const maxMarksMatch = searchText.match(
      /(?:maximum|max|total)(?:\s+score)?(?:\s+of)?\s+(\d+(?:\.\d+)?)\s*marks?\b/i
    );
    const directMarksMatch = searchText.match(/\bfor\s+(\d+(?:\.\d+)?)\s*marks?\b/i);
    const simpleMarksMatch = searchText.match(/\b(\d+(?:\.\d+)?)\s*marks?\b/i);
    const chosenMarks = maxMarksMatch || directMarksMatch || simpleMarksMatch;
    if (chosenMarks) {
      // Avoid treating 0.25 negative marking deduction as total marks
      const candidate = Number(chosenMarks[1]);
      const surrounding = searchText
        .slice(
          Math.max(0, (chosenMarks.index ?? 0) - 10),
          (chosenMarks.index ?? 0) + chosenMarks[0].length + 30
        )
        .toLowerCase();
      if (!/deduct|negative|penalty/.test(surrounding) && candidate >= 1) {
        marks = candidate;
      }
    }
  }

  let questionCount: number | null = headerMeta.questionCount;
  if (questionCount === null) {
    const qMatch = joined.match(
      /\b(\d{1,4})\s+(?:multiple[- ]choice\s+questions?|mcqs?|subjective\s+questions?|questions?)\b/i
    );
    if (qMatch) {
      questionCount = Number(qMatch[1]);
    }
  }

  let negativeMarkingPerWrong: number | null = null;
  let negativeMarkingUnanswered: number | null = null;

  const wrongNegMatch = joined.match(
    /(\d+(?:\.\d+)?)\s*marks?\s+(?:shall\s+be\s+|will\s+be\s+)?deducted\s+(?:for\s+)?(?:each\s+)?wrong\s+answer([^.]*)/i
  );
  if (wrongNegMatch) {
    negativeMarkingPerWrong = Number(wrongNegMatch[1]);
    const tail = wrongNegMatch[2] || "";
    if (/unanswered|unattempted|skipped/i.test(tail)) {
      negativeMarkingUnanswered = negativeMarkingPerWrong;
    }
  } else {
    const negAlt = joined.match(
      /negative\s+marking\s*(?:of|:)?\s*-?\s*(\d+(?:\.\d+)?)/i
    );
    if (negAlt) {
      negativeMarkingPerWrong = Number(negAlt[1]);
    }
  }

  if (negativeMarkingUnanswered === null) {
    const unansMatch = joined.match(
      /(\d+(?:\.\d+)?)\s*marks?\s+(?:shall\s+be\s+|will\s+be\s+)?deducted\s+(?:for\s+)?(?:each\s+)?(?:unanswered|unattempted)/i
    );
    if (unansMatch) {
      negativeMarkingUnanswered = Number(unansMatch[1]);
    }
  }

  const format = inferFormatFromText(`${partTitle} ${joined}`);

  const shortPartKey = partTitle
    .split(/[:\-–—]/)[0]
    .replace(/\([^)]*\)/g, "")
    .trim()
    .toLowerCase();

  let isTieBreaker = false;
  if (tieBreakerRule && shortPartKey) {
    const explicitTieMatch = tieBreakerRule.match(
      /(?:marks(?:\s+obtained)?|score(?:\s+obtained)?)\s+in\s+(part\s+[a-z0-9]+|paper\s+[ivx0-9]+|section\s+[a-z0-9]+|unit\s+[0-9]+|module\s+[0-9]+)/i
    );
    if (explicitTieMatch) {
      isTieBreaker = explicitTieMatch[1].trim().toLowerCase() === shortPartKey;
    } else {
      const cleanedRule = tieBreakerRule
        .replace(/same\s+aggregate\s+score\s+of\s+[^,;.]+/i, "")
        .toLowerCase();
      isTieBreaker = cleanedRule.includes(shortPartKey);
    }
  }

  const noteBits: string[] = [];
  if (questionCount !== null && format === "mcq") {
    noteBits.push(`${questionCount} MCQs`);
  } else if (questionCount !== null) {
    noteBits.push(`${questionCount} questions`);
  } else if (format === "mixed" || format === "subjective_short") {
    noteBits.push("Subjective questions");
  }
  if (marks !== null) {
    noteBits.push(`${marks} marks`);
  }
  if (negativeMarkingPerWrong !== null) {
    noteBits.push(
      negativeMarkingUnanswered !== null
        ? `-${negativeMarkingPerWrong} wrong & -${negativeMarkingUnanswered} unanswered`
        : `-${negativeMarkingPerWrong} per wrong answer`
    );
  }
  if (isTieBreaker) {
    noteBits.push("Rank tie-breaker");
  }

  return {
    marks,
    questionCount,
    negativeMarkingPerWrong,
    negativeMarkingUnanswered,
    format,
    isTieBreaker,
    notes: noteBits.length > 0 ? noteBits.join(" · ") : null,
  };
}

function buildPartDescription(
  metrics: ReturnType<typeof summarizePartMetrics>,
  topics: SyllabusTopicBlueprint[]
): string {
  const segments: string[] = [];
  if (metrics.notes) {
    segments.push(metrics.notes);
  }
  if (topics.length > 0) {
    segments.push(`Topics: ${topics.map((t) => t.title).join(", ")}.`);
  }
  return segments.join(" — ") || "Syllabus section milestones.";
}

function splitTopicsInSection(
  lines: string[],
  partFormat: SyllabusQuestionFormat
): {
  topics: SyllabusTopicBlueprint[];
  extraPolicyNotes: string[];
} {
  const topics: SyllabusTopicBlueprint[] = [];
  const extraPolicyNotes: string[] = [];
  let inLeadInTopicList = false;

  const pushTopic = (
    rawTitle: string,
    rawDesc: string,
    explicitMarks: number | null,
    explicitQCount: number | null
  ) => {
    const cleanTitle = rawTitle.replace(/\s+/g, " ").trim();
    if (!cleanTitle || cleanTitle.length < 2) return;
    if (
      topics.some(
        (t) => t.title.toLowerCase() === cleanTitle.toLowerCase()
      )
    ) {
      return;
    }

    let topicFormat: SyllabusQuestionFormat = partFormat;
    const combinedLower = `${cleanTitle} ${rawDesc}`.toLowerCase();
    if (/\bessay\b/.test(combinedLower)) {
      topicFormat = "essay";
    } else if (
      /\bshort\s+answers?\b|\bproblem[- ]based\b/.test(combinedLower)
    ) {
      topicFormat = "subjective_short";
    } else if (/\bmcq|multiple[- ]choice/.test(combinedLower)) {
      topicFormat = "mcq";
    }

    const description =
      rawDesc.trim() ||
      (topicFormat === "mcq"
        ? `Objective practice & concept mastery for ${cleanTitle}.`
        : `Mastery & structured practice for ${cleanTitle}.`);

    topics.push({
      title: cleanTitle,
      description,
      marks: explicitMarks,
      questionCount: explicitQCount,
      format: topicFormat,
      targetBloomLevel: inferBloomForTopic(cleanTitle, description, topicFormat),
    });
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const { text: unwrapped, wasBulleted } = stripBulletPrefix(trimmed);
    const { cleanText, marks: lineMarks, questionCount: lineQCount } =
      extractInlineMarksAndCount(unwrapped);

    // Explicitly detect `Note:` / policy lines
    if (ADMIN_META_PREFIX_RE.test(unwrapped)) {
      extraPolicyNotes.push(unwrapped);
      continue;
    }

    // Check lead-in sentence ending in colon (e.g. "will consist of questions relating to the following:")
    if (
      /:$/.test(cleanText) ||
      /\bthe\s+following\s*:\s*$/i.test(unwrapped)
    ) {
      inLeadInTopicList = true;
      continue;
    }

    // Check `Topic Title: Detailed description...`
    const colonMatch = unwrapped.match(
      /^([A-Za-z0-9][A-Za-z0-9 /&(),+'’-]{1,70}):\s+(.+)$/
    );
    if (colonMatch) {
      const labelCandidate = colonMatch[1].trim();
      const bodyCandidate = colonMatch[2].trim();
      if (
        !ADMIN_META_PREFIX_RE.test(`${labelCandidate}:`) &&
        !/^(?:all\s+candidates|in\s+case\s+where|the\s+examination)/i.test(
          labelCandidate
        )
      ) {
        const meta = extractInlineMarksAndCount(labelCandidate);
        pushTopic(
          meta.cleanText,
          bodyCandidate,
          meta.marks ?? lineMarks,
          meta.questionCount ?? lineQCount
        );
        continue;
      }
    }

    // Skip administrative / scoring / tie-breaker prose
    if (ADMIN_PROSE_RE.test(unwrapped)) {
      if (
        /\b(?:tie|reservation|both\s+parts|mandatory)\b/i.test(unwrapped)
      ) {
        extraPolicyNotes.push(unwrapped);
      }
      continue;
    }

    // Check if the line looks like a sentence prose rather than a topic title
    const wordCount = cleanText.split(/\s+/).filter(Boolean).length;
    const looksLikeProseSentence =
      wordCount > 10 || (/[.?!]$/.test(cleanText) && !wasBulleted && wordCount > 6);

    if (looksLikeProseSentence) {
      if (
        /\b(?:marks|question|duration|candidate|reservation|tie)\b/i.test(
          unwrapped
        )
      ) {
        extraPolicyNotes.push(unwrapped);
      }
      continue;
    }

    // Comma or semicolon separated concise topic lists (only if bulleted or after colon lead-in)
    if (
      (inLeadInTopicList || wasBulleted) &&
      /[;,]/.test(cleanText) &&
      cleanText.split(/[;,]/).length >= 2 &&
      cleanText.split(/[;,]/).every((seg) => seg.trim().split(/\s+/).length <= 6)
    ) {
      for (const seg of cleanText.split(/[;,]/)) {
        const segMeta = extractInlineMarksAndCount(seg.trim());
        if (segMeta.cleanText) {
          pushTopic(
            segMeta.cleanText,
            "",
            segMeta.marks,
            segMeta.questionCount
          );
        }
      }
      continue;
    }

    if (inLeadInTopicList || wasBulleted || wordCount <= 8) {
      pushTopic(cleanText, "", lineMarks, lineQCount);
    }
  }

  return { topics, extraPolicyNotes };
}

function distributeTopicWeights(part: SyllabusPartBlueprint): SyllabusPartBlueprint {
  if (part.topics.length === 0) return part;

  const explicitSum = part.topics.reduce(
    (sum, t) => sum + (typeof t.marks === "number" ? t.marks : 0),
    0
  );

  const effectivePartMarks =
    typeof part.marks === "number" && part.marks > 0
      ? part.marks
      : explicitSum > 0
        ? explicitSum
        : null;

  if (!effectivePartMarks) return part;

  const unallocated = part.topics.filter(
    (t) => t.marks === null || t.marks === undefined
  );
  if (unallocated.length === 0) {
    return { ...part, marks: effectivePartMarks };
  }

  const remainingMarks = Math.max(0, effectivePartMarks - explicitSum);
  const perTopic =
    unallocated.length > 0 && remainingMarks > 0
      ? Math.round((remainingMarks / unallocated.length) * 10) / 10
      : null;

  return {
    ...part,
    marks: effectivePartMarks,
    topics: part.topics.map((t) => ({
      ...t,
      marks:
        typeof t.marks === "number" && t.marks > 0 ? t.marks : perTopic,
    })),
  };
}

export function parseSyllabusDeterministic(
  rawText: string,
  options?: Pick<ParseSyllabusOptions, "subjectTitle" | "subjectObjective">
): SyllabusBlueprint {
  const normalized = normalizeWhitespace(rawText);
  const now = new Date().toISOString();

  if (!normalized) {
    return {
      examName: options?.subjectTitle || null,
      durationMinutes: null,
      totalMarks: null,
      tieBreakerRule: null,
      eligibilityOrPolicyNotes: [],
      parts: [],
      parsedAt: now,
      parserMode: "deterministic",
    };
  }

  // Extract exam-level metadata
  let examName: string | null = null;
  const acronymMatch = normalized.match(/\(([A-Z][A-Za-z0-9-]{2,20})\)/);
  if (acronymMatch) {
    examName = acronymMatch[1].trim();
  } else if (options?.subjectObjective?.trim()) {
    examName = options.subjectObjective.trim();
  }

  let durationMinutes: number | null = null;
  const minMatch = normalized.match(
    /(?:duration\s+(?:of\s+)?|time\s*(?:allotted|limit)?\s*[:\-]?\s*)(\d{1,4})\s*(?:minutes|mins?)\b/i
  );
  if (minMatch) {
    durationMinutes = Number(minMatch[1]);
  } else {
    const hrMatch = normalized.match(
      /(?:duration\s+(?:of\s+)?|time\s*(?:allotted|limit)?\s*[:\-]?\s*)(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i
    );
    if (hrMatch) {
      durationMinutes = Math.round(Number(hrMatch[1]) * 60);
    }
  }

  let tieBreakerRule: string | null = null;
  const sentences = normalized.split(/(?<=[.!?])\s+|\n+/);
  for (const s of sentences) {
    if (/\btie[- ]break|\bbreak\s+the\s+tie|\bsame\s+aggregate\s+score\b/i.test(s)) {
      tieBreakerRule = s.trim();
      break;
    }
  }

  const lines = normalized.split("\n");
  const preambleLines: string[] = [];
  const rawSections: { title: string; subtitle: string; lines: string[] }[] = [];
  let currentSection: { title: string; subtitle: string; lines: string[] } | null =
    null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Ignore generic title "Syllabus"
    if (/^#{0,3}\s*syllabus\s*$/i.test(trimmed)) {
      continue;
    }

    const secMatch = trimmed.match(SECTION_HEADING_RE);
    if (secMatch) {
      const kind = (secMatch[1] || secMatch[4] || "").trim();
      const code = (secMatch[2] || secMatch[5] || "").trim();
      const sub = (secMatch[3] || secMatch[6] || "").trim();
      const capKind = kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
      const codeNorm =
        code.length <= 3 && /^[a-z0-9]+$/i.test(code)
          ? code.toUpperCase()
          : code;
      const baseTitle = `${capKind} ${codeNorm}`;
      currentSection = {
        title: sub ? `${baseTitle} — ${sub}` : baseTitle,
        subtitle: sub,
        lines: [],
      };
      rawSections.push(currentSection);
      continue;
    }

    // Markdown `##` heading fallback when there are no Part/Unit prefixes
    const mdMatch = trimmed.match(/^#{1,3}\s+(.+)$/);
    if (mdMatch && rawSections.length > 0) {
      const headingText = mdMatch[1].trim();
      if (!/^syllabus$/i.test(headingText)) {
        currentSection = {
          title: headingText,
          subtitle: "",
          lines: [],
        };
        rawSections.push(currentSection);
        continue;
      }
    }

    if (currentSection) {
      currentSection.lines.push(trimmed);
    } else {
      preambleLines.push(trimmed);
    }
  }

  const policyNotes: string[] = [];
  const pushUniquePolicyNote = (note: string) => {
    const cleaned = note.trim();
    if (!cleaned || cleaned === tieBreakerRule) return;
    if (!policyNotes.some((p) => p.toLowerCase() === cleaned.toLowerCase())) {
      policyNotes.push(cleaned);
    }
  };

  for (const pl of preambleLines) {
    if (ADMIN_META_PREFIX_RE.test(pl) || /\battempt\s+both\s+parts\b/i.test(pl)) {
      pushUniquePolicyNote(pl);
    }
  }

  // Fallback if user pasted bullets/topics without explicit "Part A" / "Unit 1" headings
  if (rawSections.length === 0) {
    const fallbackTitle = options?.subjectTitle?.trim()
      ? `${options.subjectTitle.trim()} — Core Syllabus`
      : "Core Syllabus";
    rawSections.push({
      title: fallbackTitle,
      subtitle: "",
      lines: lines.filter((l) => !/^#{0,3}\s*syllabus\s*$/i.test(l.trim())),
    });
  }

  const parts: SyllabusPartBlueprint[] = [];

  for (const sec of rawSections) {
    const metrics = summarizePartMetrics(
      `${sec.title} ${sec.subtitle}`,
      sec.lines,
      tieBreakerRule
    );
    const { topics, extraPolicyNotes } = splitTopicsInSection(
      sec.lines,
      metrics.format
    );
    for (const note of extraPolicyNotes) {
      pushUniquePolicyNote(note);
    }

    // Enhance Part title slightly with concise descriptor when helpful
    let partTitle = sec.title;
    if (!/[:\-–—]/.test(partTitle)) {
      if (metrics.format === "mcq" && metrics.questionCount) {
        partTitle = `${sec.title} (Objective · ${metrics.questionCount} MCQs)`;
      } else if (
        metrics.format === "subjective_short" ||
        (metrics.format === "mixed" && !metrics.questionCount)
      ) {
        partTitle = `${sec.title} (Subjective${metrics.marks ? ` · ${metrics.marks} Marks` : ""})`;
      } else if (metrics.marks) {
        partTitle = `${sec.title} (${metrics.marks} Marks)`;
      }
    }

    const part: SyllabusPartBlueprint = distributeTopicWeights({
      title: partTitle,
      description: buildPartDescription(metrics, topics),
      marks: metrics.marks,
      questionCount: metrics.questionCount,
      negativeMarkingPerWrong: metrics.negativeMarkingPerWrong,
      negativeMarkingUnanswered: metrics.negativeMarkingUnanswered,
      format: metrics.format,
      isTieBreaker: metrics.isTieBreaker,
      notes: metrics.notes,
      topics,
    });

    parts.push(part);
  }

  const explicitTotalMatch = normalized.match(
    /\btotal\s+(?:of\s+)?(\d+(?:\.\d+)?)\s*marks?\b/i
  );
  const sumPartMarks = parts.reduce(
    (sum, p) => sum + (typeof p.marks === "number" ? p.marks : 0),
    0
  );
  const totalMarks = explicitTotalMatch
    ? Number(explicitTotalMatch[1])
    : sumPartMarks > 0
      ? sumPartMarks
      : null;

  return {
    examName,
    durationMinutes,
    totalMarks,
    tieBreakerRule,
    eligibilityOrPolicyNotes: policyNotes,
    parts,
    parsedAt: now,
    parserMode: "deterministic",
  };
}

function tryParseJsonSafe<T>(raw: string): T | null {
  const trimmed = raw.trim();
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(stripped) as T;
  } catch {
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(stripped.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

const VALID_FORMATS = new Set<SyllabusQuestionFormat>([
  "mcq",
  "subjective_short",
  "essay",
  "mixed",
  "practical",
]);

function normalizeBlueprintShape(
  candidate: Partial<SyllabusBlueprint>,
  fallback: SyllabusBlueprint,
  parserMode: "deterministic" | "ai_refined"
): SyllabusBlueprint {
  if (!Array.isArray(candidate.parts) || candidate.parts.length === 0) {
    return fallback;
  }

  const normalizedParts: SyllabusPartBlueprint[] = [];
  for (const p of candidate.parts.slice(0, 12)) {
    if (!p || typeof p.title !== "string" || !p.title.trim()) continue;
    const fmt: SyllabusQuestionFormat =
      p.format && VALID_FORMATS.has(p.format) ? p.format : "mixed";

    const topics: SyllabusTopicBlueprint[] = Array.isArray(p.topics)
      ? p.topics
          .filter(
            (t): t is SyllabusTopicBlueprint =>
              Boolean(t && typeof t.title === "string" && t.title.trim())
          )
          .slice(0, 20)
          .map((t) => {
            const tFmt: SyllabusQuestionFormat =
              t.format && VALID_FORMATS.has(t.format) ? t.format : fmt;
            const bloom: BloomLevel = isValidBloomLevel(t.targetBloomLevel)
              ? t.targetBloomLevel
              : inferBloomForTopic(t.title, t.description || "", tFmt);
            return {
              title: t.title.trim(),
              description: (t.description || "").trim(),
              marks:
                typeof t.marks === "number" && Number.isFinite(t.marks)
                  ? t.marks
                  : null,
              questionCount:
                typeof t.questionCount === "number" &&
                Number.isFinite(t.questionCount)
                  ? t.questionCount
                  : null,
              format: tFmt,
              targetBloomLevel: bloom,
              subtopics: Array.isArray(t.subtopics)
                ? t.subtopics.filter((s) => typeof s === "string" && s.trim())
                : undefined,
              notes: typeof t.notes === "string" ? t.notes.trim() || null : null,
            };
          })
      : [];

    const part = distributeTopicWeights({
      title: p.title.trim(),
      description: (p.description || "").trim() || fallback.parts[0]?.description || "",
      marks:
        typeof p.marks === "number" && Number.isFinite(p.marks) ? p.marks : null,
      questionCount:
        typeof p.questionCount === "number" && Number.isFinite(p.questionCount)
          ? p.questionCount
          : null,
      negativeMarkingPerWrong:
        typeof p.negativeMarkingPerWrong === "number" &&
        Number.isFinite(p.negativeMarkingPerWrong)
          ? p.negativeMarkingPerWrong
          : null,
      negativeMarkingUnanswered:
        typeof p.negativeMarkingUnanswered === "number" &&
        Number.isFinite(p.negativeMarkingUnanswered)
          ? p.negativeMarkingUnanswered
          : null,
      format: fmt,
      isTieBreaker: Boolean(p.isTieBreaker),
      notes: typeof p.notes === "string" ? p.notes.trim() || null : null,
      topics,
    });

    normalizedParts.push(part);
  }

  if (normalizedParts.length === 0) return fallback;

  const partMarksSum = normalizedParts.reduce(
    (s, p) => s + (typeof p.marks === "number" ? p.marks : 0),
    0
  );

  return {
    examName:
      typeof candidate.examName === "string" && candidate.examName.trim()
        ? candidate.examName.trim()
        : fallback.examName,
    durationMinutes:
      typeof candidate.durationMinutes === "number" &&
      Number.isFinite(candidate.durationMinutes)
        ? candidate.durationMinutes
        : fallback.durationMinutes,
    totalMarks:
      typeof candidate.totalMarks === "number" &&
      Number.isFinite(candidate.totalMarks)
        ? candidate.totalMarks
        : partMarksSum > 0
          ? partMarksSum
          : fallback.totalMarks,
    tieBreakerRule:
      typeof candidate.tieBreakerRule === "string" &&
      candidate.tieBreakerRule.trim()
        ? candidate.tieBreakerRule.trim()
        : fallback.tieBreakerRule,
    eligibilityOrPolicyNotes:
      Array.isArray(candidate.eligibilityOrPolicyNotes) &&
      candidate.eligibilityOrPolicyNotes.length > 0
        ? candidate.eligibilityOrPolicyNotes.filter(
            (n): n is string => typeof n === "string" && n.trim().length > 0
          )
        : fallback.eligibilityOrPolicyNotes,
    parts: normalizedParts,
    parsedAt: new Date().toISOString(),
    parserMode,
  };
}

export async function parseSyllabusText(
  rawText: string,
  options?: ParseSyllabusOptions
): Promise<SyllabusBlueprint> {
  const deterministic = parseSyllabusDeterministic(rawText, options);
  if (
    !options?.useAi ||
    !rawText.trim() ||
    !(await hasConfiguredApiKey())
  ) {
    return deterministic;
  }

  try {
    const systemInstruction = `You are a curriculum & exam-pattern architect.
Convert a raw syllabus or exam pattern into a structured hierarchical SyllabusBlueprint JSON:
1. Top-level exam metadata (examName, durationMinutes, totalMarks, tieBreakerRule, eligibilityOrPolicyNotes).
2. "parts": Major sections/papers/parts (e.g. Part A, Part B, Module 1). Each part has marks, questionCount, negativeMarkingPerWrong, negativeMarkingUnanswered, format ("mcq"|"subjective_short"|"essay"|"mixed"|"practical"), isTieBreaker, notes.
3. Inside each part, "topics": Every distinct trackable study topic/skill (do NOT turn exam admin rules like tie-breakers or reservation policies into study topics!). Estimate balanced topic marks within weighted parts when individual topic marks are not stated. Set targetBloomLevel in remember|understand|apply|analyze|evaluate|create.`;

    const rawAi = await completeStructuredJson({
      systemInstruction,
      prompt: `Subject Title: ${options.subjectTitle || "Study Subject"}\nObjective: ${options.subjectObjective || ""}\n\nSyllabus Text:\n${rawText.trim().slice(0, 12000)}`,
      jsonDescription: `{
  "examName": "string|null",
  "durationMinutes": number|null,
  "totalMarks": number|null,
  "tieBreakerRule": "string|null",
  "eligibilityOrPolicyNotes": ["string"],
  "parts": [{
    "title": "string",
    "description": "string",
    "marks": number|null,
    "questionCount": number|null,
    "negativeMarkingPerWrong": number|null,
    "negativeMarkingUnanswered": number|null,
    "format": "mcq"|"subjective_short"|"essay"|"mixed"|"practical",
    "isTieBreaker": boolean,
    "notes": "string|null",
    "topics": [{
      "title": "string",
      "description": "string",
      "marks": number|null,
      "questionCount": number|null,
      "format": "mcq"|"subjective_short"|"essay"|"mixed"|"practical",
      "targetBloomLevel": "remember"|"understand"|"apply"|"analyze"|"evaluate"|"create"
    }]
  }]
}`,
      temperature: 0.15,
    });

    const parsed = tryParseJsonSafe<Partial<SyllabusBlueprint>>(rawAi);
    if (!parsed) return deterministic;
    return normalizeBlueprintShape(parsed, deterministic, "ai_refined");
  } catch {
    return deterministic;
  }
}

export function parseSyllabusBlueprintJson(
  rawJson: string | null | undefined
): SyllabusBlueprint | null {
  if (!rawJson || !rawJson.trim()) return null;
  try {
    const parsed = JSON.parse(rawJson) as Partial<SyllabusBlueprint>;
    if (!parsed || !Array.isArray(parsed.parts)) return null;
    return parsed as SyllabusBlueprint;
  } catch {
    return null;
  }
}
