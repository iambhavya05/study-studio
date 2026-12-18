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
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "study-studio-feedback-"));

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
    if (specifier === "next/server") {
      const target = path.join(ROOT_DIR, "node_modules", "next", "server.js");
      if (fs.existsSync(target)) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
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

process.env.ALLOW_LOCAL_GUEST = "false";
process.env.DISABLE_DB_AUTO_BACKUP = "true";
process.env.FEEDBACK_OWNER_NAME = "Bhavya Choudhary";
process.env.FEEDBACK_OWNER_EMAIL = "owner@example.com";
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_API_KEY;

process.chdir(TEMP_DIR);

const { getDb, newId, nowIso, setSetting, deleteSetting, LOCAL_GUEST_USER_ID } =
  await import("../db.ts");
const { SESSION_COOKIE_NAME, createUserSession } = await import(
  "../auth/session.ts"
);
const { isFeedbackOwner, getFeedbackOwnerLabel } = await import(
  "../auth/feedback-owner.ts"
);
const { sanitizeInteractionEvents, sanitizeRoute } = await import(
  "../feedback/store.ts"
);
const { FeedbackAiError, HELIUM_FEEDBACK_MODEL, generateFeedbackPrompt } =
  await import("../feedback/helium-prompt.ts");
const { GET: feedbackGet, POST: feedbackPost } = await import(
  "../../app/api/feedback/route.ts"
);
const { POST: sessionPost } = await import(
  "../../app/api/feedback/session/route.ts"
);
const {
  GET: feedbackItemGet,
  PATCH: feedbackItemPatch,
  DELETE: feedbackItemDelete,
} = await import("../../app/api/feedback/[id]/route.ts");
const { GET: promptsGet } = await import(
  "../../app/api/feedback/prompts/route.ts"
);
const { POST: generatePromptPost } = await import(
  "../../app/api/feedback/generate-prompt/route.ts"
);
const { NextRequest } = await import("next/server");

async function createTestUser({ email, displayName, role = "learner" }) {
  const id = newId();
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO users (id, email, display_name, avatar_url, password_hash, google_sub, email_verified_at, role, created_at, updated_at)
       VALUES (?, ?, ?, NULL, 'hash', NULL, ?, ?, ?, ?)`
    )
    .run(id, email, displayName, ts, role, ts, ts);
  const { rawToken } = await createUserSession(id);
  return {
    id,
    email,
    display_name: displayName,
    role,
    cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
  };
}

function makeReq(url, { method = "GET", cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return new NextRequest(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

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

test("isFeedbackOwner never trusts display_name and honors role, owner email, and explicit local guest flag", () => {
  assert.equal(getFeedbackOwnerLabel(), "Bhavya Choudhary");

  // Spoofed display_name MUST NOT grant owner access
  assert.equal(
    isFeedbackOwner({
      id: "u-spoof",
      email: "attacker@example.com",
      display_name: "Bhavya Choudhary",
      role: "learner",
    }),
    false
  );

  // Case-insensitive configured FEEDBACK_OWNER_EMAIL grants owner access
  assert.equal(
    isFeedbackOwner({
      id: "u-owner-email",
      email: "OWNER@EXAMPLE.COM",
      display_name: "Different Label",
      role: "learner",
    }),
    true
  );

  // role='owner' or 'admin' grants owner access
  assert.equal(
    isFeedbackOwner({
      id: "u-role-owner",
      email: "someone@example.com",
      role: "owner",
    }),
    true
  );
  assert.equal(
    isFeedbackOwner({
      id: "u-role-admin",
      email: "admin@example.com",
      role: "admin",
    }),
    true
  );

  // __local__ only when ALLOW_LOCAL_GUEST === "true"
  process.env.ALLOW_LOCAL_GUEST = "false";
  assert.equal(
    isFeedbackOwner({
      id: LOCAL_GUEST_USER_ID,
      email: "local@localhost",
      role: "local",
    }),
    false
  );
  process.env.ALLOW_LOCAL_GUEST = "true";
  assert.equal(
    isFeedbackOwner({
      id: LOCAL_GUEST_USER_ID,
      email: "local@localhost",
      role: "local",
    }),
    true
  );
  process.env.ALLOW_LOCAL_GUEST = "false";
});

test("sanitizeRoute and sanitizeInteractionEvents strip secrets, drop sensitive meta keys, and cap at 50 events", () => {
  const cleanedRoute = sanitizeRoute(
    "https://app.example.com/study/abc?token=secret123&api_key=AIzaSy1234567890123456789&tab=notes&code=oauthcode#access_token=bad"
  );
  assert.equal(cleanedRoute, "/study/abc?tab=notes");

  const noisyEvents = Array.from({ length: 65 }, (_, i) => ({
    type: i % 2 === 0 ? "click" : "route",
    label:
      i === 64
        ? `Clicked Bearer top-secret-token and sk-1234567890abcdef ${"x".repeat(300)}`
        : `Event #${i}`,
    route: `/workspace?token=tok-${i}&page=${i}`,
    ts: new Date(Date.UTC(2026, 11, 19, 0, 0, i)).toISOString(),
    meta: {
      safeKey: `ok ${i}`,
      api_key: "AIzaSySUPERSECRET1234567890",
      password: "pw",
      token: "tok",
      longVal: "y".repeat(300),
    },
  }));

  const sanitized = sanitizeInteractionEvents(noisyEvents);
  assert.equal(sanitized.length, 50);
  assert.equal(sanitized[0].label, "Event #15");
  const last = sanitized[49];
  assert.ok(last.label.length <= 160);
  assert.ok(!last.label.includes("top-secret-token"));
  assert.ok(!last.label.includes("sk-1234567890abcdef"));
  assert.ok(!last.route.includes("token="));
  assert.equal(last.route, "/workspace?page=64");
  assert.equal(last.meta.api_key, undefined);
  assert.equal(last.meta.password, undefined);
  assert.equal(last.meta.token, undefined);
  assert.ok(last.meta.longVal.length <= 160);
});

