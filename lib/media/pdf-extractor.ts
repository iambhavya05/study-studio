import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createCanvas, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import { encodeRawBitmapToPng } from "@/lib/pdf/mojibake";
import { saveMediaAssetBuffer } from "@/lib/media/store";
import type { MediaAsset } from "@/types/study-studio-v5";

export class NodeCanvasFactory {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  constructor(_options?: { enableHWA?: boolean }) {}

  create(
    width: number,
    height: number
  ): { canvas: Canvas; context: SKRSContext2D } {
    const safeW = Math.max(1, Math.ceil(width));
    const safeH = Math.max(1, Math.ceil(height));
    const canvas = createCanvas(safeW, safeH);
    const context = canvas.getContext("2d");
    return { canvas, context };
  }

  reset(
    canvasAndContext: { canvas: Canvas | null; context?: SKRSContext2D | null },
    width: number,
    height: number
  ): void {
    if (!canvasAndContext.canvas) {
      throw new Error("Canvas is not specified");
    }
    canvasAndContext.canvas.width = Math.max(1, Math.ceil(width));
    canvasAndContext.canvas.height = Math.max(1, Math.ceil(height));
  }

  destroy(canvasAndContext: {
    canvas: Canvas | null;
    context: unknown;
  }): void {
    if (!canvasAndContext.canvas) return;
    canvasAndContext.canvas.width = 0;
    canvasAndContext.canvas.height = 0;
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }

  getNoAlphaContext(canvas: Canvas): SKRSContext2D {
    return canvas.getContext("2d", { alpha: false });
  }
}

let pdfJsInitPromise: Promise<
  typeof import("pdfjs-dist/legacy/build/pdf.mjs")
> | null = null;

async function getPdfJs() {
  if (!pdfJsInitPromise) {
    pdfJsInitPromise = (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const workerPath = path.join(
        process.cwd(),
        "node_modules",
        "pdfjs-dist",
        "legacy",
        "build",
        "pdf.worker.mjs"
      );
      if (fs.existsSync(workerPath)) {
        const g = globalThis as Record<string, unknown>;
        const workerUrl = pathToFileURL(workerPath).href;
        if (!g.pdfjsWorker) {
          try {
            g.pdfjsWorker = await import(/* webpackIgnore: true */ workerUrl);
          } catch {
            // Fall back to workerSrc below
          }
        }
        if (pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        }
      }
      return pdfjs;
    })();
  }
  return pdfJsInitPromise;
}

const DEFAULT_OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  stroke: 20,
  closeStroke: 21,
  fill: 22,
  eoFill: 23,
  fillStroke: 24,
  eoFillStroke: 25,
  closeFillStroke: 26,
  closeEOFillStroke: 27,
  endPath: 28,
  shadingFill: 62,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  beginGroup: 76,
  endGroup: 77,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  constructPath: 91,
};

function multiplyMatrices(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrixToPoint(
  m: number[],
  x: number,
  y: number
): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function rectToNormalizedBBox(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  ctm: number[],
  pageWidth: number,
  pageHeight: number
): [number, number, number, number] | null {
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    pageWidth <= 0 ||
    pageHeight <= 0
  ) {
    return null;
  }

  const corners: Array<[number, number]> = [
    applyMatrixToPoint(ctm, minX, minY),
    applyMatrixToPoint(ctm, maxX, minY),
    applyMatrixToPoint(ctm, minX, maxY),
    applyMatrixToPoint(ctm, maxX, maxY),
  ];

  let vxMin = Infinity;
  let vyMin = Infinity;
  let vxMax = -Infinity;
  let vyMax = -Infinity;

  for (const [vx, vy] of corners) {
    if (vx < vxMin) vxMin = vx;
    if (vy < vyMin) vyMin = vy;
    if (vx > vxMax) vxMax = vx;
    if (vy > vyMax) vyMax = vy;
  }

  const xmin = clamp(Math.round((vxMin / pageWidth) * 1000), 0, 1000);
  const ymin = clamp(Math.round((vyMin / pageHeight) * 1000), 0, 1000);
  const xmax = clamp(Math.round((vxMax / pageWidth) * 1000), 0, 1000);
  const ymax = clamp(Math.round((vyMax / pageHeight) * 1000), 0, 1000);

  if (xmax <= xmin || ymax <= ymin) return null;
  return [ymin, xmin, ymax, xmax];
}

