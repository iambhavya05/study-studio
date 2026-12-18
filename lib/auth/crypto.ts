import crypto from "node:crypto";

const CIPHERTEXT_PREFIX = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;

function resolveEncryptionKey(): Buffer {
  const raw = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY is required to encrypt or decrypt Google OAuth tokens."
    );
  }

  // 64-character hex string -> 32 raw bytes
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }

  // Valid base64 decoding strictly to 32 bytes
  if (/^[A-Za-z0-9+/=_-]+$/.test(raw)) {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = Buffer.from(normalized, "base64");
    if (decoded.length === KEY_BYTES) {
      return decoded;
    }
  }

  // Fallback for non-empty passphrase -> SHA-256 32-byte key
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

export function encryptSecret(plaintext: string): string {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new Error("Cannot encrypt an empty secret.");
  }
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    CIPHERTEXT_PREFIX,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

export function decryptSecret(encoded: string): string {
  if (typeof encoded !== "string" || !encoded.trim()) {
    throw new Error("Cannot decrypt an empty ciphertext.");
  }
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== CIPHERTEXT_PREFIX) {
    throw new Error("Invalid encrypted token format.");
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(ctB64, "base64");

  if (iv.length !== IV_BYTES || tag.length !== 16) {
    throw new Error("Invalid encrypted token parameters.");
  }

  const key = resolveEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}
