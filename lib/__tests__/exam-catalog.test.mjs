import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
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
  listExamCatalogSummaries,
  searchExamCatalog,
  validateExamCatalogEntry,
  clearExamCatalogCache,
} = await import("../exam/catalog.ts");

const EXPECTED_STARTER_SLUGS = [
  "nlsat-llb",
  "upsc-cse",
  "rjs",
  "jee-main",
  "jee-advanced",
  "neet-ug",
  "neet-pg",
  "icai-ca",
  "cat",
  "digital-sat",
  "act",
  "toefl-ibt",
  "gaokao",
  "suneung",
];

test("loads and validates all 14 starter core exams from starter-core.json", () => {
  clearExamCatalogCache();
  const catalog = loadExamCatalog();
  const starterRaw = JSON.parse(
    fs.readFileSync(
      path.join(ROOT_DIR, "data/exam-catalog/starter-core.json"),
      "utf8"
    )
  );

  assert.equal(starterRaw.length, 14);
  assert.ok(catalog.length >= 14);
  const slugs = new Set(catalog.map((e) => e.slug));
  for (const expectedSlug of EXPECTED_STARTER_SLUGS) {
    assert.ok(slugs.has(expectedSlug), `Missing starter exam '${expectedSlug}'`);
  }

  for (const entry of catalog) {
    const check = validateExamCatalogEntry(entry, entry.slug);
    assert.equal(
      check.valid,
      true,
      `Validation failed for ${entry.slug}: ${check.errors.join("; ")}`
    );
    if (EXPECTED_STARTER_SLUGS.includes(entry.slug)) {
      assert.ok(
        entry.nodes.length >= 8 && entry.nodes.length <= 16,
        `${entry.slug} expected 8-16 starter nodes, got ${entry.nodes.length}`
      );
    }
    assert.ok(entry.official_urls.length >= 1);
    assert.ok(entry.stages.length >= 1);
  }
});

