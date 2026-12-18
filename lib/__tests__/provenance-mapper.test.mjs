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
  LOCAL_GUEST_USER_ID,
  createSourceWithChunks,
  createSubject,
  deleteSubject,
  getDb,
  newId,
  nowIso,
  updateChunk,
} = await import("../db.ts");

const {
  assembleProvenanceBlocksForSyllabusNode,
  cleanTextDeterministically,
  computeContentDedupHash,
  computeJaccardShingleSimilarity,
  ensureChunkThreeLayerProvenance,
  getChunkRawCleanedDiff,
  shouldAttemptAiCleanup,
} = await import("../exam/provenance.ts");

const {
  detectSourceContradictionDeterministic,
  listTrackSourceConflicts,
  mapTrackSourcesToSyllabus,
  resolveSyllabusSourceConflict,
} = await import("../agents/syllabus-mapper.ts");

const createdSubjectIds = [];
const createdTrackIds = [];

after(async () => {
  const db = getDb();
  for (const trackId of createdTrackIds) {
    try {
      db.prepare("DELETE FROM goal_tracks WHERE id = ?").run(trackId);
    } catch {
      // Best-effort cleanup
    }
  }
  for (const subjectId of createdSubjectIds) {
    try {
      await deleteSubject(subjectId);
    } catch {
      // Best-effort cleanup
    }
  }
});

function createTestTrackAndNodes(subjectId, caSubjectId) {
  const db = getDb();
  const trackId = newId();
  const ts = nowIso();

  db.prepare(
    `INSERT INTO goal_tracks (
      id, user_id, track_type, title, objective_statement, target_date,
      daily_minutes, config_json, status, created_at, updated_at
    ) VALUES (?, ?, 'exam', '__test_provenance_track__', 'Test track', '2027-04-25', 90, '{}', 'active', ?, ?)`
  ).run(trackId, LOCAL_GUEST_USER_ID, ts, ts);
  createdTrackIds.push(trackId);

  db.prepare(
    `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
     VALUES (?, ?, ?, 'Core Law', 1.0, 0)`
  ).run(newId(), trackId, subjectId);

  if (caSubjectId) {
    db.prepare(
      `INSERT INTO track_subjects (id, track_id, subject_id, role_label, weight, order_index)
       VALUES (?, ?, ?, 'Current Affairs', 1.0, 1)`
    ).run(newId(), trackId, caSubjectId);
  }

  const rootLawId = newId();
  const criminalLeafId = newId();
  const constitutionalLeafId = newId();
  const economyCaLeafId = newId();

  const insertNode = db.prepare(
    `INSERT INTO syllabus_nodes (
      id, track_id, subject_id, parent_id, title, description, node_kind,
      weight, estimated_minutes, order_index, source_count, maturity_level,
      study_percent, drill_reps, accuracy_percent, avg_sec_per_q, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 60, ?, 0, 0, 0, 0, 0, 0, ?)`
  );

  insertNode.run(
    rootLawId,
    trackId,
    subjectId,
    null,
    "Legal Studies Core",
    "Substantive criminal and constitutional law modules",
    "knowledge_topic",
    1.0,
    0,
    ts
  );
  insertNode.run(
    criminalLeafId,
    trackId,
    subjectId,
    rootLawId,
    "Criminal Law & Penal Offences",
    "Murder punishment, culpable homicide, theft, cheating under IPC and BNS",
    "knowledge_topic",
    2.0,
    1,
    ts
  );
  insertNode.run(
    constitutionalLeafId,
    trackId,
    subjectId,
    rootLawId,
    "Constitutional Law & Fundamental Rights",
    "Article 21 right to life, personal liberty, writs, judicial review",
    "knowledge_topic",
    2.0,
    2,
    ts
  );
  insertNode.run(
    economyCaLeafId,
    trackId,
    caSubjectId || subjectId,
    null,
    "Current Affairs: RBI Monetary Policy & Economy",
    "Repo rate decisions, inflation CPI trends, banking regulations",
    "knowledge_topic",
    1.5,
    3,
    ts
  );

  return {
    trackId,
    rootLawId,
    criminalLeafId,
    constitutionalLeafId,
    economyCaLeafId,
  };
}

