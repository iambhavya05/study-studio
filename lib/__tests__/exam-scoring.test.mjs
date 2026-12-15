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
  gradeQuestion,
  scoreSection,
  scoreStage,
  scoreExamStageRecords,
  transformScore,
  computeAdaptiveRoute,
  parseScoringRules,
  parseGateRules,
  analyzeBlankVsWrongStrategy,
  normalizeErrorLogs,
} = await import("../exams/scoring.ts");

const {
  hasPositiveOralCue,
  extractDatesFromText,
  extractOfficialDateMilestones,
  stripAdministrativeNoiseLines,
  hasAnnualCaWindowCue,
  extractCaThemesFromText,
  extractUniversalScopeNotes,
} = await import("../exams/blueprint-parser.ts");

test("mcq_single applies arbitrary correct_marks, wrong_penalty, and blank_penalty (including negative net)", () => {
  const rules = parseScoringRules({
    correct_marks: 1,
    wrong_penalty: 0.25,
    blank_penalty: 0.25,
  });

  const q1 = {
    id: "q1",
    modality: "mcq_single",
    promptMarkdown: "Which principle governs X?",
    options: ["Alpha", "Beta", "Gamma", "Delta"],
    correctAnswer: "Beta",
  };

  const correctRes = gradeQuestion(q1, { questionId: "q1", answerText: "Beta" }, rules);
  assert.equal(correctRes.outcome, "correct");
  assert.equal(correctRes.marks, 1);
  assert.equal(correctRes.creditFraction, 1);

  const wrongRes = gradeQuestion(q1, { questionId: "q1", answerText: "Alpha" }, rules);
  assert.equal(wrongRes.outcome, "wrong");
  assert.equal(wrongRes.marks, -0.25);

  const blankRes = gradeQuestion(q1, { questionId: "q1", answerText: "" }, rules);
  assert.equal(blankRes.outcome, "blank");
  assert.equal(blankRes.marks, -0.25);

  // Also test +4 / -1 / -0.5 penalty scheme
  const customRules = parseScoringRules({
    correct_marks: 4,
    wrong_penalty: 1,
    blank_penalty: 0.5,
  });
  const sec = scoreSection({
    section: { id: "s1", title: "Objective Core", scoringRules: customRules },
    questions: [
      q1,
      { ...q1, id: "q2" },
      { ...q1, id: "q3" },
      { ...q1, id: "q4" },
    ],
    responses: {
      q1: { questionId: "q1", answerText: "Beta" }, // +4
      q2: { questionId: "q2", answerText: "Gamma" }, // -1
      q3: { questionId: "q3", answerText: "Gamma" }, // -1
      // q4 omitted -> blank -> -0.5
    },
  });

  assert.equal(sec.rawScore, 1.5);
  assert.equal(sec.maxScore, 16);
  assert.equal(sec.correctCount, 1);
  assert.equal(sec.wrongCount, 2);
  assert.equal(sec.blankCount, 1);

  // All wrong + blank can produce negative total raw score without clamping to 0
  const negSec = scoreSection({
    section: { id: "s-neg", title: "All Wrong", scoringRules: rules },
    questions: [q1, { ...q1, id: "q2" }],
    responses: {
      q1: { questionId: "q1", answerText: "Alpha" },
      q2: { questionId: "q2", answerText: "" },
    },
  });
  assert.equal(negSec.rawScore, -0.5);
});

