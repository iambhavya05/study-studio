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

// Register an in-process TypeScript transpiler + extensionless relative resolver
// so `node --test lib/__tests__/knowledge-gaps.test.mjs` runs .ts modules directly.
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
  LOCAL_GUEST_USER_ID,
  createDoubtMessage,
  createEvaluationWithQuestions,
  createSourceWithChunks,
  createSubject,
  deleteSubject,
  getDb,
  newId,
  nowIso,
} = await import("../db.ts");

const {
  computeBlockFrictionScore,
  listChunkDwellSegments,
  listSubjectKnowledgeGaps,
  recomputeSubjectKnowledgeGaps,
  updateKnowledgeGapStatus,
  upsertChunkDwellSegments,
} = await import("../analytics/knowledge-gaps.ts");

const createdSubjectIds = [];

after(async () => {
  for (const subjectId of createdSubjectIds) {
    try {
      await deleteSubject(subjectId);
    } catch {
      // Best-effort test cleanup
    }
  }
});

test("computeBlockFrictionScore returns zero friction for normal reading pace and clamps invalid inputs", () => {
  const normal = computeBlockFrictionScore({
    dwellMs: 10_000,
    wordCount: 40,
    avgMsPerWord: 250,
    revisitCount: 0,
    doubtCount: 0,
    redOrangeHighlightCount: 0,
    evalMissCount: 0,
    tutorMistakeCount: 0,
  });

  assert.equal(normal.score, 0);
  assert.equal(normal.dwellRatio, 1);
  assert.equal(normal.zScore, 0);
  assert.deepEqual(normal.signals.reasons, []);

  const sanitized = computeBlockFrictionScore({
    dwellMs: Number.NaN,
    wordCount: -10,
    avgMsPerWord: -5,
    revisitCount: -2,
    doubtCount: 0,
    redOrangeHighlightCount: 0,
    evalMissCount: 0,
    tutorMistakeCount: 0,
  });
  assert.equal(sanitized.score, 0);
  assert.equal(sanitized.signals.dwell_ms, 0);
  assert.equal(sanitized.signals.revisit_count, 0);
});

test("computeBlockFrictionScore fuses multi-signal friction, caps at 100, and builds readable reasons", () => {
  const res = computeBlockFrictionScore({
    dwellMs: 34_000,
    wordCount: 40,
    avgMsPerWord: 250,
    revisitCount: 3,
    doubtCount: 2,
    redOrangeHighlightCount: 2,
    evalMissCount: 1,
    tutorMistakeCount: 1,
    blockLabel: "Para 4",
  });

  assert.equal(res.dwellRatio, 3.4);
  assert.ok(res.zScore > 2, `Expected zScore > 2, got ${res.zScore}`);
  assert.equal(res.score, 100);
  assert.ok(
    res.signals.reasons.includes("Spent 3.4x expected reading time on Para 4")
  );
  assert.ok(res.signals.reasons.includes("Revisited 3x"));
  assert.ok(res.signals.reasons.includes("2 doubts asked"));
  assert.ok(res.signals.reasons.includes("2 red/orange struggle highlights"));
  assert.ok(res.signals.reasons.includes("Missed evaluation question"));
  assert.ok(res.signals.reasons.includes("Diagnosed Socratic tutor mistake"));
});

test("upsertChunkDwellSegments caps single-flush dwell at 60_000 ms, accumulates deltas, and isolates users", async () => {
  const subject = await createSubject({
    title: "__test_dwell_subject__",
    objective: "Verify dwell upsert clamping and accumulation",
    domain_category: "infra",
  });
  createdSubjectIds.push(subject.id);

  const { chunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Consensus Notes",
    source_type: "manual",
    original_ref: "manual://dwell-test",
    raw_text: "Block zero. Block one.",
    chunks: [
      {
        chapter_title: "Ch 1",
        topic_title: "Leader Election",
        content_markdown: "First paragraph.\n\nSecond paragraph on split votes.",
      },
    ],
  });
  const chunk = chunks[0];
  const userA = LOCAL_GUEST_USER_ID;
  const userB = "__test_other_user__";

  // First flush attempts 95_000 ms -> capped to 60_000 ms
  const first = await upsertChunkDwellSegments({
    userId: userA,
    subjectId: subject.id,
    chunkId: chunk.id,
    segments: [
      {
        block_index: 1,
        block_hash: "hash-b1",
        block_excerpt: "Second paragraph on split votes.",
        dwell_ms_delta: 95_000,
        revisit_delta: 1,
      },
    ],
  });

  assert.equal(first.length, 1);
  assert.equal(first[0].dwell_ms, 60_000);
  assert.equal(first[0].revisit_count, 1);

  // Second flush adds 15_000 ms + 2 revisits + block 0
  const second = await upsertChunkDwellSegments({
    userId: userA,
    subjectId: subject.id,
    chunkId: chunk.id,
    segments: [
      {
        block_index: 1,
        block_hash: "hash-b1",
        block_excerpt: "Second paragraph on split votes.",
        dwell_ms_delta: 15_000,
        revisit_delta: 2,
      },
      {
        block_index: 0,
        block_hash: "hash-b0",
        block_excerpt: "First paragraph.",
        dwell_ms_delta: 4_000,
        revisit_delta: 0,
      },
    ],
  });

  assert.equal(second.length, 2);
  assert.equal(second[0].block_index, 0);
  assert.equal(second[0].dwell_ms, 4_000);
  assert.equal(second[1].block_index, 1);
  assert.equal(second[1].dwell_ms, 75_000);
  assert.equal(second[1].revisit_count, 3);

  // Different user has empty dwell list
  assert.deepEqual(await listChunkDwellSegments(chunk.id, userB), []);
});