test("computeContentDedupHash & computeJaccardShingleSimilarity fold formatting and detect near-duplicates", () => {
  const rawA =
    "## Article 21\n\nNo person shall be deprived of his life or personal liberty except according to procedure established by law.";
  const rawB =
    "article 21: no person shall be deprived of his life   or personal liberty except according to procedure established by law!";
  const altered =
    "## Article 19\n\nAll citizens shall have the right to freedom of speech and expression across the territory of India.";

  assert.equal(computeContentDedupHash(rawA), computeContentDedupHash(rawB));
  assert.notEqual(
    computeContentDedupHash(rawA),
    computeContentDedupHash(altered)
  );

  const nearDuplicate =
    "Article 21: No person shall be deprived of his life or personal liberty except according to procedure established by law in India.";
  assert.notEqual(
    computeContentDedupHash(rawA),
    computeContentDedupHash(nearDuplicate)
  );
  const sim = computeJaccardShingleSimilarity(rawA, nearDuplicate);
  assert.ok(
    sim >= 0.85,
    `Expected 4-word shingle similarity >= 0.85, got ${sim}`
  );
  assert.ok(computeJaccardShingleSimilarity(rawA, altered) < 0.3);

  const dateConflict = detectSourceContradictionDeterministic(
    "The Constitutional Amendment Act came into force on 2024-07-01 across India.",
    "The Constitutional Amendment Act came into force on 2025-01-15 across India."
  );
  assert.equal(dateConflict.contradicts, true);

  const statusConflict = detectSourceContradictionDeterministic(
    "Section 124A IPC sedition provision has been repealed and is no longer applicable.",
    "Section 124A IPC sedition provision remains valid and in force across India."
  );
  assert.equal(statusConflict.contradicts, true);
});

test("OCR regex ignores clean double-newline markdown and preserves immutable Layer 1 raw_text", async () => {
  const cleanMarkdown =
    "## Constitutional Safeguards\n\nArticle 21 guarantees the fundamental right to life and personal liberty.\n\nManeka Gandhi expanded due process.";
  assert.equal(
    shouldAttemptAiCleanup(cleanMarkdown),
    false,
    "Normal \\n\\n markdown must NOT trigger bogus AI OCR calls"
  );

  const messyOcr =
    "Article   21  guarantees  life   and con-\nstitutional liberty  .\n-- 4 of 20 --";
  assert.equal(shouldAttemptAiCleanup(messyOcr), true);

  const cleaned = cleanTextDeterministically(messyOcr);
  assert.ok(cleaned.includes("Article 21 guarantees life and constitutional liberty."));
  assert.equal(cleaned.includes("-- 4 of 20 --"), false);

  const subject = await createSubject({
    title: "__test_provenance_immutability__",
    objective: "Verify Layer 1 immutability",
    domain_category: "legal",
  });
  createdSubjectIds.push(subject.id);

  const { chunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Constitutional PDF",
    source_type: "pdf",
    original_ref: "constitution.pdf",
    raw_text: messyOcr,
    chunks: [
      {
        chapter_title: "Part III",
        topic_title: "Article 21 Liberty",
        content_markdown: messyOcr,
      },
    ],
  });
  const chunk = chunks[0];

  // First provenance run backfills NULL raw_text and produces Layer 2 cleaned_text
  const res1 = await ensureChunkThreeLayerProvenance({
    chunkIds: [chunk.id],
    useAi: false,
  });
  assert.equal(res1.rawBackfilledCount, 1);
  assert.equal(res1.cleanedCount, 1);

  // Edit content_markdown afterward and force reclean -> Layer 1 raw_text MUST remain immutable!
  await updateChunk(chunk.id, {
    content_markdown: "User edited markdown without touching Layer 1 raw_text.",
    status: "verified",
  });

  const res2 = await ensureChunkThreeLayerProvenance({
    chunkIds: [chunk.id],
    useAi: false,
    forceReclean: true,
  });
  assert.equal(res2.rawBackfilledCount, 0);
  assert.equal(res2.chunks[0].provenance_type, "pdf_page");
  assert.equal(res2.chunks[0].source_page_ref, "p.4");
  assert.equal(res2.chunks[0].is_verified, true);

  const diff = await getChunkRawCleanedDiff(chunk.id);
  assert.equal(diff.rawText, messyOcr);
  assert.ok(diff.cleanedText.includes("constitutional liberty."));
  assert.equal(diff.hasDiff, true);
  assert.ok(diff.changedLines.length >= 1);
});

