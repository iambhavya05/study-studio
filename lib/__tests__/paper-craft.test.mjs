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
  PaperCraftError,
  computePaperCraftMetrics,
  listTrackPaperCraftSessions,
  normalizeConfidenceTier,
  normalizeQuestionOrigin,
  recordPaperCraftSession,
} = await import("../exam/paper-craft.ts");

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
    ) VALUES (?, ?, 'exam', ?, 'Paper craft test track', NULL, 120, ?, 'active', ?, ?)`
  ).run(
    trackId,
    LOCAL_GUEST_USER_ID,
    options.title ?? "Paper Craft Test Track",
    JSON.stringify(options.config ?? {}),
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
      ) VALUES (?, ?, ?, ?, NULL, ?, 'combined', '{}', ?)`
    ).run(
      stageId,
      trackId,
      st.title,
      st.stage_kind ?? "objective",
      st.duration_minutes ?? 120,
      i
    );

    if (st.section) {
      db.prepare(
        `INSERT INTO exam_sections (
          id, track_id, stage_id, subject_id, title, modalities_json,
          question_count, marks_weight, section_duration_minutes,
          scoring_rules_json, is_optional, is_exempt, order_index
        ) VALUES (?, ?, ?, NULL, ?, '["mcq_single"]', ?, ?, ?, ?, 0, 0, 0)`
      ).run(
        newId(),
        trackId,
        stageId,
        st.section.title ?? "Section 1",
        st.section.question_count ?? 100,
        st.section.marks_weight ?? 100,
        st.section.section_duration_minutes ?? st.duration_minutes ?? 120,
        JSON.stringify(st.section.scoring_rules ?? {})
      );
    }
  }

  return { db, trackId, stageIds };
}

after(() => {
  const db = getDb();
  for (const trackId of createdTrackIds) {
    try {
      db.prepare("DELETE FROM goal_tracks WHERE id = ?").run(trackId);
    } catch {
      // ignore cleanup errors
    }
  }
});

test("normalizeConfidenceTier and normalizeQuestionOrigin map canonical and alias tokens", () => {
  assert.equal(normalizeConfidenceTier("sure_shot"), "sure_shot");
  assert.equal(normalizeConfidenceTier("high"), "sure_shot");
  assert.equal(normalizeConfidenceTier(" High "), "sure_shot");

  assert.equal(normalizeConfidenceTier("fifty_fifty"), "fifty_fifty");
  assert.equal(normalizeConfidenceTier("medium"), "fifty_fifty");
  assert.equal(normalizeConfidenceTier("50-50"), "fifty_fifty");

  assert.equal(normalizeConfidenceTier("wild_guess"), "wild_guess");
  assert.equal(normalizeConfidenceTier("low"), "wild_guess");
  assert.equal(normalizeConfidenceTier(null), "fifty_fifty");

  assert.equal(normalizeQuestionOrigin("official_sample"), "official_sample");
  assert.equal(normalizeQuestionOrigin("official"), "official_sample");
  assert.equal(normalizeQuestionOrigin("past_paper"), "past_paper");
  assert.equal(normalizeQuestionOrigin("pyq"), "past_paper");
  assert.equal(normalizeQuestionOrigin("third_party"), "third_party");
  assert.equal(normalizeQuestionOrigin("ai_generated"), "ai_generated");
  assert.equal(normalizeQuestionOrigin(undefined), "ai_generated");
});

