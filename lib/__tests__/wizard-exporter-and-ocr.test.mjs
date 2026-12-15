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
          jsx: ts.JsxEmit.ReactJSX,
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

const { getDb } = await import("../db.ts");
const { extractCleanUrlDocument, formatCleanGeminiWarning } = await import(
  "../exam/url-extractor.ts"
);
const { scoutExamBlueprintBundle } = await import(
  "../agents/official-exam-scout.ts"
);
const { getExamCatalogEntryBySlug } = await import("../exam/catalog.ts");
const { buildHorizonRetentionPlan } = await import("../exam/horizon-retention.ts");
const {
  buildWizardAuditSnapshot,
  formatWizardAuditMarkdown,
  buildSliceAuditData,
  formatSliceMarkdown,
  buildPrintableBlueprintHtml,
  computeCatalogDiffs,
} = await import("../../components/exam/WizardBlueprintExporter.tsx");

const createdCacheKeys = [];

after(() => {
  const db = getDb();
  const del = db.prepare("DELETE FROM exam_scout_cache WHERE cache_key = ?");
  db.transaction(() => {
    for (const key of createdCacheKeys) {
      del.run(key);
    }
  })();
});

test("extractCleanUrlDocument triggers Gemini PDF OCR when < 120 selectable chars returned and handles 429 cleanly", async () => {
  const fakePdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n", "latin1");
  const mockFetch = async () =>
    new Response(fakePdfBytes, {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": 'inline; filename="Notification-LLB-Hons.-Programme.pdf"',
      },
    });

  const aiCalls = [];
  const doc = await extractCleanUrlDocument(
    "https://93.184.216.34/Notification-LLB-Hons.-Programme.pdf",
    {
      fetchImpl: mockFetch,
      pdfExtractor: async () => {
        throw new Error("No selectable text was found in this PDF.");
      },
      aiClientFactory: () => ({
        models: {
          generateContent: async (req) => {
            aiCalls.push(req);
            assert.equal(req.config?.httpOptions?.retryOptions?.attempts, 1);
            const parts = req.contents?.[0]?.parts ?? [];
            assert.equal(parts[0]?.inlineData?.mimeType, "application/pdf");
            assert.ok(typeof parts[0]?.inlineData?.data === "string" && parts[0].inlineData.data.length > 0);
            if (req.model === "gemini-4-hydrogen") {
              throw new Error(
                '{"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED"}}'
              );
            }
            return {
              text: "NLSAT-LLB 2027 Examination Date: 2027-04-25. Application Deadline: 2027-03-23. Duration: 150 minutes. Part A: 75 MCQs (+1 correct, -0.25 wrong, -0.25 unanswered). Part B: 75 marks subjective.",
            };
          },
        },
      }),
    }
  );

  assert.equal(aiCalls.length, 2);
  assert.equal(aiCalls[0].model, "gemini-4-hydrogen");
  assert.equal(aiCalls[1].model, "gemini-3.5-flash-lite");
  assert.equal(doc.contentType, "pdf");
  assert.equal(doc.ocrUsed, true);
  assert.equal(doc.ocrModel, "gemini-3.5-flash-lite");
  assert.ok(doc.text.includes("2027-04-25"));
  assert.equal(doc.warning, null);

  // When both models hit 429, warning is concise human text (no raw JSON dump)
  const docQuotaExhausted = await extractCleanUrlDocument(
    "https://93.184.216.34/Scanned.pdf",
    {
      fetchImpl: mockFetch,
      pdfExtractor: async () => "Short",
      aiClientFactory: () => ({
        models: {
          generateContent: async () => {
            throw new Error(
              '{"error":{"code":429,"message":"You exceeded your quota","status":"RESOURCE_EXHAUSTED"}}'
            );
          },
        },
      }),
    }
  );
  assert.equal(docQuotaExhausted.ocrUsed, false);
  assert.ok(docQuotaExhausted.warning);
  assert.ok(!docQuotaExhausted.warning.includes('"RESOURCE_EXHAUSTED"'));
  assert.ok(!docQuotaExhausted.warning.includes('{"error"'));

  // Selectable >= 120 chars skips OCR completely
  let ocrInvoked = false;
  const docNative = await extractCleanUrlDocument(
    "https://93.184.216.34/Native.pdf",
    {
      fetchImpl: mockFetch,
      pdfExtractor: async () =>
        "National Law School Admission Test NLSAT-LLB 2027 Official Syllabus and Comprehensive Examination Guidelines exceeding 120 characters comfortably.",
      pdfOcrExtractor: async () => {
        ocrInvoked = true;
        return { text: "should not run", model: "gemini-4-hydrogen" };
      },
    }
  );
  assert.equal(ocrInvoked, false);
  assert.equal(docNative.ocrUsed, false);

  const sanitized = formatCleanGeminiWarning(
    new Error('{"error":{"code":429,"message":"Quota exceeded"}}'),
    "Gemini API quota reached — kept verified catalog rules intact"
  );
  assert.equal(sanitized, "Gemini API quota reached — kept verified catalog rules intact");
});