test("mapTrackSourcesToSyllabus maps offline, deduplicates re-uploads, updates source_count, and assembles Layer 3 blocks", async () => {
  const db = getDb();
  const subject = await createSubject({
    title: "__test_mapper_law__",
    objective: "Test deterministic syllabus mapping",
    domain_category: "legal",
  });
  const caSubject = await createSubject({
    title: "__test_mapper_ca__",
    objective: "Test CA mapping",
    domain_category: "legal",
    subject_mode: "current_affairs",
  });
  createdSubjectIds.push(subject.id, caSubject.id);

  const {
    trackId,
    rootLawId,
    criminalLeafId,
    constitutionalLeafId,
    economyCaLeafId,
  } = createTestTrackAndNodes(subject.id, caSubject.id);

  const { source: pdfSrc, chunks: pdfChunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Constitutional Handbook",
    source_type: "pdf",
    original_ref: "handbook.pdf",
    raw_text: "Article 21 right to life",
    chunks: [
      {
        chapter_title: "Fundamental Rights",
        topic_title: "Article 21 Personal Liberty",
        content_markdown:
          "Article 21 of the Constitution guarantees the right to life and personal liberty subject to fair, just, and reasonable procedure established by law.",
      },
    ],
  });

  const { chunks: ytChunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Criminal Law Lecture",
    source_type: "youtube",
    original_ref: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    raw_text: "Murder punishment lecture",
    chunks: [
      {
        chapter_title: "Lecture 4",
        topic_title: "Criminal Law Murder Offences",
        content_markdown:
          "Criminal Law covers murder punishment and culpable homicide principles under IPC Section 302 with death or life imprisonment.",
        media_start_sec: 125,
        media_end_sec: 310,
      },
    ],
  });

  // Insert a diagram media asset attached to the PDF chunk
  const ts = nowIso();
  db.prepare(
    `INSERT INTO media_assets (
      id, subject_id, material_id, chunk_id, origin_type, page_number,
      caption, alt_text, file_path, mime_type, created_at
    ) VALUES (?, ?, ?, ?, 'pdf_xobject', 12, 'Article 21 Scope Diagram', 'Diagram', ?, 'image/png', ?)`
  ).run(
    newId(),
    subject.id,
    pdfSrc.id,
    pdfChunks[0].id,
    `${subject.id}/art21-diagram.png`,
    ts
  );

  // Insert a CA entry for RBI Monetary Policy
  const caSourceId = newId();
  const caEntryId = newId();
  db.prepare(
    `INSERT INTO ca_sources (
      id, user_id, subject_id, publication_name, language, coverage_type,
      edition_date, source_format, entry_count, created_at
    ) VALUES (?, ?, ?, 'The Hindu', 'en', 'daily', '2026-04-06', 'text', 1, ?)`
  ).run(caSourceId, LOCAL_GUEST_USER_ID, caSubject.id, ts);

  db.prepare(
    `INSERT INTO ca_entries (
      id, user_id, subject_id, ca_source_id, chunk_id, event_date,
      publication_name, headline, theme, summary_markdown, key_facts_json,
      relevance, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, NULL, '2026-04-06', 'The Hindu', 'RBI Keeps Repo Rate at 6.5%', 'Economy', ?, ?, 'high', 'unread', ?, ?)`
  ).run(
    caEntryId,
    LOCAL_GUEST_USER_ID,
    caSubject.id,
    caSourceId,
    "The RBI Monetary Policy Committee kept the repo rate unchanged at 6.5% to anchor CPI inflation.",
    JSON.stringify(["Repo rate held at 6.5%", "CPI inflation target 4%"]),
    ts,
    ts
  );

  const firstRun = await mapTrackSourcesToSyllabus({
    trackId,
    useAi: false,
  });

  assert.equal(firstRun.mappedLinks, 3);
  assert.equal(firstRun.flaggedConflicts, 0);
  assert.ok(
    firstRun.links.some(
      (l) =>
        l.syllabus_node_id === constitutionalLeafId &&
        l.link_type === "chunk" &&
        l.target_id === pdfChunks[0].id
    )
  );
  assert.ok(
    firstRun.links.some(
      (l) =>
        l.syllabus_node_id === criminalLeafId &&
        l.link_type === "video_segment" &&
        l.target_id === ytChunks[0].id
    )
  );
  assert.ok(
    firstRun.links.some(
      (l) =>
        l.syllabus_node_id === economyCaLeafId &&
        l.link_type === "ca_entry" &&
        l.target_id === caEntryId
    )
  );

  // Verify source_count updated while maturity_level stayed truthfully at 0
  const nodeRows = db
    .prepare(
      "SELECT id, source_count, maturity_level FROM syllabus_nodes WHERE track_id = ?"
    )
    .all(trackId);
  const byId = new Map(nodeRows.map((r) => [r.id, r]));
  assert.equal(byId.get(constitutionalLeafId).source_count, 1);
  assert.equal(byId.get(criminalLeafId).source_count, 1);
  assert.equal(byId.get(economyCaLeafId).source_count, 1);
  assert.equal(byId.get(rootLawId).source_count, 0);
  assert.equal(byId.get(constitutionalLeafId).maturity_level, 0);

  // Verify Layer 3 ProvenanceBlock assembly including media_assets diagram path
  const constBlocks = await assembleProvenanceBlocksForSyllabusNode(constitutionalLeafId);
  assert.equal(constBlocks.length, 1);
  assert.equal(constBlocks[0].source_page_ref, "p.12");
  assert.deepEqual(constBlocks[0].diagram_paths, [`${subject.id}/art21-diagram.png`]);
  assert.ok(constBlocks[0].dedup_hash);

  // Re-upload identical & near-identical Article 21 chunks -> skipped via dedup_hash & shingle >= 0.85
  const { chunks: dupChunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Reuploaded Notes",
    source_type: "manual",
    original_ref: "reupload.txt",
    raw_text: "Duplicate Article 21 notes",
    chunks: [
      {
        chapter_title: "Fundamental Rights",
        topic_title: "Article 21 Personal Liberty",
        content_markdown:
          "Article 21 of the Constitution guarantees the right to life and personal liberty subject to fair, just, and reasonable procedure established by law!",
      },
      {
        chapter_title: "Fundamental Rights",
        topic_title: "Article 21 Personal Liberty",
        content_markdown:
          "Article 21 of the Constitution guarantees the right to life and personal liberty subject to fair, just, and reasonable procedure established by law in India.",
      },
    ],
  });

  const secondRun = await mapTrackSourcesToSyllabus({
    trackId,
    chunkIds: dupChunks.map((c) => c.id),
    useAi: false,
  });
  assert.equal(secondRun.mappedLinks, 0);
  assert.equal(secondRun.skippedDuplicates, 2);

  const countAfterDup = db
    .prepare("SELECT source_count FROM syllabus_nodes WHERE id = ?")
    .get(constitutionalLeafId);
  assert.equal(countAfterDup.source_count, 1);
});

