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

const {
  extractYoutubeVideoId,
  formatTimestamp,
  parseTimestampToSeconds,
  mergeWatchedIntervals,
  computeWatchedSeconds,
  computeWatchPercent,
  pickPreferredCaptionLang,
} = await import("../youtube.ts");

test("extractYoutubeVideoId supports all YouTube URL formats and bare IDs", () => {
  const id = "dQw4w9WgXcQ";
  assert.equal(extractYoutubeVideoId(id), id);
  assert.equal(extractYoutubeVideoId(`  ${id}  `), id);
  assert.equal(
    extractYoutubeVideoId(`https://youtube.com/watch?v=${id}`),
    id
  );
  assert.equal(
    extractYoutubeVideoId(`https://www.youtube.com/watch?feature=share&v=${id}&t=42s`),
    id
  );
  assert.equal(
    extractYoutubeVideoId(`https://m.youtube.com/watch?v=${id}`),
    id
  );
  assert.equal(
    extractYoutubeVideoId(`https://youtube-nocookie.com/embed/${id}`),
    id
  );
  assert.equal(
    extractYoutubeVideoId(`https://www.youtube-nocookie.com/embed/${id}?start=10`),
    id
  );
  assert.equal(extractYoutubeVideoId(`https://youtu.be/${id}?t=15`), id);
  assert.equal(
    extractYoutubeVideoId(`https://www.youtube.com/shorts/${id}`),
    id
  );
  assert.equal(
    extractYoutubeVideoId(`https://www.youtube.com/embed/${id}`),
    id
  );
  assert.equal(
    extractYoutubeVideoId(`https://www.youtube.com/live/${id}`),
    id
  );
  assert.equal(extractYoutubeVideoId(`https://www.youtube.com/v/${id}`), id);

  assert.equal(extractYoutubeVideoId(""), null);
  assert.equal(extractYoutubeVideoId("too-short"), null);
  assert.equal(extractYoutubeVideoId("https://vimeo.com/123456789"), null);
  assert.equal(
    extractYoutubeVideoId(`ftp://youtube.com/watch?v=${id}`),
    null
  );
  assert.equal(
    extractYoutubeVideoId("https://www.youtube.com/watch?v=invalid"),
    null
  );
});

test("formatTimestamp formats m:ss and h:mm:ss cleanly", () => {
  assert.equal(formatTimestamp(0), "0:00");
  assert.equal(formatTimestamp(-12), "0:00");
  assert.equal(formatTimestamp(Number.NaN), "0:00");
  assert.equal(formatTimestamp(5), "0:05");
  assert.equal(formatTimestamp(65.9), "1:05");
  assert.equal(formatTimestamp(605), "10:05");
  assert.equal(formatTimestamp(3599), "59:59");
  assert.equal(formatTimestamp(3600), "1:00:00");
  assert.equal(formatTimestamp(3661), "1:01:01");
});

test("parseTimestampToSeconds parses mm:ss, h:mm:ss, and bracketed formats", () => {
  assert.equal(parseTimestampToSeconds("0:00"), 0);
  assert.equal(parseTimestampToSeconds("5:30"), 330);
  assert.equal(parseTimestampToSeconds("12:05"), 725);
  assert.equal(parseTimestampToSeconds("[08:45]"), 525);
  assert.equal(parseTimestampToSeconds("1:02:03"), 3723);
  assert.equal(parseTimestampToSeconds("[02:00:09]"), 7209);

  assert.equal(parseTimestampToSeconds(""), null);
  assert.equal(parseTimestampToSeconds("[]"), null);
  assert.equal(parseTimestampToSeconds("abc"), null);
  assert.equal(parseTimestampToSeconds("1:65"), null);
  assert.equal(parseTimestampToSeconds("1:02:99"), null);
  assert.equal(parseTimestampToSeconds("-1:10"), null);
});

