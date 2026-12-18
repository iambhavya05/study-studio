export const MAX_INTAKE_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
export const DIRECT_INTAKE_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB (safely under ~4.5 MB serverless body cap)
export const CHUNK_INTAKE_UPLOAD_BYTES = 1536 * 1024; // 1.5 MB binary slices
export const MAX_INTAKE_CHUNKS =
  Math.ceil(MAX_INTAKE_FILE_BYTES / CHUNK_INTAKE_UPLOAD_BYTES) + 2;

export function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return `${mb.toFixed(1)} MB`;
  if (mb >= 1) return `${mb.toFixed(2).replace(/\.00$/, "")} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function buildFileTooLargeMessage(
  fileName: string,
  fileSizeBytes?: number | null
): string {
  const maxLabel = `${Math.round(MAX_INTAKE_FILE_BYTES / (1024 * 1024))} MB`;
  if (typeof fileSizeBytes === "number" && fileSizeBytes > 0) {
    return `File "${fileName}" (${formatBytesMb(
      fileSizeBytes
    )}) exceeds the ${maxLabel} maximum upload limit. Please compress the PDF or split it into smaller parts.`;
  }
  return `File "${fileName}" was rejected because the upload exceeded the server payload limit (maximum ${maxLabel}). Please compress or split the file and retry.`;
}
