import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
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

const { getDb, LOCAL_GUEST_USER_ID, newId, nowIso } = await import("../db.ts");

const {
  PrepPlannerError,
  addDaysIso,
  computeDeadlineMode,
  deleteAttemptWindow,
  diffDaysIso,
  generateStaggeredPrepPhases,
  getTrackPrepOverview,
  listTrackAttemptWindows,
  persistTrackPrepPhases,
  seedDefaultAttemptWindows,
  upsertAttemptWindow,
} = await import("../exam/prep-planner.ts");

const createdTrackIds = [];

function createTestTrack(options = {}) {
  const db = getDb();
  const trackId = newId();
  const ts = nowIso();
  createdTrackIds.push(trackId);

  db.prepare(
    `INSERT INTO goal_tracks (
      id, user_id, track_type, title, objective_statement, target_date,
      daily_minutes, config_json, status, created_at, updated_at
    ) VALUES (?, ?, 'exam', ?, 'Test exam objective', ?, 150, '{}', 'active', ?, ?)`
  ).run(
    trackId,
    LOCAL_GUEST_USER_ID,
    options.title ?? "Test Prep Planner Track",
    options.targetDate ?? null,
    ts,
    ts
  );

  const stageIds = [];
  for (let i = 0; i < (options.stages ?? []).length; i += 1) {
    const st = options.stages[i];
    const stageId = newId();
    stageIds.push(stageId);
    db.prepare(
      `INSERT INTO exam_stages (
        id, track_id, title, stage_kind, stage_date, duration_minutes,
        timer_mode, gate_rules_json, order_index
      ) VALUES (?, ?, ?, ?, ?, 180, 'combined', ?, ?)`
    ).run(
      stageId,
      trackId,
      st.title,
      st.stage_kind ?? "objective",
      st.stage_date ?? null,
      JSON.stringify(st.gate_rules ?? {}),
      i
    );
  }

  return { db, trackId, stageIds };
}

function insertSection(db, { trackId, stageId, title, marksWeight = 100, orderIndex = 0 }) {
  const secId = newId();
  db.prepare(
    `INSERT INTO exam_sections (
      id, track_id, stage_id, subject_id, title, modalities_json,
      question_count, marks_weight, section_duration_minutes,
      scoring_rules_json, is_optional, is_exempt, order_index
    ) VALUES (?, ?, ?, NULL, ?, '["mcq_single"]', 50, ?, 60, '{}', 0, 0, ?)`
  ).run(secId, trackId, stageId, title, marksWeight, orderIndex);
  return secId;
}

function insertMockAttempt(
  db,
  { trackId, stageId, rawScore, scaledScore, maxScore, sectionBreakdown, createdAt }
) {
  const attemptId = newId();
  db.prepare(
    `INSERT INTO exam_mock_attempts (
      id, user_id, track_id, stage_id, mode, raw_score, scaled_score, max_score,
      qualified, section_breakdown_json, responses_json, duration_used_sec, created_at
    ) VALUES (?, ?, ?, ?, 'full_stage', ?, ?, ?, 1, ?, '[]', 3600, ?)`
  ).run(
    attemptId,
    LOCAL_GUEST_USER_ID,
    trackId,
    stageId,
    rawScore,
    scaledScore,
    maxScore,
    JSON.stringify(sectionBreakdown),
    createdAt
  );
  return attemptId;
}

after(() => {
  const db = getDb();
  for (const trackId of createdTrackIds) {
    try {
      db.prepare("DELETE FROM goal_tracks WHERE id = ?").run(trackId);
    } catch {
      // ignore cleanup failures
    }
  }
});

