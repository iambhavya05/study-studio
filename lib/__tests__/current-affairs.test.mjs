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
  createSubject,
  deleteSubject,
  getChunk,
  getDb,
  LOCAL_GUEST_USER_ID,
} = await import("../db.ts");
const { getMaterial } = await import("../materials/store.ts");
const {
  buildMonthGrid,
  buildYearHeatmap,
  computeDominantDayStatus,
  computeMissingDates,
  deleteCaEntry,
  getCaCalendarData,
  listCaEntries,
  listCaIssueThreads,
  updateCaEntry,
} = await import("../current-affairs/calendar.ts");
const {
  extractDateFromText,
  ingestCurrentAffairs,
  segmentCurrentAffairsDeterministic,
} = await import("../current-affairs/extractor.ts");

const createdSubjectIds = [];

after(async () => {
  for (const id of createdSubjectIds) {
    try {
      await deleteSubject(id);
    } catch {
      // ignore cleanup failures
    }
  }
});

/**
 * Builds an in-memory multi-font PDF with English newspaper headlines/dates
 * paired with KrutiDev010 and DV-TTYogesh legacy Devanagari articles.
 */
function buildSyntheticCaMultiFontPdf() {
  const objects = [];

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n"
  );
  objects.push(
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 7 0 R >>\nendobj\n"
  );
  objects.push(
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F3 8 0 R >> >> /Contents 9 0 R >>\nendobj\n"
  );
  objects.push(
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n"
  );
  objects.push(
    "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /KrutiDev010 /Encoding /WinAnsiEncoding >>\nendobj\n"
  );

  const p1Stream = [
    "BT",
    "/F1 12 Tf 72 720 Td (## [The Hindu] 2026-03-14: Parliament Digital Archive) Tj",
    "0 -24 Td /F1 12 Tf (Union update - ) Tj /F2 12 Tf (Hkkjr ljdkj) Tj",
    "0 -20 Td /F1 12 Tf (Policy review and ) Tj /F2 12 Tf (lafoèkku) Tj /F1 12 Tf ( safeguards expanded across states.) Tj",
    "ET",
  ].join("\n");
  objects.push(
    `7 0 obj\n<< /Length ${Buffer.byteLength(p1Stream, "latin1")} >>\nstream\n${p1Stream}\nendstream\nendobj\n`
  );

  objects.push(
    "8 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /DV-TTYogesh /Encoding /WinAnsiEncoding >>\nendobj\n"
  );

  // £ÉÉ®iÉ BÉEÉ ºÉÆÉÊ´ÉvÉÉxÉ -> भारत का संविधान
  const dvttLine =
    "\xA3\xC9\xC9\xAEi\xC9 B\xC9E\xC9 \xBA\xC9\xC6\xC9\xCA\xB4\xC9v\xC9\xC9x\xC9";
  const p2Stream = [
    "BT",
    "/F1 12 Tf 72 720 Td (## [Dainik Jagran] 2026-03-15: Constitutional Bench) Tj",
    "0 -24 Td /F1 12 Tf (Article 21 hearing - ) Tj /F3 12 Tf (" + dvttLine + ") Tj",
    "ET",
  ].join("\n");
  objects.push(
    `9 0 obj\n<< /Length ${Buffer.byteLength(p2Stream, "latin1")} >>\nstream\n${p2Stream}\nendstream\nendobj\n`
  );

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, "latin1");
}

test("extractDateFromText parses ISO, English, numeric, and Hindi Devanagari dates", () => {
  assert.equal(extractDateFromText("Date: 2026-03-14 · RBI Policy"), "2026-03-14");
  assert.equal(extractDateFromText("Published on 5th March, 2026"), "2026-03-05");
  assert.equal(extractDateFromText("March 19, 2026 — Editorial"), "2026-03-19");
  assert.equal(extractDateFromText("Edition 12/04/2026"), "2026-04-12");
  assert.equal(extractDateFromText("जनसत्ता · १५ मार्च २०२६"), "2026-03-15");
  assert.equal(extractDateFromText("दिनांक: 10 अगस्त 2026"), "2026-08-10");
  assert.equal(extractDateFromText("Invalid 2026-02-30 date"), null);
});

