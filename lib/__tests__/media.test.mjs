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

// Register an in-process TypeScript transpiler + extensionless relative resolver
// so `node --test lib/__tests__/media.test.mjs` runs our .ts modules directly.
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

const { createSubject, deleteSubject, MEDIA_DIR } = await import("../db.ts");
const { encodeRawBitmapToPng } = await import("../pdf/mojibake.ts");
const {
  detectPngDimensions,
  saveMediaAssetBuffer,
  listMediaAssetsBySubject,
  getMediaAsset,
  updateMediaAsset,
  deleteMediaAsset,
  deleteMediaAssetsByMaterial,
  readMediaAssetBytes,
} = await import("../media/store.ts");
const { collectCandidateWebImages } = await import("../media/web-extractor.ts");
const {
  detectVectorRegionsFromOperatorList,
  cropCanvasRgbaRegion,
} = await import("../media/pdf-extractor.ts");

test("collectCandidateWebImages extracts main figures, prioritizes article, and filters noise", () => {
  const html = `
    <html>
      <body>
        <nav>
          <img src="/images/site-logo.png" alt="Site Logo" width="200" height="60" />
        </nav>
        <aside>
          <img src="https://cdn.example.com/sidebar-chart.png" alt="Sidebar Chart" width="320" height="240" />
          <img src="https://tracker.example.com/pixel.gif" width="1" height="1" />
          <img src="/img/user-avatar.jpg" alt="Author avatar" width="120" height="120" />
        </aside>
        <main>
          <article>
            <figure>
              <picture>
                <source srcset="/diagrams/optics-low.webp 400w, /diagrams/optics-hd.webp 1200w" type="image/webp" />
                <img src="/diagrams/optics-fallback.png" alt="Ray optics diagram" />
              </picture>
              <figcaption>Figure 1: Refraction through a prism</figcaption>
            </figure>
            <img data-src="/circuits/electronic-circuit.png" alt="Electronic RLC circuit" width="600" height="400" />
            <img src="/circuits/electronic-circuit.png" alt="Duplicate circuit" width="600" height="400" />
            <img src="javascript:alert(1)" alt="XSS" />
            <img src="/tiny-badge.png" width="48" height="48" alt="Small badge" />
            <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" alt="Inline micro plot" />
          </article>
        </main>
      </body>
    </html>
  `;

  const candidates = collectCandidateWebImages(
    html,
    "https://physics.example.org/lesson/1"
  );

  const urls = candidates.map((c) => c.resolvedUrl);
  assert.ok(
    urls.includes("https://physics.example.org/diagrams/optics-hd.webp"),
    "Should pick highest-resolution picture source"
  );
  assert.ok(
    urls.includes("https://physics.example.org/circuits/electronic-circuit.png"),
    "Should pick data-src and NOT false-filter 'electronic' on 'icon'"
  );
  assert.equal(
    urls.filter(
      (u) => u === "https://physics.example.org/circuits/electronic-circuit.png"
    ).length,
    1,
    "Should deduplicate identical resolved URLs"
  );
  assert.ok(
    !urls.some((u) => u.includes("site-logo") || u.includes("pixel") || u.includes("avatar") || u.includes("tiny-badge")),
    "Should filter nav logos, tracking pixels, avatars, and <80px images"
  );
  assert.ok(
    !urls.some((u) => u.startsWith("javascript:")),
    "Should skip non-HTTP/data URLs"
  );

  // Article images should rank ahead of sidebar image
  const opticsIdx = urls.indexOf(
    "https://physics.example.org/diagrams/optics-hd.webp"
  );
  const sidebarIdx = urls.indexOf("https://cdn.example.com/sidebar-chart.png");
  assert.ok(opticsIdx >= 0 && sidebarIdx > opticsIdx);

  const optics = candidates[opticsIdx];
  assert.equal(optics.caption, "Figure 1: Refraction through a prism");
  assert.equal(optics.alt, "Ray optics diagram");
  assert.equal(optics.inMainContent, true);
});

test("media store: detectPngDimensions, saveMediaAssetBuffer, list, update, delete & material cleanup", async (t) => {
  const subject = await createSubject({
    title: "Media Unit Test Subject",
    objective: "Verify media store operations",
    domain_category: "medical",
  });
  const subjectId = subject.id;
  const materialId = `test-media-mat-${Date.now()}`;

  t.after(async () => {
    await deleteSubject(subjectId);
    const subjectMediaDir = path.join(path.resolve(MEDIA_DIR), subjectId);
    if (fs.existsSync(subjectMediaDir)) {
      fs.rmSync(subjectMediaDir, { recursive: true, force: true });
    }
  });

  // Create synthetic 120x80 RGBA PNG
  const width = 120;
  const height = 80;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 154;
    rgba[i + 1] = 52;
    rgba[i + 2] = 18;
    rgba[i + 3] = 255;
  }
  const pngBuffer = encodeRawBitmapToPng({ width, height, data: rgba, kind: 3 });
  assert.ok(pngBuffer, "encodeRawBitmapToPng should produce valid PNG buffer");

  const dims = detectPngDimensions(pngBuffer);
  assert.deepEqual(dims, { width: 120, height: 80 });

  const saved1 = await saveMediaAssetBuffer({
    subjectId,
    materialId,
    originType: "pdf_xobject",
    buffer: pngBuffer,
    mimeType: "image/png",
    pageNumber: 3,
    caption: "Carnot cycle diagram",
  });

  assert.equal(saved1.subject_id, subjectId);
  assert.equal(saved1.material_id, materialId);
  assert.equal(saved1.width, 120);
  assert.equal(saved1.height, 80);
  assert.equal(saved1.page_number, 3);
  assert.ok(!saved1.file_path.includes("\\"), "file_path must use POSIX slashes");
  assert.equal(saved1.public_url, `/api/media/${saved1.file_path}`);

  const diskBytes = readMediaAssetBytes(saved1);
  assert.ok(diskBytes && diskBytes.buffer.equals(pngBuffer));

  const saved2 = await saveMediaAssetBuffer({
    subjectId,
    materialId,
    originType: "web_image",
    buffer: pngBuffer,
    mimeType: "image/png",
    caption: "Thermodynamics graph",
  });

  const all = await listMediaAssetsBySubject(subjectId);
  assert.equal(all.length, 2);

  const webOnly = await listMediaAssetsBySubject(subjectId, {
    originType: "web_image",
  });
  assert.equal(webOnly.length, 1);
  assert.equal(webOnly[0].id, saved2.id);

  const updated = await updateMediaAsset(saved1.id, {
    caption: "Updated Carnot cycle",
    alt_text: "Carnot PV diagram",
  });
  assert.equal(updated?.caption, "Updated Carnot cycle");
  assert.equal(updated?.alt_text, "Carnot PV diagram");

  const deletedOne = await deleteMediaAsset(saved1.id);
  assert.equal(deletedOne, true);
  assert.equal(await getMediaAsset(saved1.id), null);

  const deletedMaterialCount = await deleteMediaAssetsByMaterial(materialId);
  assert.equal(deletedMaterialCount, 1);
  assert.equal((await listMediaAssetsBySubject(subjectId)).length, 0);
});

