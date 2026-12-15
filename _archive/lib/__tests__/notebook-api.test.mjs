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
  NOTEBOOK_API_BASE,
  NOTEBOOK_UPLOAD_BASE,
  NOTEBOOK_OAUTH_SCOPE,
  DEFAULT_NOTEBOOK_ADAPTER,
  NotebookApiError,
  NotebookRateLimiter,
  buildNotebookHeaders,
  parseNotebookApiError,
  clampMarkdownForNotebook,
  listNotebooks,
  createNotebook,
  getNotebook,
  createUrlSource,
  createTextSource,
  uploadBinarySource,
  listSources,
  getSource,
  saveNotebookLink,
  getNotebookSyncSummary,
  updateNotebookLinkStatus,
  unlinkNotebook,
  syncSubjectSourcesToNotebook,
  refreshNotebookSourceStatuses,
} = await import("../notebook-api.ts");

const {
  getDb,
  createSubject,
  deleteSubject,
  createSourceWithChunks,
  createNote,
  UPLOAD_DIR,
  newId,
  nowIso,
} = await import("../db.ts");

const createdSubjectIds = [];

after(() => {
  for (const sid of createdSubjectIds) {
    try {
      deleteSubject(sid);
    } catch {
      // ignore cleanup errors
    }
  }
});

function createJsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("constants and DEFAULT_NOTEBOOK_ADAPTER defaults are properly set", () => {
  assert.equal(NOTEBOOK_API_BASE, "https://notebook.googleapis.com/v1");
  assert.equal(
    NOTEBOOK_UPLOAD_BASE,
    "https://notebook.googleapis.com/upload/v1"
  );
  assert.ok(NOTEBOOK_OAUTH_SCOPE.includes("https://www.googleapis.com/auth/notebook"));
  assert.deepEqual(DEFAULT_NOTEBOOK_ADAPTER.capabilities, {
    queryNotebook: false,
    deleteSource: false,
    generateStudioArtifact: false,
  });
});

test("buildNotebookHeaders validates token and projectId", () => {
  const headers = buildNotebookHeaders("tok-abc", "my-gcp-project", {
    "Content-Type": "application/json",
  });
  assert.equal(headers.Authorization, "Bearer tok-abc");
  assert.equal(headers["x-goog-user-project"], "my-gcp-project");
  assert.equal(headers["Content-Type"], "application/json");

  const stripped = buildNotebookHeaders("Bearer tok-xyz", "proj-1");
  assert.equal(stripped.Authorization, "Bearer tok-xyz");

  assert.throws(
    () => buildNotebookHeaders("tok-abc", "   "),
    (err) => err instanceof NotebookApiError && err.code === "MISSING_PROJECT_ID"
  );
  assert.throws(
    () => buildNotebookHeaders("   ", "proj-1"),
    (err) => err instanceof NotebookApiError && err.code === "AUTH_EXPIRED"
  );
});

test("parseNotebookApiError classifies Workspace, Project ID, Auth, Rate Limit, and Size errors", () => {
  const wsErr1 = parseNotebookApiError(
    403,
    JSON.stringify({
      error: {
        code: 403,
        status: "PERMISSION_DENIED",
        message: "WORKSPACE_ACCOUNT_NOT_SUPPORTED for consumer Gmail user",
      },
    })
  );
  assert.equal(wsErr1.code, "WORKSPACE_ACCOUNT_REQUIRED");
  assert.equal(wsErr1.status, 403);
  assert.match(wsErr1.message, /Workspace/i);

  const wsErr2 = parseNotebookApiError(
    403,
    JSON.stringify({
      error: {
        code: 403,
        message: "Account not found",
      },
    })
  );
  assert.equal(wsErr2.code, "WORKSPACE_ACCOUNT_REQUIRED");

  const rateErr = parseNotebookApiError(429, '{"error":{"message":"Quota exceeded"}}');
  assert.equal(rateErr.code, "RATE_LIMITED");
  assert.equal(rateErr.status, 429);

  const authErr = parseNotebookApiError(401, '{"error":{"message":"UNAUTHENTICATED"}}');
  assert.equal(authErr.code, "AUTH_EXPIRED");
  assert.equal(authErr.status, 401);

  const projErr = parseNotebookApiError(
    400,
    '{"error":{"message":"Invalid x-goog-user-project header"}}'
  );
  assert.equal(projErr.code, "MISSING_PROJECT_ID");

  const sizeErr = parseNotebookApiError(413, "Payload too large");
  assert.equal(sizeErr.code, "PAYLOAD_TOO_LARGE");
});

