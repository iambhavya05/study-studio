import assert from "node:assert/strict";
import crypto from "node:crypto";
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

const { getDb } = await import("../db.ts");
const { extractCleanUrlDocument } = await import("../exam/url-extractor.ts");
const { scoutExamBlueprintBundle } = await import(
  "../agents/official-exam-scout.ts"
);
const { parseMultimodalIntake } = await import(
  "../agents/multimodal-intake-parser.ts"
);
const {
  CHUNK_INTAKE_UPLOAD_BYTES,
  DIRECT_INTAKE_UPLOAD_BYTES,
  MAX_INTAKE_FILE_BYTES,
  buildFileTooLargeMessage,
} = await import("../exam/intake-constants.ts");
const {
  IntakeChunkError,
  assembleAndDeleteIntakeChunks,
  saveIntakeChunk,
} = await import("../exam/intake-chunk-store.ts");

const createdCacheKeys = [];
const createdIntakeIds = [];

after(() => {
  const db = getDb();
  const delCache = db.prepare(
    "DELETE FROM exam_scout_cache WHERE cache_key = ?"
  );
  const delIntake = db.prepare(
    "DELETE FROM blueprint_intake_uploads WHERE id = ?"
  );
  db.transaction(() => {
    for (const key of createdCacheKeys) {
      delCache.run(key);
    }
    for (const id of createdIntakeIds) {
      delIntake.run(id);
    }
  })();
});

test("extractCleanUrlDocument enforces SSRF guards across direct URLs and redirects and caps hops/bytes", async () => {
  let fetchCalls = 0;
  const blockedUrls = [
    "http://127.0.0.1:8080/internal",
    "http://169.254.169.254/latest/meta-data",
    "http://192.168.1.10/admin",
    "http://localhost:3000/secret",
    "file:///etc/passwd",
  ];

  for (const badUrl of blockedUrls) {
    await assert.rejects(
      () =>
        extractCleanUrlDocument(badUrl, {
          fetchImpl: async () => {
            fetchCalls += 1;
            return new Response("secret", { status: 200 });
          },
        }),
      /Blocked|Only http/i
    );
  }
  assert.equal(fetchCalls, 0);

  // Redirect to loopback blocked before following redirect
  let redirectCalls = 0;
  await assert.rejects(
    () =>
      extractCleanUrlDocument("https://example.com/start", {
        fetchImpl: async () => {
          redirectCalls += 1;
          return new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1/private" },
          });
        },
      }),
    /Blocked/i
  );
  assert.equal(redirectCalls, 1);

  // Exceeding 3 redirect hops fails
  await assert.rejects(
    () =>
      extractCleanUrlDocument("https://example.com/hop-0", {
        fetchImpl: async (url) => {
          const n = Number(String(url).split("-").pop() || "0") + 1;
          return new Response(null, {
            status: 302,
            headers: { location: `https://example.com/hop-${n}` },
          });
        },
      }),
    /maximum of 3 redirect hops/i
  );

  // Size limit enforcement
  await assert.rejects(
    () =>
      extractCleanUrlDocument("https://example.com/too-big", {
        maxBytes: 1024,
        fetchImpl: async () =>
          new Response("x".repeat(2048), {
            status: 200,
            headers: { "content-type": "text/plain" },
          }),
      }),
    /limit/i
  );
});

