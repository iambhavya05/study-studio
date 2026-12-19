import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const ORIGINAL_CWD = process.cwd();
const TEMP_WORKDIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "study-studio-auth-test-")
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

if (globalThis.__studyStudioDb) {
  try {
    globalThis.__studyStudioDb.close();
  } catch {
    // ignore pre-existing db close errors
  }
  delete globalThis.__studyStudioDb;
}

// Isolate SQLite DB_PATH under TEMP_WORKDIR/data/study-studio.db before db.ts evaluates DATA_DIR.
process.env.ALLOW_LOCAL_GUEST = "true";
process.env.DISABLE_DB_AUTO_BACKUP = "true";
process.chdir(TEMP_WORKDIR);

const { MIN_PASSWORD_LENGTH, hashPassword, verifyPassword } = await import(
  "../auth/password.ts"
);
const {
  SESSION_COOKIE_NAME,
  AuthValidationError,
  EmailConflictError,
  UnauthorizedError,
  authenticateUser,
  cleanupExpiredGuestUsers,
  createGuestTestingSession,
  createUserSession,
  deleteSessionByRawToken,
  getDbUserScope,
  getSessionUser,
  registerUser,
  requireAuthenticatedUser,
  requireUser,
  updateUserDisplayName,
  upsertGoogleUser,
} = await import("../auth/session.ts");
const { isFeedbackOwner } = await import("../auth/feedback-owner.ts");
const {
  LOCAL_GUEST_USER_ID,
  countUsers,
  createSubject,
  getDb,
  getPublicSettings,
  getSetting,
  getSubject,
  listSubjects,
  searchFts,
  setSetting,
} = await import("../db.ts");

after(() => {
  try {
    if (globalThis.__studyStudioDb) {
      try {
        globalThis.__studyStudioDb.pragma("wal_checkpoint(TRUNCATE)");
      } catch {
        // ignore checkpoint error
      }
      globalThis.__studyStudioDb.close();
      delete globalThis.__studyStudioDb;
    }
  } catch {
    // ignore close error
  }
  try {
    process.chdir(ORIGINAL_CWD);
  } catch {
    // ignore chdir error
  }
  try {
    fs.rmSync(TEMP_WORKDIR, { recursive: true, force: true });
  } catch {
    // ignore temp dir cleanup error
  }
});

test("scrypt password hashing enforces minimum length and timing-safe verification", async () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
  await assert.rejects(() => hashPassword("short7"), /at least 8 characters/i);

  const hashA = await hashPassword("correct horse battery staple");
  const hashB = await hashPassword("correct horse battery staple");
  assert.match(hashA, /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.notEqual(hashA, hashB);

  assert.equal(
    await verifyPassword("correct horse battery staple", hashA),
    true
  );
  assert.equal(
    await verifyPassword("Correct horse battery staple", hashA),
    false
  );
  assert.equal(await verifyPassword("wrong password", hashA), false);
  assert.equal(await verifyPassword("", hashA), false);
  assert.equal(await verifyPassword("anything123", "bcrypt:abc:def"), false);
  assert.equal(await verifyPassword("anything123", "scrypt:bad:hash"), false);
});