test("segmentCurrentAffairsDeterministic handles multi-newspaper compilations and bilingual Devanagari + English text", () => {
  const compilationDigest = `
# Monthly Current Affairs Compilation — March 2026

## 2026-03-02 · Economy & Finance
### [The Hindu] RBI Launches Pilot for Offline Digital Rupee
The Reserve Bank of India initiated an offline CBDC e-Rupee retail pilot across 4 rural districts to test settlement resilience without mobile connectivity.

### [The Indian Express] Semiconductor Fab Approved in Gujarat (2026-03-04)
The Union Cabinet cleared a Rs 18,000 crore semiconductor packaging facility expected to create 12,000 skilled engineering jobs.

## 15 मार्च 2026 · जनसत्ता
### डिजिटल कृषि मिशन को केंद्रीय मंत्रिमंडल की मंजूरी
केंद्रीय मंत्रिमंडल ने डिजिटल कृषि मिशन के लिए 2,817 करोड़ रुपये के बजट को मंजूरी दी। यह मिशन एग्रीस्टैक और किसान डिजिटल पहचान पत्र पर केंद्रित है।
`;

  const articles = segmentCurrentAffairsDeterministic(compilationDigest, {
    defaultDate: "2026-03-01",
    coverageType: "monthly",
  });

  assert.equal(articles.length, 3);

  assert.equal(articles[0].publication_name, "The Hindu");
  assert.equal(articles[0].event_date, "2026-03-02");
  assert.equal(articles[0].theme, "Economy & Finance");
  assert.match(articles[0].headline, /Offline Digital Rupee/i);

  assert.equal(articles[1].publication_name, "The Indian Express");
  assert.equal(articles[1].event_date, "2026-03-04");
  assert.match(articles[1].headline, /Semiconductor Fab/i);

  assert.equal(articles[2].publication_name, "Jansatta");
  assert.equal(articles[2].event_date, "2026-03-15");
  assert.ok(articles[2].headline.includes("डिजिटल कृषि मिशन"));
  assert.ok(articles[2].body_markdown.includes("2,817 करोड़"));
});

test("computeDominantDayStatus enforces precedence verified > needs_review > supposedly_consumed > reading > unread > empty", () => {
  assert.equal(
    computeDominantDayStatus({
      verifiedCount: 0,
      needsReviewCount: 0,
      consumedCount: 0,
      readingCount: 0,
      unreadCount: 0,
    }),
    "empty"
  );

  // Tie-breaking respects verified > needs_review > supposedly_consumed > reading > unread
  assert.equal(
    computeDominantDayStatus({
      verifiedCount: 1,
      needsReviewCount: 1,
      consumedCount: 0,
      readingCount: 0,
      unreadCount: 0,
    }),
    "verified"
  );
  assert.equal(
    computeDominantDayStatus({
      verifiedCount: 0,
      needsReviewCount: 1,
      consumedCount: 1,
      readingCount: 0,
      unreadCount: 0,
    }),
    "needs_review"
  );
  assert.equal(
    computeDominantDayStatus({
      verifiedCount: 0,
      needsReviewCount: 0,
      consumedCount: 1,
      readingCount: 1,
      unreadCount: 0,
    }),
    "supposedly_consumed"
  );
  assert.equal(
    computeDominantDayStatus({
      verifiedCount: 0,
      needsReviewCount: 0,
      consumedCount: 0,
      readingCount: 1,
      unreadCount: 1,
    }),
    "reading"
  );

  // Plurality wins when one status strictly outnumbers others
  assert.equal(
    computeDominantDayStatus({
      verifiedCount: 1,
      needsReviewCount: 3,
      consumedCount: 0,
      readingCount: 0,
      unreadCount: 0,
    }),
    "needs_review"
  );
});

test("buildMonthGrid, buildYearHeatmap, and computeMissingDates compute accurate gaps and rollups", () => {
  const entries = [
    {
      event_date: "2026-03-02",
      publication_name: "The Hindu",
      theme: "Economy & Finance",
      status: "verified",
    },
    {
      event_date: "2026-03-02",
      publication_name: "PIB",
      theme: "Polity & Governance",
      status: "needs_review",
    },
    {
      event_date: "2026-03-05",
      publication_name: "The Indian Express",
      theme: "International Relations",
      status: "unread",
    },
  ];

  const missing = computeMissingDates({
    coveredDates: entries.map((e) => e.event_date),
    dateFrom: "2026-03-01",
    dateTo: "2026-03-06",
  });
  assert.deepEqual(missing, [
    "2026-03-01",
    "2026-03-03",
    "2026-03-04",
    "2026-03-06",
  ]);

  const grid = buildMonthGrid({
    yearMonth: "2026-03",
    entries,
    missingWindowStart: "2026-03-01",
    missingWindowEnd: "2026-03-06",
  });
  assert.equal(grid.daysInMonth, 31);
  assert.equal(grid.totalEntries, 3);
  assert.equal(grid.activeDays, 2);
  assert.deepEqual(grid.missingDates, missing);

  const day2 = grid.days.find((d) => d.date === "2026-03-02");
  assert.equal(day2?.entryCount, 2);
  assert.equal(day2?.dominantStatus, "verified");
  assert.deepEqual(day2?.publications, ["PIB", "The Hindu"]);

  const day5 = grid.days.find((d) => d.date === "2026-03-05");
  assert.equal(day5?.dominantStatus, "unread");

  const heatmap = buildYearHeatmap({ year: 2026, entries });
  assert.equal(heatmap.totalEntries, 3);
  assert.equal(heatmap.activeDays, 2);
  const marchSummary = heatmap.months[2];
  assert.equal(marchSummary.month, "2026-03");
  assert.equal(marchSummary.entryCount, 3);
  assert.equal(marchSummary.verifiedCount, 1);
  assert.equal(marchSummary.needsReviewCount, 1);
});

