import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);

function walkFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results.sort();
}

function toPosixRel(absPath) {
  return path.relative(ROOT_DIR, absPath).replace(/\\/g, "/");
}

function collectTargetFiles() {
  const files = new Set();

  // 1. app/api/**
  for (const f of walkFiles(path.join(ROOT_DIR, "app", "api"), (p) =>
    CODE_EXTS.has(path.extname(p))
  )) {
    files.add(toPosixRel(f));
  }

  // 2. app/**/page.tsx
  for (const f of walkFiles(
    path.join(ROOT_DIR, "app"),
    (p) => path.basename(p) === "page.tsx"
  )) {
    files.add(toPosixRel(f));
  }

  // 3. lib/** (excluding lib/__tests__/**, lib/db-backup.ts, lib/db/sqlite-adapter.ts, lib/db/postgres.ts)
  const excludedLibFiles = new Set([
    "lib/db-backup.ts",
    "lib/db/sqlite-adapter.ts",
    "lib/db/postgres.ts",
  ]);
  for (const f of walkFiles(path.join(ROOT_DIR, "lib"), (p) =>
    CODE_EXTS.has(path.extname(p))
  )) {
    const rel = toPosixRel(f);
    if (rel.startsWith("lib/__tests__/")) continue;
    if (excludedLibFiles.has(rel)) continue;
    files.add(rel);
  }

  // 4. auth.ts
  if (fs.existsSync(path.join(ROOT_DIR, "auth.ts"))) {
    files.add("auth.ts");
  }

  return [...files].sort();
}

function isRuntimeBetterSqliteSpecifier(node) {
  return (
    ts.isStringLiteralLike(node) && node.text === "better-sqlite3"
  );
}

function scanFileForViolations(relPath) {
  const absPath = path.join(ROOT_DIR, relPath);
  const src = fs.readFileSync(absPath, "utf8");
  const scriptKind = relPath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : relPath.endsWith(".ts")
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS;

  const sourceFile = ts.createSourceFile(
    absPath,
    src,
    ts.ScriptTarget.ES2022,
    true,
    scriptKind
  );

  // In lib/db.ts, allow lines before `export class ConflictError` (initSchema + getDb()).
  let minOffset = 0;
  let getDbFnStart = -1;
  let getDbFnEnd = -1;
  if (relPath === "lib/db.ts") {
    const marker = "export class ConflictError";
    const idx = src.indexOf(marker);
    assert.ok(
      idx > 0,
      "lib/db.ts must contain `export class ConflictError` boundary after getDb()"
    );
    minOffset = idx;
    const getDbMatch = /export function getDb\b/.exec(src);
    if (getDbMatch) {
      getDbFnStart = getDbMatch.index;
      getDbFnEnd = idx;
    }
  }

  const getDbCalls = [];
  const prepareCalls = [];
  const sqliteImports = [];

  function lineOf(pos) {
    return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
  }

  function visit(node) {
    const pos = node.getStart(sourceFile);

    // Check runtime better-sqlite3 imports across the entire file
    // (allowing `import type ...` and the lazy require inside getDb() in lib/db.ts).
    if (ts.isImportDeclaration(node)) {
      if (isRuntimeBetterSqliteSpecifier(node.moduleSpecifier)) {
        const isTypeOnly = Boolean(node.importClause?.isTypeOnly);
        if (!isTypeOnly) {
          sqliteImports.push(`${relPath}:${lineOf(pos)}`);
        }
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (
        !node.isTypeOnly &&
        ts.isExternalModuleReference(node.moduleReference) &&
        isRuntimeBetterSqliteSpecifier(node.moduleReference.expression)
      ) {
        sqliteImports.push(`${relPath}:${lineOf(pos)}`);
      }
    } else if (ts.isCallExpression(node)) {
      const expr = node.expression;

      // Dynamic import("better-sqlite3") or require("better-sqlite3") / nodeRequire("better-sqlite3")
      if (
        node.arguments.length >= 1 &&
        isRuntimeBetterSqliteSpecifier(node.arguments[0]) &&
        (expr.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(expr) &&
            (expr.text === "require" || expr.text === "nodeRequire")))
      ) {
        const insideAllowedGetDb =
          relPath === "lib/db.ts" &&
          getDbFnStart >= 0 &&
          pos >= getDbFnStart &&
          pos < getDbFnEnd;
        if (!insideAllowedGetDb) {
          sqliteImports.push(`${relPath}:${lineOf(pos)}`);
        }
      }

      if (pos >= minOffset) {
        // Direct getDb(...) or obj.getDb(...)
        if (
          (ts.isIdentifier(expr) && expr.text === "getDb") ||
          (ts.isPropertyAccessExpression(expr) && expr.name.text === "getDb")
        ) {
          getDbCalls.push(`${relPath}:${lineOf(pos)}`);
        }

        // *.prepare(...)
        if (
          ts.isPropertyAccessExpression(expr) &&
          expr.name.text === "prepare"
        ) {
          prepareCalls.push(`${relPath}:${lineOf(pos)}`);
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return { getDbCalls, prepareCalls, sqliteImports };
}

test("Stage 7.4 Async DB Gate: zero getDb(), zero .prepare(), and zero runtime better-sqlite3 imports across app/api, pages, lib, and auth.ts", () => {
  const targets = collectTargetFiles();
  assert.ok(
    targets.length >= 150,
    `Expected >= 150 target files to scan, found ${targets.length}`
  );
  assert.ok(targets.includes("auth.ts"), "auth.ts must be included in scan");
  assert.ok(targets.includes("lib/db.ts"), "lib/db.ts must be included in scan");
  assert.ok(
    targets.includes("app/page.tsx"),
    "app/page.tsx must be included in scan"
  );
  assert.ok(
    targets.some((f) => f.startsWith("app/api/")),
    "app/api/** must be included in scan"
  );

  const allGetDbCalls = [];
  const allPrepareCalls = [];
  const allSqliteImports = [];

  for (const rel of targets) {
    const { getDbCalls, prepareCalls, sqliteImports } =
      scanFileForViolations(rel);
    allGetDbCalls.push(...getDbCalls);
    allPrepareCalls.push(...prepareCalls);
    allSqliteImports.push(...sqliteImports);
  }

  assert.deepEqual(
    allGetDbCalls,
    [],
    `Found forbidden getDb() calls:\n${allGetDbCalls.join("\n")}`
  );
  assert.deepEqual(
    allPrepareCalls,
    [],
    `Found forbidden .prepare() calls:\n${allPrepareCalls.join("\n")}`
  );
  assert.deepEqual(
    allSqliteImports,
    [],
    `Found forbidden runtime better-sqlite3 imports:\n${allSqliteImports.join("\n")}`
  );
});
