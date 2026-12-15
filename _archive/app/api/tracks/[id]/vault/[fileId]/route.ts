import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse, connection } from "next/server";
import { getDb, nowIso, VAULT_DIR } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import type {
  TrackVaultFile,
  VaultFileCategory,
} from "@/types/study-studio-v6";

const PREVIEW_READ_LIMIT_BYTES = 256 * 1024;

const VALID_CATEGORIES = new Set<VaultFileCategory>([
  "paper",
  "dataset",
  "code",
  "notebook",
  "media",
  "document",
  "other",
]);

const CODE_EXTS = new Set([
  ".py",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".r",
  ".jl",
  ".cpp",
  ".c",
  ".h",
  ".hpp",
  ".rs",
  ".go",
  ".java",
  ".sql",
  ".sh",
  ".bash",
  ".yaml",
  ".yml",
  ".toml",
  ".css",
  ".html",
  ".xml",
]);

const DOCUMENT_EXTS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".doc",
  ".docx",
  ".rtf",
  ".tex",
  ".bib",
  ".rmd",
  ".odt",
  ".ppt",
  ".pptx",
  ".log",
]);

const INLINE_SAFE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
]);

function isValidCategory(val: unknown): val is VaultFileCategory {
  return typeof val === "string" && VALID_CATEGORIES.has(val as VaultFileCategory);
}

function resolveTrackVaultDir(trackId: string): {
  vaultRoot: string;
  trackDirName: string;
  trackVaultDir: string;
} {
  const vaultRoot = path.resolve(VAULT_DIR);
  const trackDirName = path.basename(trackId);
  if (
    !trackDirName ||
    trackDirName === "." ||
    trackDirName === ".." ||
    trackDirName !== trackId ||
    /[\\/:*?"<>|]/.test(trackDirName)
  ) {
    throw new Error("Invalid track identifier for vault storage.");
  }
  const trackVaultDir = path.resolve(vaultRoot, trackDirName);
  if (!trackVaultDir.startsWith(vaultRoot + path.sep)) {
    throw new Error("Vault path traversal rejected.");
  }
  return { vaultRoot, trackDirName, trackVaultDir };
}

function resolveVaultFilePath(
  trackId: string,
  storedFilePath: string
): string | null {
  const { vaultRoot, trackDirName, trackVaultDir } =
    resolveTrackVaultDir(trackId);
  const normalizedRel = storedFilePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalizedRel || normalizedRel.includes("..")) {
    return null;
  }
  const candidate = normalizedRel.startsWith(`${trackDirName}/`)
    ? path.resolve(vaultRoot, normalizedRel)
    : path.resolve(trackVaultDir, path.basename(normalizedRel));
  if (
    !candidate.startsWith(vaultRoot + path.sep) ||
    !candidate.startsWith(trackVaultDir + path.sep)
  ) {
    return null;
  }
  return candidate;
}

function getVaultFileRow(
  trackId: string,
  fileId: string
): TrackVaultFile | null {
  const row = getDb()
    .prepare("SELECT * FROM track_vault_files WHERE id = ? AND track_id = ?")
    .get(fileId, trackId) as TrackVaultFile | undefined;
  return row ?? null;
}

function normalizeTagsJson(rawTags: unknown, fallback = "[]"): string {
  if (Array.isArray(rawTags)) {
    const cleaned = Array.from(
      new Set(
        rawTags
          .map((t) => (typeof t === "string" ? t.trim() : ""))
          .filter(Boolean)
      )
    ).slice(0, 30);
    return JSON.stringify(cleaned);
  }
  if (typeof rawTags === "string") {
    const trimmed = rawTags.trim();
    if (!trimmed) return "[]";
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const cleaned = Array.from(
          new Set(
            parsed
              .map((t) => (typeof t === "string" ? t.trim() : ""))
              .filter(Boolean)
          )
        ).slice(0, 30);
        return JSON.stringify(cleaned);
      }
    } catch {
      const split = Array.from(
        new Set(
          trimmed
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        )
      ).slice(0, 30);
      return JSON.stringify(split);
    }
  }
  return fallback;
}

function parseDelimitedPreview(
  text: string,
  delimiter: string,
  maxRows = 50
): { headers: string[]; rows: string[][]; totalRowsEstimate: number; truncated: boolean } {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = "";
    } else if (ch === "\r" && next === "\n") {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c !== "")) rows.push(currentRow);
      currentRow = [];
      currentCell = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c !== "")) rows.push(currentRow);
      currentRow = [];
      currentCell = "";
    } else {
      currentCell += ch;
    }

    if (rows.length > maxRows + 1) {
      break;
    }
  }

  if (currentCell !== "" || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some((c) => c !== "")) rows.push(currentRow);
  }

  const headers = rows[0] ?? [];
  const dataRows = rows.slice(1, maxRows + 1);
  const approxTotalLines = Math.max(0, text.split(/\r?\n/).length - 1);
  return {
    headers,
    rows: dataRows,
    totalRowsEstimate: approxTotalLines,
    truncated: rows.length > maxRows + 1,
  };
}