test("extractCleanUrlDocument strips HTML boilerplate, extracts main/article, caps 16000 chars, and extracts candidate links", async () => {
  const longBody = "Important syllabus guidance. ".repeat(800);
  const html = `
    <!doctype html>
    <html>
      <head>
        <title>NLSAT Official Admissions 2027</title>
        <style>.banner { color: red; }</style>
        <script>const secret = "SCRIPT_NOISE";</script>
      </head>
      <body>
        <header>HEADER_NOISE 2020-01-01</header>
        <nav><a href="/home">Home</a> Old Navigation 2021-05-05</nav>
        <aside>ASIDE_NOISE 2022-02-02</aside>
        <noscript>NOSCRIPT_NOISE</noscript>
        <svg><text>SVG_NOISE</text></svg>
        <main>
          <h1>Admissions Schedule 2027</h1>
          <p>Exam Date: 2027-04-25</p>
          <p><a href="/docs/nlsat-2027-notification.pdf">Download 2027 Notification PDF</a></p>
          <p><a href="/portal/past-papers-login">Candidate Login for Past Question Papers</a></p>
          <p>${longBody}</p>
        </main>
        <footer>FOOTER_NOISE Copyright 2019</footer>
      </body>
    </html>
  `;

  const doc = await extractCleanUrlDocument("https://example.com/redirect-me", {
    fetchImpl: async (url) => {
      if (String(url).endsWith("/redirect-me")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://example.com/admissions/index.html" },
        });
      }
      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });

  assert.equal(doc.contentType, "html");
  assert.equal(doc.finalUrl, "https://example.com/admissions/index.html");
  assert.equal(doc.title, "NLSAT Official Admissions 2027");
  assert.equal(doc.text.length <= 16_000, true);

  for (const noise of [
    "SCRIPT_NOISE",
    "HEADER_NOISE",
    "Old Navigation",
    "ASIDE_NOISE",
    "NOSCRIPT_NOISE",
    "SVG_NOISE",
    "FOOTER_NOISE",
  ]) {
    assert.equal(doc.text.includes(noise), false, `Expected ${noise} stripped`);
  }
  assert.ok(doc.text.includes("Admissions Schedule 2027"));
  assert.ok(doc.text.includes("Exam Date: 2027-04-25"));

  assert.ok(
    doc.links.some(
      (l) =>
        l.url === "https://example.com/docs/nlsat-2027-notification.pdf" &&
        l.text.includes("Notification PDF")
    )
  );
  assert.ok(
    doc.links.some(
      (l) =>
        l.url === "https://example.com/portal/past-papers-login" &&
        l.text.includes("Past Question Papers")
    )
  );
});

test("extractCleanUrlDocument routes .pdf URLs, application/pdf headers, and %PDF- magic bytes to binary extraction", async () => {
  const samplePdfBytes = Buffer.from("%PDF-1.7\nMock binary PDF content", "latin1");
  let extractedBuffers = 0;

  // 1) Magic bytes + generic octet-stream + non-.pdf URL
  const magicDoc = await extractCleanUrlDocument(
    "https://example.com/download?id=99",
    {
      fetchImpl: async () =>
        new Response(samplePdfBytes, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": 'attachment; filename="Exam_Notice_2027.pdf"',
          },
        }),
      pdfExtractor: async (buf) => {
        extractedBuffers += 1;
        assert.equal(Buffer.isBuffer(buf), true);
        assert.equal(buf.subarray(0, 5).toString("latin1"), "%PDF-");
        return "Official Notice: Exam Date 2027-05-11. " + "Detail ".repeat(3500);
      },
    }
  );

  assert.equal(extractedBuffers, 1);
  assert.equal(magicDoc.contentType, "pdf");
  assert.equal(magicDoc.title, "Exam_Notice_2027.pdf");
  assert.deepEqual(magicDoc.links, []);
  assert.equal(magicDoc.text.length, 16_000);
  assert.ok(magicDoc.text.startsWith("Official Notice: Exam Date 2027-05-11."));

  // 2) .pdf path without content-type header
  const pathDoc = await extractCleanUrlDocument(
    "https://example.com/files/syllabus-2027.pdf",
    {
      fetchImpl: async () => new Response("binary-payload", { status: 200 }),
      pdfExtractor: async (buf) => {
        extractedBuffers += 1;
        return `PDF len=${buf.byteLength}`;
      },
    }
  );
  assert.equal(extractedBuffers, 2);
  assert.equal(pathDoc.contentType, "pdf");
  assert.equal(pathDoc.title, "syllabus-2027.pdf");
  assert.equal(pathDoc.text, "PDF len=14");
});

