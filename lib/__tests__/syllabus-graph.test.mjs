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

const {
  createSourceWithChunks,
  createSubject,
  deleteSubject,
  getDb,
  LOCAL_GUEST_USER_ID,
  newId,
  nowIso,
} = await import("../db.ts");
const { getDbClient } = await import("../db/client.ts");

const {
  SyllabusGraphError,
  createSyllabusNodeOrEdge,
  deleteSyllabusNodeOrEdge,
  getTrackSyllabusGraph,
  hydrateCatalogSyllabusToTrack,
  recomputeTrackSupplyCountsAndRollups,
  updateSyllabusNodeOrStageTarget,
} = await import("../exam/syllabus-graph.ts");

const createdTrackIds = [];
const createdSubjectIds = [];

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
  ).run(trackId, LOCAL_GUEST_USER_ID, options.title ?? "Test Exam Track", ts, ts);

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

test("hydrateCatalogSyllabusToTrack inserts parent nodes before children under foreign_keys=ON and resolves fallback stages", async () => {
  const { client, trackId, stageIds } = await createTestTrack({
    title: "UPSC Test Hydration",
    stages: [
      { title: "Prelims GS", stage_kind: "objective" },
      { title: "Mains Written", stage_kind: "subjective" },
    ],
  });

  // Intentionally list child node BEFORE parent node to test topological parent-first insertion
  const catalogEntry = {
    slug: "test-exam",
    name: "Test Exam",
    country: "India",
    category: "Civil Services",
    conducting_body: "Commission",
    aliases: ["TEST"],
    official_urls: ["https://example.org"],
    primary_portal_domain: "example.org",
    default_daily_minutes: 120,
    include_current_affairs: false,
    stages: [
      {
        stage_key: "prelims",
        title: "Prelims GS",
        stage_kind: "objective",
        duration_minutes: 120,
        timer_mode: "combined",
        gate_rules: { qualifying_min_percent: 33 },
        sections: [
          {
            section_key: "sec-polity",
            title: "Polity",
            modalities: ["mcq_single"],
            question_count: 25,
            marks_weight: 50,
            section_duration_minutes: 30,
            scoring_rules: { correct_marks: 2, wrong_penalty: 0.66, blank_penalty: 0 },
          },
        ],
      },
      {
        stage_key: "mains",
        title: "Mains Written",
        stage_kind: "subjective",
        duration_minutes: 180,
        timer_mode: "combined",
        gate_rules: {},
        sections: [
          {
            section_key: "sec-essay",
            title: "Essay",
            modalities: ["written_essay"],
            question_count: 2,
            marks_weight: 250,
            section_duration_minutes: 180,
            scoring_rules: { correct_marks: 125, wrong_penalty: 0, blank_penalty: 0 },
          },
        ],
      },
    ],
    nodes: [
      {
        node_key: "child-rights",
        parent_key: "root-polity",
        title: "Fundamental Rights",
        description: "Articles 12-35",
        node_kind: "knowledge_topic",
        weight: 25,
        estimated_minutes: 60,
        order_index: 20,
        section_key: "sec-polity",
        stage_targets: [
          { stage_key: "prelims", required_modality: "mcq_single", target_bloom_level: "apply" },
          { stage_key: "mains", required_modality: "written_short", target_bloom_level: "evaluate" },
        ],
      },
      {
        node_key: "child-irac",
        parent_key: "root-polity",
        title: "Constitutional Analysis Writing",
        node_kind: "skill_competency",
        weight: 15,
        estimated_minutes: 45,
        order_index: 30,
        // Omit stage_targets & use unknown stage key on custom edge/target test below
      },
      {
        node_key: "root-polity",
        parent_key: null,
        title: "Indian Polity Core",
        node_kind: "knowledge_topic",
        weight: 40,
        estimated_minutes: 120,
        order_index: 10,
        section_key: "sec-polity",
        stage_targets: [],
      },
    ],
    edges: [
      {
        from_node_key: "child-rights",
        to_node_key: "child-irac",
        relation_type: "prerequisite",
      },
    ],
  };

  // Run inside caller's explicit transaction WITHOUT stageIdByKey to exercise fallback stage resolution
  const res = await client.transaction((tx) =>
    hydrateCatalogSyllabusToTrack(tx, {
      trackId,
      catalogEntry,
    })
  );

  assert.equal(res.createdNodes, 3);
  assert.equal(res.createdEdges, 1);
  // child-rights gets 2 targets (prelims + mains matched by title/index), child-irac gets 1 fallback default stage target
  assert.equal(res.createdStageTargets, 3);

  // Idempotent re-run creates 0 duplicates
  const res2 = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    catalogEntry,
    stageIdByKey: { prelims: stageIds[0], mains: stageIds[1] },
  });
  assert.equal(res2.createdNodes, 0);
  assert.equal(res2.createdEdges, 0);
  assert.equal(res2.createdStageTargets, 0);

  const graph = await getTrackSyllabusGraph(trackId);
  assert.equal(graph.tree.length, 1);
  assert.equal(graph.tree[0].title, "Indian Polity Core");
  assert.equal(graph.tree[0].children?.length, 2);
  assert.equal(graph.summary.perStageReadiness.length, 2);
  assert.equal(graph.summary.perStageReadiness[0].targetCount, 2);
  assert.equal(graph.summary.perStageReadiness[1].targetCount, 1);

  // Track with 0 stages must also hydrate nodes safely without FK errors
  const { trackId: zeroStageTrackId } = await createTestTrack({
    title: "No Stages Track",
    stages: [],
  });
  const zeroRes = await hydrateCatalogSyllabusToTrack(client, {
    trackId: zeroStageTrackId,
    customNodes: [
      {
        node_key: "solo-leaf",
        parent_key: null,
        title: "Solo Topic",
        node_kind: "knowledge_topic",
        weight: 10,
        estimated_minutes: 30,
        order_index: 1,
        stage_targets: [{ stage_key: "missing", required_modality: "mcq_single", target_bloom_level: "apply" }],
      },
    ],
  });
  assert.equal(zeroRes.createdNodes, 1);
  assert.equal(zeroRes.createdStageTargets, 0);
});

