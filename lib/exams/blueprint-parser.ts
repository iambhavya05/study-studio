import type { MilestoneBadgeType } from "@/types/study-studio-v6";

export interface BlueprintDateMilestone {
  title: string;
  event_date: string;
  date_end: string | null;
  badge_type: MilestoneBadgeType;
  stage_index: number;
}

/**
 * Returns true only when oral/interview/viva is mentioned positively (not negated like "Interview: None").
 */
export function hasPositiveOralCue(text: string): boolean {
  const lower = text.toLowerCase();
  const re =
    /\b(?:interview|viva|personality\s+test|oral\s+board|panel\s+defense)\b/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(lower)) !== null) {
    const idx = match.index;
    const endIdx = idx + match[0].length;
    const beforeClause =
      lower
        .slice(Math.max(0, idx - 60), idx)
        .split(/[.!?\n;,]/)
        .pop() ?? "";
    const afterClause =
      lower
        .slice(endIdx, Math.min(lower.length, endIdx + 45))
        .split(/[.!?\n;,]/)
        .shift() ?? "";
    const negatedBefore =
      /\b(?:no|not|without|zero|nil|none|neither|eliminat\w*|remov\w*|drop\w*|skip\w*|waiv\w*)\b/.test(
        beforeClause
      );
    const negatedAfter =
      /^\s*(?:[:\-–—]\s*)?(?:none|nil|n\/?a|not\s+(?:applicable|required|needed|included|held|conducted)|0(?:\s*(?:marks?|%|percent))?|absent|removed|waived)\b/.test(
        afterClause
      );
    if (!negatedBefore && !negatedAfter) {
      return true;
    }
  }
  return false;
}

