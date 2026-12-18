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
  createSubject,
  deleteSubject,
  getDb,
  LOCAL_GUEST_USER_ID,
  newId,
  nowIso,
} = await import("../db.ts");
const { getDbClient } = await import("../db/client.ts");

const { hydrateCatalogSyllabusToTrack } = await import("../exam/syllabus-graph.ts");
const { generateCadenceBlocks } = await import("../exam/cutoff-roi.ts");
const {
  CoachingSkillError,
  listCoachingSkillManifests,
  listCoachingSkillRuns,
  loadCoachingSkillManifest,
  runCoachingSkill,
} = await import("../agents/skill-runtime.ts");
const { COACHING_SKILL_SLUGS } = await import("../../types/study-studio-v6-7.ts");

const createdTrackIds = [];
const createdSubjectIds = [];
const createdProfileIds = [];

async function seedRichCoachingTrack() {
  const db = getDb();
  const client = await getDbClient();
  const ts = nowIso();
  const trackId = newId();
  createdTrackIds.push(trackId);

  const profileId = newId();
  createdProfileIds.push(profileId);
  const targetDateObj = new Date(Date.now() + 12 * 86_400_000);
  const targetDate = targetDateObj.toISOString().slice(0, 10);

  db.prepare(
    `INSERT INTO exam_profiles (
      id, slug, name, conducting_body, cycle_year, exam_date, application_deadline,
      is_recurring, status, config_json, created_at, updated_at
    ) VALUES (?, ?, 'Skill Runtime Test Exam', 'Test Board', 2027, ?, NULL, 1, 'verified', '{}', ?, ?)`
  ).run(profileId, `test-skill-profile-${profileId.slice(0, 8)}`, targetDate, ts, ts);

  const coreSubj = await createSubject({
    title: "Skill Runtime Core Law",
    objective: "Constitutional & Legal Reasoning",
    domain_category: "legal",
    user_id: LOCAL_GUEST_USER_ID,
  });
  createdSubjectIds.push(coreSubj.id);

  const caSubj = await createSubject({
    title: "Skill Runtime Current Affairs",
    objective: "Monthly CA & Case Law",
    domain_category: "legal",
    user_id: LOCAL_GUEST_USER_ID,
  });
  createdSubjectIds.push(caSubj.id);
  db.prepare("UPDATE subjects SET subject_mode = 'current_affairs' WHERE id = ?").run(
    caSubj.id
  );

  db.prepare(
    `INSERT INTO goal_tracks (
      id, user_id, track_type, title, objective_statement, target_date,
      daily_minutes, config_json, status, created_at, updated_at
    ) VALUES (?, ?, 'exam', 'NLSAT Coaching Skills Test Track', 'Crack Cut-Off + Buffer', ?, 150, ?, 'active', ?, ?)`
  ).run(
    trackId,
    LOCAL_GUEST_USER_ID,
    targetDate,
    JSON.stringify({
      examProfileId: profileId,
      correct_marks: 1,
      wrong_penalty: 0.25,
      blank_penalty: 0.25,
      cutoff_baselines: [{ stage_key: "prelims", label: "Part A", score_or_percent: "65%" }],
    }),
    ts,
    ts
  );

  db.prepare(
    `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
     VALUES (?, ?, ?, 'core', 70, 0), (?, ?, ?, 'current_affairs', 30, 1)`
  ).run(newId(), trackId, coreSubj.id, newId(), trackId, caSubj.id);

  const stage1Id = newId();
  const stage2Id = newId();
  db.prepare(
    `INSERT INTO exam_stages (
      id, track_id, title, stage_kind, stage_date, duration_minutes, timer_mode, gate_rules_json, order_index
    ) VALUES (?, ?, 'Part A Objective', 'objective', ?, 120, 'combined', ?, 0),
             (?, ?, 'Part B Written', 'subjective', ?, 90, 'combined', ?, 1)`
  ).run(
    stage1Id,
    trackId,
    targetDate,
    JSON.stringify({ qualifying_min_percent: 40, counts_toward_merit: true }),
    stage2Id,
    trackId,
    targetDate,
    JSON.stringify({ counts_toward_merit: true })
  );

  const sec1Id = newId();
  const sec2Id = newId();
  db.prepare(
    `INSERT INTO exam_sections (
      id, track_id, stage_id, subject_id, title, modalities_json, question_count,
      marks_weight, section_duration_minutes, scoring_rules_json, is_optional, is_exempt, order_index
    ) VALUES (?, ?, ?, ?, 'Legal & Reading Comprehension', '["mcq_single"]', 75, 75, 120, ?, 0, 0, 0),
             (?, ?, ?, ?, 'Legal Reasoning Essay', '["written_essay"]', 5, 75, 90, ?, 0, 0, 1)`
  ).run(
    sec1Id,
    trackId,
    stage1Id,
    coreSubj.id,
    JSON.stringify({ correct_marks: 1, wrong_penalty: 0.25, blank_penalty: 0.25 }),
    sec2Id,
    trackId,
    stage2Id,
    coreSubj.id,
    JSON.stringify({ correct_marks: 15, wrong_penalty: 0, blank_penalty: 0 })
  );

  const hydrated = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    stageIdByKey: { part_a: stage1Id, part_b: stage2Id },
    customNodes: [
      {
        node_key: "const-law",
        parent_key: null,
        title: "Constitutional Law & Fundamental Rights",
        node_kind: "knowledge_topic",
        weight: 35,
        estimated_minutes: 120,
        order_index: 1,
        subject_id: coreSubj.id,
        stage_targets: [
          { stage_key: "part_a", required_modality: "mcq_single", target_bloom_level: "apply" },
        ],
      },
      {
        node_key: "legal-reasoning",
        parent_key: null,
        title: "IRAC Legal Argumentation",
        node_kind: "skill_competency",
        weight: 30,
        estimated_minutes: 90,
        order_index: 2,
        subject_id: coreSubj.id,
        stage_targets: [
          { stage_key: "part_b", required_modality: "written_essay", target_bloom_level: "evaluate" },
        ],
      },
      {
        node_key: "ca-digest",
        parent_key: null,
        title: "Current Affairs & Constitutional Amendments",
        node_kind: "knowledge_topic",
        weight: 20,
        estimated_minutes: 60,
        order_index: 3,
        subject_id: caSubj.id,
        stage_targets: [
          { stage_key: "part_a", required_modality: "mcq_single", target_bloom_level: "understand" },
        ],
      },
      {
        node_key: "logic-tail",
        parent_key: null,
        title: "Formal Syllogisms",
        node_kind: "knowledge_topic",
        weight: 15,
        estimated_minutes: 45,
        order_index: 4,
        subject_id: coreSubj.id,
      },
    ],
  });

  const constNodeId = hydrated.nodeIdByKey["const-law"];
  const caNodeId = hydrated.nodeIdByKey["ca-digest"];
  db.prepare(
    "UPDATE syllabus_nodes SET maturity_level = 1, accuracy_percent = 58 WHERE id = ?"
  ).run(constNodeId);

  // Seed learning_nodes + node_mastery_fsrs
  const ln1 = newId();
  const ln2 = newId();
  db.prepare(
    `INSERT INTO learning_nodes (
      id, exam_profile_id, parent_id, kind, section_key, title, description,
      exam_weightage, required_bloom_level, estimated_minutes, sort_order
    ) VALUES (?, ?, NULL, 'knowledge', 'sec-1', 'Constitutional Law & Fundamental Rights', '', 35, 'apply', 120, 0),
             (?, ?, NULL, 'competency', 'sec-2', 'IRAC Legal Argumentation', '', 30, 'evaluate', 90, 1)`
  ).run(ln1, profileId, ln2, profileId);

  db.prepare(
    `INSERT INTO node_mastery_fsrs (
      node_id, state, stability, difficulty, elapsed_days, scheduled_days,
      reps, lapses, last_review_at, next_review_at, evidence_count
    ) VALUES (?, 'review_due', 3.2, 5.4, 4, 3, 2, 1, ?, ?, 2),
             (?, 'shaky', 1.5, 6.2, 1, 1, 1, 1, ?, ?, 1)`
  ).run(ln1, ts, ts, ln2, ts, ts);

  // Seed CA source, thread, entries & link
  const caSrcId = newId();
  db.prepare(
    `INSERT INTO ca_sources (
      id, user_id, subject_id, publication_name, language, coverage_type,
      edition_date, source_format, entry_count, created_at
    ) VALUES (?, ?, ?, 'The Hindu Legal Brief', 'en', 'daily', '2026-12-10', 'text', 2, ?)`
  ).run(caSrcId, LOCAL_GUEST_USER_ID, caSubj.id, ts);

  const threadId = newId();
  db.prepare(
    `INSERT INTO ca_issue_threads (
      id, user_id, subject_id, title, theme, first_date, latest_date, entry_count, updated_at
    ) VALUES (?, ?, ?, 'Article 21 Digital Privacy Rulings', 'Constitutional Law', '2026-12-01', '2026-12-10', 2, ?)`
  ).run(threadId, LOCAL_GUEST_USER_ID, caSubj.id, ts);

  const caEntry1 = newId();
  db.prepare(
    `INSERT INTO ca_entries (
      id, user_id, subject_id, ca_source_id, issue_thread_id, event_date, publication_name,
      headline, theme, summary_markdown, key_facts_json, relevance, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, '2026-12-10', 'The Hindu Legal Brief',
              'SC clarifies proportionality test under Article 21', 'Constitutional Law',
              'Proportionality four-prong standard reaffirmed.', '["Article 21","Proportionality"]',
              'high', 'supposedly_consumed', ?, ?)`
  ).run(caEntry1, LOCAL_GUEST_USER_ID, caSubj.id, caSrcId, threadId, ts, ts);

  db.prepare(
    `INSERT INTO syllabus_node_links (
      id, syllabus_node_id, link_type, target_id, provenance_layer, relevance_score, created_at
    ) VALUES (?, ?, 'ca_entry', ?, 'verbatim', 0.92, ?)`
  ).run(newId(), caNodeId, caEntry1, ts);

  // Seed cadence blocks
  await generateCadenceBlocks({ trackId, horizon: "all" }, client);

  // Seed paper_craft_sessions
  db.prepare(
    `INSERT INTO paper_craft_sessions (
      id, track_id, stage_id, mock_attempt_id, pass1_seconds, pass2_seconds, pass3_seconds,
      sure_shot_count, sure_shot_correct, fifty_fifty_count, fifty_fifty_correct,
      wild_guess_count, wild_guess_correct, blank_count, blank_penalty_marks_lost,
      negative_marks_lost, ev_delta_fifty_fifty, dangerous_misconceptions_count,
      avg_sec_per_q, exam_benchmark_sec_per_q, created_at
    ) VALUES (?, ?, ?, NULL, 3200, 2400, 1200, 40, 37, 20, 13, 5, 1, 10, 2.5, 4.5, 4.75, 3, 90.67, 96, ?)`
  ).run(newId(), trackId, stage1Id, ts);

  // Seed exam_mock_attempts with errorLogs
  db.prepare(
    `INSERT INTO exam_mock_attempts (
      id, user_id, track_id, stage_id, mode, raw_score, scaled_score, max_score,
      qualified, section_breakdown_json, responses_json, duration_used_sec, created_at
    ) VALUES (?, ?, ?, ?, 'full_stage', 41.5, 41.5, 75, 1, ?, '{}', 6800, ?)`
  ).run(
    newId(),
    LOCAL_GUEST_USER_ID,
    trackId,
    stage1Id,
    JSON.stringify({
      errorLogs: [
        {
          questionId: "q-14",
          sectionId: sec1Id,
          sectionTitle: "Legal & Reading Comprehension",
          promptExcerpt: "Article 19(2) reasonable restriction exception",
          outcome: "wrong",
          cause: "conceptual_gap",
          note: "Confused public order vs law and order threshold",
        },
      ],
    }),
    ts
  );

  // Seed corrective_actions
  db.prepare(
    `INSERT INTO corrective_actions (
      id, track_id, stage_id, syllabus_node_id, source_attempt_id, error_bucket,
      root_cause_note, remediation_plan_json, deadline_date, status, verification_evidence_id, created_at, closed_at
    ) VALUES (?, ?, ?, ?, NULL, 'concept_decay', 'Public order vs law and order boundary missed under Sure-Shot', ?, ?, 'open', NULL, ?, NULL)`
  ).run(
    newId(),
    trackId,
    stage1Id,
    constNodeId,
    JSON.stringify({
      targetChunkHint: "Ram Manohar Lohia distinction",
      drillQuestionCount: 5,
      passAccuracyThreshold: 80,
      steps: ["Revise Art 19(2)", "Run 5-Q verification drill"],
    }),
    targetDate,
    ts
  );

  return { trackId, constNodeId };
}

