import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

// Register an in-process TypeScript transpiler + extensionless relative resolver
// so `node --test lib/__tests__/progress.test.mjs` runs our .ts modules directly.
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
  clamp01,
  getChunkStudyWeight,
  computeMaterialProgress,
  computeSubjectProgress,
} = await import("../progress.ts");

function makeMaterial(overrides = {}) {
  return {
    id: "mat-1",
    subject_id: "subj-1",
    title: "Constitutional Law Notes",
    source_type: "pdf",
    file_name: "conlaw.pdf",
    source_ref: null,
    video_progress: null,
    chunk_count: 0,
    is_active: true,
    language_mode: "bilingual",
    encoding_status: "clean",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeChunk(overrides = {}) {
  return {
    id: "chunk-1",
    subject_id: "subj-1",
    source_id: "mat-1",
    material_id: "mat-1",
    chapter_title: "Chapter 1",
    topic_title: "Topic 1",
    order_index: 0,
    content_markdown: "Sample study text",
    status: "unopened",
    scroll_progress: 0,
    last_read_at: null,
    ...overrides,
  };
}

function makeVideoState(overrides = {}) {
  return {
    material_id: "vid-1",
    subject_id: "subj-1",
    video_id: "dQw4w9WgXcQ",
    video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    duration_sec: 600,
    last_position_sec: 0,
    max_position_sec: 0,
    watched_ranges: [],
    watched_seconds: 0,
    watch_percent: 0,
    completed: false,
    playback_rate: 1,
    last_watched_at: null,
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function assertNoNaNs(obj, prefix = "summary") {
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "number") {
      assert.ok(
        Number.isFinite(val),
        `Expected ${prefix}.${key} to be finite, got ${val}`
      );
    } else if (val && typeof val === "object" && !Array.isArray(val)) {
      assertNoNaNs(val, `${prefix}.${key}`);
    }
  }
}

test("clamp01 handles bounds, finite numbers, and non-finite inputs", () => {
  assert.equal(clamp01(-0.5), 0);
  assert.equal(clamp01(0), 0);
  assert.equal(clamp01(0.42), 0.42);
  assert.equal(clamp01(1), 1);
  assert.equal(clamp01(3.14), 1);
  assert.equal(clamp01(Number.NaN), 0);
  assert.equal(clamp01(Number.POSITIVE_INFINITY), 0);
  assert.equal(clamp01(Number.NEGATIVE_INFINITY), 0);
});

test("computeSubjectProgress handles empty inputs and zero duration_sec with zero NaNs", () => {
  const emptySummary = computeSubjectProgress([], [], []);
  assertNoNaNs(emptySummary);
  assert.deepEqual(emptySummary, {
    totalChunks: 0,
    verifiedChunks: 0,
    consumedChunks: 0,
    inProgressChunks: 0,
    needsReviewChunks: 0,
    unopenedChunks: 0,
    studyPercent: 0,
    verifiedPercent: 0,
    supposedlyConsumedPercent: 0,
    readingInProgressPercent: 0,
    needsReviewPercent: 0,
    unopenedPercent: 0,
    videoCount: 0,
    videoWatchedSec: 0,
    videoTotalSec: 0,
    videoWatchPercent: 0,
    perMaterial: {},
  });

  const zeroDurationVideo = makeMaterial({
    id: "vid-zero",
    title: "Pending Video",
    source_type: "youtube",
  });
  const zeroVideoSummary = computeSubjectProgress(
    [],
    [zeroDurationVideo],
    [
      makeVideoState({
        material_id: "vid-zero",
        duration_sec: 0,
        watched_seconds: 120,
      }),
    ]
  );
  assertNoNaNs(zeroVideoSummary);
  assert.equal(zeroVideoSummary.studyPercent, 0);
  assert.equal(zeroVideoSummary.verifiedPercent, 0);
  assert.equal(zeroVideoSummary.videoCount, 1);
  assert.equal(zeroVideoSummary.videoTotalSec, 0);
  assert.equal(zeroVideoSummary.videoWatchPercent, 0);
  assert.equal(zeroVideoSummary.perMaterial["vid-zero"].studyPercent, 0);
});

test("mixed chunk statuses clamp in_progress scroll_progress cleanly", () => {
  assert.equal(
    getChunkStudyWeight({ status: "in_progress", scroll_progress: 0.01 }),
    0.05
  );
  assert.equal(
    getChunkStudyWeight({ status: "in_progress", scroll_progress: 0.99 }),
    0.95
  );
  assert.equal(
    getChunkStudyWeight({ status: "in_progress", scroll_progress: Number.NaN }),
    0.05
  );
  assert.equal(
    getChunkStudyWeight({ status: "needs_review", scroll_progress: 0.1 }),
    1
  );
  assert.equal(
    getChunkStudyWeight({ status: "unopened", scroll_progress: 0.8 }),
    0
  );

  const pdfMat = makeMaterial({ id: "pdf-1", title: "Evidence Act" });
  const chunks = [
    makeChunk({ id: "c1", source_id: "pdf-1", material_id: "pdf-1", status: "verified", scroll_progress: 1 }),
    makeChunk({ id: "c2", source_id: "pdf-1", material_id: "pdf-1", status: "supposedly_consumed", scroll_progress: 1 }),
    makeChunk({ id: "c3", source_id: "pdf-1", material_id: "pdf-1", status: "needs_review", scroll_progress: 0.2 }),
    makeChunk({ id: "c4", source_id: "pdf-1", material_id: "pdf-1", status: "in_progress", scroll_progress: 0.0 }),
    makeChunk({ id: "c5", source_id: "pdf-1", material_id: "pdf-1", status: "in_progress", scroll_progress: 1.5 }),
    makeChunk({ id: "c6", source_id: "pdf-1", material_id: "pdf-1", status: "unopened", scroll_progress: 0 }),
  ];

  // Weights: 1 + 1 + 1 + 0.05 + 0.95 + 0 = 4.0 / 6 = 66.666...% -> 67%
  const summary = computeSubjectProgress(chunks, [pdfMat]);
  assertNoNaNs(summary);
  assert.equal(summary.totalChunks, 6);
  assert.equal(summary.verifiedChunks, 1);
  assert.equal(summary.consumedChunks, 1);
  assert.equal(summary.needsReviewChunks, 1);
  assert.equal(summary.inProgressChunks, 2);
  assert.equal(summary.unopenedChunks, 1);
  assert.equal(summary.studyPercent, 67);
  assert.equal(summary.verifiedPercent, 17);
  assert.equal(summary.supposedlyConsumedPercent, 17);
  assert.equal(summary.readingInProgressPercent, 33);
  assert.equal(summary.needsReviewPercent, 17);
  assert.equal(summary.unopenedPercent, 17);
});

test("strictly separates Study Progress % from Verified Mastery %", () => {
  const mat = makeMaterial({ id: "pdf-honesty" });
  const chunks = [
    makeChunk({ id: "c1", source_id: "pdf-honesty", material_id: "pdf-honesty", status: "supposedly_consumed" }),
    makeChunk({ id: "c2", source_id: "pdf-honesty", material_id: "pdf-honesty", status: "supposedly_consumed" }),
    makeChunk({ id: "c3", source_id: "pdf-honesty", material_id: "pdf-honesty", status: "needs_review" }),
    makeChunk({ id: "c4", source_id: "pdf-honesty", material_id: "pdf-honesty", status: "verified" }),
  ];

  const summary = computeSubjectProgress(chunks, [mat]);
  assert.equal(summary.studyPercent, 100);
  assert.equal(summary.verifiedPercent, 25);
  assert.equal(summary.supposedlyConsumedPercent, 50);
  assert.equal(summary.needsReviewPercent, 25);
  assert.equal(summary.unopenedPercent, 0);
});

test("captionless YouTube video with 1 unopened placeholder chunk advances immediately", () => {
  const ytMat = makeMaterial({
    id: "yt-captionless",
    title: "Lecture Without Captions",
    source_type: "youtube",
  });
  const placeholderChunk = makeChunk({
    id: "yt-c1",
    source_id: "yt-captionless",
    material_id: "yt-captionless",
    status: "unopened",
    scroll_progress: 0,
  });
  const videoState = makeVideoState({
    material_id: "yt-captionless",
    duration_sec: 1000,
    watched_seconds: 600,
    last_position_sec: 600,
    watch_percent: 60,
  });

  const summary = computeSubjectProgress([placeholderChunk], [ytMat], [videoState]);
  assertNoNaNs(summary);
  assert.equal(summary.studyPercent, 60);
  assert.equal(summary.verifiedPercent, 0);
  assert.equal(summary.videoCount, 1);
  assert.equal(summary.videoWatchedSec, 600);
  assert.equal(summary.videoTotalSec, 1000);
  assert.equal(summary.videoWatchPercent, 60);
  assert.equal(summary.perMaterial["yt-captionless"].isVideo, true);
  assert.equal(summary.perMaterial["yt-captionless"].studyPercent, 60);
  assert.equal(summary.perMaterial["yt-captionless"].lastPositionSec, 600);
});

test("captioned YouTube video blends chunk reading and video watch coverage 50/50", () => {
  const ytMat = makeMaterial({
    id: "yt-captioned",
    title: "Captioned Lecture",
    source_type: "youtube",
    video_progress: makeVideoState({
      material_id: "yt-captioned",
      duration_sec: 1000,
      watched_seconds: 100, // stale embedded state, should be overridden by live videoStates
    }),
  });
  const chunks = [
    makeChunk({ id: "c1", source_id: "yt-captioned", material_id: "yt-captioned", status: "verified" }),
    makeChunk({ id: "c2", source_id: "yt-captioned", material_id: "yt-captioned", status: "verified" }),
    makeChunk({ id: "c3", source_id: "yt-captioned", material_id: "yt-captioned", status: "unopened" }),
    makeChunk({ id: "c4", source_id: "yt-captioned", material_id: "yt-captioned", status: "unopened" }),
  ];
  const liveVideoState = makeVideoState({
    material_id: "yt-captioned",
    duration_sec: 1000,
    watched_seconds: 200, // 0.2 ratio
    last_position_sec: 200,
  });

  // chunkStudyRatio = 0.5, videoWatchRatio = 0.2 -> blended = 0.35 -> 35%
  const summary = computeSubjectProgress(chunks, [ytMat], [liveVideoState]);
  assertNoNaNs(summary);
  assert.equal(summary.studyPercent, 35);
  assert.equal(summary.verifiedPercent, 50);
  assert.equal(summary.videoWatchPercent, 20);
  assert.equal(summary.perMaterial["yt-captioned"].studyPercent, 35);
  assert.equal(summary.perMaterial["yt-captioned"].verifiedPercent, 50);

  // Embedded material.video_progress fallback works when videoStates is omitted
  const matFallback = computeMaterialProgress(ytMat, chunks);
  // 0.5 * 0.5 + 0.5 * 0.1 = 0.30 -> 30%
  assert.equal(matFallback.studyPercent, 30);
});

test("computes perMaterial summaries and collects orphan chunks under __other__", () => {
  const pdfMat = makeMaterial({ id: "mat-pdf", title: "Textbook" });
  const ytMat = makeMaterial({
    id: "mat-yt",
    title: "Video Summary",
    source_type: "youtube",
  });
  const emptyMat = makeMaterial({
    id: "mat-empty",
    title: "Empty Handout",
    source_type: "doc",
  });

  const chunks = [
    makeChunk({ id: "p1", source_id: "mat-pdf", material_id: "mat-pdf", status: "verified" }),
    makeChunk({ id: "p2", source_id: "mat-pdf", material_id: "mat-pdf", status: "unopened" }),
    makeChunk({ id: "y1", source_id: "mat-yt", material_id: "mat-yt", status: "unopened" }),
    makeChunk({ id: "o1", source_id: "deleted-source", material_id: null, status: "supposedly_consumed" }),
  ];

  const ytState = makeVideoState({
    material_id: "mat-yt",
    duration_sec: 400,
    watched_seconds: 400, // 100% watched captionless video
  });

  const summary = computeSubjectProgress(
    chunks,
    [pdfMat, ytMat, emptyMat],
    [ytState]
  );

  assertNoNaNs(summary);
  // Weights: mat-pdf (2 chunks, 0.5 study), mat-yt (1 chunk, 1.0 study), mat-empty (0), __other__ (1 chunk, 1.0 study)
  // Total weighted = (0.5 * 2 + 1.0 * 1 + 1.0 * 1) / 4 = 3 / 4 = 75%
  assert.equal(summary.studyPercent, 75);
  assert.equal(summary.verifiedPercent, 25);
  assert.equal(summary.totalChunks, 4);

  assert.ok(summary.perMaterial["mat-pdf"]);
  assert.equal(summary.perMaterial["mat-pdf"].studyPercent, 50);
  assert.equal(summary.perMaterial["mat-pdf"].verifiedPercent, 50);

  assert.ok(summary.perMaterial["mat-yt"]);
  assert.equal(summary.perMaterial["mat-yt"].studyPercent, 100);
  assert.equal(summary.perMaterial["mat-yt"].videoWatchPercent, 100);

  assert.ok(summary.perMaterial["mat-empty"]);
  assert.equal(summary.perMaterial["mat-empty"].studyPercent, 0);
  assert.equal(summary.perMaterial["mat-empty"].totalChunks, 0);

  assert.ok(summary.perMaterial["__other__"]);
  assert.equal(summary.perMaterial["__other__"].title, "Other Materials");
  assert.equal(summary.perMaterial["__other__"].totalChunks, 1);
  assert.equal(summary.perMaterial["__other__"].consumedChunks, 1);
  assert.equal(summary.perMaterial["__other__"].studyPercent, 100);
  assert.equal(summary.perMaterial["__other__"].verifiedPercent, 0);

  // Determinism check
  const secondRun = computeSubjectProgress(
    chunks,
    [pdfMat, ytMat, emptyMat],
    [ytState]
  );
  assert.deepEqual(secondRun, summary);
});
