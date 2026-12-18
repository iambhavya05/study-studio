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
// so `node --test lib/__tests__/studio-content.test.mjs` runs .ts modules directly.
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
  createExplanation,
  createNote,
  createSourceWithChunks,
  createSubject,
  createVisualExplanation,
  deleteSubject,
  getDb,
  UPLOAD_DIR,
  VISUALS_DIR,
} = await import("../db.ts");

const {
  createStudioArtifact,
  deleteAiContentItem,
  listManagedAiContent,
  reorderAiContentItems,
  updateAiContentItem,
} = await import("../studio-content.ts");

const createdSubjectIds = [];

after(async () => {
  for (const subjectId of createdSubjectIds) {
    try {
      await deleteSubject(subjectId);
    } catch {
      // Best-effort cleanup
    }
  }
});

test("createStudioArtifact, unified list across tables, inline rename, pin sorting, reorder transaction, and delete cleanup", async () => {
  const subject = await createSubject({
    title: "__test_studio_content_subject__",
    objective: "Verify AI Content Manager CRUD and ordering",
    domain_category: "infra",
  });
  createdSubjectIds.push(subject.id);

  const foreignSubject = await createSubject({
    title: "__test_studio_content_foreign__",
    objective: "Ownership boundary test subject",
    domain_category: "other",
  });
  createdSubjectIds.push(foreignSubject.id);

  const { chunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Distributed Consensus",
    source_type: "manual",
    original_ref: "manual://test",
    raw_text: "Raft consensus guarantees safety via leader election.",
    chunks: [
      {
        chapter_title: "Chapter 1",
        topic_title: "Raft Leader Election",
        content_markdown:
          "Raft decomposes consensus into leader election, log replication, and safety.",
      },
    ],
  });
  const chunkId = chunks[0].id;

  const { chunks: foreignChunks } = await createSourceWithChunks({
    subject_id: foreignSubject.id,
    title: "Foreign Source",
    source_type: "manual",
    original_ref: "manual://foreign",
    raw_text: "Foreign content",
    chunks: [
      {
        chapter_title: "Foreign Ch",
        topic_title: "Foreign Topic",
        content_markdown: "Foreign chunk body",
      },
    ],
  });
  assert.ok(foreignChunks[0].id);

  // 1) Create Studio Artifact
  const artifact = await createStudioArtifact({
    subjectId: subject.id,
    chunkId,
    artifactType: "flashcards",
    title: "Raft Flashcards",
    payloadJson: JSON.stringify({
      cards: [
        {
          front: "What are the three subproblems of Raft?",
          back: "Leader election, log replication, and safety.",
          hint: "Think election, logs, invariants",
        },
      ],
    }),
  });
  assert.equal(artifact.artifact_type, "flashcards");
  assert.equal(artifact.title, "Raft Flashcards");
  assert.equal(artifact.is_pinned, false);

  // 2) Create Note (with local file), Explanation, and Visual Explanation (with local file)
  const noteRelPath = `${subject.id}/test-note-${Date.now()}.png`;
  const noteAbsPath = path.join(UPLOAD_DIR, noteRelPath);
  fs.mkdirSync(path.dirname(noteAbsPath), { recursive: true });
  fs.writeFileSync(noteAbsPath, "stub-image");

  const note = await createNote({
    subject_id: subject.id,
    chunk_id: chunkId,
    note_type: "manual",
    content_markdown: "# Election Timeouts\nRandomized timers prevent split votes.",
    image_path: noteRelPath,
  });

  const explanation = await createExplanation({
    chunk_id: chunkId,
    selected_text: "leader election",
    language_mode: "english",
    explanation_markdown: "Nodes vote at most once per term.",
  });

  const visualRelPath = `${subject.id}/test-stage-${Date.now()}.png`;
  const visualAbsPath = path.join(VISUALS_DIR, visualRelPath);
  fs.mkdirSync(path.dirname(visualAbsPath), { recursive: true });
  fs.writeFileSync(visualAbsPath, "stub-visual");

  const visual = await createVisualExplanation({
    chunk_id: chunkId,
    selected_text: "split votes",
    mode: "storyboard_frames",
    language_mode: "english",
    stages: [
      {
        step_index: 0,
        stage_label: "Split Vote",
        text_segment: "Two candidates request votes simultaneously.",
        caption: "Randomized timeouts break symmetry.",
        diagram_kind: "svg",
        svg_or_mermaid_code: "<svg></svg>",
        image_path: visualRelPath,
      },
    ],
  });

  // 3) Unified list across all 4 tables
  const allItems = await listManagedAiContent(subject.id);
  assert.equal(allItems.length, 4);
  const noteItem = allItems.find((i) => i.id === note.id);
  const artifactItem = allItems.find((i) => i.id === artifact.id);
  const expItem = allItems.find((i) => i.id === explanation.id);
  const visItem = allItems.find((i) => i.id === visual.id);
  assert.ok(noteItem && artifactItem && expItem && visItem);
  assert.equal(noteItem.title, "Election Timeouts");
  assert.equal(artifactItem.chunk_title, "Raft Leader Election");
  assert.ok(artifactItem.preview_text.length <= 280);
  assert.equal(
    (await listManagedAiContent(subject.id, { kind: "studio_artifact" })).length,
    1
  );

  // 4) Inline rename (with kind omitted) & note markdown update syncing search_index
  const renamedArtifact = await updateAiContentItem({
    id: artifact.id,
    title: "Raft Core Deck v2",
  });
  assert.ok(renamedArtifact);
  assert.equal(renamedArtifact.title, "Raft Core Deck v2");

  const updatedNote = await updateAiContentItem({
    id: note.id,
    kind: "note",
    title: "Unique Raft Term Invariant",
    content_markdown: "Each server votes for at most one candidate per quorum term.",
  });
  assert.ok(updatedNote);
  assert.equal(updatedNote.title, "Unique Raft Term Invariant");

  const db = getDb();
  const indexedRows = db
    .prepare(
      "SELECT title, body FROM search_index WHERE entity_type = 'note' AND entity_id = ?"
    )
    .all(note.id);
  assert.equal(indexedRows.length, 1);
  assert.equal(indexedRows[0].title, "Unique Raft Term Invariant");
  assert.match(indexedRows[0].body, /quorum term/);

  // 5) Pin sorting: pinned item comes first even with higher order_index
  await updateAiContentItem({
    id: explanation.id,
    is_pinned: true,
  });
  const afterPin = await listManagedAiContent(subject.id);
  assert.equal(afterPin[0].id, explanation.id);
  assert.equal(afterPin[0].is_pinned, true);
  assert.equal(
    (await listManagedAiContent(subject.id, { pinnedOnly: true })).length,
    1
  );

  // 6) Reorder transaction across tables + ownership rollback check
  const foreignArtifact = await createStudioArtifact({
    subjectId: foreignSubject.id,
    artifactType: "report",
    title: "Foreign Report",
    payloadJson: JSON.stringify({ markdown: "# Foreign" }),
  });

  const aborted = await reorderAiContentItems(subject.id, [
    { id: note.id, kind: "note", order_index: 99 },
    { id: foreignArtifact.id, kind: "studio_artifact", order_index: 100 },
  ]);
  assert.equal(aborted, false);
  // Note order_index must remain 0 after transaction rollback
  assert.equal(
    (await listManagedAiContent(subject.id)).find((i) => i.id === note.id)?.order_index,
    0
  );

  const reorderedOk = await reorderAiContentItems(subject.id, [
    { id: explanation.id, kind: "explanation", order_index: 0 },
    { id: note.id, kind: "note", order_index: 1 },
    { id: visual.id, kind: "visual_explanation", order_index: 2 },
    { id: artifact.id, kind: "studio_artifact", order_index: 3 },
  ]);
  assert.equal(reorderedOk, true);

  const afterReorder = await listManagedAiContent(subject.id);
  assert.deepEqual(
    afterReorder.map((i) => i.id),
    [explanation.id, note.id, visual.id, artifact.id]
  );

  // 7) Delete cleanup: DB rows, search_index, UPLOAD_DIR note image, VISUALS_DIR stage image
  assert.equal(await deleteAiContentItem({ id: note.id }), true);
  assert.equal(fs.existsSync(noteAbsPath), false);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS cnt FROM search_index WHERE entity_id = ?")
      .get(note.id).cnt,
    0
  );

  assert.equal(
    await deleteAiContentItem({ id: visual.id, kind: "visual_explanation" }),
    true
  );
  assert.equal(fs.existsSync(visualAbsPath), false);

  assert.equal(await deleteAiContentItem({ id: explanation.id }), true);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS cnt FROM search_index WHERE entity_id = ?")
      .get(explanation.id).cnt,
    0
  );

  assert.equal(await deleteAiContentItem({ id: artifact.id }), true);
  assert.equal((await listManagedAiContent(subject.id)).length, 0);
});