test("domain-specific rules match verified blueprints for key starter exams", () => {
  const nlsat = getExamCatalogEntryBySlug("nlsat-llb");
  assert.ok(nlsat);
  assert.ok(nlsat.official_urls.includes("https://www.nls.ac.in/admissions/"));
  assert.ok(
    nlsat.official_urls.includes(
      "https://www.nls.ac.in/news-events/nlsat-2027-admissions-notification/"
    )
  );
  assert.equal(nlsat.stages.length, 1);
  assert.equal(nlsat.stages[0].duration_minutes, 150);
  assert.equal(nlsat.stages[0].gate_rules.shortlist_ratio, 0.2);
  const partARc = nlsat.stages[0].sections.find((s) => s.section_key === "part-a-rc");
  assert.equal(partARc?.scoring_rules.correct_marks, 1);
  assert.equal(partARc?.scoring_rules.wrong_penalty, 0.25);
  assert.equal(partARc?.scoring_rules.blank_penalty, 0.25);
  assert.equal(nlsat.subjective_templates?.length, 2);
  assert.equal(nlsat.subjective_templates?.[0].editable, true);

  const upsc = getExamCatalogEntryBySlug("upsc-cse");
  assert.ok(upsc);
  assert.equal(upsc.stages.length, 3);
  const csat = upsc.stages[0].sections.find((s) => s.section_key === "prelims-csat");
  assert.equal(csat?.scoring_rules.is_qualifying_only, true);
  assert.equal(csat?.scoring_rules.sectional_cutoff, 33);
  assert.equal(upsc.stages[1].sections.length, 9);
  const sharedPolityNode = upsc.nodes.find((n) => n.node_key === "polity-constitution");
  assert.ok(sharedPolityNode?.stage_targets?.some((t) => t.stage_key === "prelims"));
  assert.ok(sharedPolityNode?.stage_targets?.some((t) => t.stage_key === "mains"));

  const rjs = getExamCatalogEntryBySlug("rjs");
  assert.ok(rjs);
  assert.equal(rjs.stages.length, 3);
  assert.equal(rjs.stages[0].sections[0].question_count, 70);
  assert.equal(rjs.stages[0].sections[1].question_count, 30);
  assert.equal(rjs.stages[0].sections[0].scoring_rules.wrong_penalty, 0);
  assert.equal(rjs.stages[1].sections.length, 4);

  const ca = getExamCatalogEntryBySlug("icai-ca");
  assert.ok(ca);
  assert.equal(ca.stages.length, 4);
  assert.equal(ca.stages[1].gate_rules.exemption_threshold, 60);
  assert.equal(ca.stages[2].stage_kind, "practical_training");
  assert.equal(ca.stages[3].gate_rules.exemption_threshold, 60);

  const sat = getExamCatalogEntryBySlug("digital-sat");
  assert.ok(sat);
  assert.equal(sat.stages[0].stage_kind, "adaptive");
  assert.equal(sat.stages[0].timer_mode, "per_module_adaptive");
  assert.equal(sat.stages[0].sections[0].scoring_rules.wrong_penalty, 0);
  assert.ok(sat.stages[0].sections[0].scoring_rules.adaptive_routing);

  const neetPg = getExamCatalogEntryBySlug("neet-pg");
  assert.ok(neetPg);
  assert.equal(neetPg.stages[0].timer_mode, "strict_sectional_lock");
  assert.equal(neetPg.stages[0].sections.length, 5);

  const cat = getExamCatalogEntryBySlug("cat");
  assert.ok(cat);
  const varcTita = cat.stages[0].sections.find((s) => s.section_key === "cat-varc-tita");
  assert.equal(varcTita?.scoring_rules.correct_marks, 3);
  assert.equal(varcTita?.scoring_rules.wrong_penalty, 0);

  const toefl = getExamCatalogEntryBySlug("toefl-ibt");
  assert.ok(toefl);
  assert.equal(toefl.stages[0].sections.length, 4);

  assert.equal(getExamCatalogEntryBySlug("non-existent-exam"), null);
});

test("fuzzy search accurately ranks Latin, acronym, alias, CJK, and Hangul queries", () => {
  const summaries = listExamCatalogSummaries();
  assert.ok(summaries.length >= 14);
  assert.equal(searchExamCatalog("", 5).length, 5);

  const iasResults = searchExamCatalog("IAS");
  assert.equal(iasResults[0]?.slug, "upsc-cse");
  assert.equal(iasResults[0]?.matched_alias, "IAS");

  const rjsResults = searchExamCatalog("RJS");
  assert.equal(rjsResults[0]?.slug, "rjs");

  const csatResults = searchExamCatalog("CSAT");
  assert.equal(csatResults[0]?.slug, "suneung");
  assert.ok(csatResults.some((r) => r.slug === "upsc-cse"));

  const hangulResults = searchExamCatalog("수능");
  assert.equal(hangulResults[0]?.slug, "suneung");
  assert.equal(hangulResults[0]?.matched_alias, "수능");

  const cjkResults = searchExamCatalog("高考");
  assert.equal(cjkResults[0]?.slug, "gaokao");
  assert.equal(cjkResults[0]?.matched_alias, "高考");

  const caResults = searchExamCatalog("CA");
  assert.equal(caResults[0]?.slug, "icai-ca");
  assert.equal(caResults[0]?.matched_alias, "CA");

  const satResults = searchExamCatalog("SAT");
  assert.equal(satResults[0]?.slug, "digital-sat");

  const jeeResults = searchExamCatalog("JEE");
  assert.ok(
    jeeResults.slice(0, 2).some((r) => r.slug === "jee-main") &&
      jeeResults.slice(0, 2).some((r) => r.slug === "jee-advanced")
  );

  const nlsatResults = searchExamCatalog("NLSAT");
  assert.equal(nlsatResults[0]?.slug, "nlsat-llb");
  assert.equal(nlsatResults[0]?.matched_alias, "NLSAT");

  // Typo & multi-token tolerance
  assert.equal(searchExamCatalog("gokao")[0]?.slug, "gaokao");
  assert.equal(searchExamCatalog("nlisu")[0]?.slug, "nlsat-llb");
  const indiaLaw = searchExamCatalog("India Law");
  assert.equal(indiaLaw[0]?.slug, "nlsat-llb");
});