test("0-source supply gap calculation prevents 1 uploaded PDF from inflating total syllabus readiness", async () => {
  const { db, client, trackId } = await createTestTrack({
    title: "Supply Gap Accuracy Track",
    stages: [{ title: "Stage 1", stage_kind: "objective" }],
  });

  await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    customNodes: [
      {
        node_key: "parent-law",
        parent_key: null,
        title: "Core Law Syllabus",
        node_kind: "knowledge_topic",
        weight: 100,
        estimated_minutes: 240,
        order_index: 10,
      },
      {
        node_key: "leaf-1",
        parent_key: "parent-law",
        title: "Contract Act",
        node_kind: "knowledge_topic",
        weight: 40,
        estimated_minutes: 60,
        order_index: 20,
      },
      {
        node_key: "leaf-2",
        parent_key: "parent-law",
        title: "Tort Law",
        node_kind: "knowledge_topic",
        weight: 30,
        estimated_minutes: 60,
        order_index: 30,
      },
      {
        node_key: "leaf-3",
        parent_key: "parent-law",
        title: "Constitutional Law",
        node_kind: "knowledge_topic",
        weight: 20,
        estimated_minutes: 60,
        order_index: 40,
      },
      {
        node_key: "leaf-4",
        parent_key: "parent-law",
        title: "IRAC Drill",
        node_kind: "skill_competency",
        weight: 10,
        estimated_minutes: 60,
        order_index: 50,
      },
    ],
  });

  const beforeGraph = await getTrackSyllabusGraph(trackId);
  assert.equal(beforeGraph.summary.totalNodes, 5);
  assert.equal(beforeGraph.summary.leafNodes, 4);
  assert.equal(beforeGraph.summary.suppliedNodes, 0);
  assert.equal(beforeGraph.summary.supplyGapCount, 4);
  assert.equal(beforeGraph.summary.supplyCoveragePercent, 0);
  assert.deepEqual(
    beforeGraph.summary.supplyGaps.map((g) => g.weight),
    [40, 30, 20, 10]
  );

  // Upload 1 PDF source/chunk and link ONLY to Contract Act (leaf-1)
  const subj = await createSubject({
    title: "Test Law Subject",
    objective: "Contract law PDF",
    domain_category: "legal",
    user_id: LOCAL_GUEST_USER_ID,
  });
  createdSubjectIds.push(subj.id);

  const { chunks } = await createSourceWithChunks({
    subject_id: subj.id,
    title: "Contract Act Bare Act.pdf",
    source_type: "pdf",
    original_ref: "contract-act.pdf",
    raw_text: "Section 10 agreements are contracts...",
    chunks: [
      {
        chapter_title: "Chapter 1",
        topic_title: "Offer & Acceptance",
        order_index: 0,
        content_markdown: "Section 2(a) proposal and Section 10 valid contract.",
      },
    ],
  });

  const leaf1 = beforeGraph.flatNodes.find((n) => n.title === "Contract Act");
  assert.ok(leaf1);

  db.prepare(
    `INSERT INTO syllabus_node_links (
      id, syllabus_node_id, link_type, target_id, provenance_layer,
      relevance_score, dedup_hash, conflict_flag, created_at
    ) VALUES (?, ?, 'chunk', ?, 'verbatim', 0.95, 'hash-1', 0, ?)`
  ).run(newId(), leaf1.id, chunks[0].id, nowIso());

  const recomputed = await recomputeTrackSupplyCountsAndRollups(trackId);
  assert.equal(recomputed.summary.suppliedNodes, 1);
  assert.equal(recomputed.summary.supplyGapCount, 3);
  assert.equal(recomputed.summary.supplyCoveragePercent, 25); // 1/4 = 25%, NOT 100%!

  const afterGraph = await getTrackSyllabusGraph(trackId);
  const parentNode = afterGraph.flatNodes.find((n) => n.title === "Core Law Syllabus");
  const updatedLeaf1 = afterGraph.flatNodes.find((n) => n.title === "Contract Act");
  assert.equal(parentNode.source_count, 0); // Direct link count only
  assert.equal(updatedLeaf1.source_count, 1);
  assert.equal(updatedLeaf1.links.length, 1);
  assert.equal(afterGraph.summary.supplyGaps.length, 3);
  assert.deepEqual(
    afterGraph.summary.supplyGaps.map((g) => g.title),
    ["Tort Law", "Constitutional Law", "IRAC Drill"]
  );
});

