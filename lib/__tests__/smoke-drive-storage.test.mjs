import assert from "node:assert/strict";
import crypto from "node:crypto";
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
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "phase7-smoke-2-drive-"));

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

process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
process.env.AUTH_GOOGLE_ID = "test-google-client-id";
process.env.AUTH_GOOGLE_SECRET = "test-google-client-secret";
process.env.STORAGE_DRIVER = "google_drive";
process.env.ALLOW_LOCAL_GUEST = "false";
process.env.DISABLE_DB_AUTO_BACKUP = "true";

process.chdir(TEMP_DIR);

const { getDb } = await import("../db.ts");
const {
  upsertGoogleUser,
  createGuestTestingSession,
  createUserSession,
  SESSION_COOKIE_NAME,
} = await import("../auth/session.ts");
const { saveGoogleRefreshToken } = await import("../auth/google-tokens.ts");
const {
  DriveFileUnavailableError,
  StorageError,
  deleteStoredPdfAssetQuietly,
  getStorageEgressDaily,
  getStoredPdfFileById,
  getUserDriveFolders,
  materializePdfToTempFile,
  streamStoredPdfFile,
  uploadPdfStream,
} = await import("../storage/index.ts");
const { GET: getDriveFileRoute } = await import(
  "../../app/api/storage/drive-file/[id]/route.ts"
);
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

