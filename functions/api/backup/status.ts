import type { AuthData, Env } from '../../_types'
import { KEEP_BACKUPS, getSettings, isConfigured } from '../../_backup'
import { error, json } from '../../_utils'

// GET /api/backup/status -> everything the Backup page shows. Never returns the Google token.
export const onRequestGet: PagesFunction<Env, string, AuthData> = async ({ request, env }) => {
  let s
  try {
    s = await getSettings(env.DB)
  } catch (err) {
    if (err instanceof Error && /no such table/i.test(err.message)) {
      return error('The backup table is missing. Run db/migration-backup.sql on your database first.', 500)
    }
    throw err
  }
  return json({
    configured: isConfigured(env),
    has_client_id: !!env.GOOGLE_CLIENT_ID,
    has_client_secret: !!env.GOOGLE_CLIENT_SECRET,
    // connected, but no successful backup for 36 hours: the nightly Worker is probably not deployed or is failing
    stale: !!s?.refresh_token && !!s.last_ok_at && Date.now() - Date.parse(s.last_ok_at) > 36 * 3600 * 1000,
    connected: !!s?.refresh_token,
    email: s?.google_email ?? null,
    folder_url: s?.folder_id ? `https://drive.google.com/drive/folders/${s.folder_id}` : null,
    connected_at: s?.connected_at ?? null,
    last_run_at: s?.last_run_at ?? null,
    last_ok_at: s?.last_ok_at ?? null,
    last_status: s?.last_status ?? null,
    last_error: s?.last_error ?? null,
    last_file: s?.last_file ?? null,
    last_size: s?.last_size ?? null,
    keep: KEEP_BACKUPS,
    redirect_uri: `${new URL(request.url).origin}/api/backup/google/callback`, // goes into the Google OAuth client
  })
}