function countDrawOpsFromTypedBuffer(data: ArrayLike<number>): number {
  let i = 0;
  let count = 0;
  while (i < data.length) {
    const cmd = data[i];
    count++;
    if (cmd === 0 || cmd === 1) {
      i += 3; // moveTo(x, y) or lineTo(x, y)
    } else if (cmd === 2) {
      i += 7; // curveTo(x1, y1, x2, y2, x3, y3)
    } else if (cmd === 3) {
      i += 5; // quadraticCurveTo(x1, y1, x2, y2)
    } else {
      i += 1; // closePath or unknown
    }
  }
  return count;
}

function extractConstructPathMetrics(
  args: unknown[],
  ops: typeof DEFAULT_OPS
): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  segmentCount: number;
  isClipOnly: boolean;
} | null {
  if (!args || args.length === 0) return null;

  // pdfjs-dist@6 format: [op, [Float32Array], minMax]
  if (typeof args[0] === "number") {
    const drawOp = args[0];
    if (drawOp === ops.endPath) {
      return {
        minX: 0,
        minY: 0,
        maxX: 0,
        maxY: 0,
        segmentCount: 0,
        isClipOnly: true,
      };
    }

    const minMax = args[2] as ArrayLike<number> | undefined;
    if (!minMax || minMax.length < 4) return null;
    const minX = Number(minMax[0]);
    const minY = Number(minMax[1]);
    const maxX = Number(minMax[2]);
    const maxY = Number(minMax[3]);

    const dataHolder = args[1] as Array<ArrayLike<number>> | undefined;
    const rawData = dataHolder?.[0];
    const segmentCount = rawData ? countDrawOpsFromTypedBuffer(rawData) : 1;

    return {
      minX,
      minY,
      maxX,
      maxY,
      segmentCount,
      isClipOnly: false,
    };
  }

  // Legacy pdfjs-dist format: [opsArray, coordsArray, minMax]
  if (Array.isArray(args[0])) {
    const subOps = args[0] as number[];
    const coords = (args[1] as number[] | undefined) || [];
    const minMax = args[2] as ArrayLike<number> | undefined;
    if (minMax && minMax.length >= 4) {
      return {
        minX: Number(minMax[0]),
        minY: Number(minMax[1]),
        maxX: Number(minMax[2]),
        maxY: Number(minMax[3]),
        segmentCount: Math.max(1, subOps.length),
        isClipOnly: false,
      };
    }
    if (coords.length >= 2) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i + 1 < coords.length; i += 2) {
        const x = Number(coords[i]);
        const y = Number(coords[i + 1]);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
      if (Number.isFinite(minX)) {
        return {
          minX,
          minY,
          maxX,
          maxY,
          segmentCount: Math.max(1, subOps.length),
          isClipOnly: false,
        };
      }
    }
  }

  return null;
}

function boxesOverlapOrNear(
  a: [number, number, number, number],
  b: [number, number, number, number],
  gap: number
): boolean {
  return !(
    a[3] + gap < b[1] ||
    b[3] + gap < a[1] ||
    a[2] + gap < b[0] ||
    b[2] + gap < a[0]
  );
}

function overlapFractionOfA(
  a: [number, number, number, number],
  b: [number, number, number, number]
): number {
  const interY0 = Math.max(a[0], b[0]);
  const interX0 = Math.max(a[1], b[1]);
  const interY1 = Math.min(a[2], b[2]);
  const interX1 = Math.min(a[3], b[3]);
  if (interX1 <= interX0 || interY1 <= interY0) return 0;

  const interArea = (interX1 - interX0) * (interY1 - interY0);
  const areaA = Math.max(1, (a[3] - a[1]) * (a[2] - a[0]));
  return interArea / areaA;
}

export interface VectorRegionCandidate {
  bbox: [number, number, number, number];
  opCount: number;
  segmentCount: number;
}

/**
 * Pure helper to detect clustered vector diagram regions ([ymin, xmin, ymax, xmax] in 0..1000)
 * from a PDF.js page operator list.
 */
