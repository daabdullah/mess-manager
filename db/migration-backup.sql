-- Run ONCE on your existing database (new databases get this table from db/schema.sql).
-- Local:   npx wrangler d1 execute mess-db --local  --file=db/migration-backup.sql
-- Remote:  npx wrangler d1 execute mess-db --remote --file=db/migration-backup.sql

-- backup_settings: one row (id = 'main') holding the Google Drive connection and the status of the last backup.
-- It is NOT part of the backup files (the Google token must never end up in a downloadable file).
CREATE TABLE IF NOT EXISTS backup_settings (
  id TEXT PRIMARY KEY,
  google_email TEXT,
  refresh_token TEXT,
  folder_id TEXT,
  connected_at TEXT,
  last_run_at TEXT,
  last_ok_at TEXT,
  last_status TEXT,
  last_error TEXT,
  last_file TEXT,
  last_size INTEGER,
  oauth_state TEXT,
  oauth_state_expires TEXT
);
