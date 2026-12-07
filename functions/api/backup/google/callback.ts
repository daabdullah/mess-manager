import type { AuthData, Env } from '../../../_types'
import { DRIVE_SCOPE, exchangeCode, getDriveEmail, getSettings, revokeToken, runBackup, updateSettings } from '../../../_backup'

// GET /api/backup/google/callback?code=...&state=...  (Google sends the browser back here after "Allow")
export const onRequestGet: PagesFunction<Env, string, AuthData> = async ({ request, env }) => {
  const url = new URL(request.url)
  const origin = url.origin
  const back = (query: string) => Response.redirect(`${origin}/backup?${query}`, 302)
  const fail = (message: string) => back(`error=${encodeURIComponent(message)}`)

  try {
    if (url.searchParams.get('error')) return fail('Google sign-in was cancelled.')
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')

    const old = await getSettings(env.DB)
    const valid = !!state && !!old?.oauth_state && state === old.oauth_state && !!old.oauth_state_expires && old.oauth_state_expires > new Date().toISOString()
    await updateSettings(env.DB, { oauth_state: null, oauth_state_expires: null }) // one use only
    if (!code || !valid) return fail('The sign-in link expired. Please try again.')

    const tokens = await exchangeCode(env, code, `${origin}/api/backup/google/callback`)
    if (!tokens.refreshToken) return fail('Google did not give long-term access. Please try again and press Allow.')
    if (!tokens.scope.includes(DRIVE_SCOPE)) return fail('The Google Drive permission was not ticked. Please try again and allow it.')

    const email = await getDriveEmail(tokens.accessToken)

    // Switching to a DIFFERENT Google account: cancel the old account's access.
    // (Same account again: do not revoke, Google would cancel the new access with it.)
    if (old?.refresh_token && old.google_email && email && old.google_email.toLowerCase() !== email.toLowerCase()) {
      await revokeToken(old.refresh_token)
    }

    await updateSettings(env.DB, {
      refresh_token: tokens.refreshToken,
      google_email: email,
      folder_id: null, // a new account gets its own backup folder
      connected_at: new Date().toISOString(),
      last_run_at: null,
      last_ok_at: null,
      last_status: null,
      last_error: null,
      last_file: null,
      last_size: null,
    })

    // First backup right away, so there is no gap.
    const first = await runBackup(env, 'connect')
    return first.ok ? back('connected=1') : back(`connected=1&warn=${encodeURIComponent(first.error ?? 'The first backup failed.')}`)
  } catch (err) {
    console.error(err)
    return fail(err instanceof Error ? err.message : 'Could not connect Google Drive.')
  }
}