export function detectVectorRegionsFromOperatorList(params: {
  opList: { fnArray: number[]; argsArray: unknown[][] };
  pageWidth: number;
  pageHeight: number;
  viewportTransform?: number[];
  existingXObjectBBoxes?: Array<[number, number, number, number]>;
  ops?: Partial<typeof DEFAULT_OPS>;
}): VectorRegionCandidate[] {
  const {
    opList,
    pageWidth,
    pageHeight,
    viewportTransform,
    existingXObjectBBoxes = [],
  } = params;
  if (!opList?.fnArray?.length || pageWidth <= 0 || pageHeight <= 0) {
    return [];
  }

  const ops = { ...DEFAULT_OPS, ...(params.ops || {}) };
  let ctm: number[] = viewportTransform
    ? [...viewportTransform]
    : [1, 0, 0, -1, 0, pageHeight];
  const stack: number[][] = [];

  interface PrimitiveCluster {
    bbox: [number, number, number, number];
    opCount: number;
    segmentCount: number;
    tinyCount: number;
  }

  const primitives: PrimitiveCluster[] = [];

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i] || [];

    if (fn === ops.save || fn === ops.beginGroup) {
      stack.push([...ctm]);
      continue;
    }
    if (
      fn === ops.restore ||
      fn === ops.endGroup ||
      fn === ops.paintFormXObjectEnd
    ) {
      const prev = stack.pop();
      if (prev) ctm = prev;
      continue;
    }
    if (fn === ops.paintFormXObjectBegin) {
      stack.push([...ctm]);
      const matrix = args[0];
      if (Array.isArray(matrix) && matrix.length >= 6) {
        ctm = multiplyMatrices(ctm, matrix.map(Number));
      }
      continue;
    }
    if (fn === ops.transform && args.length >= 6) {
      ctm = multiplyMatrices(ctm, args.slice(0, 6).map(Number));
      continue;
    }

    if (fn === ops.constructPath) {
      const metrics = extractConstructPathMetrics(args, ops);
      if (!metrics || metrics.isClipOnly) continue;

      const bbox = rectToNormalizedBBox(
        metrics.minX,
        metrics.minY,
        metrics.maxX,
        metrics.maxY,
        ctm,
        pageWidth,
        pageHeight
      );
      if (!bbox) continue;

      const w = bbox[3] - bbox[1];
      const h = bbox[2] - bbox[0];

      // Ignore full-page background rectangles/frames and microscopic sub-pixel dots
      if (w > 900 && h > 900) continue;
      if (w < 3 && h < 3) continue;

      const isTinyGlyphLike = w < 15 && h < 15 ? 1 : 0;
      primitives.push({
        bbox,
        opCount: 1,
        segmentCount: metrics.segmentCount,
        tinyCount: isTinyGlyphLike,
      });
    }
  }

  if (primitives.length === 0) return [];

  // Iteratively cluster nearby vector primitives within 3.2% of page size
  const GAP = 32;
  const clusters: PrimitiveCluster[] = primitives.map((p) => ({
    bbox: [...p.bbox] as [number, number, number, number],
    opCount: p.opCount,
    segmentCount: p.segmentCount,
    tinyCount: p.tinyCount,
  }));

  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        if (boxesOverlapOrNear(clusters[i].bbox, clusters[j].bbox, GAP)) {
          const candidateBBox: [number, number, number, number] = [
            Math.min(clusters[i].bbox[0], clusters[j].bbox[0]),
            Math.min(clusters[i].bbox[1], clusters[j].bbox[1]),
            Math.max(clusters[i].bbox[2], clusters[j].bbox[2]),
            Math.max(clusters[i].bbox[3], clusters[j].bbox[3]),
          ];
          const cw = candidateBBox[3] - candidateBBox[1];
          const ch = candidateBBox[2] - candidateBBox[0];
          // Avoid runaway full-page merging when unrelated distant borders barely kiss
          if (cw > 940 && ch > 940 && !boxesOverlapOrNear(clusters[i].bbox, clusters[j].bbox, 0)) {
            continue;
          }
          clusters[i].bbox = candidateBBox;
          clusters[i].opCount += clusters[j].opCount;
          clusters[i].segmentCount += clusters[j].segmentCount;
          clusters[i].tinyCount += clusters[j].tinyCount;
          clusters.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) break;
    }
  }

  const PAD = 18;
  const results: VectorRegionCandidate[] = [];

  for (const cluster of clusters) {
    const rawW = cluster.bbox[3] - cluster.bbox[1];
    const rawH = cluster.bbox[2] - cluster.bbox[0];

    // Minimum diagram dimensions (~8% page width and ~6.5% page height)
    if (rawW < 80 || rawH < 65) continue;
    if (rawW > 930 && rawH > 930) continue;

    // Require substantial vector operations (rules out a single box frame or underline)
    if (cluster.opCount < 4 && cluster.segmentCount < 8) continue;

    // Reject full-page outlined glyph runs
    if (rawW > 800 && rawH > 780 && cluster.tinyCount > 250) continue;

    const padded: [number, number, number, number] = [
      clamp(cluster.bbox[0] - PAD, 0, 1000),
      clamp(cluster.bbox[1] - PAD, 0, 1000),
      clamp(cluster.bbox[2] + PAD, 0, 1000),
      clamp(cluster.bbox[3] + PAD, 0, 1000),
    ];

    const coveredByXObject = existingXObjectBBoxes.some(
      (xBox) => overlapFractionOfA(padded, xBox) >= 0.65
    );
    if (coveredByXObject) continue;

    results.push({
      bbox: padded,
      opCount: cluster.opCount,
      segmentCount: cluster.segmentCount,
    });
  }

  results.sort((a, b) =>
    a.bbox[0] !== b.bbox[0] ? a.bbox[0] - b.bbox[0] : a.bbox[1] - b.bbox[1]
  );

  return results.slice(0, 4);
}

