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
const { getDbClient } = await import("../db/client.ts");
const {
  listObjectiveRevisions,
  seedTrackObjectiveHierarchy,
} = await import("../accountability/objectives.ts");
const {
  DynamicPivotError,
  applyDynamicPivot,
  proposeDynamicPivots,
  runDailyMicroCalibration,
} = await import("../exam/dynamic-pivot.ts");

const createdTrackIds = [];

async function createTestExamTrack(options = {}) {
  const db = getDb();
  const client = await getDbClient();
  const trackId = newId();
  const ts = nowIso();
  createdTrackIds.push(trackId);

  const dailyMinutes = options.dailyMinutes ?? 120;
  const targetDate = options.targetDate ?? "2027-04-25";

  db.prepare(
    `INSERT INTO goal_tracks (
      id, user_id, track_type, title, objective_statement, target_date,
      daily_minutes, config_json, status, created_at, updated_at
    ) VALUES (?, ?, 'exam', ?, ?, ?, ?, '{}', 'active', ?, ?)`
  ).run(
    trackId,
    LOCAL_GUEST_USER_ID,
    options.title ?? "Pivot Test Exam Track",
    "Achieve safe cut-off margin",
    targetDate,
    dailyMinutes,
    ts,
    ts
  );

  const stages = [];
  const sections = [];
  for (let i = 0; i < (options.stages ?? []).length; i += 1) {
    const st = options.stages[i];
    const stageId = newId();
    const stageRow = {
      id: stageId,
      title: st.title,
      stage_kind: st.stage_kind ?? "objective",
      stage_date: st.stage_date ?? targetDate,
      duration_minutes: 120,
      gate_rules_json: JSON.stringify(st.gate_rules ?? {}),
      order_index: i,
    };
    stages.push(stageRow);

    db.prepare(
      `INSERT INTO exam_stages (
        id, track_id, title, stage_kind, stage_date, duration_minutes,
        timer_mode, gate_rules_json, order_index
      ) VALUES (?, ?, ?, ?, ?, 120, 'combined', ?, ?)`
    ).run(
      stageId,
      trackId,
      stageRow.title,
      stageRow.stage_kind,
      stageRow.stage_date,
      stageRow.gate_rules_json,
      i
    );

    if (typeof st.marks_weight === "number") {
      const sectionId = newId();
      const secRow = {
        id: sectionId,
        stage_id: stageId,
        marks_weight: st.marks_weight,
        scoring_rules_json: "{}",
      };
      sections.push(secRow);
      db.prepare(
        `INSERT INTO exam_sections (
          id, track_id, stage_id, subject_id, title, modalities_json,
          question_count, marks_weight, section_duration_minutes,
          scoring_rules_json, is_optional, is_exempt, order_index
        ) VALUES (?, ?, ?, NULL, ?, '["mcq_single"]', 50, ?, 60, '{}', 0, 0, 0)`
      ).run(sectionId, trackId, stageId, `${st.title} Core`, st.marks_weight);
    }
  }

  const hierarchy = await seedTrackObjectiveHierarchy(
    {
      trackId,
      trackTitle: options.title ?? "Pivot Test Exam Track",
      targetDate,
      dailyMinutes,
      stages,
      sections,
    },
    client
  );

  return { db, client, trackId, stages, sections, hierarchy, rootObjective: hierarchy[0] };
}

