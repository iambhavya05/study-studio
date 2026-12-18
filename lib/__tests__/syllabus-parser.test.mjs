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

const { createSubject, deleteSubject, getSubject } = await import("../db.ts");
const {
  listObjectivesWithMetrics,
  seedObjectivesFromSyllabus,
  updateObjective,
} = await import("../objectives-store.ts");
const { parseSyllabusDeterministic } = await import("../syllabus-parser.ts");

const createdSubjectIds = [];

after(async () => {
  for (const id of createdSubjectIds) {
    try {
      await deleteSubject(id);
    } catch {
      // ignore cleanup failures
    }
  }
});

const NLSAT_SYLLABUS = `Syllabus

All candidates seeking admission to the programme shall appear for the National Law School Admission Test for Bachelors of Laws (NLSAT-LLB). The NLSAT-LLB will have a single question paper comprising two parts – Parts A and B. All candidates shall be required to attempt both parts of the question paper. The examination shall be for a duration of 150 minutes.

Part A

Part A will consist of 75 Multiple-Choice Questions and shall be for a maximum of 75 marks. Each question will be of one mark. 0.25 marks shall be deducted for each wrong answer, and for each unanswered question. Part A of the NLSAT-LLB will consist of questions relating to the following:

Reading and Comprehension
General Awareness
Critical Reasoning


Part B

Part B shall consist of subjective questions, which shall be for a maximum of 75 marks. In Part B, candidates will be tested on the following:

Legal Aptitude/Reasoning: Legal aptitude will consist of problem-based questions. Students will be expected to write short answers in response. Prior knowledge of the law is not expected.
Analytical Ability: Candidates will be required to write an essay on a topic/question. They will be tested on their knowledge of the issue, the ability to make cogent written arguments and the ability to write a well-structured essay. Knowledge of the law is not expected.
In case where more than one candidate obtains the same aggregate score of Part A and Part B, the marks obtained in Part B shall be used to break the tie between them and determine their rank.

Note: The applicable reservation policy shall be applied at each stage of the admissions process.`;

test("parseSyllabusDeterministic breaks down NLSAT-LLB syllabus into Parts A/B, rules, and weighted Topics", () => {
  const bp = parseSyllabusDeterministic(NLSAT_SYLLABUS, {
    subjectTitle: "LLB admission",
    subjectObjective: "NLSAT",
  });

  assert.equal(bp.examName, "NLSAT-LLB");
  assert.equal(bp.durationMinutes, 150);
  assert.equal(bp.totalMarks, 150);
  assert.ok(bp.tieBreakerRule && bp.tieBreakerRule.includes("Part B"));
  assert.ok(
    bp.eligibilityOrPolicyNotes?.some((n) => /reservation policy/i.test(n))
  );

  assert.equal(bp.parts.length, 2);

  const partA = bp.parts[0];
  assert.match(partA.title, /^Part A/);
  assert.equal(partA.marks, 75);
  assert.equal(partA.questionCount, 75);
  assert.equal(partA.negativeMarkingPerWrong, 0.25);
  assert.equal(partA.negativeMarkingUnanswered, 0.25);
  assert.equal(partA.format, "mcq");
  assert.equal(partA.isTieBreaker, false);
  assert.deepEqual(
    partA.topics.map((t) => t.title),
    ["Reading and Comprehension", "General Awareness", "Critical Reasoning"]
  );
  assert.deepEqual(
    partA.topics.map((t) => t.marks),
    [25, 25, 25]
  );

  const partB = bp.parts[1];
  assert.match(partB.title, /^Part B/);
  assert.equal(partB.marks, 75);
  assert.equal(partB.isTieBreaker, true);
  assert.deepEqual(
    partB.topics.map((t) => t.title),
    ["Legal Aptitude/Reasoning", "Analytical Ability"]
  );
  assert.equal(partB.topics[0].format, "subjective_short");
  assert.equal(partB.topics[1].format, "essay");
  assert.equal(partB.topics[1].targetBloomLevel, "create");
  assert.deepEqual(
    partB.topics.map((t) => t.marks),
    [37.5, 37.5]
  );
});

test("parseSyllabusDeterministic handles bulleted Unit/Module outlines with inline marks", () => {
  const modular = `
Unit 1: Constitutional Design (30 Marks)
- Fundamental Rights [15 marks]
- Writ Jurisdiction [15 marks]

Unit 2: Contract Remedies (20 Marks)
1. Breach and Damages
2. Specific Relief
`;

  const bp = parseSyllabusDeterministic(modular, {
    subjectTitle: "Bar Prep",
  });
  assert.equal(bp.parts.length, 2);
  assert.equal(bp.totalMarks, 50);
  assert.deepEqual(
    bp.parts[0].topics.map((t) => [t.title, t.marks]),
    [
      ["Fundamental Rights", 15],
      ["Writ Jurisdiction", 15],
    ]
  );
  assert.deepEqual(
    bp.parts[1].topics.map((t) => [t.title, t.marks]),
    [
      ["Breach and Damages", 10],
      ["Specific Relief", 10],
    ]
  );
});

test("seedObjectivesFromSyllabus persists Parts + Topics hierarchically and computes weighted parent rollups", async () => {
  const bp = parseSyllabusDeterministic(NLSAT_SYLLABUS, {
    subjectTitle: "LLB admission",
    subjectObjective: "NLSAT",
  });

  const subject = await createSubject({
    title: "LLB admission (Syllabus Test)",
    objective: "NLSAT",
    domain_category: "legal",
    syllabus_text: NLSAT_SYLLABUS,
    syllabus_meta_json: JSON.stringify(bp),
  });
  createdSubjectIds.push(subject.id);

  const seeded = await seedObjectivesFromSyllabus(subject.id, bp, {
    replaceExisting: true,
  });

  // 2 Parts + 5 Topics = 7 objectives
  assert.equal(seeded.length, 7);

  const parents = seeded.filter((o) => !o.parent_id);
  const children = seeded.filter((o) => Boolean(o.parent_id));
  assert.equal(parents.length, 2);
  assert.equal(children.length, 5);
  assert.equal(parents[0].isGroupParent, true);
  assert.equal(parents[0].childObjectiveCount, 3);
  assert.equal(parents[1].childObjectiveCount, 2);

  // Active objective should default to the first study Topic ("Reading and Comprehension")
  const refreshedSubj = await getSubject(subject.id);
  assert.ok(refreshedSubj?.active_objective_id);
  const activeTopic = seeded.find(
    (o) => o.id === refreshedSubj.active_objective_id
  );
  assert.equal(activeTopic?.title, "Reading and Comprehension");

  // Mark one topic in Part A mastered -> Part A rolls up to ~33% (25/75), Part B stays 0%
  await updateObjective(activeTopic.id, { status: "mastered" });
  const afterUpdate = await listObjectivesWithMetrics(subject.id);
  const updatedPartA = afterUpdate.find((o) => o.id === parents[0].id);
  const updatedPartB = afterUpdate.find((o) => o.id === parents[1].id);
  assert.equal(updatedPartA?.studyPercent, 33);
  assert.equal(updatedPartA?.verifiedPercent, 33);
  assert.equal(updatedPartA?.completedChildCount, 1);
  assert.equal(updatedPartB?.studyPercent, 0);
});