test("stage-isolated stage_node_targets keeps S1 M4 independent from S2 M0", async () => {
  const { client, trackId, stageIds } = await createTestTrack({
    title: "Stage Isolation Exam",
    stages: [
      { title: "Stage 1 MCQ", stage_kind: "objective" },
      { title: "Stage 2 Written", stage_kind: "subjective" },
    ],
  });

  const hydrated = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    stageIdByKey: { s1: stageIds[0], s2: stageIds[1] },
    customNodes: [
      {
        node_key: "const-law",
        parent_key: null,
        title: "Constitutional Remedies",
        node_kind: "knowledge_topic",
        weight: 50,
        estimated_minutes: 90,
        order_index: 10,
        stage_targets: [
          { stage_key: "s1", required_modality: "mcq_single", target_bloom_level: "apply" },
          { stage_key: "s2", required_modality: "written_short", target_bloom_level: "evaluate" },
        ],
      },
    ],
  });

  const nodeId = hydrated.nodeIdByKey["const-law"];

  // Verify Stage 1 at M4 (92%)
  const res = await updateSyllabusNodeOrStageTarget({
    trackId,
    nodeId,
    stageTarget: {
      stageId: stageIds[0],
      stage_maturity_level: 4,
      stage_verified_percent: 92,
    },
  });

  const s1Summary = res.graph.summary.perStageReadiness.find(
    (s) => s.stageId === stageIds[0]
  );
  const s2Summary = res.graph.summary.perStageReadiness.find(
    (s) => s.stageId === stageIds[1]
  );

  assert.equal(s1Summary.targetCount, 1);
  assert.equal(s1Summary.readyCount, 1);
  assert.equal(s1Summary.readinessPercent, 100);
  assert.equal(s1Summary.avgMaturity, 4);

  // Stage 2 MUST remain at M0 / 0% ready!
  assert.equal(s2Summary.targetCount, 1);
  assert.equal(s2Summary.readyCount, 0);
  assert.equal(s2Summary.readinessPercent, 0);
  assert.equal(s2Summary.avgMaturity, 0);

  const node = res.graph.flatNodes[0];
  const s1Target = node.stage_targets.find((t) => t.stage_id === stageIds[0]);
  const s2Target = node.stage_targets.find((t) => t.stage_id === stageIds[1]);
  assert.equal(s1Target.stage_maturity_level, 4);
  assert.equal(s1Target.stage_verified_percent, 92);
  assert.ok(s1Target.last_verified_at);
  assert.equal(s2Target.stage_maturity_level, 0);
  assert.equal(s2Target.last_verified_at, null);
});

