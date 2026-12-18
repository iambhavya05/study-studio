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
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "study-studio-email-auth-"));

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
process.env.EMAIL_VERIFICATION_DEV_PREVIEW = "true";
process.env.DISABLE_DB_AUTO_BACKUP = "true";
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FROM;

process.chdir(TEMP_DIR);

const { getDb } = await import("../db.ts");
const { SESSION_COOKIE_NAME, isEmailVerified, upsertGoogleUser } = await import(
  "../auth/session.ts"
);
const { sendVerificationEmail } = await import("../auth/email-verification.ts");
const { POST: registerPost } = await import("../../app/api/auth/register/route.ts");
const { POST: loginPost } = await import("../../app/api/auth/login/route.ts");
const { POST: logoutPost } = await import("../../app/api/auth/logout/route.ts");
const { POST: verifyPost } = await import("../../app/api/auth/verify-email/route.ts");
const { POST: resendPost } = await import(
  "../../app/api/auth/resend-verification/route.ts"
);
const { proxy } = await import("../../proxy.ts");
const { NextRequest } = await import("next/server");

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

test("Email registration requires verification before login, enforces resend cooldown, supports logout, and verifies Google users", async () => {
  // 0. /verify-email is publicly reachable without session cookie
  const verifyPageRes = proxy(new NextRequest("http://localhost:3000/verify-email?token=abc"));
  assert.equal(verifyPageRes.headers.get("location"), null);

  // 1. Register unverified user -> 201, NO session cookie, returns dev preview URL
  const regRes = await registerPost(
    new NextRequest("http://localhost:3000/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "Asha Student",
        email: "asha@example.com",
        password: "strong-password-2026",
      }),
    })
  );
  assert.equal(regRes.status, 201);
  assert.equal(regRes.headers.get("set-cookie"), null);
  const regData = await regRes.json();
  assert.equal(regData.requiresVerification, true);
  assert.equal(regData.deliveryMode, "dev_preview");
  assert.ok(regData.previewUrl);

  const token = new URL(regData.previewUrl).searchParams.get("token");
  assert.ok(token);

  // 2. Login before verification -> 403 EMAIL_NOT_VERIFIED
  const unverifiedLoginRes = await loginPost(
    new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "asha@example.com",
        password: "strong-password-2026",
      }),
    })
  );
  assert.equal(unverifiedLoginRes.status, 403);
  const unverifiedData = await unverifiedLoginRes.json();
  assert.equal(unverifiedData.code, "EMAIL_NOT_VERIFIED");

  // 3. Resend inside 60s cooldown -> 429
  const cooldownRes = await resendPost(
    new NextRequest("http://localhost:3000/api/auth/resend-verification", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "asha@example.com" }),
    })
  );
  assert.equal(cooldownRes.status, 429);

  // 4. Verify rejects bogus token -> 400
  const badVerifyRes = await verifyPost(
    new NextRequest("http://localhost:3000/api/auth/verify-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "not-a-real-token" }),
    })
  );
  assert.equal(badVerifyRes.status, 400);

  // 5. Verify accepts valid token once -> 200; replay -> 400
  const okVerifyRes = await verifyPost(
    new NextRequest("http://localhost:3000/api/auth/verify-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
  );
  assert.equal(okVerifyRes.status, 200);
  const replayVerifyRes = await verifyPost(
    new NextRequest("http://localhost:3000/api/auth/verify-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
  );
  assert.equal(replayVerifyRes.status, 400);

  // 6. Login after verification -> 200 + HttpOnly cookie
  const loginRes = await loginPost(
    new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "asha@example.com",
        password: "strong-password-2026",
      }),
    })
  );
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get("set-cookie") || "";
  assert.ok(setCookie.includes(`${SESSION_COOKIE_NAME}=`));
  const cookiePair = setCookie.split(";")[0];

  // 7. Logout clears DB session and cookies
  const logoutRes = await logoutPost(
    new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: { cookie: cookiePair },
    })
  );
  assert.equal(logoutRes.status, 200);
  assert.equal(
    getDb().prepare("SELECT COUNT(*) AS cnt FROM sessions").get().cnt,
    0
  );

  // 8. Resend API delivery mock + unconfigured mode
  process.env.EMAIL_VERIFICATION_DEV_PREVIEW = "false";
  const unconf = await sendVerificationEmail({
    email: "u@example.com",
    displayName: "U",
    verifyUrl: "https://example.com/verify-email?token=abc",
  });
  assert.equal(unconf.delivered, false);
  assert.equal(unconf.mode, "unconfigured");

  process.env.RESEND_API_KEY = "re_test_mock_key";
  process.env.EMAIL_FROM = "noreply@example.com";
  let capturedUrl = "";
  const resendSent = await sendVerificationEmail({
    email: "u@example.com",
    displayName: "U",
    verifyUrl: "https://example.com/verify-email?token=abc",
    fetchFn: async (url) => {
      capturedUrl = String(url);
      return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
    },
  });
  assert.equal(capturedUrl, "https://api.resend.com/emails");
  assert.equal(resendSent.delivered, true);
  assert.equal(resendSent.mode, "resend");

  // 9. Google OAuth user is marked email verified automatically
  const googleUser = await upsertGoogleUser({
    googleSub: "sub-google-verified-1",
    email: "google-user@example.com",
    displayName: "Google User",
  });
  assert.equal(await isEmailVerified(googleUser.id), true);
});

test("Supabase Postgres migrations cover all 77 logical tables with RLS enabled", () => {
  const schemaSql = fs.readFileSync(
    path.join(ROOT_DIR, "supabase/migrations/0001_initial_schema.sql"),
    "utf8"
  );
  const rlsSql = fs.readFileSync(
    path.join(ROOT_DIR, "supabase/migrations/0002_rls_policies.sql"),
    "utf8"
  );

  const createdTables = [...schemaSql.matchAll(/CREATE TABLE IF NOT EXISTS public\."([^"]+)"/g)].map(
    (m) => m[1]
  );
  const rlsTables = [...rlsSql.matchAll(/ALTER TABLE public\."([^"]+)" ENABLE ROW LEVEL SECURITY;/g)].map(
    (m) => m[1]
  );

  assert.equal(createdTables.length, 77, `Expected 77 tables in 0001_initial_schema.sql, got ${createdTables.length}`);
  assert.deepEqual(
    new Set(rlsTables),
    new Set(createdTables),
    "Every table in 0001_initial_schema.sql must have RLS enabled in 0002_rls_policies.sql"
  );
});