function insertSyllabusNode(db, trackId, opts) {
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO syllabus_nodes (
      id, track_id, subject_id, parent_id, title, description,
      node_kind, weight, estimated_minutes, order_index,
      source_count, maturity_level, study_percent, drill_reps,
      accuracy_percent, avg_sec_per_q, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 1, ?, 0, 0, 0, 0, ?)`
  ).run(
    id,
    trackId,
    opts.subject_id ?? null,
    opts.parent_id ?? null,
    opts.title,
    opts.node_kind ?? "knowledge_topic",
    opts.weight ?? 10,
    opts.estimated_minutes ?? 60,
    opts.order_index ?? 0,
    opts.maturity_level ?? 0,
    ts
  );
  return id;
}

function insertCadenceBlock(db, trackId, opts) {
  const id = newId();
  db.prepare(
    `INSERT INTO cadence_blocks (
      id, track_id, objective_id, horizon, block_kind, effort_bucket,
      scheduled_date, planned_minutes, actual_minutes, syllabus_node_ids_json,
      status, yield_delta_json, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`
  ).run(
    id,
    trackId,
    opts.objective_id ?? null,
    opts.horizon ?? "daily",
    opts.block_kind ?? "static_study",
    opts.effort_bucket ?? "acquire",
    opts.scheduled_date,
    opts.planned_minutes ?? 60,
    opts.actual_minutes ?? 0,
    JSON.stringify(opts.nodeIds ?? []),
    opts.status ?? "pending",
    opts.status === "completed" ? nowIso() : null
  );
  return id;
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

test("runDailyMicroCalibration rolls overdue daily blocks to rolled_over and appends condensed current-week buffers idempotently", async () => {
  const { db, trackId, rootObjective } = await createTestExamTrack({
    title: "Micro Rollover Track",
    stages: [{ title: "Stage 1", marks_weight: 100 }],
  });

  const nodeA = insertSyllabusNode(db, trackId, {
    title: "Constitutional Law",
    weight: 40,
    maturity_level: 1,
  });
  const nodeB = insertSyllabusNode(db, trackId, {
    title: "Legal Reasoning Drill",
    node_kind: "skill_competency",
    weight: 30,
    maturity_level: 1,
  });

  const overduePendingId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "daily",
    block_kind: "static_study",
    effort_bucket: "acquire",
    scheduled_date: "2026-12-10",
    planned_minutes: 60,
    actual_minutes: 0,
    nodeIds: [nodeA],
    status: "pending",
  });
  const overdueInProgressId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "daily",
    block_kind: "dpp",
    effort_bucket: "verify",
    scheduled_date: "2026-12-11",
    planned_minutes: 50,
    actual_minutes: 10,
    nodeIds: [nodeB],
    status: "in_progress",
  });
  const completedPriorId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "daily",
    block_kind: "static_study",
    effort_bucket: "acquire",
    scheduled_date: "2026-12-11",
    planned_minutes: 45,
    actual_minutes: 45,
    nodeIds: [nodeA],
    status: "completed",
  });
  const futurePendingId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "daily",
    block_kind: "spaced_revision",
    effort_bucket: "consolidate",
    scheduled_date: "2026-12-15",
    planned_minutes: 45,
    nodeIds: [nodeA],
    status: "pending",
  });

  const result = await runDailyMicroCalibration(trackId, "2026-12-12");
  assert.equal(result.rolledOverCount, 2);
  assert.equal(result.adjustedBlocks.length, 2);

  const row1 = db
    .prepare("SELECT status FROM cadence_blocks WHERE id = ?")
    .get(overduePendingId);
  const row2 = db
    .prepare("SELECT status FROM cadence_blocks WHERE id = ?")
    .get(overdueInProgressId);
  const rowCompleted = db
    .prepare("SELECT status FROM cadence_blocks WHERE id = ?")
    .get(completedPriorId);
  const rowFuture = db
    .prepare("SELECT status FROM cadence_blocks WHERE id = ?")
    .get(futurePendingId);

  assert.equal(row1.status, "rolled_over");
  assert.equal(row2.status, "rolled_over");
  assert.equal(rowCompleted.status, "completed");
  assert.equal(rowFuture.status, "pending");

  const totalCondensedMinutes = result.adjustedBlocks.reduce(
    (sum, b) => sum + b.planned_minutes,
    0
  );
  // Original remaining = 60 + (50 - 10) = 100 min -> condensed (~70%) = 70 min
  assert.ok(totalCondensedMinutes < 100);
  assert.ok(totalCondensedMinutes >= 30);

  for (const buf of result.adjustedBlocks) {
    assert.equal(buf.horizon, "daily");
    assert.equal(buf.status, "pending");
    assert.ok(buf.scheduled_date >= "2026-12-12");
    assert.ok(buf.scheduled_date <= "2026-12-18");
  }

  // Second run on the same day must be a clean no-op
  const repeat = await runDailyMicroCalibration(trackId, "2026-12-12");
  assert.equal(repeat.rolledOverCount, 0);
  assert.equal(repeat.adjustedBlocks.length, 0);
});

test("proposeDynamicPivots enforces meso-pivot trigger thresholds (weeklyCompletion < 0.8, open risk, score deficit, notice diff)", async () => {
  const { db, trackId, stages, rootObjective } = await createTestExamTrack({
    title: "Threshold Check Track",
    stages: [{ title: "Paper 1", marks_weight: 100 }],
  });

  // Set stage target cleanly to 60 (cutoff 50 + buffer 10)
  db.prepare(
    "UPDATE objectives SET historical_cutoff = 50, safety_buffer = 10, target_score = 60 WHERE track_id = ?"
  ).run(trackId);

  // Node at M3 -> 75/100 projected -> +15 positive margin
  const nodeId = insertSyllabusNode(db, trackId, {
    title: "Core Topic",
    weight: 100,
    maturity_level: 3,
  });

  // 5 daily blocks in [2026-12-06 .. 2026-12-10]: 4 completed, 1 pending => 80% (0.8)
  const blockIds = [];
  for (let i = 0; i < 5; i += 1) {
    blockIds.push(
      insertCadenceBlock(db, trackId, {
        objective_id: rootObjective.id,
        scheduled_date: `2026-12-${String(6 + i).padStart(2, "0")}`,
        nodeIds: [nodeId],
        status: i < 4 ? "completed" : "pending",
      })
    );
  }

  const healthy = await proposeDynamicPivots(trackId, { asOfDate: "2026-12-12" });
  assert.equal(healthy.shouldSuggestPivot, false);
  assert.equal(healthy.telemetrySnapshot.weeklyCompletionRate, 0.8);
  assert.equal(healthy.telemetrySnapshot.openCriticalRiskCount, 0);
  assert.ok(
    healthy.telemetrySnapshot.overallMargin !== null &&
      healthy.telemetrySnapshot.overallMargin > 0
  );
  assert.equal(healthy.options.length, 3);

  // 1) Weekly completion < 0.8 (3/5 = 0.6)
  db.prepare("UPDATE cadence_blocks SET status = 'pending', completed_at = NULL WHERE id = ?").run(
    blockIds[3]
  );
  const lowCompletion = await proposeDynamicPivots(trackId, { asOfDate: "2026-12-12" });
  assert.equal(lowCompletion.shouldSuggestPivot, true);
  assert.equal(lowCompletion.telemetrySnapshot.weeklyCompletionRate, 0.6);

  // Restore to 0.8
  db.prepare("UPDATE cadence_blocks SET status = 'completed', completed_at = ? WHERE id = ?").run(
    nowIso(),
    blockIds[3]
  );

  // 2) Open critical_risks > 0
  const riskId = newId();
  db.prepare(
    `INSERT INTO critical_risks (
      id, track_id, stage_id, syllabus_node_id, risk_kind,
      severity, title, metric_snapshot_json, status, detected_at
    ) VALUES (?, ?, ?, ?, 'qualifying_gate_floor', 'critical', 'Gate Risk', '{}', 'open', ?)`
  ).run(riskId, trackId, stages[0].id, nodeId, nowIso());

  const withRisk = await proposeDynamicPivots(trackId, { asOfDate: "2026-12-12" });
  assert.equal(withRisk.shouldSuggestPivot, true);
  assert.equal(withRisk.telemetrySnapshot.openCriticalRiskCount, 1);

  // Resolve risk -> back to healthy
  db.prepare("UPDATE critical_risks SET status = 'resolved', resolved_at = ? WHERE id = ?").run(
    nowIso(),
    riskId
  );

  // 3) Negative score margin (< 0): drop maturity from M3 (75) to M1 (25) vs target 60 => -35
  db.prepare("UPDATE syllabus_nodes SET maturity_level = 1 WHERE id = ?").run(nodeId);
  const withDeficit = await proposeDynamicPivots(trackId, { asOfDate: "2026-12-12" });
  assert.equal(withDeficit.shouldSuggestPivot, true);
  assert.ok(withDeficit.telemetrySnapshot.overallMargin < 0);

  // Restore maturity to M3 -> check pending official_notice_diffs > 0
  db.prepare("UPDATE syllabus_nodes SET maturity_level = 3 WHERE id = ?").run(nodeId);
  db.prepare(
    `INSERT INTO official_notice_diffs (
      id, track_id, source_url, detected_field, old_value, new_value,
      confidence, status, detected_at
    ) VALUES (?, ?, 'https://example.org', 'target_date', '2027-04-25', '2027-05-02', 0.9, 'pending', ?)`
  ).run(newId(), trackId, nowIso());

  const withDiff = await proposeDynamicPivots(trackId, { asOfDate: "2026-12-12" });
  assert.equal(withDiff.shouldSuggestPivot, true);
  assert.equal(withDiff.telemetrySnapshot.pendingNoticeDiffCount, 1);
});

test("proposeDynamicPivots generates all 3 bounded options and applyDynamicPivot runs atomically across strategies", async () => {
  const { db, client, trackId, stages, rootObjective } = await createTestExamTrack({
    title: "Atomic Pivot Exam",
    dailyMinutes: 120,
    targetDate: "2027-05-01",
    stages: [{ title: "Prelims", marks_weight: 100 }],
  });

  // 3 syllabus nodes: top-70% high-weight mastered donor (M4), high-weight deficit+risk (M1), lower-tail (M0)
  const highMasteredNode = insertSyllabusNode(db, trackId, {
    title: "Mastered High-Weight Polity",
    weight: 45,
    estimated_minutes: 180,
    maturity_level: 4,
    order_index: 1,
  });
  const deficitRiskNode = insertSyllabusNode(db, trackId, {
    title: "Deficit High-ROI Legal Reasoning",
    node_kind: "skill_competency",
    weight: 35,
    estimated_minutes: 120,
    maturity_level: 1,
    order_index: 2,
  });
  const lowerTailNode = insertSyllabusNode(db, trackId, {
    title: "Low-Weight Trivia Appendix",
    weight: 10,
    estimated_minutes: 90,
    maturity_level: 0,
    order_index: 3,
  });
  const lowWeightExtraNode = insertSyllabusNode(db, trackId, {
    title: "Optional Marginal Notes",
    weight: 10,
    estimated_minutes: 60,
    maturity_level: 1,
    order_index: 4,
  });

  db.prepare(
    `INSERT INTO critical_risks (
      id, track_id, stage_id, syllabus_node_id, risk_kind,
      severity, title, metric_snapshot_json, status, detected_at
    ) VALUES (?, ?, ?, ?, 'speed_deficit', 'high', 'IRAC Speed Deficit', '{}', 'open', ?)`
  ).run(newId(), trackId, stages[0].id, deficitRiskNode, nowIso());

  const completedBlockId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "daily",
    scheduled_date: "2026-12-10",
    planned_minutes: 60,
    nodeIds: [highMasteredNode],
    status: "completed",
  });
  const donorPendingBlockId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "daily",
    scheduled_date: "2026-12-13",
    planned_minutes: 60,
    nodeIds: [highMasteredNode],
    status: "pending",
  });
  const lowerTailPendingBlockId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "daily",
    scheduled_date: "2026-12-14",
    planned_minutes: 60,
    nodeIds: [lowerTailNode],
    status: "pending",
  });
  const extraLowerBlockId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "weekly",
    scheduled_date: "2026-12-15",
    planned_minutes: 60,
    nodeIds: [lowWeightExtraNode],
    status: "pending",
  });

  // Invalid strategy check
  await assert.rejects(
    () =>
      applyDynamicPivot({
        trackId,
        strategy: "unknown_strategy",
      }),
    (err) => err instanceof DynamicPivotError && err.status === 400
  );

  const proposal = await proposeDynamicPivots(trackId, { asOfDate: "2026-12-12" });
  assert.equal(proposal.shouldSuggestPivot, true);
  assert.deepEqual(
    proposal.options.map((o) => o.strategy),
    ["compress", "reallocate", "re_sequence"]
  );

  const [optCompress, optReallocate, optReSequence] = proposal.options;
  assert.equal(optCompress.preserveTargetDate, true);
  assert.ok(optCompress.hoursSavedWeekly > 0);
  assert.ok(optCompress.nodesFocusedCount >= 1);
  assert.ok(optCompress.nodesDeferredCount >= 1);
  assert.ok(Array.isArray(optCompress.proposedScopeChanges.focusedNodeIds));

  assert.equal(optReallocate.preserveTargetDate, true);
  assert.equal(optReallocate.hoursSavedWeekly, 0);
  assert.ok(optReallocate.hoursReallocatedWeekly > 0);
  assert.equal(optReallocate.newDailyMinutesWeekday, 120);
  assert.ok(
    optReallocate.proposedScopeChanges.donorHighMaturityNodeIds.includes(
      highMasteredNode
    )
  );
  assert.ok(
    optReallocate.proposedScopeChanges.recipientDeficitNodeIds.includes(
      deficitRiskNode
    )
  );

  assert.equal(optReSequence.preserveTargetDate, false);
  assert.ok(optReSequence.targetDate > "2027-05-01");
  assert.ok(optReSequence.newDailyMinutesWeekday < 120);
  assert.equal(optReSequence.proposedScopeChanges.targetHorizon, "monthly");

  // 1) Apply 'compress' (v1 -> v2) with 6-Factor Fair Review JSON
  const compressRes = await applyDynamicPivot({
    trackId,
    strategy: "compress",
    fairReviewFactors: {
      effort: true,
      capability: { selected: true, score: 2, note: "Need faster IRAC drills" },
      changedCircumstances: true,
      summary: "College midterm crunch this week",
    },
    triggerReason: "Midweek overload on low-yield nodes",
  });

  assert.equal(compressRes.version.version_number, 2);
  assert.equal(compressRes.objective.active_version_id, compressRes.version.id);
  assert.equal(compressRes.revision.pivot_strategy, "compress");
  assert.equal(compressRes.revision.revision_type, "scope");
  assert.equal(compressRes.revision.from_version_number, 1);
  assert.equal(compressRes.revision.to_version_number, 2);

  const savedFactors = JSON.parse(compressRes.revision.fair_review_factors_json);
  assert.equal(savedFactors.effort, true);
  assert.equal(savedFactors.capability.selected, true);
  assert.equal(savedFactors.capability.note, "Need faster IRAC drills");
  assert.equal(savedFactors.changedCircumstances, true);
  assert.equal(savedFactors.summary, "College midterm crunch this week");

  // Prior completed block must remain untouched
  const completedAfterCompress = db
    .prepare("SELECT status, planned_minutes FROM cadence_blocks WHERE id = ?")
    .get(completedBlockId);
  assert.equal(completedAfterCompress.status, "completed");
  assert.equal(completedAfterCompress.planned_minutes, 60);

  // Lower-tail pending block should now focus on a top-70% node
  const lowerAfterCompress = db
    .prepare("SELECT syllabus_node_ids_json FROM cadence_blocks WHERE id = ?")
    .get(lowerTailPendingBlockId);
  const extraAfterCompress = db
    .prepare("SELECT syllabus_node_ids_json FROM cadence_blocks WHERE id = ?")
    .get(extraLowerBlockId);
  const focusedIdsSet = new Set(
    optCompress.proposedScopeChanges.focusedNodeIds
  );
  const reassignedIds = JSON.parse(lowerAfterCompress.syllabus_node_ids_json);
  const extraReassignedIds = JSON.parse(extraAfterCompress.syllabus_node_ids_json);
  assert.ok(reassignedIds.some((nid) => focusedIdsSet.has(nid)));
  assert.ok(extraReassignedIds.some((nid) => focusedIdsSet.has(nid)));

  // 2) Apply 'reallocate' (v2 -> v3): donor M4 block shifts into deficit/risk node
  const reallocateRes = await applyDynamicPivot({
    trackId,
    strategy: "reallocate",
    fairReviewFactors: {
      capability: true,
      resources: false,
      summary: "Shift time from mastered Polity to Legal Reasoning risk",
    },
  });

  assert.equal(reallocateRes.version.version_number, 3);
  assert.equal(reallocateRes.revision.pivot_strategy, "reallocate");
  assert.equal(reallocateRes.revision.revision_type, "scope");

  const donorAfterReallocate = db
    .prepare("SELECT syllabus_node_ids_json FROM cadence_blocks WHERE id = ?")
    .get(donorPendingBlockId);
  const donorNextIds = JSON.parse(donorAfterReallocate.syllabus_node_ids_json);
  assert.ok(donorNextIds.includes(deficitRiskNode));

  // 3) Apply 're_sequence' (v3 -> v4): lower-weight pending daily/weekly block moves +14..28d to monthly
  // Re-insert a lower-weight pending weekly block (since 'compress' earlier rewrote lower-tail blocks to top-70%)
  const freshLowerWeeklyBlockId = insertCadenceBlock(db, trackId, {
    objective_id: rootObjective.id,
    horizon: "weekly",
    scheduled_date: "2026-12-16",
    planned_minutes: 60,
    nodeIds: [lowWeightExtraNode],
    status: "pending",
  });

  const reSeqRes = await applyDynamicPivot({
    trackId,
    strategy: "re_sequence",
    fairReviewFactors: {
      externalDependencies: true,
      changedCircumstances: true,
      summary: "Deferring lower-weight backlog to next month",
    },
  });

  assert.equal(reSeqRes.version.version_number, 4);
  assert.equal(reSeqRes.revision.pivot_strategy, "re_sequence");
  assert.equal(reSeqRes.revision.revision_type, "timeline");

  const deferredExtraRow = db
    .prepare("SELECT horizon, scheduled_date FROM cadence_blocks WHERE id = ?")
    .get(freshLowerWeeklyBlockId);
  assert.equal(deferredExtraRow.horizon, "monthly");
  assert.ok(deferredExtraRow.scheduled_date >= "2026-12-30"); // 2026-12-16 + 14..28d

  // Higher-weight pending block should remain on 'daily' horizon
  const highWeightBlockAfterReSeq = db
    .prepare("SELECT horizon FROM cadence_blocks WHERE id = ?")
    .get(donorPendingBlockId);
  assert.equal(highWeightBlockAfterReSeq.horizon, "daily");

  // Verify immutable objective_versions & objective_revisions history (v1..v4 intact)
  const history = await listObjectiveRevisions(rootObjective.id, client);
  assert.deepEqual(
    history.versions.map((v) => v.version_number),
    [1, 2, 3, 4]
  );
  assert.equal(history.versions[0].daily_minutes_weekday, 120);
  assert.equal(history.revisions.length, 3);
  assert.deepEqual(
    history.revisions.map((r) => r.pivot_strategy),
    ["compress", "reallocate", "re_sequence"]
  );
});

test("applyDynamicPivot auto-seeds objectives if track has none yet and preserves non-destructive version history", async () => {
  const db = getDb();
  const trackId = newId();
  const ts = nowIso();
  createdTrackIds.push(trackId);

  db.prepare(
    `INSERT INTO goal_tracks (
      id, user_id, track_type, title, objective_statement, target_date,
      daily_minutes, config_json, status, created_at, updated_at
    ) VALUES (?, ?, 'exam', 'Unseeded Track', 'Auto-seed test', '2027-06-15', 90, '{}', 'active', ?, ?)`
  ).run(trackId, LOCAL_GUEST_USER_ID, ts, ts);

  const stageId = newId();
  db.prepare(
    `INSERT INTO exam_stages (
      id, track_id, title, stage_kind, stage_date, duration_minutes,
      timer_mode, gate_rules_json, order_index
    ) VALUES (?, ?, 'Single Stage', 'objective', '2027-06-15', 120, 'combined', '{}', 0)`
  ).run(stageId, trackId);

  const beforeProposal = await proposeDynamicPivots(trackId, { asOfDate: "2026-12-12" });
  assert.equal(beforeProposal.rootObjectiveId, null);
  assert.equal(beforeProposal.options.length, 3);

  const applied = await applyDynamicPivot({
    trackId,
    strategy: "compress",
    fairReviewFactors: { effort: true, objectiveClarity: true },
    triggerReason: "Initial focus calibration",
  });
  assert.equal(applied.version.version_number, 2);
  assert.equal(applied.revision.from_version_number, 1);
  assert.equal(applied.revision.to_version_number, 2);
  assert.equal(applied.impactedChildren.length, 1);
});