test("requireUser permits local guest before registration, claims legacy workspace for User A, and isolates User B", async () => {
  // 1. Pre-registration local guest mode (0 users)
  assert.equal(await countUsers(), 0);
  const guest = await requireUser();
  assert.equal(guest.id, LOCAL_GUEST_USER_ID);
  assert.equal(guest.isLocalGuest, true);
  assert.equal(getDbUserScope(guest.id), null);

  await assert.rejects(
    () => requireAuthenticatedUser(),
    (err) => err instanceof UnauthorizedError && err.status === 401
  );

  // Seed legacy user_id IS NULL subject + global settings + FTS record
  const legacySubject = await createSubject({
    title: "Legacy Constitutional Law",
    objective: "Master Article III and separation of powers",
    domain_category: "legal",
  });
  assert.equal(legacySubject.user_id, null);

  const db = getDb();
  db.prepare(
    `INSERT INTO search_index (entity_type, entity_id, subject_id, chunk_id, title, body)
     VALUES ('note', 'legacy-note-1', ?, NULL, 'Judicial Review', 'Marbury v Madison legacy doctrine')`
  ).run(legacySubject.id);

  await setSetting("gemini_api_key", "AIzaLegacyGeminiSecretKey1234");
  await setSetting("ai_provider", "gemini");

  assert.equal((await listSubjects(null)).length, 1);
  assert.equal(await getSetting("gemini_api_key"), "AIzaLegacyGeminiSecretKey1234");

  // 2. Register User A -> claims legacy workspace + settings
  const userA = await registerUser({
    email: "  Alice.Learner@Example.COM ",
    displayName: "Alice Learner",
    password: "alice-password-2026",
  });
  assert.equal(userA.email, "alice.learner@example.com");
  assert.equal(userA.display_name, "Alice Learner");
  assert.equal(await countUsers(), 1);
  assert.equal(getDbUserScope(userA.id), userA.id);

  // Legacy subjects belong to User A, while local single-user null scope still sees all local subjects
  const userASubjects = await listSubjects(userA.id);
  assert.equal(userASubjects.length, 1);
  assert.equal(userASubjects[0].id, legacySubject.id);
  assert.equal(userASubjects[0].user_id, userA.id);
  assert.equal((await listSubjects(null)).length, 1);

  assert.equal(
    await getSetting("gemini_api_key", userA.id),
    "AIzaLegacyGeminiSecretKey1234"
  );
  assert.equal((await getPublicSettings(userA.id)).providerKeys.gemini.hasKey, true);

  // 3. Unauthenticated requireUser defaults cleanly to local single-user guest even when users exist
  const fallbackGuest = await requireUser();
  assert.equal(fallbackGuest.id, LOCAL_GUEST_USER_ID);
  assert.equal(fallbackGuest.isLocalGuest, true);

  // 4. Duplicate registration rejected with 409 EmailConflictError
  await assert.rejects(
    () =>
      registerUser({
        email: "ALICE.LEARNER@example.com",
        displayName: "Duplicate Alice",
        password: "another-password-99",
      }),
    (err) => err instanceof EmailConflictError && err.status === 409
  );

  // 5. Validation rejection on invalid email or display name
  await assert.rejects(
    () =>
      registerUser({
        email: "not-an-email",
        displayName: "Valid Name",
        password: "valid-password-123",
      }),
    (err) => err instanceof AuthValidationError && err.status === 400
  );

  // 6. Session cookie hashing, lookup, auth enforcement, display name update, and deletion
  const { rawToken } = await createUserSession(userA.id);
  const expectedHash = crypto
    .createHash("sha256")
    .update(rawToken)
    .digest("hex");
  const sessionRow = db
    .prepare("SELECT token_hash FROM sessions WHERE user_id = ? LIMIT 1")
    .get(userA.id);
  assert.equal(sessionRow.token_hash, expectedHash);
  assert.notEqual(sessionRow.token_hash, rawToken);

  const reqWithCookie = new Request("http://localhost:3000/api/auth/me", {
    headers: {
      cookie: `other=1; ${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    },
  });
  const authedA = await requireUser(reqWithCookie);
  assert.equal(authedA.id, userA.id);
  assert.equal(authedA.isLocalGuest, undefined);

  const authedStrictA = await requireAuthenticatedUser(reqWithCookie);
  assert.equal(authedStrictA.id, userA.id);

  const verifiedLogin = await authenticateUser({
    email: "alice.learner@example.com",
    password: "alice-password-2026",
  });
  assert.equal(verifiedLogin?.id, userA.id);
  assert.equal(
    await authenticateUser({
      email: "alice.learner@example.com",
      password: "wrong-password",
    }),
    null
  );

  const renamedA = await updateUserDisplayName(userA.id, "Alice M. Learner");
  assert.equal(renamedA.display_name, "Alice M. Learner");

  // 7. Register User B -> clean isolated workspace & settings
  const userB = await registerUser({
    email: "bob@example.com",
    displayName: "Bob Student",
    password: "bob-secure-password",
  });
  assert.equal(await countUsers(), 2);

  assert.equal((await listSubjects(userB.id)).length, 0);
  assert.equal(await getSubject(legacySubject.id, userB.id), null);
  assert.equal(await getSetting("gemini_api_key", userB.id), null);
  assert.equal((await getPublicSettings(userB.id)).providerKeys.gemini.hasKey, false);
  await setSetting("color_scheme", "dark", userB.id);
  assert.equal((await getPublicSettings(userB.id)).colorScheme, "dark");
  assert.equal((await getPublicSettings(userA.id)).colorScheme, "system");
  assert.equal((await searchFts("Marbury", undefined, 10, userB.id)).length, 0);
  assert.equal((await searchFts("Marbury", undefined, 10, userA.id)).length, 1);

  const bobSubject = await createSubject({
    title: "Bob Organic Chemistry",
    objective: "Reaction mechanisms",
    domain_category: "medical",
    user_id: userB.id,
  });
  await setSetting("gemini_api_key", "AIzaBobPrivateKey5678", userB.id);

  // Bidirectional isolation check
  assert.equal((await listSubjects(userA.id)).length, 1);
  assert.equal(await getSubject(bobSubject.id, userA.id), null);
  assert.equal(
    await getSetting("gemini_api_key", userA.id),
    "AIzaLegacyGeminiSecretKey1234"
  );
  assert.equal((await listSubjects(userB.id)).length, 1);
  assert.equal((await listSubjects(userB.id))[0].id, bobSubject.id);
  assert.equal(
    await getSetting("gemini_api_key", userB.id),
    "AIzaBobPrivateKey5678"
  );

  // 8. Google user linking & isolation
  const linkedAlice = await upsertGoogleUser({
    googleSub: "google-sub-alice-1",
    email: "alice.learner@example.com",
    displayName: "Alice From Google",
    avatarUrl: "https://example.com/alice.png",
  });
  assert.equal(linkedAlice.id, userA.id);
  assert.equal(linkedAlice.avatar_url, "https://example.com/alice.png");

  const googleOnlyCarol = await upsertGoogleUser({
    googleSub: "google-sub-carol-2",
    email: "carol@example.com",
    displayName: "Carol Google",
    avatarUrl: null,
  });
  assert.equal(await countUsers(), 3);
  assert.equal((await listSubjects(googleOnlyCarol.id)).length, 0);
  assert.equal(
    await authenticateUser({
      email: "carol@example.com",
      password: "any-password",
    }),
    null
  );

  // 9. Session deletion + expired session fallback to local guest
  await deleteSessionByRawToken(rawToken);
  assert.equal(await getSessionUser(reqWithCookie), null);
  const afterDelete = await requireUser(reqWithCookie);
  assert.equal(afterDelete.id, LOCAL_GUEST_USER_ID);
  assert.equal(afterDelete.isLocalGuest, true);

  const { rawToken: expiredRaw } = await createUserSession(userB.id);
  const expiredHash = crypto
    .createHash("sha256")
    .update(expiredRaw)
    .digest("hex");
  db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run(
    "2020-01-01T00:00:00.000Z",
    expiredHash
  );
  const expiredReq = new Request("http://localhost:3000/api/auth/me", {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${expiredRaw}` },
  });
  assert.equal(await getSessionUser(expiredReq), null);
});

