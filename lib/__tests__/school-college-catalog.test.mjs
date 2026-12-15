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
  loadExamCatalog,
  getExamCatalogEntryBySlug,
  searchExamCatalog,
  validateExamCatalogEntry,
  clearExamCatalogCache,
} = await import("../exam/catalog.ts");

const SCHOOL_BOARD_SLUGS = [
  "cbse-class-9",
  "cbse-class-10",
  "cbse-class-12",
  "icse-class-9",
  "icse-class-10",
  "rbse-class-9",
  "rbse-class-10",
  "rbse-class-12",
];

test("loads and validates full expanded catalog including CBSE, ICSE, RBSE, and College Semester Template", () => {
  clearExamCatalogCache();
  const catalog = loadExamCatalog();

  assert.equal(catalog.length, 23);
  const bySlug = new Map(catalog.map((e) => [e.slug, e]));

  for (const entry of catalog) {
    const check = validateExamCatalogEntry(entry, entry.slug);
    assert.equal(
      check.valid,
      true,
      `Validation failed for ${entry.slug}: ${check.errors.join("; ")}`
    );
  }

  for (const slug of SCHOOL_BOARD_SLUGS) {
    const board = bySlug.get(slug);
    assert.ok(board, `Missing school board entry '${slug}'`);
    assert.equal(board.include_current_affairs, false);
    assert.ok(board.nodes.length >= 6);
    assert.ok(board.edges.length >= 1);

    if (slug.startsWith("cbse-")) {
      assert.deepEqual(board.official_urls, [
        "https://cbseacademic.nic.in/",
        "https://ncert.nic.in/",
      ]);
      assert.equal(board.primary_portal_domain, "cbseacademic.nic.in");
    } else if (slug.startsWith("icse-")) {
      assert.deepEqual(board.official_urls, ["https://cisce.org/"]);
      assert.equal(board.primary_portal_domain, "cisce.org");
    } else if (slug.startsWith("rbse-")) {
      assert.deepEqual(board.official_urls, [
        "https://rajeduboard.rajasthan.gov.in/",
      ]);
      assert.equal(board.primary_portal_domain, "rajeduboard.rajasthan.gov.in");
    }

    const stageTitles = board.stages.map((s) => s.title).join(" | ");
    assert.match(stageTitles, /Unit Test 1/i);
    assert.match(stageTitles, /Half-Yearly/i);

    for (const st of board.stages) {
      assert.ok(st.typical_month, `${slug}:${st.stage_key} missing typical_month`);
      assert.match(
        String(st.stage_date ?? ""),
        /^\d{4}-\d{2}-\d{2}$/,
        `${slug}:${st.stage_key} must define valid YYYY-MM-DD stage_date`
      );
    }

    if (slug.endsWith("-class-9")) {
      assert.match(stageTitles, /Term 2/i);
      assert.match(stageTitles, /Annual/i);
    } else {
      assert.match(stageTitles, /Pre-Board 1/i);
      assert.match(stageTitles, /Pre-Board 2/i);
      assert.match(stageTitles, /Final Board/i);
    }
  }

  const sem = bySlug.get("college-semester-exam");
  assert.ok(sem, "Missing college-semester-exam template");
  assert.equal(sem.name, "College / University Semester Exam");
  assert.equal(sem.include_current_affairs, false);
  for (const expectedAlias of [
    "Semester Exam",
    "College Finals",
    "B.Tech Sem",
    "BA Sem",
    "LLB Sem",
    "Mid-Sem",
    "University Semester",
  ]) {
    assert.ok(
      sem.aliases.includes(expectedAlias),
      `college-semester-exam missing alias '${expectedAlias}'`
    );
  }
  const semStageTitles = sem.stages.map((s) => s.title).join(" | ");
  assert.match(semStageTitles, /Mid-Sem Examination/i);
  assert.match(semStageTitles, /Practical \/ Lab & Internal Assignment/i);
  assert.match(semStageTitles, /End-Sem University Examination/i);
});