test("scoutExamBlueprintBundle filters stale past dates (< today), hydrates catalog, caches for 7 days, and honors forceRefresh", async () => {
  const uniqueExam = `Test NLSAT Scout ${crypto.randomUUID().slice(0, 8)}`;
  const testUrl = `https://example.com/official/${crypto.randomUUID().slice(0, 8)}`;

  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls += 1;
    return new Response(
      `
      <html>
        <body>
          <nav>Archived Cycle 2022-04-10 | Old Exam 2024-05-01</nav>
          <main>
            <h1>${uniqueExam} 2027 Bulletin</h1>
            <p>Previous cycle held on 15 May 2025. Past registration closed on 2026-01-10.</p>
            <p>Application Deadline: 2027-03-23.</p>
            <p>Official Exam Date: 2027-04-25.</p>
            <p>Marking Scheme: +1 mark for each correct answer, 0.25 mark deducted for each wrong answer, 0.25 mark deducted for each unanswered question.</p>
            <a href="/brochure-2027.pdf">Official Information Brochure 2027</a>
            <a href="/candidate-login/pyq">Candidate Login Past Papers Archive</a>
          </main>
          <footer>Old footer date 2020-12-31</footer>
        </body>
      </html>
    `,
      { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }
    );
  };

  // First call -> live fetch, populates exam_scout_cache
  const bundle1 = await scoutExamBlueprintBundle({
    examName: uniqueExam,
    catalogSlug: "nlsat-llb",
    officialUrls: [testUrl],
    nowDate: "2026-12-16",
    useAi: false,
    fetchImpl: mockFetch,
  });
  createdCacheKeys.push(bundle1.cacheKey);

  assert.equal(fetchCalls, 1);
  assert.equal(bundle1.fromCache, false);
  assert.equal(bundle1.portalStatus, "ok");
  assert.equal(bundle1.targetDate, "2027-04-25");
  assert.equal(bundle1.applicationDeadline, "2027-03-23");
  assert.ok(bundle1.stages.length >= 1);
  assert.equal(bundle1.stages[0].sections[0].blankPenalty, 0.25);

  // Strictly >= todayIso ("2026-12-16")
  assert.ok(bundle1.dates.length >= 2);
  assert.ok(bundle1.dates.every((d) => d.date >= "2026-12-16"));
  assert.equal(
    bundle1.dates.some((d) => d.date === "2025-05-15" || d.date === "2026-01-10"),
    false
  );

  // Paper link classification (public vs login_required)
  assert.ok(
    bundle1.paperLinks.some(
      (p) => p.url.endsWith("/brochure-2027.pdf") && p.accessStatus === "public"
    )
  );
  assert.ok(
    bundle1.paperLinks.some(
      (p) =>
        p.url.endsWith("/candidate-login/pyq") &&
        p.kind === "past_paper" &&
        p.accessStatus === "login_required"
    )
  );

  // Second call -> SQLite cache hit (does NOT invoke fetchImpl)
  const bundle2 = await scoutExamBlueprintBundle({
    examName: uniqueExam,
    catalogSlug: "nlsat-llb",
    officialUrls: [testUrl],
    nowDate: "2026-12-16",
    useAi: false,
    fetchImpl: mockFetch,
  });
  assert.equal(fetchCalls, 1);
  assert.equal(bundle2.fromCache, true);
  assert.equal(bundle2.portalStatus, "cached");
  assert.equal(bundle2.cacheKey, bundle1.cacheKey);
  assert.equal(bundle2.targetDate, "2027-04-25");

  // Third call with forceRefresh -> bypasses cache and re-fetches
  const bundle3 = await scoutExamBlueprintBundle({
    examName: uniqueExam,
    catalogSlug: "nlsat-llb",
    officialUrls: [testUrl],
    nowDate: "2026-12-16",
    forceRefresh: true,
    useAi: false,
    fetchImpl: mockFetch,
  });
  assert.equal(fetchCalls, 2);
  assert.equal(bundle3.fromCache, false);
  assert.equal(bundle3.portalStatus, "ok");
});