test("mcq_multi_partial handles all 4 partial credit rules accurately", () => {
  const q = {
    id: "qm",
    modality: "mcq_multi_partial",
    promptMarkdown: "Select all prime numbers:",
    options: ["2", "3", "4", "5", "6"],
    correctOptions: ["2", "3", "5"],
  };

  // 1) all_or_nothing
  const allOrNothing = parseScoringRules({
    correct_marks: 6,
    wrong_penalty: 2,
    blank_penalty: 0.5,
    partial_credit_rule: "all_or_nothing",
  });
  assert.equal(
    gradeQuestion(q, { questionId: "qm", selectedOptions: ["2", "3", "5"] }, allOrNothing).marks,
    6
  );
  assert.equal(
    gradeQuestion(q, { questionId: "qm", selectedOptions: ["2", "3"] }, allOrNothing).marks,
    -2
  );
  assert.equal(
    gradeQuestion(q, { questionId: "qm", selectedOptions: [] }, allOrNothing).marks,
    -0.5
  );

  // 2) exact
  const exact = parseScoringRules({
    correct_marks: 6,
    wrong_penalty: 1,
    blank_penalty: 0,
    partial_credit_rule: "exact",
  });
  assert.equal(
    gradeQuestion(q, { questionId: "qm", selectedOptions: ["5", "2", "3"] }, exact).marks,
    6
  );
  assert.equal(
    gradeQuestion(q, { questionId: "qm", selectedOptions: ["2", "3"] }, exact).marks,
    -1
  );

  // 3) subset_no_wrong
  const subsetNoWrong = parseScoringRules({
    correct_marks: 6,
    wrong_penalty: 2,
    blank_penalty: 0,
    partial_credit_rule: "subset_no_wrong",
  });
  const sub2 = gradeQuestion(
    q,
    { questionId: "qm", selectedOptions: ["2", "3"] },
    subsetNoWrong
  );
  assert.equal(sub2.outcome, "partial");
  assert.equal(sub2.marks, 4); // 2/3 * 6
  const subWithWrong = gradeQuestion(
    q,
    { questionId: "qm", selectedOptions: ["2", "3", "4"] },
    subsetNoWrong
  );
  assert.equal(subWithWrong.outcome, "wrong");
  assert.equal(subWithWrong.marks, -2);

  // 4) proportional
  const proportional = parseScoringRules({
    correct_marks: 6,
    wrong_penalty: 2,
    blank_penalty: 0,
    partial_credit_rule: "proportional",
  });
  // 2 correct + 1 wrong => (2 - 1)/3 * 6 = 2
  const propNet = gradeQuestion(
    q,
    { questionId: "qm", selectedOptions: ["2", "3", "4"] },
    proportional
  );
  assert.equal(propNet.outcome, "partial");
  assert.equal(propNet.marks, 2);

  // 1 correct + 1 wrong => net 0 -> wrong penalty
  const propZeroNet = gradeQuestion(
    q,
    { questionId: "qm", selectedOptions: ["2", "4"] },
    proportional
  );
  assert.equal(propZeroNet.outcome, "wrong");
  assert.equal(propZeroNet.marks, -2);
});

test("numerical_tolerance grades inside/outside tolerance window and blanks", () => {
  const rules = parseScoringRules({
    correct_marks: 3,
    wrong_penalty: 1,
    blank_penalty: 0.5,
    numerical_tolerance: 0.05,
  });

  const q = {
    id: "qnum",
    modality: "numerical_tolerance",
    promptMarkdown: "Compute value:",
    expectedNumber: 9.81,
  };

  assert.equal(
    gradeQuestion(q, { questionId: "qnum", numericalValue: 9.85 }, rules).marks,
    3
  );
  assert.equal(
    gradeQuestion(q, { questionId: "qnum", numericalValue: "9.76" }, rules).marks,
    3
  );
  assert.equal(
    gradeQuestion(q, { questionId: "qnum", numericalValue: 9.9 }, rules).marks,
    -1
  );
  assert.equal(
    gradeQuestion(q, { questionId: "qnum", numericalValue: "" }, rules).marks,
    -0.5
  );
  assert.equal(
    gradeQuestion(q, { questionId: "qnum", answerText: "not-a-number" }, rules).marks,
    -1
  );
});