test("computeDeadlineMode covers all 5 threshold boundaries and UTC date math helpers are exact", () => {
  assert.equal(computeDeadlineMode(null), "normal");
  assert.equal(computeDeadlineMode(120), "normal");
  assert.equal(computeDeadlineMode(61), "normal");

  assert.equal(computeDeadlineMode(60), "intensive");
  assert.equal(computeDeadlineMode(30), "intensive");
  assert.equal(computeDeadlineMode(15), "intensive");

  assert.equal(computeDeadlineMode(14), "final_revision");
  assert.equal(computeDeadlineMode(10), "final_revision");
  assert.equal(computeDeadlineMode(8), "final_revision");

  assert.equal(computeDeadlineMode(7), "last_7_days");
  assert.equal(computeDeadlineMode(4), "last_7_days");
  assert.equal(computeDeadlineMode(2), "last_7_days");

  assert.equal(computeDeadlineMode(1), "last_24_hours");
  assert.equal(computeDeadlineMode(0), "last_24_hours");
  assert.equal(computeDeadlineMode(-3), "last_24_hours");

  // Pure UTC arithmetic including leap day
  assert.equal(diffDaysIso("2027-01-01", "2027-01-31"), 30);
  assert.equal(diffDaysIso("2027-05-24", "2027-05-01"), -23);
  assert.equal(addDaysIso("2028-02-28", 1), "2028-02-29");
  assert.equal(addDaysIso("2027-05-24", -90), "2027-02-23");
  assert.equal(addDaysIso("2027-05-24", -30), "2027-04-24");
});

test("generateStaggeredPrepPhases builds T-90d / T-30d Stage 1 + Stage 2 + Practical Training phases with 100% stage mixes", async () => {
  const s1Id = "stage-prelims";
  const s2Id = "stage-mains";
  const s3Id = "stage-viva";

  const phases = await generateStaggeredPrepPhases({
    trackId: "synthetic-track",
    startDate: "2027-01-01",
    asOfDate: "2027-01-01",
    stages: [
      {
        id: s1Id,
        title: "Prelims GS",
        stage_kind: "objective",
        stage_date: "2027-05-24",
        order_index: 0,
      },
      {
        id: s2Id,
        title: "Mains Written",
        stage_kind: "subjective",
        stage_date: "2027-09-17",
        order_index: 1,
      },
      {
        id: s3Id,
        title: "Personality Test",
        stage_kind: "oral_viva",
        stage_date: "2027-12-10",
        order_index: 2,
      },
    ],
    attemptWindows: [],
  });

  // Expected:
  // S1: Integrated Foundation -> Stage 1 Sprint (T-90d..T-31d) -> Stage 1 Peak Recall (T-30d..T-0)
  // S2: Stage 2 Sprint -> Stage 2 Revision & Mocks -> Stage 2 Peak Recall
  // S3: Stage 3 Practical Training -> Stage 3 Peak Recall
  assert.equal(phases.length, 8);

  const foundation = phases[0];
  const s1Sprint = phases[1];
  const s1Peak = phases[2];
  const s2Sprint = phases[3];
  const s2Rev = phases[4];
  const s2Peak = phases[5];
  const s3Practical = phases[6];
  const s3Peak = phases[7];

  assert.equal(foundation.phase_kind, "integrated_foundation");
  assert.equal(foundation.start_date, "2027-01-01");
  assert.equal(foundation.end_date, addDaysIso("2027-05-24", -91));

  assert.equal(s1Sprint.phase_kind, "stage_sprint");
  assert.equal(s1Sprint.title, "Stage 1 Sprint");
  assert.equal(s1Sprint.start_date, addDaysIso("2027-05-24", -90));
  assert.equal(s1Sprint.end_date, addDaysIso("2027-05-24", -31));

  assert.equal(s1Peak.phase_kind, "peak_recall");
  assert.equal(s1Peak.title, "Stage 1 Peak Recall");
  assert.equal(s1Peak.start_date, addDaysIso("2027-05-24", -30));
  assert.equal(s1Peak.end_date, "2027-05-24");
  assert.equal(s1Peak.stage_mix[s1Id], 100);
  assert.equal(s1Peak.stage_mix[s2Id], 0);

  assert.equal(s2Sprint.phase_kind, "stage_sprint");
  assert.equal(s2Sprint.start_date, "2027-05-25");
  assert.equal(s2Rev.phase_kind, "revision_mock");
  assert.equal(s2Peak.phase_kind, "peak_recall");
  assert.equal(s2Peak.end_date, "2027-09-17");

  assert.equal(s3Practical.phase_kind, "practical_training");
  assert.equal(s3Practical.focus_stage_id, s3Id);
  assert.equal(s3Peak.end_date, "2027-12-10");

  for (const ph of phases) {
    assert.ok(ph.start_date <= ph.end_date);
    const mix = JSON.parse(ph.stage_mix_json);
    const sum = Object.values(mix).reduce((acc, v) => acc + v, 0);
    assert.equal(sum, 100);
  }

  // Single-stage fallback using targetDate when stage_date is null
  const singlePhases = await generateStaggeredPrepPhases({
    trackId: "single-track",
    startDate: "2027-01-01",
    asOfDate: "2027-01-01",
    targetDate: "2027-06-30",
    stages: [
      {
        id: "only-stage",
        title: "NLSAT Single Sitting",
        stage_kind: "hybrid",
        stage_date: null,
        order_index: 0,
      },
    ],
    attemptWindows: [],
  });
  assert.deepEqual(
    singlePhases.map((p) => p.title),
    ["Integrated Foundation", "Stage 1 Sprint", "Revision & Mocks", "Peak Recall"]
  );
  assert.equal(singlePhases[3].end_date, "2027-06-30");
});

