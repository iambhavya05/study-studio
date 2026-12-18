import { StorageError } from "./types";

const MAX_HEADER_BYTES = 16 * 1024;
const MAX_FIELD_BYTES = 64 * 1024;
const MAX_FIELDS = 50;

const CRLF_CRLF = Buffer.from("\r\n\r\n", "latin1");
const CRLF = Buffer.from("\r\n", "latin1");

export interface ParsedMultipartFileMeta {
  fieldName: string;
  fileName: string;
  contentType: string;
  stream: ReadableStream<Uint8Array>;
  fieldsSoFar: Record<string, string>;
}

export interface MultipartStreamResult<T> {
  fields: Record<string, string>;
  fileResult: T;
  fileFound: boolean;
}

export function extractMultipartBoundary(contentTypeHeader: string): string | null {
  if (!contentTypeHeader) return null;
  const match = contentTypeHeader.match(
    /boundary=(?:"([^"]+)"|([^;\s]+))/i
  );
  const boundary = (match?.[1] || match?.[2] || "").trim();
  if (!boundary || boundary.length > 200) return null;
  return boundary;
}

function parsePartHeaders(rawHeaderText: string): {
  fieldName: string;
  fileName: string | null;
  contentType: string;
} {
  const lines = rawHeaderText.split("\r\n");
  let contentDisposition = "";
  let contentType = "application/octet-stream";

  for (const line of lines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();
    if (key === "content-disposition") {
      contentDisposition = value;
    } else if (key === "content-type") {
      contentType = value;
    }
  }

  const nameMatch = contentDisposition.match(
    /\bname=(?:"([^"]+)"|([^;\s]+))/i
  );
  const fieldName = nameMatch?.[1] || nameMatch?.[2] || "";

  let fileName: string | null = null;
  const extFilenameMatch = contentDisposition.match(
    /\bfilename\*=UTF-8''([^;\r\n]+)/i
  );
  if (extFilenameMatch?.[1]) {
    try {
      fileName = decodeURIComponent(extFilenameMatch[1].trim());
    } catch {
      fileName = extFilenameMatch[1].trim();
    }
  } else {
    const filenameMatch = contentDisposition.match(
      /\bfilename=(?:"([^"]*)"|([^;\r\n]+))/i
    );
    if (filenameMatch) {
      fileName = (filenameMatch[1] ?? filenameMatch[2] ?? "").trim();
    }
  }

  return { fieldName, fileName, contentType };
}

/**
 * Streams a multipart/form-data request body without ever buffering the uploaded
 * file in memory (never calls req.formData() or Buffer.concat on the full file).
 * Invokes `onFilePart` immediately when the matching file part headers arrive,
 * feeding chunks with backpressure into its ReadableStream.
 */