test("matrix_match computes row-pair partial credit cleanly", () => {
  const rules = parseScoringRules({
    correct_marks: 4,
    wrong_penalty: 1,
    blank_penalty: 0,
  });

  const q = {
    id: "qmat",
    modality: "matrix_match",
    promptMarkdown: "Match column I to column II:",
    matrixPairs: {
      P: "1",
      Q: "2",
      R: ["3", "4"],
      S: "1",
    },
  };

  // All 4 rows exact
  const full = gradeQuestion(
    q,
    {
      questionId: "qmat",
      matrixSelections: { P: "1", Q: "2", R: ["4", "3"], S: "1" },
    },
    rules
  );
  assert.equal(full.outcome, "correct");
  assert.equal(full.marks, 4);

  // 3 rows correct, 1 wrong => 3*(4/4) - 1*(1/4) = 2.75
  const partialWithWrong = gradeQuestion(
    q,
    {
      questionId: "qmat",
      matrixSelections: { P: "1", Q: "2", R: ["3", "4"], S: "9" },
    },
    rules
  );
  assert.equal(partialWithWrong.outcome, "partial");
  assert.equal(partialWithWrong.marks, 2.75);

  // 2 rows correct, 2 blank (blank_penalty = 0) => 2.0
  const partialWithBlanks = gradeQuestion(
    q,
    {
      questionId: "qmat",
      matrixSelections: { P: "1", Q: "2" },
    },
    rules
  );
  assert.equal(partialWithBlanks.outcome, "partial");
  assert.equal(partialWithBlanks.marks, 2);
});

test("passage_case_set aggregates child items and rubric modalities support 0..1 scores", () => {
  const rules = parseScoringRules({
    correct_marks: 2,
    wrong_penalty: 0.5,
    blank_penalty: 0,
  });

  const passageQ = {
    id: "p1",
    modality: "passage_case_set",
    promptMarkdown: "Read case facts",
    passageMarkdown: "Case text...",
    subQuestions: [
      {
        id: "p1-a",
        modality: "mcq_single",
        promptMarkdown: "Sub Q1",
        options: ["Yes", "No"],
        correctAnswer: "Yes",
      },
      {
        id: "p1-b",
        modality: "numerical_tolerance",
        promptMarkdown: "Sub Q2",
        expectedNumber: 100,
        numericalTolerance: 5,
      },
      {
        id: "p1-c",
        modality: "written_short",
        promptMarkdown: "Sub Q3",
      },
    ],
  };

  const res = gradeQuestion(
    passageQ,
    {
      questionId: "p1",
      subResponses: {
        "p1-a": { questionId: "p1-a", answerText: "Yes" }, // +2
        "p1-b": { questionId: "p1-b", numericalValue: 50 }, // -0.5
        "p1-c": { questionId: "p1-c", answerText: "Reasoning...", rubricScore: 0.75 }, // +1.5
      },
    },
    rules
  );

  assert.equal(res.outcome, "partial");
  assert.equal(res.marks, 3); // 2 - 0.5 + 1.5
  assert.equal(res.maxMarks, 6);
  assert.equal(res.subResults?.length, 3);

  // Check all rubric-graded modalities directly
  for (const modality of [
    "written_short",
    "written_essay",
    "listening_audio",
    "speaking_recorded",
    "oral_interview_viva",
  ]) {
    const r = gradeQuestion(
      { id: `m-${modality}`, modality, promptMarkdown: "Prompt" },
      { questionId: `m-${modality}`, answerText: "Response", rubricScore: 0.6 },
      parseScoringRules({ correct_marks: 10, wrong_penalty: 0, blank_penalty: 1 })
    );
    assert.equal(r.outcome, "partial");
    assert.equal(r.marks, 6);

    const rBlank = gradeQuestion(
      { id: `b-${modality}`, modality, promptMarkdown: "Prompt" },
      { questionId: `b-${modality}` },
      parseScoringRules({ correct_marks: 10, wrong_penalty: 0, blank_penalty: 1 })
    );
    assert.equal(rBlank.outcome, "blank");
    assert.equal(rBlank.marks, -1);
  }
});