function createFakeDriveFetch() {
  let idSeq = 1;
  const folders = new Map(); // id -> { name, parents }
  const files = new Map(); // id -> { name, mimeType, parents, bytes }
  const sessions = new Map(); // uploadUrl -> { name, parentId, chunks }
  const listCalls = [];
  const uploadedChunkSizes = [];

  const fetchFn = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init.method || "GET").toUpperCase();

    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(
        JSON.stringify({ access_token: "fake-access-token", expires_in: 3600 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Track if code ever attempts to search folders by name
    if (url.startsWith("https://www.googleapis.com/drive/v3/files") && method === "GET" && !url.includes("alt=media")) {
      listCalls.push(url);
      return new Response(JSON.stringify({ files: [] }), { status: 200 });
    }

    // Create folder
    if (url.startsWith("https://www.googleapis.com/drive/v3/files?fields=")) {
      const meta = JSON.parse(String(init.body || "{}"));
      const parentId = meta.parents?.[0];
      if (parentId && !folders.has(parentId)) {
        return new Response(
          JSON.stringify({ error: { message: "Parent folder not found" } }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        );
      }
      const id = `folder-${idSeq++}`;
      folders.set(id, { name: meta.name, parents: meta.parents ?? [] });
      return new Response(JSON.stringify({ id, name: meta.name, mimeType: meta.mimeType }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Initiate resumable upload
    if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable")) {
      const meta = JSON.parse(String(init.body || "{}"));
      const parentId = meta.parents?.[0];
      if (!parentId || !folders.has(parentId)) {
        return new Response(
          JSON.stringify({ error: { message: "Uploads folder deleted" } }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        );
      }
      const sessionUrl = `https://www.googleapis.com/upload/session/${idSeq++}`;
      sessions.set(sessionUrl, { name: meta.name, parentId, chunks: [], bytes: 0 });
      return new Response(null, {
        status: 200,
        headers: { Location: sessionUrl },
      });
    }

    // Resumable chunk PUT
    if (url.startsWith("https://www.googleapis.com/upload/session/") && method === "PUT") {
      const session = sessions.get(url);
      assert.ok(session, "Upload session must exist");
      const contentRange = new Headers(init.headers).get("content-range") || "";
      const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(contentRange);
      assert.ok(match, `Invalid Content-Range: ${contentRange}`);
      const end = Number(match[2]);
      const total = match[3];
      const chunk = Buffer.from(init.body);
      uploadedChunkSizes.push(chunk.byteLength);
      session.chunks.push(chunk);
      session.bytes += chunk.byteLength;

      if (total === "*") {
        return new Response(null, {
          status: 308,
          headers: { Range: `bytes=0-${end}` },
        });
      }

      const full = Buffer.concat(session.chunks);
      const fileId = `drive-file-${idSeq++}`;
      // Return authoritative Drive size/mimeType intentionally distinct from any client header
      files.set(fileId, {
        name: session.name,
        mimeType: "application/pdf",
        parents: [session.parentId],
        bytes: full,
      });
      sessions.delete(url);
      return new Response(
        JSON.stringify({
          id: fileId,
          name: session.name,
          mimeType: "application/pdf",
          size: String(full.byteLength),
          parents: [session.parentId],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Media GET with optional Range
    const mediaMatch = /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^?]+)\?alt=media$/.exec(url);
    if (mediaMatch && method === "GET") {
      const fileId = decodeURIComponent(mediaMatch[1]);
      const file = files.get(fileId);
      if (!file) {
        return new Response(
          JSON.stringify({ error: { message: "File not found" } }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        );
      }
      const rangeHeader = new Headers(init.headers).get("range");
      if (rangeHeader) {
        const rm = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
        assert.ok(rm, `Unsupported Range header: ${rangeHeader}`);
        const start = Number(rm[1]);
        const end = rm[2] ? Math.min(Number(rm[2]), file.bytes.byteLength - 1) : file.bytes.byteLength - 1;
        const slice = file.bytes.subarray(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            "Content-Type": file.mimeType,
            "Content-Length": String(slice.byteLength),
            "Content-Range": `bytes ${start}-${end}/${file.bytes.byteLength}`,
          },
        });
      }
      return new Response(file.bytes, {
        status: 200,
        headers: {
          "Content-Type": file.mimeType,
          "Content-Length": String(file.bytes.byteLength),
        },
      });
    }

    // File DELETE
    const deleteMatch = /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^?]+)$/.exec(url);
    if (deleteMatch && method === "DELETE") {
      const fileId = decodeURIComponent(deleteMatch[1]);
      const existed = files.delete(fileId);
      return new Response(null, { status: existed ? 204 : 404 });
    }

    throw new Error(`Unexpected fetch in fake Drive: ${method} ${url}`);
  };

  return { fetchFn, folders, files, listCalls, uploadedChunkSizes };
}

function makePdfStreamOfSize(totalBytes, pieceSize = 512 * 1024) {
  const header = Buffer.from("%PDF-1.7\n%phase7-25mb-smoke\n", "latin1");
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(pieceSize, totalBytes - sent);
      const buf = Buffer.alloc(size, 0x41);
      if (sent === 0) {
        header.copy(buf, 0, 0, Math.min(header.byteLength, size));
      }
      sent += size;
      controller.enqueue(new Uint8Array(buf));
    },
  });
}

test("Smoke 2: 25 MB Drive resumable upload, folder 404 recreate, Range streaming, 403 ownership, egress log, temp cleanup", async () => {
  const alice = await upsertGoogleUser({
    googleSub: "sub-alice-72",
    email: "alice-drive@example.com",
    displayName: "Alice Drive",
  });
  const bob = await upsertGoogleUser({
    googleSub: "sub-bob-72",
    email: "bob-drive@example.com",
    displayName: "Bob Drive",
  });
  await saveGoogleRefreshToken({
    userId: alice.id,
    googleSub: "sub-alice-72",
    email: "alice-drive@example.com",
    refreshToken: "1//alice-refresh",
    scopes: "openid email profile https://www.googleapis.com/auth/drive.file",
  });
  const bobCookie = `${SESSION_COOKIE_NAME}=${(await createUserSession(bob.id)).rawToken}`;

  const drive = createFakeDriveFetch();
  const TWENTY_FIVE_MB = 25 * 1024 * 1024;

  // 1. Upload 25 MB PDF in bounded chunks (1 MiB each -> 25 chunks)
  const uploaded = await uploadPdfStream({
    userId: alice.id,
    fileName: "mock-25mb-paper.pdf",
    contentType: "application/octet-stream",
    declaredSizeBytes: 123, // intentionally bogus client size
    stream: makePdfStreamOfSize(TWENTY_FIVE_MB),
    fetchFn: drive.fetchFn,
  });

  assert.equal(drive.listCalls.length, 0, "Must NEVER look up folders by name");
  assert.equal(uploaded.record.driver, "google_drive");
  assert.equal(uploaded.record.size_bytes, TWENTY_FIVE_MB, "Must store Drive's returned size");
  assert.equal(uploaded.record.mime_type, "application/pdf", "Must store Drive's returned mimeType");
  assert.equal(drive.uploadedChunkSizes.length, 25);
  assert.ok(drive.uploadedChunkSizes.every((s) => s <= 1024 * 1024));

  const firstFolders = await getUserDriveFolders(alice.id);
  assert.ok(firstFolders);
  assert.equal(uploaded.record.drive_parent_id, firstFolders.uploads_folder_id);

  // 2. Delete both Drive folders -> next upload recreates and updates user_drive_folders
  drive.folders.clear();
  const smallSize = 300 * 1024;
  const second = await uploadPdfStream({
    userId: alice.id,
    fileName: "recreate-test.pdf",
    contentType: "application/pdf",
    stream: makePdfStreamOfSize(smallSize, 128 * 1024),
    fetchFn: drive.fetchFn,
  });
  const nextFolders = await getUserDriveFolders(alice.id);
  assert.ok(nextFolders);
  assert.notEqual(nextFolders.root_folder_id, firstFolders.root_folder_id);
  assert.notEqual(nextFolders.uploads_folder_id, firstFolders.uploads_folder_id);
  assert.equal(second.record.drive_parent_id, nextFolders.uploads_folder_id);
  assert.equal(drive.listCalls.length, 0);

  // 3. Account B gets HTTP 403 on Account A's file (both store & route handler)
  await assert.rejects(
    () =>
      streamStoredPdfFile({
        id: uploaded.record.id,
        requesterUserId: bob.id,
        fetchFn: drive.fetchFn,
      }),
    (err) => err instanceof StorageError && err.status === 403
  );
  const bobRouteRes = await getDriveFileRoute(
    new NextRequest(`http://localhost:3000/api/storage/drive-file/${uploaded.record.id}`, {
      headers: { cookie: bobCookie },
    }),
    { params: Promise.resolve({ id: uploaded.record.id }) }
  );
  assert.equal(bobRouteRes.status, 403);

  // 4. Range read streams 206 Partial Content and logs egress bytes per user
  const ranged = await streamStoredPdfFile({
    id: uploaded.record.id,
    requesterUserId: alice.id,
    rangeHeader: "bytes=0-15",
    fetchFn: drive.fetchFn,
  });
  assert.equal(ranged.response.status, 206);
  assert.equal(
    ranged.response.headers["Content-Range"],
    `bytes 0-15/${TWENTY_FIVE_MB}`
  );
  const reader = ranged.response.stream.getReader();
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  const served = Buffer.concat(chunks).toString("latin1");
  assert.ok(served.startsWith("%PDF-1.7"));
  assert.equal(served.length, 16);
  assert.equal((await getStorageEgressDaily(alice.id)).bytesServed, 16);

  // 5. Phase 6.10 temp-file materialization cleans up in finally
  const materialized = await materializePdfToTempFile(second.record, {
    fetchFn: drive.fetchFn,
  });
  assert.equal(materialized.isTempFile, true);
  assert.ok(fs.existsSync(materialized.filePath));
  assert.equal(fs.statSync(materialized.filePath).size, smallSize);
  await materialized.cleanup();
  assert.equal(fs.existsSync(materialized.filePath), false);

  // 6. Deleted file in Drive (404) marks stored_pdf_files unavailable without crashing
  drive.files.delete(second.record.drive_file_id);
  await assert.rejects(
    () =>
      streamStoredPdfFile({
        id: second.record.id,
        requesterUserId: alice.id,
        fetchFn: drive.fetchFn,
      }),
    (err) => err instanceof DriveFileUnavailableError && err.status === 404
  );
  assert.equal((await getStoredPdfFileById(second.record.id))?.status, "unavailable");

  // 7. Temporary Guest uploads delegate to the owner's Drive `guest-temp` folder while staying isolated
  getDb().prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(alice.id);
  const guestSessionA = await createGuestTestingSession();
  const guestSessionB = await createGuestTestingSession();
  const guestPdfBytes = 2048;
  const guestUpload = await uploadPdfStream({
    userId: guestSessionA.user.id,
    fileName: "guest-preview.pdf",
    stream: makePdfStreamOfSize(guestPdfBytes, 2048),
    fetchFn: drive.fetchFn,
  });

  const ownerFoldersAfterGuest = await getUserDriveFolders(alice.id);
  assert.ok(ownerFoldersAfterGuest?.guest_temp_folder_id);
  assert.equal(guestUpload.record.user_id, guestSessionA.user.id);
  assert.equal(guestUpload.record.drive_owner_user_id, alice.id);
  assert.equal(
    guestUpload.record.drive_parent_id,
    ownerFoldersAfterGuest.guest_temp_folder_id
  );

  // Guest B cannot read Guest A's file (403)
  await assert.rejects(
    () =>
      streamStoredPdfFile({
        id: guestUpload.record.id,
        requesterUserId: guestSessionB.user.id,
        fetchFn: drive.fetchFn,
      }),
    (err) => err instanceof StorageError && err.status === 403
  );

  // Guest A can stream their own delegated file via the owner's Drive token
  const guestRead = await streamStoredPdfFile({
    id: guestUpload.record.id,
    requesterUserId: guestSessionA.user.id,
    rangeHeader: "bytes=0-15",
    fetchFn: drive.fetchFn,
  });
  assert.equal(guestRead.response.status, 206);
  const gReader = guestRead.response.stream.getReader();
  const gChunks = [];
  while (true) {
    const { done, value } = await gReader.read();
    if (done) break;
    gChunks.push(Buffer.from(value));
  }
  assert.ok(Buffer.concat(gChunks).toString("latin1").startsWith("%PDF-1.7"));

  // Cleanup removes the physical temp file from the owner's Drive
  assert.equal(drive.files.has(guestUpload.record.drive_file_id), true);
  await deleteStoredPdfAssetQuietly(guestUpload.record, { fetchFn: drive.fetchFn });
  assert.equal(drive.files.has(guestUpload.record.drive_file_id), false);
});
