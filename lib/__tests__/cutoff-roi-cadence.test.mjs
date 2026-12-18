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
    if (
      url.startsWith("file:") &&
      (url.endsWith(".ts") || url.endsWith(".tsx"))
    ) {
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
  createSubject,
  deleteSubject,
  getDb,
  LOCAL_GUEST_USER_ID,
  newId,
  nowIso,
} = await import("../db.ts");

const {
  computeCutoffRoiSummary,
  generateCadenceBlocks,
  listTrackCadenceBlocks,
  rolloverIncompleteDailyBlocks,
  updateCadenceBlockStatus,
} = await import("../exam/cutoff-roi.ts");

const {
  evaluateCriticalRisks,
  getEffortToYieldReport,
  recordEffortLedgerEvent,
} = await import("../exam/effort-ledger.ts");

const createdTrackIds = [];
const createdSubjectIds = [];

function createTestTrack(options = {}) {
  const db = getDb();
  const trackId = newId();
  const ts = options.createdAt ?? nowIso();
  createdTrackIds.push(trackId);

  db.prepare(
    `INSERT INTO goal_tracks (
      id, user_id, track_type, title, objective_statement, target_date,
      daily_minutes, config_json, status, created_at, updated_at
    ) VALUES (?, ?, 'exam', ?, 'Test exam track', ?, ?, ?, 'active', ?, ?)`
  ).run(
    trackId,
    LOCAL_GUEST_USER_ID,
    options.title ?? "Phase 6.6 Test Track",
    options.targetDate ?? null,
    options.dailyMinutes ?? 120,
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
      ) VALUES (?, ?, ?, ?, ?, ?, 'combined', ?, ?)`
    ).run(
      stageId,
      trackId,
      st.title,
      st.stage_kind ?? "objective",
      st.stage_date ?? null,
      st.duration_minutes ?? 120,
      JSON.stringify(st.gate_rules ?? { counts_toward_merit: true }),
      i
    );

    for (let j = 0; j < (st.sections ?? []).length; j += 1) {
      const sec = st.sections[j];
      db.prepare(
        `INSERT INTO exam_sections (
          id, track_id, stage_id, subject_id, title, modalities_json,
          question_count, marks_weight, section_duration_minutes,
          scoring_rules_json, is_optional, is_exempt, order_index
        ) VALUES (?, ?, ?, ?, ?, '["mcq_single"]', ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newId(),
        trackId,
        stageId,
        sec.subject_id ?? null,
        sec.title,
        sec.question_count ?? null,
        sec.marks_weight ?? null,
        sec.section_duration_minutes ?? null,
        JSON.stringify(sec.scoring_rules ?? { correct_marks: 1, wrong_penalty: 0, blank_penalty: 0 }),
        sec.is_optional ? 1 : 0,
        sec.is_exempt ? 1 : 0,
        j
      );
    }
  }

  return { db, trackId, stageIds };
}

function insertSyllabusNode(db, params) {
  const id = newId();
  const ts = params.updatedAt ?? nowIso();
  db.prepare(
    `INSERT INTO syllabus_nodes (
      id, track_id, subject_id, parent_id, title, description,
      node_kind, weight, estimated_minutes, order_index,
      source_count, maturity_level, study_percent, drill_reps,
      accuracy_percent, avg_sec_per_q, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`
  ).run(
    id,
    params.trackId,
    params.subjectId ?? null,
    params.parentId ?? null,
    params.title,
    params.nodeKind ?? "knowledge_topic",
    params.weight ?? 10,
    params.estimatedMinutes ?? 60,
    params.orderIndex ?? 0,
    params.sourceCount ?? 1,
    params.maturityLevel ?? 0,
    params.accuracyPercent ?? 0,
    params.avgSecPerQ ?? 0,
    ts
  );
  return id;
}