test("ingestCurrentAffairs distributes compilation dates, creates study_materials + chunks, and auto-links issue threads across dates", async () => {
  const subject = await createSubject({
    title: "UPSC Current Affairs (CA Test)",
    objective: "Track daily news, issue threads, and monthly compilations",
    domain_category: "legal",
    subject_mode: "current_affairs",
  });
  createdSubjectIds.push(subject.id);

  // Batch 1: Multi-newspaper March compilation
  const batch1 = await ingestCurrentAffairs({
    subjectId: subject.id,
    subjectTitle: subject.title,
    domain: subject.domain_category,
    userId: LOCAL_GUEST_USER_ID,
    sourceFormat: "text",
    coverageType: "monthly",
    useAi: false,
    text: `
## 2026-03-01 · Economy & Finance
### [The Hindu] RBI Monetary Policy Committee Holds Repo Rate at 6.5%
The RBI Monetary Policy Committee voted 5-1 to keep the policy repo rate unchanged at 6.5% while maintaining a neutral liquidity stance.

## 2026-03-03 · Science & Tech
### [PIB] ISRO Gaganyaan Propulsion Module Passes Hot Test
ISRO completed a 450-second hot fire qualification test for the Gaganyaan service module propulsion system at Mahendragiri.
`,
  });

  assert.equal(batch1.entries.length, 2);
  assert.equal(batch1.caSource.edition_date, "2026-03-01");
  assert.equal(batch1.caSource.edition_end_date, "2026-03-03");
  assert.equal(batch1.caSource.publication_name, "Multi-Newspaper Digest");

  const mat = await getMaterial(batch1.materialId);
  assert.ok(mat, "study_materials row should be created for full reader");
  assert.equal(mat.chunk_count, 2);

  for (const entry of batch1.entries) {
    assert.ok(entry.chunk_id, "each CA entry should link to a reader chunk");
    const chunk = await getChunk(entry.chunk_id);
    assert.ok(chunk);
    assert.equal(chunk.subject_id, subject.id);
  }

  // Batch 2: Follow-up on April 6 about the SAME RBI Monetary Policy topic
  const batch2 = await ingestCurrentAffairs({
    subjectId: subject.id,
    subjectTitle: subject.title,
    domain: subject.domain_category,
    userId: LOCAL_GUEST_USER_ID,
    sourceFormat: "text",
    coverageType: "daily",
    editionDate: "2026-04-06",
    publicationName: "Mint",
    useAi: false,
    text: `
## RBI Monetary Policy Minutes Highlight Food Inflation Risks
Minutes of the RBI Monetary Policy Committee meeting noted persistent food inflation pressures and cautious repo rate normalization.
`,
  });

  assert.equal(batch2.entries.length, 1);
  const rbiEntryMarch = batch1.entries.find((e) =>
    e.headline.includes("RBI Monetary Policy")
  );
  const rbiEntryApril = batch2.entries[0];
  const isroEntry = batch1.entries.find((e) => e.headline.includes("ISRO"));

  assert.ok(rbiEntryMarch && rbiEntryApril && isroEntry);
  assert.equal(
    rbiEntryApril.issue_thread_id,
    rbiEntryMarch.issue_thread_id,
    "Follow-up RBI Monetary Policy story across dates should auto-link to the same Issue Thread"
  );
  assert.notEqual(
    isroEntry.issue_thread_id,
    rbiEntryMarch.issue_thread_id,
    "Unrelated ISRO story should stay in its own Issue Thread"
  );

  const threads = await listCaIssueThreads(subject.id, {
    userId: LOCAL_GUEST_USER_ID,
  });
  const rbiThread = threads.find((t) => t.id === rbiEntryMarch.issue_thread_id);
  assert.ok(rbiThread);
  assert.equal(rbiThread.entry_count, 2);
  assert.equal(rbiThread.first_date, "2026-03-01");
  assert.equal(rbiThread.latest_date, "2026-04-06");
  assert.deepEqual(
    rbiThread.entries.map((e) => e.event_date),
    ["2026-03-01", "2026-04-06"],
    "Thread entries should be ordered chronologically"
  );

  // Update entry status -> verify calendar aggregation & chunk status sync
  const updated = await updateCaEntry(rbiEntryMarch.id, { status: "verified" });
  assert.equal(updated?.status, "verified");
  const syncedChunk = await getChunk(rbiEntryMarch.chunk_id);
  assert.equal(syncedChunk?.status, "verified");

  const calMarch = await getCaCalendarData(subject.id, {
    month: "2026-03",
    year: 2026,
    dateFrom: "2026-03-01",
    dateTo: "2026-03-05",
    userId: LOCAL_GUEST_USER_ID,
  });
  assert.equal(calMarch.totals.totalEntries, 3);
  assert.equal(calMarch.totals.verifiedEntries, 1);
  assert.deepEqual(calMarch.missingDates, [
    "2026-03-02",
    "2026-03-04",
    "2026-03-05",
  ]);
  assert.deepEqual(calMarch.facets.publications, ["Mint", "PIB", "The Hindu"]);

  // Filter by publication
  const mintEntries = await listCaEntries(subject.id, {
    publication: "Mint",
    userId: LOCAL_GUEST_USER_ID,
  });
  assert.equal(mintEntries.length, 1);
  assert.equal(mintEntries[0].id, rbiEntryApril.id);

  // Delete entry updates thread & source counts cleanly
  const deletedOk = await deleteCaEntry(rbiEntryApril.id);
  assert.equal(deletedOk, true);
  const threadsAfterDelete = await listCaIssueThreads(subject.id, {
    userId: LOCAL_GUEST_USER_ID,
  });
  const rbiAfter = threadsAfterDelete.find(
    (t) => t.id === rbiEntryMarch.issue_thread_id
  );
  assert.equal(rbiAfter?.entry_count, 1);
  assert.equal(rbiAfter?.latest_date, "2026-03-01");
});