test("persistTrackPrepPhases and getTrackPrepOverview auto-seed and track live DeadlineMode transitions", async () => {
  const { trackId, stageIds } = createTestTrack({
    title: "UPSC Staggered Track",
    targetDate: "2027-09-17",
    stages: [
      { title: "Prelims GS", stage_kind: "objective", stage_date: "2027-05-24" },
      { title: "Mains Written", stage_kind: "subjective", stage_date: "2027-09-17" },
    ],
  });

  // First call with autoSeed: true persists phases atomically
  const overviewJan = await getTrackPrepOverview(trackId, {
    asOfDate: "2027-01-01",
    autoSeed: true,
  });
  assert.ok(overviewJan.phases.length >= 6);
  assert.equal(overviewJan.deadlineMode, "normal");
  assert.equal(overviewJan.daysRemaining, diffDaysIso("2027-01-01", "2027-05-24"));
  assert.equal(overviewJan.activePhase?.title, "Integrated Foundation");
  assert.equal(overviewJan.activeStageTitle, "Prelims GS");
  assert.deepEqual(
    overviewJan.stageMix.map((m) => m.percent),
    [50, 50]
  );

  // Explicit persist with fixed startDate so T-90d / T-30d align deterministically
  await persistTrackPrepPhases({
    trackId,
    startDate: "2027-01-01",
    asOfDate: "2027-01-01",
  });

  // Advance asOfDate to 2027-04-10 (44 days before Stage 1 -> intensive, Stage 1 Sprint)
  const overviewApr = await getTrackPrepOverview(trackId, { asOfDate: "2027-04-10" });
  assert.equal(overviewApr.deadlineMode, "intensive");
  assert.equal(overviewApr.activePhase?.title, "Stage 1 Sprint");

  // Advance to 2027-05-10 (14 days before Stage 1 -> final_revision, Stage 1 Peak Recall)
  const overviewMay10 = await getTrackPrepOverview(trackId, { asOfDate: "2027-05-10" });
  assert.equal(overviewMay10.deadlineMode, "final_revision");
  assert.equal(overviewMay10.activePhase?.title, "Stage 1 Peak Recall");

  // Advance to 2027-05-20 (4 days before Stage 1 -> last_7_days)
  const overviewMay20 = await getTrackPrepOverview(trackId, { asOfDate: "2027-05-20" });
  assert.equal(overviewMay20.deadlineMode, "last_7_days");

  // Advance to 2027-05-23 (1 day before Stage 1 -> last_24_hours)
  const overviewMay23 = await getTrackPrepOverview(trackId, { asOfDate: "2027-05-23" });
  assert.equal(overviewMay23.deadlineMode, "last_24_hours");

  // After Prelims passes, focus automatically transitions to Stage 2 (Mains Written)
  const overviewJul = await getTrackPrepOverview(trackId, { asOfDate: "2027-07-01" });
  assert.equal(overviewJul.activePhase?.focus_stage_id, stageIds[1]);
  assert.equal(overviewJul.activeStageTitle, "Mains Written");
  assert.equal(overviewJul.deadlineMode, "normal"); // 78 days to 2027-09-17
});