test("Conflict detector flags IPC Section 302 vs BNS Section 103 & numeric mismatches, and 1-click resolution updates flags and source_count", async () => {
  const db = getDb();
  const subject = await createSubject({
    title: "__test_conflict_law__",
    objective: "Test statute and numeric conflict resolution",
    domain_category: "legal",
  });
  createdSubjectIds.push(subject.id);

  const { trackId, criminalLeafId, economyCaLeafId } =
    createTestTrackAndNodes(subject.id);

  // Quick unit check on deterministic detector
  const statuteCheck = detectSourceContradictionDeterministic(
    "Under IPC Section 302, punishment for murder is death or imprisonment for life.",
    "Under BNS Section 103, punishment for murder is death or imprisonment for life."
  );
  assert.equal(statuteCheck.contradicts, true);
  assert.match(statuteCheck.reason, /IPC Section 302.*BNS Section 103/i);

  // 1. Ingest legacy IPC Section 302 chunk + original RBI 6.5% chunk
  const { chunks: initialChunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Legacy Criminal & Economy Guide",
    source_type: "pdf",
    original_ref: "legacy-guide.pdf",
    raw_text: "Legacy texts",
    chunks: [
      {
        chapter_title: "Criminal Law",
        topic_title: "Murder Punishment (IPC 302)",
        content_markdown:
          "Under IPC Section 302, whoever commits murder shall be punished with death or imprisonment for life.",
      },
      {
        chapter_title: "Economy",
        topic_title: "RBI Repo Rate April",
        content_markdown:
          "The RBI Monetary Policy Committee kept the repo rate at 6.5% to control CPI inflation.",
      },
    ],
  });

  const baseMap = await mapTrackSourcesToSyllabus({
    trackId,
    chunkIds: initialChunks.map((c) => c.id),
    useAi: false,
  });
  assert.equal(baseMap.mappedLinks, 2);
  assert.equal(baseMap.flaggedConflicts, 0);

  // 2. Ingest BNS Section 103 chunk + conflicting RBI 6.0% chunk
  const { chunks: updatedChunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "2026 Updated Criminal & Economy Notes",
    source_type: "pdf",
    original_ref: "updated-2026.pdf",
    raw_text: "Updated texts",
    chunks: [
      {
        chapter_title: "Criminal Law",
        topic_title: "Murder Punishment (BNS 103)",
        content_markdown:
          "Under BNS Section 103, whoever commits murder shall be punished with death or imprisonment for life.",
      },
      {
        chapter_title: "Economy",
        topic_title: "RBI Repo Rate Update",
        content_markdown:
          "The RBI Monetary Policy Committee cut the repo rate to 6.0% to support growth.",
      },
    ],
  });

  const conflictMap = await mapTrackSourcesToSyllabus({
    trackId,
    chunkIds: updatedChunks.map((c) => c.id),
    useAi: false,
  });
  assert.equal(conflictMap.mappedLinks, 2);
  assert.equal(conflictMap.flaggedConflicts, 2);
  assert.ok(conflictMap.links.every((l) => l.conflict_flag === 1));

  const activeConflicts = await listTrackSourceConflicts(trackId);
  assert.equal(activeConflicts.length, 2);

  const bnsConflict = activeConflicts.find(
    (c) => c.syllabus_node_id === criminalLeafId
  );
  const repoConflict = activeConflicts.find(
    (c) => c.syllabus_node_id === economyCaLeafId
  );
  assert.ok(bnsConflict && repoConflict);
  assert.equal(bnsConflict.peer_sources.length, 1);
  assert.match(bnsConflict.conflict_note || "", /IPC Section 302|BNS Section 103/i);
  assert.match(repoConflict.conflict_note || "", /6\.5|6/);

  // 3a. Resolve BNS conflict with 'keep_this' (keeps BNS, drops superseded IPC, clears conflict_flag, stamps resolved_at)
  const keepRes = await resolveSyllabusSourceConflict({
    trackId,
    linkId: bnsConflict.link_id,
    resolution: "keep_this",
  });
  assert.equal(keepRes.resolved, true);
  assert.ok(keepRes.updatedCount >= 2);

  const crimNodeAfter = db
    .prepare("SELECT source_count FROM syllabus_nodes WHERE id = ?")
    .get(criminalLeafId);
  assert.equal(crimNodeAfter.source_count, 1);

  const resolvedList = await listTrackSourceConflicts(trackId, true);
  const resolvedBns = resolvedList.find(
    (c) => c.link_id === bnsConflict.link_id
  );
  assert.ok(resolvedBns);
  assert.equal(resolvedBns.conflict_flag, false);
  assert.ok(resolvedBns.conflict_resolved_at);

  // 3b. Resolve repo rate conflict with 'dismiss_this' (removes new conflicting link, leaves original 6.5%)
  const dismissRes = await resolveSyllabusSourceConflict({
    trackId,
    linkId: repoConflict.link_id,
    resolution: "dismiss_this",
  });
  assert.equal(dismissRes.resolved, true);

  const econNodeAfter = db
    .prepare("SELECT source_count FROM syllabus_nodes WHERE id = ?")
    .get(economyCaLeafId);
  assert.equal(econNodeAfter.source_count, 1);

  // 3c. Verify 'keep_both' preserves both links and clears conflict_flag
  const { chunks: thirdChunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Alternative Sentence Commentary",
    source_type: "manual",
    original_ref: "commentary.txt",
    raw_text: "Criminal Law sentence commentary",
    chunks: [
      {
        chapter_title: "Criminal Law",
        topic_title: "Criminal Law & Penal Offences: Minimum Term",
        content_markdown:
          "In special aggravated offences, criminal law imprisonment term is 10 years, whereas standard criminal law imprisonment term is 7 years.",
      },
    ],
  });
  // Insert a contrasting 7 vs 12 years chunk directly to trigger numeric conflict on criminalLeafId
  const { chunks: fourthChunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Revised Sentence Commentary",
    source_type: "manual",
    original_ref: "commentary-2.txt",
    raw_text: "Revised term",
    chunks: [
      {
        chapter_title: "Criminal Law",
        topic_title: "Criminal Law & Penal Offences: Updated Term",
        content_markdown:
          "For aggravated criminal law offences, the statutory imprisonment term was revised to 12 years.",
      },
    ],
  });

  await mapTrackSourcesToSyllabus({
    trackId,
    chunkIds: [thirdChunks[0].id],
    useAi: false,
  });
  const fourthMap = await mapTrackSourcesToSyllabus({
    trackId,
    chunkIds: [fourthChunks[0].id],
    useAi: false,
  });
  assert.equal(fourthMap.flaggedConflicts, 1);

  const keepBothRes = await resolveSyllabusSourceConflict({
    trackId,
    linkId: fourthMap.links[0].id,
    resolution: "keep_both",
  });
  assert.equal(keepBothRes.resolved, true);

  assert.equal((await listTrackSourceConflicts(trackId)).length, 0);
  const crimNodeFinal = db
    .prepare("SELECT source_count FROM syllabus_nodes WHERE id = ?")
    .get(criminalLeafId);
  assert.equal(crimNodeFinal.source_count, 3);
});
