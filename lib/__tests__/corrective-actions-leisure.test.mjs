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
const { hydrateCatalogSyllabusToTrack, getTrackSyllabusGraph } = await import(
  "../exam/syllabus-graph.ts"
);
const {
  CorrectiveActionError,
  DEFAULT_VERIFICATION_ACCURACY_THRESHOLD,
  getCorrectiveActionById,
  listTrackCorrectiveActions,
  openCorrectiveActionFromAutopsy,
  updateCorrectiveActionStatus,
  verifyAndCloseCorrectiveAction,
} = await import("../exam/corrective-actions.ts");
const { evaluateLeisureGate } = await import("../exam/leisure-gate.ts");

const createdTrackIds = [];

async function createTestTrack(options = {}) {
  const db = getDb();
  const client = await getDbClient();
  const trackId = newId();
  const ts = nowIso();
  createdTrackIds.push(trackId);

  db.prepare(
    `INSERT INTO goal_tracks (
      id, user_id, track_type, title, objective_statement, target_date,
      daily_minutes, config_json, status, created_at, updated_at
    ) VALUES (?, ?, 'exam', ?, 'Test track', NULL, 120, '{}', 'active', ?, ?)`
  ).run(
    trackId,
    LOCAL_GUEST_USER_ID,
    options.title ?? "Phase 6.7 Corrective Test Track",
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
      ) VALUES (?, ?, ?, ?, NULL, 120, 'combined', '{}', ?)`
    ).run(stageId, trackId, st.title, st.stage_kind ?? "objective", i);
  }

  return { db, client, trackId, stageIds };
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

test("openCorrectiveActionFromAutopsy deduplicates active actions on (track_id, syllabus_node_id, error_bucket)", async () => {
  const { client, trackId, stageIds } = await createTestTrack({
    title: "Deduplication Exam Track",
    stages: [{ title: "Stage 1 Prelims", stage_kind: "objective" }],
  });

  const hydrated = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    stageIdByKey: { s1: stageIds[0] },
    customNodes: [
      {
        node_key: "contract-offer",
        parent_key: null,
        title: "Contract Offer & Revocation",
        node_kind: "knowledge_topic",
        weight: 30,
        estimated_minutes: 60,
        order_index: 1,
        stage_targets: [
          {
            stage_key: "s1",
            required_modality: "mcq_single",
            target_bloom_level: "apply",
          },
        ],
      },
    ],
  });
  const nodeId = hydrated.nodeIdByKey["contract-offer"];

  const first = await openCorrectiveActionFromAutopsy({
    trackId,
    stageId: stageIds[0],
    syllabusNodeId: nodeId,
    sourceAttemptId: "attempt-1",
    errorBucket: "concept_decay",
    rootCauseNote: "Confused revocation timing under Section 5.",
    remediationPlan: {
      passAccuracyThreshold: 85,
      targetChunkHint: "Indian Contract Act Sec 4-6",
      steps: ["Re-read postal rule illustration"],
    },
  });

  assert.equal(first.status, "open");
  assert.equal(first.node_title, "Contract Offer & Revocation");
  assert.equal(first.stage_title, "Stage 1 Prelims");
  assert.equal(first.remediation_plan?.passAccuracyThreshold, 85);
  assert.equal(DEFAULT_VERIFICATION_ACCURACY_THRESHOLD, 80);

  // Move to in_progress and trigger second autopsy for same (track, node, bucket)
  await updateCorrectiveActionStatus(first.id, "in_progress", client);

  const second = await openCorrectiveActionFromAutopsy(client, {
    trackId,
    syllabusNodeId: nodeId,
    sourceAttemptId: "attempt-2",
    errorBucket: "concept_decay",
    rootCauseNote: "Repeatedly misapplied Section 5 communication cutoff.",
  });

  assert.equal(second.id, first.id);
  assert.equal(second.status, "in_progress");
  assert.equal(second.source_attempt_id, "attempt-2");
  assert.equal(
    second.root_cause_note,
    "Repeatedly misapplied Section 5 communication cutoff."
  );
  // Existing custom threshold is preserved on merge
  assert.equal(second.remediation_plan?.passAccuracyThreshold, 85);

  // Different bucket on same node creates a distinct action
  const third = await openCorrectiveActionFromAutopsy({
    trackId,
    stageId: stageIds[0],
    syllabusNodeId: nodeId,
    errorBucket: "silly_misread",
    rootCauseNote: "Missed 'NOT' in stem.",
  });
  assert.notEqual(third.id, first.id);

  // Null syllabusNodeId deduplication
  const trackWide1 = await openCorrectiveActionFromAutopsy({
    trackId,
    syllabusNodeId: null,
    errorBucket: "strategy_time_trap",
    rootCauseNote: "Spent 4m on one RC passage.",
  });
  const trackWide2 = await openCorrectiveActionFromAutopsy({
    trackId,
    syllabusNodeId: null,
    errorBucket: "strategy_time_trap",
    rootCauseNote: "Exceeded 60s cap on Pass 1.",
  });
  assert.equal(trackWide2.id, trackWide1.id);

  const allActions = await listTrackCorrectiveActions(trackId, { status: "all" }, client);
  assert.equal(allActions.length, 3);
});

test("rejects direct closure and insufficient verification evidence while promoting stage-isolated maturity on pass", async () => {
  const { client, trackId, stageIds } = await createTestTrack({
    title: "Evidence Gate Track",
    stages: [
      { title: "Part A Objective", stage_kind: "objective" },
      { title: "Part B Subjective", stage_kind: "subjective" },
    ],
  });

  const hydrated = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    stageIdByKey: { s1: stageIds[0], s2: stageIds[1] },
    customNodes: [
      {
        node_key: "root-law",
        parent_key: null,
        title: "Legal Reasoning Core",
        node_kind: "skill_competency",
        weight: 100,
        estimated_minutes: 120,
        order_index: 1,
      },
      {
        node_key: "irac-exceptions",
        parent_key: "root-law",
        title: "Handling Exceptions & Counter-Principles",
        node_kind: "skill_competency",
        weight: 100,
        estimated_minutes: 60,
        order_index: 2,
        stage_targets: [
          {
            stage_key: "s1",
            required_modality: "mcq_single",
            target_bloom_level: "apply",
          },
          {
            stage_key: "s2",
            required_modality: "written_short",
            target_bloom_level: "evaluate",
          },
        ],
      },
    ],
  });

  const nodeId = hydrated.nodeIdByKey["irac-exceptions"];

  const action = await openCorrectiveActionFromAutopsy({
    trackId,
    stageId: stageIds[0],
    syllabusNodeId: nodeId,
    errorBucket: "concept_decay",
    rootCauseNote: "Ignored statutory proviso in exception fact patterns.",
  });

  // 1. Direct status transition to verified_closed must be rejected
  await assert.rejects(
    () => updateCorrectiveActionStatus(action.id, "verified_closed"),
    (err) =>
      err instanceof CorrectiveActionError &&
      err.code === "DIRECT_CLOSURE_FORBIDDEN" &&
      err.status === 400
  );

  // 2. Empty verificationEvidenceId must be rejected
  await assert.rejects(
    () =>
      verifyAndCloseCorrectiveAction({
        actionId: action.id,
        verificationEvidenceId: "   ",
        evidenceType: "verification_drill",
        accuracyPercent: 100,
      }),
    (err) =>
      err instanceof CorrectiveActionError &&
      err.code === "MISSING_VERIFICATION_EVIDENCE" &&
      err.status === 422
  );
  assert.equal((await getCorrectiveActionById(action.id))?.status, "open");

  // 3. Below 80% threshold moves action to awaiting_verification and throws 422 without promoting maturity
  await assert.rejects(
    () =>
      verifyAndCloseCorrectiveAction({
        actionId: action.id,
        verificationEvidenceId: "vdrill-attempt-60pct",
        evidenceType: "verification_drill",
        accuracyPercent: 60,
        totalQuestions: 5,
      }),
    (err) =>
      err instanceof CorrectiveActionError &&
      err.code === "VERIFICATION_THRESHOLD_NOT_MET" &&
      err.status === 422
  );

  const afterFailAction = await getCorrectiveActionById(action.id);
  assert.equal(afterFailAction?.status, "awaiting_verification");
  assert.equal(afterFailAction?.closed_at, null);

  const graphBeforePass = await getTrackSyllabusGraph(trackId, client);
  const nodeBeforePass = graphBeforePass.flatNodes.find((n) => n.id === nodeId);
  assert.equal(nodeBeforePass.maturity_level, 0);
  assert.equal(
    nodeBeforePass.stage_targets.find((t) => t.stage_id === stageIds[0])
      ?.stage_maturity_level,
    0
  );

  // 4. Passing >= 80% closes action and promotes ONLY Stage 1 (Stage 2 stays M0!)
  const passRes = await verifyAndCloseCorrectiveAction({
    actionId: action.id,
    verificationEvidenceId: "vdrill-attempt-85pct",
    evidenceType: "verification_drill",
    accuracyPercent: 85,
    totalQuestions: 5,
  });

  assert.equal(passRes.action.status, "verified_closed");
  assert.equal(passRes.action.verification_evidence_id, "vdrill-attempt-85pct");
  assert.ok(passRes.action.closed_at);
  assert.equal(passRes.promotedNodeId, nodeId);
  assert.ok(passRes.updatedStageTargetId);
  assert.equal(passRes.stageMaturityLevel, 3);

  const graphAfterPass = await getTrackSyllabusGraph(trackId, client);
  const nodeAfterPass = graphAfterPass.flatNodes.find((n) => n.id === nodeId);
  const s1Target = nodeAfterPass.stage_targets.find(
    (t) => t.stage_id === stageIds[0]
  );
  const s2Target = nodeAfterPass.stage_targets.find(
    (t) => t.stage_id === stageIds[1]
  );

  assert.equal(nodeAfterPass.maturity_level, 3);
  assert.equal(nodeAfterPass.accuracy_percent, 85);
  assert.equal(s1Target.stage_maturity_level, 3);
  assert.equal(s1Target.stage_verified_percent, 85);
  assert.ok(s1Target.last_verified_at);
  // Stage 2 MUST remain strictly isolated at M0!
  assert.equal(s2Target.stage_maturity_level, 0);
  assert.equal(s2Target.last_verified_at, null);

  // 5. After verified_closed, opening a new autopsy on the same tuple creates a fresh open row
  const freshAction = await openCorrectiveActionFromAutopsy({
    trackId,
    stageId: stageIds[1],
    syllabusNodeId: nodeId,
    errorBucket: "concept_decay",
    rootCauseNote: "Needs timed_mock oral/written transfer for Stage 2.",
  });
  assert.notEqual(freshAction.id, action.id);
  assert.equal(freshAction.status, "open");

  // 6. Passing timed_mock at >= 90% promotes Stage 2 to M4!
  const mockPass = await verifyAndCloseCorrectiveAction({
    actionId: freshAction.id,
    verificationEvidenceId: "mock-s2-92pct",
    evidenceType: "timed_mock",
    accuracyPercent: 92,
  });
  assert.equal(mockPass.stageMaturityLevel, 4);
  const graphAfterMock = await getTrackSyllabusGraph(trackId, client);
  const nodeAfterMock = graphAfterMock.flatNodes.find((n) => n.id === nodeId);
  assert.equal(
    nodeAfterMock.stage_targets.find((t) => t.stage_id === stageIds[1])
      ?.stage_maturity_level,
    4
  );
  assert.equal(nodeAfterMock.maturity_level, 4);
});

test("oral_defense threshold allows >= 70% while rejecting < 70%", async () => {
  const { trackId, stageIds } = await createTestTrack({
    title: "Oral Defense Threshold Track",
    stages: [{ title: "Oral Viva", stage_kind: "oral_viva" }],
  });

  const action = await openCorrectiveActionFromAutopsy({
    trackId,
    stageId: stageIds[0],
    errorBucket: "concept_decay",
    rootCauseNote: "Hesitated on counterargument in voice check.",
  });

  await assert.rejects(
    () =>
      verifyAndCloseCorrectiveAction({
        actionId: action.id,
        verificationEvidenceId: "oral-1",
        evidenceType: "oral_defense",
        accuracyPercent: 68,
      }),
    (err) =>
      err instanceof CorrectiveActionError &&
      err.code === "VERIFICATION_THRESHOLD_NOT_MET" &&
      err.status === 422
  );

  const passed = await verifyAndCloseCorrectiveAction({
    actionId: action.id,
    verificationEvidenceId: "oral-2",
    evidenceType: "oral_defense",
    accuracyPercent: 74,
  });
  assert.equal(passed.action.status, "verified_closed");
});

test("evaluateLeisureGate stays locked below 100% daily completion and unlocks strictly at 100%", async () => {
  const { db, client, trackId, stageIds } = await createTestTrack({
    title: "Leisure Gate NLSAT Track",
    stages: [{ title: "Part A + B", stage_kind: "hybrid" }],
  });

  const hydrated = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    stageIdByKey: { s1: stageIds[0] },
    customNodes: [
      {
        node_key: "low-wt",
        parent_key: null,
        title: "Minor Current Affairs Digest",
        node_kind: "knowledge_topic",
        weight: 15,
        estimated_minutes: 30,
        order_index: 1,
      },
      {
        node_key: "high-wt",
        parent_key: null,
        title: "Constitutional Principles & IRAC Transfer",
        description: "Evaluating competing constitutional rights and exceptions",
        node_kind: "skill_competency",
        weight: 65,
        estimated_minutes: 90,
        order_index: 2,
      },
    ],
  });

  // 0 daily blocks -> locked cleanly
  const emptyOffer = await evaluateLeisureGate(trackId, { asOfDate: "2026-12-16" }, client);
  assert.equal(emptyOffer.unlocked, false);
  assert.equal(emptyOffer.dailyBlocksTotal, 0);
  assert.equal(emptyOffer.completionPercent, 0);

  const today = "2026-12-16";
  const b1 = newId();
  const b2 = newId();
  const b3 = newId();
  const bWeekly = newId();
  const bRolledOver = newId();

  const insertBlock = db.prepare(
    `INSERT INTO cadence_blocks (
      id, track_id, objective_id, horizon, block_kind, effort_bucket,
      scheduled_date, planned_minutes, actual_minutes,
      syllabus_node_ids_json, status, yield_delta_json, completed_at
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`
  );

  // 3 active daily blocks (60 + 40 + 20 = 120m)
  insertBlock.run(
    b1,
    trackId,
    "daily",
    "static_study",
    "acquire",
    today,
    60,
    0,
    JSON.stringify([hydrated.nodeIdByKey["high-wt"]]),
    "pending",
    null
  );
  insertBlock.run(
    b2,
    trackId,
    "daily",
    "spaced_revision",
    "consolidate",
    today,
    40,
    0,
    JSON.stringify([hydrated.nodeIdByKey["low-wt"]]),
    "pending",
    null
  );
  insertBlock.run(
    b3,
    trackId,
    "daily",
    "dpp",
    "verify",
    today,
    20,
    0,
    JSON.stringify([hydrated.nodeIdByKey["high-wt"]]),
    "pending",
    null
  );
  // Weekly pending block & rolled_over old block must NOT block daily completion gate
  insertBlock.run(
    bWeekly,
    trackId,
    "weekly",
    "weekly_sectional",
    "verify",
    today,
    60,
    0,
    "[]",
    "pending",
    null
  );
  insertBlock.run(
    bRolledOver,
    trackId,
    "daily",
    "static_study",
    "acquire",
    "2026-12-15",
    45,
    0,
    "[]",
    "rolled_over",
    null
  );

  // 0/3 completed
  const offer0 = await evaluateLeisureGate(trackId, { asOfDate: today }, client);
  assert.equal(offer0.unlocked, false);
  assert.equal(offer0.dailyBlocksTotal, 3);
  assert.equal(offer0.dailyBlocksCompleted, 0);
  assert.equal(offer0.completionPercent, 0);
  assert.equal(offer0.plannedDailyMinutes, 120);
  assert.equal(offer0.remainingMinutes, 120);

  // 2/3 completed (b1 completed, b2 completed, b3 in_progress with 10m logged) -> still LOCKED!
  db.prepare(
    "UPDATE cadence_blocks SET status = 'completed', actual_minutes = 60, completed_at = ? WHERE id = ?"
  ).run(nowIso(), b1);
  db.prepare(
    "UPDATE cadence_blocks SET status = 'completed', actual_minutes = 40, completed_at = ? WHERE id = ?"
  ).run(nowIso(), b2);
  db.prepare(
    "UPDATE cadence_blocks SET status = 'in_progress', actual_minutes = 10 WHERE id = ?"
  ).run(b3);

  const offerPartial = await evaluateLeisureGate(trackId, { asOfDate: today }, client);
  assert.equal(offerPartial.unlocked, false);
  assert.equal(offerPartial.dailyBlocksTotal, 3);
  assert.equal(offerPartial.dailyBlocksCompleted, 2);
  assert.equal(offerPartial.completionPercent, 67);
  assert.equal(offerPartial.remainingMinutes, 10);

  // 3/3 completed -> UNLOCKED at 100%!
  db.prepare(
    "UPDATE cadence_blocks SET status = 'completed', actual_minutes = 20, completed_at = ? WHERE id = ?"
  ).run(nowIso(), b3);

  const offerUnlocked = await evaluateLeisureGate(trackId, { asOfDate: today }, client);
  assert.equal(offerUnlocked.unlocked, true);
  assert.equal(offerUnlocked.dailyBlocksTotal, 3);
  assert.equal(offerUnlocked.dailyBlocksCompleted, 3);
  assert.equal(offerUnlocked.completionPercent, 100);
  assert.equal(offerUnlocked.completedDailyMinutes, 120);
  assert.equal(offerUnlocked.remainingMinutes, 0);
  assert.equal(offerUnlocked.recommendedNodeId, hydrated.nodeIdByKey["high-wt"]);
  assert.equal(
    offerUnlocked.recommendedNodeTitle,
    "Constitutional Principles & IRAC Transfer"
  );
  assert.match(offerUnlocked.targetBloomLevel, /5|6/);
  assert.ok(offerUnlocked.challengePrompts.length >= 3);
});