test("mergeWatchedIntervals merges overlaps, gaps <= 2s, out-of-order ranges, and rejects large seek jumps", () => {
  // Empty + valid
  assert.deepEqual(mergeWatchedIntervals([], [0, 10]), [[0, 10]]);

  // Overlapping merge
  assert.deepEqual(mergeWatchedIntervals([[0, 10]], [8, 15]), [[0, 15]]);

  // Adjacent within maxGapSec (2s)
  assert.deepEqual(mergeWatchedIntervals([[0, 10]], [12, 20]), [[0, 20]]);

  // Gap larger than maxGapSec stays separate
  assert.deepEqual(mergeWatchedIntervals([[0, 10]], [13, 20]), [
    [0, 10],
    [13, 20],
  ]);

  // Out-of-order intervals get sorted and merged
  assert.deepEqual(
    mergeWatchedIntervals(
      [
        [25, 35],
        [0, 10],
      ],
      [11, 24]
    ),
    [[0, 35]]
  );

  // Clamps negative start and skips invalid/empty ranges
  assert.deepEqual(mergeWatchedIntervals([], [-5, 7]), [[0, 7]]);
  assert.deepEqual(mergeWatchedIntervals([[0, 10]], [-10, -2]), [[0, 10]]);
  assert.deepEqual(mergeWatchedIntervals([[0, 10]], [15, 10]), [[0, 10]]);
  assert.deepEqual(mergeWatchedIntervals([[0, 10]], [10, 10]), [[0, 10]]);

  // Rejects large jump segment > maxSegmentSpanSec (15s) without losing existing longer spans
  assert.deepEqual(mergeWatchedIntervals([[0, 120]], [150, 210]), [[0, 120]]);
  assert.deepEqual(mergeWatchedIntervals([[0, 120]], [121, 130]), [[0, 130]]);
});

test("computeWatchedSeconds sums ranges and clamps to durationSec", () => {
  assert.equal(computeWatchedSeconds([]), 0);
  assert.equal(
    computeWatchedSeconds([
      [0, 10],
      [20, 35],
    ]),
    25
  );
  // Overlapping inputs are not double-counted
  assert.equal(
    computeWatchedSeconds([
      [0, 10],
      [5, 15],
    ]),
    15
  );
  // Clamped to durationSec
  assert.equal(computeWatchedSeconds([[0, 120]], 100), 100);
  assert.equal(
    computeWatchedSeconds(
      [
        [0, 50],
        [60, 120],
      ],
      100
    ),
    90
  );
  // Without positive durationSec, returns raw sum
  assert.equal(computeWatchedSeconds([[0, 40]], 0), 40);
});

test("computeWatchPercent returns 0..100 rounded cleanly", () => {
  assert.equal(computeWatchPercent(0, 0), 0);
  assert.equal(computeWatchPercent(10, 0), 0);
  assert.equal(computeWatchPercent(0, 120), 0);
  assert.equal(computeWatchPercent(45, 90), 50);
  assert.equal(computeWatchPercent(90, 100), 90);
  assert.equal(computeWatchPercent(120, 100), 100);
});

test("pickPreferredCaptionLang avoids alphabetical Arabic track when English or Hindi exist", () => {
  assert.equal(
    pickPreferredCaptionLang({
      captionTracks: [
        { languageCode: "ar", kind: "asr" },
        { languageCode: "bn", kind: "asr" },
        { languageCode: "nl", kind: "asr" },
        { languageCode: "en", kind: "asr" },
        { languageCode: "hi", kind: "asr" },
      ],
      audioTracks: [{ captionTrackIndices: [3, 0, 1, 2, 4] }],
    }),
    "en"
  );

  // Prefers manual (non-ASR) English over auto-generated English or Hindi.
  assert.equal(
    pickPreferredCaptionLang({
      captionTracks: [
        { languageCode: "ar", kind: "asr" },
        { languageCode: "en", kind: "asr" },
        { languageCode: "en-IN" },
      ],
    }),
    "en-IN"
  );

  // Falls back to Hindi when English is not available.
  assert.equal(
    pickPreferredCaptionLang({
      captionTracks: [{ languageCode: "hi", kind: "asr" }],
      audioTracks: [{ captionTrackIndices: [0] }],
    }),
    "hi"
  );

  // Respects defaultAudioTrackIndex primary caption when preferred languages are absent.
  assert.equal(
    pickPreferredCaptionLang({
      captionTracks: [
        { languageCode: "ar", kind: "asr" },
        { languageCode: "fr", kind: "asr" },
      ],
      audioTracks: [{ captionTrackIndices: [1, 0] }],
      defaultAudioTrackIndex: 0,
    }),
    "fr"
  );

  assert.equal(pickPreferredCaptionLang({ captionTracks: [] }), null);
});