test("attempt windows compute latest, best_of, and superscore aggregations accurately across mock attempts", async () => {
  const { db, trackId, stageIds } = createTestTrack({
    title: "Digital SAT Multi-Session",
    stages: [{ title: "SAT Composite", stage_kind: "adaptive", stage_date: "2027-05-08" }],
  });
  const stageId = stageIds[0];
  const rwSecId = insertSection(db, {
    trackId,
    stageId,
    title: "Reading & Writing",
    marksWeight: 800,
    orderIndex: 0,
  });
  const mathSecId = insertSection(db, {
    trackId,
    stageId,
    title: "Math",
    marksWeight: 800,
    orderIndex: 1,
  });

  // Seed initial window
  const seeded = await seedDefaultAttemptWindows({
    trackId,
    stages: [{ id: stageId, title: "SAT Composite", stage_date: "2027-05-08", order_index: 0 }],
  });
  assert.equal(seeded.length, 1);

  // Add second session attempt window
  const win2 = await upsertAttemptWindow({
    trackId,
    stageId,
    label: "June Session",
    examDate: "2027-06-05",
    aggregationRule: "latest",
  });
  assert.equal(win2.order_index, 1);

  // Insert 3 mock attempts chronologically:
  // Attempt 1: RW=710, Math=640 -> total 1350
  insertMockAttempt(db, {
    trackId,
    stageId,
    rawScore: 78,
    scaledScore: 1350,
    maxScore: 98,
    createdAt: "2027-03-01T10:00:00.000Z",
    sectionBreakdown: {
      sectionResults: [
        { sectionId: rwSecId, title: "Reading & Writing", rawScore: 46, scaledScore: 710, maxScore: 54, scaleTransform: "scaled_band" },
        { sectionId: mathSecId, title: "Math", rawScore: 32, scaledScore: 640, maxScore: 44, scaleTransform: "scaled_band" },
      ],
    },
  });

  // Attempt 2: RW=680, Math=740 -> total 1420 (best single sitting)
  insertMockAttempt(db, {
    trackId,
    stageId,
    rawScore: 83,
    scaledScore: 1420,
    maxScore: 98,
    createdAt: "2027-04-01T10:00:00.000Z",
    sectionBreakdown: {
      sectionResults: [
        { sectionId: rwSecId, title: "Reading & Writing", rawScore: 43, scaledScore: 680, maxScore: 54, scaleTransform: "scaled_band" },
        { sectionId: mathSecId, title: "Math", rawScore: 40, scaledScore: 740, maxScore: 44, scaleTransform: "scaled_band" },
      ],
    },
  });

  // Attempt 3 (latest): RW=700, Math=680 -> total 1380
  insertMockAttempt(db, {
    trackId,
    stageId,
    rawScore: 80,
    scaledScore: 1380,
    maxScore: 98,
    createdAt: "2027-05-01T10:00:00.000Z",
    sectionBreakdown: {
      sectionResults: [
        { sectionId: rwSecId, title: "Reading & Writing", rawScore: 45, scaledScore: 700, maxScore: 54, scaleTransform: "scaled_band" },
        { sectionId: mathSecId, title: "Math", rawScore: 35, scaledScore: 680, maxScore: 44, scaleTransform: "scaled_band" },
      ],
    },
  });

  // 1. Default rule 'latest' -> effectiveScore = 1380
  const latestView = await listTrackAttemptWindows(trackId);
  assert.equal(latestView.stageSummaries[0].latestScore, 1380);
  assert.equal(latestView.stageSummaries[0].bestScore, 1420);
  assert.equal(latestView.stageSummaries[0].superscore, 1450); // 710 + 740
  assert.equal(latestView.stageSummaries[0].effectiveScore, 1380);

  // 2. Switch to 'best_of' -> effectiveScore = 1420
  await upsertAttemptWindow({
    id: win2.id,
    trackId,
    stageId,
    aggregationRule: "best_of",
    applyRuleToStage: true,
  });
  const bestOfView = await listTrackAttemptWindows(trackId);
  assert.equal(bestOfView.stageSummaries[0].aggregationRule, "best_of");
  assert.equal(bestOfView.stageSummaries[0].effectiveScore, 1420);

  // 3. Switch to 'superscore' -> effectiveScore = 1450
  await upsertAttemptWindow({
    id: win2.id,
    trackId,
    stageId,
    aggregationRule: "superscore",
    applyRuleToStage: true,
  });
  const superscoreView = await listTrackAttemptWindows(trackId);
  assert.equal(superscoreView.stageSummaries[0].aggregationRule, "superscore");
  assert.equal(superscoreView.stageSummaries[0].effectiveScore, 1450);

  // Delete second window cleanly
  const delRes = await deleteAttemptWindow(win2.id, trackId);
  assert.equal(delRes.deleted, true);
  await assert.rejects(
    () => deleteAttemptWindow(win2.id, trackId),
    (err) => err instanceof PrepPlannerError && err.status === 404
  );
});