test("recomputeSubjectKnowledgeGaps fuses SQLite signals, ranks gaps, and preserves resolved status unless score jumps > +15", async () => {
  const db = getDb();
  const subject = await createSubject({
    title: "__test_knowledge_gaps_subject__",
    objective: "Verify multi-signal gap detection and resolved preservation",
    domain_category: "medical",
  });
  createdSubjectIds.push(subject.id);

  const { chunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Renal Physiology",
    source_type: "manual",
    original_ref: "manual://renal-test",
    raw_text: "Renal physiology overview and countercurrent multiplier.",
    chunks: [
      {
        chapter_title: "Ch 1",
        topic_title: "Glomerular Filtration Rate",
        content_markdown:
          "GFR depends on Starling forces across the glomerular capillary membrane.\n\n" +
          "Efferent arteriole constriction increases filtration fraction while decreasing renal plasma flow.",
      },
      {
        chapter_title: "Ch 2",
        topic_title: "Countercurrent Multiplier",
        content_markdown:
          "The loop of Henle establishes a corticopapillary osmotic gradient via NKCC2 transport.",
      },
    ],
  });

  const [chunkA, chunkB] = chunks;
  const userId = LOCAL_GUEST_USER_ID;

  // Chunk A Block 0: normal brief dwell (below threshold)
  // Chunk A Block 1: high dwell + revisits
  await upsertChunkDwellSegments({
    userId,
    subjectId: subject.id,
    chunkId: chunkA.id,
    segments: [
      {
        block_index: 0,
        block_hash: "gfr-0",
        block_excerpt:
          "GFR depends on Starling forces across the glomerular capillary membrane.",
        dwell_ms_delta: 2_600,
        revisit_delta: 0,
      },
      {
        block_index: 1,
        block_hash: "gfr-1",
        block_excerpt:
          "Efferent arteriole constriction increases filtration fraction while decreasing renal plasma flow.",
        dwell_ms_delta: 36_000,
        revisit_delta: 2,
      },
    ],
  });

  // Add a user doubt referencing efferent arteriole / filtration fraction
  await createDoubtMessage({
    chunk_id: chunkA.id,
    role: "user",
    message_markdown:
      "Why does efferent arteriole constriction increase filtration fraction?",
  });

  // Add a red highlight on Block 1 AND a blue highlight (which must NOT count as struggle)
  const ts = nowIso();
  db.prepare(
    `INSERT INTO highlights (
      id, subject_id, chunk_id, color, exact_text, prefix_context, suffix_context,
      start_offset, end_offset, note, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, ?, ?)`
  ).run(
    newId(),
    subject.id,
    chunkA.id,
    "red",
    "filtration fraction",
    10,
    29,
    ts,
    ts
  );
  db.prepare(
    `INSERT INTO highlights (
      id, subject_id, chunk_id, color, exact_text, prefix_context, suffix_context,
      start_offset, end_offset, note, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, ?, ?)`
  ).run(
    newId(),
    subject.id,
    chunkA.id,
    "blue",
    "Starling forces",
    0,
    15,
    ts,
    ts
  );

  // Add an evaluation with a miss on chunkB (ai_score = 40 < 60) and a pass on chunkA (ai_score = 90)
  const { questions } = await createEvaluationWithQuestions({
    subject_id: subject.id,
    title: "Renal Mini Quiz",
    syllabus_chunk_ids: [chunkA.id, chunkB.id],
    bloom_levels: ["understand", "apply"],
    difficulty: "medium",
    planned_duration_sec: 300,
    questions: [
      {
        chunk_id: chunkA.id,
        order_index: 0,
        bloom_level: "understand",
        question_type: "short_answer",
        prompt_markdown: "Define GFR.",
        options: null,
      },
      {
        chunk_id: chunkB.id,
        order_index: 1,
        bloom_level: "apply",
        question_type: "short_answer",
        prompt_markdown: "What happens if NKCC2 is inhibited by furosemide?",
        options: null,
      },
    ],
  });

  db.prepare(
    "UPDATE evaluation_questions SET ai_score = ? WHERE id = ?"
  ).run(90, questions[0].id);
  db.prepare(
    "UPDATE evaluation_questions SET ai_score = ? WHERE id = ?"
  ).run(40, questions[1].id);

  // Add a subject-level Socratic tutor session with a diagnosed mistake
  db.prepare(
    `INSERT INTO tutor_sessions (
      id, user_id, subject_id, chunk_id, mode, title, turns_json,
      diagnosed_mistakes_json, whiteboard_steps_json, created_at, updated_at
    ) VALUES (?, ?, ?, NULL, 'socratic_tutor', 'Osmolarity Tutor', '[]', ?, '[]', ?, ?)`
  ).run(
    newId(),
    userId,
    subject.id,
    JSON.stringify([
      {
        concept_label: "Vasa Recta Washout",
        misconception: "Confused active transport with passive countercurrent exchange",
        step_reference: "Step 2",
        severity: "moderate",
        recorded_at: ts,
      },
    ]),
    ts,
    ts
  );

  const gaps = await recomputeSubjectKnowledgeGaps(subject.id, userId);

  // Should detect 3 gaps: chunkA block 1, chunkB (eval miss), and Vasa Recta Washout (tutor mistake)
  // Chunk A block 0 should NOT be flagged.
  assert.equal(gaps.length, 3);
  assert.equal(gaps[0].chunk_id, chunkA.id);
  assert.equal(gaps[0].block_index, 1);
  assert.ok(gaps[0].gap_score > gaps[1].gap_score);
  assert.equal(gaps[0].signals.doubt_count, 1);
  assert.equal(gaps[0].signals.red_orange_highlight_count, 1);
  assert.equal(gaps[0].signals.revisit_count, 2);

  const chunkBGap = gaps.find((g) => g.chunk_id === chunkB.id);
  assert.ok(chunkBGap);
  assert.equal(chunkBGap.signals.evaluation_miss_count, 1);

  const tutorGap = gaps.find(
    (g) => g.chunk_id === null && g.concept_label.includes("Vasa Recta Washout")
  );
  assert.ok(tutorGap);
  assert.equal(tutorGap.signals.tutor_mistake_count, 1);

  // Cross-user status update is blocked
  assert.equal(
    await updateKnowledgeGapStatus({
      gapId: chunkBGap.id,
      userId: "__wrong_user__",
      status: "resolved",
    }),
    null
  );

  // Mark chunkB gap as resolved
  const resolved = await updateKnowledgeGapStatus({
    gapId: chunkBGap.id,
    userId,
    status: "resolved",
  });
  assert.ok(resolved);
  assert.equal(resolved.status, "resolved");
  const resolvedScore = resolved.gap_score;

  // Add minor orange highlight (+12 points, <= +15) -> must remain 'resolved'
  db.prepare(
    `INSERT INTO highlights (
      id, subject_id, chunk_id, color, exact_text, prefix_context, suffix_context,
      start_offset, end_offset, note, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, ?, ?)`
  ).run(newId(), subject.id, chunkB.id, "orange", "NKCC2 transport", 0, 15, ts, ts);

  const afterMinorJump = await recomputeSubjectKnowledgeGaps(subject.id, userId);
  const chunkBAfterMinor = afterMinorJump.find((g) => g.id === chunkBGap.id);
  assert.ok(chunkBAfterMinor);
  assert.ok(chunkBAfterMinor.gap_score - resolvedScore <= 15);
  assert.equal(chunkBAfterMinor.status, "resolved");

  // Add major friction: a Socratic tutor mistake linked to chunkB (+24 points, > +15 jump) -> reopens to 'open'
  db.prepare(
    `INSERT INTO tutor_sessions (
      id, user_id, subject_id, chunk_id, mode, title, turns_json,
      diagnosed_mistakes_json, whiteboard_steps_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'socratic_tutor', 'NKCC2 Drill', '[]', ?, '[]', ?, ?)`
  ).run(
    newId(),
    userId,
    subject.id,
    chunkB.id,
    JSON.stringify([
      {
        concept_label: "NKCC2 Lumen Potential",
        misconception: "Missed paracellular Ca/Mg reabsorption impact",
        step_reference: "Step 1",
        severity: "critical",
        recorded_at: ts,
      },
    ]),
    ts,
    ts
  );

  const afterMajorJump = await recomputeSubjectKnowledgeGaps(subject.id, userId);
  const chunkBAfterMajor = afterMajorJump.find((g) => g.id === chunkBGap.id);
  assert.ok(chunkBAfterMajor);
  assert.ok(chunkBAfterMajor.gap_score - chunkBAfterMinor.gap_score > 15);
  assert.equal(chunkBAfterMajor.status, "open");

  // Verify persisted list matches recompute output
  assert.deepEqual(await listSubjectKnowledgeGaps(subject.id, userId), afterMajorJump);
});