test("scoutExamBlueprintBundle runs 2-pass Gemini grounded scout and filters past AI dates", async () => {
  const uniqueExam = `Grounded AI Scout ${crypto.randomUUID().slice(0, 8)}`;
  const calls = [];

  const mockAiFactory = () => ({
    models: {
      generateContent: async (req) => {
        calls.push(req);
        if (calls.length === 1) {
          // Pass 1: grounded search + urlContext
          return {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: "Grounded Brief: Official exam on 2027-05-16, deadline 2027-04-01.",
                    },
                  ],
                },
                groundingMetadata: {
                  groundingChunks: [
                    {
                      web: {
                        title: "Official Exam Notice Portal",
                        uri: "https://official.example.edu/notice-2027",
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        // Pass 2: structured JSON
        return {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      conductingBody: "National Testing Authority",
                      targetDate: "2027-05-16",
                      applicationDeadline: "2027-04-01",
                      examCycleSummary: "Annual May Cycle",
                      dates: [
                        {
                          label: "Stale Past Date",
                          date: "2024-05-12",
                          verified: true,
                        },
                        {
                          label: "Application Deadline",
                          date: "2027-04-01",
                          isApplicationDeadline: true,
                          verified: true,
                        },
                        {
                          label: "Exam Date",
                          date: "2027-05-16",
                          verified: true,
                        },
                      ],
                      officialUrls: ["https://official.example.edu/notice-2027"],
                      paperLinks: [
                        {
                          title: "2026 Official Sample Paper",
                          url: "https://official.example.edu/sample-2026.pdf",
                          kind: "sample_paper",
                          year: 2026,
                          accessStatus: "public",
                        },
                      ],
                      stages: [
                        {
                          stageKey: "prelims",
                          title: "Preliminary Test",
                          stageKind: "objective",
                          timerMode: "combined",
                          durationMinutes: 120,
                          stageDate: "2027-05-16",
                          sections: [
                            {
                              sectionKey: "core",
                              title: "General Section",
                              modalities: ["mcq_single"],
                              questionCount: 100,
                              marksWeight: 200,
                              correctMarks: 2,
                              wrongPenalty: 0.5,
                              blankPenalty: 0.25,
                            },
                          ],
                        },
                      ],
                      detectedNotes: ["Blank penalty -0.25 applies."],
                    }),
                  },
                ],
              },
            },
          ],
        };
      },
    },
  });

  const bundle = await scoutExamBlueprintBundle({
    examName: uniqueExam,
    officialUrls: [],
    nowDate: "2026-12-16",
    useAi: true,
    aiClientFactory: mockAiFactory,
  });
  createdCacheKeys.push(bundle.cacheKey);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, "gemini-helium");
  assert.deepEqual(calls[0].config.tools, [
    { googleSearch: {} },
    { urlContext: {} },
  ]);
  assert.equal(calls[0].config.httpOptions.retryOptions.attempts, 1);

  assert.equal(calls[1].model, "gemini-helium");
  assert.equal(calls[1].config.tools, undefined);
  assert.equal(calls[1].config.responseMimeType, "application/json");
  assert.equal(calls[1].config.thinkingConfig.thinkingLevel, "LOW");

  assert.equal(bundle.portalStatus, "grounded");
  assert.equal(bundle.targetDate, "2027-05-16");
  assert.equal(bundle.applicationDeadline, "2027-04-01");
  assert.equal(
    bundle.dates.some((d) => d.date === "2024-05-12"),
    false
  );
  assert.ok(
    bundle.groundingSources.some(
      (g) => g.url === "https://official.example.edu/notice-2027"
    )
  );
  assert.equal(bundle.stages[0].sections[0].blankPenalty, 0.25);
});

