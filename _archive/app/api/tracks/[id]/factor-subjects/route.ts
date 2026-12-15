import { NextRequest, NextResponse } from "next/server";
import {
  createSubject,
  getDb,
  getSubject,
  listSubjects,
  newId,
  nowIso,
} from "@/lib/db";
import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { isValidDomain } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import type { DomainCategory, Subject } from "@/lib/types";
import type {
  GoalTrack,
  TrackSubjectLink,
  WorkDeliverable,
} from "@/types/study-studio-v6";

interface ProposedModule {
  title: string;
  objective: string;
  domain_category: DomainCategory;
  role_label: string;
  weight: number;
  matched_existing_subject_id: string | null;
  matched_existing_subject_title: string | null;
  match_reason: string | null;
  action: "link_existing" | "create_new";
}

interface ProposedDeliverable {
  title: string;
  description: string;
  required_module_titles: string[];
  required_subject_ids: string[];
  due_date: string | null;
}

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "build",
  "by",
  "create",
  "deliver",
  "design",
  "develop",
  "ensure",
  "for",
  "from",
  "how",
  "implement",
  "in",
  "into",
  "is",
  "it",
  "launch",
  "make",
  "must",
  "need",
  "needs",
  "of",
  "on",
  "or",
  "our",
  "project",
  "should",
  "system",
  "that",
  "the",
  "their",
  "this",
  "to",
  "under",
  "using",
  "with",
  "within",
  "work",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim()) as T;
      } catch {
        // continue
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseConfigJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function findMatchingExistingSubject(
  title: string,
  objective: string,
  existingSubjects: Subject[]
): { subject: Subject; score: number; reason: string } | null {
  const queryNorm = title.trim().toLowerCase();
  const queryTokens = new Set(tokenize(`${title} ${objective}`));
  if (queryTokens.size === 0 && !queryNorm) return null;

  let best: { subject: Subject; score: number; reason: string } | null = null;
  for (const subj of existingSubjects) {
    const subjTitleNorm = subj.title.trim().toLowerCase();
    if (subjTitleNorm === queryNorm) {
      return {
        subject: subj,
        score: 1,
        reason: `Exact title match with existing subject "${subj.title}".`,
      };
    }

    const subjTokens = new Set(tokenize(`${subj.title} ${subj.objective}`));
    if (subjTokens.size === 0) continue;

    let overlap = 0;
    const shared: string[] = [];
    for (const tok of queryTokens) {
      if (subjTokens.has(tok)) {
        overlap += 1;
        shared.push(tok);
      }
    }

    const titleContains =
      (subjTitleNorm.length >= 4 && queryNorm.includes(subjTitleNorm)) ||
      (queryNorm.length >= 4 && subjTitleNorm.includes(queryNorm));

    const unionSize = new Set([...queryTokens, ...subjTokens]).size;
    const jaccard = unionSize > 0 ? overlap / unionSize : 0;
    const coverage = queryTokens.size > 0 ? overlap / queryTokens.size : 0;
    const score = Math.max(jaccard, coverage * 0.85, titleContains ? 0.72 : 0);

    if (score >= 0.34 && (!best || score > best.score)) {
      best = {
        subject: subj,
        score,
        reason: titleContains
          ? `Title closely matches "${subj.title}".`
          : `Shared concepts (${shared.slice(0, 4).join(", ")}) with "${subj.title}".`,
      };
    }
  }
  return best;
}

function detectDomainsInText(text: string): {
  primary: DomainCategory;
  hasLegal: boolean;
  hasMedical: boolean;
  hasInfra: boolean;
  hasNarrative: boolean;
} {
  const lower = text.toLowerCase();
  const countMatches = (re: RegExp) => (lower.match(re) || []).length;

  const infraScore = countMatches(
    /\b(api|architecture|backend|cache|cloud|code|consensus|data|database|deploy|distributed|docker|engineering|frontend|infra|kubernetes|latency|ml|model|network|pipeline|postgres|python|queue|react|reliability|scale|schema|security|server|service|sql|system|testing|throughput|typescript|rust|go)\b/g
  );
  const legalScore = countMatches(
    /\b(audit|clause|compliance|consent|contract|copyright|gdpr|governance|hipaa|legal|liability|licensing|policy|privacy|regulation|regulatory|risk|sla|soc2|statute)\b/g
  );
  const medicalScore = countMatches(
    /\b(anatomy|biochem|biology|clinical|diagnosis|drug|epidemiology|health|hospital|medical|patient|pathology|pharma|physiology|protocol|safety|symptom|therapy|triage)\b/g
  );
  const motorScore = countMatches(
    /\b(athlete|biomechanics|drill|exercise|form|kinesiology|motor|posture|rehab|sport|technique|training)\b/g
  );
  const fashionScore = countMatches(
    /\b(apparel|aesthetic|color|fabric|fashion|grooming|skincare|style|styling|wardrobe)\b/g
  );
  const storyScore = countMatches(
    /\b(argument|communication|ethics|ethos|framing|leadership|narrative|negotiation|persuasion|philosophy|rhetoric|story|thesis|writing)\b/g
  );

  const pairs: Array<[DomainCategory, number]> = [
    ["infra", infraScore],
    ["legal", legalScore],
    ["medical", medicalScore],
    ["motor_skills_sports", motorScore],
    ["grooming_fashion", fashionScore],
    ["philosophical_stories", storyScore],
  ];
  pairs.sort((a, b) => b[1] - a[1]);
  const primary: DomainCategory = pairs[0][1] > 0 ? pairs[0][0] : "infra";

  return {
    primary,
    hasInfra: infraScore > 0,
    hasLegal: legalScore > 0,
    hasMedical: medicalScore > 0,
    hasNarrative: storyScore > 0,
  };
}

function extractFocusPhrases(text: string): string[] {
  const rawSegments = text
    .split(/[,;\n]+|\band\b|\bwith\b|\busing\b|->|\+/i)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= 4 && s.length <= 72);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const seg of rawSegments) {
    const clean = seg.replace(/^[.\-•*\d)\s]+/, "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(clean);
    if (unique.length >= 6) break;
  }
  return unique;
}