test("detectVectorRegionsFromOperatorList clusters vector ops and cropCanvasRgbaRegion slices RGBA buffer", () => {
  // PDF.js page height 800, width 600, standard bottom-left -> top-left transform
  const OPS_SAVE = 10;
  const OPS_RESTORE = 11;
  const OPS_STROKE = 20;
  const OPS_FILL = 22;
  const OPS_CONSTRUCT_PATH = 91;

  // 1) Full-page background fill (should be ignored)
  // 2) Cluster of 4 vector ops in box x=[120..360], y=[200..440] (PDF coords)
  // 3) Another cluster already covered by an XObject in x=[60..180], y=[550..700]
  const opList = {
    fnArray: [
      OPS_CONSTRUCT_PATH,
      OPS_SAVE,
      OPS_CONSTRUCT_PATH,
      OPS_CONSTRUCT_PATH,
      OPS_CONSTRUCT_PATH,
      OPS_CONSTRUCT_PATH,
      OPS_RESTORE,
      OPS_CONSTRUCT_PATH,
      OPS_CONSTRUCT_PATH,
      OPS_CONSTRUCT_PATH,
      OPS_CONSTRUCT_PATH,
    ],
    argsArray: [
      [OPS_FILL, [new Float32Array([0, 0, 0])], [0, 0, 600, 800]],
      [],
      [OPS_STROKE, [new Float32Array([0, 120, 220, 1, 200, 220])], [120, 220, 200, 300]],
      [OPS_STROKE, [new Float32Array([0, 200, 260, 1, 320, 340])], [200, 260, 320, 340]],
      [OPS_FILL, [new Float32Array([0, 240, 310, 1, 350, 410])], [240, 310, 350, 410]],
      [OPS_STROKE, [new Float32Array([0, 140, 350, 1, 260, 430])], [140, 350, 260, 430]],
      [],
      // Covered by existing XObject near top-left (PDF y=550..700 -> viewport y=100..250 -> norm ymin=125..312)
      [OPS_STROKE, [new Float32Array([0, 60, 560, 1, 170, 690])], [60, 560, 170, 690]],
      [OPS_STROKE, [new Float32Array([0, 70, 570, 1, 160, 680])], [70, 570, 160, 680]],
      [OPS_STROKE, [new Float32Array([0, 80, 580, 1, 150, 670])], [80, 580, 150, 670]],
      [OPS_STROKE, [new Float32Array([0, 90, 590, 1, 140, 660])], [90, 590, 140, 660]],
    ],
  };

  const regions = detectVectorRegionsFromOperatorList({
    opList,
    pageWidth: 600,
    pageHeight: 800,
    existingXObjectBBoxes: [[100, 80, 340, 320]],
  });

  assert.equal(
    regions.length,
    1,
    "Should detect the uncovered diagram cluster and ignore background fill + XObject-covered region"
  );
  const [ymin, xmin, ymax, xmax] = regions[0].bbox;
  assert.ok(ymin >= 400 && ymax <= 760);
  assert.ok(xmin >= 170 && xmax <= 620);

  // Test cropCanvasRgbaRegion on a 100x100 RGBA buffer
  const canvasW = 100;
  const canvasH = 100;
  const rgba = new Uint8ClampedArray(canvasW * canvasH * 4);
  for (let y = 20; y < 50; y++) {
    for (let x = 10; x < 40; x++) {
      const idx = (y * canvasW + x) * 4;
      rgba[idx] = 12;
      rgba[idx + 1] = 34;
      rgba[idx + 2] = 56;
      rgba[idx + 3] = 255;
    }
  }

  const cropped = cropCanvasRgbaRegion({
    rgba,
    canvasWidth: canvasW,
    canvasHeight: canvasH,
    bbox: [200, 100, 500, 400], // y: 20..50, x: 10..40
  });
  assert.ok(cropped);
  assert.equal(cropped.width, 30);
  assert.equal(cropped.height, 30);
  assert.equal(cropped.data[0], 12);
  assert.equal(cropped.data[1], 34);
  assert.equal(cropped.data[2], 56);
  assert.equal(cropped.data[3], 255);
});
