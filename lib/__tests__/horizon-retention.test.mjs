import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const target = path.join(ROOT_DIR, specifier.slice(2));
      for (const candidate of [
        target,
        `${target}.ts`,
        `${target}.tsx`,
        path.join(target, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }

    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }

    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const source = fs.readFileSync(filePath, "utf8");
      const transpiled = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
          isolatedModules: true,
        },
      });
      return {
        format: "module",
        source: transpiled.outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  applyPastPaperWeightBoosts,
  buildHorizonRetentionPlan,
  resolveRetentionTimezone,
} = await import("../exam/horizon-retention.ts");

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function addUtcDays(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays))
    .toISOString()
    .slice(0, 10);
}

function assertContiguousPhases(plan, expectedStart, expectedEnd) {
  assert.ok(plan.phases.length >= 1, "Plan must contain at least one phase");
  assert.equal(
    plan.phases[0].startDate,
    expectedStart,
    "First phase must begin on anchored date"
  );
  assert.equal(
    plan.phases[plan.phases.length - 1].endDate,
    expectedEnd,
    "Last phase must end on target date"
  );

  const totalShare = plan.phases.reduce((sum, ph) => sum + ph.sharePercent, 0);
  assert.equal(totalShare, 100, "Phase percentages must sum to 100");

  for (let i = 0; i < plan.phases.length; i += 1) {
    const ph = plan.phases[i];
    assert.match(ph.startDate, ISO_DATE_RE);
    assert.match(ph.endDate, ISO_DATE_RE);
    assert.ok(
      ph.startDate <= ph.endDate,
      `Phase ${ph.title} startDate <= endDate`
    );

    if (i > 0) {
      const prev = plan.phases[i - 1];
      assert.equal(
        ph.startDate,
        addUtcDays(prev.endDate, 1),
        `Phase ${ph.title} must start immediately after ${prev.title}`
      );
    }
  }
}

test("horizon-retention module stays 100% pure TypeScript without Node fs or sqlite imports", () => {
  const source = fs.readFileSync(
    path.join(ROOT_DIR, "lib/exam/horizon-retention.ts"),
    "utf8"
  );
  assert.equal(/\bbetter-sqlite3\b/.test(source), false);
  assert.equal(/\bnode:fs\b|\bfrom\s+["']fs["']/.test(source), false);
  assert.equal(/@\/lib\/db\b/.test(source), false);
});

test("short_sprint tier handles 12d college sprint with 6h -> 24h -> 3d intervals and 50/30/20 phases", () => {
  const plan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-12-01T08:00:00.000Z",
    timezone: "UTC",
    targetDate: "2026-12-13",
    category: "College Semester Exam",
    nodes: [
      { title: "Linear Algebra", weight: 20, nodeKey: "math-la" },
      { title: "Eigenvalues & Diagonalization", weight: 15, nodeKey: "math-eig" },
    ],
  });

  assert.equal(plan.horizonTier, "short_sprint");
  assert.equal(plan.daysToNextMilestone, 12);
  assert.equal(plan.timezone, "UTC");
  assert.deepEqual(plan.spacedIntervalHours, [6, 24, 72]);
  assert.equal(plan.spacedIntervalsLabel, "6h -> 24h -> 3d");
  assert.deepEqual(
    plan.phases.map((p) => p.title),
    ["Rapid Unit Coverage", "Past-Paper Drills", "Final Red-Sheet Recall"]
  );
  assert.deepEqual(
    plan.phases.map((p) => p.sharePercent),
    [50, 30, 20]
  );
  assertContiguousPhases(plan, "2026-12-01", "2026-12-13");
  assert.match(plan.freezeDate, ISO_DATE_RE);
  assert.ok(plan.freezeDate >= "2026-12-01" && plan.freezeDate < "2026-12-13");
  assert.ok(plan.milestoneReadinessTargets.length >= 1);
});

test("medium_cycle tier handles 130d NLSAT with 1d -> 5d -> 14d intervals and 35/35/20/10 phases", () => {
  const plan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-12-16T06:00:00.000Z",
    timezone: "Asia/Kolkata",
    targetDate: "2027-04-25",
    category: "Law Entrance",
    catalogSlug: "nlsat-llb",
    stages: [
      {
        title: "Single Composite Paper (Part A + Part B)",
        stageDate: "2027-04-25",
        stageKind: "hybrid",
      },
    ],
    nodes: [
      { title: "Reading Comprehension", weight: 25, nodeKey: "rc" },
      { title: "Critical Reasoning", weight: 25, nodeKey: "cr" },
      { title: "Legal Aptitude IRAC", weight: 60, nodeKey: "legal" },
    ],
  });

  assert.equal(plan.horizonTier, "medium_cycle");
  assert.equal(plan.daysToNextMilestone, 130);
  assert.equal(plan.timezone, "Asia/Kolkata");
  assert.deepEqual(plan.spacedIntervalHours, [24, 120, 336]);
  assert.equal(plan.spacedIntervalsLabel, "1d -> 5d -> 14d");
  assert.deepEqual(
    plan.phases.map((p) => p.title),
    [
      "Foundation & Mapping",
      "Intensive Practice",
      "Mocks & Autopsy",
      "Final 14-Day Peak Recall",
    ]
  );
  assert.deepEqual(
    plan.phases.map((p) => p.sharePercent),
    [35, 35, 20, 10]
  );
  assertContiguousPhases(plan, "2026-12-16", "2027-04-25");
  assert.ok(plan.freezeDate >= "2026-12-16" && plan.freezeDate < "2027-04-25");
  assert.equal(plan.milestoneReadinessTargets[0].date, "2027-04-25");
  assert.equal(plan.milestoneReadinessTargets[0].nodeCount, 3);
});