after(async () => {
  const db = getDb();
  for (const trackId of createdTrackIds) {
    try {
      db.prepare("DELETE FROM goal_tracks WHERE id = ?").run(trackId);
    } catch {
      // ignore cleanup error
    }
  }
  for (const subjectId of createdSubjectIds) {
    try {
      await deleteSubject(subjectId);
    } catch {
      // ignore cleanup error
    }
  }
  for (const profileId of createdProfileIds) {
    try {
      db.prepare("DELETE FROM exam_profiles WHERE id = ?").run(profileId);
    } catch {
      // ignore cleanup error
    }
  }
});

test("all 6 modular coaching skill playbooks load cleanly with valid frontmatter and model tiers", () => {
  const manifests = listCoachingSkillManifests();
  assert.equal(manifests.length, 6);

  const bySlug = new Map(manifests.map((m) => [m.slug, m]));
  for (const slug of COACHING_SKILL_SLUGS) {
    const loaded = loadCoachingSkillManifest(slug);
    assert.equal(loaded.slug, slug);
    assert.ok(loaded.name.length > 0);
    assert.ok(loaded.trigger_boundary.length > 10);
    assert.ok(loaded.bodyMarkdown.length > 50);
    assert.ok(loaded.filePath.endsWith(`${slug}.md`));
    assert.equal(typeof loaded.output_schema, "object");
    assert.ok("headline" in loaded.output_schema);
    assert.ok("recommendations" in loaded.output_schema);
    assert.ok("metricsSnapshot" in loaded.output_schema);
    assert.ok("nextSteps" in loaded.output_schema);

    if (slug === "paper-craft-strategist" || slug === "error-autopsy-mentor") {
      assert.equal(loaded.model_tier, "reasoning");
    } else {
      assert.equal(loaded.model_tier, "fast");
    }
    assert.deepEqual(bySlug.get(slug), loaded);
  }

  assert.throws(
    () => loadCoachingSkillManifest("unknown-skill"),
    (err) => err instanceof CoachingSkillError && err.status === 400
  );
});

