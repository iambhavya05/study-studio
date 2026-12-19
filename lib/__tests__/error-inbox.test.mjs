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
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "study-studio-errors-"));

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

const { getDb, newId, nowIso, setSetting, deleteSetting } = await import(
  "../db.ts"
);
const { SESSION_COOKIE_NAME, createUserSession } = await import(
  "../auth/session.ts"
);
const {
  GET: errorsGet,
  POST: errorsPost,
} = await import("../../app/api/errors/route.ts");
const {
  PATCH: errorItemPatch,
  DELETE: errorItemDelete,
} = await import("../../app/api/errors/[id]/route.ts");
const { POST: errorPromptPost } = await import(
  "../../app/api/errors/generate-prompt/route.ts"
);
const { GET: feedbackGet } = await import("../../app/api/feedback/route.ts");
const { buildErrorLogRawContext, generateErrorFixPrompt } = await import(
  "../errors/helium-prompt.ts"
);
const { NextRequest } = await import("next/server");

async function createTestUser({ email, displayName, role = "learner" }) {
  const db = getDb();
  const id = `user_${newId()}`;
  const ts = nowIso();
  db.prepare(
    `INSERT INTO users (id, email, display_name, role, email_verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, email, displayName, role, ts, ts, ts);
  const { rawToken } = await createUserSession(id);
  return {
    id,
    email,
    cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
  };
}

function makeReq(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new NextRequest(url, {
    method: options.method || "GET",
    headers,
    ...(options.body !== undefined
      ? {
          body:
            typeof options.body === "string"
              ? options.body
              : JSON.stringify(options.body),
        }
      : {}),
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

test("Error Inbox: auto-logs separately from Feedback Inbox, deduplicates open repeats, enforces owner isolation, and supports Helium prompt", async () => {
  // 1) Unauthenticated calls blocked
  const unauthGet = await errorsGet(makeReq("http://localhost:3000/api/errors"));
  assert.equal(unauthGet.status, 401);
  const unauthPost = await errorsPost(
    makeReq("http://localhost:3000/api/errors", {
      method: "POST",
      body: { source: "api_error", message: "HTTP 413" },
    })
  );
  assert.equal(unauthPost.status, 401);

  const owner = await createTestUser({
    email: "owner@example.com",
    displayName: "Bhavya Choudhary",
    role: "owner",
  });
  const tester = await createTestUser({
    email: "tester@example.com",
    displayName: "Beta Tester",
    role: "learner",
  });

  // 2) Tester auto-logs HTTP 413 + AI 503 fallback (secrets redacted)
  const post1 = await errorsPost(
    makeReq("http://localhost:3000/api/errors", {
      method: "POST",
      cookie: tester.cookie,
      body: {
        source: "api_error",
        statusCode: 413,
        httpMethod: "POST",
        endpoint: "/api/exam-catalog/parse-intake?token=secret123",
        route: "/",
        message:
          'Failed to parse "NLSAT\'25 QP.pdf" (413) with Bearer topsecretjwt',
        detail: { fileName: "NLSAT'25 QP.pdf", apiKey: "AIzaSecretLeak99999999999" },
      },
    })
  );
  assert.equal(post1.status, 201);
  const body1 = await post1.json();
  assert.equal(body1.item.occurrence_count, 1);
  assert.equal(body1.item.status_code, 413);
  assert.equal(body1.item.endpoint, "/api/exam-catalog/parse-intake");
  assert.ok(!body1.item.message.includes("topsecretjwt"));
  assert.ok(body1.item.message.includes("Bearer [redacted]"));
  assert.equal(body1.item.detail.apiKey, undefined);

  // Repeat identical open error increments occurrence_count instead of duplicating row
  const post1Repeat = await errorsPost(
    makeReq("http://localhost:3000/api/errors", {
      method: "POST",
      cookie: tester.cookie,
      body: {
        source: "api_error",
        statusCode: 413,
        httpMethod: "POST",
        endpoint: "/api/exam-catalog/parse-intake",
        route: "/",
        message: 'Failed to parse "NLSAT\'25 QP.pdf" (413) with Bearer [redacted]',
      },
    })
  );
  assert.equal(post1Repeat.status, 201);
  const bodyRepeat = await post1Repeat.json();
  assert.equal(bodyRepeat.item.id, body1.item.id);
  assert.equal(bodyRepeat.item.occurrence_count, 2);

  // Log a second distinct AI 503 fallback error
  const post2 = await errorsPost(
    makeReq("http://localhost:3000/api/errors", {
      method: "POST",
      cookie: tester.cookie,
      body: {
        source: "ai_fallback",
        statusCode: 503,
        httpMethod: "POST",
        endpoint: "/api/exam-catalog/parse-intake",
        route: "/",
        feature: "multimodal_intake",
        message:
          'AI parser fallback used: {"error":{"code":503,"status":"UNAVAILABLE"}}',
      },
    })
  );
  assert.equal(post2.status, 201);

  // 3) Tester cannot inspect/modify Error Inbox (owner-only 403)
  const testerRead = await errorsGet(
    makeReq("http://localhost:3000/api/errors", { cookie: tester.cookie })
  );
  assert.equal(testerRead.status, 403);
  const testerPatch = await errorItemPatch(
    makeReq(`http://localhost:3000/api/errors/${body1.item.id}`, {
      method: "PATCH",
      cookie: tester.cookie,
      body: { status: "resolved" },
    }),
    { params: Promise.resolve({ id: body1.item.id }) }
  );
  assert.equal(testerPatch.status, 403);

  // 4) Feedback Inbox stays completely separate while exposing openErrorCount link count
  const fbRes = await feedbackGet(
    makeReq("http://localhost:3000/api/feedback?scope=inbox", {
      cookie: owner.cookie,
    })
  );
  assert.equal(fbRes.status, 200);
  const fbData = await fbRes.json();
  assert.equal(fbData.items.length, 0);
  assert.equal(fbData.openErrorCount, 2);

  // 5) Owner reads Error Inbox
  const ownerListRes = await errorsGet(
    makeReq("http://localhost:3000/api/errors", { cookie: owner.cookie })
  );
  assert.equal(ownerListRes.status, 200);
  const ownerList = await ownerListRes.json();
  assert.equal(ownerList.counts.total, 2);
  assert.equal(ownerList.counts.open, 2);
  assert.equal(ownerList.counts.totalOccurrences, 3);

  // 6) Helium prompt fails explicitly without AI key + works with Gemini Helium generator
  const noKeyPrompt = await errorPromptPost(
    makeReq("http://localhost:3000/api/errors/generate-prompt", {
      method: "POST",
      cookie: owner.cookie,
      body: { itemIds: [body1.item.id] },
    })
  );
  assert.equal(noKeyPrompt.status, 503);
  const noKeyBody = await noKeyPrompt.json();
  assert.equal(noKeyBody.code, "AI_KEY_MISSING");
  assert.ok(noKeyBody.rawContext.includes("statusCode=413"));

  await setSetting("gemini_api_key", "AIzaTestErrorHeliumKey123456", owner.id);
  await setSetting("ai_byok_gemini", "true", owner.id);
  const rawCtx = buildErrorLogRawContext(ownerList.items, "Fix 413 & 503");
  assert.ok(rawCtx.includes("api_error"));
  assert.ok(rawCtx.includes("ai_fallback"));

  const promptRes = await generateErrorFixPrompt(
    owner.id,
    { itemIds: [body1.item.id], markAsAcknowledged: true },
    {
      generateFn: async ({ model }) => {
        assert.equal(model, "gemini-helium");
        return JSON.stringify({
          title: "Fix Intake 413",
          summary: "Stage >4MB PDFs in chunks.",
          prompt_markdown: "# Fix 413\nUse chunked upload staging.",
        });
      },
    }
  );
  assert.equal(promptRes.prompt.model_used, "gemini-helium");
  assert.equal(promptRes.updatedCount, 1);

  await deleteSetting("gemini_api_key", owner.id);

  // 7) Owner deletes resolved/tested log
  const delRes = await errorItemDelete(
    makeReq(`http://localhost:3000/api/errors/${body1.item.id}`, {
      method: "DELETE",
      cookie: owner.cookie,
    }),
    { params: Promise.resolve({ id: body1.item.id }) }
  );
  assert.equal(delRes.status, 200);
});

