import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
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
      for (const candidate of [target, `${target}.ts`, `${target}.tsx`]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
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
      return { format: "module", source: transpiled.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const prefsMod = await import("@/lib/ui/layout-prefs");

test("normalizeLayoutPrefs returns deterministic defaults for invalid/partial payloads", () => {
  assert.deepEqual(prefsMod.normalizeLayoutPrefs(null), prefsMod.DEFAULT_LAYOUT_PREFS);
  assert.deepEqual(prefsMod.normalizeLayoutPrefs("bad"), prefsMod.DEFAULT_LAYOUT_PREFS);
  assert.deepEqual(
    prefsMod.normalizeLayoutPrefs({ studyPulseOpen: true, paletteOpen: "no", focusMode: 123 }),
    { studyPulseOpen: true, paletteOpen: true, focusMode: false }
  );
});

test("getLayoutPrefsServerSnapshot and SSR snapshot match DEFAULT_LAYOUT_PREFS", () => {
  assert.strictEqual(prefsMod.getLayoutPrefsServerSnapshot(), prefsMod.DEFAULT_LAYOUT_PREFS);
  assert.strictEqual(prefsMod.getLayoutPrefsSnapshot(), prefsMod.DEFAULT_LAYOUT_PREFS);
});

test("writeLayoutPrefs and getLayoutPrefsSnapshot persist under study_studio_layout_prefs_v1 with stable snapshot refs", () => {
  const store = new Map();
  const dispatched = [];
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    },
    dispatchEvent: (ev) => dispatched.push(ev.type),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.CustomEvent = class CustomEvent {
    constructor(type) {
      this.type = type;
    }
  };

  try {
    const first = prefsMod.getLayoutPrefsSnapshot();
    const second = prefsMod.getLayoutPrefsSnapshot();
    assert.strictEqual(first, second);
    assert.deepEqual(first, {
      studyPulseOpen: false,
      paletteOpen: true,
      focusMode: false,
    });

    const written = prefsMod.writeLayoutPrefs({
      studyPulseOpen: true,
      paletteOpen: false,
      focusMode: true,
    });
    assert.deepEqual(written, {
      studyPulseOpen: true,
      paletteOpen: false,
      focusMode: true,
    });
    assert.equal(dispatched.includes(prefsMod.LAYOUT_PREFS_CHANGED_EVENT), true);
    assert.equal(
      store.get("study_studio_layout_prefs_v1"),
      JSON.stringify({ studyPulseOpen: true, paletteOpen: false, focusMode: true })
    );

    const read1 = prefsMod.getLayoutPrefsSnapshot();
    const read2 = prefsMod.getLayoutPrefsSnapshot();
    assert.strictEqual(read1, read2);
    assert.deepEqual(read1, {
      studyPulseOpen: true,
      paletteOpen: false,
      focusMode: true,
    });
  } finally {
    delete globalThis.window;
    delete globalThis.CustomEvent;
  }
});