test("parseMultimodalIntake deterministically parses syllabus, past_paper, and timetable and persists to SQLite", async () => {
  // 1) Syllabus
  const syllabusRes = await parseMultimodalIntake({
    intakeKind: "syllabus",
    sourceType: "text",
    rawText: `
      Unit 1: Constitutional Law (20 marks)
      - Fundamental Rights and Writs
      - Directive Principles of State Policy
      Unit 2: Critical Reasoning & Logic
      - Premise and Conclusion Identification
      - Assumption and Paradox Analysis
    `,
    useAi: false,
  });
  assert.ok(syllabusRes.intakeId);
  createdIntakeIds.push(syllabusRes.intakeId);
  assert.equal(syllabusRes.modelUsed, "deterministic");
  assert.ok(syllabusRes.syllabusNodes.length >= 6);
  const parents = syllabusRes.syllabusNodes.filter((n) => n.parent_key === null);
  const children = syllabusRes.syllabusNodes.filter((n) => n.parent_key !== null);
  assert.equal(parents.length, 2);
  assert.equal(children.length, 4);

  // Verify persisted row in blueprint_intake_uploads
  const db = getDb();
  const persistedRow = db
    .prepare("SELECT * FROM blueprint_intake_uploads WHERE id = ?")
    .get(syllabusRes.intakeId);
  assert.ok(persistedRow);
  assert.equal(persistedRow.intake_kind, "syllabus");
  assert.equal(persistedRow.source_type, "text");

  // 2) Past Paper
  const pyqRes = await parseMultimodalIntake({
    intakeKind: "past_paper",
    sourceType: "text",
    existingNodeTitles: ["Constitutional Law", "Monetary Policy"],
    rawText: `
      Duration: 150 minutes. Marking Scheme: +1/-0.25. Unanswered penalty: 0.25.
      Constitutional Law (12 questions)
      Monetary Policy (5 questions)

      Q1. [Topic: Constitutional Law] Which Article guarantees equality before the law?
      (A) Article 14 (B) Article 19 (C) Article 21 (D) Article 32
      Answer: A

      Q2. [Topic: Monetary Policy] Which body determines the repo rate in India?
      (A) SEBI (B) RBI MPC (C) Finance Commission (D) NITI Aayog
      Answer: B
    `,
    useAi: false,
  });
  assert.ok(pyqRes.intakeId);
  createdIntakeIds.push(pyqRes.intakeId);
  assert.equal(pyqRes.modelUsed, "deterministic");
  assert.ok(pyqRes.topicWeightBoosts.length >= 2);
  assert.equal(pyqRes.topicWeightBoosts[0].topicTitle, "Constitutional Law");
  assert.ok(pyqRes.topicWeightBoosts[0].questionFrequency >= 12);
  assert.ok(
    pyqRes.topicWeightBoosts[0].weightBoost >
      pyqRes.topicWeightBoosts[1].weightBoost
  );
  assert.equal(pyqRes.sampleQuestions.length, 2);
  assert.equal(pyqRes.sampleQuestions[0].modality, "mcq_single");
  assert.equal(pyqRes.sampleQuestions[0].questionOrigin, "past_paper");
  assert.equal(pyqRes.sampleQuestions[0].options?.length, 4);
  assert.equal(pyqRes.sampleQuestions[0].correctAnswer, "A");
  assert.equal(pyqRes.scoringHint?.durationMinutes, 150);
  assert.equal(pyqRes.scoringHint?.correctMarks, 1);
  assert.equal(pyqRes.scoringHint?.wrongPenalty, 0.25);
  assert.equal(pyqRes.scoringHint?.blankPenalty, 0.25);

  // 3) Timetable
  const timetableRes = await parseMultimodalIntake({
    intakeKind: "timetable",
    sourceType: "text",
    rawText: `
      Unit Test 1 | 2026-08-14
      Half-Yearly Consolidation Exam: October 18, 2026
      Pre-Board Examination: 12 January 2027
      Final Board Exam: 25/02/2027
    `,
    useAi: false,
  });
  assert.ok(timetableRes.intakeId);
  createdIntakeIds.push(timetableRes.intakeId);
  assert.equal(timetableRes.modelUsed, "deterministic");
  assert.equal(timetableRes.milestones.length, 4);
  assert.deepEqual(
    timetableRes.milestones.map((m) => m.eventDate),
    ["2026-08-14", "2026-10-18", "2027-01-12", "2027-02-25"]
  );
  assert.equal(timetableRes.detectedDates.length, 4);

  // 4) Image intake with mocked Gemini inlineData
  let capturedImageReq = null;
  const imgRes = await parseMultimodalIntake({
    intakeKind: "timetable",
    sourceType: "image",
    fileName: "datesheet.png",
    mimeType: "image/png",
    base64Data: Buffer.from("fake-png-bytes").toString("base64"),
    persistUpload: false,
    aiClientFactory: () => ({
      models: {
        generateContent: async (req) => {
          capturedImageReq = req;
          return {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        summary: "Parsed datesheet image.",
                        syllabusNodes: [],
                        milestones: [
                          {
                            title: "Mathematics Board Exam",
                            eventDate: "2027-03-08",
                            badgeType: "official",
                          },
                        ],
                        topicWeightBoosts: [],
                        sampleQuestions: [],
                        detectedDates: [
                          {
                            label: "Mathematics Board Exam",
                            date: "2027-03-08",
                            verified: true,
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          };
        },
      },
    }),
  });
  assert.equal(imgRes.modelUsed, "gemini-helium");
  assert.equal(
    capturedImageReq.contents[0].parts[0].inlineData.mimeType,
    "image/png"
  );
  assert.equal(capturedImageReq.config.thinkingConfig.thinkingLevel, "LOW");
  assert.equal(imgRes.milestones[0].eventDate, "2027-03-08");

  // 5) PDF buffer intake
  const pdfIntakeRes = await parseMultimodalIntake({
    intakeKind: "syllabus",
    sourceType: "pdf",
    fileName: "economics-syllabus.pdf",
    pdfBuffer: Buffer.from("%PDF-1.4\nMock PDF", "latin1"),
    persistUpload: false,
    useAi: false,
    pdfExtractor: async () => `
      Unit 1: Microeconomics
      - Consumer Equilibrium
      - Elasticity of Demand
    `,
  });
  assert.equal(pdfIntakeRes.modelUsed, "deterministic");
  assert.equal(pdfIntakeRes.fileName, "economics-syllabus.pdf");
  assert.equal(pdfIntakeRes.syllabusNodes.length, 3);

  // 6) URL intake (notification)
  const urlIntakeRes = await parseMultimodalIntake({
    intakeKind: "notification",
    sourceType: "url",
    sourceUrl: "https://example.com/notice-2027",
    persistUpload: false,
    useAi: false,
    fetchImpl: async () =>
      new Response(
        `<main><h1>Official Notice</h1><p>Application Deadline: 2027-04-02</p><p>Prelims Date: 2027-06-14</p><p>Marking Scheme: +2/-0.66</p></main>`,
        { status: 200, headers: { "content-type": "text/html" } }
      ),
  });
  assert.equal(urlIntakeRes.modelUsed, "deterministic");
  assert.equal(urlIntakeRes.milestones.length, 2);
  assert.equal(urlIntakeRes.scoringHint?.correctMarks, 2);
  assert.equal(urlIntakeRes.scoringHint?.wrongPenalty, 0.66);
});

test("intake chunk staging assembles >4.5 MB PDFs cleanly, cleans up temp rows, and enforces 15 MB 413 limits", async () => {
  // Ensure DB initialized with intake_upload_chunks table
  const db = getDb();
  const uploadId = `intake_test_${crypto.randomUUID().replace(/-/g, "")}`;
  const totalBytes = 6 * 1024 * 1024; // 6 MB (> 4.5 MB Vercel limit, < 15 MB limit)
  assert.ok(totalBytes > DIRECT_INTAKE_UPLOAD_BYTES);
  assert.ok(totalBytes <= MAX_INTAKE_FILE_BYTES);

  const syntheticPdf = Buffer.alloc(totalBytes, 0x41);
  Buffer.from("%PDF-1.4\n%ChunkedTest\n").copy(syntheticPdf, 0);

  const totalChunks = Math.ceil(totalBytes / CHUNK_INTAKE_UPLOAD_BYTES);
  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_INTAKE_UPLOAD_BYTES;
    const end = Math.min(totalBytes, start + CHUNK_INTAKE_UPLOAD_BYTES);
    await saveIntakeChunk({
      userId: "__local__",
      uploadId,
      chunkIndex: i,
      totalChunks,
      fileName: "NLSAT_large_test.pdf",
      mimeType: "application/pdf",
      chunkBuffer: syntheticPdf.subarray(start, end),
    });
  }

  const beforeRows = db
    .prepare("SELECT COUNT(*) AS c FROM intake_upload_chunks WHERE upload_id = ?")
    .get(uploadId);
  assert.equal(beforeRows.c, totalChunks);

  const assembled = await assembleAndDeleteIntakeChunks(uploadId, "__local__");
  assert.equal(assembled.fileName, "NLSAT_large_test.pdf");
  assert.equal(assembled.mimeType, "application/pdf");
  assert.equal(assembled.buffer.byteLength, totalBytes);
  assert.equal(Buffer.compare(assembled.buffer, syntheticPdf), 0);

  // Temp chunks must be purged immediately after assembly
  const afterRows = db
    .prepare("SELECT COUNT(*) AS c FROM intake_upload_chunks WHERE upload_id = ?")
    .get(uploadId);
  assert.equal(afterRows.c, 0);

  // Over-limit validation & human-readable 413 message
  const msg = buildFileTooLargeMessage("Oversized.pdf", 18 * 1024 * 1024);
  assert.ok(msg.includes("18.0 MB"));
  assert.ok(msg.includes("15 MB"));
  assert.ok(!msg.includes("(413)"));

  await assert.rejects(
    () =>
      saveIntakeChunk({
        userId: "__local__",
        uploadId: `intake_over_${crypto.randomUUID().replace(/-/g, "")}`,
        chunkIndex: 0,
        totalChunks: 1,
        fileName: "TooBigSingleChunk.pdf",
        mimeType: "application/pdf",
        chunkBuffer: Buffer.alloc(DIRECT_INTAKE_UPLOAD_BYTES + 1024),
      }),
    (err) => err instanceof IntakeChunkError && err.status === 413
  );
});