test("prerequisite blocker traversal flags to_node when from_node is M1 and unblocks when upgraded to M2", async () => {
  const { trackId } = await createTestTrack({
    title: "Prerequisite Graph Track",
    stages: [{ title: "Stage 1", stage_kind: "objective" }],
  });

  const prereqRes = await createSyllabusNodeOrEdge({
    kind: "node",
    trackId,
    title: "Premise & Conclusion Identification",
    node_kind: "skill_competency",
    weight: 20,
    maturity_level: 1,
  });

  const downstreamRes = await createSyllabusNodeOrEdge({
    kind: "node",
    trackId,
    title: "IRAC Structured Legal Reasoning",
    node_kind: "skill_competency",
    weight: 40,
    maturity_level: 0,
  });

  // Self-loop must be rejected
  await assert.rejects(
    () =>
      createSyllabusNodeOrEdge({
        kind: "edge",
        trackId,
        from_node_id: prereqRes.createdId,
        to_node_id: prereqRes.createdId,
        relation_type: "prerequisite",
      }),
    (err) => err instanceof SyllabusGraphError && err.code === "SELF_LOOP_FORBIDDEN"
  );

  // Add prerequisite edge: Premise (M1) -> IRAC (M0)
  const edgeRes = await createSyllabusNodeOrEdge({
    kind: "edge",
    trackId,
    from_node_id: prereqRes.createdId,
    to_node_id: downstreamRes.createdId,
    relation_type: "prerequisite",
  });

  const downstreamBlocked = edgeRes.graph.flatNodes.find(
    (n) => n.id === downstreamRes.createdId
  );
  assert.equal(downstreamBlocked.blocked_by.length, 1);
  assert.equal(downstreamBlocked.blocked_by[0].from_node_id, prereqRes.createdId);
  assert.equal(downstreamBlocked.blocked_by[0].maturity_level, 1);
  assert.equal(edgeRes.graph.summary.prerequisiteBlockers.length, 1);
  assert.equal(
    edgeRes.graph.summary.prerequisiteBlockers[0].nodeId,
    downstreamRes.createdId
  );

  // Upgrade prerequisite to M2 -> blocker must clear!
  const unblockedRes = await updateSyllabusNodeOrStageTarget({
    trackId,
    nodeId: prereqRes.createdId,
    maturity_level: 2,
    study_percent: 65,
  });

  const downstreamClear = unblockedRes.graph.flatNodes.find(
    (n) => n.id === downstreamRes.createdId
  );
  assert.equal(downstreamClear.blocked_by.length, 0);
  assert.equal(unblockedRes.graph.summary.prerequisiteBlockers.length, 0);
});