test("fuzzy search accurately resolves CBSE, RBSE, ICSE, College Semester, and NLSAT queries", () => {
  clearExamCatalogCache();

  assert.equal(searchExamCatalog("Class 10 CBSE")[0]?.slug, "cbse-class-10");
  assert.equal(searchExamCatalog("10th CBSE")[0]?.slug, "cbse-class-10");
  assert.equal(searchExamCatalog("NCERT Class 10")[0]?.slug, "cbse-class-10");

  const class10 = searchExamCatalog("Class 10");
  assert.ok(class10.slice(0, 3).some((r) => r.slug === "cbse-class-10"));
  assert.ok(class10.slice(0, 3).some((r) => r.slug === "icse-class-10"));
  assert.ok(class10.slice(0, 3).some((r) => r.slug === "rbse-class-10"));

  assert.equal(searchExamCatalog("RBSE 9th")[0]?.slug, "rbse-class-9");
  assert.equal(searchExamCatalog("9th RBSE")[0]?.slug, "rbse-class-9");
  assert.equal(searchExamCatalog("RBSE 10th")[0]?.slug, "rbse-class-10");
  assert.equal(searchExamCatalog("ICSE 10")[0]?.slug, "icse-class-10");

  assert.equal(
    searchExamCatalog("Semester Exam")[0]?.slug,
    "college-semester-exam"
  );
  assert.equal(
    searchExamCatalog("B.Tech Sem")[0]?.slug,
    "college-semester-exam"
  );
  assert.equal(
    searchExamCatalog("LLB Sem")[0]?.slug,
    "college-semester-exam"
  );
  assert.equal(
    searchExamCatalog("Mid-Sem")[0]?.slug,
    "college-semester-exam"
  );

  // Existing starter-core search queries remain intact
  assert.equal(searchExamCatalog("NLSAT")[0]?.slug, "nlsat-llb");
  assert.equal(searchExamCatalog("IAS")[0]?.slug, "upsc-cse");
  assert.equal(searchExamCatalog("RJS")[0]?.slug, "rjs");
  assert.equal(searchExamCatalog("CA")[0]?.slug, "icai-ca");
  assert.equal(searchExamCatalog("India Law")[0]?.slug, "nlsat-llb");
});

test("nlsat-llb entry reflects verified 2027 dates, penalties, shortlist ratio, and official URLs", () => {
  clearExamCatalogCache();
  const nlsat = getExamCatalogEntryBySlug("nlsat-llb");
  assert.ok(nlsat);

  assert.deepEqual(nlsat.official_urls, [
    "https://www.nls.ac.in/news-events/nlsat-2027-admissions-notification/",
    "https://www.nls.ac.in/programme/3-year-llb-hons/#admission",
    "https://www.nls.ac.in/wp-content/uploads/2026/10/Notification-LLB-Hons.-Programme.pdf",
    "https://www.nls.ac.in/admissions/",
  ]);

  assert.match(nlsat.objective_statement ?? "", /2027-04-25/);
  assert.match(nlsat.objective_statement ?? "", /2027-03-23/);
  assert.match(nlsat.typical_cycle ?? "", /2027-04-25/);
  assert.match(nlsat.typical_cycle ?? "", /2027-03-23/);

  assert.equal(nlsat.stages.length, 1);
  assert.equal(nlsat.stages[0].stage_date, "2027-04-25");
  assert.equal(nlsat.stages[0].duration_minutes, 150);
  assert.equal(nlsat.stages[0].gate_rules.shortlist_ratio, 0.2);

  const partASections = nlsat.stages[0].sections.filter((s) =>
    s.section_key.startsWith("part-a-")
  );
  assert.equal(partASections.length, 3);
  const totalPartAMcqs = partASections.reduce(
    (sum, sec) => sum + (sec.question_count ?? 0),
    0
  );
  assert.equal(totalPartAMcqs, 75);
  for (const sec of partASections) {
    assert.equal(sec.scoring_rules.correct_marks, 1);
    assert.equal(sec.scoring_rules.wrong_penalty, 0.25);
    assert.equal(sec.scoring_rules.blank_penalty, 0.25);
  }

  const partBSections = nlsat.stages[0].sections.filter((s) =>
    s.section_key.startsWith("part-b-")
  );
  assert.equal(partBSections.length, 2);
  const totalPartBMarks = partBSections.reduce(
    (sum, sec) => sum + (sec.marks_weight ?? 0),
    0
  );
  assert.equal(totalPartBMarks, 75);

  assert.ok(
    nlsat.nodes.length >= 8 && nlsat.nodes.length <= 16,
    `Expected 8-16 starter nodes for nlsat-llb, got ${nlsat.nodes.length}`
  );
});