test("supports multi-file JSON catalog scalability and invalidation without code changes", (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-catalog-scale-"));
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    clearExamCatalogCache();
  });

  const coreRaw = JSON.parse(
    fs.readFileSync(
      path.join(ROOT_DIR, "data/exam-catalog/starter-core.json"),
      "utf8"
    )
  );
  // Write first file as JSON array subset (first 2 exams)
  fs.writeFileSync(
    path.join(tempDir, "01-core-subset.json"),
    JSON.stringify(coreRaw.slice(0, 2), null, 2),
    "utf8"
  );

  assert.equal(loadExamCatalog(tempDir).length, 2);

  // Add second file using { exams: [...] } wrapper format
  const syntheticExam = {
    slug: "gmat-focus",
    name: "GMAT Focus Edition",
    acronym: "GMAT",
    country: "Global",
    category: "Graduate Business",
    conducting_body: "GMAC",
    aliases: ["GMAT", "GMAT Focus", "Graduate Management Admission Test"],
    official_urls: ["https://www.mba.com/exams/gmat-focus-edition"],
    primary_portal_domain: "mba.com",
    default_daily_minutes: 90,
    include_current_affairs: false,
    stages: [
      {
        stage_key: "gmat-cbt",
        title: "GMAT Focus Adaptive Sections",
        stage_kind: "adaptive",
        timer_mode: "per_module_adaptive",
        gate_rules: { counts_toward_merit: true },
        sections: [
          {
            section_key: "gmat-quant",
            title: "Quantitative Reasoning",
            modalities: ["mcq_single"],
            question_count: 21,
            marks_weight: 90,
            section_duration_minutes: 45,
            scoring_rules: { correct_marks: 1, wrong_penalty: 0, blank_penalty: 0 },
          },
        ],
      },
    ],
    nodes: [
      {
        node_key: "gmat-quant-root",
        parent_key: null,
        title: "Quantitative Problem Solving",
        node_kind: "skill_competency",
        weight: 100,
        estimated_minutes: 90,
        order_index: 10,
        section_key: "gmat-quant",
      },
    ],
    edges: [],
  };

  fs.writeFileSync(
    path.join(tempDir, "02-business-global.json"),
    JSON.stringify({ exams: [syntheticExam] }, null, 2),
    "utf8"
  );

  const scaledCatalog = loadExamCatalog(tempDir);
  assert.equal(scaledCatalog.length, 3);
  assert.equal(getExamCatalogEntryBySlug("gmat-focus", tempDir)?.acronym, "GMAT");
  assert.equal(searchExamCatalog("GMAT", 5, tempDir)[0]?.slug, "gmat-focus");

  // Validation rejects out-of-order parent_key
  const broken = structuredClone(syntheticExam);
  broken.nodes = [
    {
      node_key: "child-first",
      parent_key: "parent-second",
      title: "Child",
      node_kind: "knowledge_topic",
      weight: 10,
      estimated_minutes: 20,
      order_index: 10,
    },
    {
      node_key: "parent-second",
      parent_key: null,
      title: "Parent",
      node_kind: "knowledge_topic",
      weight: 10,
      estimated_minutes: 20,
      order_index: 5,
    },
  ];
  const brokenValidation = validateExamCatalogEntry(broken, "broken-test");
  assert.equal(brokenValidation.valid, false);
  assert.ok(
    brokenValidation.errors.some((err) => err.includes("appears before its parent_key"))
  );
});
