import type { AuthData, Env } from '../../_types'
import { runBackup } from '../../_backup'
import { error, json } from '../../_utils'

// POST /api/backup/run -> "Backup now": uploads a fresh backup to Google Drive right away.
export const onRequestPost: PagesFunction<Env, string, AuthData> = async ({ env }) => {
  const result = await runBackup(env, 'manual')
  if (!result.ok) return error(result.error ?? 'Backup failed.', result.notConnected ? 400 : 502)
  return json({ ok: true, file: result.file, size: result.size, trashed: result.trashed })
}
