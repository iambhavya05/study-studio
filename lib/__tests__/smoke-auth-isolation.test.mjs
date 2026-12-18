import assert from "node:assert/strict";
import crypto from "node:crypto";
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
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "phase7-smoke-1-auth-"));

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

process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
process.env.AUTH_GOOGLE_ID = "test-google-client-id";
process.env.AUTH_GOOGLE_SECRET = "test-google-client-secret";
process.env.AUTH_SECRET = crypto.randomBytes(32).toString("base64");
process.env.ALLOW_LOCAL_GUEST = "false";
delete process.env.DISABLE_DB_AUTO_BACKUP;

process.chdir(TEMP_DIR);

const { getDb, createSubject, listSubjects } = await import("../db.ts");
const { runPreMigrationBackup, resolveBackupDir } = await import("../db-backup.ts");
const {
  SESSION_COOKIE_NAME,
  UnauthorizedError,
  createUserSession,
  isLocalGuestAllowed,
  requireUser,
  upsertGoogleUser,
} = await import("../auth/session.ts");
const {
  ReconsentRequiredError,
  getGoogleTokenMeta,
  getValidGoogleAccessToken,
  saveGoogleRefreshToken,
} = await import("../auth/google-tokens.ts");
const { proxy } = await import("../../proxy.ts");
const { GET: getAuthMe } = await import("../../app/api/auth/me/route.ts");
const { GET: getSubjects } = await import("../../app/api/subjects/route.ts");
const { GET: getExamBlueprint } = await import("../../app/api/exam/blueprint/route.ts");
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

test("Smoke 1: Sign-in, guest off by default, two-account isolation, proxy redirect, invalid_grant clearing, and backup retention", async () => {
  // 1. Pre-migration backup creates valid snapshots and retains newest 14
  const db = getDb();
  const dbPath = path.join(TEMP_DIR, "data", "study-studio.db");
  const backupDir = resolveBackupDir(dbPath);
  for (let i = 0; i < 16; i += 1) {
    const dest = runPreMigrationBackup(db, dbPath, `smoke-${i}`);
    assert.ok(dest && fs.existsSync(dest), `Backup ${i} should exist`);
  }
  const retained = fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith("study-studio-") && f.endsWith(".db"));
  assert.equal(retained.length, 14, "Must retain exactly 14 newest backups");

  // 2. ALLOW_LOCAL_GUEST=false strictly blocks unauthenticated API calls with 401 and ignores NODE_ENV
  assert.equal(isLocalGuestAllowed(), false);
  const origNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  assert.equal(
    isLocalGuestAllowed(),
    false,
    "Must never infer guest mode from NODE_ENV"
  );
  process.env.NODE_ENV = origNodeEnv;

  await assert.rejects(
    () => requireUser(new NextRequest("http://localhost:3000/api/auth/me")),
    (err) => err instanceof UnauthorizedError && err.status === 401
  );

  for (const [label, res] of [
    ["GET /api/auth/me", await getAuthMe(new NextRequest("http://localhost:3000/api/auth/me"))],
    ["GET /api/subjects", await getSubjects(new NextRequest("http://localhost:3000/api/subjects"))],
    ["GET /api/exam/blueprint", await getExamBlueprint(new NextRequest("http://localhost:3000/api/exam/blueprint"))],
  ]) {
    assert.equal(res.status, 401, `${label} must return 401 without session`);
  }

  // 3. proxy.ts redirects unauthenticated page requests to /signin and leaves /api/* alone
  const pageRedirect = proxy(new NextRequest("http://localhost:3000/subjects/abc"));
  assert.equal(pageRedirect.status, 307);
  assert.equal(
    pageRedirect.headers.get("location"),
    "http://localhost:3000/signin?callbackUrl=%2Fsubjects%2Fabc"
  );
  const apiPass = proxy(new NextRequest("http://localhost:3000/api/subjects"));
  assert.equal(apiPass.headers.get("location"), null);

  // 4. Two Google accounts see completely separate workspaces
  const alice = await upsertGoogleUser({
    googleSub: "sub-alice-71",
    email: "alice@example.com",
    displayName: "Alice",
  });
  const bob = await upsertGoogleUser({
    googleSub: "sub-bob-71",
    email: "bob@example.com",
    displayName: "Bob",
  });

  const aliceSubj = await createSubject({
    title: "Alice Constitutional Law",
    objective: "NLSAT",
    domain_category: "legal",
    user_id: alice.id,
  });
  const bobSubj = await createSubject({
    title: "Bob Polity",
    objective: "UPSC",
    domain_category: "legal",
    user_id: bob.id,
  });

  const aliceToken = (await createUserSession(alice.id)).rawToken;
  const bobToken = (await createUserSession(bob.id)).rawToken;

  const aliceRes = await getSubjects(
    new NextRequest("http://localhost:3000/api/subjects", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${aliceToken}` },
    })
  );
  assert.equal(aliceRes.status, 200);
  const aliceBody = await aliceRes.json();
  assert.deepEqual(
    aliceBody.subjects.map((s) => s.id),
    [aliceSubj.id]
  );

  const bobRes = await getSubjects(
    new NextRequest("http://localhost:3000/api/subjects", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${bobToken}` },
    })
  );
  assert.equal(bobRes.status, 200);
  const bobBody = await bobRes.json();
  assert.deepEqual(
    bobBody.subjects.map((s) => s.id),
    [bobSubj.id]
  );
  assert.equal((await listSubjects(alice.id)).length, 1);
  assert.equal((await listSubjects(bob.id)).length, 1);

  // 5. Refresh token encrypted with AES-256-GCM; invalid_grant deletes row & throws ReconsentRequiredError
  await saveGoogleRefreshToken({
    userId: alice.id,
    googleSub: "sub-alice-71",
    email: "alice@example.com",
    refreshToken: "1//super-secret-refresh-token",
    scopes: "openid email profile https://www.googleapis.com/auth/drive.file",
  });
  const storedTokenRow = db
    .prepare("SELECT encrypted_refresh_token FROM user_google_tokens WHERE user_id = ?")
    .get(alice.id);
  assert.ok(storedTokenRow.encrypted_refresh_token.startsWith("v1:"));
  assert.ok(!storedTokenRow.encrypted_refresh_token.includes("super-secret-refresh-token"));

  await assert.rejects(
    () =>
      getValidGoogleAccessToken(alice.id, {
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              error: "invalid_grant",
              error_description: "Token has been expired or revoked.",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          ),
      }),
    (err) => err instanceof ReconsentRequiredError && err.status === 401
  );

  const afterRevokeRow = db
    .prepare("SELECT * FROM user_google_tokens WHERE user_id = ?")
    .get(alice.id);
  assert.equal(afterRevokeRow, undefined, "invalid_grant must delete token row");
  assert.equal((await getGoogleTokenMeta(alice.id)).needsReconsent, true);
});