test("academic_year tier handles 280d CBSE Class 10 and multi-term milestones with Term-by-Term loops", () => {
  const plan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-05-10T04:00:00.000Z",
    timezone: "Asia/Kolkata",
    targetDate: "2027-02-14",
    category: "School Board",
    catalogSlug: "cbse-class-10",
    milestones: [
      { title: "Unit Test 1", eventDate: "2026-07-15", nodeCount: 4 },
      { title: "Half-Yearly Exam", eventDate: "2026-09-25", nodeCount: 8 },
      { title: "Pre-Board 1", eventDate: "2027-01-10", nodeCount: 12 },
      { title: "CBSE Class 10 Board Exam", eventDate: "2027-02-14", nodeCount: 12 },
    ],
  });

  assert.equal(plan.horizonTier, "academic_year");
  assert.deepEqual(plan.spacedIntervalHours, [24, 168, 720]);
  assert.equal(plan.spacedIntervalsLabel, "1d -> 7d -> 30d");
  assert.deepEqual(
    plan.phases.map((p) => p.title),
    [
      "Term 1 Coverage",
      "Unit Test Revision",
      "Half-Yearly Consolidation",
      "Term 2 Coverage",
      "Pre-Board Mocks",
      "Final Board 3x Revision",
    ]
  );
  assertContiguousPhases(plan, "2026-05-10", "2027-02-14");
  assert.ok(plan.freezeDate < "2027-02-14");
  assert.equal(plan.milestoneReadinessTargets.length, 4);
  assert.equal(plan.daysToNextMilestone, 66);

  // Also triggers academic_year via multi-term milestones even without school slug/category
  const inferredSchoolPlan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-06-01T10:00:00.000Z",
    timezone: "UTC",
    targetDate: "2027-03-08",
    milestones: [
      { title: "Unit Test Review", eventDate: "2026-08-01" },
      { title: "Half-Yearly Consolidation", eventDate: "2026-10-15" },
      { title: "Pre-Board Mocks", eventDate: "2027-01-20" },
    ],
  });
  assert.equal(inferredSchoolPlan.horizonTier, "academic_year");
});

test("long_term_multistage tier handles 365d UPSC multi-stage cycle cleanly", () => {
  const plan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-05-24T00:00:00.000Z",
    timezone: "UTC",
    targetDate: "2027-05-24",
    category: "Civil Services",
    catalogSlug: "upsc-cse",
    stages: [
      { title: "Prelims GS & CSAT", stageDate: "2027-02-15", stageKind: "objective" },
      { title: "Mains Written", stageDate: "2027-04-10", stageKind: "subjective" },
      { title: "Personality Test / Viva", stageDate: "2027-05-24", stageKind: "oral_viva" },
    ],
    nodes: [
      { title: "Indian Polity", weight: 20 },
      { title: "Modern History", weight: 15 },
      { title: "Economy & Budget", weight: 18 },
      { title: "Environment & Ecology", weight: 15 },
    ],
  });

  assert.equal(plan.horizonTier, "long_term_multistage");
  assert.deepEqual(plan.spacedIntervalHours, [24, 168, 720]);
  assert.equal(plan.spacedIntervalsLabel, "1d -> 7d -> 30d");
  assert.deepEqual(
    plan.phases.map((p) => p.title),
    [
      "Integrated Foundation",
      "Integration & Writing",
      "Stage 1 Sprint (T-90d)",
      "Stage 2 Sprint",
      "Viva / Peak Recall",
    ]
  );
  assertContiguousPhases(plan, "2026-05-24", "2027-05-24");
  assert.ok(plan.freezeDate >= "2026-05-24" && plan.freezeDate < "2027-05-24");
  assert.equal(plan.milestoneReadinessTargets.length, 3);
  assert.equal(plan.milestoneReadinessTargets[2].nodeCount, 4);
});