function insertRootObjectiveWithBandwidth(db, params) {
  const objId = newId();
  const verId = newId();
  const ts = nowIso();

  db.prepare(
    `INSERT INTO objectives (
      id, track_id, parent_objective_id, stage_id, syllabus_node_id, title,
      intent, owner_role, lifecycle_state, historical_cutoff, safety_buffer,
      target_score, current_projected_score, active_version_id, created_at, updated_at
    ) VALUES (?, ?, NULL, ?, NULL, ?, 'Clear cut-off', 'aspirant', 'active', ?, ?, ?, 0, ?, ?, ?)`
  ).run(
    objId,
    params.trackId,
    params.stageId ?? null,
    params.title ?? "Master Exam Objective",
    params.historicalCutoff ?? null,
    params.safetyBuffer ?? 15,
    params.targetScore ?? null,
    verId,
    ts,
    ts
  );

  db.prepare(
    `INSERT INTO objective_versions (
      id, objective_id, version_number, scope_json, start_date, target_date,
      daily_minutes_weekday, daily_minutes_weekend, measurement_rules_json, created_at
    ) VALUES (?, ?, 1, '{}', '2026-12-01', ?, ?, ?, '{}', ?)`
  ).run(
    verId,
    objId,
    params.targetDate ?? "2027-04-25",
    params.dailyWeekday ?? 120,
    params.dailyWeekend ?? 240,
    ts
  );

  return { objId, verId };
}

after(async () => {
  const db = getDb();
  for (const trackId of createdTrackIds) {
    try {
      db.prepare("DELETE FROM goal_tracks WHERE id = ?").run(trackId);
    } catch {
      // ignore cleanup errors
    }
  }
  for (const subjectId of createdSubjectIds) {
    try {
      await deleteSubject(subjectId);
    } catch {
      // ignore cleanup errors
    }
  }
});