test("clampMarkdownForNotebook preserves valid UTF-8 for Devanagari and truncates within byte limits", () => {
  const sample = "संविधान अनुच्छेद 21 जीवन का अधिकार।\n".repeat(100);
  const clamped = clampMarkdownForNotebook(sample, 500, 1000);
  assert.equal(clamped.truncated, true);
  assert.ok(clamped.byteLength <= 500);
  // Ensure no broken replacement characters from split UTF-8/UTF-16 pairs
  assert.equal(clamped.content.includes("\uFFFD"), false);
});

test("REST client methods send expected endpoints, headers, and payloads", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    if (u.endsWith("/notebooks") && init.method === "GET") {
      return createJsonResponse({
        notebooks: [{ name: "notebooks/nb-1", notebookId: "nb-1", title: "Law Prep" }],
      });
    }
    if (u.endsWith("/notebooks") && init.method === "POST") {
      const body = JSON.parse(init.body);
      return createJsonResponse({
        name: "notebooks/nb-created",
        notebookId: "nb-created",
        title: body.title,
      });
    }
    if (u.endsWith("/notebooks/nb-created") && init.method === "GET") {
      return createJsonResponse({
        name: "notebooks/nb-created",
        notebookId: "nb-created",
        title: "Created Notebook",
      });
    }
    if (u.endsWith("/notebooks/nb-created/sources") && init.method === "POST") {
      const body = JSON.parse(init.body);
      return createJsonResponse({
        name: "notebooks/nb-created/sources/src-1",
        sourceId: "src-1",
        displayName: body.displayName,
        state: "PROCESSING",
      });
    }
    if (u.includes("/upload/v1/notebooks/nb-created/sources:upload")) {
      return createJsonResponse({
        name: "notebooks/nb-created/sources/src-bin",
        sourceId: "src-bin",
        displayName: init.headers["X-Goog-Upload-File-Name"],
        state: "PROCESSING",
      });
    }
    if (u.includes("/notebooks/nb-created/sources") && init.method === "GET") {
      if (u.endsWith("/src-1")) {
        return createJsonResponse({
          name: "notebooks/nb-created/sources/src-1",
          sourceId: "src-1",
          state: "READY",
        });
      }
      return createJsonResponse({
        sources: [
          {
            name: "notebooks/nb-created/sources/src-1",
            sourceId: "src-1",
            displayName: "Doc 1",
            state: "READY",
          },
        ],
      });
    }
    return createJsonResponse({ error: { message: "Not found" } }, 404);
  };

  const baseOpts = {
    accessToken: "ya29.test",
    projectId: "proj-test-123",
    fetchImpl: mockFetch,
    skipRateLimit: true,
  };

  const listed = await listNotebooks(baseOpts);
  assert.equal(listed.notebooks.length, 1);
  assert.equal(listed.notebooks[0].notebookId, "nb-1");

  const created = await createNotebook({ ...baseOpts, title: "Constitutional Law" });
  assert.equal(created.name, "notebooks/nb-created");
  assert.equal(created.title, "Constitutional Law");

  const fetched = await getNotebook({ ...baseOpts, notebookName: "nb-created" });
  assert.equal(fetched.title, "Created Notebook");

  const urlSrc = await createUrlSource({
    ...baseOpts,
    notebookName: "notebooks/nb-created",
    displayName: "Lecture Video",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  });
  assert.equal(urlSrc.sourceId, "src-1");
  const urlCallBody = JSON.parse(calls[3].init.body);
  assert.deepEqual(urlCallBody, {
    displayName: "Lecture Video",
    webContent: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
  });

  const textSrc = await createTextSource({
    ...baseOpts,
    notebookName: "notebooks/nb-created",
    displayName: "Chapter Notes",
    content: "# Article 21\nRight to life.",
  });
  assert.equal(textSrc.sourceId, "src-1");
  const textCallBody = JSON.parse(calls[4].init.body);
  assert.deepEqual(textCallBody, {
    displayName: "Chapter Notes",
    mimeType: "text/markdown",
    textContent: { content: "# Article 21\nRight to life." },
  });

  const binSrc = await uploadBinarySource({
    ...baseOpts,
    notebookName: "notebooks/nb-created",
    fileName: "evidence-act.pdf",
    contentType: "application/pdf",
    bytes: Buffer.from("%PDF-1.4\nhello"),
  });
  assert.equal(binSrc.sourceId, "src-bin");
  assert.equal(calls[5].init.headers["X-Goog-Upload-Protocol"], "raw");
  assert.equal(calls[5].init.headers["X-Goog-Upload-File-Name"], "evidence-act.pdf");
  assert.equal(calls[5].init.headers["Content-Type"], "application/pdf");
  assert.equal(calls[5].init.headers["x-goog-user-project"], "proj-test-123");

  const srcs = await listSources({ ...baseOpts, notebookName: "notebooks/nb-created" });
  assert.equal(srcs.sources.length, 1);

  const singleSrc = await getSource({
    ...baseOpts,
    sourceName: "notebooks/nb-created/sources/src-1",
  });
  assert.equal(singleSrc.state, "READY");
});