test("ephemeral guest testing sessions: isolated workspaces, non-owner privileges, and 24h cleanup", async () => {
  const db = getDb();
  const baseRealUsers = await countUsers();

  const guestA = await createGuestTestingSession();
  const guestB = await createGuestTestingSession();

  assert.equal(guestA.user.role, "guest");
  assert.ok(guestA.user.id.startsWith("guest_"));
  assert.notEqual(guestA.user.id, guestB.user.id);
  assert.equal(isFeedbackOwner(guestA.user), false);
  assert.equal(await countUsers(), baseRealUsers);

  const reqGuestA = new Request("http://localhost:3000/api/subjects", {
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(guestA.rawToken)}`,
    },
  });
  const reqGuestB = new Request("http://localhost:3000/api/subjects", {
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(guestB.rawToken)}`,
    },
  });

  const resolvedA = await requireAuthenticatedUser(reqGuestA);
  const resolvedB = await requireAuthenticatedUser(reqGuestB);
  assert.equal(resolvedA.id, guestA.user.id);
  assert.equal(resolvedB.id, guestB.user.id);

  const guestASubject = await createSubject({
    title: "Guest A Temporary Torts",
    objective: "Explore guest flow",
    domain_category: "legal",
    user_id: guestA.user.id,
  });
  assert.equal((await listSubjects(guestA.user.id)).length, 1);
  assert.equal((await listSubjects(guestB.user.id)).length, 0);
  assert.equal(await getSubject(guestASubject.id, guestB.user.id), null);

  // Backdate guestA beyond 24h TTL and verify cleanup removes guestA without touching guestB
  const staleIso = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  db.prepare("UPDATE users SET created_at = ? WHERE id = ?").run(
    staleIso,
    guestA.user.id
  );
  const cleaned = await cleanupExpiredGuestUsers();
  assert.equal(cleaned, 1);
  assert.equal(await getSessionUser(reqGuestA), null);
  assert.equal((await listSubjects(guestA.user.id)).length, 0);
  assert.equal((await getSessionUser(reqGuestB))?.id, guestB.user.id);
});