test("Section qualifying-only, sectional cutoffs, and Paper Exemption Carry-Forward work together", () => {
  const qSet = (prefix, count) =>
    Array.from({ length: count }, (_, idx) => ({
      id: `${prefix}-${idx + 1}`,
      modality: "mcq_single",
      promptMarkdown: `Q${idx + 1}`,
      options: ["A", "B"],
      correctAnswer: "A",
    }));

  const meritQuestions = qSet("m", 10);
  const qualQuestions = qSet("q", 10);
  const exemptQuestions = qSet("e", 10);

  const meritResponses = Object.fromEntries(
    meritQuestions.map((q, i) => [
      q.id,
      { questionId: q.id, answerText: i < 8 ? "A" : "B" }, // 8/10 = 80%
    ])
  );
  const qualFailResponses = Object.fromEntries(
    qualQuestions.map((q, i) => [
      q.id,
      { questionId: q.id, answerText: i < 2 ? "A" : "B" }, // 2/10 = 20%
    ])
  );
  const qualPassResponses = Object.fromEntries(
    qualQuestions.map((q, i) => [
      q.id,
      { questionId: q.id, answerText: i < 5 ? "A" : "B" }, // 5/10 = 50%
    ])
  );

  const meritRules = parseScoringRules({
    correct_marks: 10,
    wrong_penalty: 0,
    blank_penalty: 0,
    sectional_cutoff: 50,
    exemption_threshold: 60,
  });

  const qualRules = parseScoringRules({
    correct_marks: 10,
    wrong_penalty: 0,
    blank_penalty: 0,
    is_qualifying_only: true,
    sectional_cutoff: 33,
  });

  // Case A: Merit scores 80% (earns exemption >=60%), Exempt section skipped & preserved,
  // but Qualifying-only section fails sectional cutoff (20 < 33) -> stage NOT qualified!
  const stageFailQual = scoreStage({
    stageTitle: "Stage 1",
    gateRules: parseGateRules({
      qualifying_min_percent: 50,
      counts_toward_merit: true,
    }),
    sections: [
      {
        section: { id: "sec-merit", title: "Merit Paper", scoringRules: meritRules },
        questions: meritQuestions,
        responses: meritResponses,
      },
      {
        section: { id: "sec-qual", title: "Qualifying Paper", scoringRules: qualRules },
        questions: qualQuestions,
        responses: qualFailResponses,
      },
      {
        section: {
          id: "sec-exempt",
          title: "Previously Exempted Paper",
          scoringRules: meritRules,
          isExempt: true,
        },
        questions: exemptQuestions,
        responses: {}, // skipped!
      },
    ],
  });

  assert.equal(stageFailQual.qualified, false);
  // Merit score MUST exclude qualifying-only section and skipped exempt section
  assert.equal(stageFailQual.rawScore, 80);
  assert.equal(stageFailQual.maxScore, 100);
  assert.equal(stageFailQual.meritScore, 80);

  const exemptRes = stageFailQual.sectionResults[2];
  assert.equal(exemptRes.isExempt, true);
  assert.equal(exemptRes.exemptStatusPreserved, true);
  assert.equal(exemptRes.nextIsExempt, true);
  assert.equal(exemptRes.passedSectionalCutoff, true);
  assert.equal(exemptRes.questionResults.length, 0);

  // sec-merit earned 80% >= 60% exemption_threshold
  assert.equal(stageFailQual.sectionResults[0].newlyEarnedExemption, true);
  assert.ok(stageFailQual.newlyExemptedSectionIds.includes("sec-merit"));
  assert.ok(stageFailQual.exemptedSectionIds.includes("sec-exempt"));
  assert.ok(stageFailQual.exemptedSectionIds.includes("sec-merit"));

  // Case B: Qualifying paper passes (50 >= 33) -> qualified = true, merit score remains 80 (not 130!)
  const stagePass = scoreStage({
    stageTitle: "Stage 1",
    gateRules: parseGateRules({
      qualifying_min_percent: 50,
      counts_toward_merit: true,
    }),
    sections: [
      {
        section: { id: "sec-merit", title: "Merit Paper", scoringRules: meritRules },
        questions: meritQuestions,
        responses: meritResponses,
      },
      {
        section: { id: "sec-qual", title: "Qualifying Paper", scoringRules: qualRules },
        questions: qualQuestions,
        responses: qualPassResponses,
      },
      {
        section: {
          id: "sec-exempt",
          title: "Previously Exempted Paper",
          scoringRules: meritRules,
          isExempt: true,
        },
        questions: exemptQuestions,
        responses: {},
      },
    ],
  });

  assert.equal(stagePass.qualified, true);
  assert.equal(stagePass.meritScore, 80);
  assert.equal(stagePass.allSectionsRawScore, 130);
});