test("End-to-end feedback API: all 4 marks, empty_space, sanitized sessions, isolation, 403s, and owner triage/delete", async () => {
  // Unauthenticated -> 401
  const unauthRes = await feedbackGet(makeReq("http://localhost:3000/api/feedback"));
  assert.equal(unauthRes.status, 401);

  const testerA = await createTestUser({
    email: "tester-a@example.com",
    displayName: "Bhavya Choudhary", // deliberately spoofed display_name
  });
  const testerB = await createTestUser({
    email: "tester-b@example.com",
    displayName: "Tester B",
  });
  const owner = await createTestUser({
    email: "owner@example.com",
    displayName: "Bhavya Choudhary",
  });

  // 1. Tester A buffers sanitized session events (60 events -> capped to 50)
  const sessionRes = await sessionPost(
    makeReq("http://localhost:3000/api/feedback/session", {
      method: "POST",
      cookie: testerA.cookie,
      body: {
        id: "sess-tester-a-001",
        currentRoute: "/study/subj-1?token=secret-query&view=read",
        userAgent: "TestAgent/1.0",
        viewportJson: { width: 1440, height: 900, dpr: 2 },
        events: Array.from({ length: 60 }, (_, idx) => ({
          type: "click",
          label: `btn-${idx}`,
          route: `/study/subj-1?api_key=hidden-${idx}&step=${idx}`,
          ts: new Date(Date.UTC(2026, 11, 19, 1, 0, idx)).toISOString(),
        })),
      },
    })
  );
  assert.equal(sessionRes.status, 200);
  const sessionData = await sessionRes.json();
  assert.equal(sessionData.sessionId, "sess-tester-a-001");
  assert.equal(sessionData.eventCount, 50);

  // Tester B cannot overwrite Tester A's session -> 403
  const hijackRes = await sessionPost(
    makeReq("http://localhost:3000/api/feedback/session", {
      method: "POST",
      cookie: testerB.cookie,
      body: {
        id: "sess-tester-a-001",
        currentRoute: "/hacked",
        events: [],
      },
    })
  );
  assert.equal(hijackRes.status, 403);

  // 2. Tester A posts all 4 marks (including empty_space)
  const marks = [
    { mark: "clear", kind: "element", note: "Top bar pill is crisp." },
    { mark: "confusing", kind: "element", note: "Label unclear on CTA." },
    { mark: "missing_needed", kind: "empty_space", note: "Need quick filter here." },
    { mark: "unwanted", kind: "element", note: "Extra badge clutters header." },
  ];
  const createdIds = [];
  for (const m of marks) {
    const res = await feedbackPost(
      makeReq("http://localhost:3000/api/feedback", {
        method: "POST",
        cookie: testerA.cookie,
        body: {
          route: "/study/subj-1?token=dropme&tab=read",
          elementMark: m.mark,
          targetKind: m.kind,
          elementLabel: `Target ${m.mark}`,
          elementSelector: `[data-testid='${m.mark}']`,
          elementTag: m.kind === "empty_space" ? "div" : "button",
          featureKey: `feat.${m.mark}`,
          bboxJson: { x: 10, y: 20, width: 120, height: 36 },
          pointJson: { x: 40, y: 38 },
          viewportJson: { width: 1440, height: 900, dpr: 2 },
          sessionId: "sess-tester-a-001",
          note: m.note,
          severity: m.mark === "confusing" ? "high" : "medium",
        },
      })
    );
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.ownerLabel, "Bhavya Choudhary");
    assert.equal(data.item.element_mark, m.mark);
    assert.equal(data.item.target_kind, m.kind);
    assert.equal(data.item.route, "/study/subj-1?tab=read");
    assert.equal(data.item.recent_events.length, 50);
    assert.equal(data.item.author_name, "Bhavya Choudhary");
    assert.equal(data.item.author_email, "tester-a@example.com");
    createdIds.push(data.item.id);
  }

  // Tester B posts 1 item
  const bRes = await feedbackPost(
    makeReq("http://localhost:3000/api/feedback", {
      method: "POST",
      cookie: testerB.cookie,
      body: {
        route: "/exam",
        elementMark: "confusing",
        targetKind: "element",
        note: "Tester B feedback item",
      },
    })
  );
  assert.equal(bRes.status, 201);
  const bItem = (await bRes.json()).item;

  // 3. Tester isolation: Tester A sees only their 4 items
  const aMineRes = await feedbackGet(
    makeReq("http://localhost:3000/api/feedback?scope=mine", {
      cookie: testerA.cookie,
    })
  );
  assert.equal(aMineRes.status, 200);
  const aMine = await aMineRes.json();
  assert.equal(aMine.isOwner, false);
  assert.equal(aMine.items.length, 4);
  assert.equal(aMine.counts.total, 4);
  assert.equal(aMine.counts.clear, 1);
  assert.equal(aMine.counts.confusing, 1);
  assert.equal(aMine.counts.missing_needed, 1);
  assert.equal(aMine.counts.unwanted, 1);
  assert.equal(aMine.counts.open, 4);

  // Tester A (spoofed display_name!) gets 403 on inbox, prompts, generate-prompt, Tester B item
  assert.equal(
    (
      await feedbackGet(
        makeReq("http://localhost:3000/api/feedback?scope=inbox", {
          cookie: testerA.cookie,
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await promptsGet(
        makeReq("http://localhost:3000/api/feedback/prompts", {
          cookie: testerA.cookie,
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await generatePromptPost(
        makeReq("http://localhost:3000/api/feedback/generate-prompt", {
          method: "POST",
          cookie: testerA.cookie,
          body: { itemIds: createdIds },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await feedbackItemGet(
        makeReq(`http://localhost:3000/api/feedback/${bItem.id}`, {
          cookie: testerA.cookie,
        }),
        { params: Promise.resolve({ id: bItem.id }) }
      )
    ).status,
    403
  );
  assert.equal(
    (
      await feedbackItemPatch(
        makeReq(`http://localhost:3000/api/feedback/${createdIds[0]}`, {
          method: "PATCH",
          cookie: testerA.cookie,
          body: { status: "resolved" },
        }),
        { params: Promise.resolve({ id: createdIds[0] }) }
      )
    ).status,
    403
  );

  // Author CAN edit own elementMark, note, severity
  const authorEditRes = await feedbackItemPatch(
    makeReq(`http://localhost:3000/api/feedback/${createdIds[1]}`, {
      method: "PATCH",
      cookie: testerA.cookie,
      body: { elementMark: "confusing", note: "Updated by author.", severity: "high" },
    }),
    { params: Promise.resolve({ id: createdIds[1] }) }
  );
  assert.equal(authorEditRes.status, 200);
  assert.equal((await authorEditRes.json()).item.note, "Updated by author.");

  // 4. Owner reads full inbox, filters, triages, and deletes
  const inboxRes = await feedbackGet(
    makeReq("http://localhost:3000/api/feedback?scope=inbox", {
      cookie: owner.cookie,
    })
  );
  assert.equal(inboxRes.status, 200);
  const inbox = await inboxRes.json();
  assert.equal(inbox.isOwner, true);
  assert.equal(inbox.items.length, 5);
  assert.equal(inbox.counts.confusing, 2);

  const filteredRes = await feedbackGet(
    makeReq("http://localhost:3000/api/feedback?scope=inbox&mark=missing_needed&q=filter", {
      cookie: owner.cookie,
    })
  );
  assert.equal(filteredRes.status, 200);
  assert.equal((await filteredRes.json()).items.length, 1);

  const triageRes = await feedbackItemPatch(
    makeReq(`http://localhost:3000/api/feedback/${createdIds[1]}`, {
      method: "PATCH",
      cookie: owner.cookie,
      body: { status: "triaged", ownerNote: "Prioritize in next sprint." },
    }),
    { params: Promise.resolve({ id: createdIds[1] }) }
  );
  assert.equal(triageRes.status, 200);
  const triaged = (await triageRes.json()).item;
  assert.equal(triaged.status, "triaged");
  assert.equal(triaged.owner_note, "Prioritize in next sprint.");

  // 5. Missing key -> 503 AI_KEY_MISSING with rawContext (NO silent heuristic fallback!)
  const missingKeyRes = await generatePromptPost(
    makeReq("http://localhost:3000/api/feedback/generate-prompt", {
      method: "POST",
      cookie: owner.cookie,
      body: { itemIds: [createdIds[0], createdIds[1]] },
    })
  );
  assert.equal(missingKeyRes.status, 503);
  const missingKeyData = await missingKeyRes.json();
  assert.equal(missingKeyData.code, "AI_KEY_MISSING");
  assert.ok(missingKeyData.rawContext.includes(createdIds[0]));
  assert.ok(missingKeyData.rawContext.includes("Top bar pill is crisp."));

  // 6. Mock gemini-helium call using managed key -> persists prompt & updates status
  process.env.GEMINI_API_KEY = "AIzaTestManagedKey123456";
  process.env.MANAGED_AI_USER_DAILY_CALLS = "1";
  process.env.MANAGED_AI_DAILY_CALLS = "10";

  let seenModel = "";
  let seenKey = "";
  const generated = await generateFeedbackPrompt(
    owner.id,
    {
      itemIds: [createdIds[0], createdIds[1]],
      focusNote: "Keep header compact",
      markAsPrompted: true,
    },
    {
      generateFn: async ({ apiKey, model, prompt }) => {
        seenKey = apiKey;
        seenModel = model;
        assert.ok(prompt.includes("Keep header compact"));
        return JSON.stringify({
          title: "Header & CTA Clarity Pass",
          summary: "Keep top bar pill; clarify CTA label.",
          prompt_markdown: "# Header & CTA Clarity Pass\n\nFix CTA copy without regressing the top bar pill.",
        });
      },
    }
  );
  assert.equal(seenKey, "AIzaTestManagedKey123456");
  assert.equal(seenModel, HELIUM_FEEDBACK_MODEL);
  assert.equal(HELIUM_FEEDBACK_MODEL, "gemini-helium");
  assert.equal(generated.updatedCount, 2);
  assert.equal(generated.prompt.model_used, "gemini-helium");
  assert.equal(generated.prompt.feedback_item_ids.length, 2);

  // Prompt shows up in owner prompts endpoint
  const listPromptsRes = await promptsGet(
    makeReq("http://localhost:3000/api/feedback/prompts", {
      cookie: owner.cookie,
    })
  );
  assert.equal(listPromptsRes.status, 200);
  const promptsData = await listPromptsRes.json();
  assert.equal(promptsData.prompts.length, 1);
  assert.equal(promptsData.prompts[0].title, "Header & CTA Clarity Pass");

  // 7. Second managed call exceeds per-user quota -> 429 with rawContext
  await assert.rejects(
    () =>
      generateFeedbackPrompt(
        owner.id,
        { itemIds: [createdIds[2]] },
        {
          generateFn: async () => "should not run",
        }
      ),
    (err) => {
      assert.ok(err instanceof FeedbackAiError);
      assert.equal(err.status, 429);
      assert.equal(err.code, "AI_USER_QUOTA_EXCEEDED");
      assert.ok(err.rawContext.includes(createdIds[2]));
      return true;
    }
  );

  // 8. Owner BYOK key bypasses per-user managed cap; upstream 429 maps to 429 AI_RATE_LIMITED
  await setSetting("gemini_api_key", "AIzaOwnerByokKey123456", owner.id);
  let byokSeenKey = "";
  await assert.rejects(
    () =>
      generateFeedbackPrompt(
        owner.id,
        { itemIds: [createdIds[2]] },
        {
          generateFn: async ({ apiKey }) => {
            byokSeenKey = apiKey;
            const e = new Error("RESOURCE_EXHAUSTED: 429 Too Many Requests");
            e.status = 429;
            throw e;
          },
        }
      ),
    (err) => {
      assert.ok(err instanceof FeedbackAiError);
      assert.equal(err.status, 429);
      assert.equal(err.code, "AI_RATE_LIMITED");
      assert.ok(err.rawContext.includes(createdIds[2]));
      return true;
    }
  );
  assert.equal(byokSeenKey, "AIzaOwnerByokKey123456");
  await deleteSetting("gemini_api_key", owner.id);
  delete process.env.GEMINI_API_KEY;
  delete process.env.MANAGED_AI_USER_DAILY_CALLS;
  delete process.env.MANAGED_AI_DAILY_CALLS;

  // 9. Owner deletes Tester B's item
  const delRes = await feedbackItemDelete(
    makeReq(`http://localhost:3000/api/feedback/${bItem.id}`, {
      method: "DELETE",
      cookie: owner.cookie,
    }),
    { params: Promise.resolve({ id: bItem.id }) }
  );
  assert.equal(delRes.status, 200);
  const afterDel = await feedbackItemGet(
    makeReq(`http://localhost:3000/api/feedback/${bItem.id}`, {
      cookie: owner.cookie,
    }),
    { params: Promise.resolve({ id: bItem.id }) }
  );
  assert.equal(afterDel.status, 404);
});

test("0003_beta_feedback.sql creates all 3 feedback tables with RLS and owner/admin policies", () => {
  const sql = fs.readFileSync(
    path.join(ROOT_DIR, "supabase/migrations/0003_beta_feedback.sql"),
    "utf8"
  );

  for (const tbl of ["feedback_sessions", "feedback_items", "feedback_prompts"]) {
    assert.ok(
      sql.includes(`CREATE TABLE IF NOT EXISTS public."${tbl}"`),
      `Missing CREATE TABLE for ${tbl}`
    );
    assert.ok(
      sql.includes(`ALTER TABLE public."${tbl}" ENABLE ROW LEVEL SECURITY;`),
      `Missing ENABLE ROW LEVEL SECURITY for ${tbl}`
    );
  }

  assert.ok(sql.includes("(SELECT public.current_app_user_id())"));
  assert.ok(sql.includes(`u."role" IN ('owner', 'admin')`));
  assert.ok(sql.includes(`feedback_sessions_owner_read`));
  assert.ok(sql.includes(`feedback_items_owner_read`));
  assert.ok(sql.includes(`feedback_items_owner_update`));
  assert.ok(sql.includes(`feedback_prompts_owner_isolation`));
  assert.ok(sql.includes(`DEFAULT 'gemini-helium'`));
});

test("Glitch combo recording supports state/glitch events and Helium prompt highlights GLITCH_COMBO_REPRO", async () => {
  const { buildFeedbackRawContext } = await import("../feedback/helium-prompt.ts");
  const { GLITCH_FEATURE_KEY } = await import("../feedback/types.ts");

  const sanitized = sanitizeInteractionEvents([
    { type: "state", label: "Modal opened: Universal Wizard", route: "/workspace", ts: nowIso() },
    { type: "click", label: "Clicked file browse (Choose a file)", route: "/workspace", ts: nowIso() },
    { type: "glitch", label: "Anomaly: Modal header clipped above viewport (top=-140px)", route: "/workspace", ts: nowIso() },
  ]);
  assert.equal(sanitized.length, 3);
  assert.equal(sanitized[0].type, "state");
  assert.equal(sanitized[2].type, "glitch");

  const tester = await createTestUser({
    email: `glitch-tester-${newId()}@example.com`,
    displayName: "Glitch Tester",
  });
  const res = await feedbackPost(
    makeReq("http://localhost:3000/api/feedback", {
      method: "POST",
      cookie: tester.cookie,
      body: {
        route: "/workspace",
        elementMark: "confusing",
        targetKind: "session",
        elementLabel: "Glitch: Modal header clipped after file browse",
        featureKey: GLITCH_FEATURE_KEY,
        note: "Trigger Combination: Opened wizard -> clicked Choose a file\nUnintended Consequence: Header scrolled above viewport",
        severity: "high",
        recentEvents: sanitized,
      },
    })
  );
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.item.feature_key, GLITCH_FEATURE_KEY);
  assert.equal(created.item.recent_events.length, 3);

  const raw = buildFeedbackRawContext([created.item], "Focus on modal glitches");
  assert.ok(raw.includes("kind=glitch_combo_repro"));
  assert.ok(raw.includes("GLITCH_COMBO_REPRO"));
  assert.ok(raw.includes("Recorded combination sequence:"));
});