function toTitleCaseShort(text: string, maxLen = 58): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1).trimEnd()}…`;
}

function deterministicFactorObjective(params: {
  trackTitle: string;
  objectiveStatement: string;
  constraints: string;
  additionalContext: string;
  targetDate: string | null;
  existingSubjects: Subject[];
}): {
  summary: string;
  modules: ProposedModule[];
  deliverables: ProposedDeliverable[];
} {
  const combinedText = [
    params.trackTitle,
    params.objectiveStatement,
    params.constraints,
    params.additionalContext,
  ]
    .filter(Boolean)
    .join(". ");

  const domains = detectDomainsInText(combinedText);
  const focusPhrases = extractFocusPhrases(
    `${params.objectiveStatement}. ${params.additionalContext}`
  );
  const coreTopicSummary =
    focusPhrases.slice(0, 2).join(" & ") ||
    toTitleCaseShort(params.objectiveStatement || params.trackTitle, 46);

  const rawPillars: Array<{
    title: string;
    objective: string;
    domain_category: DomainCategory;
    role_label: string;
    weight: number;
  }> = [];

  // Pillar 1: Core domain mechanics & first principles
  rawPillars.push({
    title: toTitleCaseShort(`Core Foundations: ${coreTopicSummary}`, 64),
    objective: `Master first-principles mechanics, mental models, and core design patterns needed for: ${params.objectiveStatement || params.trackTitle}.`,
    domain_category: domains.primary,
    role_label: "core",
    weight: 1.5,
  });

  // Pillar 2: Explicit constraints, edge cases & failure modes
  rawPillars.push({
    title: params.constraints
      ? toTitleCaseShort(`Constraints & Failure Modes: ${params.constraints}`, 64)
      : "Edge Cases, Reliability & Verification Theory",
    objective: params.constraints
      ? `Analyze hard constraints (${params.constraints}), failure modes, trade-offs, and verification criteria before execution.`
      : `Identify edge cases, bottlenecks, trade-offs, and acceptance verification checks for ${params.trackTitle}.`,
    domain_category: domains.primary,
    role_label: "prerequisite",
    weight: 1.25,
  });

  // Pillar 3: Cross-cutting legal/compliance or clinical safety or secondary focus
  if (domains.hasLegal && domains.primary !== "legal") {
    rawPillars.push({
      title: "Regulatory, Compliance & Governance Frameworks",
      objective: `Master statutory, privacy, audit, and contractual requirements constraining ${params.trackTitle}.`,
      domain_category: "legal",
      role_label: "prerequisite",
      weight: 1.1,
    });
  } else if (domains.hasMedical && domains.primary !== "medical") {
    rawPillars.push({
      title: "Clinical Mechanisms & Patient Safety Guardrails",
      objective: `Verify biological/clinical safety principles, contraindications, and escalation thresholds for ${params.trackTitle}.`,
      domain_category: "medical",
      role_label: "prerequisite",
      weight: 1.1,
    });
  } else if (focusPhrases.length >= 3) {
    rawPillars.push({
      title: toTitleCaseShort(`Applied Module: ${focusPhrases[2]}`, 64),
      objective: `Build verified mastery of ${focusPhrases[2]} and integrate it cleanly into ${params.trackTitle}.`,
      domain_category: domains.primary,
      role_label: "core",
      weight: 1.0,
    });
  }

  // Pillar 4: Execution, integration & validation playbook
  rawPillars.push({
    title: "Execution Architecture & Validation Playbook",
    objective: `Synthesize end-to-end implementation, testing rubrics, and operational readiness for ${params.trackTitle}.`,
    domain_category: domains.primary === "other" ? "infra" : domains.primary,
    role_label: "supporting",
    weight: 1.0,
  });

  const modules: ProposedModule[] = rawPillars.map((pillar) => {
    const match = findMatchingExistingSubject(
      pillar.title,
      pillar.objective,
      params.existingSubjects
    );
    return {
      ...pillar,
      matched_existing_subject_id: match ? match.subject.id : null,
      matched_existing_subject_title: match ? match.subject.title : null,
      match_reason: match ? match.reason : null,
      action: match ? "link_existing" : "create_new",
    };
  });

  const m0 = modules[0]?.title;
  const m1 = modules[1]?.title;
  const m2 = modules[2]?.title;
  const m3 = modules[3]?.title;

  const deliverables: ProposedDeliverable[] = [
    {
      title: "Architecture, Scope & Constraint Specification",
      description: `Document core design choices, assumptions, and constraint boundaries${params.constraints ? ` (${params.constraints})` : ""}.`,
      required_module_titles: [m0, m1].filter(Boolean) as string[],
      required_subject_ids: [],
      due_date: params.targetDate,
    },
    {
      title: "Core System / Work Implementation Milestone",
      description: `Execute the primary deliverable grounded in verified foundational theory and cross-cutting guardrails.`,
      required_module_titles: [m0, m2].filter(Boolean) as string[],
      required_subject_ids: [],
      due_date: params.targetDate,
    },
    {
      title: "Verification Audit, Edge-Case Review & Final Sign-off",
      description: `Validate edge cases, close open knowledge gaps, and sign off on production/delivery readiness.`,
      required_module_titles: [m1, m3 ?? m2].filter(Boolean) as string[],
      required_subject_ids: [],
      due_date: params.targetDate,
    },
  ];

  return {
    summary: `Decomposed "${params.trackTitle}" into ${modules.length} required Study Subjects and ${deliverables.length} theory-gated deliverables.`,
    modules,
    deliverables,
  };
}

async function aiFactorObjective(params: {
  trackTitle: string;
  objectiveStatement: string;
  constraints: string;
  additionalContext: string;
  targetDate: string | null;
  existingSubjects: Subject[];
}): Promise<{
  summary: string;
  modules: ProposedModule[];
  deliverables: ProposedDeliverable[];
}> {
  const existingCatalog = params.existingSubjects.slice(0, 40).map((s) => ({
    id: s.id,
    title: s.title,
    objective: s.objective,
    domain_category: s.domain_category,
    verified_percent: s.verified_percent ?? 0,
  }));

  const existingById = new Map(params.existingSubjects.map((s) => [s.id, s]));

  const systemInstruction = [
    "You are an expert curriculum architect and principal engineering/domain mentor inside Study Studio.",
    "Given a concrete Work Objective and Constraints, factor it into the exact prerequisite Study Subjects (theory pillars) the person must truly understand before delivering reliably, plus concrete Work Deliverables gated by those subjects.",
    "Use ONLY valid Study Studio domain_category values: 'medical', 'legal', 'infra', 'grooming_fashion', 'motor_skills_sports', 'philosophical_stories', 'other'.",
    "Compare every needed pillar against the user's existing_subjects list: if an existing subject genuinely covers that prerequisite, set matched_existing_subject_id to its id; otherwise set null so Study Studio creates it.",
    "Keep modules focused (3 to 5 modules) and deliverables actionable (3 to 5 deliverables), referencing module titles accurately in required_module_titles.",
  ].join("\n");

  const prompt = [
    `Work Track Title: ${params.trackTitle}`,
    `Objective Statement: ${params.objectiveStatement}`,
    params.constraints ? `Constraints: ${params.constraints}` : null,
    params.additionalContext
      ? `Additional Context: ${params.additionalContext}`
      : null,
    params.targetDate ? `Target Date: ${params.targetDate}` : null,
    `Existing User Subjects JSON:\n${JSON.stringify(existingCatalog, null, 2)}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const jsonDescription = `{
  "summary": "1-2 sentence synthesis of the prerequisite study plan",
  "modules": [
    {
      "title": "Concise Study Subject title",
      "objective": "Concrete mastery objective for this prerequisite subject",
      "domain_category": "infra | legal | medical | grooming_fashion | motor_skills_sports | philosophical_stories | other",
      "role_label": "core | prerequisite | supporting",
      "weight": 1.0,
      "matched_existing_subject_id": "existing subject id or null",
      "match_reason": "why existing subject fits, or null"
    }
  ],
  "deliverables": [
    {
      "title": "Actionable Work Deliverable title",
      "description": "Definition of done and validation criteria",
      "required_module_titles": ["Exact title of one or more modules above"]
    }
  ]
}`;

  const raw = await completeStructuredJson({
    systemInstruction,
    prompt,
    jsonDescription,
    temperature: 0.2,
  });

  const parsed = parseJsonSafe<{
    summary?: string;
    modules?: Array<{
      title?: string;
      objective?: string;
      domain_category?: string;
      role_label?: string;
      weight?: number;
      matched_existing_subject_id?: string | null;
      match_reason?: string | null;
    }>;
    deliverables?: Array<{
      title?: string;
      description?: string;
      required_module_titles?: string[];
    }>;
  }>(raw);

  if (!parsed || !Array.isArray(parsed.modules) || parsed.modules.length === 0) {
    throw new Error("AI returned an empty subject factoring payload.");
  }

  const modules: ProposedModule[] = parsed.modules
    .map((m): ProposedModule | null => {
      const title = typeof m.title === "string" ? m.title.trim() : "";
      if (!title) return null;
      const objective =
        typeof m.objective === "string" && m.objective.trim()
          ? m.objective.trim()
          : `Master ${title} for ${params.trackTitle}.`;
      const domain_category: DomainCategory = isValidDomain(m.domain_category)
        ? m.domain_category
        : "infra";
      const role_label =
        typeof m.role_label === "string" && m.role_label.trim()
          ? m.role_label.trim()
          : "core";
      const weight =
        typeof m.weight === "number" && Number.isFinite(m.weight) && m.weight > 0
          ? Math.min(5, Math.max(0.25, m.weight))
          : 1.0;

      const matchedId =
        typeof m.matched_existing_subject_id === "string" &&
        existingById.has(m.matched_existing_subject_id)
          ? m.matched_existing_subject_id
          : null;
      const matchedSubject = matchedId ? existingById.get(matchedId)! : null;

      return {
        title,
        objective,
        domain_category,
        role_label,
        weight,
        matched_existing_subject_id: matchedSubject?.id ?? null,
        matched_existing_subject_title: matchedSubject?.title ?? null,
        match_reason: matchedSubject
          ? (typeof m.match_reason === "string" && m.match_reason.trim()) ||
            `Matched existing subject "${matchedSubject.title}".`
          : null,
        action: matchedSubject ? "link_existing" : "create_new",
      };
    })
    .filter((x): x is ProposedModule => x !== null)
    .slice(0, 8);

  if (modules.length === 0) {
    throw new Error("No valid modules extracted from AI factoring output.");
  }

  const deliverables: ProposedDeliverable[] = (parsed.deliverables ?? [])
    .map((d): ProposedDeliverable | null => {
      const title = typeof d.title === "string" ? d.title.trim() : "";
      if (!title) return null;
      return {
        title,
        description:
          typeof d.description === "string" ? d.description.trim() : "",
        required_module_titles: Array.isArray(d.required_module_titles)
          ? d.required_module_titles
              .map((t) => (typeof t === "string" ? t.trim() : ""))
              .filter(Boolean)
          : [modules[0].title],
        required_subject_ids: [],
        due_date: params.targetDate,
      };
    })
    .filter((x): x is ProposedDeliverable => x !== null)
    .slice(0, 8);

  return {
    summary:
      typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : `Decomposed "${params.trackTitle}" into ${modules.length} required Study Subjects.`,
    modules,
    deliverables:
      deliverables.length > 0
        ? deliverables
        : [
            {
              title: `${params.trackTitle} — Core Execution`,
              description: params.objectiveStatement,
              required_module_titles: modules.map((m) => m.title),
              required_subject_ids: [],
              due_date: params.targetDate,
            },
          ],
  };
}

