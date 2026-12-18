import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ORIG_CWD = process.cwd();
const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "epaper-gate-test-"));

function resolveLocalModule(basePath) {
  for (const candidate of [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
    path.join(basePath, "index.js"),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") {
      const nextServerJs = path.join(
        ROOT_DIR,
        "node_modules",
        "next",
        "server.js"
      );
      if (fs.existsSync(nextServerJs)) {
        return { url: pathToFileURL(nextServerJs).href, shortCircuit: true };
      }
    }

    if (specifier.startsWith("@/")) {
      const url = resolveLocalModule(path.join(ROOT_DIR, specifier.slice(2)));
      if (url) return { url, shortCircuit: true };
    }

    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const url = resolveLocalModule(path.resolve(parentDir, specifier));
      if (url) return { url, shortCircuit: true };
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

process.env.ALLOW_LOCAL_GUEST = "true";
process.env.DISABLE_DB_AUTO_BACKUP = "true";

// Initialize SQLite + UPLOAD_DIR inside an isolated temp directory first,
// then restore ROOT_DIR so pdfjs-dist standard_fonts and test fixtures resolve cleanly.
process.chdir(TEMP_DIR);
const { getDb, LOCAL_GUEST_USER_ID, createSubject } = await import("../db.ts");
getDb();
process.chdir(ROOT_DIR);

const { CA_BLOCK_TYPES } = await import("../current-affairs/epaper-types.ts");
const {
  applyGateRules,
  extractAndGateEpaperBuffer,
  parsePrintedPageHeader,
} = await import("../current-affairs/epaper-gate.ts");
const {
  CaJobStoreError,
  cancelCaIngestionJob,
  createCaIngestionJob,
  getCaIngestionJob,
  listCaClippings,
  listCaIngestionJobs,
  pauseCaIngestionJob,
  reconcileExpiredJobLease,
  stepCaIngestionJob,
  upsertCaClippings,
} = await import("../current-affairs/epaper-store.ts");

const jobsCollectionRoute = await import("../../app/api/ca/jobs/route.ts");
const jobDetailRoute = await import("../../app/api/ca/jobs/[id]/route.ts");
const jobStepRoute = await import("../../app/api/ca/jobs/[id]/step/route.ts");
const jobPauseRoute = await import("../../app/api/ca/jobs/[id]/pause/route.ts");
const jobCancelRoute = await import("../../app/api/ca/jobs/[id]/cancel/route.ts");
const { NextRequest } = await import("next/server");

const FIXTURE_PDF_PATH = path.join(
  ROOT_DIR,
  "tests/fixtures/epaper/The_Hindu_EPaper-NorthIndia_2026-12-18.pdf"
);
const EXPECTED_JSON_PATH = path.join(
  ROOT_DIR,
  "tests/fixtures/epaper/expected-2026-12-18.json"
);

const origFetch = globalThis.fetch;
let blockedFetchCalls = 0;
globalThis.fetch = async (input) => {
  blockedFetchCalls += 1;
  throw new Error(
    `Stage A tests must make zero network/AI calls; attempted fetch(${String(input)})`
  );
};

after(() => {
  globalThis.fetch = origFetch;
  try {
    getDb().close();
  } catch {
    // ignore close failures
  }
  try {
    process.chdir(ORIG_CWD);
  } catch {
    // ignore
  }
  try {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
});

test("Stage A Gate extracts all 25 fixture pages and matches expected-2026-12-18.json with zero AI calls", async () => {
  assert.ok(fs.existsSync(FIXTURE_PDF_PATH), "Fixture PDF must exist");
  assert.ok(fs.existsSync(EXPECTED_JSON_PATH), "Expected JSON must exist");

  const pdfBuffer = fs.readFileSync(FIXTURE_PDF_PATH);
  const expected = JSON.parse(fs.readFileSync(EXPECTED_JSON_PATH, "utf8"));

  const beforeFetchCount = blockedFetchCalls;
  const result = await extractAndGateEpaperBuffer(pdfBuffer, {
    includeSportPages: false,
  });
  assert.equal(
    blockedFetchCalls,
    beforeFetchCount,
    "extractAndGateEpaperBuffer must make 0 network/AI calls"
  );

  assert.equal(result.pages.length, expected.total_pages);
  assert.equal(result.pageMap.length, expected.total_pages);

  // Verify extracted per-page structural metadata
  for (const page of result.pages) {
    assert.ok(page.width > 0, `page ${page.pdf_page} width > 0`);
    assert.ok(page.height > 0, `page ${page.pdf_page} height > 0`);
    assert.ok(Array.isArray(page.text_items), "text_items array present");
    assert.equal(typeof page.word_count, "number");
    assert.equal(typeof page.median_body_font_size, "number");
    if (page.text_items.length > 0) {
      const sample = page.text_items[0];
      assert.equal(typeof sample.text, "string");
      assert.equal(typeof sample.x, "number");
      assert.equal(typeof sample.y, "number");
      assert.equal(typeof sample.w, "number");
      assert.equal(typeof sample.h, "number");
      assert.equal(typeof sample.fontSize, "number");
    }
  }

  // Exact per-page diff against expected answer key
  const diffs = [];
  for (const exp of expected.pages) {
    const got = result.pageMap.find((p) => p.pdf_page === exp.pdf_page);
    assert.ok(got, `Missing page ${exp.pdf_page}`);
    if (
      got.gate_status !== exp.expected_gate_status ||
      got.printed_label !== exp.expected_printed_label ||
      got.printed_page !== exp.expected_printed_page ||
      got.section_header !== exp.expected_section_header
    ) {
      diffs.push({
        pdf_page: exp.pdf_page,
        expected: {
          gate_status: exp.expected_gate_status,
          printed_label: exp.expected_printed_label,
          printed_page: exp.expected_printed_page,
          section_header: exp.expected_section_header,
        },
        got: {
          gate_status: got.gate_status,
          printed_label: got.printed_label,
          printed_page: got.printed_page,
          section_header: got.section_header,
        },
      });
    }
  }
  assert.deepEqual(diffs, [], `Page map diffs found: ${JSON.stringify(diffs)}`);

  // Verify gate summary buckets match expected sets exactly
  const bucketPages = (status) =>
    result.pageMap.filter((p) => p.gate_status === status).map((p) => p.pdf_page);

  assert.deepEqual(bucketPages("skipped_ad"), expected.gate_summary.skipped_ad);
  assert.deepEqual(
    bucketPages("skipped_promo"),
    expected.gate_summary.skipped_promo
  );
  assert.deepEqual(
    bucketPages("needs_layout"),
    expected.gate_summary.needs_layout
  );
  assert.deepEqual(
    bucketPages("skipped_section"),
    expected.gate_summary.skipped_section
  );
  assert.deepEqual(bucketPages("eligible"), expected.gate_summary.eligible);

  // includeSportPages: true flips pdf 20..24 to eligible without altering ad/promo/needs_layout
  const withSport = await extractAndGateEpaperBuffer(pdfBuffer, {
    includeSportPages: true,
  });
  for (const pNum of [20, 21, 22, 23, 24]) {
    const entry = withSport.pageMap.find((p) => p.pdf_page === pNum);
    assert.equal(
      entry?.gate_status,
      "eligible",
      `pdf ${pNum} should be eligible when includeSportPages=true`
    );
  }
  assert.deepEqual(
    withSport.pageMap
      .filter((p) => p.gate_status === "skipped_ad")
      .map((p) => p.pdf_page),
    [2, 4]
  );
  assert.deepEqual(
    withSport.pageMap
      .filter((p) => p.gate_status === "skipped_promo")
      .map((p) => p.pdf_page),
    [14]
  );
  assert.deepEqual(
    withSport.pageMap
      .filter((p) => p.gate_status === "needs_layout")
      .map((p) => p.pdf_page),
    [1, 3]
  );
});

test("Printed header parser never guesses unparseable headers and gate never skips on word count / font size alone", () => {
  // Note: CaTextItem uses top-down coordinates (y < height * 0.06, fontSize >= 12)
  const unparsed = parsePrintedPageHeader({
    width: 1000,
    height: 1500,
    word_count: 600,
    median_body_font_size: 9.0,
    text_items: [
      { text: "??North-Special", x: 900, y: 30, w: 60, h: 14, fontSize: 13 },
    ],
  });
  assert.equal(unparsed.printed_page, null);
  assert.equal(unparsed.needs_review, true);

  const roman = parsePrintedPageHeader({
    width: 1000,
    height: 1500,
    word_count: 800,
    median_body_font_size: 9.0,
    text_items: [{ text: "II", x: 920, y: 30, w: 18, h: 12, fontSize: 13 }],
  });
  assert.equal(roman.printed_page, "II");
  assert.equal(roman.kind, "roman");
  assert.equal(roman.needs_review, false);

  const jLabel = parsePrintedPageHeader({
    width: 1000,
    height: 1500,
    word_count: 90,
    median_body_font_size: 8.5,
    text_items: [{ text: "J2", x: 920, y: 30, w: 20, h: 12, fontSize: 13 }],
  });
  assert.equal(jLabel.kind, "j_label");
  assert.equal(jLabel.printed_label, "J2");
  assert.equal(jLabel.printed_page, null);

  // Numeric-only failure becomes needs_layout (never skipped_ad / skipped_promo / skipped_section)
  const gated = applyGateRules([
    {
      pdf_page: 1,
      width: 1000,
      height: 1500,
      aspect_ratio: 0.667,
      word_count: 500,
      median_body_font_size: 9.0,
      printed_label: "1",
      printed_page: 1,
      section_header: "News",
      top_headlines: [],
      gate_status: "eligible",
      gate_reason: "",
      header_kind: "arabic",
      header_needs_review: false,
    },
    {
      pdf_page: 2,
      width: 1000,
      height: 1500,
      aspect_ratio: 0.667,
      word_count: 42,
      median_body_font_size: 5.2,
      printed_label: "2",
      printed_page: 2,
      section_header: "News",
      top_headlines: [],
      gate_status: "eligible",
      gate_reason: "",
      header_kind: "arabic",
      header_needs_review: false,
    },
  ]);

  assert.equal(gated[0].gate_status, "eligible");
  assert.equal(gated[1].gate_status, "needs_layout");
});

test("Stage A SQLite schema, 21-value block_type enum, lease expiry -> paused, and upsert idempotency", async () => {
  const db = getDb();

  const expectedBlocks = [
    "article",
    "editorial",
    "column",
    "interview",
    "feature",
    "explainer",
    "brief",
    "letter",
    "cartoon",
    "photo",
    "index",
    "in_brief",
    "ad",
    "notice",
    "tender",
    "classified",
    "weather",
    "quiz",
    "puzzle",
    "table",
    "unknown",
  ];
  assert.deepEqual([...CA_BLOCK_TYPES], expectedBlocks);

  const jobCols = db
    .prepare("PRAGMA table_info(ca_ingestion_jobs)")
    .all()
    .map((c) => c.name);
  for (const col of [
    "id",
    "user_id",
    "status",
    "current_stage",
    "lease_expires_at",
    "heartbeat_at",
    "page_map_json",
    "options_json",
    "stage_timings_json",
    "error_message",
  ]) {
    assert.ok(jobCols.includes(col), `ca_ingestion_jobs missing column ${col}`);
  }

  const clipCols = db
    .prepare("PRAGMA table_info(ca_clippings)")
    .all()
    .map((c) => c.name);
  for (const col of [
    "id",
    "user_id",
    "job_id",
    "pdf_page",
    "printed_page",
    "order_on_page",
    "block_type",
    "bbox_json",
    "headline",
    "raw_text",
    "text_source",
    "repair_log_json",
    "needs_review",
    "importance_tier",
    "importance_score",
    "importance_source",
    "importance_reason",
    "user_importance_override",
  ]) {
    assert.ok(clipCols.includes(col), `ca_clippings missing column ${col}`);
  }

  const job = await createCaIngestionJob({
    userId: LOCAL_GUEST_USER_ID,
    fileName: "sample.pdf",
    pageMap: [
      {
        pdf_page: 5,
        width: 1000,
        height: 1500,
        aspect_ratio: 0.667,
        word_count: 1500,
        median_body_font_size: 9.0,
        printed_label: "1",
        printed_page: 1,
        section_header: null,
        top_headlines: ["Test headline"],
        gate_status: "eligible",
        gate_reason: "eligible",
      },
      {
        pdf_page: 6,
        width: 1000,
        height: 1500,
        aspect_ratio: 0.667,
        word_count: 1400,
        median_body_font_size: 9.0,
        printed_label: "2",
        printed_page: 2,
        section_header: "News",
        top_headlines: ["Second headline"],
        gate_status: "eligible",
        gate_reason: "eligible",
      },
    ],
  });

  // Upsert retry on UNIQUE(job_id, pdf_page, order_on_page) updates instead of duplicating
  await upsertCaClippings({
    jobId: job.id,
    userId: LOCAL_GUEST_USER_ID,
    clippings: [
      {
        pdf_page: 5,
        printed_page: "1",
        order_on_page: 1,
        block_type: "article",
        bbox: { ymin: 100, xmin: 100, ymax: 300, xmax: 500 },
        headline: "Initial headline",
        raw_text: "Initial text",
        text_source: "native",
        needs_review: false,
      },
    ],
  });
  await upsertCaClippings({
    jobId: job.id,
    userId: LOCAL_GUEST_USER_ID,
    clippings: [
      {
        pdf_page: 5,
        printed_page: "1",
        order_on_page: 1,
        block_type: "editorial",
        bbox: { ymin: 100, xmin: 100, ymax: 300, xmax: 500 },
        headline: "Updated headline",
        raw_text: "Updated text",
        text_source: "native",
        needs_review: true,
      },
    ],
  });

  const clipsAfterRetry = await listCaClippings(job.id, LOCAL_GUEST_USER_ID);
  assert.equal(clipsAfterRetry.length, 1);
  assert.equal(clipsAfterRetry[0].headline, "Updated headline");
  assert.equal(clipsAfterRetry[0].block_type, "editorial");
  assert.equal(clipsAfterRetry[0].needs_review, true);

  // Lease acquisition + expiry -> paused (never stuck running) + resume -> complete
  const t0 = Date.UTC(2026, 11, 18, 10, 0, 0);
  const step1 = await stepCaIngestionJob({
    jobId: job.id,
    userId: LOCAL_GUEST_USER_ID,
    batchSize: 1,
    leaseDurationMs: 5000,
    nowMs: t0,
  });
  assert.equal(step1.job.status, "running");
  assert.ok(step1.job.lease_expires_at);
  assert.ok(step1.job.heartbeat_at);

  const expired = await reconcileExpiredJobLease(
    job.id,
    new Date(t0 + 6000).toISOString()
  );
  assert.equal(expired, true);
  const pausedJob = await getCaIngestionJob(job.id, LOCAL_GUEST_USER_ID);
  assert.equal(pausedJob?.status, "paused");
  assert.equal(pausedJob?.lease_expires_at, null);

  // Resume from paused and finish remaining batch
  const step2 = await stepCaIngestionJob({
    jobId: job.id,
    userId: LOCAL_GUEST_USER_ID,
    batchSize: 1,
    leaseDurationMs: 5000,
    nowMs: t0 + 7000,
    resume: true,
  });
  assert.equal(step2.job.status, "completed");

  // Pausing or cancelling a running/paused job works, and completed job rejects cancel with CaJobStoreError
  await assert.rejects(
    () => cancelCaIngestionJob(job.id, LOCAL_GUEST_USER_ID),
    (err) => err instanceof CaJobStoreError
  );

  // Pause & Cancel lifecycle on a second job
  const job2 = await createCaIngestionJob({
    userId: LOCAL_GUEST_USER_ID,
    fileName: "sample2.pdf",
    pageMap: job.page_map,
  });
  await stepCaIngestionJob({
    jobId: job2.id,
    userId: LOCAL_GUEST_USER_ID,
    batchSize: 1,
    nowMs: t0,
  });
  const paused2 = await pauseCaIngestionJob(job2.id, LOCAL_GUEST_USER_ID, t0 + 1000);
  assert.equal(paused2.status, "paused");
  const cancelled2 = await cancelCaIngestionJob(
    job2.id,
    LOCAL_GUEST_USER_ID,
    t0 + 2000
  );
  assert.equal(cancelled2.status, "cancelled");

  assert.ok(
    (await listCaIngestionJobs(LOCAL_GUEST_USER_ID)).some((j) => j.id === job.id)
  );
});

test("Stage A API endpoints (/api/ca/jobs, /[id], /step, /pause, /cancel) enforce rules and process fixture batches", async () => {
  const subject = await createSubject({
    title: "CA Test Subject",
    objective: "Daily Current Affairs Digest",
    domain_category: "legal",
    syllabus_text: "Polity, Economy, International Relations",
    user_id: LOCAL_GUEST_USER_ID,
  });

  // Path traversal rejected
  const badPathReq = new NextRequest("http://localhost/api/ca/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subjectId: subject.id,
      filePath: "../../package.json",
    }),
  });
  const badPathRes = await jobsCollectionRoute.POST(badPathReq);
  assert.equal(badPathRes.status, 400);

  // Create job from fixture PDF via POST /api/ca/jobs
  const createReq = new NextRequest("http://localhost/api/ca/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subjectId: subject.id,
      filePath:
        "tests/fixtures/epaper/The_Hindu_EPaper-NorthIndia_2026-12-18.pdf",
      includeSportPages: false,
    }),
  });
  const createRes = await jobsCollectionRoute.POST(createReq);
  assert.equal(createRes.status, 201);
  const createdData = await createRes.json();
  assert.equal(createdData.job.status, "queued");
  assert.equal(createdData.pageMap.length, 25);

  const jobId = createdData.job.id;

  // Step 1 batch via POST /api/ca/jobs/[id]/step
  const stepReq = new NextRequest(`http://localhost/api/ca/jobs/${jobId}/step`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ batchSize: 3 }),
  });
  const stepRes = await jobStepRoute.POST(stepReq, {
    params: Promise.resolve({ id: jobId }),
  });
  assert.equal(stepRes.status, 200);
  const stepData = await stepRes.json();
  assert.equal(stepData.job.status, "running");
  assert.ok(stepData.job.heartbeat_at);

  // Poll via GET /api/ca/jobs/[id]
  const getReq = new NextRequest(`http://localhost/api/ca/jobs/${jobId}`, {
    method: "GET",
  });
  const getRes = await jobDetailRoute.GET(getReq, {
    params: Promise.resolve({ id: jobId }),
  });
  assert.equal(getRes.status, 200);
  const getData = await getRes.json();
  assert.equal(getData.job.id, jobId);
  assert.equal(getData.pageMap.length, 25);

  // Expire lease in DB and verify GET reconciles running -> paused
  getDb()
    .prepare("UPDATE ca_ingestion_jobs SET lease_expires_at = ? WHERE id = ?")
    .run("2020-01-01T00:00:00.000Z", jobId);
  const expiredGetRes = await jobDetailRoute.GET(
    new NextRequest(`http://localhost/api/ca/jobs/${jobId}`, { method: "GET" }),
    { params: Promise.resolve({ id: jobId }) }
  );
  assert.equal(expiredGetRes.status, 200);
  const expiredGetData = await expiredGetRes.json();
  assert.equal(expiredGetData.job.status, "paused");

  // Resume step -> Pause -> Cancel endpoints
  const resumeRes = await jobStepRoute.POST(
    new NextRequest(`http://localhost/api/ca/jobs/${jobId}/step`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batchSize: 3, resume: true }),
    }),
    { params: Promise.resolve({ id: jobId }) }
  );
  assert.equal(resumeRes.status, 200);
  const resumeData = await resumeRes.json();
  assert.equal(resumeData.job.status, "running");

  const pauseRes = await jobPauseRoute.POST(
    new NextRequest(`http://localhost/api/ca/jobs/${jobId}/pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ id: jobId }) }
  );
  assert.equal(pauseRes.status, 200);
  const pauseData = await pauseRes.json();
  assert.equal(pauseData.job.status, "paused");

  const cancelRes = await jobCancelRoute.POST(
    new NextRequest(`http://localhost/api/ca/jobs/${jobId}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ id: jobId }) }
  );
  assert.equal(cancelRes.status, 200);
  const cancelData = await cancelRes.json();
  assert.equal(cancelData.job.status, "cancelled");
});