/**
 * Pure helper to crop a normalized [ymin, xmin, ymax, xmax] (0..1000) box
 * out of a raw RGBA canvas pixel buffer.
 */
export function cropCanvasRgbaRegion(params: {
  rgba: Uint8Array | Uint8ClampedArray;
  canvasWidth: number;
  canvasHeight: number;
  bbox: [number, number, number, number];
}): { width: number; height: number; data: Uint8ClampedArray } | null {
  const { rgba, canvasWidth, canvasHeight, bbox } = params;
  if (
    canvasWidth <= 0 ||
    canvasHeight <= 0 ||
    rgba.length < canvasWidth * canvasHeight * 4
  ) {
    return null;
  }

  const [ymin, xmin, ymax, xmax] = bbox;
  const x0 = clamp(Math.floor((xmin / 1000) * canvasWidth), 0, canvasWidth);
  const y0 = clamp(Math.floor((ymin / 1000) * canvasHeight), 0, canvasHeight);
  const x1 = clamp(Math.ceil((xmax / 1000) * canvasWidth), 0, canvasWidth);
  const y1 = clamp(Math.ceil((ymax / 1000) * canvasHeight), 0, canvasHeight);

  const width = x1 - x0;
  const height = y1 - y0;
  if (width <= 0 || height <= 0) return null;

  const out = new Uint8ClampedArray(width * height * 4);
  const srcStride = canvasWidth * 4;
  const dstStride = width * 4;

  for (let row = 0; row < height; row++) {
    const srcOffset = (y0 + row) * srcStride + x0 * 4;
    out.set(rgba.subarray(srcOffset, srcOffset + dstStride), row * dstStride);
  }

  return { width, height, data: out };
}

function isNearlyBlankRgba(data: Uint8ClampedArray): boolean {
  if (data.length < 4) return true;
  const totalPixels = Math.floor(data.length / 4);
  const step = Math.max(1, Math.floor(totalPixels / 1500));
  const r0 = data[0];
  const g0 = data[1];
  const b0 = data[2];
  let nonUniform = 0;
  let sampled = 0;

  for (let px = 0; px < totalPixels; px += step) {
    const idx = px * 4;
    sampled++;
    if (
      Math.abs(data[idx] - r0) > 12 ||
      Math.abs(data[idx + 1] - g0) > 12 ||
      Math.abs(data[idx + 2] - b0) > 12
    ) {
      nonUniform++;
    }
  }

  return sampled > 0 && nonUniform / sampled < 0.003;
}

function unpack1BppToGrayscale8(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): Uint8Array | null {
  const rowBytes = Math.ceil(width / 8);
  if (data.length < rowBytes * height) return null;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    const dstStart = y * width;
    for (let x = 0; x < width; x++) {
      const byte = data[rowStart + (x >> 3)];
      const bit = (byte >> (7 - (x & 7))) & 1;
      out[dstStart + x] = bit ? 255 : 0;
    }
  }
  return out;
}

function encodePdfImageToPng(img: {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
  kind?: number;
}): Buffer | null {
  const { width, height, data, kind } = img;
  const pixelCount = width * height;

  if (
    kind === 1 &&
    data.length !== pixelCount &&
    data.length === Math.ceil(width / 8) * height
  ) {
    const unpacked = unpack1BppToGrayscale8(data, width, height);
    if (!unpacked) return null;
    return encodeRawBitmapToPng({ width, height, data: unpacked, kind: 1 });
  }

  return encodeRawBitmapToPng({ width, height, data, kind });
}