test("computeCutoffRoiSummary ranks leaves by exact ROI formula, applies stage-isolated maturity, and projects cut-off margin", async () => {
  const { db, trackId, stageIds } = createTestTrack({
    title: "Cutoff ROI & Stage Projection Track",
    stages: [
      {
        title: "Stage 1 Prelims",
        stage_kind: "objective",
        stage_date: "2026-12-25", // 10 days from 2026-12-15 -> urgency 1.6
        gate_rules: { counts_toward_merit: true },
        sections: [{ title: "Core Paper", marks_weight: 100 }],
      },
      {
        title: "Stage 2 Mains",
        stage_kind: "subjective",
        stage_date: "2027-02-15",
        gate_rules: { counts_toward_merit: true },
        sections: [{ title: "Written Paper", marks_weight: 200 }],
      },
    ],
  });

  // Stage objectives with cut-offs
  const s1ObjId = newId();
  const s2ObjId = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO objectives (
      id, track_id, parent_objective_id, stage_id, title, lifecycle_state,
      historical_cutoff, safety_buffer, target_score, current_projected_score,
      created_at, updated_at
    ) VALUES (?, ?, NULL, ?, 'S1 Obj', 'active', 55, 10, 65, 0, ?, ?)`
  ).run(s1ObjId, trackId, stageIds[0], ts, ts);
  db.prepare(
    `INSERT INTO objectives (
      id, track_id, parent_objective_id, stage_id, title, lifecycle_state,
      historical_cutoff, safety_buffer, target_score, current_projected_score,
      created_at, updated_at
    ) VALUES (?, ?, NULL, ?, 'S2 Obj', 'active', 110, 15, 125, 0, ?, ?)`
  ).run(s2ObjId, trackId, stageIds[1], ts, ts);

  // Parent node (must be excluded from topRoiNodes)
  const parentId = insertSyllabusNode(db, {
    trackId,
    title: "Parent Constitutional Cluster",
    weight: 100,
    estimatedMinutes: 300,
    maturityLevel: 1,
    orderIndex: 1,
  });

  // Leaf 1: weight 40, est 60m (1h), M1 -> ROI = (40 * (4-1) * 1.6) / 1 = 192
  const leaf1 = insertSyllabusNode(db, {
    trackId,
    parentId,
    title: "Fundamental Rights",
    weight: 40,
    estimatedMinutes: 60,
    maturityLevel: 1,
    orderIndex: 2,
  });

  // Leaf 2: weight 30, est 15m (clamped to 0.5h), M2 -> ROI = (30 * (4-2) * 1.6) / 0.5 = 192 -> Wait make est 30m (0.5h) and weight 35 -> (35 * 2 * 1.6) / 0.5 = 224
  const leaf2 = insertSyllabusNode(db, {
    trackId,
    parentId,
    title: "Parliamentary Privilege",
    weight: 35,
    estimatedMinutes: 20, // clamps to 0.5h
    maturityLevel: 2,
    orderIndex: 3,
  });

  // Leaf 3: weight 25, est 120m (2h), M3 -> ROI = (25 * (4-3) * 1.6) / 2 = 20
  const leaf3 = insertSyllabusNode(db, {
    trackId,
    parentId,
    title: "Schedules & Lists",
    weight: 25,
    estimatedMinutes: 120,
    maturityLevel: 3,
    orderIndex: 4,
  });

  // Stage-specific target on Stage 1: leaf1 M4, leaf2 M2, leaf3 M3
  const insTarget = db.prepare(
    `INSERT INTO stage_node_targets (
      id, stage_id, syllabus_node_id, required_modality, target_bloom_level,
      stage_maturity_level, stage_verified_percent
    ) VALUES (?, ?, ?, 'mcq_single', 'apply', ?, 0)`
  );
  insTarget.run(newId(), stageIds[0], leaf1, 4);
  insTarget.run(newId(), stageIds[0], leaf2, 2);
  insTarget.run(newId(), stageIds[0], leaf3, 3);

  // Add a recent mock attempt for Stage 1 (70/100)
  db.prepare(
    `INSERT INTO exam_mock_attempts (
      id, user_id, track_id, stage_id, mode, raw_score, scaled_score, max_score,
      qualified, created_at
    ) VALUES (?, ?, ?, ?, 'full_stage', 70, 70, 100, 1, ?)`
  ).run(newId(), LOCAL_GUEST_USER_ID, trackId, stageIds[0], ts);

  // Without focusStageId -> uses node.maturity_level
  const baseSummary = await computeCutoffRoiSummary(trackId, {
    asOfDate: "2026-12-15",
  });
  assert.equal(baseSummary.topRoiNodes.length, 3);
  assert.ok(!baseSummary.topRoiNodes.some((n) => n.nodeId === parentId));
  assert.equal(baseSummary.topRoiNodes[0].nodeId, leaf2);
  assert.equal(baseSummary.topRoiNodes[0].urgencyFactor, 1.6);
  assert.equal(baseSummary.topRoiNodes[0].estimatedHours, 0.5);
  assert.equal(baseSummary.topRoiNodes[0].roiScore, 224);
  assert.equal(baseSummary.topRoiNodes[1].nodeId, leaf1);
  assert.equal(baseSummary.topRoiNodes[1].roiScore, 192);
  assert.equal(baseSummary.topRoiNodes[2].nodeId, leaf3);
  assert.equal(baseSummary.topRoiNodes[2].roiScore, 20);

  // Stage 1 weighted readiness from targets: (40*(4/4) + 35*(2/4) + 25*(3/4)) / 100 = (40 + 17.5 + 18.75) / 100 = 0.7625
  // Blended with recent mock 0.70: 0.45 * 0.7625 + 0.55 * 0.70 = 0.343125 + 0.385 = 0.728125 -> 72.81
  const s1Proj = baseSummary.stages.find((s) => s.stageId === stageIds[0]);
  assert.equal(s1Proj.historicalCutoff, 55);
  assert.equal(s1Proj.safetyBuffer, 10);
  assert.equal(s1Proj.targetScore, 65);
  assert.equal(s1Proj.currentProjectedScore, 72.81);
  assert.equal(s1Proj.marginVsTarget, 7.81);
  assert.equal(s1Proj.daysRemaining, 10);

  // With focusStageId = stageIds[0], leaf1 has stage_maturity_level = 4 -> ROI drops to 0!
  const focused = await computeCutoffRoiSummary(trackId, {
    focusStageId: stageIds[0],
    asOfDate: "2026-12-15",
  });
  assert.equal(focused.topRoiNodes[0].nodeId, leaf2);
  assert.equal(focused.topRoiNodes[1].nodeId, leaf3);
  assert.equal(focused.topRoiNodes[2].nodeId, leaf1);
  assert.equal(focused.topRoiNodes[2].effectiveStageMaturity, 4);
  assert.equal(focused.topRoiNodes[2].roiScore, 0);
});

test("prerequisite promotion moves upstream M1 node directly ahead of downstream high-ROI node and clears at M2", async () => {
  const { db, trackId } = createTestTrack({
    title: "Prerequisite Promotion Track",
    stages: [{ title: "Single Paper", stage_date: "2027-06-01" }],
  });

  // Z: highest independent ROI = 60
  const nodeZ = insertSyllabusNode(db, {
    trackId,
    title: "Reading Comprehension",
    weight: 15,
    estimatedMinutes: 60,
    maturityLevel: 0,
    orderIndex: 1,
  });
  // B: downstream high ROI = 40 * 4 / 1 = 160? Make Z weight 60 -> ROI 240, B weight 40 -> ROI 160, X weight 15 -> ROI 60, A weight 5, 120m (2h), M1 -> ROI 5*3/2 = 7.5
  db.prepare("UPDATE syllabus_nodes SET weight = 60 WHERE id = ?").run(nodeZ);

  const nodeB = insertSyllabusNode(db, {
    trackId,
    title: "IRAC Legal Reasoning",
    weight: 40,
    estimatedMinutes: 60,
    maturityLevel: 0,
    orderIndex: 2,
  });

  const nodeX = insertSyllabusNode(db, {
    trackId,
    title: "Current Affairs",
    weight: 15,
    estimatedMinutes: 60,
    maturityLevel: 0,
    orderIndex: 3,
  });

  const nodeA = insertSyllabusNode(db, {
    trackId,
    title: "Rule Extraction Basics",
    weight: 5,
    estimatedMinutes: 120,
    maturityLevel: 1,
    orderIndex: 4,
  });

  // Prerequisite edge: A -> B
  db.prepare(
    `INSERT INTO syllabus_node_edges (
      id, track_id, from_node_id, to_node_id, relation_type
    ) VALUES (?, ?, ?, ?, 'prerequisite')`
  ).run(newId(), trackId, nodeA, nodeB);

  const promoted = await computeCutoffRoiSummary(trackId, {
    asOfDate: "2026-12-15",
  });
  assert.deepEqual(
    promoted.topRoiNodes.map((n) => n.nodeId),
    [nodeZ, nodeA, nodeB, nodeX]
  );

  const rankedB = promoted.topRoiNodes.find((n) => n.nodeId === nodeB);
  const rankedA = promoted.topRoiNodes.find((n) => n.nodeId === nodeA);
  assert.deepEqual(rankedB.blockedByPrerequisiteIds, [nodeA]);
  assert.deepEqual(rankedA.promotedForPrerequisiteOfNodeIds, [nodeB]);

  // Upgrade A to M2 -> B is unblocked and A returns to natural ROI slot
  db.prepare("UPDATE syllabus_nodes SET maturity_level = 2 WHERE id = ?").run(
    nodeA
  );
  const unblocked = await computeCutoffRoiSummary(trackId, {
    asOfDate: "2026-12-15",
  });
  assert.deepEqual(
    unblocked.topRoiNodes.map((n) => n.nodeId),
    [nodeZ, nodeB, nodeX, nodeA]
  );
  const clearB = unblocked.topRoiNodes.find((n) => n.nodeId === nodeB);
  assert.deepEqual(clearB.blockedByPrerequisiteIds, []);
});

test("generateCadenceBlocks scales weekday/weekend bandwidth across all 5 horizons, separates CA vs static, and rolls over overdue daily blocks", async () => {
  const caSubj = await createSubject({
    title: "Daily Current Affairs & Case Law",
    objective: "Track daily current affairs",
    domain_category: "legal",
    subject_mode: "current_affairs",
    user_id: LOCAL_GUEST_USER_ID,
  });
  createdSubjectIds.push(caSubj.id);

  const { db, trackId, stageIds } = createTestTrack({
    title: "Cadence Scaling Track",
    dailyMinutes: 90,
    stages: [{ title: "Stage 1", stage_date: "2027-04-25" }],
  });

  db.prepare(
    `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
     VALUES (?, ?, ?, 'CA', 25, 0)`
  ).run(newId(), trackId, caSubj.id);

  insertRootObjectiveWithBandwidth(db, {
    trackId,
    stageId: stageIds[0],
    dailyWeekday: 90,
    dailyWeekend: 180,
  });

  const staticNodeId = insertSyllabusNode(db, {
    trackId,
    title: "Contract Law Foundations",
    weight: 40,
    maturityLevel: 1,
    orderIndex: 1,
  });
  const caNodeId = insertSyllabusNode(db, {
    trackId,
    subjectId: caSubj.id,
    title: "Monthly Current Affairs & Case Law Digest",
    weight: 25,
    maturityLevel: 0,
    orderIndex: 2,
  });

  // 2026-12-16 is a Wednesday (weekday = 90m)
  const weekdayBlocks = await generateCadenceBlocks({
    trackId,
    horizon: "all",
    baseDate: "2026-12-16",
    replacePending: true,
  });

  const horizonsPresent = new Set(weekdayBlocks.map((b) => b.horizon));
  assert.deepEqual(
    [...horizonsPresent].sort(),
    ["daily", "final_weeks", "monthly", "quarterly", "weekly"]
  );

  const weekdayDaily = weekdayBlocks.filter((b) => b.horizon === "daily");
  assert.equal(weekdayDaily.length, 4);
  assert.equal(
    weekdayDaily.reduce((acc, b) => acc + b.planned_minutes, 0),
    90
  );

  const staticBlk = weekdayDaily.find((b) => b.block_kind === "static_study");
  const growingBlk = weekdayDaily.find(
    (b) => b.block_kind === "growing_syllabus"
  );
  assert.ok(staticBlk.syllabus_node_ids.includes(staticNodeId));
  assert.ok(!staticBlk.syllabus_node_ids.includes(caNodeId));
  assert.ok(growingBlk.syllabus_node_ids.includes(caNodeId));

  // Verify bucket assignments per horizon spec
  const weeklyKinds = new Map(
    weekdayBlocks
      .filter((b) => b.horizon === "weekly")
      .map((b) => [b.block_kind, b.effort_bucket])
  );
  assert.equal(weeklyKinds.get("spaced_revision"), "consolidate");
  assert.equal(weeklyKinds.get("weekly_sectional"), "verify");
  assert.equal(weeklyKinds.get("red_sheet_review"), "sharpen");

  const monthlyKinds = new Map(
    weekdayBlocks
      .filter((b) => b.horizon === "monthly")
      .map((b) => [b.block_kind, b.effort_bucket])
  );
  assert.equal(monthlyKinds.get("spaced_revision"), "consolidate");
  assert.equal(monthlyKinds.get("growing_syllabus"), "consolidate");
  assert.equal(monthlyKinds.get("monthly_cumulative"), "verify");

  const quarterlyKinds = new Map(
    weekdayBlocks
      .filter((b) => b.horizon === "quarterly")
      .map((b) => [b.block_kind, b.effort_bucket])
  );
  assert.equal(quarterlyKinds.get("exam_slot_mock"), "verify");
  assert.equal(quarterlyKinds.get("red_sheet_review"), "consolidate");

  const finalKinds = new Map(
    weekdayBlocks
      .filter((b) => b.horizon === "final_weeks")
      .map((b) => [b.block_kind, b.effort_bucket])
  );
  assert.equal(finalKinds.get("spaced_revision"), "consolidate");
  assert.equal(finalKinds.get("exam_slot_mock"), "verify");
  assert.equal(finalKinds.get("red_sheet_review"), "sharpen");

  // 2026-12-19 is a Saturday (weekend = 180m)
  const weekendBlocks = await generateCadenceBlocks({
    trackId,
    horizon: "daily",
    baseDate: "2026-12-19",
    replacePending: true,
  });
  const weekendDaily = weekendBlocks.filter((b) => b.horizon === "daily");
  assert.equal(
    weekendDaily.reduce((acc, b) => acc + b.planned_minutes, 0),
    180
  );

  // Test status updates & rollover of overdue daily blocks
  const firstDaily = weekendDaily[0];
  const secondDaily = weekendDaily[1];
  const updated = await updateCadenceBlockStatus(
    trackId,
    firstDaily.id,
    "completed",
    45
  );
  assert.equal(updated.status, "completed");
  assert.equal(updated.actual_minutes, 45);
  assert.ok(updated.completed_at);

  // Roll over remaining pending daily blocks as of 2026-12-21
  const rolloverRes = await rolloverIncompleteDailyBlocks(trackId, "2026-12-21");
  assert.equal(rolloverRes.rolledOverCount, 3);
  const rolledRow = rolloverRes.blocks.find((b) => b.id === secondDaily.id);
  assert.equal(rolledRow.status, "rolled_over");
  const catchupBlocks = rolloverRes.blocks.filter(
    (b) =>
      b.horizon === "daily" &&
      b.scheduled_date === "2026-12-21" &&
      b.status === "pending"
  );
  assert.equal(catchupBlocks.length, 3);
  const listed = await listTrackCadenceBlocks(trackId, { horizon: "weekly" });
  assert.equal(listed.length, 3);
});

test("recordEffortLedgerEvent and getEffortToYieldReport compute exact 4-bucket breakdown, speed ratios, and yield", async () => {
  const { db, trackId } = createTestTrack({
    title: "Effort Ledger Math Track",
  });

  const n1 = insertSyllabusNode(db, {
    trackId,
    title: "Logic Core",
    maturityLevel: 3,
  });
  const n2 = insertSyllabusNode(db, {
    trackId,
    title: "Legal Writing",
    maturityLevel: 4,
  });

  await recordEffortLedgerEvent({
    trackId,
    syllabusNodeId: n1,
    effortBucket: "acquire",
    activeSeconds: 1800,
    questionsAttempted: 0,
  });
  await recordEffortLedgerEvent({
    trackId,
    syllabusNodeId: n1,
    effortBucket: "consolidate",
    activeSeconds: 900,
    questionsAttempted: 0,
  });
  await recordEffortLedgerEvent({
    trackId,
    syllabusNodeId: n2,
    effortBucket: "verify",
    activeSeconds: 600,
    questionsAttempted: 10,
    avgSecPerQ: 60,
    examBenchmarkSecPerQ: 50,
  });
  await recordEffortLedgerEvent({
    trackId,
    syllabusNodeId: n2,
    effortBucket: "sharpen",
    activeSeconds: 300,
    questionsAttempted: 10,
    avgSecPerQ: 30,
    examBenchmarkSecPerQ: 50,
  });

  const report = await getEffortToYieldReport(trackId);
  assert.equal(report.totalActiveSeconds, 3600);
  assert.equal(report.totalActiveHours, 1);
  assert.equal(report.totalQuestionsAttempted, 20);
  assert.equal(report.avgSecPerQ, 45);
  assert.equal(report.examBenchmarkSecPerQ, 50);
  assert.equal(report.verifiedMaturityPoints, 7); // 3 + 4
  assert.equal(report.maturityGainPerHour, 7);

  const byBucket = new Map(report.buckets.map((b) => [b.bucket, b]));
  assert.equal(byBucket.get("acquire").sharePercent, 50);
  assert.equal(byBucket.get("consolidate").sharePercent, 25);
  assert.equal(byBucket.get("verify").sharePercent, 16.67);
  assert.equal(byBucket.get("sharpen").sharePercent, 8.33);
  assert.equal(byBucket.get("verify").speedRatio, 1.2);
  assert.equal(byBucket.get("sharpen").speedRatio, 0.6);
});

test("evaluateCriticalRisks detects and auto-resolves all 5 risk detectors cleanly", async () => {
  const caSubj = await createSubject({
    title: "Current Affairs Monitor",
    objective: "CA stream",
    domain_category: "legal",
    subject_mode: "current_affairs",
    user_id: LOCAL_GUEST_USER_ID,
  });
  createdSubjectIds.push(caSubj.id);

  const { db, trackId, stageIds } = createTestTrack({
    title: "All 5 Critical Risks Track",
    config: { exam_benchmark_sec_per_q: 60 },
    stages: [
      {
        title: "Prelims Qualifying Gate",
        stage_kind: "objective",
        gate_rules: { qualifying_min_percent: 33, counts_toward_merit: true },
        sections: [{ title: "CSAT", marks_weight: 200, scoring_rules: { is_qualifying_only: true } }],
      },
    ],
  });

  // Link CA subject
  db.prepare(
    `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
     VALUES (?, ?, ?, 'CA', 10, 0)`
  ).run(newId(), trackId, caSubj.id);

  const caSourceId = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO ca_sources (
      id, user_id, subject_id, publication_name, language, coverage_type,
      edition_date, source_format, entry_count, created_at
    ) VALUES (?, ?, ?, 'The Hindu', 'en', 'daily', '2026-12-01', 'text', 1, ?)`
  ).run(caSourceId, LOCAL_GUEST_USER_ID, caSubj.id, ts);

  // Old CA entry (14 days before asOfDate 2026-12-15 -> > 7d -> triggers ca_backlog)
  db.prepare(
    `INSERT INTO ca_entries (
      id, user_id, subject_id, ca_source_id, event_date, publication_name,
      headline, theme, summary_markdown, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, '2026-12-01', 'The Hindu', 'Old Ruling', 'Polity', 'Summary', 'unread', ?, ?)`
  ).run(newId(), LOCAL_GUEST_USER_ID, caSubj.id, caSourceId, ts, ts);

  // Node 1: supply_gap_high_weight (source_count = 0, weight = 3.0 >= 1.5, maturity 0)
  const supplyGapNodeId = insertSyllabusNode(db, {
    trackId,
    title: "High Weight Supply Gap Node",
    weight: 3.0,
    sourceCount: 0,
    maturityLevel: 0,
    orderIndex: 1,
  });

  // Node 2: retention_decay (maturity_level = 3, updated_at 20 days before 2026-12-15)
  const decayNodeId = insertSyllabusNode(db, {
    trackId,
    title: "Decayed Mastered Node",
    weight: 1.0,
    sourceCount: 2,
    maturityLevel: 3,
    updatedAt: "2026-11-25T10:00:00.000Z",
    orderIndex: 2,
  });

  // Node 3: low qualifying mock (50 / 200 = 25% < 33% + safety) -> qualifying_gate_floor
  const mockId = newId();
  db.prepare(
    `INSERT INTO exam_mock_attempts (
      id, user_id, track_id, stage_id, mode, raw_score, scaled_score, max_score,
      qualified, created_at
    ) VALUES (?, ?, ?, ?, 'full_stage', 50, 50, 200, 0, ?)`
  ).run(mockId, LOCAL_GUEST_USER_ID, trackId, stageIds[0], "2026-12-14T10:00:00.000Z");

  // Speed deficit: 90s/q > 1.25 * 60s/q (75s/q)
  const slowEvent = await recordEffortLedgerEvent({
    trackId,
    syllabusNodeId: decayNodeId,
    effortBucket: "verify",
    activeSeconds: 900,
    questionsAttempted: 10,
    avgSecPerQ: 90,
    examBenchmarkSecPerQ: 60,
    recordedAt: "2026-11-20T10:00:00.000Z",
  });

  const risks = await evaluateCriticalRisks(trackId, { asOfDate: "2026-12-15" });
  const kinds = new Set(risks.map((r) => r.risk_kind));
  assert.ok(kinds.has("qualifying_gate_floor"), "Expected qualifying_gate_floor");
  assert.ok(kinds.has("supply_gap_high_weight"), "Expected supply_gap_high_weight");
  assert.ok(kinds.has("retention_decay"), "Expected retention_decay");
  assert.ok(kinds.has("ca_backlog"), "Expected ca_backlog");
  assert.ok(kinds.has("speed_deficit"), "Expected speed_deficit");

  // Mitigate all 5 risks and verify auto-resolution
  // 1. Supply gap -> link source (source_count = 1), maturity = 4 so stage projection >= 38%
  db.prepare(
    "UPDATE syllabus_nodes SET source_count = 1, maturity_level = 4, updated_at = ? WHERE id = ?"
  ).run("2026-12-15T09:00:00.000Z", supplyGapNodeId);
  // 2. Retention decay -> refresh updated_at
  db.prepare(
    "UPDATE syllabus_nodes SET updated_at = ? WHERE id = ?"
  ).run("2026-12-15T09:00:00.000Z", decayNodeId);
  // 3. Qualifying gate -> newer passing mock (120 / 200 = 60%)
  db.prepare(
    `INSERT INTO exam_mock_attempts (
      id, user_id, track_id, stage_id, mode, raw_score, scaled_score, max_score,
      qualified, created_at
    ) VALUES (?, ?, ?, ?, 'full_stage', 120, 120, 200, 1, ?)`
  ).run(newId(), LOCAL_GUEST_USER_ID, trackId, stageIds[0], "2026-12-15T09:00:00.000Z");
  // 4. CA backlog -> fresh CA entry within 7 days
  db.prepare(
    `INSERT INTO ca_entries (
      id, user_id, subject_id, ca_source_id, event_date, publication_name,
      headline, theme, summary_markdown, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, '2026-12-14', 'The Hindu', 'Fresh Ruling', 'Polity', 'Summary', 'unread', ?, ?)`
  ).run(newId(), LOCAL_GUEST_USER_ID, caSubj.id, caSourceId, ts, ts);
  // 5. Speed deficit -> improve speed below 1.25x benchmark (40 questions @ 45s/q -> weighted avg = (90*10 + 45*40)/50 = 54s <= 75s)
  db.prepare("DELETE FROM effort_ledger_events WHERE id = ?").run(slowEvent.id);
  await recordEffortLedgerEvent({
    trackId,
    syllabusNodeId: decayNodeId,
    effortBucket: "verify",
    activeSeconds: 500,
    questionsAttempted: 10,
    avgSecPerQ: 50,
    examBenchmarkSecPerQ: 60,
    recordedAt: "2026-12-15T09:00:00.000Z",
  });

  const afterRisks = await evaluateCriticalRisks(trackId, { asOfDate: "2026-12-15" });
  assert.equal(afterRisks.length, 0);

  const resolvedRows = db
    .prepare(
      "SELECT risk_kind, status, resolved_at FROM critical_risks WHERE track_id = ?"
    )
    .all(trackId);
  assert.equal(resolvedRows.length, 5);
  for (const row of resolvedRows) {
    assert.equal(row.status, "resolved");
    assert.ok(row.resolved_at);
  }
});