test("paper exemption validity enforces exemption_min_percent and expires after exemption_valid_attempts", async () => {
  const { db, trackId, stageIds } = createTestTrack({
    title: "ICAI CA Inter Group 1",
    stages: [
      {
        title: "Group I",
        stage_kind: "subjective",
        stage_date: "2027-05-03",
        gate_rules: { exemption_threshold: 60 },
      },
    ],
  });
  const stageId = stageIds[0];
  const paper1Id = insertSection(db, {
    trackId,
    stageId,
    title: "Paper 1: Advanced Accounting",
    marksWeight: 100,
    orderIndex: 0,
  });
  const paper2Id = insertSection(db, {
    trackId,
    stageId,
    title: "Paper 2: Corporate & Other Laws",
    marksWeight: 100,
    orderIndex: 1,
  });

  // Seed default attempt window reading exemption_threshold = 60 from gate_rules_json
  const seeded = await seedDefaultAttemptWindows({
    trackId,
    stages: [
      {
        id: stageId,
        title: "Group I",
        stage_date: "2027-05-03",
        gate_rules_json: JSON.stringify({ exemption_threshold: 60 }),
        order_index: 0,
      },
    ],
  });
  assert.equal(seeded[0].exemption_min_percent, 60);
  assert.equal(seeded[0].exemption_valid_attempts, 3);

  // Idempotent re-seed does not duplicate rows
  const reseeded = await seedDefaultAttemptWindows({
    trackId,
    stages: [
      {
        id: stageId,
        title: "Group I",
        stage_date: "2027-05-03",
        gate_rules_json: JSON.stringify({ exemption_threshold: 60 }),
        order_index: 0,
      },
    ],
  });
  assert.equal(reseeded.length, 1);

  // Set validity window to 2 subsequent attempts for deterministic expiry verification
  await upsertAttemptWindow({
    id: seeded[0].id,
    trackId,
    stageId,
    exemptionMinPercent: 60,
    exemptionValidAttempts: 2,
  });

  // Sitting 1: Paper 1 scores 68% (>= 60 -> earns exemption!), Paper 2 scores 45%
  insertMockAttempt(db, {
    trackId,
    stageId,
    rawScore: 113,
    scaledScore: 113,
    maxScore: 200,
    createdAt: "2027-01-15T10:00:00.000Z",
    sectionBreakdown: {
      sectionResults: [
        { sectionId: paper1Id, title: "Paper 1: Advanced Accounting", rawScore: 68, maxScore: 100, percentage: 68, isExempt: false },
        { sectionId: paper2Id, title: "Paper 2: Corporate & Other Laws", rawScore: 45, maxScore: 100, percentage: 45, isExempt: false },
      ],
    },
  });

  let view = await listTrackAttemptWindows(trackId);
  assert.equal(view.stageSummaries[0].exemptedPaperCount, 1);
  assert.equal(view.stageSummaries[0].exemptedSections[0].attemptsRemaining, 2);

  // Sitting 2 (1st subsequent attempt): Paper 1 exempt, Paper 2 scores 52% -> exemption still valid (1 left)
  insertMockAttempt(db, {
    trackId,
    stageId,
    rawScore: 52,
    scaledScore: 52,
    maxScore: 100,
    createdAt: "2027-05-15T10:00:00.000Z",
    sectionBreakdown: {
      sectionResults: [
        { sectionId: paper1Id, title: "Paper 1: Advanced Accounting", rawScore: 0, maxScore: 0, percentage: 100, isExempt: true },
        { sectionId: paper2Id, title: "Paper 2: Corporate & Other Laws", rawScore: 52, maxScore: 100, percentage: 52, isExempt: false },
      ],
    },
  });

  view = await listTrackAttemptWindows(trackId);
  assert.equal(view.stageSummaries[0].exemptedPaperCount, 1);
  assert.equal(view.stageSummaries[0].exemptedSections[0].attemptsRemaining, 1);

  // Sitting 3 (2nd subsequent attempt completed): 2-attempt validity window now exhausted -> expired for next sitting!
  insertMockAttempt(db, {
    trackId,
    stageId,
    rawScore: 55,
    scaledScore: 55,
    maxScore: 100,
    createdAt: "2027-11-15T10:00:00.000Z",
    sectionBreakdown: {
      sectionResults: [
        { sectionId: paper1Id, title: "Paper 1: Advanced Accounting", rawScore: 0, maxScore: 0, percentage: 100, isExempt: true },
        { sectionId: paper2Id, title: "Paper 2: Corporate & Other Laws", rawScore: 55, maxScore: 100, percentage: 55, isExempt: false },
      ],
    },
  });

  view = await listTrackAttemptWindows(trackId);
  assert.equal(view.stageSummaries[0].exemptedPaperCount, 0);
  assert.equal(view.stageSummaries[0].exemptedSections.length, 0);
});

