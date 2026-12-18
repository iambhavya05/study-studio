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

const { createSubject, deleteSubject, getDb, newId, nowIso } = await import(
  "../db.ts"
);
const { createObjective } = await import("../objectives-store.ts");
const {
  classifyQueuedBulkLinks,
  clearCompletedBulkLinks,
  commitBulkLinks,
  deleteBulkLinkItem,
  enqueueBulkLinksFromText,
  extractAndDedupeUrls,
  listBulkLinksForUser,
  scoreDeterministicSubjectMatch,
} = await import("../ingestion/bulk-router.ts");

const createdUserIds = [];
const createdSubjectIds = [];

after(async () => {
  const db = getDb();
  for (const subjectId of createdSubjectIds) {
    await deleteSubject(subjectId);
  }
  for (const userId of createdUserIds) {
    db.prepare("DELETE FROM bulk_link_queue WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM user_settings WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
  }
});

function createIsolatedTestUser(suffix) {
  const db = getDb();
  const userId = `bulk-test-user-${newId()}`;
  const ts = nowIso();
  db.prepare(
    `INSERT INTO users (id, email, display_name, avatar_url, password_hash, google_sub, role, created_at, updated_at)
     VALUES (?, ?, ?, NULL, NULL, NULL, 'learner', ?, ?)`
  ).run(userId, `${userId}-${suffix}@example.test`, `Tester ${suffix}`, ts, ts);
  createdUserIds.push(userId);
  return userId;
}

test("extractAndDedupeUrls handles WhatsApp logs, Markdown, HTML bookmarks, deduping & types", () => {
  const messyPaste = `
    [14/12/26, 9:15 AM] Priya: Check this lecture https://youtu.be/dQw4w9WgXcQ?si=share123!
    [14/12/26, 9:16 AM] Arjun: Duplicate YT https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=45s.
    Also read (https://example.com/notes/conlaw-unit1.pdf?utm_source=wa).
    [PostgreSQL B-Tree Guide](https://example.com/db/btree?b=2&a=1)
    [Wiki Function](https://en.wikipedia.org/wiki/Function_(mathematics)), very clear!
    <a href="https://example.com/db/btree/?a=1&b=2#top">Duplicate B-Tree Bookmark</a>
    <a href="https://example.com/syllabus/overview.docx">Course Syllabus DOCX</a>
    Ignore unsafe javascript:alert(1) and ftp://files.example.com/doc.pdf
  `;

  const extracted = extractAndDedupeUrls(messyPaste);
  assert.equal(extracted.length, 5);

  assert.equal(extracted[0].sourceType, "youtube");
  assert.equal(
    extracted[0].normalizedUrl,
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  );

  assert.equal(extracted[1].sourceType, "pdf");
  assert.equal(
    extracted[1].normalizedUrl,
    "https://example.com/notes/conlaw-unit1.pdf"
  );

  assert.equal(extracted[2].sourceType, "webpage");
  assert.equal(extracted[2].normalizedUrl, "https://example.com/db/btree?a=1&b=2");
  assert.equal(extracted[2].hintTitle, "PostgreSQL B-Tree Guide");

  assert.equal(extracted[3].sourceType, "webpage");
  assert.equal(
    extracted[3].normalizedUrl,
    "https://en.wikipedia.org/wiki/Function_(mathematics)"
  );

  assert.equal(extracted[4].sourceType, "other");
  assert.equal(extracted[4].hintTitle, "Course Syllabus DOCX");
});

test("scoreDeterministicSubjectMatch routes strong matches and proposes new subjects < 0.25", () => {
  const subjects = [
    {
      id: "subj-law",
      title: "Constitutional Law",
      objective: "Master fundamental rights and judicial review",
      domain_category: "legal",
    },
    {
      id: "subj-db",
      title: "Database Internals",
      objective: "Understand storage engines, indexing, and MVCC",
      domain_category: "infra",
    },
  ];

  const objectives = [
    {
      id: "obj-art14",
      subject_id: "subj-law",
      title: "Article 14 Equality Before Law",
      description: "Reasonable classification and arbitrariness test",
    },
    {
      id: "obj-btree",
      subject_id: "subj-db",
      title: "B-Tree Indexing & Page Splits",
      description: "Disk-backed balanced search trees",
    },
  ];

  const lawMatch = scoreDeterministicSubjectMatch({
    title: "Article 14 Equality & Constitutional Law Notes",
    description: "Detailed analysis of fundamental rights and judicial review",
    url: "https://example.com/legal/article-14",
    subjects,
    objectives,
  });
  assert.equal(lawMatch.subjectId, "subj-law");
  assert.equal(lawMatch.objectiveId, "obj-art14");
  assert.ok(lawMatch.confidence >= 0.5);
  assert.equal(lawMatch.proposed_new_subject_title, null);
  assert.ok(lawMatch.reasoning.length > 0);

  const dbMatch = scoreDeterministicSubjectMatch({
    title: "B-Tree Page Splits in PostgreSQL",
    description: "Storage engine indexing deep dive",
    url: "https://example.com/postgres-btree",
    subjects,
    objectives,
  });
  assert.equal(dbMatch.subjectId, "subj-db");
  assert.equal(dbMatch.objectiveId, "obj-btree");
  assert.ok(dbMatch.confidence >= 0.45);
  assert.equal(dbMatch.proposed_new_subject_title, null);

  const unrelated = scoreDeterministicSubjectMatch({
    title: "Sourdough Bread Starter Hydration Guide",
    description: "Fermentation schedule and baking temperature tips",
    url: "https://bakery.example.com/sourdough",
    subjects,
    objectives,
  });
  assert.equal(unrelated.subjectId, null);
  assert.equal(unrelated.objectiveId, null);
  assert.ok(unrelated.confidence < 0.25);
  assert.equal(
    unrelated.proposed_new_subject_title,
    "Sourdough Bread Starter Hydration Guide"
  );
});

test("SQLite queue CRUD, tenant isolation, SSRF rejection, offline classify & dismiss commit", async () => {
  const userA = createIsolatedTestUser("A");
  const userB = createIsolatedTestUser("B");

  const subjA = await createSubject({
    title: "Constitutional Law",
    objective: "Master fundamental rights and Article 14",
    domain_category: "legal",
    user_id: userA,
  });
  createdSubjectIds.push(subjA.id);

  const objA = await createObjective({
    subject_id: subjA.id,
    title: "Article 14 Equality",
    description: "Equality before law",
  });

  const enqueued = await enqueueBulkLinksFromText(
    userA,
    `
      [Constitutional Law Article 14](https://example.com/constitutional-law-article-14)
      http://127.0.0.1:8080/internal-admin
    `
  );
  assert.equal(enqueued.length, 2);

  // Active duplicates are not re-inserted
  const duplicatePass = await enqueueBulkLinksFromText(
    userA,
    "https://example.com/constitutional-law-article-14?utm_source=test"
  );
  assert.equal(duplicatePass.length, 0);

  // Tenant isolation check
  assert.equal((await listBulkLinksForUser(userA)).length, 2);
  assert.equal((await listBulkLinksForUser(userB)).length, 0);
  assert.equal(await deleteBulkLinkItem(enqueued[0].id, userB), false);

  // Offline classification: SSRF URL fails cleanly, valid URL classifies deterministically
  const classified = await classifyQueuedBulkLinks({ userId: userA });
  assert.equal(classified.length, 2);

  const byUrl = new Map(classified.map((i) => [i.url, i]));
  const ssrfItem = byUrl.get("http://127.0.0.1:8080/internal-admin");
  assert.ok(ssrfItem);
  assert.equal(ssrfItem.status, "failed");
  assert.ok(ssrfItem.error_message && ssrfItem.error_message.length > 0);

  const legalItem = byUrl.get("https://example.com/constitutional-law-article-14");
  assert.ok(legalItem);
  assert.equal(legalItem.status, "ready_for_review");
  assert.equal(legalItem.suggested_subject_id, subjA.id);
  assert.equal(legalItem.suggested_objective_id, objA.id);
  assert.ok(legalItem.confidence >= 0.25);

  // Dismiss legalItem via commitBulkLinks
  const commitOut = await commitBulkLinks({
    userId: userA,
    decisions: [{ id: legalItem.id, action: "dismiss" }],
  });
  assert.equal(commitOut.results.length, 1);
  assert.equal(commitOut.results[0].status, "dismissed");

  const clearedCount = await clearCompletedBulkLinks(userA);
  assert.equal(clearedCount, 1);
  assert.equal((await listBulkLinksForUser(userA)).length, 1);

  assert.equal(await deleteBulkLinkItem(ssrfItem.id, userA), true);
  assert.equal((await listBulkLinksForUser(userA)).length, 0);
});