interface PdfImageObjectLike {
  width?: number;
  height?: number;
  data?: Uint8Array | Uint8ClampedArray;
  kind?: number;
}

export async function extractPdfMediaAssets(params: {
  pdfBuffer: Buffer;
  subjectId: string;
  materialId: string;
  maxAssets?: number;
  detectBbox?: boolean;
}): Promise<{ assets: MediaAsset[]; byPage: Record<number, MediaAsset[]> }> {
  const {
    pdfBuffer,
    subjectId,
    materialId,
    maxAssets = 24,
    detectBbox = true,
  } = params;

  const assets: MediaAsset[] = [];
  const byPage: Record<number, MediaAsset[]> = {};
  if (!pdfBuffer?.length || maxAssets <= 0) {
    return { assets, byPage };
  }

  // Allocate an independent byte copy so pdfjs transfers never detach caller Buffers
  const uint8 = Uint8Array.from(pdfBuffer);

  const pdfjs = await getPdfJs();
  const OPS = pdfjs.OPS as unknown as Record<string, number>;

  const standardFontsDir = path.join(
    process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "standard_fonts"
  );
  const cmapsDir = path.join(
    process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "cmaps"
  );

  const loadingTask = pdfjs.getDocument({
    data: uint8,
    verbosity: pdfjs.VerbosityLevel?.ERRORS ?? 0,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    CanvasFactory: NodeCanvasFactory,
    ...(fs.existsSync(standardFontsDir)
      ? { standardFontDataUrl: `${pathToFileURL(standardFontsDir).href}/` }
      : {}),
    ...(fs.existsSync(cmapsDir)
      ? { cMapUrl: `${pathToFileURL(cmapsDir).href}/`, cMapPacked: true }
      : {}),
  });

  const doc = await loadingTask.promise;
  const seenImageHashes = new Set<string>();
  const canvasFactory = new NodeCanvasFactory();

  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      if (assets.length >= maxAssets) break;

      let page: Awaited<ReturnType<typeof doc.getPage>> | null = null;
      try {
        page = await doc.getPage(pageNum);
        const viewport1 = page.getViewport({ scale: 1.0 });
        const opList = (await page.getOperatorList()) as unknown as {
          fnArray: number[];
          argsArray: unknown[][];
        };

        const pageXObjectBBoxes: Array<[number, number, number, number]> = [];
        const seenObjIdsOnPage = new Set<string>();
        let ctm: number[] = [...viewport1.transform];
        const stack: number[][] = [];

        for (let i = 0; i < opList.fnArray.length; i++) {
          if (assets.length >= maxAssets) break;
          const fn = opList.fnArray[i];
          const args = opList.argsArray[i] || [];

          if (fn === OPS.save || fn === OPS.beginGroup) {
            stack.push([...ctm]);
            continue;
          }
          if (
            fn === OPS.restore ||
            fn === OPS.endGroup ||
            fn === OPS.paintFormXObjectEnd
          ) {
            const prev = stack.pop();
            if (prev) ctm = prev;
            continue;
          }
          if (fn === OPS.paintFormXObjectBegin) {
            stack.push([...ctm]);
            const matrix = args[0];
            if (Array.isArray(matrix) && matrix.length >= 6) {
              ctm = multiplyMatrices(ctm, matrix.map(Number));
            }
            continue;
          }
          if (fn === OPS.transform && args.length >= 6) {
            ctm = multiplyMatrices(ctm, args.slice(0, 6).map(Number));
            continue;
          }

          let imgObj: PdfImageObjectLike | null = null;
          if (fn === OPS.paintInlineImageXObject) {
            imgObj = (args[0] as PdfImageObjectLike) ?? null;
          } else if (fn === OPS.paintImageXObject) {
            const objId = args[0];
            if (typeof objId !== "string" || seenObjIdsOnPage.has(objId)) {
              continue;
            }
            seenObjIdsOnPage.add(objId);
            imgObj = await new Promise<PdfImageObjectLike | null>((resolve) => {
              try {
                if (page?.objs?.has?.(objId)) {
                  resolve(page.objs.get(objId) as PdfImageObjectLike);
                  return;
                }
                const timer = setTimeout(() => resolve(null), 600);
                page?.objs?.get(objId, (data: unknown) => {
                  clearTimeout(timer);
                  resolve((data as PdfImageObjectLike) ?? null);
                });
              } catch {
                resolve(null);
              }
            });
          } else {
            continue;
          }

          if (!imgObj?.width || !imgObj?.height || !imgObj?.data) continue;
          if (imgObj.width < 64 || imgObj.height < 64) continue;
          const aspect = imgObj.width / imgObj.height;
          if (aspect > 15 || aspect < 1 / 15) continue;

          const pngBuffer = encodePdfImageToPng({
            width: imgObj.width,
            height: imgObj.height,
            data: imgObj.data,
            kind: imgObj.kind,
          });
          if (!pngBuffer) continue;

          const hash = crypto
            .createHash("sha256")
            .update(pngBuffer)
            .digest("hex");
          if (seenImageHashes.has(hash)) continue;
          seenImageHashes.add(hash);

          const renderedBBox = rectToNormalizedBBox(
            0,
            0,
            1,
            1,
            ctm,
            viewport1.width,
            viewport1.height
          );
          if (renderedBBox) {
            pageXObjectBBoxes.push(renderedBBox);
          }

          const asset = await saveMediaAssetBuffer({
            subjectId,
            materialId,
            originType: "pdf_xobject",
            buffer: pngBuffer,
            mimeType: "image/png",
            pageNumber: pageNum,
            bbox: renderedBBox,
            width: imgObj.width,
            height: imgObj.height,
            caption: `Page ${pageNum} embedded figure`,
            altText: `Embedded figure from PDF page ${pageNum}`,
          });
          assets.push(asset);
          (byPage[pageNum] ||= []).push(asset);
        }

        if (detectBbox && assets.length < maxAssets) {
          const vectorRegions = detectVectorRegionsFromOperatorList({
            opList,
            pageWidth: viewport1.width,
            pageHeight: viewport1.height,
            viewportTransform: viewport1.transform,
            existingXObjectBBoxes: pageXObjectBBoxes,
            ops: OPS,
          });

          if (vectorRegions.length > 0) {
            const renderViewport = page.getViewport({ scale: 1.75 });
            const canvasAndContext = canvasFactory.create(
              renderViewport.width,
              renderViewport.height
            );
            try {
              await page.render({
                canvas: canvasAndContext.canvas as never,
                canvasContext: canvasAndContext.context as never,
                viewport: renderViewport,
                background: "#ffffff",
              }).promise;

              const fullImage = canvasAndContext.context.getImageData(
                0,
                0,
                canvasAndContext.canvas.width,
                canvasAndContext.canvas.height
              );

              for (let rIdx = 0; rIdx < vectorRegions.length; rIdx++) {
                if (assets.length >= maxAssets) break;
                const region = vectorRegions[rIdx];
                const cropped = cropCanvasRgbaRegion({
                  rgba: fullImage.data,
                  canvasWidth: fullImage.width,
                  canvasHeight: fullImage.height,
                  bbox: region.bbox,
                });
                if (
                  !cropped ||
                  cropped.width < 64 ||
                  cropped.height < 64 ||
                  isNearlyBlankRgba(cropped.data)
                ) {
                  continue;
                }

                const pngBuffer = encodeRawBitmapToPng({
                  width: cropped.width,
                  height: cropped.height,
                  data: cropped.data,
                  kind: 3,
                });
                if (!pngBuffer) continue;

                const hash = crypto
                  .createHash("sha256")
                  .update(pngBuffer)
                  .digest("hex");
                if (seenImageHashes.has(hash)) continue;
                seenImageHashes.add(hash);

                const asset = await saveMediaAssetBuffer({
                  subjectId,
                  materialId,
                  originType: "pdf_bbox_crop",
                  buffer: pngBuffer,
                  mimeType: "image/png",
                  pageNumber: pageNum,
                  bbox: region.bbox,
                  width: cropped.width,
                  height: cropped.height,
                  caption: `Page ${pageNum} vector diagram ${rIdx + 1}`,
                  altText: `Vector diagram cropped from PDF page ${pageNum}`,
                });
                assets.push(asset);
                (byPage[pageNum] ||= []).push(asset);
              }
            } finally {
              canvasFactory.destroy(canvasAndContext);
            }
          }
        }
      } catch {
        // Skip malformed PDF page cleanly without failing ingestion
      } finally {
        try {
          page?.cleanup?.();
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // Ignore doc cleanup errors
    }
  }

  return { assets, byPage };
}