test("ingestCurrentAffairs processes multi-font Devanagari + English PDF buffers via processPdfBuffer", async () => {
  const subject = await createSubject({
    title: "Bilingual Newspaper PDF Test",
    objective: "Verify legacy Devanagari + English multi-font PDF ingestion",
    domain_category: "legal",
    subject_mode: "current_affairs",
  });
  createdSubjectIds.push(subject.id);

  const pdfBuffer = buildSyntheticCaMultiFontPdf();
  const result = await ingestCurrentAffairs({
    subjectId: subject.id,
    subjectTitle: subject.title,
    domain: subject.domain_category,
    userId: LOCAL_GUEST_USER_ID,
    sourceFormat: "pdf",
    coverageType: "daily",
    fileName: "bilingual-digest.pdf",
    buffer: pdfBuffer,
    useAi: false,
  });

  assert.equal(result.encodingStatus, "legacy_converted");
  assert.ok(result.detectedFonts.includes("KrutiDev010"));
  assert.ok(result.detectedFonts.includes("DV-TTYogesh"));
  assert.equal(result.entries.length, 2);

  const hinduEntry = result.entries.find(
    (e) => e.publication_name === "The Hindu"
  );
  const jagranEntry = result.entries.find(
    (e) => e.publication_name === "Dainik Jagran"
  );
  assert.ok(hinduEntry && jagranEntry);
  assert.equal(hinduEntry.event_date, "2026-03-14");
  assert.equal(jagranEntry.event_date, "2026-03-15");
  assert.ok(hinduEntry.summary_markdown.includes("भारत सरकार"));
  assert.ok(hinduEntry.summary_markdown.includes("संविधान"));
  assert.ok(jagranEntry.summary_markdown.includes("भारत का संविधान"));

  // Confirm FTS5 index populated via ca_entries_ai trigger
  const ftsRows = getDb()
    .prepare(
      `SELECT entity_type, entity_id FROM search_index
       WHERE subject_id = ? AND entity_type = 'ca_entry'`
    )
    .all(subject.id);
  assert.equal(ftsRows.length, 2);
});

test("ingestCurrentAffairs rejects unsafe local/private URLs via assertSafeExternalUrl", async () => {
  const subject = await createSubject({
    title: "SSRF Guard Test",
    objective: "Ensure internal network URLs are blocked",
    domain_category: "other",
    subject_mode: "current_affairs",
  });
  createdSubjectIds.push(subject.id);

  await assert.rejects(
    () =>
      ingestCurrentAffairs({
        subjectId: subject.id,
        userId: LOCAL_GUEST_USER_ID,
        sourceFormat: "url",
        url: "http://127.0.0.1:8080/internal-admin",
      }),
    /Blocked/i
  );
});
