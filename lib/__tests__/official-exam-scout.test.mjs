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

const { getDb, newId, nowIso } = await import("../db.ts");
const {
  stripHtmlToText,
  runOfficialExamScout,
  listTrackNoticeDiffs,
  getOfficialNoticeDiffById,
  resolveNoticeDiff,
} = await import("../agents/official-exam-scout.ts");

const createdTrackIds = [];

function seedTestExamTrack(overrides = {}) {
  const db = getDb();
  const trackId = `test-scout-track-${crypto.randomUUID()}`;
  const userId = overrides.userId ?? `test-scout-user-${crypto.randomUUID()}`;
  const ts = nowIso();
  const config = {
    official_urls: overrides.officialUrls ?? ["https://example.com/exam-notice"],
    application_deadline: overrides.applicationDeadline ?? "2027-03-23",
    correct_marks: overrides.correctMarks ?? 1,
    wrong_penalty: overrides.wrongPenalty ?? 0.25,
    unanswered_penalty: overrides.unansweredPenalty ?? 0.25,
    ...(overrides.extraConfig ?? {}),
  };

  const stage0Id = newId();
  const stage1Id = newId();
  const section0Id = newId();

  db.transaction(() => {
    db.prepare(
      `INSERT INTO goal_tracks (
        id, user_id, track_type, title, objective_statement,
        target_date, daily_minutes, config_json, status, created_at, updated_at
      ) VALUES (?, ?, 'exam', ?, 'Test objective', ?, ?, ?, 'active', ?, ?)`
    ).run(
      trackId,
      userId,
      overrides.title ?? "Test Official Scout Exam",
      overrides.targetDate !== undefined ? overrides.targetDate : "2027-04-25",
      overrides.dailyMinutes ?? 120,
      JSON.stringify(config),
      ts,
      ts
    );

    db.prepare(
      `INSERT INTO exam_stages (
        id, track_id, title, stage_kind, stage_date, duration_minutes, timer_mode, gate_rules_json, order_index
      ) VALUES (?, ?, ?, 'objective', ?, 150, 'combined', '{}', 0)`
    ).run(stage0Id, trackId, "Stage 1 — Preliminary Exam", "2027-04-25");

    db.prepare(
      `INSERT INTO exam_stages (
        id, track_id, title, stage_kind, stage_date, duration_minutes, timer_mode, gate_rules_json, order_index
      ) VALUES (?, ?, ?, 'subjective', ?, 180, 'combined', '{}', 1)`
    ).run(stage1Id, trackId, "Stage 2 — Mains Examination", "2027-06-15");

    db.prepare(
      `INSERT INTO exam_sections (
        id, track_id, stage_id, subject_id, title, modalities_json,
        question_count, marks_weight, section_duration_minutes,
        scoring_rules_json, is_optional, is_exempt, order_index
      ) VALUES (?, ?, ?, NULL, 'Objective Core', '["mcq_single"]', 75, 75, 75, ?, 0, 0, 0)`
    ).run(
      section0Id,
      trackId,
      stage0Id,
      JSON.stringify({
        correct_marks: overrides.correctMarks ?? 1,
        wrong_penalty: overrides.wrongPenalty ?? 0.25,
        blank_penalty: overrides.unansweredPenalty ?? 0.25,
      })
    );
  })();

  createdTrackIds.push(trackId);
  return { trackId, userId, stage0Id, stage1Id, section0Id };
}

after(() => {
  if (createdTrackIds.length === 0) return;
  const db = getDb();
  const delTrack = db.prepare("DELETE FROM goal_tracks WHERE id = ?");
  db.transaction(() => {
    for (const id of createdTrackIds) {
      delTrack.run(id);
    }
  })();
});

test("stripHtmlToText removes scripts/styles and preserves table rows cleanly", () => {
  const html = `
    <html>
      <head>
        <style>.hidden { display: none; }</style>
        <script>window.__secret = "ignore me";</script>
      </head>
      <body>
        <h1>Official Notice &amp; Schedule</h1>
        <table>
          <tr><th>Milestone</th><th>Revised Date</th></tr>
          <tr><td>Exam Date</td><td>11 May 2027</td></tr>
          <tr><td>Last Date to Apply</td><td>April 5, 2027</td></tr>
        </table>
      </body>
    </html>
  `;
  const text = stripHtmlToText(html);
  assert.equal(text.includes("ignore me"), false);
  assert.equal(text.includes("display: none"), false);
  assert.ok(text.includes("Official Notice & Schedule"));
  assert.ok(text.includes("Exam Date | 11 May 2027"));
  assert.ok(text.includes("Last Date to Apply | April 5, 2027"));
});