test("computes EV math across RJS (0 negative), UPSC (-1/3), JEE (-1/4), and NLSAT (-0.25 blank & wrong)", () => {
  // 1. RJS Prelims: 0 negative penalty, +1 correct, 0 blank penalty
  const rjs = computePaperCraftMetrics({
    stageScoring: { correctMarks: 1, wrongPenalty: 0, blankPenalty: 0 },
    pass1Seconds: 1800,
    pass2Seconds: 900,
    pass3Seconds: 300,
    examBenchmarkSecPerQ: 60,
    responses: [
      { confidence: "high", isCorrect: true, questionOrigin: "past_paper" },
      { confidence: "sure_shot", isCorrect: false, questionOrigin: "past_paper" },
      { confidence: "fifty_fifty", isCorrect: true, questionOrigin: "official_sample" },
      { confidence: "medium", isCorrect: false, questionOrigin: "third_party" },
      { confidence: "low", isCorrect: true, questionOrigin: "ai_generated" },
      { confidence: "wild_guess", isCorrect: false, questionOrigin: "ai_generated" },
      { isBlank: true, isCorrect: null, questionOrigin: "past_paper" },
      { isBlank: true, isCorrect: null, questionOrigin: "past_paper" },
      { isBlank: true, isCorrect: false, confidence: "high", questionOrigin: "past_paper" },
      { isBlank: true, questionOrigin: "official_sample" },
    ],
  });

  assert.equal(rjs.matrix.sureShot.total, 2);
  assert.equal(rjs.matrix.sureShot.correct, 1);
  assert.equal(rjs.matrix.sureShot.incorrect, 1);
  assert.equal(rjs.matrix.dangerousMisconceptionsCount, 1);
  assert.equal(rjs.matrix.evDeltaFiftyFifty, 1);
  assert.equal(rjs.matrix.evDeltaWildGuess, 1);
  assert.equal(rjs.matrix.blankCount, 4);
  assert.equal(rjs.matrix.blankPenaltyMarksLost, 0);
  assert.equal(rjs.matrix.negativeMarksLost, 0);
  assert.equal(rjs.matrix.recoverableBlankMarks, 2); // 4 * 1 * 0.5
  assert.deepEqual(rjs.pass_split_pct, { pass1: 60, pass2: 30, pass3: 10 });
  assert.equal(rjs.avg_sec_per_q, 300); // 3000s / 10 Qs
  assert.deepEqual(rjs.origin_breakdown, {
    official_sample: 2,
    past_paper: 5,
    third_party: 1,
    ai_generated: 2,
  });

  // 2. UPSC Prelims: +2 correct, -2/3 wrong (i.e. -1/3 of correctMarks)
  const upsc = computePaperCraftMetrics({
    stageScoring: { correctMarks: 2, wrongPenalty: -(2 / 3), blankPenalty: 0 },
    responses: [
      { confidence: "sure_shot", isCorrect: true },
      { confidence: "sure_shot", isCorrect: false },
      { confidence: "fifty_fifty", isCorrect: true },
      { confidence: "fifty_fifty", isCorrect: true },
      { confidence: "fifty_fifty", isCorrect: false },
      { confidence: "wild_guess", isCorrect: false },
      { isBlank: true },
      { isBlank: true },
    ],
  });
  // 50-50: 2*2 - 1*(2/3) = 4 - 0.6667 = 3.33
  assert.equal(upsc.matrix.evDeltaFiftyFifty, 3.33);
  // Wild guess: 0*2 - 1*(2/3) = -0.67
  assert.equal(upsc.matrix.evDeltaWildGuess, -0.67);
  // Total wrong = 3 (1 sure_shot + 1 fifty_fifty + 1 wild_guess) -> 3 * (2/3) = 2
  assert.equal(upsc.matrix.negativeMarksLost, 2);
  assert.equal(upsc.matrix.blankPenaltyMarksLost, 0);
  assert.equal(upsc.matrix.recoverableBlankMarks, 0);
  assert.equal(upsc.matrix.dangerousMisconceptionsCount, 1);

  // 3. JEE Main: +4 correct, -1 wrong (-1/4 penalty ratio)
  const jee = computePaperCraftMetrics({
    stageScoring: { correctMarks: 4, wrongPenalty: -1, blankPenalty: 0 },
    responses: [
      { confidence: "fifty_fifty", isCorrect: true },
      { confidence: "fifty_fifty", isCorrect: false },
      { confidence: "fifty_fifty", isCorrect: false },
      { confidence: "fifty_fifty", isCorrect: false },
      { confidence: "wild_guess", isCorrect: false },
      { confidence: "wild_guess", isCorrect: false },
    ],
  });
  // 50-50: 1*4 - 3*1 = +1
  assert.equal(jee.matrix.evDeltaFiftyFifty, 1);
  // Wild guess: 0*4 - 2*1 = -2
  assert.equal(jee.matrix.evDeltaWildGuess, -2);
  assert.equal(jee.matrix.negativeMarksLost, 5);
  assert.equal(jee.matrix.dangerousMisconceptionsCount, 0);

  // 4. NLSAT Part A: +1 correct, -0.25 wrong, -0.25 blank
  const nlsat = computePaperCraftMetrics({
    stageScoring: { correctMarks: 1, wrongPenalty: -0.25, blankPenalty: -0.25 },
    pass1Seconds: 2000,
    pass2Seconds: 1500,
    pass3Seconds: 500,
    examBenchmarkSecPerQ: 72,
    responses: [
      { confidence: "high", isCorrect: true, questionOrigin: "official_sample" },
      { confidence: "high", isCorrect: false, questionOrigin: "official_sample" },
      { confidence: "high", isCorrect: false, questionOrigin: "past_paper" },
      { confidence: "fifty_fifty", isCorrect: true, questionOrigin: "third_party" },
      { confidence: "fifty_fifty", isCorrect: true, questionOrigin: "third_party" },
      { confidence: "fifty_fifty", isCorrect: false, questionOrigin: "third_party" },
      { confidence: "low", isCorrect: false, questionOrigin: "ai_generated" },
      { isBlank: true, questionOrigin: "official_sample" },
      { isBlank: true, questionOrigin: "past_paper" },
      { isBlank: true, questionOrigin: "ai_generated" },
    ],
  });

  assert.equal(nlsat.matrix.sureShot.total, 3);
  assert.equal(nlsat.matrix.sureShot.correct, 1);
  assert.equal(nlsat.matrix.sureShot.incorrect, 2);
  assert.equal(nlsat.matrix.dangerousMisconceptionsCount, 2);
  assert.equal(nlsat.matrix.evDeltaFiftyFifty, 1.75); // 2*1 - 1*0.25
  assert.equal(nlsat.matrix.evDeltaWildGuess, -0.25);
  assert.equal(nlsat.matrix.blankCount, 3);
  assert.equal(nlsat.matrix.blankPenaltyMarksLost, 0.75); // 3 * 0.25
  assert.equal(nlsat.matrix.negativeMarksLost, 1); // 4 wrong * 0.25
  assert.equal(nlsat.matrix.recoverableBlankMarks, 0.75); // blank penalty saves
  assert.deepEqual(nlsat.pass_split_pct, { pass1: 50, pass2: 37.5, pass3: 12.5 });
  assert.equal(nlsat.avg_sec_per_q, 400); // 4000 / 10
  assert.ok(
    nlsat.advisories.some((a) => a.includes("Dangerous Misconception"))
  );
  assert.ok(
    nlsat.advisories.some((a) => a.includes("Blank-penalty trap"))
  );
});

