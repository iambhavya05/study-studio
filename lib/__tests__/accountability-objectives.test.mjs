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
  ObjectiveAccountabilityError,
  VALID_LIFECYCLE_TRANSITIONS,
  createChildObjective,
  createObjectiveRevision,
  listObjectiveRevisions,
  listTrackObjectiveHierarchy,
  parseCutoffScoreValue,
  seedTrackObjectiveHierarchy,
  transitionObjectiveState,
} = await import("../accountability/objectives.ts");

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
    ) VALUES (?, ?, 'exam', ?, ?, ?, ?, '{}', 'active', ?, ?)`
  ).run(
    trackId,
    LOCAL_GUEST_USER_ID,
    options.title ?? "Test Accountability Exam Track",
    options.objectiveStatement ?? "Clear all exam stages above safety margin.",
    options.targetDate ?? "2027-05-15",
    options.dailyMinutes ?? 120,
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
      stage_date: st.stage_date ?? null,
      duration_minutes: st.duration_minutes ?? 120,
      gate_rules_json: JSON.stringify(st.gate_rules ?? {}),
      order_index: i,
    };
    db.prepare(
      `INSERT INTO exam_stages (
        id, track_id, title, stage_kind, stage_date, duration_minutes,
        timer_mode, gate_rules_json, order_index
      ) VALUES (?, ?, ?, ?, ?, ?, 'combined', ?, ?)`
    ).run(
      stageRow.id,
      trackId,
      stageRow.title,
      stageRow.stage_kind,
      stageRow.stage_date,
      stageRow.duration_minutes,
      stageRow.gate_rules_json,
      stageRow.order_index
    );
    stages.push(stageRow);

    for (const sec of st.sections ?? []) {
      const secId = newId();
      const secRow = {
        id: secId,
        stage_id: stageId,
        marks_weight: sec.marks_weight ?? 100,
        scoring_rules_json: JSON.stringify(sec.scoring_rules ?? {}),
      };
      db.prepare(
        `INSERT INTO exam_sections (
          id, track_id, stage_id, subject_id, title, modalities_json,
          question_count, marks_weight, section_duration_minutes,
          scoring_rules_json, is_optional, is_exempt, order_index
        ) VALUES (?, ?, ?, NULL, ?, '["mcq_single"]', 50, ?, 60, ?, 0, 0, ?)`
      ).run(
        secRow.id,
        trackId,
        stageId,
        sec.title ?? "Core Section",
        secRow.marks_weight,
        secRow.scoring_rules_json,
        sections.length
      );
      sections.push(secRow);
    }
  }

  return { db, client, trackId, stages, sections };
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

test("parseCutoffScoreValue parses percentages, fractions, ranges, and numeric baselines cleanly", () => {
  assert.equal(parseCutoffScoreValue("52%"), 52);
  assert.equal(parseCutoffScoreValue("52%", 200), 104);
  assert.equal(parseCutoffScoreValue("112/200"), 112);
  assert.equal(parseCutoffScoreValue("112/200", 100), 56);
  assert.equal(parseCutoffScoreValue("~80-92 / 150 combined", 150), 86);
  assert.equal(
    parseCutoffScoreValue("Top 5x seats in Part A (~45-52 / 75)", 75),
    48.5
  );
  assert.equal(parseCutoffScoreValue(88.5), 88.5);
  assert.equal(parseCutoffScoreValue(""), null);
  assert.equal(parseCutoffScoreValue("no numeric value"), null);
});

test("seedTrackObjectiveHierarchy creates root + stage objectives with v1 and is strictly idempotent", async () => {
  const { client, trackId, stages, sections } = await createTestTrack({
    title: "UPSC CSE 2027 Accountability",
    objectiveStatement: "Clear Prelims and Mains with a comfortable margin.",
    targetDate: "2027-08-20",
    dailyMinutes: 120,
    stages: [
      {
        title: "Prelims GS",
        stage_kind: "objective",
        stage_date: "2027-05-24",
        gate_rules: { qualifying_min_percent: 45, counts_toward_merit: true },
        sections: [{ title: "GS Paper I", marks_weight: 200 }],
      },
      {
        title: "Mains Written",
        stage_kind: "subjective",
        stage_date: "2027-08-20",
        gate_rules: { counts_toward_merit: true },
        sections: [{ title: "Mains Total", marks_weight: 1000 }],
      },
    ],
  });

  const catalogEntry = {
    slug: "upsc-test",
    name: "UPSC Test",
    country: "India",
    category: "Civil Services",
    conducting_body: "UPSC",
    aliases: [],
    official_urls: ["https://upsc.gov.in"],
    primary_portal_domain: "upsc.gov.in",
    default_daily_minutes: 120,
    include_current_affairs: true,
    cutoff_baselines: [
      {
        stage_key: "prelims",
        label: "Prelims Cutoff",
        score_or_percent: "~90 / 200",
      },
      {
        stage_key: "mains",
        label: "Mains Cutoff",
        score_or_percent: "45%",
      },
    ],
    stages: [
      {
        stage_key: "prelims",
        title: "Prelims GS",
        stage_kind: "objective",
        duration_minutes: 120,
        timer_mode: "combined",
        gate_rules: {},
        sections: [],
      },
      {
        stage_key: "mains",
        title: "Mains Written",
        stage_kind: "subjective",
        duration_minutes: 180,
        timer_mode: "combined",
        gate_rules: {},
        sections: [],
      },
    ],
    nodes: [],
    edges: [],
  };

  // Call with (db, params) overload
  const seeded = await seedTrackObjectiveHierarchy(client, {
    trackId,
    trackTitle: "UPSC CSE 2027 Accountability",
    objectiveStatement: "Clear Prelims and Mains with a comfortable margin.",
    targetDate: "2027-08-20",
    dailyMinutes: 120,
    stages,
    sections,
    catalogEntry,
  });

  assert.equal(seeded.length, 1);
  const root = seeded[0];
  assert.equal(root.parent_objective_id, null);
  assert.equal(root.lifecycle_state, "active");
  assert.ok(root.active_version_id);
  assert.equal(root.active_version.version_number, 1);
  assert.equal(root.active_version.daily_minutes_weekday, 120);
  assert.equal(root.active_version.daily_minutes_weekend, 180);
  assert.equal(root.children.length, 2);

  const prelimsObj = root.children[0];
  assert.equal(prelimsObj.parent_objective_id, root.id);
  assert.equal(prelimsObj.stage_title, "Prelims GS");
  assert.equal(prelimsObj.historical_cutoff, 90);
  assert.equal(
    prelimsObj.target_score,
    prelimsObj.historical_cutoff + prelimsObj.safety_buffer
  );
  assert.equal(prelimsObj.active_version.target_date, "2027-05-24");

  const mainsObj = root.children[1];
  assert.equal(mainsObj.historical_cutoff, 450); // 45% of 1000
  assert.equal(
    mainsObj.target_score,
    mainsObj.historical_cutoff + mainsObj.safety_buffer
  );

  // Idempotent re-seed using (params, dbOverride) signature creates 0 duplicates
  const reseeded = await seedTrackObjectiveHierarchy(
    {
      trackId,
      trackTitle: "UPSC CSE 2027 Accountability",
      stages,
      sections,
      catalogEntry,
    },
    client
  );
  assert.equal(reseeded.length, 1);
  assert.equal(reseeded[0].id, root.id);
  assert.equal(reseeded[0].children.length, 2);

  const listed = await listTrackObjectiveHierarchy(trackId, client);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].children.length, 2);
});

test("enforces 7-state lifecycle graph including shortcuts and rejects invalid transitions", async () => {
  const { client, trackId } = await createTestTrack({
    title: "Lifecycle Transition Track",
    stages: [{ title: "Stage 1", stage_kind: "objective" }],
  });

  assert.ok(VALID_LIFECYCLE_TRANSITIONS.draft.includes("defined"));
  assert.ok(VALID_LIFECYCLE_TRANSITIONS.defined.includes("active"));

  // Path 1: full 7-state cycle including review/reopen/close
  const obj1 = await createChildObjective(
    {
      trackId,
      parentObjectiveId: null,
      title: "Full 7-State Objective",
      lifecycleState: "draft",
      historicalCutoff: 50,
      safetyBuffer: 10,
    },
    client
  );
  assert.equal(obj1.lifecycle_state, "draft");
  assert.equal(obj1.target_score, 60);

  // Invalid: draft -> closed & draft -> active must throw 400
  await assert.rejects(
    () => transitionObjectiveState(obj1.id, "closed", client),
    (err) => err instanceof ObjectiveAccountabilityError && err.status === 400
  );
  await assert.rejects(
    () => transitionObjectiveState(obj1.id, "active", client),
    (err) => err instanceof ObjectiveAccountabilityError && err.status === 400
  );

  assert.equal((await transitionObjectiveState(obj1.id, "defined", client)).lifecycle_state, "defined");
  assert.equal(
    (await transitionObjectiveState(obj1.id, "awaiting_agreement", client)).lifecycle_state,
    "awaiting_agreement"
  );
  assert.equal((await transitionObjectiveState(obj1.id, "active", client)).lifecycle_state, "active");
  assert.equal(
    (await transitionObjectiveState(obj1.id, "under_review", client)).lifecycle_state,
    "under_review"
  );
  assert.equal(
    (await transitionObjectiveState(obj1.id, "revision_proposed", client)).lifecycle_state,
    "revision_proposed"
  );
  // Bi-directional under_review <-> revision_proposed and reopen -> active
  assert.equal(
    (await transitionObjectiveState(obj1.id, "under_review", client)).lifecycle_state,
    "under_review"
  );
  assert.equal((await transitionObjectiveState(obj1.id, "active", client)).lifecycle_state, "active");
  assert.equal(
    (await transitionObjectiveState(obj1.id, "under_review", client)).lifecycle_state,
    "under_review"
  );
  assert.equal(
    (await transitionObjectiveState(obj1.id, "revision_proposed", client)).lifecycle_state,
    "revision_proposed"
  );
  assert.equal((await transitionObjectiveState(obj1.id, "closed", client)).lifecycle_state, "closed");

  // Invalid: closed -> active must throw 400
  await assert.rejects(
    () => transitionObjectiveState(obj1.id, "active", client),
    (err) => err instanceof ObjectiveAccountabilityError && err.status === 400
  );

  // Path 2: wizard bootstrap shortcut defined -> active & revision_proposed -> active
  const obj2 = await createChildObjective(
    {
      trackId,
      parentObjectiveId: null,
      title: "Wizard Bootstrap Objective",
      lifecycleState: "defined",
    },
    client
  );
  assert.equal((await transitionObjectiveState(obj2.id, "active", client)).lifecycle_state, "active");
  assert.equal(
    (await transitionObjectiveState(obj2.id, "under_review", client)).lifecycle_state,
    "under_review"
  );
  assert.equal(
    (await transitionObjectiveState(obj2.id, "revision_proposed", client)).lifecycle_state,
    "revision_proposed"
  );
  assert.equal((await transitionObjectiveState(obj2.id, "active", client)).lifecycle_state, "active");
});

test("createObjectiveRevision creates immutable v1 -> v2 -> v3 snapshots, cascades to children, and persists 6-Factor Fair Review", async () => {
  const { db, client, trackId, stages, sections } = await createTestTrack({
    title: "NLSAT Revision Cascade Track",
    targetDate: "2027-04-25",
    dailyMinutes: 90,
    stages: [
      {
        title: "Part A Objective",
        stage_kind: "objective",
        stage_date: "2027-04-25",
        sections: [{ title: "Part A", marks_weight: 75 }],
      },
      {
        title: "Part B Subjective",
        stage_kind: "subjective",
        stage_date: "2027-04-25",
        sections: [{ title: "Part B", marks_weight: 75 }],
      },
    ],
  });

  const hierarchy = await seedTrackObjectiveHierarchy(
    {
      trackId,
      trackTitle: "NLSAT Revision Cascade Track",
      targetDate: "2027-04-25",
      dailyMinutes: 90,
      stages,
      sections,
    },
    client
  );

  const root = hierarchy[0];
  const v1RowBefore = db
    .prepare("SELECT * FROM objective_versions WHERE id = ?")
    .get(root.active_version_id);
  assert.equal(v1RowBefore.version_number, 1);

  // Revision 1: v1 -> v2 (compress strategy + 6-Factor Fair Review + child cascade)
  const rev1 = await createObjectiveRevision(
    {
      objectiveId: root.id,
      revisionType: "scope",
      pivotStrategy: "compress",
      triggerReason: "Weekly completion dipped below 75% due to work travel.",
      dailyMinutesWeekday: 120,
      dailyMinutesWeekend: 210,
      scopePatch: { focusTopWeightPercent: 70 },
      cascadeToChildren: true,
      fairReviewFactors: {
        effort: true,
        capability: {
          selected: true,
          score: 3,
          note: "IRAC fact application needs timed drills",
        },
        resources: false,
        externalDependencies: false,
        objectiveClarity: false,
        changedCircumstances: {
          selected: true,
          note: "2-day work travel disruption",
        },
        summary: "Concentrating weekday blocks on top 70% high-yield topics.",
      },
      impactSummary: {
        hoursReallocated: 4.5,
        nodesMovedCount: 3,
        projectedMarginDelta: 6.5,
      },
    },
    client
  );

  assert.equal(rev1.version.version_number, 2);
  assert.equal(rev1.objective.active_version_id, rev1.version.id);
  assert.equal(rev1.revision.from_version_number, 1);
  assert.equal(rev1.revision.to_version_number, 2);
  assert.equal(rev1.impactedChildren.length, 2);

  const v1RowAfterRev1 = db
    .prepare("SELECT * FROM objective_versions WHERE id = ?")
    .get(v1RowBefore.id);
  assert.deepEqual(v1RowAfterRev1, v1RowBefore);

  // Revision 2: v2 -> v3 (re_sequence timeline extension)
  const rev2 = await createObjectiveRevision(
    {
      objectiveId: root.id,
      revisionType: "timeline",
      pivotStrategy: "re_sequence",
      triggerReason: "Official exam portal shifted test date to May 10.",
      targetDate: "2027-05-10",
      cascadeToChildren: true,
      fairReviewFactors: {
        externalDependencies: true,
        changedCircumstances: true,
        summary: "Extended target window cleanly across all stage objectives.",
      },
    },
    client
  );

  assert.equal(rev2.version.version_number, 3);
  assert.equal(rev2.objective.active_version_id, rev2.version.id);
  assert.equal(rev2.revision.from_version_number, 2);
  assert.equal(rev2.revision.to_version_number, 3);

  const history = await listObjectiveRevisions(root.id, client);
  assert.deepEqual(
    history.versions.map((v) => v.version_number),
    [1, 2, 3]
  );
  assert.equal(history.revisions.length, 2);

  // Confirm v1 and v2 are completely untouched
  assert.deepEqual(history.versions[0], v1RowBefore);
  assert.equal(history.versions[1].daily_minutes_weekday, 120);
  assert.equal(history.versions[1].target_date, "2027-04-25");
  assert.equal(history.versions[2].target_date, "2027-05-10");

  // Verify 6-Factor Fair Review JSON persistence
  const parsedFactors = JSON.parse(history.revisions[0].fair_review_factors_json);
  assert.equal(parsedFactors.effort, true);
  assert.equal(parsedFactors.capability.selected, true);
  assert.equal(
    parsedFactors.capability.note,
    "IRAC fact application needs timed drills"
  );
  assert.equal(parsedFactors.resources, false);
  assert.equal(parsedFactors.externalDependencies, false);
  assert.equal(parsedFactors.objectiveClarity, false);
  assert.equal(parsedFactors.changedCircumstances.selected, true);
  assert.equal(
    parsedFactors.summary,
    "Concentrating weekday blocks on top 70% high-yield topics."
  );

  // Verify child cascade summary & child immutable versions
  const parsedImpact = JSON.parse(history.revisions[0].impact_summary_json);
  assert.equal(parsedImpact.cascadeCount, 2);
  assert.equal(parsedImpact.affectedChildObjectiveIds.length, 2);
  assert.equal(parsedImpact.hoursReallocated, 4.5);

  const updatedHierarchy = await listTrackObjectiveHierarchy(trackId, client);
  assert.equal(updatedHierarchy[0].revisions_count, 2);
  for (const child of updatedHierarchy[0].children) {
    assert.equal(child.active_version.version_number, 3);
    assert.equal(child.active_version.daily_minutes_weekday, 120);
    assert.equal(child.active_version.target_date, "2027-05-10");
    assert.equal(child.revisions_count, 2);
  }
});