test("Stage gates: counts_toward_merit=false, qualifying_min_percent, shortlist_ratio, and adaptive routing", () => {
  const routing = {
    upper_threshold_fraction: 0.75,
    lower_threshold_fraction: 0.4,
  };

  assert.equal(computeAdaptiveRoute(0.85, routing), "harder");
  assert.equal(computeAdaptiveRoute(0.75, routing), "harder");
  assert.equal(computeAdaptiveRoute(0.6, routing), "standard");
  assert.equal(computeAdaptiveRoute(0.4, routing), "standard");
  assert.equal(computeAdaptiveRoute(0.39, routing), "easier");

  const mod1Questions = Array.from({ length: 4 }, (_, i) => ({
    id: `a-${i}`,
    modality: "mcq_single",
    promptMarkdown: `Q${i}`,
    options: ["A", "B"],
    correctAnswer: "A",
  }));

  const mod1Rules = parseScoringRules({
    correct_marks: 1,
    wrong_penalty: 0,
    blank_penalty: 0,
    adaptive_routing: routing,
  });

  // 3/4 = 0.75 -> 'harder', plus shortlist_ratio 0.2 (top 20% -> >=80th percentile)
  const highAttempt = scoreStage({
    gateRules: parseGateRules({
      qualifying_min_percent: 50,
      shortlist_ratio: 0.2,
      counts_toward_merit: false,
    }),
    sections: [
      {
        section: { id: "m1", title: "Module 1", scoringRules: mod1Rules },
        questions: mod1Questions,
        responses: {
          "a-0": { questionId: "a-0", answerText: "A" },
          "a-1": { questionId: "a-1", answerText: "A" },
          "a-2": { questionId: "a-2", answerText: "A" },
          "a-3": { questionId: "a-3", answerText: "B" },
        },
      },
    ],
    cohortScores: [1, 1.5, 2, 2.5, 3, 3.5, 4, 2, 2, 1], // raw=3 is >7 of 10, eq 1 => 75th percentile < 80!
  });

  assert.equal(highAttempt.adaptiveRoute, "harder");
  assert.equal(highAttempt.countsTowardMerit, false);
  assert.equal(highAttempt.meritScore, 0);
  assert.equal(highAttempt.shortlistEvaluated, true);
  assert.equal(highAttempt.shortlistRequiredPercentile, 80);
  assert.equal(highAttempt.shortlistPassed, false);
  assert.equal(highAttempt.qualified, false);

  // With candidatePercentile = 85 -> passes shortlist_ratio 0.2
  const shortlistedAttempt = scoreStage({
    gateRules: parseGateRules({
      qualifying_min_percent: 50,
      shortlist_ratio: 0.2,
      counts_toward_merit: true,
    }),
    sections: [
      {
        section: { id: "m1", title: "Module 1", scoringRules: mod1Rules },
        questions: mod1Questions,
        responses: {
          "a-0": { questionId: "a-0", answerText: "A" },
          "a-1": { questionId: "a-1", answerText: "A" },
          "a-2": { questionId: "a-2", answerText: "B" },
          "a-3": { questionId: "a-3", answerText: "B" },
        },
      },
    ],
    candidatePercentile: 85,
  });

  assert.equal(shortlistedAttempt.adaptiveRoute, "standard");
  assert.equal(shortlistedAttempt.shortlistPassed, true);
  assert.equal(shortlistedAttempt.qualified, true);
});

