import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";

const MAX_BACKUPS = 14;
const BACKUP_PREFIX = "study-studio-";

function formatTimestamp(date: Date): string {
  const iso = date.toISOString();
  // e.g. 20261218T171800123Z
  return iso.replace(/[-:]/g, "").replace(/\./g, "");
}

function sanitizeReason(reason: string): string {
  const cleaned = reason
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || "pre-migration";
}

function pruneOldBackups(backupDir: string, keepCount = MAX_BACKUPS): void {
  let entries: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
  try {
    entries = fs
      .readdirSync(backupDir, { withFileTypes: true })
      .filter(
        (d) =>
          d.isFile() &&
          d.name.startsWith(BACKUP_PREFIX) &&
          d.name.endsWith(".db")
      )
      .map((d) => {
        const fullPath = path.join(backupDir, d.name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(fullPath).mtimeMs;
        } catch {
          mtimeMs = 0;
        }
        return { name: d.name, fullPath, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  } catch {
    return;
  }

  for (const stale of entries.slice(keepCount)) {
    try {
      fs.unlinkSync(stale.fullPath);
    } catch {
      // Ignore individual pruning failures
    }
  }
}

export function resolveBackupDir(dbPath: string): string {
  const dbDir = path.dirname(path.resolve(dbPath));
  return path.resolve(dbDir, "..", "backups");
}

/**
 * Synchronously snapshots an existing SQLite database before additive schema
 * migrations run using SQLite's `VACUUM INTO` (WAL-safe, no external CLI).
 * Returns the backup path, or `null` when skipped (disabled, brand-new/empty DB).
 */
export function runPreMigrationBackup(
  db: Database.Database,
  dbPath: string,
  reason = "pre-migration"
): string | null {
  if (process.env.DISABLE_DB_AUTO_BACKUP === "true") {
    return null;
  }
  if (!dbPath || dbPath === ":memory:") {
    return null;
  }

  const resolvedDbPath = path.resolve(dbPath);
  if (!fs.existsSync(resolvedDbPath)) {
    return null;
  }
  try {
    const stat = fs.statSync(resolvedDbPath);
    if (stat.size === 0) {
      return null;
    }
  } catch {
    return null;
  }

  const tableCountRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    )
    .get() as { cnt: number } | undefined;
  if (!tableCountRow || Number(tableCountRow.cnt) === 0) {
    return null;
  }

  const backupDir = resolveBackupDir(resolvedDbPath);
  fs.mkdirSync(backupDir, { recursive: true });

  const fileName = `${BACKUP_PREFIX}${formatTimestamp(new Date())}-${sanitizeReason(reason)}.db`;
  const destPath = path.join(backupDir, fileName);
  const escapedDest = destPath.replace(/'/g, "''");

  db.exec(`VACUUM INTO '${escapedDest}'`);
  pruneOldBackups(backupDir, MAX_BACKUPS);

  return destPath;
}

export { runPreMigrationBackup as backupDatabaseBeforeMigration };