test("NotebookRateLimiter throttles sequential requests cleanly with deterministic clock", async () => {
  let fakeNow = 1000;
  const sleeps = [];
  const limiter = new NotebookRateLimiter({
    maxRequestsPerMinute: 2,
    maxUploadsPerMinute: 1,
    minRequestIntervalMs: 100,
    minUploadIntervalMs: 300,
    now: () => fakeNow,
    sleep: async (ms) => {
      sleeps.push(ms);
      fakeNow += ms;
    },
  });

  await limiter.schedule(true, async () => "u1");
  await limiter.schedule(true, async () => "u2");
  // Second upload within 60s hits maxUploadsPerMinute=1 -> must wait ~60000ms
  assert.ok(sleeps.some((s) => s >= 60_000));
});

test("SQLite saveNotebookLink, syncSubjectSourcesToNotebook, refreshNotebookSourceStatuses, and unlinkNotebook", async () => {
  const subject = createSubject({
    title: "Test Notebook Subject",
    objective: "Verify Notebook API SQLite sync",
    domain_category: "legal",
  });
  createdSubjectIds.push(subject.id);

  // Empty summary before linking
  const emptySummary = getNotebookSyncSummary(subject.id);
  assert.equal(emptySummary.link, null);
  assert.deepEqual(emptySummary.sources, []);
  assert.equal(emptySummary.counts.total, 0);

  // Link notebook
  const link = saveNotebookLink({
    subjectId: subject.id,
    notebookName: "notebooks/nb-sync-1",
    notebookId: "nb-sync-1",
    notebookTitle: "Legal Notebook",
    googleProjectId: "proj-sync-1",
  });
  assert.equal(link.notebook_id, "nb-sync-1");
  assert.equal(link.sync_status, "linked");

  // Create active website material, active PDF with local file, active PDF missing on disk, inactive material
  createSourceWithChunks({
    subject_id: subject.id,
    title: "YouTube Lecture",
    source_type: "youtube",
    original_ref: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    raw_text: "Transcript",
    chunks: [{ chapter_title: "Ch1", topic_title: "Intro", content_markdown: "Transcript text" }],
  });

  const pdfRelDir = path.join(UPLOAD_DIR, subject.id);
  fs.mkdirSync(pdfRelDir, { recursive: true });
  const pdfRelPath = `${subject.id}/test-doc.pdf`;
  fs.writeFileSync(path.join(UPLOAD_DIR, pdfRelPath), Buffer.from("%PDF-1.4\nbinary"));

  createSourceWithChunks({
    subject_id: subject.id,
    title: "Local Binary PDF",
    source_type: "pdf",
    original_ref: pdfRelPath,
    file_name: "test-doc.pdf",
    raw_text: "Extracted text",
    chunks: [{ chapter_title: "Ch1", topic_title: "PDF", content_markdown: "PDF chunk" }],
  });

  createSourceWithChunks({
    subject_id: subject.id,
    title: "Fallback Text PDF",
    source_type: "pdf",
    original_ref: `${subject.id}/missing-on-disk.pdf`,
    raw_text: "Fallback raw text",
    chunks: [{ chapter_title: "Ch1", topic_title: "Fallback", content_markdown: "Compiled markdown content" }],
  });

  createSourceWithChunks({
    subject_id: subject.id,
    title: "Inactive Material",
    source_type: "manual",
    original_ref: "manual",
    raw_text: "Should not sync",
    is_active: false,
    chunks: [{ chapter_title: "Ch1", topic_title: "Hidden", content_markdown: "Hidden chunk" }],
  });

  createNote({
    subject_id: subject.id,
    chunk_id: null,
    note_type: "manual",
    content_markdown: "Key precedent notes for revision.",
  });

  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO studio_artifacts (id, subject_id, chunk_id, artifact_type, title, payload_json, order_index, is_pinned, created_at, updated_at)
       VALUES (?, ?, NULL, 'report', ?, ?, 0, 0, ?, ?)`
    )
    .run(
      newId(),
      subject.id,
      "Executive Summary",
      JSON.stringify({ markdown: "## Takeaways\n- Point 1\n- Point 2" }),
      ts,
      ts
    );

  let uploadCounter = 0;
  const recordedRequests = [];
  const mockFetch = async (url, init) => {
    const u = String(url);
    const parsedUrl = new URL(u);
    recordedRequests.push({ url: u, method: init.method, body: init.body });
    if (
      init.method === "POST" &&
      (parsedUrl.pathname.endsWith("/sources") ||
        parsedUrl.pathname.includes(":upload"))
    ) {
      uploadCounter += 1;
      return createJsonResponse({
        name: `notebooks/nb-sync-1/sources/s-${uploadCounter}`,
        sourceId: `s-${uploadCounter}`,
        displayName: `Source ${uploadCounter}`,
        state: "PROCESSING",
      });
    }
    if (init.method === "GET" && parsedUrl.pathname.endsWith("/sources")) {
      return createJsonResponse({
        sources: Array.from({ length: uploadCounter }, (_, i) => ({
          name: `notebooks/nb-sync-1/sources/s-${i + 1}`,
          sourceId: `s-${i + 1}`,
          state: i === 0 ? "READY" : "PROCESSING",
        })),
      });
    }
    return createJsonResponse({}, 404);
  };

  const syncResult = await syncSubjectSourcesToNotebook({
    subjectId: subject.id,
    accessToken: "tok-sync",
    projectId: "proj-sync-1",
    fetchImpl: mockFetch,
    skipRateLimit: true,
  });

  // 5 active items (youtube URL, binary PDF, fallback PDF markdown, note, studio_artifact); inactive material excluded
  assert.equal(syncResult.syncReport.synced, 5);
  assert.equal(syncResult.syncReport.failed, 0);
  assert.equal(syncResult.counts.total, 5);
  assert.equal(syncResult.counts.processing, 5);

  const binaryCall = recordedRequests.find((r) => r.url.includes(":upload"));
  assert.ok(binaryCall, "Expected raw binary upload call for local PDF");
  const urlCall = recordedRequests.find(
    (r) =>
      r.method === "POST" &&
      typeof r.body === "string" &&
      r.body.includes("webContent")
  );
  assert.ok(urlCall, "Expected webContent URL call for YouTube source");

  // Running sync again without forceResync skips already-synced items
  const secondSync = await syncSubjectSourcesToNotebook({
    subjectId: subject.id,
    accessToken: "tok-sync",
    projectId: "proj-sync-1",
    fetchImpl: mockFetch,
    skipRateLimit: true,
  });
  assert.equal(secondSync.syncReport.synced, 0);
  assert.equal(secondSync.syncReport.skipped, 5);

  // Refresh source statuses updates s-1 to READY
  const refreshed = await refreshNotebookSourceStatuses({
    subjectId: subject.id,
    accessToken: "tok-sync",
    projectId: "proj-sync-1",
    fetchImpl: mockFetch,
    skipRateLimit: true,
  });
  assert.equal(refreshed.counts.ready, 1);
  assert.equal(refreshed.counts.processing, 4);

  const updated = updateNotebookLinkStatus(subject.id, {
    syncStatus: "error",
    lastError: "Temporary error",
  });
  assert.equal(updated?.sync_status, "error");

  // Unlink removes link + source links
  const unlinked = unlinkNotebook(subject.id);
  assert.equal(unlinked, true);
  const afterUnlink = getNotebookSyncSummary(subject.id);
  assert.equal(afterUnlink.link, null);
  assert.equal(afterUnlink.counts.total, 0);
});
