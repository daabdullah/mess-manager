import type { AuthData, Env } from '../../../_types'
import { buildAuthUrl, isConfigured, updateSettings } from '../../../_backup'

// GET /api/backup/google/connect -> sends the browser to Google's "choose account and Allow" page.
// Used for both "Connect" and "Change account" (Google always shows the account chooser).
export const onRequestGet: PagesFunction<Env, string, AuthData> = async ({ request, env }) => {
  const origin = new URL(request.url).origin
  const back = (message: string) => Response.redirect(`${origin}/backup?error=${encodeURIComponent(message)}`, 302)

  if (!isConfigured(env)) return back('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set yet.')

  // A random one-time value that only this browser round trip knows. The callback must bring it back (stops forged callbacks).
  const state = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('')
  await updateSettings(env.DB, { oauth_state: state, oauth_state_expires: new Date(Date.now() + 10 * 60 * 1000).toISOString() })

  return Response.redirect(buildAuthUrl(env, `${origin}/api/backup/google/callback`, state), 302)
}
