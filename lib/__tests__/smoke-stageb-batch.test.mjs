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
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "phase7-smoke-3-stageb-"));

function resolveLocal(base) {
  for (const c of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, "index.ts"),
    path.join(base, "index.js"),
  ]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return pathToFileURL(c).href;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const url = resolveLocal(path.join(ROOT_DIR, specifier.slice(2)));
      if (url) return { url, shortCircuit: true };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const url = resolveLocal(
        path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
      );
      if (url) return { url, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const transpiled = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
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

process.env.DISABLE_DB_AUTO_BACKUP = "true";
process.chdir(TEMP_DIR);
const { getDb, LOCAL_GUEST_USER_ID } = await import("../db.ts");
getDb();
process.chdir(ROOT_DIR);

const { extractAndGateEpaperBuffer } = await import("../current-affairs/epaper-gate.ts");
const { createCaIngestionJob, getCaIngestionJob, listCaClippings } = await import(
  "../current-affairs/epaper-store.ts"
);
const { repairLigatures, runStageBBatch } = await import(
  "../current-affairs/epaper-layout.ts"
);
const { EPAPER_WORD_SET } = await import("../current-affairs/epaper-words.ts");

const FIXTURE_PDF_PATH = path.join(
  ROOT_DIR,
  "tests/fixtures/epaper/The_Hindu_EPaper-NorthIndia_2026-12-18.pdf"
);

after(() => {
  try {
    getDb().close();
  } catch {
    // ignore
  }
  try {
    process.chdir(ORIG_CWD);
  } catch {
    // ignore
  }
  try {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

test("Smoke 3: One Phase 6.10 Stage B batch (3 pages) on Hindu fixture binds text, repairs ligatures safely, and pauses on 429", async () => {
  // 1. Dictionary-verified ligature repairs never mutate valid words
  const sample = repairLigatures(
    "The fiscal decit caused a conict inside the oce and kept deficit, conflict, office untouched.",
    EPAPER_WORD_SET
  );
  assert.ok(sample.repairs.some((r) => r.from === "decit" && r.to === "deficit"));
  assert.ok(sample.repairs.some((r) => r.from === "conict" && r.to === "conflict"));
  assert.ok(sample.repairs.some((r) => r.from === "oce" && r.to === "office"));
  assert.equal(sample.repairs.length, 3);

  // 2. Gate real Hindu fixture and take first 3 eligible pages (pdf 5, 6, 7)
  const pdfBuffer = fs.readFileSync(FIXTURE_PDF_PATH);
  const gated = await extractAndGateEpaperBuffer(pdfBuffer, {
    includeSportPages: false,
  });
  const batchPages = gated.pages
    .filter((p) => p.gate_status === "eligible")
    .slice(0, 3);
  assert.deepEqual(
    batchPages.map((p) => p.pdf_page),
    [5, 6, 7]
  );

  const job = await createCaIngestionJob({
    userId: LOCAL_GUEST_USER_ID,
    fileName: "The_Hindu_EPaper-NorthIndia_2026-12-18.pdf",
    pageMap: gated.pageMap,
    options: { includeSportPages: false, trackName: "NLSAT-LLB 2027" },
    gateMs: gated.gateMs,
  });

  // 3. Forced 429 pauses the job and writes ZERO importance values
  const rateLimited = await runStageBBatch({
    jobId: job.id,
    userId: LOCAL_GUEST_USER_ID,
    pages: batchPages,
    trackName: "NLSAT-LLB 2027",
    visionCallFn: async () => {
      const err = new Error("RESOURCE_EXHAUSTED: 429 Too Many Requests");
      err.status = 429;
      throw err;
    },
  });
  assert.equal(rateLimited.paused, true);
  assert.equal(rateLimited.status, "paused_rate_limit");
  assert.equal((await getCaIngestionJob(job.id, LOCAL_GUEST_USER_ID))?.status, "paused");
  assert.equal((await listCaClippings(job.id, LOCAL_GUEST_USER_ID)).length, 0);

  // 4. Successful Stage B 3-page batch (injectable deterministic layout on real Hindu text items)
  const okRes = await runStageBBatch({
    jobId: job.id,
    userId: LOCAL_GUEST_USER_ID,
    pages: batchPages,
    trackName: "NLSAT-LLB 2027",
    visionCallFn: async ({ pages }) =>
      pages.map((p) => ({
        pdf_page: p.pdf_page,
        blocks: [
          {
            order_on_page: 1,
            block_type: "article",
            headline: p.top_headlines[0] ?? null,
            bbox: { ymin: 0, xmin: 0, ymax: 1000, xmax: 1000 },
            importance_tier: "must_know",
            importance_score: 0.9,
            importance_reason: "Relevant to NLSAT constitutional & current affairs",
            continuation_markers:
              p.pdf_page === 5 ? ["CONTINUED ON » PAGE 10"] : [],
          },
          {
            order_on_page: 2,
            block_type: "ad",
            headline: "Commercial Ad",
            bbox: { ymin: 900, xmin: 800, ymax: 1000, xmax: 1000 },
            importance_tier: "must_know", // must be stripped to null for non-article types
            importance_score: 0.95,
          },
        ],
      })),
  });
  assert.equal(okRes.status, "ok");
  assert.equal(okRes.clippings.length, 6);
  for (const clip of okRes.clippings) {
    if (clip.block_type === "ad") {
      assert.equal(clip.importance_tier, null);
      assert.equal(clip.importance_score, null);
      assert.equal(clip.importance_source, null);
    } else {
      assert.equal(clip.importance_tier, "must_know");
      assert.equal(clip.importance_source, "ai");
      assert.ok((clip.raw_text || "").length > 50, "Bound native text must be populated");
    }
  }
});