test("timezone anchoring shifts calendar boundaries accurately and falls back to UTC on invalid zones", () => {
  // 2026-05-01T20:30:00Z is still 2026-05-01 in UTC, but 2026-05-02 02:00 in Asia/Kolkata
  const utcPlan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-05-01T20:30:00.000Z",
    timezone: "UTC",
    targetDate: "2026-05-14",
  });
  const kolkataPlan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-05-01T20:30:00.000Z",
    timezone: "Asia/Kolkata",
    targetDate: "2026-05-14",
  });

  assert.equal(utcPlan.phases[0].startDate, "2026-05-01");
  assert.equal(utcPlan.daysToNextMilestone, 13);

  assert.equal(kolkataPlan.timezone, "Asia/Kolkata");
  assert.equal(kolkataPlan.phases[0].startDate, "2026-05-02");
  assert.equal(kolkataPlan.daysToNextMilestone, 12);

  // 2026-05-02T01:30:00Z is 2026-05-01 21:30 in America/New_York
  const nyPlan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-05-02T01:30:00.000Z",
    timezone: "America/New_York",
    targetDate: "2026-05-15",
  });
  assert.equal(nyPlan.timezone, "America/New_York");
  assert.equal(nyPlan.phases[0].startDate, "2026-05-01");
  assert.equal(nyPlan.daysToNextMilestone, 14);

  // Invalid timezone falls back cleanly to UTC
  assert.equal(resolveRetentionTimezone("Invalid/NoSuchZone"), "UTC");
  const invalidTzPlan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-05-01T20:30:00.000Z",
    timezone: "Mars/Olympus_Mons",
    targetDate: "2026-05-14",
  });
  assert.equal(invalidTzPlan.timezone, "UTC");
  assert.equal(invalidTzPlan.phases[0].startDate, "2026-05-01");

  // Past target date clamps daysToNextMilestone >= 0 cleanly
  const pastPlan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-05-20T10:00:00.000Z",
    timezone: "UTC",
    targetDate: "2026-05-01",
  });
  assert.equal(pastPlan.daysToNextMilestone, 0);
  assert.match(pastPlan.freezeDate, ISO_DATE_RE);
});

test("applyPastPaperWeightBoosts matches key/substring/tokens, bounds boost, preserves input immutability, and sorts high-yield first", () => {
  const originalNodes = [
    {
      node_key: "polity-basics",
      parent_key: null,
      title: "Constitutional Architecture",
      node_kind: "knowledge_topic",
      weight: 10,
      estimated_minutes: 90,
      order_index: 1,
    },
    {
      node_key: "polity-fr",
      parent_key: "polity-basics",
      title: "Fundamental Rights & Writs",
      node_kind: "knowledge_topic",
      weight: 8,
      estimated_minutes: 60,
      order_index: 2,
    },
    {
      node_key: "cr-flaw",
      parent_key: null,
      title: "Critical Reasoning: Assumptions & Flaws",
      node_kind: "skill_competency",
      weight: 7,
      estimated_minutes: 50,
      order_index: 3,
    },
    {
      node_key: "econ-fiscal",
      parent_key: null,
      title: "Fiscal Deficit & Monetary Policy",
      node_kind: "knowledge_topic",
      weight: 12,
      estimated_minutes: 75,
      order_index: 4,
    },
  ];

  const boosts = [
    // Exact nodeKey match with huge raw boost -> must stay bounded
    {
      topicTitle: "Fundamental Rights PYQ",
      nodeKey: "polity-fr",
      weightBoost: 900,
      questionFrequency: 14,
    },
    // Token overlap match ("Assumptions" + "Flaw")
    {
      topicTitle: "Hidden Assumptions & Flaw Detection",
      nodeKey: null,
      weightBoost: 15,
      questionFrequency: 8,
    },
    // Substring match
    {
      topicTitle: "Fiscal Deficit",
      nodeKey: null,
      weightBoost: 5,
      questionFrequency: 4,
    },
  ];

  const snapshotBefore = JSON.stringify(originalNodes);
  const prioritized = applyPastPaperWeightBoosts(originalNodes, boosts);

  // Input array and node objects must not be mutated
  assert.equal(JSON.stringify(originalNodes), snapshotBefore);
  assert.equal(prioritized.length, 4);

  // polity-fr got max bounded single boost (50) -> 8 + 50 = 58
  assert.equal(prioritized[0].node_key, "polity-fr");
  assert.equal(prioritized[0].weight, 58);

  // cr-flaw got token overlap boost > econ-fiscal (12 + 5*0.95 = 16.75)
  assert.equal(prioritized[1].node_key, "cr-flaw");
  assert.ok(prioritized[1].weight > 17 && prioritized[1].weight <= 22);

  assert.equal(prioritized[2].node_key, "econ-fiscal");
  assert.ok(prioritized[2].weight > 12);

  // Unmatched node stays at base weight 10 at the bottom
  assert.equal(prioritized[3].node_key, "polity-basics");
  assert.equal(prioritized[3].weight, 10);
});