export async function streamMultipartPdfUpload<T>(
  req: Request,
  onFilePart: (meta: ParsedMultipartFileMeta) => Promise<T>,
  opts?: { fileFieldName?: string }
): Promise<MultipartStreamResult<T | null>> {
  const contentTypeHeader = req.headers.get("content-type") || "";
  const boundary = extractMultipartBoundary(contentTypeHeader);
  if (!boundary) {
    throw new StorageError(
      "Missing or invalid multipart/form-data boundary.",
      400,
      "INVALID_MULTIPART"
    );
  }
  if (!req.body) {
    throw new StorageError(
      "Request body stream is missing.",
      400,
      "EMPTY_BODY"
    );
  }

  const targetFieldName = opts?.fileFieldName ?? "file";
  const initialBoundary = Buffer.from(`--${boundary}`, "latin1");
  const partDelimiter = Buffer.from(`\r\n--${boundary}`, "latin1");

  const reader = req.body.getReader();
  const fields: Record<string, string> = {};
  let fieldCount = 0;

  let buf: Buffer = Buffer.alloc(0);
  let eof = false;

  type ParserState = "preamble" | "headers" | "body" | "done";
  let state: ParserState = "preamble";

  let activeFileWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  let activeFilePromise: Promise<T> | null = null;
  let activeFileRejectSignal: Promise<never> | null = null;
  let fileFound = false;

  let activeTextFieldName: string | null = null;
  let activeTextChunks: Buffer[] = [];
  let activeTextBytes = 0;

  async function pullMore(): Promise<boolean> {
    if (eof) return false;
    const { done, value } = await reader.read();
    if (done) {
      eof = true;
      return false;
    }
    if (value && value.byteLength > 0) {
      const piece = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      buf = buf.byteLength === 0 ? piece : Buffer.concat([buf, piece]);
    }
    return true;
  }

  async function emitBodyBytes(chunk: Buffer): Promise<void> {
    if (chunk.byteLength === 0) return;
    if (activeFileWriter) {
      // Pass an isolated Uint8Array copy only for the small current chunk
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      const writePromise = activeFileWriter.write(copy);
      if (activeFileRejectSignal) {
        await Promise.race([writePromise, activeFileRejectSignal]);
      } else {
        await writePromise;
      }
    } else if (activeTextFieldName !== null) {
      activeTextBytes += chunk.byteLength;
      if (activeTextBytes > MAX_FIELD_BYTES) {
        throw new StorageError(
          `Form field '${activeTextFieldName}' exceeds maximum allowed size.`,
          400,
          "FIELD_TOO_LARGE"
        );
      }
      activeTextChunks.push(Buffer.from(chunk));
    }
  }

  async function finalizeCurrentPart(): Promise<void> {
    if (activeFileWriter) {
      const writer = activeFileWriter;
      activeFileWriter = null;
      await writer.close();
    } else if (activeTextFieldName !== null) {
      if (fieldCount < MAX_FIELDS) {
        fields[activeTextFieldName] = Buffer.concat(activeTextChunks).toString(
          "utf-8"
        );
        fieldCount += 1;
      }
      activeTextFieldName = null;
      activeTextChunks = [];
      activeTextBytes = 0;
    }
  }

  try {
    let finished = false;
    while (!finished) {
      if (state === "preamble") {
        const idx = buf.indexOf(initialBoundary);
        if (idx !== -1) {
          const after = idx + initialBoundary.byteLength;
          if (buf.byteLength < after + 2) {
            const gotMore = await pullMore();
            if (!gotMore && buf.byteLength < after + 2) {
              throw new StorageError(
                "Unexpected end of multipart payload.",
                400,
                "INVALID_MULTIPART"
              );
            }
            continue;
          }
          const b0 = buf[after];
          const b1 = buf[after + 1];
          if (b0 === 0x2d && b1 === 0x2d) {
            // Empty multipart (--boundary--)
            state = "done";
            finished = true;
            break;
          }
          if (b0 === 0x0d && b1 === 0x0a) {
            buf = buf.subarray(after + 2);
            state = "headers";
            continue;
          }
          // Not a valid boundary terminator; skip past initial match
          buf = buf.subarray(after);
          continue;
        }
        // Keep a small tail so a boundary split across chunks is not lost
        const keep = initialBoundary.byteLength + 2;
        if (buf.byteLength > keep) {
          buf = buf.subarray(buf.byteLength - keep);
        }
        const gotMore = await pullMore();
        if (!gotMore) {
          throw new StorageError(
            "Multipart boundary not found in request body.",
            400,
            "INVALID_MULTIPART"
          );
        }
        continue;
      }

      if (state === "headers") {
        const sepIdx = buf.indexOf(CRLF_CRLF);
        if (sepIdx !== -1) {
          const rawHeaders = buf.subarray(0, sepIdx).toString("latin1");
          buf = buf.subarray(sepIdx + CRLF_CRLF.byteLength);

          const meta = parsePartHeaders(rawHeaders);
          const isTargetFile =
            meta.fileName !== null &&
            (!fileFound && meta.fieldName === targetFieldName);

          if (isTargetFile) {
            fileFound = true;
            const ts = new TransformStream<Uint8Array, Uint8Array>();
            const writer = ts.writable.getWriter();
            activeFileWriter = writer;
            const snapshotFields = { ...fields };
            let triggerReject!: (reason: unknown) => void;
            activeFileRejectSignal = new Promise<never>((_, reject) => {
              triggerReject = reject;
            });
            activeFileRejectSignal.catch(() => {});
            activeFilePromise = Promise.resolve().then(() =>
              onFilePart({
                fieldName: meta.fieldName,
                fileName: meta.fileName || "document.pdf",
                contentType: meta.contentType,
                stream: ts.readable,
                fieldsSoFar: snapshotFields,
              })
            );
            activeFilePromise.catch((consumerErr) => {
              triggerReject(consumerErr);
              writer.abort(consumerErr).catch(() => {});
            });
          } else if (meta.fileName === null && meta.fieldName) {
            activeTextFieldName = meta.fieldName;
            activeTextChunks = [];
            activeTextBytes = 0;
          } else {
            // Skip unrelated file parts without buffering them
            activeTextFieldName = null;
          }
          state = "body";
          continue;
        }

        if (buf.byteLength > MAX_HEADER_BYTES) {
          throw new StorageError(
            "Multipart part headers exceed maximum allowed size.",
            400,
            "INVALID_MULTIPART"
          );
        }
        const gotMore = await pullMore();
        if (!gotMore) {
          throw new StorageError(
            "Unexpected end of multipart headers.",
            400,
            "INVALID_MULTIPART"
          );
        }
        continue;
      }

      if (state === "body") {
        const idx = buf.indexOf(partDelimiter);
        if (idx !== -1) {
          const after = idx + partDelimiter.byteLength;
          if (buf.byteLength < after + 2) {
            const gotMore = await pullMore();
            if (!gotMore && buf.byteLength < after + 2) {
              throw new StorageError(
                "Unexpected end of multipart part body.",
                400,
                "INVALID_MULTIPART"
              );
            }
            continue;
          }
          const b0 = buf[after];
          const b1 = buf[after + 1];
          if (b0 === 0x0d && b1 === 0x0a) {
            await emitBodyBytes(buf.subarray(0, idx));
            await finalizeCurrentPart();
            buf = buf.subarray(after + CRLF.byteLength);
            state = "headers";
            continue;
          }
          if (b0 === 0x2d && b1 === 0x2d) {
            await emitBodyBytes(buf.subarray(0, idx));
            await finalizeCurrentPart();
            state = "done";
            break;
          }
          // False match inside binary data
          await emitBodyBytes(buf.subarray(0, idx + 1));
          buf = buf.subarray(idx + 1);
          continue;
        }

        const keep = partDelimiter.byteLength + 2;
        if (buf.byteLength > keep) {
          const flushLen = buf.byteLength - keep;
          await emitBodyBytes(buf.subarray(0, flushLen));
          buf = buf.subarray(flushLen);
        }

        const gotMore = await pullMore();
        if (!gotMore) {
          throw new StorageError(
            "Unexpected EOF before closing multipart boundary.",
            400,
            "INVALID_MULTIPART"
          );
        }
      }
    }

    const fileResult = activeFilePromise ? await activeFilePromise : null;
    return {
      fields,
      fileResult,
      fileFound,
    };
  } catch (err) {
    if (activeFileWriter) {
      await activeFileWriter.abort(err).catch(() => {});
      activeFileWriter = null;
    }
    await reader.cancel(err).catch(() => {});
    if (activeFilePromise) {
      // Wait for consumer to settle; if consumer threw the root error, surface it
      try {
        await activeFilePromise;
      } catch (consumerErr) {
        throw consumerErr;
      }
    }
    throw err;
  }
}