test("isolates Dangerous Misconceptions exclusively to non-blank sure_shot incorrect attempts", () => {
  const metrics = computePaperCraftMetrics({
    stageScoring: { correctMarks: 1, wrongPenalty: 0.25, blankPenalty: 0 },
    responses: [
      { confidence: "sure_shot", isCorrect: false },
      { confidence: "high", isCorrect: false },
      { confidence: "high", isCorrect: true },
      { confidence: "fifty_fifty", isCorrect: false },
      { confidence: "wild_guess", isCorrect: false },
      { confidence: "high", isCorrect: false, isBlank: true },
      { confidence: "high", isCorrect: null },
    ],
  });

  assert.equal(metrics.matrix.sureShot.total, 3);
  assert.equal(metrics.matrix.sureShot.correct, 1);
  assert.equal(metrics.matrix.sureShot.incorrect, 2);
  assert.equal(metrics.matrix.dangerousMisconceptionsCount, 2);
  assert.equal(metrics.matrix.blankCount, 2);
});

test("persists sessions in paper_craft_sessions, resolves stage rules, and aggregates track summaries", async () => {
  const { db, trackId, stageIds } = createTestTrack({
    title: "NLSAT 2027 Paper Craft",
    stages: [
      {
        title: "Part A Objective",
        stage_kind: "objective",
        duration_minutes: 90,
        section: {
          title: "Part A Combined",
          question_count: 75,
          marks_weight: 75,
          section_duration_minutes: 90,
          scoring_rules: {
            correct_marks: 1,
            wrong_penalty: 0.25,
            blank_penalty: 0.25,
          },
        },
      },
    ],
  });

  // Session 1: relies on stage exam_sections scoring rules (1 / -0.25 / -0.25) and benchmark (90*60/75 = 72s)
  const s1 = await recordPaperCraftSession({
    trackId,
    stageId: stageIds[0],
    pass1Seconds: 1800,
    pass2Seconds: 1200,
    pass3Seconds: 600,
    responses: [
      { confidence: "high", isCorrect: true, questionOrigin: "official_sample" },
      { confidence: "high", isCorrect: false, questionOrigin: "official_sample" },
      { confidence: "fifty_fifty", isCorrect: true, questionOrigin: "past_paper" },
      { confidence: "fifty_fifty", isCorrect: true, questionOrigin: "past_paper" },
      { confidence: "fifty_fifty", isCorrect: false, questionOrigin: "third_party" },
      { confidence: "low", isCorrect: false, questionOrigin: "ai_generated" },
      { isBlank: true, questionOrigin: "past_paper" },
      { isBlank: true, questionOrigin: "past_paper" },
    ],
  });

  assert.equal(s1.track_id, trackId);
  assert.equal(s1.stage_id, stageIds[0]);
  assert.equal(s1.stage_title, "Part A Objective");
  assert.equal(s1.exam_benchmark_sec_per_q, 72);
  assert.equal(s1.dangerous_misconceptions_count, 1);
  assert.equal(s1.ev_delta_fifty_fifty, 1.75);
  assert.equal(s1.blank_penalty_marks_lost, 0.5);
  assert.equal(s1.negative_marks_lost, 0.75);
  assert.deepEqual(s1.pass_split_pct, {
    pass1: 50,
    pass2: 33.33,
    pass3: 16.67,
  });

  // Session 2: direct counts submission
  const s2 = await recordPaperCraftSession({
    trackId,
    stageId: stageIds[0],
    pass1Seconds: 600,
    pass2Seconds: 600,
    pass3Seconds: 300,
    sureShotCount: 4,
    sureShotCorrect: 2, // 2 dangerous misconceptions
    fiftyFiftyCount: 4,
    fiftyFiftyCorrect: 0, // 4 wrong -> 0 - 4*0.25 = -1.00
    wildGuessCount: 0,
    wildGuessCorrect: 0,
    blankCount: 2, // 2 * 0.25 = 0.50
  });

  assert.equal(s2.dangerous_misconceptions_count, 2);
  assert.equal(s2.ev_delta_fifty_fifty, -1);
  assert.equal(s2.blank_penalty_marks_lost, 0.5);
  assert.equal(s2.negative_marks_lost, 1.5); // (2 sure wrong + 4 fifty wrong) * 0.25

  // Verify raw SQLite table persistence
  const dbRows = db
    .prepare("SELECT * FROM paper_craft_sessions WHERE track_id = ?")
    .all(trackId);
  assert.equal(dbRows.length, 2);

  // Verify listTrackPaperCraftSessions returns newest first & accurate summary
  const listed = await listTrackPaperCraftSessions(trackId);
  assert.equal(listed.sessions.length, 2);
  assert.equal(listed.sessions[0].id, s2.id);
  assert.equal(listed.sessions[1].id, s1.id);
  assert.equal(listed.summary.totalSessions, 2);
  // avg EV delta = (1.75 + (-1)) / 2 = 0.375 -> 0.38
  assert.equal(listed.summary.avgEvDeltaFiftyFifty, 0.38);
  assert.equal(listed.summary.totalDangerousMisconceptions, 3);
  assert.equal(listed.summary.totalBlankPenaltyLost, 1);
  assert.equal(listed.summary.totalNegativeMarksLost, 2.25);
  assert.equal(listed.summary.examBenchmarkSecPerQ, 72);
  // Weighted avgSecPerQ: s1 has 8 Qs @ 450s/Q (3600s), s2 has 10 Qs @ 150s/Q (1500s) -> 5100/18 = 283.33
  assert.equal(listed.summary.avgSecPerQ, 283.33);

  // Error checks
  await assert.rejects(
    () => listTrackPaperCraftSessions("missing-track-id"),
    (err) => err instanceof PaperCraftError && err.status === 404
  );

  await assert.rejects(
    () =>
      recordPaperCraftSession({
        trackId,
        sureShotCount: 3,
        sureShotCorrect: 5,
      }),
    (err) => err instanceof PaperCraftError && err.status === 400
  );
});