test("runOfficialExamScout detects schedule, deadline, stage, and marking diffs from mocked HTML without auto-mutating track", async () => {
  const { trackId, stage1Id } = seedTestExamTrack();
  let capturedSignal = null;

  const sampleHtml = `
    <!doctype html>
    <html>
      <body>
        <main>
          <h2>Revised Notification 2027</h2>
          <table>
            <tr><td>Revised Exam Date</td><td>11 May 2027</td></tr>
            <tr><td>Last Date to Apply</td><td>April 5, 2027</td></tr>
            <tr><td>Stage 2 Mains Date</td><td>20/06/2027</td></tr>
          </table>
          <p>
            Updated Marking Scheme: +4 marks for each correct answer.
            1 mark deducted for each wrong answer.
            0 marks deducted for each unanswered question.
            Recommended daily study target: 180 minutes per day.
          </p>
        </main>
      </body>
    </html>
  `;

  const mockFetch = async (_url, init) => {
    capturedSignal = init?.signal ?? null;
    return new Response(sampleHtml, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  };

  const result = await runOfficialExamScout({
    trackId,
    useAi: false,
    fetchImpl: mockFetch,
  });

  assert.equal(result.portalStatus, "ok");
  assert.deepEqual(result.checkedUrls, ["https://example.com/exam-notice"]);
  assert.ok(capturedSignal instanceof AbortSignal);

  const byField = new Map(
    result.detectedDiffs.map((d) => [d.detected_field, d])
  );
  assert.equal(byField.get("target_date")?.old_value, "2027-04-25");
  assert.equal(byField.get("target_date")?.new_value, "2027-05-11");

  assert.equal(byField.get("application_deadline")?.old_value, "2027-03-23");
  assert.equal(byField.get("application_deadline")?.new_value, "2027-04-05");

  assert.equal(byField.get("stage_1_date")?.old_value, "2027-06-15");
  assert.equal(byField.get("stage_1_date")?.new_value, "2027-06-20");

  assert.equal(byField.get("correct_marks")?.old_value, "1");
  assert.equal(byField.get("correct_marks")?.new_value, "4");

  assert.equal(byField.get("wrong_penalty")?.old_value, "0.25");
  assert.equal(byField.get("wrong_penalty")?.new_value, "1");

  assert.equal(byField.get("unanswered_penalty")?.old_value, "0.25");
  assert.equal(byField.get("unanswered_penalty")?.new_value, "0");

  assert.equal(byField.get("daily_minutes")?.old_value, "120");
  assert.equal(byField.get("daily_minutes")?.new_value, "180");

  // Verify track and stage rows were NOT overwritten automatically
  const db = getDb();
  const trackRow = db
    .prepare("SELECT target_date, daily_minutes FROM goal_tracks WHERE id = ?")
    .get(trackId);
  assert.equal(trackRow.target_date, "2027-04-25");
  assert.equal(trackRow.daily_minutes, 120);

  const stage1Row = db
    .prepare("SELECT stage_date FROM exam_stages WHERE id = ?")
    .get(stage1Id);
  assert.equal(stage1Row.stage_date, "2027-06-15");

  // Re-running with identical notice is idempotent (deduplicates pending diffs)
  const secondRun = await runOfficialExamScout({
    trackId,
    useAi: false,
    fetchImpl: mockFetch,
  });
  assert.equal(secondRun.portalStatus, "ok");
  assert.equal(secondRun.detectedDiffs.length, 0);
  assert.equal(secondRun.skippedIdenticalCount, 7);
  assert.equal((await listTrackNoticeDiffs(trackId, "pending")).length, 7);
});

test("runOfficialExamScout skips identical current values and honors dryRun", async () => {
  const { trackId } = seedTestExamTrack({
    targetDate: "2027-05-11",
    applicationDeadline: "2027-04-05",
    correctMarks: 4,
    wrongPenalty: 1,
    unansweredPenalty: 0,
    dailyMinutes: 150,
  });

  const brochure = `
    Official Exam Date: 2027-05-11
    Application Deadline: 05/04/2027
    Correct: +4, Wrong: -1.0, Unanswered: 0
    Exam duration: 150 minutes
  `;

  const identicalRes = await runOfficialExamScout({
    trackId,
    officialUrls: [],
    brochureText: brochure,
    useAi: false,
  });
  assert.equal(identicalRes.portalStatus, "offline_brochure_only");
  assert.equal(identicalRes.detectedDiffs.length, 0);
  assert.ok(identicalRes.skippedIdenticalCount >= 5);
  assert.equal((await listTrackNoticeDiffs(trackId)).length, 0);

  // dryRun previews deltas without writing to SQLite
  const dryRes = await runOfficialExamScout({
    trackId,
    officialUrls: [],
    brochureText: "Revised Exam Date: 2027-05-20. Stage 1 Date: 2027-05-20.",
    useAi: false,
    dryRun: true,
  });
  assert.equal(dryRes.portalStatus, "offline_brochure_only");
  assert.equal(dryRes.detectedDiffs.length, 2);
  assert.equal((await listTrackNoticeDiffs(trackId)).length, 0);
});

test("runOfficialExamScout falls back gracefully to portal_unreachable on 403, 429, timeout, network error, and SSRF private IPs", async () => {
  const { trackId } = seedTestExamTrack();

  // 1) HTTP 403 Forbidden
  const res403 = await runOfficialExamScout({
    trackId,
    useAi: false,
    fetchImpl: async () => new Response("Forbidden", { status: 403 }),
  });
  assert.equal(res403.portalStatus, "portal_unreachable");
  assert.equal(res403.detectedDiffs.length, 0);
  assert.ok(res403.warnings.some((w) => w.includes("403")));

  // 2) HTTP 429 Rate Limit
  const res429 = await runOfficialExamScout({
    trackId,
    useAi: false,
    fetchImpl: async () => new Response("Too Many Requests", { status: 429 }),
  });
  assert.equal(res429.portalStatus, "portal_unreachable");
  assert.ok(res429.warnings.some((w) => w.includes("429")));

  // 3) TimeoutError / Network failure
  const resTimeout = await runOfficialExamScout({
    trackId,
    useAi: false,
    fetchImpl: async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    },
  });
  assert.equal(resTimeout.portalStatus, "portal_unreachable");
  assert.ok(resTimeout.warnings.some((w) => /timed out/i.test(w)));

  // 3b) Network failure (ECONNREFUSED)
  const resNetErr = await runOfficialExamScout({
    trackId,
    useAi: false,
    fetchImpl: async () => {
      throw new Error("fetch failed: ECONNREFUSED");
    },
  });
  assert.equal(resNetErr.portalStatus, "portal_unreachable");
  assert.ok(resNetErr.warnings.some((w) => /ECONNREFUSED/i.test(w)));

  // 4) SSRF guard blocks private/loopback/metadata URLs BEFORE calling fetchImpl
  let ssrfFetchCalls = 0;
  const ssrfRes = await runOfficialExamScout({
    trackId,
    officialUrls: [
      "http://127.0.0.1:8080/internal",
      "http://169.254.169.254/latest/meta-data",
      "http://192.168.1.10/admin",
      "http://localhost:3000/api/secret",
    ],
    useAi: false,
    fetchImpl: async () => {
      ssrfFetchCalls += 1;
      return new Response("Exam Date: 2027-12-31", { status: 200 });
    },
  });
  assert.equal(ssrfFetchCalls, 0);
  assert.equal(ssrfRes.portalStatus, "portal_unreachable");
  assert.equal(ssrfRes.detectedDiffs.length, 0);
  assert.equal(ssrfRes.warnings.length, 4);
  assert.ok(ssrfRes.warnings.every((w) => /Blocked/i.test(w)));

  // 5) SSRF redirect guard blocks 302 redirect to loopback IP
  let redirectFetchCalls = 0;
  const redirectRes = await runOfficialExamScout({
    trackId,
    officialUrls: ["https://example.com/redirect-notice"],
    useAi: false,
    fetchImpl: async () => {
      redirectFetchCalls += 1;
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/internal" },
      });
    },
  });
  assert.equal(redirectFetchCalls, 1);
  assert.equal(redirectRes.portalStatus, "portal_unreachable");
  assert.ok(redirectRes.warnings.some((w) => /Blocked/i.test(w)));
});