test("All 5 score scale transforms (raw, scaled_band, composite, percentile, stanine)", () => {
  // 1) raw
  assert.equal(
    transformScore({
      rawScore: -2.5,
      maxScore: 40,
      scaleTransform: "raw",
    }),
    -2.5
  );

  // 2) scaled_band (e.g. 200..800 or 0..9)
  assert.equal(
    transformScore({
      rawScore: 50,
      maxScore: 100,
      scaleTransform: "scaled_band",
      scaleMin: 200,
      scaleMax: 800,
    }),
    500
  );
  assert.equal(
    transformScore({
      rawScore: 100,
      maxScore: 100,
      scaleTransform: "scaled_band",
      scaleMin: 0,
      scaleMax: 9,
    }),
    9
  );

  // 3) composite weighted across sections (60% weight on 100%, 40% weight on 50% => 80%)
  assert.equal(
    transformScore({
      rawScore: 150,
      maxScore: 200,
      scaleTransform: "composite",
      scaleMin: 0,
      scaleMax: 100,
      sectionContributions: [
        { rawScore: 100, maxScore: 100, weight: 60 },
        { rawScore: 50, maxScore: 100, weight: 40 },
      ],
    }),
    80
  );

  // 4) percentile (with cohortScores and continuous fallback)
  assert.equal(
    transformScore({
      rawScore: 75,
      maxScore: 100,
      scaleTransform: "percentile",
      cohortScores: [20, 40, 60, 80],
    }),
    75
  );
  const pLow = transformScore({
    rawScore: 20,
    maxScore: 100,
    scaleTransform: "percentile",
  });
  const pHigh = transformScore({
    rawScore: 95,
    maxScore: 100,
    scaleTransform: "percentile",
  });
  assert.ok(pHigh > pLow && pLow >= 0 && pHigh <= 100);

  // 5) stanine (1..9 integer scale)
  const st1 = transformScore({
    rawScore: 10,
    maxScore: 100,
    scaleTransform: "stanine",
    cohortScores: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
  });
  const st5 = transformScore({
    rawScore: 55,
    maxScore: 100,
    scaleTransform: "stanine",
    cohortScores: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
  });
  const st9 = transformScore({
    rawScore: 100,
    maxScore: 100,
    scaleTransform: "stanine",
    cohortScores: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
  });
  assert.equal(st1, 2); // 5th percentile -> stanine 2
  assert.equal(st5, 5); // 50th percentile -> stanine 5
  assert.equal(st9, 8); // 95th percentile (0.5 equal out of 10 = 95%) -> stanine 8
  assert.equal(
    transformScore({
      rawScore: 100,
      maxScore: 100,
      scaleTransform: "stanine",
    }),
    9
  );
});