test("all 6 coaching skills execute 100% offline deterministically, persist to SQLite, and list latest runs", async () => {
  const { trackId } = await seedRichCoachingTrack();
  const outputsBySlug = {};

  for (const slug of COACHING_SKILL_SLUGS) {
    const res = await runCoachingSkill({
      trackId,
      slug,
      triggerEvent: "unit_test",
      useAi: false,
      contextOverrides:
        slug === "dynamic-pivot-coach"
          ? { fairReviewFactors: { changedCircumstances: true } }
          : undefined,
    });

    assert.ok(res.id);
    assert.equal(res.track_id, trackId);
    assert.equal(res.skill_slug, slug);
    assert.equal(res.trigger_event, "unit_test");
    assert.equal(res.model_used, "deterministic");

    const out = res.output;
    assert.ok(out);
    assert.equal(out.skillSlug, slug);
    assert.equal(out.mode, "deterministic");
    assert.equal(out.modelUsed, "deterministic");
    assert.ok(out.headline.length > 5);
    assert.ok(out.summary.length > 10);
    assert.ok(Array.isArray(out.recommendations) && out.recommendations.length >= 1);
    assert.ok(Array.isArray(out.nextSteps) && out.nextSteps.length >= 1);
    assert.equal(typeof out.metricsSnapshot, "object");
    outputsBySlug[slug] = out;
  }

  // Verify skill-specific telemetry grounding
  assert.ok(outputsBySlug["cutoff-navigator"].recommendations.length >= 2);
  assert.ok(outputsBySlug["cutoff-navigator"].recommendations.length <= 3);
  assert.ok(Number(outputsBySlug["cutoff-navigator"].metricsSnapshot.targetBufferGain) > 0);

  assert.equal(outputsBySlug["dynamic-pivot-coach"].recommendations.length, 3);
  assert.equal(
    outputsBySlug["dynamic-pivot-coach"].metricsSnapshot.recommendedStrategy,
    "re_sequence"
  );

  assert.equal(outputsBySlug["paper-craft-strategist"].metricsSnapshot.sessionsAnalyzed, 1);
  assert.equal(
    outputsBySlug["paper-craft-strategist"].metricsSnapshot.dangerousMisconceptionsCount,
    3
  );
  assert.equal(
    outputsBySlug["paper-craft-strategist"].metricsSnapshot.evDeltaFiftyFifty,
    4.75
  );

  assert.equal(outputsBySlug["growing-syllabus-curator"].metricsSnapshot.totalCaEntries, 1);
  assert.equal(outputsBySlug["growing-syllabus-curator"].metricsSnapshot.issueThreadsCount, 1);

  assert.equal(outputsBySlug["spaced-revision-architect"].metricsSnapshot.fsrsDueCount, 1);
  assert.equal(outputsBySlug["spaced-revision-architect"].metricsSnapshot.fsrsShakyCount, 1);
  assert.ok(
    Number(outputsBySlug["spaced-revision-architect"].metricsSnapshot.recommendedPassNumber) >= 3
  );

  assert.equal(outputsBySlug["error-autopsy-mentor"].metricsSnapshot.openCorrectiveActions, 1);
  assert.equal(
    outputsBySlug["error-autopsy-mentor"].metricsSnapshot.dangerousMisconceptionsCount,
    3
  );
  assert.equal(outputsBySlug["error-autopsy-mentor"].metricsSnapshot.mockErrorLogCount, 1);

  // Verify SQLite persistence
  const dbRows = getDb()
    .prepare("SELECT * FROM coaching_skill_runs WHERE track_id = ?")
    .all(trackId);
  assert.equal(dbRows.length, 6);

  // Run cutoff-navigator again to verify latestBySlug updates deterministically
  const secondRun = await runCoachingSkill({
    trackId,
    slug: "cutoff-navigator",
    triggerEvent: "recheck",
    useAi: false,
  });

  const listed = await listCoachingSkillRuns(trackId);
  assert.equal(listed.manifests.length, 6);
  assert.equal(listed.recentRuns.length, 7);
  assert.equal(Object.keys(listed.latestBySlug).length, 6);
  assert.equal(listed.latestBySlug["cutoff-navigator"]?.id, secondRun.id);
  assert.equal(listed.latestBySlug["cutoff-navigator"]?.trigger_event, "recheck");

  const filtered = await listCoachingSkillRuns(trackId, {
    slug: "error-autopsy-mentor",
    limit: 5,
  });
  assert.equal(filtered.recentRuns.length, 1);
  assert.equal(filtered.recentRuns[0].skill_slug, "error-autopsy-mentor");
  assert.equal(filtered.latestBySlug["error-autopsy-mentor"]?.skill_slug, "error-autopsy-mentor");

  // Unknown track throws 404 CoachingSkillError
  await assert.rejects(
    () => listCoachingSkillRuns("non-existent-track-id"),
    (err) => err instanceof CoachingSkillError && err.status === 404
  );
});