async function readHeadText(
  absPath: string,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  const stat = await fs.promises.stat(absPath);
  const toRead = Math.min(stat.size, maxBytes);
  const fh = await fs.promises.open(absPath, "r");
  try {
    const buf = Buffer.alloc(toRead);
    const { bytesRead } = await fh.read(buf, 0, toRead, 0);
    return {
      text: buf.subarray(0, bytesRead).toString("utf8"),
      truncated: stat.size > maxBytes,
    };
  } finally {
    await fh.close();
  }
}

async function buildFilePreview(
  trackId: string,
  file: TrackVaultFile,
  absPath: string
) {
  const ext = path.extname(file.file_name).toLowerCase();
  const downloadUrl = `/api/tracks/${encodeURIComponent(trackId)}/vault/${encodeURIComponent(file.id)}`;

  if (ext === ".csv" || ext === ".tsv") {
    const { text, truncated } = await readHeadText(
      absPath,
      PREVIEW_READ_LIMIT_BYTES
    );
    const parsed = parseDelimitedPreview(text, ext === ".tsv" ? "\t" : ",", 50);
    return {
      kind: "csv" as const,
      headers: parsed.headers,
      rows: parsed.rows,
      totalRowsEstimate: parsed.totalRowsEstimate,
      truncated: truncated || parsed.truncated,
    };
  }

  if (ext === ".json" || ext === ".jsonl" || ext === ".ndjson") {
    const { text, truncated } = await readHeadText(
      absPath,
      PREVIEW_READ_LIMIT_BYTES
    );
    try {
      if (ext === ".jsonl" || ext === ".ndjson") {
        const items = text
          .split(/\r?\n/)
          .filter((l) => l.trim())
          .slice(0, 25)
          .map((l) => JSON.parse(l));
        const keys = Array.from(
          new Set(
            items.flatMap((it) =>
              it && typeof it === "object" && !Array.isArray(it)
                ? Object.keys(it as Record<string, unknown>)
                : []
            )
          )
        );
        return {
          kind: "json" as const,
          schema: keys,
          textExcerpt: JSON.stringify(items, null, 2).slice(0, 12000),
          truncated,
        };
      }

      const parsed = JSON.parse(text);
      const schema = Array.isArray(parsed)
        ? parsed.length > 0 &&
          parsed[0] &&
          typeof parsed[0] === "object" &&
          !Array.isArray(parsed[0])
          ? Object.keys(parsed[0] as Record<string, unknown>)
          : [`array[${parsed.length}]`]
        : parsed && typeof parsed === "object"
          ? Object.keys(parsed as Record<string, unknown>)
          : [typeof parsed];

      const formatted = JSON.stringify(
        Array.isArray(parsed) ? parsed.slice(0, 25) : parsed,
        null,
        2
      );
      return {
        kind: "json" as const,
        schema: schema.slice(0, 40),
        textExcerpt: formatted.slice(0, 12000),
        truncated:
          truncated ||
          formatted.length > 12000 ||
          (Array.isArray(parsed) && parsed.length > 25),
      };
    } catch {
      return {
        kind: "code" as const,
        language: "json",
        textExcerpt: text.slice(0, 12000),
        lineCount: text.split(/\r?\n/).length,
        truncated: true,
      };
    }
  }

  if (ext === ".ipynb") {
    const { text, truncated } = await readHeadText(absPath, 512 * 1024);
    try {
      const nb = JSON.parse(text) as {
        cells?: Array<{ cell_type?: string; source?: string[] | string }>;
      };
      const cells = (nb.cells ?? []).slice(0, 30).map((cell, idx) => {
        const src = Array.isArray(cell.source)
          ? cell.source.join("")
          : String(cell.source ?? "");
        return `# Cell ${idx + 1} (${cell.cell_type || "code"})\n${src}`;
      });
      return {
        kind: "notebook" as const,
        language: "python",
        cellCount: nb.cells?.length ?? 0,
        textExcerpt: cells.join("\n\n").slice(0, 14000),
        truncated: truncated || (nb.cells?.length ?? 0) > 30,
      };
    } catch {
      return {
        kind: "code" as const,
        language: "json",
        textExcerpt: text.slice(0, 12000),
        lineCount: text.split(/\r?\n/).length,
        truncated: true,
      };
    }
  }

  if (file.mime_type.startsWith("image/")) {
    return {
      kind: "image" as const,
      url: downloadUrl,
      mimeType: file.mime_type,
      sizeBytes: file.size_bytes,
    };
  }

  if (ext === ".pdf" || file.mime_type === "application/pdf") {
    return {
      kind: "pdf" as const,
      url: downloadUrl,
      mimeType: "application/pdf",
      sizeBytes: file.size_bytes,
    };
  }

  if (
    file.file_category === "code" ||
    file.file_category === "document" ||
    file.mime_type.startsWith("text/") ||
    CODE_EXTS.has(ext) ||
    DOCUMENT_EXTS.has(ext)
  ) {
    if (ext === ".docx" || ext === ".pptx" || ext === ".xlsx") {
      return {
        kind: "binary" as const,
        url: downloadUrl,
        mimeType: file.mime_type,
        sizeBytes: file.size_bytes,
      };
    }
    const { text, truncated } = await readHeadText(absPath, 128 * 1024);
    return {
      kind: CODE_EXTS.has(ext) ? ("code" as const) : ("text" as const),
      language: ext.replace(/^\./, "") || "text",
      textExcerpt: text.slice(0, 14000),
      lineCount: text.split(/\r?\n/).length,
      truncated: truncated || text.length > 14000,
    };
  }

  return {
    kind: "binary" as const,
    url: downloadUrl,
    mimeType: file.mime_type,
    sizeBytes: file.size_bytes,
  };
}

