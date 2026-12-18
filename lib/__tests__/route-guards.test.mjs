import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const API_DIR = path.join(ROOT_DIR, "app", "api");
const PUBLIC_ROUTES_FILE = path.join(ROOT_DIR, "lib", "auth", "public-routes.ts");

function collectRouteFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectRouteFiles(full));
    } else if (entry.isFile() && entry.name === "route.ts") {
      results.push(full);
    }
  }
  return results.sort();
}

function loadPublicRoutes() {
  const src = fs.readFileSync(PUBLIC_ROUTES_FILE, "utf8");
  const arrayMatch = src.match(/PUBLIC_API_ROUTES\s*:\s*readonly\s+string\[\]\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(arrayMatch, "PUBLIC_API_ROUTES array must be declared in lib/auth/public-routes.ts");
  const routes = [];
  const literalRegex = /"([^"]+)"|'([^']+)'/g;
  let m;
  while ((m = literalRegex.exec(arrayMatch[1])) !== null) {
    routes.push((m[1] || m[2]).replace(/\\/g, "/"));
  }
  return new Set(routes);
}

const GUARD_PATTERN =
  /\b(requireUser|requireUserScope|requireAuthenticatedUser|withUserScope|withSubjectAccess|withTrackAccess)\s*\(/;

test("Every app/api/**/route.ts is guarded by requireUser/withUserScope or explicitly listed in lib/auth/public-routes.ts", () => {
  const routeFiles = collectRouteFiles(API_DIR);
  const publicRoutes = loadPublicRoutes();
  assert.ok(routeFiles.length >= 100, `Expected >= 100 API routes, got ${routeFiles.length}`);

  const unguarded = [];
  for (const abs of routeFiles) {
    const rel = path.relative(ROOT_DIR, abs).replace(/\\/g, "/");
    if (publicRoutes.has(rel)) {
      continue;
    }
    const content = fs.readFileSync(abs, "utf8");
    if (!GUARD_PATTERN.test(content)) {
      unguarded.push(rel);
    }
  }

  assert.deepEqual(
    unguarded,
    [],
    `Found unguarded API routes not listed in lib/auth/public-routes.ts:\n${unguarded.join("\n")}`
  );
});

test("PUBLIC_API_ROUTES contains no stale paths", () => {
  const publicRoutes = loadPublicRoutes();
  for (const rel of publicRoutes) {
    assert.ok(
      fs.existsSync(path.join(ROOT_DIR, rel)),
      `Stale entry in PUBLIC_API_ROUTES: ${rel}`
    );
  }
});