test("scoutExamBlueprintBundle tries gemini-3.5-flash-lite on 429 and protects verified NLSAT catalog rules on fallback", async () => {
  const triedModels = [];
  const noisyHtml = `
    <html>
      <body>
        <main>
          <h1>NLSIU Admissions Portal</h1>
          <p>PhD &amp; Research Degree Program: -0.50 marks negative marking applies for incorrect responses in PhD test.</p>
          <p>NLSAT-LLB 2027 Examination Date: 25 April 2027. Application Deadline: 23 March 2027.</p>
        </main>
      </body>
    </html>
  `;

  const bundle = await scoutExamBlueprintBundle({
    examName: "NLSAT-LLB (3-Year LL.B. Honours)",
    catalogSlug: "nlsat-llb",
    officialUrls: ["https://93.184.216.34/admissions/"],
    forceRefresh: true,
    nowDate: "2026-12-16",
    fetchImpl: async () =>
      new Response(noisyHtml, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    aiClientFactory: () => ({
      models: {
        generateContent: async (req) => {
          triedModels.push(req.model);
          throw new Error(
            '{"error":{"code":429,"message":"Resource has been exhausted","status":"RESOURCE_EXHAUSTED"}}'
          );
        },
      },
    }),
  });

  createdCacheKeys.push(bundle.cacheKey);

  // Must have tried primary + fallback model cleanly
  assert.deepEqual(triedModels, ["gemini-4-hydrogen", "gemini-3.5-flash-lite"]);

  // Clean warning without raw JSON stack
  assert.ok(bundle.warnings.some((w) => /quota reached|verified catalog/i.test(w)));
  assert.ok(bundle.warnings.every((w) => !w.includes('{"error"')));

  // Verified NLSAT catalog stages & sections MUST remain intact (NOT overwritten with -0.50!)
  assert.equal(bundle.stages.length, 1);
  assert.equal(bundle.stages[0].durationMinutes, 150);
  const partASections = bundle.stages[0].sections.filter((s) =>
    s.sectionKey.startsWith("part-a-")
  );
  assert.equal(partASections.length, 3);
  for (const sec of partASections) {
    assert.equal(sec.correctMarks, 1);
    assert.equal(sec.wrongPenalty, 0.25);
    assert.equal(sec.blankPenalty, 0.25);
  }
  const partBSections = bundle.stages[0].sections.filter((s) =>
    s.sectionKey.startsWith("part-b-")
  );
  assert.equal(partBSections.length, 2);
  for (const sec of partBSections) {
    assert.equal(sec.wrongPenalty, 0);
    assert.equal(sec.blankPenalty, 0);
  }

  // Must record extractionDiagnostics and avoid poisoning 7-day cache on 429 failure
  assert.ok(Array.isArray(bundle.extractionDiagnostics));
  assert.equal(bundle.extractionDiagnostics.length, 1);
  assert.equal(bundle.extractionDiagnostics[0].kind, "html");
  const db = getDb();
  const cachedRow = db
    .prepare("SELECT cache_key FROM exam_scout_cache WHERE cache_key = ?")
    .get(bundle.cacheKey);
  assert.equal(cachedRow, undefined);

  // Even if a pre-6.5.2 poisoned cache row exists at the exact cacheKey, skip it cleanly
  db.prepare(
    `INSERT OR REPLACE INTO exam_scout_cache (cache_key, exam_name, payload_json, sources_json, created_at, expires_at)
     VALUES (?, ?, ?, '[]', '2026-12-15T20:00:00.000Z', '2099-01-01T00:00:00.000Z')`
  ).run(
    bundle.cacheKey,
    bundle.examName,
    JSON.stringify({
      examName: bundle.examName,
      portalStatus: "ok",
      warnings: ['AI grounding fallback used: {"error":{"code":429}}'],
      stages: [],
    })
  );
  const bypassBundle = await scoutExamBlueprintBundle({
    examName: "NLSAT-LLB (3-Year LL.B. Honours)",
    catalogSlug: "nlsat-llb",
    officialUrls: ["https://93.184.216.34/admissions/"],
    forceRefresh: false,
    nowDate: "2026-12-16",
    fetchImpl: async () =>
      new Response(noisyHtml, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    aiClientFactory: () => ({
      models: {
        generateContent: async () => {
          throw new Error("quota exceeded");
        },
      },
    }),
  });
  assert.equal(bypassBundle.fromCache, false);
  assert.ok(Array.isArray(bypassBundle.extractionDiagnostics));
  assert.equal(bypassBundle.stages[0].sections[3].wrongPenalty, 0);
});

test("WizardBlueprintExporter produces complete JSON snapshot, diffs, Markdown audit, printable HTML, and per-section slices", () => {
  const nlsatCatalog = getExamCatalogEntryBySlug("nlsat-llb");
  assert.ok(nlsatCatalog);

  const stages = nlsatCatalog.stages.map((st) => ({
    stage_key: st.stage_key,
    title: st.title,
    stage_kind: st.stage_kind,
    stage_date: st.stage_date ?? "2027-04-25",
    duration_minutes: st.duration_minutes ?? 150,
    timer_mode: st.timer_mode,
    gate_rules: st.gate_rules,
    sections: st.sections.map((sec) => ({
      section_key: sec.section_key,
      title: sec.title,
      modalities: sec.modalities,
      question_count: sec.question_count ?? null,
      marks_weight: sec.marks_weight ?? null,
      section_duration_minutes: sec.section_duration_minutes ?? null,
      scoring_rules: sec.scoring_rules,
      is_optional: Boolean(sec.is_optional),
      is_exempt: Boolean(sec.is_exempt),
      subject_mapping: {
        mode: "create",
        existing_subject_id: null,
        new_subject_title: sec.title,
        new_subject_objective: `Master ${sec.title}`,
        domain_category: sec.domain_category ?? "legal",
        is_current_affairs: Boolean(sec.is_current_affairs),
        syllabus_excerpt: sec.syllabus_excerpt ?? "",
      },
    })),
  }));

  const retentionPlan = buildHorizonRetentionPlan({
    anchorIsoNow: "2026-12-16T00:00:00Z",
    timezone: "Asia/Kolkata",
    targetDate: "2027-04-25",
    stages: stages.map((s) => ({
      title: s.title,
      stageDate: s.stage_date,
      stageKind: s.stage_kind,
    })),
    nodes: nlsatCatalog.nodes.map((n) => ({
      title: n.title,
      weight: n.weight,
      nodeKey: n.node_key,
    })),
    category: nlsatCatalog.category,
    catalogSlug: "nlsat-llb",
  });

  const auditInput = {
    exportedAt: "2026-12-16T02:15:00.000Z",
    activeStep: 3,
    selectedCatalogSlug: "nlsat-llb",
    catalogBaseline: nlsatCatalog,
    examName: nlsatCatalog.name,
    objectiveStatement: nlsatCatalog.objective_statement,
    targetDate: "2027-04-25",
    dailyMins: 120,
    urls: nlsatCatalog.official_urls,
    pastedTextLength: 0,
    includeCurrentAffairs: true,
    stages,
    milestones: [
      {
        title: "Single Composite Paper",
        event_date: "2027-04-25",
        badge_type: "official",
        stage_index: 0,
      },
    ],
    retentionPlan,
    prioritizedNodes: nlsatCatalog.nodes,
    extractionDiagnostics: [
      {
        url: "https://www.nls.ac.in/wp-content/uploads/2026/10/Notification-LLB-Hons.-Programme.pdf",
        kind: "pdf",
        charCount: 1850,
        ocrUsed: true,
        ocrModel: "gemini-4-hydrogen",
        warning: null,
      },
    ],
  };

  const snapshot = buildWizardAuditSnapshot(auditInput);
  assert.equal(snapshot.activeStep, 3);
  assert.equal(snapshot.selectedCatalogSlug, "nlsat-llb");
  assert.equal(snapshot.wizardState.step1SourceAndDates.dailyMins, 120);
  assert.equal(snapshot.extractionDiagnostics.length, 1);
  assert.equal(snapshot.extractionDiagnostics[0].ocrUsed, true);
  assert.ok(snapshot.diffVsCatalog.some((d) => d.field === "daily_minutes" && d.wizardValue === 120));

  const diffs = computeCatalogDiffs(nlsatCatalog, {
    step1SourceAndDates: {
      examName: nlsatCatalog.name,
      targetDate: "2027-04-25",
      dailyMins: 120,
      urls: nlsatCatalog.official_urls,
      includeCurrentAffairs: true,
    },
    stages,
  });
  assert.ok(diffs.length >= 1);

  const md = formatWizardAuditMarkdown(snapshot);
  assert.ok(md.includes("## Step 1 —"));
  assert.ok(md.includes("## Step 2 —"));
  assert.ok(md.includes("## Step 3 —"));
  assert.ok(md.includes("## Step 4 —"));
  assert.ok(md.includes("Part A — Reading Comprehension"));
  assert.ok(md.includes("Extraction & OCR Diagnostics"));
  assert.ok(md.includes("## Catalog Baseline Diffs"));

  const sectionSlice = {
    kind: "section",
    stageIndex: 0,
    sectionIndex: 0,
    stage: stages[0],
    section: stages[0].sections[0],
    examName: nlsatCatalog.name,
    catalogSlug: "nlsat-llb",
    input: auditInput,
  };
  const sliceData = buildSliceAuditData(sectionSlice);
  assert.equal(sliceData.sliceKind, "section");
  const sliceMd = formatSliceMarkdown(sectionSlice);
  assert.ok(sliceMd.includes("Part A — Reading Comprehension"));
  assert.ok(sliceMd.includes("-0.25"));

  const printHtml = buildPrintableBlueprintHtml(snapshot);
  assert.ok(printHtml.toLowerCase().includes("<!doctype html>"));
  assert.ok(printHtml.includes("NLSAT-LLB"));
  assert.ok(printHtml.includes("Notification-LLB-Hons.-Programme.pdf"));
});