test("weighted 0-4 maturity math, distribution buckets, and parent rollups calculate accurately", async () => {
  const { client, trackId } = await createTestTrack({
    title: "Weighted Maturity Math Track",
    stages: [{ title: "Exam", stage_kind: "objective" }],
  });

  const hydrated = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    customNodes: [
      {
        node_key: "parent",
        parent_key: null,
        title: "Composite Subject",
        node_kind: "knowledge_topic",
        weight: 100,
        estimated_minutes: 200,
        order_index: 1,
      },
      {
        node_key: "a",
        parent_key: "parent",
        title: "Topic A",
        node_kind: "knowledge_topic",
        weight: 40,
        estimated_minutes: 50,
        order_index: 2,
      },
      {
        node_key: "b",
        parent_key: "parent",
        title: "Topic B",
        node_kind: "knowledge_topic",
        weight: 30,
        estimated_minutes: 50,
        order_index: 3,
      },
      {
        node_key: "c",
        parent_key: "parent",
        title: "Topic C",
        node_kind: "skill_competency",
        weight: 20,
        estimated_minutes: 50,
        order_index: 4,
      },
      {
        node_key: "d",
        parent_key: "parent",
        title: "Topic D",
        node_kind: "skill_competency",
        weight: 10,
        estimated_minutes: 50,
        order_index: 5,
      },
    ],
  });

  await updateSyllabusNodeOrStageTarget({
    trackId,
    nodeId: hydrated.nodeIdByKey["a"],
    maturity_level: 4,
    drill_reps: 12,
    accuracy_percent: 91,
    avg_sec_per_q: 42.5,
  });
  await updateSyllabusNodeOrStageTarget({
    trackId,
    nodeId: hydrated.nodeIdByKey["b"],
    maturity_level: 2,
  });
  const finalUpdate = await updateSyllabusNodeOrStageTarget({
    trackId,
    nodeId: hydrated.nodeIdByKey["c"],
    maturity_level: 1,
  });

  // Topic D stays at M0
  // Expected weightedMaturityPercent = Math.round((40*(4/4) + 30*(2/4) + 20*(1/4) + 10*(0/4)) / 100 * 100)
  // = Math.round((40 + 15 + 5 + 0) / 100 * 100) = 60
  const { summary, flatNodes } = finalUpdate.graph;
  assert.equal(summary.weightedMaturityPercent, 60);
  assert.deepEqual(summary.maturityDistribution[4], {
    count: 1,
    weight: 40,
    percent: 40,
  });
  assert.deepEqual(summary.maturityDistribution[2], {
    count: 1,
    weight: 30,
    percent: 30,
  });
  assert.deepEqual(summary.maturityDistribution[1], {
    count: 1,
    weight: 20,
    percent: 20,
  });
  assert.deepEqual(summary.maturityDistribution[0], {
    count: 1,
    weight: 10,
    percent: 10,
  });
  assert.deepEqual(summary.maturityDistribution[3], {
    count: 0,
    weight: 0,
    percent: 0,
  });

  // Parent weighted rollup: (40*4 + 30*2 + 20*1 + 10*0)/100 = 240/100 = 2.4 -> Math.round = 2
  const parent = flatNodes.find((n) => n.id === hydrated.nodeIdByKey["parent"]);
  assert.equal(parent.maturity_level, 2);

  // Invalid maturity (>4) throws SyllabusGraphError
  await assert.rejects(
    () =>
      updateSyllabusNodeOrStageTarget({
        trackId,
        nodeId: hydrated.nodeIdByKey["d"],
        maturity_level: 5,
      }),
    (err) => err instanceof SyllabusGraphError && err.status === 400
  );

  // Delete leaf D and ensure parent rollup recalculates cleanly: (160+60+20)/90 = 2.67 -> 3
  const delRes = await deleteSyllabusNodeOrEdge({
    trackId,
    nodeId: hydrated.nodeIdByKey["d"],
  });
  assert.equal(delRes.deleted, true);
  assert.equal(delRes.graph.summary.leafNodes, 3);
  const parentAfterDel = delRes.graph.flatNodes.find(
    (n) => n.id === hydrated.nodeIdByKey["parent"]
  );
  assert.equal(parentAfterDel.maturity_level, 3);
});
