#!/usr/bin/env sh
set -eu

DB_PATH="${1:-${DB_PATH:-data/study-studio.db}}"
BACKUP_DIR="${2:-${BACKUP_DIR:-backups}}"
KEEP_COUNT="${KEEP_COUNT:-14}"

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "Error: sqlite3 CLI is required for backup-sqlite.sh" >&2
  exit 1
fi

if [ ! -f "$DB_PATH" ]; then
  echo "Error: database file not found: $DB_PATH" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_DIR/study-studio-${STAMP}.db"
ESCAPED_DEST="$(printf "%s" "$DEST" | sed "s/'/''/g")"

sqlite3 "$DB_PATH" ".backup '$ESCAPED_DEST'"

if [ ! -s "$DEST" ]; then
  echo "Error: backup file was not created or is empty: $DEST" >&2
  exit 1
fi

# Retain only the newest KEEP_COUNT .db backup files matching study-studio-*.db
count=0
for file in $(ls -1t "$BACKUP_DIR"/study-studio-*.db 2>/dev/null || true); do
  count=$((count + 1))
  if [ "$count" -gt "$KEEP_COUNT" ]; then
    rm -f -- "$file"
  fi
done

echo "Backup written: $DEST (keeping newest $KEEP_COUNT)"