test("resolveNoticeDiff atomically applies or dismisses diffs, enforces ownership, and dedups post-apply", async () => {
  const { trackId, userId, stage1Id, section0Id } = seedTestExamTrack();

  const res = await runOfficialExamScout({
    trackId,
    officialUrls: [],
    brochureText: `
      Exam Date postponed from 25 April 2027 to 18 May 2027.
      Last Date to Apply: 2027-04-10.
      Stage 2 Exam Date: 2027-07-04.
      Negative marking: 1/3 mark deducted for each wrong answer.
      No penalty for unanswered questions.
      Daily study target: 210 minutes per day.
    `,
    useAi: false,
  });

  assert.equal(res.portalStatus, "offline_brochure_only");
  const diffs = await listTrackNoticeDiffs(trackId, "pending");
  const byField = new Map(diffs.map((d) => [d.detected_field, d]));

  assert.equal(byField.get("target_date")?.new_value, "2027-05-18");
  assert.equal(byField.get("application_deadline")?.new_value, "2027-04-10");
  assert.equal(byField.get("stage_1_date")?.new_value, "2027-07-04");
  assert.equal(byField.get("wrong_penalty")?.new_value, "0.333");
  assert.equal(byField.get("unanswered_penalty")?.new_value, "0");
  assert.equal(byField.get("daily_minutes")?.new_value, "210");

  // Wrong owner must be rejected cleanly
  await assert.rejects(
    () =>
      resolveNoticeDiff({
        diffId: byField.get("target_date").id,
        action: "apply",
        userId: "unauthorized-other-user",
      }),
    (err) => err && err.status === 404
  );

  // Apply target_date, application_deadline, stage_1_date, wrong_penalty, unanswered_penalty
  for (const field of [
    "target_date",
    "application_deadline",
    "stage_1_date",
    "wrong_penalty",
    "unanswered_penalty",
  ]) {
    const diff = byField.get(field);
    const resolved = await resolveNoticeDiff({
      diffId: diff.id,
      action: "apply",
      userId,
    });
    assert.equal(resolved.diff.status, "applied");
    assert.ok(resolved.diff.resolved_at);
    assert.ok(resolved.updatedTrack);
  }

  // Dismiss daily_minutes (should NOT update goal_tracks.daily_minutes)
  const dismissRes = await resolveNoticeDiff({
    diffId: byField.get("daily_minutes").id,
    action: "dismiss",
    userId,
  });
  assert.equal(dismissRes.diff.status, "dismissed");
  assert.ok(dismissRes.diff.resolved_at);
  assert.equal(dismissRes.updatedTrack, null);

  // Verify persisted SQLite state
  const db = getDb();
  const trackAfter = db
    .prepare("SELECT * FROM goal_tracks WHERE id = ?")
    .get(trackId);
  assert.equal(trackAfter.target_date, "2027-05-18");
  assert.equal(trackAfter.daily_minutes, 120);

  const cfgAfter = JSON.parse(trackAfter.config_json);
  assert.equal(cfgAfter.application_deadline, "2027-04-10");
  assert.equal(cfgAfter.wrong_penalty, 0.333);
  assert.equal(cfgAfter.unanswered_penalty, 0);

  const stage1After = db
    .prepare("SELECT stage_date FROM exam_stages WHERE id = ?")
    .get(stage1Id);
  assert.equal(stage1After.stage_date, "2027-07-04");

  const sectionAfter = db
    .prepare("SELECT scoring_rules_json FROM exam_sections WHERE id = ?")
    .get(section0Id);
  const secScoring = JSON.parse(sectionAfter.scoring_rules_json);
  assert.equal(secScoring.wrong_penalty, 0.333);
  assert.equal(secScoring.blank_penalty, 0);

  assert.equal((await listTrackNoticeDiffs(trackId, "pending")).length, 0);
  assert.equal((await listTrackNoticeDiffs(trackId, "applied")).length, 5);
  assert.equal((await listTrackNoticeDiffs(trackId, "dismissed")).length, 1);

  const singleDiff = await getOfficialNoticeDiffById(byField.get("target_date").id);
  assert.equal(singleDiff?.status, "applied");

  // Re-running scout with the same notice after Apply must deduplicate applied diffs (0 new pending diffs)
  const rerunAfterApply = await runOfficialExamScout({
    trackId,
    officialUrls: [],
    brochureText: `
      Exam Date: May 18, 2027.
      Last Date to Apply: 10 April 2027.
      Stage 2 Exam Date: 04/07/2027.
      Negative marking: 0.333 marks deducted for each wrong answer.
      No penalty for unanswered questions.
    `,
    useAi: false,
  });
  assert.equal(rerunAfterApply.portalStatus, "offline_brochure_only");
  assert.equal(rerunAfterApply.detectedDiffs.length, 0);
  assert.ok(rerunAfterApply.skippedIdenticalCount >= 5);
  assert.equal((await listTrackNoticeDiffs(trackId, "pending")).length, 0);
});

test("runOfficialExamScout parses 'no negative marking' and Month DD, YYYY formats cleanly offline", async () => {
  const { trackId } = seedTestExamTrack({
    targetDate: "2027-01-01",
    wrongPenalty: 0.5,
    unansweredPenalty: 0.25,
  });

  const res = await runOfficialExamScout({
    trackId,
    officialUrls: [],
    brochureText: `
      Official Exam Date: September 19, 2027
      Registration closes on 25 August 2027
      There is no negative marking for incorrect responses and no penalty for blank questions.
    `,
    useAi: false,
  });

  assert.equal(res.portalStatus, "offline_brochure_only");
  const byField = new Map(
    res.detectedDiffs.map((d) => [d.detected_field, d])
  );
  assert.equal(byField.get("target_date")?.new_value, "2027-09-19");
  assert.equal(byField.get("application_deadline")?.new_value, "2027-08-25");
  assert.equal(byField.get("wrong_penalty")?.new_value, "0");
  assert.equal(byField.get("unanswered_penalty")?.new_value, "0");
});