test("scoreExamStageRecords, listening_audio objective modes, matrix subset_no_wrong/exact, and shortlist_ratio > 1", () => {
  const matQ = {
    id: "qm-edge",
    modality: "matrix_match",
    promptMarkdown: "Match pairs",
    matrixPairs: { R1: "A", R2: "B", R3: "C" },
  };
  const subsetRules = parseScoringRules({
    correct_marks: 3,
    wrong_penalty: 1,
    blank_penalty: 0,
    partial_credit_rule: "subset_no_wrong",
  });
  assert.equal(
    gradeQuestion(
      matQ,
      { questionId: "qm-edge", matrixSelections: { R1: "A", R2: "B" } },
      subsetRules
    ).marks,
    2
  );
  assert.equal(
    gradeQuestion(
      matQ,
      { questionId: "qm-edge", matrixSelections: { R1: "A", R2: "WRONG" } },
      subsetRules
    ).marks,
    -1
  );

  const exactRules = parseScoringRules({
    correct_marks: 3,
    wrong_penalty: 1,
    blank_penalty: 0,
    partial_credit_rule: "exact",
  });
  assert.equal(
    gradeQuestion(
      matQ,
      { questionId: "qm-edge", matrixSelections: { R1: "A", R2: "B" } },
      exactRules
    ).marks,
    -1
  );

  const listeningMcq = {
    id: "ql-mcq",
    modality: "listening_audio",
    promptMarkdown: "Audio MCQ",
    options: ["One", "Two"],
    correctAnswer: "Two",
  };
  assert.equal(
    gradeQuestion(
      listeningMcq,
      { questionId: "ql-mcq", answerText: "Two" },
      parseScoringRules({ correct_marks: 5, wrong_penalty: 1, blank_penalty: 0 })
    ).marks,
    5
  );

  const stage = {
    id: "stg-1",
    track_id: "trk-1",
    title: "Universal Stage",
    stage_kind: "hybrid",
    stage_date: null,
    duration_minutes: 60,
    timer_mode: "combined",
    gate_rules_json: JSON.stringify({
      qualifying_min_percent: 40,
      shortlist_ratio: 10, // top 1/10 = top 10% => >=90th percentile
      counts_toward_merit: true,
    }),
    order_index: 0,
  };
  const sections = [
    {
      id: "sec-1",
      track_id: "trk-1",
      stage_id: "stg-1",
      subject_id: null,
      title: "Section Alpha",
      modalities_json: '["mcq_single"]',
      question_count: 2,
      marks_weight: 50,
      section_duration_minutes: 30,
      scoring_rules_json: JSON.stringify({
        correct_marks: 10,
        wrong_penalty: 2.5,
        blank_penalty: 0,
        scale_transform: "scaled_band",
        scale_min: 100,
        scale_max: 500,
      }),
      is_optional: false,
      is_exempt: false,
      order_index: 0,
    },
  ];
  const res = scoreExamStageRecords({
    stage,
    sections,
    questionsBySectionId: {
      "sec-1": [
        {
          id: "q1",
          modality: "mcq_single",
          promptMarkdown: "Q1",
          options: ["X", "Y"],
          correctAnswer: "X",
        },
        {
          id: "q2",
          modality: "mcq_single",
          promptMarkdown: "Q2",
          options: ["X", "Y"],
          correctAnswer: "Y",
        },
      ],
    },
    responsesBySectionId: {
      "sec-1": {
        q1: { questionId: "q1", answerText: "X" },
        q2: { questionId: "q2", answerText: "Y" },
      },
    },
    candidatePercentile: 92,
  });

  assert.equal(res.qualified, true);
  assert.equal(res.shortlistRequiredPercentile, 90);
  assert.equal(res.scaledScore, 500);
});

test("analyzeBlankVsWrongStrategy identifies blank-penalty traps accurately", () => {
  const report = analyzeBlankVsWrongStrategy([
    {
      id: "sec-trap",
      title: "Part A Objective",
      scoringRules: { correct_marks: 1, wrong_penalty: 0.25, blank_penalty: 0.25 },
    },
    {
      id: "sec-std",
      title: "Standard MCQ",
      scoringRules: { correct_marks: 1, wrong_penalty: 0.25, blank_penalty: 0 },
    },
  ]);

  assert.equal(report.hasAnyBlankPenaltyTrap, true);
  assert.equal(report.sections[0].isGuessStrictlyDominant, true);
  assert.equal(report.sections[0].recommendNeverLeaveBlank, true);
  assert.ok(report.sections[0].expectedGuessDeltaVsBlank > 0.3);
  assert.equal(report.sections[1].isGuessStrictlyDominant, false);
  assert.equal(report.sections[1].recommendNeverLeaveBlank, false);
});

test("normalizeErrorLogs validates, deduplicates, and preserves allowed cause tags", () => {
  const cleaned = normalizeErrorLogs(
    [
      {
        questionId: "q1",
        sectionId: "s1",
        sectionTitle: "Part A",
        promptExcerpt: "Crucial inference stem",
        outcome: "blank",
        cause: "left_blank",
        note: "Ran short on clock, forgot to guess.",
      },
      {
        questionId: "q1",
        sectionId: "s1",
        cause: "silly_slip",
        note: "Duplicate should be dropped",
      },
      {
        questionId: "q2",
        sectionId: "s1",
        outcome: "wrong",
        cause: "invalid_enum_fallback",
        note: "Applied outside knowledge",
      },
      { questionId: "", sectionId: "s1" },
    ],
    "2026-12-14T10:00:00Z"
  );

  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].cause, "left_blank");
  assert.equal(cleaned[1].cause, "conceptual_gap");
  assert.equal(cleaned[1].loggedAt, "2026-12-14T10:00:00Z");
});