test("urgency tiers (1.6 / 1.35 / 1.15 / 1.0) and empty-track resilience work deterministically", async () => {
  const { db, trackId, stageIds } = createTestTrack({
    title: "Urgency Tiers Track",
    stages: [{ title: "Exam", stage_date: "2026-12-20" }], // 5d -> 1.6
  });

  insertSyllabusNode(db, {
    trackId,
    title: "Topic One",
    weight: 10,
    estimatedMinutes: 60,
    maturityLevel: 0,
  });

  const s14 = await computeCutoffRoiSummary(trackId, { asOfDate: "2026-12-15" });
  assert.equal(s14.topRoiNodes[0].urgencyFactor, 1.6);

  db.prepare("UPDATE exam_stages SET stage_date = ? WHERE id = ?").run(
    "2027-01-09", // 25d from 2026-12-15 -> 1.35
    stageIds[0]
  );
  const s30 = await computeCutoffRoiSummary(trackId, { asOfDate: "2026-12-15" });
  assert.equal(s30.topRoiNodes[0].urgencyFactor, 1.35);

  db.prepare("UPDATE exam_stages SET stage_date = ? WHERE id = ?").run(
    "2027-01-30", // 46d -> 1.15
    stageIds[0]
  );
  const s60 = await computeCutoffRoiSummary(trackId, { asOfDate: "2026-12-15" });
  assert.equal(s60.topRoiNodes[0].urgencyFactor, 1.15);

  db.prepare("UPDATE exam_stages SET stage_date = ? WHERE id = ?").run(
    "2027-04-01", // >60d -> 1.0
    stageIds[0]
  );
  const sFar = await computeCutoffRoiSummary(trackId, { asOfDate: "2026-12-15" });
  assert.equal(sFar.topRoiNodes[0].urgencyFactor, 1.0);

  // Empty track resilience
  const { trackId: emptyTrackId } = createTestTrack({
    title: "Empty Track",
    stages: [],
  });
  const emptySummary = await computeCutoffRoiSummary(emptyTrackId);
  assert.equal(emptySummary.topRoiNodes.length, 0);
  const emptyBlocks = await generateCadenceBlocks({ trackId: emptyTrackId });
  assert.ok(emptyBlocks.length > 0);
  const emptyEffort = await getEffortToYieldReport(emptyTrackId);
  assert.equal(emptyEffort.totalActiveSeconds, 0);
  const emptyRisks = await evaluateCriticalRisks(emptyTrackId);
  assert.equal(emptyRisks.length, 0);
});
