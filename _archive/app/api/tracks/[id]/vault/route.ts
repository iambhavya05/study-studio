import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse, connection } from "next/server";
import { getDb, newId, nowIso, VAULT_DIR } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import type {
  TrackVaultFile,
  VaultFileCategory,
} from "@/types/study-studio-v6";

const MAX_VAULT_FILE_BYTES = 50 * 1024 * 1024; // 50 MB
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

const EXT_MIME_MAP: Record<string, string> = {
  ".pdf": "application/pdf",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".ndjson": "application/x-ndjson; charset=utf-8",
  ".ipynb": "application/x-ipynb+json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".tex": "text/plain; charset=utf-8",
  ".bib": "text/plain; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".tsx": "text/typescript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".r": "text/plain; charset=utf-8",
  ".rmd": "text/markdown; charset=utf-8",
  ".jl": "text/plain; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  ".bash": "text/plain; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".cpp": "text/plain; charset=utf-8",
  ".c": "text/plain; charset=utf-8",
  ".h": "text/plain; charset=utf-8",
  ".hpp": "text/plain; charset=utf-8",
  ".rs": "text/plain; charset=utf-8",
  ".go": "text/plain; charset=utf-8",
  ".java": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx":
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
};

const DATASET_EXTS = new Set([
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".ndjson",
  ".parquet",
  ".xlsx",
  ".xls",
  ".feather",
  ".arrow",
  ".h5",
  ".hdf5",
  ".sqlite",
  ".db",
  ".arff",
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

const MEDIA_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".bmp",
  ".tiff",
  ".mp4",
  ".webm",
  ".mov",
  ".mp3",
  ".wav",
  ".ogg",
  ".m4a",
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

function sanitizeVaultFileName(rawName: string): string {
  const unixBase = path.posix.basename((rawName || "").trim());
  const base = path.win32.basename(unixBase);
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .replace(/_+/g, "_");
  return (cleaned || "vault-file.bin").slice(0, 80);
}

function resolveMimeType(fileName: string, rawMime?: string | null): string {
  const ext = path.extname(fileName).toLowerCase();
  const cleanRaw = (rawMime || "").split(";")[0].trim().toLowerCase();
  if (EXT_MIME_MAP[ext]) return EXT_MIME_MAP[ext];
  if (cleanRaw && cleanRaw !== "application/octet-stream") {
    return cleanRaw;
  }
  return "application/octet-stream";
}

function detectVaultCategory(
  fileName: string,
  mimeType: string,
  requested?: unknown
): VaultFileCategory {
  if (isValidCategory(requested)) {
    return requested;
  }
  const ext = path.extname(fileName).toLowerCase();
  const mime = mimeType.toLowerCase();

  if (ext === ".ipynb") return "notebook";
  if (ext === ".pdf" || mime === "application/pdf") return "paper";
  if (
    DATASET_EXTS.has(ext) ||
    mime.includes("csv") ||
    mime.includes("json")
  ) {
    return "dataset";
  }
  if (CODE_EXTS.has(ext)) return "code";
  if (
    MEDIA_EXTS.has(ext) ||
    mime.startsWith("image/") ||
    mime.startsWith("audio/") ||
    mime.startsWith("video/")
  ) {
    return "media";
  }
  if (DOCUMENT_EXTS.has(ext) || mime.startsWith("text/")) return "document";
  return "other";
}

function normalizeTagsJson(rawTags: unknown): string {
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
  return "[]";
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

async function readHeadText(absPath: string, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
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

async function buildFilePreview(trackId: string, file: TrackVaultFile) {
  const absPath = resolveVaultFilePath(trackId, file.file_path);
  if (!absPath || !fs.existsSync(absPath)) {
    return null;
  }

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
        truncated: truncated || formatted.length > 12000 || (Array.isArray(parsed) && parsed.length > 25),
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

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  try {
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async () => {
      const category = req.nextUrl.searchParams.get("category");
      const approachId = req.nextUrl.searchParams.get("approachId");
      const query = (req.nextUrl.searchParams.get("q") || "").trim().toLowerCase();
      const previewId = req.nextUrl.searchParams.get("previewId");

      const clauses = ["track_id = ?"];
      const params: unknown[] = [trackId];

      if (category && isValidCategory(category)) {
        clauses.push("file_category = ?");
        params.push(category);
      }
      if (approachId === "none") {
        clauses.push("approach_id IS NULL");
      } else if (approachId && approachId.trim()) {
        clauses.push("approach_id = ?");
        params.push(approachId.trim());
      }

      let files = getDb()
        .prepare(
          `SELECT * FROM track_vault_files
           WHERE ${clauses.join(" AND ")}
           ORDER BY created_at DESC`
        )
        .all(...params) as TrackVaultFile[];

      if (query) {
        files = files.filter(
          (f) =>
            f.file_name.toLowerCase().includes(query) ||
            f.summary_notes.toLowerCase().includes(query) ||
            f.tags_json.toLowerCase().includes(query)
        );
      }

      if (previewId) {
        const target = files.find((f) => f.id === previewId);
        const preview = target ? await buildFilePreview(trackId, target) : null;
        return NextResponse.json({ files, preview });
      }

      return NextResponse.json({ files });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: trackId } = await context.params;
    return await withTrackAccess(req, trackId, async ({ effectiveUserId }) => {
      const { trackDirName, trackVaultDir } = resolveTrackVaultDir(trackId);
      const contentType = req.headers.get("content-type") || "";

      let originalName = "";
      let buffer: Buffer;
      let rawMime: string | null = null;
      let requestedCategory: unknown;
      let approachId: string | null = null;
      let summaryNotes = "";
      let tagsInput: unknown = [];

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        const fileEntry = formData.get("file");
        if (!(fileEntry instanceof File)) {
          return NextResponse.json(
            { error: "Please attach a file to upload to the vault." },
            { status: 400 }
          );
        }
        if (fileEntry.size <= 0) {
          return NextResponse.json(
            { error: "Uploaded file is empty." },
            { status: 400 }
          );
        }
        if (fileEntry.size > MAX_VAULT_FILE_BYTES) {
          return NextResponse.json(
            { error: "Vault file exceeds the 50 MB upload cap." },
            { status: 413 }
          );
        }

        buffer = Buffer.from(await fileEntry.arrayBuffer());
        if (buffer.byteLength <= 0 || buffer.byteLength > MAX_VAULT_FILE_BYTES) {
          return NextResponse.json(
            { error: "Vault file size is out of bounds (max 50 MB)." },
            { status: buffer.byteLength <= 0 ? 400 : 413 }
          );
        }

        originalName = fileEntry.name || "vault-file.bin";
        rawMime = fileEntry.type || null;
        requestedCategory = formData.get("file_category");
        const rawApproachId = String(
          formData.get("approach_id") ?? formData.get("approachId") ?? ""
        ).trim();
        approachId = rawApproachId || null;
        summaryNotes = String(formData.get("summary_notes") ?? "").trim();
        tagsInput = formData.get("tags") ?? formData.get("tags_json") ?? "[]";
      } else {
        const body = (await req.json()) as {
          file_name?: unknown;
          content?: unknown;
          mime_type?: unknown;
          file_category?: unknown;
          approach_id?: unknown;
          summary_notes?: unknown;
          tags?: unknown;
          tags_json?: unknown;
        };
        originalName =
          typeof body.file_name === "string" ? body.file_name.trim() : "";
        if (!originalName) {
          return NextResponse.json(
            { error: "file_name is required for JSON vault uploads." },
            { status: 400 }
          );
        }
        const textContent =
          typeof body.content === "string" ? body.content : "";
        if (!textContent.trim()) {
          return NextResponse.json(
            { error: "Non-empty content is required for snippet uploads." },
            { status: 400 }
          );
        }
        buffer = Buffer.from(textContent, "utf8");
        if (buffer.byteLength > MAX_VAULT_FILE_BYTES) {
          return NextResponse.json(
            { error: "Vault snippet exceeds the 50 MB upload cap." },
            { status: 413 }
          );
        }
        rawMime =
          typeof body.mime_type === "string" ? body.mime_type.trim() : null;
        requestedCategory = body.file_category;
        approachId =
          typeof body.approach_id === "string" && body.approach_id.trim()
            ? body.approach_id.trim()
            : null;
        summaryNotes =
          typeof body.summary_notes === "string"
            ? body.summary_notes.trim()
            : "";
        tagsInput = body.tags ?? body.tags_json ?? [];
      }

      const db = getDb();
      if (approachId) {
        const approachRow = db
          .prepare(
            "SELECT id FROM research_approaches WHERE id = ? AND track_id = ?"
          )
          .get(approachId, trackId) as { id: string } | undefined;
        if (!approachRow) {
          return NextResponse.json(
            { error: "Referenced research approach does not exist on this track." },
            { status: 400 }
          );
        }
      }

      const safeName = sanitizeVaultFileName(originalName);
      const mimeType = resolveMimeType(safeName, rawMime);
      const fileCategory = detectVaultCategory(
        safeName,
        mimeType,
        requestedCategory
      );
      const tagsJson = normalizeTagsJson(tagsInput);

      await fs.promises.mkdir(trackVaultDir, { recursive: true });
      const storedFileName = `${crypto.randomUUID()}-${safeName}`;
      const absPath = path.resolve(trackVaultDir, storedFileName);
      if (!absPath.startsWith(trackVaultDir + path.sep)) {
        return NextResponse.json(
          { error: "Vault path traversal blocked." },
          { status: 403 }
        );
      }

      await fs.promises.writeFile(absPath, buffer);
      const relativePath = `${trackDirName}/${storedFileName}`;
      const id = newId();
      const ts = nowIso();

      try {
        db.transaction(() => {
          db.prepare(
            `INSERT INTO track_vault_files (
               id, user_id, track_id, approach_id, file_name, file_path,
               file_category, mime_type, size_bytes, summary_notes, tags_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            id,
            effectiveUserId,
            trackId,
            approachId,
            safeName,
            relativePath,
            fileCategory,
            mimeType,
            buffer.byteLength,
            summaryNotes,
            tagsJson,
            ts
          );
          db.prepare("UPDATE goal_tracks SET updated_at = ? WHERE id = ?").run(
            ts,
            trackId
          );
        })();
      } catch (dbErr) {
        await fs.promises.unlink(absPath).catch(() => {});
        throw dbErr;
      }

      const file = db
        .prepare("SELECT * FROM track_vault_files WHERE id = ?")
        .get(id) as TrackVaultFile;
      const preview = await buildFilePreview(trackId, file);

      return NextResponse.json({ file, preview }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