test("hasPositiveOralCue ignores negated interview mentions while catching positive viva stages", () => {
  assert.equal(
    hasPositiveOralCue("Admissions are strictly on written Parts A & B. Interview: None."),
    false
  );
  assert.equal(
    hasPositiveOralCue("There is no interview or viva voce conducted for admission."),
    false
  );
  assert.equal(
    hasPositiveOralCue("Oral Board: N/A (merit calculated out of 150 marks)."),
    false
  );
  assert.equal(
    hasPositiveOralCue("Shortlisted candidates appear for Stage 2 Personality Test and Viva Voce."),
    true
  );
});

test("extractDatesFromText and extractOfficialDateMilestones normalize natural English dates", () => {
  const sample = `
    Application window opens on 15 January 2027.
    Last date to submit application form: March 23, 2027.
    Admit card release: 10/04/2027.
    Exam date conducted on 25 April 2027. Invalid 31 Feb 2027 ignored.
  `;
  const dates = extractDatesFromText(sample);
  assert.deepEqual(dates, [
    "2027-01-15",
    "2027-03-23",
    "2027-04-10",
    "2027-04-25",
  ]);

  const milestones = extractOfficialDateMilestones(sample);
  assert.ok(milestones.some((m) => m.title === "Application Window Opens" && m.event_date === "2027-01-15"));
  assert.ok(milestones.some((m) => m.title === "Application Window Closes" && m.event_date === "2027-03-23"));
  assert.ok(milestones.some((m) => m.title === "Admit Card / Hall Ticket" && m.event_date === "2027-04-10"));
  assert.ok(milestones.some((m) => m.title === "Official Exam Date" && m.event_date === "2027-04-25"));
});

test("stripAdministrativeNoiseLines removes fee/logistics lines while keeping exam structure rules", () => {
  const mixed = [
    "Part A carries 75 MCQs with -0.25 negative marking for each wrong or unanswered question.",
    "Application fee: Rs 3,500 General; Rs 3,000 SC/ST.",
    "Off-campus housing with meals costs Rs 1,88,200 per year.",
    "Upload passport-size photograph and black ink on white paper signature.",
    "Part B carries 75 marks for short problem solving and analytical essay.",
  ].join("\n");

  const stripped = stripAdministrativeNoiseLines(mixed);
  assert.ok(stripped.includes("Part A carries 75 MCQs"));
  assert.ok(stripped.includes("Part B carries 75 marks"));
  assert.equal(stripped.includes("Rs 3,500"), false);
  assert.equal(stripped.includes("1,88,200"), false);
  assert.equal(stripped.includes("passport-size photograph"), false);
});

test("hasAnnualCaWindowCue, extractCaThemesFromText, and extractUniversalScopeNotes extract universal study scope", () => {
  const sample = `
    Coverage spans roughly the past 12 months of news before exam day, including Supreme Court judgments,
    new bills and amendments, government policy, environment and climate, science and technology, and culture & society.
    Candidates are expected to need no prior knowledge of law; passages blend skills without fixed area weights.
  `;

  assert.equal(hasAnnualCaWindowCue(sample), true);
  assert.equal(hasAnnualCaWindowCue("Short 4-week sprint review."), false);

  const themes = extractCaThemesFromText(sample);
  assert.ok(themes.includes("Courts & Constitutional"));
  assert.ok(themes.includes("Bills & Laws"));
  assert.ok(themes.includes("Environment & Climate"));
  assert.ok(themes.includes("Science & Technology"));

  const notes = extractUniversalScopeNotes(sample, 137);
  assert.ok(notes.some((n) => /no prior domain prerequisite/i.test(n)));
  assert.ok(notes.some((n) => /mixed-skill passages/i.test(n)));
  assert.ok(notes.some((n) => /taper buffer/i.test(n)));
});
