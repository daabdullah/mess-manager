import type { AuthData, Env } from '../../../_types'
import { getSettings, revokeToken, updateSettings } from '../../../_backup'
import { json } from '../../../_utils'

// POST /api/backup/google/disconnect -> forgets the Google account and cancels the app's access to it.
// Backup files already in that Drive stay there.
export const onRequestPost: PagesFunction<Env, string, AuthData> = async ({ env }) => {
  const s = await getSettings(env.DB)
  if (s?.refresh_token) await revokeToken(s.refresh_token)
  await updateSettings(env.DB, {
    refresh_token: null,
    google_email: null,
    folder_id: null,
    connected_at: null,
    last_run_at: null,
    last_ok_at: null,
    last_status: null,
    last_error: null,
    last_file: null,
    last_size: null,
  })
  return json({ ok: true })
}