function listTrackSubjectLinks(trackId: string): TrackSubjectLink[] {
  return getDb()
    .prepare(
      `SELECT ts.*, s.title AS subject_title, s.subject_mode
       FROM track_subjects ts
       JOIN subjects s ON s.id = ts.subject_id
       WHERE ts.track_id = ?
       ORDER BY ts.order_index ASC`
    )
    .all(trackId) as TrackSubjectLink[];
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async ({ track, scope }) => {
      const body = (await req.json()) as {
        objective_statement?: unknown;
        constraints?: unknown;
        additional_context?: unknown;
        auto_create_missing?: unknown;
        selected_existing_ids?: unknown;
        custom_modules?: unknown;
        preview?: unknown;
        mode?: unknown;
        commit?: unknown;
        create_deliverables?: unknown;
        proposed_deliverables?: unknown;
      };

      const existingConfig = parseConfigJson(track.config_json);
      const objectiveStatement =
        typeof body.objective_statement === "string" &&
        body.objective_statement.trim()
          ? body.objective_statement.trim()
          : track.objective_statement || track.title;

      const constraints =
        typeof body.constraints === "string"
          ? body.constraints.trim()
          : typeof existingConfig.constraints === "string"
            ? existingConfig.constraints.trim()
            : "";

      const additionalContext =
        typeof body.additional_context === "string"
          ? body.additional_context.trim()
          : "";

      const selectedExistingIds = Array.isArray(body.selected_existing_ids)
        ? Array.from(
            new Set(
              body.selected_existing_ids
                .map((x) => (typeof x === "string" ? x.trim() : ""))
                .filter(Boolean)
            )
          )
        : [];

      const customModulesRaw = Array.isArray(body.custom_modules)
        ? body.custom_modules
        : [];
      const customModules: ProposedModule[] = [];
      for (const item of customModulesRaw) {
        if (!item || typeof item !== "object") continue;
        const m = item as Record<string, unknown>;
        const title = typeof m.title === "string" ? m.title.trim() : "";
        if (!title) continue;
        const objective =
          typeof m.objective === "string" && m.objective.trim()
            ? m.objective.trim()
            : `Master ${title} to unblock ${track.title}.`;
        const domain_category: DomainCategory = isValidDomain(m.domain_category)
          ? m.domain_category
          : "infra";
        const weight =
          typeof m.weight === "number" && Number.isFinite(m.weight) && m.weight > 0
            ? Math.min(5, Math.max(0.25, m.weight))
            : 1.0;
        const role_label =
          typeof m.role_label === "string" && m.role_label.trim()
            ? m.role_label.trim()
            : "core";
        const matchedExistingId =
          typeof m.matched_existing_subject_id === "string" &&
          m.matched_existing_subject_id.trim()
            ? m.matched_existing_subject_id.trim()
            : null;
        customModules.push({
          title,
          objective,
          domain_category,
          role_label,
          weight,
          matched_existing_subject_id: matchedExistingId,
          matched_existing_subject_title: null,
          match_reason: null,
          action: matchedExistingId ? "link_existing" : "create_new",
        });
      }

      const existingSubjects = listSubjects(scope);
      const existingSubjectMap = new Map(existingSubjects.map((s) => [s.id, s]));

      const explicitPreview =
        body.preview === true || body.mode === "preview";
      const explicitCommit =
        body.commit === true ||
        body.mode === "commit" ||
        body.auto_create_missing === true ||
        selectedExistingIds.length > 0 ||
        customModules.length > 0;

      const isPreviewOnly = explicitPreview || !explicitCommit;

      let usedAi = false;
      let fallbackReason: string | null = null;
      let summary = "";
      let proposedModules: ProposedModule[] = [];
      let proposedDeliverables: ProposedDeliverable[] = [];

      const hasCallerProvidedPlan =
        !isPreviewOnly &&
        (Array.isArray(body.custom_modules) ||
          (selectedExistingIds.length > 0 && body.auto_create_missing === false));

      if (hasCallerProvidedPlan) {
        proposedModules = customModules;
        summary = `Prepared ${selectedExistingIds.length} existing subject(s) and ${customModules.length} custom module(s).`;
      } else {
        if (hasConfiguredApiKey()) {
          try {
            const aiPlan = await aiFactorObjective({
              trackTitle: track.title,
              objectiveStatement,
              constraints,
              additionalContext,
              targetDate: track.target_date,
              existingSubjects,
            });
            usedAi = true;
            summary = aiPlan.summary;
            proposedModules = aiPlan.modules;
            proposedDeliverables = aiPlan.deliverables;
          } catch (err) {
            fallbackReason =
              err instanceof Error ? err.message : "AI factoring unavailable.";
          }
        }

        if (!usedAi) {
          const detPlan = deterministicFactorObjective({
            trackTitle: track.title,
            objectiveStatement,
            constraints,
            additionalContext,
            targetDate: track.target_date,
            existingSubjects,
          });
          summary = detPlan.summary;
          proposedModules = detPlan.modules;
          proposedDeliverables = detPlan.deliverables;
        }
      }

      if (Array.isArray(body.proposed_deliverables)) {
        proposedDeliverables = body.proposed_deliverables
          .map((d): ProposedDeliverable | null => {
            if (!d || typeof d !== "object") return null;
            const rawD = d as Record<string, unknown>;
            const title =
              typeof rawD.title === "string" ? rawD.title.trim() : "";
            if (!title) return null;
            return {
              title,
              description:
                typeof rawD.description === "string"
                  ? rawD.description.trim()
                  : "",
              required_module_titles: Array.isArray(rawD.required_module_titles)
                ? rawD.required_module_titles
                    .map((x) => (typeof x === "string" ? x.trim() : ""))
                    .filter(Boolean)
                : [],
              required_subject_ids: Array.isArray(rawD.required_subject_ids)
                ? rawD.required_subject_ids
                    .map((x) => (typeof x === "string" ? x.trim() : ""))
                    .filter(Boolean)
                : [],
              due_date:
                typeof rawD.due_date === "string" && rawD.due_date.trim()
                  ? rawD.due_date.trim()
                  : track.target_date,
            };
          })
          .filter((x): x is ProposedDeliverable => x !== null);
      }

      const matchedExistingSubjects = proposedModules
        .filter((m) => m.matched_existing_subject_id)
        .map((m) => ({
          subject: existingSubjectMap.get(m.matched_existing_subject_id!)!,
          reason: m.match_reason || "Concept match",
          moduleTitle: m.title,
        }))
        .filter((x) => Boolean(x.subject));

      if (isPreviewOnly) {
        return NextResponse.json({
          mode: "preview",
          used_ai: usedAi,
          fallback_reason: fallbackReason,
          summary,
          objective_statement: objectiveStatement,
          constraints,
          proposed_modules: proposedModules,
          matched_existing_subjects: matchedExistingSubjects,
          proposed_deliverables: proposedDeliverables,
        });
      }

      // Commit phase: link selected existing subjects, create missing subjects (if allowed), link in track_subjects, and seed deliverables
      const db = getDb();
      const ts = nowIso();
      const autoCreateMissing = body.auto_create_missing !== false;

      const createdSubjects: Subject[] = [];
      const linkedSubjects: Subject[] = [];
      const moduleTitleToSubjectId = new Map<string, string>();
      const existingByLowerTitle = new Map(
        existingSubjects.map((s) => [s.title.trim().toLowerCase(), s])
      );

      // Verify selected existing IDs belong to user scope
      const validSelectedIds = selectedExistingIds.filter((sid) =>
        Boolean(getSubject(sid, scope))
      );

      const upsertTrackSubject = db.prepare(
        `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(track_id, subject_id) DO UPDATE SET
           role_label = excluded.role_label,
           weight = excluded.weight`
      );

      const createdDeliverables: WorkDeliverable[] = [];

      const commitTx = db.transaction(() => {
        const nextConfig = {
          ...existingConfig,
          ...(constraints ? { constraints } : {}),
        };
        db.prepare(
          `UPDATE goal_tracks
           SET objective_statement = ?, config_json = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          objectiveStatement,
          JSON.stringify(nextConfig),
          ts,
          trackId
        );

        const maxOrderRow = db
          .prepare(
            "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM track_subjects WHERE track_id = ?"
          )
          .get(trackId) as { max_idx: number };
        let nextOrder = (maxOrderRow?.max_idx ?? -1) + 1;

        for (const sid of validSelectedIds) {
          const subj = existingSubjectMap.get(sid) ?? getSubject(sid, scope);
          if (!subj) continue;
          upsertTrackSubject.run(
            newId(),
            trackId,
            subj.id,
            "core",
            1.0,
            nextOrder++
          );
          linkedSubjects.push(subj);
          moduleTitleToSubjectId.set(subj.title.toLowerCase(), subj.id);
        }

        for (const mod of proposedModules) {
          let resolvedSubject: Subject | null = null;

          if (
            mod.matched_existing_subject_id &&
            existingSubjectMap.has(mod.matched_existing_subject_id)
          ) {
            resolvedSubject = existingSubjectMap.get(
              mod.matched_existing_subject_id
            )!;
          } else {
            const byTitle = existingByLowerTitle.get(mod.title.toLowerCase());
            if (byTitle) {
              resolvedSubject = byTitle;
            }
          }

          if (resolvedSubject) {
            upsertTrackSubject.run(
              newId(),
              trackId,
              resolvedSubject.id,
              mod.role_label,
              mod.weight,
              nextOrder++
            );
            if (!linkedSubjects.some((s) => s.id === resolvedSubject!.id)) {
              linkedSubjects.push(resolvedSubject);
            }
            moduleTitleToSubjectId.set(
              mod.title.toLowerCase(),
              resolvedSubject.id
            );
          } else if (autoCreateMissing) {
            const created = createSubject({
              title: mod.title,
              objective: mod.objective,
              domain_category: mod.domain_category,
              user_id: scope,
            });
            createdSubjects.push(created);
            existingByLowerTitle.set(created.title.toLowerCase(), created);
            upsertTrackSubject.run(
              newId(),
              trackId,
              created.id,
              mod.role_label,
              mod.weight,
              nextOrder++
            );
            moduleTitleToSubjectId.set(mod.title.toLowerCase(), created.id);
          }
        }

        if (
          body.create_deliverables !== false &&
          proposedDeliverables.length > 0
        ) {
          const existingDeliverableTitles = new Set(
            (
              db
                .prepare(
                  "SELECT title FROM work_deliverables WHERE track_id = ?"
                )
                .all(trackId) as { title: string }[]
            ).map((r) => r.title.trim().toLowerCase())
          );

          const maxDelivOrderRow = db
            .prepare(
              "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM work_deliverables WHERE track_id = ?"
            )
            .get(trackId) as { max_idx: number };
          let nextDelivOrder = (maxDelivOrderRow?.max_idx ?? -1) + 1;

          const allCommittedSubjectIds = Array.from(
            new Set([
              ...linkedSubjects.map((s) => s.id),
              ...createdSubjects.map((s) => s.id),
            ])
          );

          const insertDeliv = db.prepare(
            `INSERT INTO work_deliverables (
               id, track_id, title, description, required_subject_ids_json,
               status, due_date, order_index, updated_at
             ) VALUES (?, ?, ?, ?, ?, 'planned', ?, ?, ?)`
          );

          for (const deliv of proposedDeliverables) {
            if (existingDeliverableTitles.has(deliv.title.toLowerCase())) {
              continue;
            }
            const reqIds = new Set<string>();
            for (const explicitId of deliv.required_subject_ids) {
              if (getSubject(explicitId, scope)) reqIds.add(explicitId);
            }
            for (const modTitle of deliv.required_module_titles) {
              const foundId = moduleTitleToSubjectId.get(
                modTitle.toLowerCase()
              );
              if (foundId) {
                reqIds.add(foundId);
              } else {
                for (const [key, val] of moduleTitleToSubjectId.entries()) {
                  if (
                    key.includes(modTitle.toLowerCase()) ||
                    modTitle.toLowerCase().includes(key)
                  ) {
                    reqIds.add(val);
                  }
                }
              }
            }
            if (reqIds.size === 0 && allCommittedSubjectIds.length > 0) {
              reqIds.add(allCommittedSubjectIds[0]);
            }

            const delivId = newId();
            insertDeliv.run(
              delivId,
              trackId,
              deliv.title,
              deliv.description,
              JSON.stringify(Array.from(reqIds)),
              deliv.due_date ?? track.target_date,
              nextDelivOrder++,
              ts
            );
            const row = db
              .prepare("SELECT * FROM work_deliverables WHERE id = ?")
              .get(delivId) as WorkDeliverable;
            createdDeliverables.push(row);
            existingDeliverableTitles.add(deliv.title.toLowerCase());
          }
        }
      });

      commitTx();

      const updatedTrack = db
        .prepare("SELECT * FROM goal_tracks WHERE id = ?")
        .get(trackId) as GoalTrack;
      const subjectLinks = listTrackSubjectLinks(trackId);

      return NextResponse.json(
        {
          mode: "commit",
          used_ai: usedAi,
          fallback_reason: fallbackReason,
          summary,
          track: updatedTrack,
          proposed_modules: proposedModules,
          created_subjects: createdSubjects,
          linked_subjects: linkedSubjects,
          subjectLinks,
          deliverables: createdDeliverables,
          subjects: listSubjects(scope),
        },
        { status: 201 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