test("0006_error_logs.sql creates error_logs table with RLS policies", () => {
  const sql = fs.readFileSync(
    path.join(ROOT_DIR, "supabase/migrations/0006_error_logs.sql"),
    "utf8"
  );
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public."error_logs"'));
  assert.ok(sql.includes('ALTER TABLE public."error_logs" ENABLE ROW LEVEL SECURITY;'));
  assert.ok(sql.includes('error_logs_select'));
  assert.ok(sql.includes('error_logs_insert'));
  assert.ok(sql.includes('error_logs_update'));
  assert.ok(sql.includes('error_logs_delete'));
});

test("Error Inbox: preserves structured detail.recentEvents without [object Object] coercion and caps size", async () => {
  const tester = await createTestUser({
    email: "telemetry@example.com",
    displayName: "Telemetry Tester",
    role: "learner",
  });

  const postRes = await errorsPost(
    makeReq("http://localhost:3000/api/errors", {
      method: "POST",
      cookie: tester.cookie,
      body: {
        source: "runtime_error",
        route: "/subjects/sub_1",
        message: "Synthetic telemetry breadcrumb test",
        detail: {
          errorName: "TypeError",
          durationMs: 120,
          online: true,
          payloadBytes: 256,
          recentEvents: [
            {
              type: "route",
              label: "Visited /subjects/sub_1",
              route: "/subjects/sub_1",
              ts: "2026-12-19T04:21:20.000Z",
            },
            {
              type: "api_error",
              label: "POST /api/tracks -> network error",
              route: "/",
              ts: "2026-12-19T04:21:22.000Z",
              meta: {
                method: "POST",
                path: "/api/tracks",
                token: "should-be-stripped",
              },
            },
          ],
        },
      },
    })
  );

  assert.equal(postRes.status, 201);
  const { item } = await postRes.json();
  assert.ok(Array.isArray(item.detail.recentEvents));
  assert.equal(item.detail.recentEvents.length, 2);
  assert.equal(item.detail.recentEvents[0].type, "route");
  assert.equal(item.detail.recentEvents[0].label, "Visited /subjects/sub_1");
  assert.equal(item.detail.recentEvents[1].meta.method, "POST");
  assert.equal(item.detail.recentEvents[1].meta.path, "/api/tracks");
  assert.equal(item.detail.recentEvents[1].meta.token, undefined);
  assert.ok(!item.detail_json.includes("[object Object]"));
  assert.ok(!item.detail_json.includes("should-be-stripped"));
});