const MONTH_NAME_TO_NUM: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function toValidatedIsoDate(
  year: number,
  month: number,
  day: number
): string | null {
  if (
    year < 2000 ||
    year > 2099 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Extracts normalized YYYY-MM-DD dates from ISO and natural-language English formats.
 */
export function extractDatesFromText(text: string): string[] {
  const indexed: Array<{ index: number; iso: string }> = [];

  const pushUniqueDate = (index: number, iso: string | null) => {
    if (!iso) return;
    if (!indexed.some((x) => x.iso === iso)) {
      indexed.push({ index, iso });
    }
  };

  for (const m of text.matchAll(
    /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g
  )) {
    pushUniqueDate(
      m.index ?? 0,
      toValidatedIsoDate(Number(m[1]), Number(m[2]), Number(m[3]))
    );
  }

  for (const m of text.matchAll(
    /\b(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[\s,/-]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:[\s,]+)(20\d{2})\b/gi
  )) {
    const mon = MONTH_NAME_TO_NUM[m[2].toLowerCase()];
    if (mon) {
      pushUniqueDate(
        m.index ?? 0,
        toValidatedIsoDate(Number(m[3]), mon, Number(m[1]))
      );
    }
  }

  for (const m of text.matchAll(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?(?:[\s,]+)(20\d{2})\b/gi
  )) {
    const mon = MONTH_NAME_TO_NUM[m[1].toLowerCase()];
    if (mon) {
      pushUniqueDate(
        m.index ?? 0,
        toValidatedIsoDate(Number(m[3]), mon, Number(m[2]))
      );
    }
  }

  for (const m of text.matchAll(
    /\b(0?[1-9]|[12]\d|3[01])[\/\-](0?[1-9]|1[0-2])[\/\-](20\d{2})\b/g
  )) {
    pushUniqueDate(
      m.index ?? 0,
      toValidatedIsoDate(Number(m[3]), Number(m[2]), Number(m[1]))
    );
  }

  return indexed
    .sort((a, b) => a.index - b.index)
    .map((x) => x.iso)
    .slice(0, 12);
}

/**
 * Maps explicit natural-language timeline cues (deadlines, admit cards, exam dates) into milestones.
 */
export function extractOfficialDateMilestones(
  text: string
): BlueprintDateMilestone[] {
  const milestones: BlueprintDateMilestone[] = [];
  const seen = new Set<string>();
  const lines = text
    .split(/[\n.!?;]+/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 8);

  for (const line of lines) {
    const dates = extractDatesFromText(line);
    if (dates.length === 0) continue;
    const lower = line.toLowerCase();
    let title: string | null = null;
    let badge: MilestoneBadgeType = "official";

    if (
      /\b(last\s*date|deadlines?|clos(?:e|es|ed|ing)|end\s*date|submi(?:t|ts|tted|tting|ssion))\b/.test(
        lower
      ) &&
      /\b(applications?|registrations?|forms?|apply(?:ing)?)\b/.test(lower)
    ) {
      title = "Application Window Closes";
    } else if (
      /\b(applications?|registrations?|apply(?:ing)?)\b/.test(lower) &&
      /\b(open(?:s|ed|ing)?|start(?:s|ed|ing)?|begin(?:s|ning)?|commenc(?:e|es|ed|ing)|releas(?:e|es|ed))\b/.test(
        lower
      )
    ) {
      title = "Application Window Opens";
    } else if (/\b(admit\s*card|hall\s*ticket|call\s*letter)\b/.test(lower)) {
      title = "Admit Card / Hall Ticket";
      badge = "expected";
    } else if (
      /\b(result|merit\s*list|rank\s*list|scorecard)\b/.test(lower)
    ) {
      title = "Expected Result / Merit List";
      badge = "expected";
    } else if (
      /\b(exam\s*date|test\s*date|conducted\s*on|scheduled\s*on|examination)\b/.test(
        lower
      )
    ) {
      title = "Official Exam Date";
    }

    if (title) {
      const eventDate = dates[dates.length - 1];
      const key = `${title}:${eventDate}`;
      if (!seen.has(key)) {
        seen.add(key);
        milestones.push({
          title,
          event_date: eventDate,
          date_end: null,
          badge_type: badge,
          stage_index: 0,
        });
      }
    }
  }

  return milestones.slice(0, 6);
}

const ADMIN_NOISE_CURRENCY_RE =
  /(?:^|[\s|(])(?:rs\.?|inr|₹)\s*[\d,]+/i;

const ADMIN_NOISE_KEYWORD_RE =
  /\b(?:application\s+fee|admission\s+fee|tuition\s+and\s+facilities|hostel(?:\s+fee)?|off-?campus\s+housing|refundable\s+(?:security\s+)?deposit|security\s+deposit|paying\s+in\s+instal?ments?|instal?ments?\s*\|\s*not\s+allowed|pm-?vidyalaxmi|loan\s+scheme|convocation\s+and\s+certificate\s+fees?|seats,\s*fees\s+and\s+financial\s+aid|published\s+fee\s+for|passport[- ]size\s+photograph|recent,\s*clear,\s*front-facing|black\s+ink\s+on\s+white\s+paper|within\s+the\s+portal'?s?\s+size\s+limit|upload\s+(?:the\s+)?(?:photograph|photo|signature)|photo\s+and\s+signature|photograph,\s*signature|scanned\s+to\s+the\s+portal|bonafide\s+certificate|category\s+certificates?|aadhaar,\s*passport|driving\s+licence\s+or\s+voter\s+id|class\s+x\s+and\s+xii|undergraduate\s+mark\s*sheets?|certificate\s+format|neft|rtgs|dd\s+in\s+favour)\b/i;

const EXAM_PATTERN_KEEP_RE =
  /\b(?:negative\s+marking|deducted\s+for\s+each\s+wrong|unanswered|question\s+paper|marks?\s*(?:per\s+question|weight)|part\s+[a-z0-9]+|stage\s+[0-9ivx]+)\b/i;

/**
 * Strips fee tables, bank/instalment notices, hostel charges, and portal upload/certificate
 * boilerplate while preserving exam structure, scoring rules, and key date lines.
 */
export function stripAdministrativeNoiseLines(text: string): string {
  const kept: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      kept.push("");
      continue;
    }
    const hasCurrency = ADMIN_NOISE_CURRENCY_RE.test(line);
    const hasNoiseKeyword = ADMIN_NOISE_KEYWORD_RE.test(line);
    const isImportantExamLine = !hasCurrency && EXAM_PATTERN_KEEP_RE.test(line);

    if ((hasCurrency || hasNoiseKeyword) && !isImportantExamLine) {
      continue;
    }
    kept.push(rawLine);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Detects explicit ~12-month / past-year current affairs coverage window cues.
 */
export function hasAnnualCaWindowCue(text: string): boolean {
  return /\b(?:(?:past|last|roughly|about|around|preceding|previous|for)?\s*(?:12|twelve)\s*[-]?\s*months?(?:\s+(?:before|prior|preceding|of\s+(?:news|events|current\s+affairs)|leading\s+up))?|one\s+year\s+(?:prior|before|preceding|leading\s+up)|(?:past|last)\s+year(?:'s)?\s+(?:news|events|current\s+affairs|developments)|annual\s+current\s+affairs)\b/i.test(
    text
  );
}

const CA_THEME_MATCHERS: Array<{ label: string; pattern: RegExp }> = [
  {
    label: "Courts & Constitutional",
    pattern:
      /\b(?:supreme\s+court|high\s+court|constitutional|judg(?:e)?ments?|judicial|tribunal)\b/i,
  },
  {
    label: "Bills & Laws",
    pattern:
      /\b(?:bills?|amendments?|new\s+laws?|legislat(?:ion|ive)|statutes?|parliament|ordinance)\b/i,
  },
  {
    label: "Policy & Governance",
    pattern:
      /\b(?:policy|governance|government\s+schemes?|federalism|public\s+policy|regulation)\b/i,
  },
  {
    label: "Economy & Finance",
    pattern:
      /\b(?:economy|economic|fiscal|monetary|budget|banking|inflation|trade|finance)\b/i,
  },
  {
    label: "Environment & Climate",
    pattern:
      /\b(?:environment|climate|ecology|biodiversity|conservation|sustainability)\b/i,
  },
  {
    label: "Science & Technology",
    pattern:
      /\b(?:science|technology|sci-?tech|artificial\s+intelligence|space|biotech|cyber|digital)\b/i,
  },
  {
    label: "International Affairs",
    pattern:
      /\b(?:international|foreign\s+policy|diplomacy|geopolitic|treat(?:y|ies)|global\s+affairs|united\s+nations)\b/i,
  },
  {
    label: "Culture & Society",
    pattern:
      /\b(?:culture|society|social\s+issues|heritage|gender|people,\s*culture)\b/i,
  },
];

/**
 * Detects recurring topical current affairs cues directly from extracted text.
 */
export function extractCaThemesFromText(text: string): string[] {
  const found: string[] = [];
  for (const item of CA_THEME_MATCHERS) {
    if (item.pattern.test(text)) {
      found.push(item.label);
    }
  }
  return found.slice(0, 7);
}

/**
 * Extracts up to 3 concise universal scope/preparation constraints without exam hardcoding.
 */
export function extractUniversalScopeNotes(
  text: string,
  totalPrepDays?: number
): string[] {
  const notes: string[] = [];

  if (
    /\b(?:no\s+prior\s+(?:knowledge|legal|domain|technical|subject)\s+(?:of|required|expected|assumed)|does\s+not\s+(?:assume|expect|require)\s+prior\s+(?:knowledge|background)|needs?\s+no\s+prior\s+knowledge|expects?\s+no\s+prior\s+knowledge)\b/i.test(
      text
    )
  ) {
    notes.push(
      "No prior domain prerequisite required (rule/facts self-contained)"
    );
  }

  if (
    /\b(?:without|no|fixes?\s+no|does\s+not\s+(?:fix|specify|assign|publish))\s+(?:exact\s+|fixed\s+|equal\s+)?(?:area|section|topic|subject)?\s*(?:weights?|weightage|split|number\s+per\s+area)\b/i.test(
      text
    ) ||
    /\b(?:fixed\s+(?:area\s+)?weights?\s*(?:are\s+)?not\s+(?:specified|fixed)|mixed[- ](?:skill|area)|blended\s+passages?|passages?\s+(?:blend|mix(?:ed)?)|mix(?:ed)?\s+(?:the\s+)?(?:three\s+|multiple\s+)?(?:areas?|skills?|subjects?)\s+(?:inside|within)\s+passages?)\b/i.test(
      text
    )
  ) {
    notes.push("Mixed-skill passages (fixed area weights not specified)");
  }

  if (
    /\b(?:final\s+(?:week|month)|add\s+nothing\s+new|avoid\s+new\s+books|taper|light\s+revision\s+and\s+rest)\b/i.test(
      text
    ) ||
    (typeof totalPrepDays === "number" && totalPrepDays >= 60)
  ) {
    notes.push("Final week / taper buffer: avoid new books in final month");
  }

  return notes.slice(0, 3);
}
