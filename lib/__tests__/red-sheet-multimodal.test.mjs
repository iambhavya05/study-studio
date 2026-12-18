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

const { hydrateCatalogSyllabusToTrack } = await import(
  "../exam/syllabus-graph.ts"
);

const {
  buildRedSheetAnkiCsv,
  compileTrackRedSheet,
  listTrackRedSheets,
} = await import("../exam/red-sheet-compiler.ts");

const { generateWeakNodeAudioRevision } = await import(
  "../exam/audio-revision.ts"
);

const {
  buildTrackVoiceDefensePrompt,
  evaluateTrackVoiceDefense,
} = await import("../exam/voice-defense-bridge.ts");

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
    ) VALUES (?, ?, 'exam', ?, 'Test multimodal mastery track', NULL, 120, '{}', 'active', ?, ?)`
  ).run(
    trackId,
    LOCAL_GUEST_USER_ID,
    options.title ?? "Phase 6.7 Multimodal Track",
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

function parseRfc4180Csv(csvText) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      assert.equal(field.length, 0, "Unexpected quote mid-field in CSV");
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (csvText[i + 1] === "\n") {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  assert.equal(inQuotes, false, "Unclosed quote at end of CSV");
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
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

test("compileTrackRedSheet prioritizes VIBGYOR highlights, corrective traps, CA entries, and persists idempotently", async () => {
  const { db, client, trackId, stageIds } = await createTestTrack({
    title: "NLSAT Legal & CA Track",
    stages: [{ title: "Part A + Part B", stage_kind: "hybrid" }],
  });

  const subj = await createSubject({
    title: "Contract & Constitutional Law",
    objective: "Master core rules and exceptions",
    domain_category: "legal",
    user_id: LOCAL_GUEST_USER_ID,
  });
  createdSubjectIds.push(subj.id);

  db.prepare(
    `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
     VALUES (?, ?, ?, 'core', 1.0, 0)`
  ).run(newId(), trackId, subj.id);

  const { chunks } = await createSourceWithChunks({
    subject_id: subj.id,
    title: "Indian Contract Act Digest.pdf",
    source_type: "pdf",
    original_ref: "contract-digest.pdf",
    raw_text: "Section 10 and Section 25 considerations and exceptions...",
    chunks: [
      {
        chapter_title: "Consideration",
        topic_title: "Section 25 Exceptions",
        order_index: 0,
        content_markdown:
          'Section 25 says an agreement without consideration is void, unless made out of "natural love and affection" in writing and registered.',
      },
    ],
  });
  const chunkId = chunks[0].id;

  const hydrated = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    stageIdByKey: { main: stageIds[0] },
    customNodes: [
      {
        node_key: "sec25",
        parent_key: null,
        title: "Consideration & Section 25",
        description: "Void agreements without consideration and 3 statutory exceptions",
        node_kind: "knowledge_topic",
        weight: 45,
        estimated_minutes: 60,
        order_index: 1,
        stage_targets: [
          { stage_key: "main", required_modality: "mcq_single", target_bloom_level: "apply" },
        ],
      },
    ],
  });
  const nodeId = hydrated.nodeIdByKey.sec25;
  const ts = nowIso();

  db.prepare(
    `UPDATE syllabus_nodes SET subject_id = ? WHERE id = ?`
  ).run(subj.id, nodeId);

  db.prepare(
    `INSERT INTO syllabus_node_links (
      id, syllabus_node_id, link_type, target_id, provenance_layer,
      relevance_score, dedup_hash, conflict_flag, created_at
    ) VALUES (?, ?, 'chunk', ?, 'verbatim', 0.96, 'rs-hash-1', 0, ?)`
  ).run(newId(), nodeId, chunkId, ts);

  // Insert VIBGYOR highlights intentionally out of priority order
  const insertHl = db.prepare(
    `INSERT INTO highlights (
      id, subject_id, chunk_id, color, exact_text, prefix_context, suffix_context,
      start_offset, end_offset, note, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`
  );

  const hlVioletId = newId();
  const hlBlueId = newId();
  const hlOrangeId = newId();
  const hlRedId = newId();

  insertHl.run(
    hlVioletId,
    subj.id,
    chunkId,
    "violet",
    "Compare Section 25(1) love & affection with Section 25(3) time-barred debt.",
    0,
    72,
    "Cross-link nuance",
    ts,
    ts
  );
  insertHl.run(
    hlBlueId,
    subj.id,
    chunkId,
    "blue",
    "Rajlukhy Dabee v. Bhootnath Mookerjee: mere domestic quarrel fails natural love exception.",
    73,
    160,
    "Landmark case precedent",
    ts,
    ts
  );
  insertHl.run(
    hlOrangeId,
    subj.id,
    chunkId,
    "orange",
    'Section 25 General Rule: An agreement made without consideration is "void", subject to Section 25(1)-(3).',
    161,
    263,
    "Core statutory rule",
    ts,
    ts
  );
  insertHl.run(
    hlRedId,
    subj.id,
    chunkId,
    "red",
    'Trap Exception: Written and registered agreement based on "natural love and affection" between near relations is valid WITHOUT consideration.',
    264,
    402,
    "Do not confuse with past voluntary service",
    ts,
    ts
  );

  // Insert open & recently closed corrective actions
  const actionOpenId = newId();
  const actionClosedId = newId();
  const insertAction = db.prepare(
    `INSERT INTO corrective_actions (
      id, track_id, stage_id, syllabus_node_id, source_attempt_id, error_bucket,
      root_cause_note, remediation_plan_json, deadline_date, status,
      verification_evidence_id, created_at, closed_at
    ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?)`
  );
  insertAction.run(
    actionOpenId,
    trackId,
    stageIds[0],
    nodeId,
    "silly_misread",
    "Missed that Section 25(1) requires registration in addition to near-relation writing.",
    JSON.stringify({ steps: ["Check registration requirement in Section 25(1)"] }),
    "open",
    null,
    ts,
    null
  );
  insertAction.run(
    actionClosedId,
    trackId,
    stageIds[0],
    nodeId,
    "concept_decay",
    "Confused past voluntary service under Section 25(2) with stranger gift.",
    JSON.stringify({ steps: ["Review Section 25(2) illustration"] }),
    "verified_closed",
    "drill-1",
    ts,
    ts
  );

  // Insert Current Affairs source + entry
  const caSourceId = newId();
  db.prepare(
    `INSERT INTO ca_sources (
      id, user_id, subject_id, material_id, publication_name, language,
      coverage_type, edition_date, source_format, entry_count, created_at
    ) VALUES (?, ?, ?, NULL, 'LiveLaw Monthly', 'en', 'monthly', '2026-11-15', 'text', 1, ?)`
  ).run(caSourceId, LOCAL_GUEST_USER_ID, subj.id, ts);

  const caEntryId = newId();
  db.prepare(
    `INSERT INTO ca_entries (
      id, user_id, subject_id, ca_source_id, chunk_id, issue_thread_id,
      event_date, publication_name, headline, theme, summary_markdown,
      key_facts_json, relevance, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, '2026-11-15', 'LiveLaw Monthly',
      'SC Clarifies Digital Stamping & Registration for Family Agreements',
      'Contract Law', 'Digital registration still requires explicit statutory compliance.',
      '["E-registration must satisfy Section 25(1) formalities"]', 'high', 'unread', ?, ?)`
  ).run(caEntryId, LOCAL_GUEST_USER_ID, subj.id, caSourceId, chunkId, ts, ts);

  const sheet = await compileTrackRedSheet({
    trackId,
    syllabusNodeId: nodeId,
    audioLanguage: "hinglish",
    useAi: false,
  });

  assert.ok(sheet.id);
  assert.equal(sheet.track_id, trackId);
  assert.equal(sheet.syllabus_node_id, nodeId);
  assert.ok(sheet.markdown_content.includes("## Definitions & Core Rules"));
  assert.ok(sheet.markdown_content.includes("## Exceptions & Traps"));
  assert.ok(sheet.markdown_content.includes("## VIBGYOR High-Yield Highlights"));
  assert.ok(sheet.markdown_content.includes("## Active Corrective Traps"));
  assert.ok(sheet.markdown_content.includes("## Current Affairs & Case Links"));
  assert.ok(sheet.markdown_content.includes("Section 25(1) requires registration"));
  assert.ok(
    sheet.markdown_content.includes(
      "SC Clarifies Digital Stamping & Registration for Family Agreements"
    )
  );

  // Check VIBGYOR priority ordering inside the High-Yield Highlights section
  const hlSectionIdx = sheet.markdown_content.indexOf("## VIBGYOR High-Yield Highlights");
  const hlSlice = sheet.markdown_content.slice(hlSectionIdx);
  const redPos = hlSlice.indexOf("[RED ·");
  const orangePos = hlSlice.indexOf("[ORANGE ·");
  const bluePos = hlSlice.indexOf("[BLUE ·");
  const violetPos = hlSlice.indexOf("[VIOLET ·");
  assert.ok(redPos >= 0 && orangePos > redPos && bluePos > orangePos && violetPos > bluePos);

  assert.ok(sheet.source_highlight_ids.includes(hlRedId));
  assert.ok(sheet.source_action_ids.includes(actionOpenId));
  assert.ok(sheet.anki_csv && sheet.anki_csv.startsWith("Front,Back,Tags\r\n"));

  // Re-compiling same node updates cleanly without duplicating
  const sheet2 = await compileTrackRedSheet({
    trackId,
    syllabusNodeId: nodeId,
    audioLanguage: "english",
    useAi: false,
  });
  assert.equal(sheet2.id, sheet.id);

  const list = await listTrackRedSheets(trackId);
  assert.equal(list.length, 1);
  assert.equal(list[0].audio_language, "english");
});

test("buildRedSheetAnkiCsv outputs strict RFC 4180 CSV with doubled-quote escaping", () => {
  const csv = buildRedSheetAnkiCsv(
    {
      title: 'Contract "Core", Rules',
      node_title: "Section 10 & 25",
      markdown_content: [
        '# Rapid Revision Red Sheet — Contract "Core", Rules',
        "",
        "## Definitions & Core Rules",
        '- **Section 10 "Free Consent"**: Consent obtained without coercion, undue influence, fraud, or misrepresentation.',
        "",
        "## Exceptions & Traps",
        '- **[RED · Exception / Trap]** "Agreement without consideration, unless registered" — _Note: Check "near relation" rule_ (Section 25)',
      ].join("\n"),
    },
    [
      {
        front: 'Explain "Section 2(d)", quickly',
        back: 'Consideration means "something in return", at the desire of the promisor.',
        tags: "contract_act custom_extra",
      },
    ]
  );

  assert.ok(csv.startsWith("Front,Back,Tags\r\n"));
  assert.ok(csv.includes('""'), "CSV must contain doubled-quote escaping");

  const parsed = parseRfc4180Csv(csv);
  assert.deepEqual(parsed[0], ["Front", "Back", "Tags"]);
  assert.ok(parsed.length >= 4, "Should extract markdown cards plus extra item");
  for (const row of parsed) {
    assert.equal(row.length, 3, "Every RFC 4180 row must have exactly 3 fields");
  }

  const extraRow = parsed.find((r) => r[0] === 'Explain "Section 2(d)", quickly');
  assert.ok(extraRow);
  assert.equal(
    extraRow[1],
    'Consideration means "something in return", at the desire of the promisor.'
  );
  assert.equal(extraRow[2], "contract_act custom_extra");
});

test("generateWeakNodeAudioRevision targets M<=2 leaf nodes by weight across English, Hindi, and Hinglish and persists on red_sheets", async () => {
  const { db, client, trackId, stageIds } = await createTestTrack({
    title: "UPSC Polity & Economy",
    stages: [{ title: "Prelims", stage_kind: "objective" }],
  });

  const hydrated = await hydrateCatalogSyllabusToTrack(client, {
    trackId,
    stageIdByKey: { prelims: stageIds[0] },
    customNodes: [
      {
        node_key: "parent",
        parent_key: null,
        title: "Polity Root",
        node_kind: "knowledge_topic",
        weight: 100,
        estimated_minutes: 180,
        order_index: 1,
      },
      {
        node_key: "strong-leaf",
        parent_key: "parent",
        title: "Parliamentary Committees",
        description: "PAC, Estimates Committee, Public Undertakings",
        node_kind: "knowledge_topic",
        weight: 90,
        estimated_minutes: 45,
        order_index: 2,
      },
      {
        node_key: "weak-top",
        parent_key: "parent",
        title: "Fundamental Rights Writs",
        description: "Habeas Corpus, Mandamus, Prohibition, Certiorari, Quo Warranto",
        node_kind: "knowledge_topic",
        weight: 80,
        estimated_minutes: 60,
        order_index: 3,
      },
      {
        node_key: "weak-mid",
        parent_key: "parent",
        title: "Money Bill vs Financial Bill",
        description: "Article 110 Speaker certification vs Article 117",
        node_kind: "knowledge_topic",
        weight: 50,
        estimated_minutes: 45,
        order_index: 4,
      },
      {
        node_key: "weak-low",
        parent_key: "parent",
        title: "Anti-Defection Tenth Schedule",
        description: "Voluntary giving up of membership and whip rules",
        node_kind: "knowledge_topic",
        weight: 30,
        estimated_minutes: 30,
        order_index: 5,
      },
    ],
  });

  db.prepare(`UPDATE syllabus_nodes SET maturity_level = 4 WHERE id = ?`).run(
    hydrated.nodeIdByKey["strong-leaf"]
  );
  db.prepare(`UPDATE syllabus_nodes SET maturity_level = 0 WHERE id = ?`).run(
    hydrated.nodeIdByKey["weak-top"]
  );
  db.prepare(`UPDATE syllabus_nodes SET maturity_level = 1 WHERE id = ?`).run(
    hydrated.nodeIdByKey["weak-mid"]
  );
  db.prepare(`UPDATE syllabus_nodes SET maturity_level = 2 WHERE id = ?`).run(
    hydrated.nodeIdByKey["weak-low"]
  );

  const sheet = await compileTrackRedSheet({
    trackId,
    useAi: false,
  });

  const en = await generateWeakNodeAudioRevision({
    trackId,
    redSheetId: sheet.id,
    language: "english",
    maxMinutes: 4,
    useAi: false,
  });

  assert.equal(en.language, "english");
  assert.equal(en.mode, "deterministic");
  assert.deepEqual(en.focusNodeIds, [
    hydrated.nodeIdByKey["weak-top"],
    hydrated.nodeIdByKey["weak-mid"],
    hydrated.nodeIdByKey["weak-low"],
  ]);
  assert.ok(!en.focusNodeIds.includes(hydrated.nodeIdByKey["strong-leaf"]));
  assert.ok(!en.focusNodeIds.includes(hydrated.nodeIdByKey["parent"]));
  assert.ok(en.scriptText.includes("Fundamental Rights Writs"));
  assert.ok(en.estimatedDurationMinutes >= 1 && en.estimatedDurationMinutes <= 5);

  const hi = await generateWeakNodeAudioRevision({
    trackId,
    redSheetId: sheet.id,
    language: "hindi",
    maxMinutes: 4,
    useAi: false,
  });

  assert.equal(hi.language, "hindi");
  assert.match(hi.scriptText, /[\u0900-\u097F]/);
  assert.ok(hi.scriptText.includes("Fundamental Rights Writs"));

  const hinglish = await generateWeakNodeAudioRevision({
    trackId,
    redSheetId: sheet.id,
    language: "hinglish",
    maxMinutes: 4,
    useAi: false,
  });

  assert.equal(hinglish.language, "hinglish");
  assert.ok(hinglish.scriptText.includes("Chaliye shuru karte hain"));

  // Verify persistence on red_sheets row
  const persisted = db
    .prepare(
      `SELECT audio_summary_script, audio_language FROM red_sheets WHERE id = ?`
    )
    .get(sheet.id);
  assert.equal(persisted.audio_language, "hinglish");
  assert.equal(persisted.audio_summary_script, hinglish.scriptText);
});

test("buildTrackVoiceDefensePrompt & evaluateTrackVoiceDefense promote stage maturity and close corrective actions on pass only", async () => {
  const { db, client, trackId, stageIds } = await createTestTrack({
    title: "NLSAT Constitutional Defense",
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
        node_key: "art21",
        parent_key: null,
        title: "Article 21 Due Process & Proportionality",
        description:
          "Procedure established by law post Maneka Gandhi must be fair, just, and reasonable, tested by proportionality.",
        node_kind: "knowledge_topic",
        weight: 50,
        estimated_minutes: 60,
        order_index: 1,
        stage_targets: [
          { stage_key: "s1", required_modality: "mcq_single", target_bloom_level: "apply" },
          { stage_key: "s2", required_modality: "written_short", target_bloom_level: "evaluate" },
        ],
      },
    ],
  });
  const nodeId = hydrated.nodeIdByKey.art21;
  const ts = nowIso();

  const prompt = buildTrackVoiceDefensePrompt({
    trackTitle: "NLSAT Constitutional Defense",
    syllabusNodeTitle: "Article 21 Due Process & Proportionality",
    syllabusNodeDescription:
      "Fair, just, reasonable procedure and four-prong proportionality test.",
    stageTitle: "Stage 2 Written",
    referenceHighlights: ["Maneka Gandhi v. Union of India linked Articles 14, 19, and 21."],
    correctiveNotes: ["Do not revert to Gopalan narrow literalism."],
  });
  assert.ok(prompt.includes("0:00"));
  assert.ok(prompt.includes("0:50"));
  assert.ok(prompt.includes("1:30"));
  assert.ok(prompt.includes("2:00"));
  assert.ok(prompt.includes("Maneka Gandhi"));
  assert.ok(prompt.includes("Gopalan narrow literalism"));

  // Seed corrective actions in awaiting_verification & open states for Stage 2
  const actionAwaitingId = newId();
  const actionOpenId = newId();
  const insertAction = db.prepare(
    `INSERT INTO corrective_actions (
      id, track_id, stage_id, syllabus_node_id, source_attempt_id, error_bucket,
      root_cause_note, remediation_plan_json, deadline_date, status,
      verification_evidence_id, created_at, closed_at
    ) VALUES (?, ?, ?, ?, NULL, 'concept_decay', ?, '{}', NULL, ?, NULL, ?, NULL)`
  );
  insertAction.run(
    actionAwaitingId,
    trackId,
    stageIds[1],
    nodeId,
    "Forgot proportionality prongs under time pressure",
    "awaiting_verification",
    ts
  );
  insertAction.run(
    actionOpenId,
    trackId,
    null,
    nodeId,
    "Conflated Gopalan procedure with Maneka Gandhi",
    "open",
    ts
  );

  // 1) Failing oral defense must NOT promote maturity or close corrective actions
  const failResult = await evaluateTrackVoiceDefense({
    trackId,
    stageId: stageIds[1],
    syllabusNodeId: nodeId,
    nodeTitle: "Article 21 Due Process & Proportionality",
    turns: [
      { speaker: "ai", transcript_text: "Explain Article 21 from memory." },
      {
        speaker: "user",
        transcript_text: "Um, maybe it is about life and liberty, I am not sure.",
      },
      {
        speaker: "ai",
        transcript_text: "What if Parliament passes a technically valid statute that is arbitrary?",
      },
      {
        speaker: "user",
        transcript_text: "I forgot the rule, maybe it is valid.",
      },
    ],
    useAi: false,
  });

  assert.equal(failResult.passed, false);
  assert.ok(failResult.overallScore < 70);
  assert.equal(failResult.closedCorrectiveActionIds?.length ?? 0, 0);

  const stage2Before = db
    .prepare(
      `SELECT stage_maturity_level FROM stage_node_targets WHERE stage_id = ? AND syllabus_node_id = ?`
    )
    .get(stageIds[1], nodeId);
  assert.equal(stage2Before.stage_maturity_level, 0);

  // 2) Passing oral defense for Stage 2 must promote Stage 2 (leaving Stage 1 untouched!) & close matching corrective actions
  const passResult = await evaluateTrackVoiceDefense({
    trackId,
    stageId: stageIds[1],
    syllabusNodeId: nodeId,
    nodeTitle: "Article 21 Due Process & Proportionality",
    referenceSummary:
      "Article 21 requires fair, just, and reasonable procedure post Maneka Gandhi, interconnecting Articles 14, 19, and 21, and any restriction must satisfy the four-prong proportionality test of legitimate aim, suitability, necessity, and balancing.",
    turns: [
      {
        speaker: "ai",
        transcript_text:
          "Explain Article 21 Due Process and Proportionality from memory without notes.",
      },
      {
        speaker: "user",
        transcript_text:
          "Under Article 21, no person can be deprived of life or personal liberty except according to procedure established by law. However, after Maneka Gandhi v. Union of India, that procedure cannot be arbitrary or oppressive—it must be fair, just, and reasonable, reading Articles 14, 19, and 21 together. For example, impounding a passport without hearing fails natural justice and fails the four-prong proportionality test.",
      },
      {
        speaker: "ai",
        transcript_text:
          "Counterargument: Suppose a statute follows every legislative procedure in Parliament—why shouldn't formal statutory compliance alone satisfy Article 21 like in Gopalan?",
      },
      {
        speaker: "user",
        transcript_text:
          "Although Gopalan treated Articles 19 and 21 as watertight compartments, Maneka Gandhi overruled that narrow approach. Therefore formal legislative enactment is never enough unless the law also satisfies substantive due process and proportionality: legitimate aim, suitability, least restrictive necessity, and strict balancing. Even if technically enacted, an arbitrary restriction fails Article 21.",
      },
    ],
    useAi: false,
  });

  assert.equal(passResult.passed, true);
  assert.equal(passResult.counterargumentHandled, true);
  assert.ok(passResult.overallScore >= 85, `Expected >=85, got ${passResult.overallScore}`);
  assert.equal(passResult.recommendedMaturity, 4);
  assert.ok(passResult.verificationEvidenceId);
  assert.deepEqual(
    new Set(passResult.closedCorrectiveActionIds),
    new Set([actionAwaitingId, actionOpenId])
  );

  // Verify stage-isolated promotion in SQLite
  const stage2Target = db
    .prepare(
      `SELECT stage_maturity_level, stage_verified_percent, last_verified_at
       FROM stage_node_targets WHERE stage_id = ? AND syllabus_node_id = ?`
    )
    .get(stageIds[1], nodeId);
  const stage1Target = db
    .prepare(
      `SELECT stage_maturity_level, last_verified_at
       FROM stage_node_targets WHERE stage_id = ? AND syllabus_node_id = ?`
    )
    .get(stageIds[0], nodeId);

  assert.equal(stage2Target.stage_maturity_level, 4);
  assert.ok(stage2Target.stage_verified_percent >= 85);
  assert.ok(stage2Target.last_verified_at);
  assert.equal(stage1Target.stage_maturity_level, 0);
  assert.equal(stage1Target.last_verified_at, null);

  // Verify corrective actions closed with verification_evidence_id & closed_at
  const closedRows = db
    .prepare(
      `SELECT id, status, verification_evidence_id, closed_at
       FROM corrective_actions WHERE id IN (?, ?)`
    )
    .all(actionAwaitingId, actionOpenId);
  assert.equal(closedRows.length, 2);
  for (const row of closedRows) {
    assert.equal(row.status, "verified_closed");
    assert.equal(row.verification_evidence_id, passResult.verificationEvidenceId);
    assert.ok(row.closed_at);
  }
});
