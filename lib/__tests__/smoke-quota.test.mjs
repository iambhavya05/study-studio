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
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "phase7-smoke-4-quota-"));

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
delete process.env.MANAGED_AI_DAILY_CALLS;
delete process.env.MANAGED_AI_USER_DAILY_CALLS;

process.chdir(TEMP_DIR);

const { getDb, setSetting } = await import("../db.ts");
const { upsertGoogleUser, createUserSession, SESSION_COOKIE_NAME } = await import(
  "../auth/session.ts"
);
const {
  QuotaExceededError,
  consumeAiQuotaOrThrow,
  getAiQuotaStatus,
  getQuotaLimits,
  isByokUser,
} = await import("../ai/quota.ts");
const { GET: getQuotaRoute } = await import("../../app/api/ai/quota/route.ts");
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

test("Smoke 4: Managed AI quota enforces global ceiling (200 default) and per-user cap (30 default); BYOK skips per-user only", async () => {
  // 1. Defaults match Phase 7 spec
  assert.deepEqual(getQuotaLimits(), {
    globalDailyLimit: 200,
    userDailyLimit: 30,
  });

  const managedUser = await upsertGoogleUser({
    googleSub: "sub-managed-q",
    email: "managed@example.com",
    displayName: "Managed User",
  });
  const byokUser = await upsertGoogleUser({
    googleSub: "sub-byok-q",
    email: "byok@example.com",
    displayName: "BYOK User",
  });
  await setSetting("gemini_api_key", "user-own-key-1234", byokUser.id);
  assert.equal(await isByokUser(managedUser.id, "gemini"), false);
  assert.equal(await isByokUser(byokUser.id, "gemini"), true);

  // 2. Set small ceilings for verification: global=4, user=2
  process.env.MANAGED_AI_DAILY_CALLS = "4";
  process.env.MANAGED_AI_USER_DAILY_CALLS = "2";
  const usageDate = "2026-12-18";

  // Managed user can make 2 calls, blocked on 3rd by per-user cap
  await consumeAiQuotaOrThrow({ userId: managedUser.id, isByok: false, usageDate });
  await consumeAiQuotaOrThrow({ userId: managedUser.id, isByok: false, usageDate });
  await assert.rejects(
    () =>
      consumeAiQuotaOrThrow({ userId: managedUser.id, isByok: false, usageDate }),
    (err) =>
      err instanceof QuotaExceededError &&
      err.status === 429 &&
      err.code === "AI_USER_QUOTA_EXCEEDED"
  );
  // Global count must NOT have incremented on rejected call
  assert.equal(
    (await getAiQuotaStatus(managedUser.id, { usageDate })).globalUsed,
    2
  );

  // BYOK user skips per-user cap (call 1, 2 succeed -> global now 4)
  await consumeAiQuotaOrThrow({ userId: byokUser.id, isByok: true, usageDate });
  await consumeAiQuotaOrThrow({ userId: byokUser.id, isByok: true, usageDate });

  // Global ceiling blocks even BYOK on the 5th call
  await assert.rejects(
    () => consumeAiQuotaOrThrow({ userId: byokUser.id, isByok: true, usageDate }),
    (err) =>
      err instanceof QuotaExceededError &&
      err.status === 429 &&
      err.code === "AI_GLOBAL_QUOTA_EXCEEDED"
  );

  // API route requires auth (401 without session) and returns quota status with session
  const unauthRes = await getQuotaRoute(
    new NextRequest("http://localhost:3000/api/ai/quota")
  );
  assert.equal(unauthRes.status, 401);

  const cookie = `${SESSION_COOKIE_NAME}=${(await createUserSession(byokUser.id)).rawToken}`;
  const authRes = await getQuotaRoute(
    new NextRequest("http://localhost:3000/api/ai/quota", {
      headers: { cookie },
    })
  );
  assert.equal(authRes.status, 200);
  const body = await authRes.json();
  assert.equal(body.isByok, true);
  assert.equal(body.globalDailyLimit, 4);
  assert.equal(body.userDailyLimit, 2);
});