test("attempt_windows dates drive backward prep phases when stage_date is null and raw superscore caps at max marks", async () => {
  const { db, trackId, stageIds } = createTestTrack({
    title: "JEE Main Multi-Attempt Backward Anchor",
    stages: [{ title: "JEE Main Paper 1", stage_kind: "objective", stage_date: null }],
  });
  const stageId = stageIds[0];

  const phySec = insertSection(db, {
    trackId,
    stageId,
    title: "Physics",
    marksWeight: 100,
    orderIndex: 0,
  });
  const chemSec = insertSection(db, {
    trackId,
    stageId,
    title: "Chemistry",
    marksWeight: 100,
    orderIndex: 1,
  });

  // Two attempt windows: Session 1 (Jan) and Session 2 (Apr)
  await upsertAttemptWindow({
    trackId,
    stageId,
    label: "Session 1 — January",
    examDate: "2027-01-24",
    aggregationRule: "superscore",
  });
  await upsertAttemptWindow({
    trackId,
    stageId,
    label: "Session 2 — April",
    examDate: "2027-04-05",
    aggregationRule: "superscore",
  });

  await persistTrackPrepPhases({
    trackId,
    startDate: "2026-09-01",
    asOfDate: "2026-09-01",
  });

  const overview = await getTrackPrepOverview(trackId, { asOfDate: "2026-09-01" });
  const sprint = overview.phases.find((p) => p.phase_kind === "stage_sprint");
  const peak = overview.phases.find((p) => p.phase_kind === "peak_recall");
  // Driven by earliest upcoming attempt window (2027-01-24)
  assert.equal(sprint?.start_date, addDaysIso("2027-01-24", -90));
  assert.equal(peak?.end_date, "2027-01-24");

  // Raw sectional superscore: best Physics (92/100) + best Chemistry (96/100) = 188 (capped <= 200)
  insertMockAttempt(db, {
    trackId,
    stageId,
    rawScore: 152,
    scaledScore: 152,
    maxScore: 200,
    createdAt: "2027-01-25T10:00:00.000Z",
    sectionBreakdown: {
      sectionResults: [
        { sectionId: phySec, title: "Physics", rawScore: 92, scaledScore: 92, maxScore: 100, scaleTransform: "raw" },
        { sectionId: chemSec, title: "Chemistry", rawScore: 60, scaledScore: 60, maxScore: 100, scaleTransform: "raw" },
      ],
    },
  });
  insertMockAttempt(db, {
    trackId,
    stageId,
    rawScore: 171,
    scaledScore: 171,
    maxScore: 200,
    createdAt: "2027-04-06T10:00:00.000Z",
    sectionBreakdown: {
      sectionResults: [
        { sectionId: phySec, title: "Physics", rawScore: 75, scaledScore: 75, maxScore: 100, scaleTransform: "raw" },
        { sectionId: chemSec, title: "Chemistry", rawScore: 96, scaledScore: 96, maxScore: 100, scaleTransform: "raw" },
      ],
    },
  });

  const winView = await listTrackAttemptWindows(trackId);
  assert.equal(winView.stageSummaries[0].superscore, 188);
  assert.equal(winView.stageSummaries[0].effectiveScore, 188);
});