function getSafeServeSpec(
  file: TrackVaultFile,
  forceDownload: boolean
): {
  contentType: string;
  disposition: "inline" | "attachment";
  sandboxCsp: boolean;
} {
  const ext = path.extname(file.file_name).toLowerCase();
  const baseMime = (file.mime_type || "application/octet-stream")
    .split(";")[0]
    .trim()
    .toLowerCase();

  // Never serve active HTML/XML directly inline as executable markup
  if (ext === ".html" || ext === ".htm" || ext === ".xhtml" || baseMime === "text/html") {
    return {
      contentType: forceDownload
        ? "text/html; charset=utf-8"
        : "text/plain; charset=utf-8",
      disposition: forceDownload ? "attachment" : "inline",
      sandboxCsp: true,
    };
  }

  if (ext === ".svg" || baseMime === "image/svg+xml") {
    return {
      contentType: "image/svg+xml",
      disposition: forceDownload ? "attachment" : "inline",
      sandboxCsp: true,
    };
  }

  if (ext === ".pdf" || baseMime === "application/pdf") {
    return {
      contentType: "application/pdf",
      disposition: forceDownload ? "attachment" : "inline",
      sandboxCsp: false,
    };
  }

  if (INLINE_SAFE_IMAGE_MIMES.has(baseMime)) {
    return {
      contentType: baseMime,
      disposition: forceDownload ? "attachment" : "inline",
      sandboxCsp: false,
    };
  }

  if (
    baseMime === "text/csv" ||
    baseMime === "text/tab-separated-values" ||
    baseMime === "application/json" ||
    baseMime === "application/x-ndjson" ||
    baseMime === "application/x-ipynb+json" ||
    baseMime === "text/markdown" ||
    baseMime.startsWith("text/") ||
    CODE_EXTS.has(ext)
  ) {
    const safeType =
      baseMime === "text/csv" ||
      baseMime === "application/json" ||
      baseMime === "text/markdown"
        ? `${baseMime}; charset=utf-8`
        : "text/plain; charset=utf-8";
    return {
      contentType: safeType,
      disposition: forceDownload ? "attachment" : "inline",
      sandboxCsp: false,
    };
  }

  if (baseMime.startsWith("audio/") || baseMime.startsWith("video/")) {
    return {
      contentType: baseMime,
      disposition: forceDownload ? "attachment" : "inline",
      sandboxCsp: false,
    };
  }

  return {
    contentType: file.mime_type || "application/octet-stream",
    disposition: "attachment",
    sandboxCsp: false,
  };
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string; fileId: string }> }
) {
  await connection();
  try {
    const { id: trackId, fileId } = await context.params;
    return await withTrackAccess(req, trackId, async () => {
      const row = getVaultFileRow(trackId, fileId);
      if (!row) {
        return NextResponse.json(
          { error: "Vault file not found." },
          { status: 404 }
        );
      }

      const absPath = resolveVaultFilePath(trackId, row.file_path);
      if (!absPath) {
        return NextResponse.json(
          { error: "Forbidden vault file path." },
          { status: 403 }
        );
      }

      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(absPath);
      } catch {
        return NextResponse.json(
          { error: "Vault file missing from disk." },
          { status: 404 }
        );
      }
      if (!stat.isFile()) {
        return NextResponse.json(
          { error: "Vault file not found." },
          { status: 404 }
        );
      }

      const previewParam = req.nextUrl.searchParams.get("preview");
      if (previewParam === "1" || previewParam === "true") {
        const preview = await buildFilePreview(trackId, row, absPath);
        return NextResponse.json({ file: row, preview });
      }

      const forceDownload =
        req.nextUrl.searchParams.get("download") === "1" ||
        req.nextUrl.searchParams.get("download") === "true";
      const spec = getSafeServeSpec(row, forceDownload);
      const bytes = await fs.promises.readFile(absPath);

      const safeHeaderFileName = row.file_name.replace(/["\r\n\\]/g, "_");
      const headers: Record<string, string> = {
        "Content-Type": spec.contentType,
        "Content-Disposition": `${spec.disposition}; filename="${safeHeaderFileName}"; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      };
      if (spec.sandboxCsp) {
        headers["Content-Security-Policy"] = "sandbox";
      }

      return new NextResponse(new Uint8Array(bytes), {
        status: 200,
        headers,
      });
    });
  } catch (err) {
    return errorResponse(err, 404);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string; fileId: string }> }
) {
  try {
    const { id: trackId, fileId } = await context.params;
    return await withTrackAccess(req, trackId, async () => {
      const existing = getVaultFileRow(trackId, fileId);
      if (!existing) {
        return NextResponse.json(
          { error: "Vault file not found." },
          { status: 404 }
        );
      }

      const body = (await req.json()) as {
        summary_notes?: unknown;
        tags?: unknown;
        tags_json?: unknown;
        approach_id?: unknown;
        file_category?: unknown;
      };

      const db = getDb();
      let nextApproachId = existing.approach_id;
      if (body.approach_id !== undefined) {
        if (body.approach_id === null || body.approach_id === "") {
          nextApproachId = null;
        } else if (typeof body.approach_id === "string") {
          const trimmedApproach = body.approach_id.trim();
          if (!trimmedApproach) {
            nextApproachId = null;
          } else {
            const approachRow = db
              .prepare(
                "SELECT id FROM research_approaches WHERE id = ? AND track_id = ?"
              )
              .get(trimmedApproach, trackId) as { id: string } | undefined;
            if (!approachRow) {
              return NextResponse.json(
                {
                  error:
                    "Referenced research approach does not exist on this track.",
                },
                { status: 400 }
              );
            }
            nextApproachId = trimmedApproach;
          }
        }
      }

      if (
        body.file_category !== undefined &&
        !isValidCategory(body.file_category)
      ) {
        return NextResponse.json(
          { error: "Invalid vault file_category." },
          { status: 400 }
        );
      }
      const nextCategory: VaultFileCategory = isValidCategory(
        body.file_category
      )
        ? body.file_category
        : existing.file_category;

      const nextNotes =
        typeof body.summary_notes === "string"
          ? body.summary_notes.trim()
          : existing.summary_notes;

      const nextTagsJson =
        body.tags !== undefined || body.tags_json !== undefined
          ? normalizeTagsJson(
              body.tags ?? body.tags_json,
              existing.tags_json
            )
          : existing.tags_json;

      const ts = nowIso();
      db.transaction(() => {
        db.prepare(
          `UPDATE track_vault_files
           SET approach_id = ?, file_category = ?, summary_notes = ?, tags_json = ?
           WHERE id = ? AND track_id = ?`
        ).run(
          nextApproachId,
          nextCategory,
          nextNotes,
          nextTagsJson,
          fileId,
          trackId
        );
        db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
          ts,
          trackId
        );
      })();

      const updated = getVaultFileRow(trackId, fileId);
      return NextResponse.json({ file: updated });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string; fileId: string }> }
) {
  try {
    const { id: trackId, fileId } = await context.params;
    return await withTrackAccess(req, trackId, async () => {
      const existing = getVaultFileRow(trackId, fileId);
      if (!existing) {
        return NextResponse.json(
          { error: "Vault file not found." },
          { status: 404 }
        );
      }

      const absPath = resolveVaultFilePath(trackId, existing.file_path);
      const ts = nowIso();
      const db = getDb();
      db.transaction(() => {
        db.prepare(
          "DELETE FROM track_vault_files WHERE id = ? AND track_id = ?"
        ).run(fileId, trackId);
        db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
          ts,
          trackId
        );
      })();

      if (absPath) {
        try {
          await fs.promises.unlink(absPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
            console.warn(
              `[Vault DELETE] Could not unlink ${absPath}:`,
              err
            );
          }
        }
      }

      return NextResponse.json({ ok: true, deletedId: fileId });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
