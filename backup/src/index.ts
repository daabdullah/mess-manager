import { runBackup, type BackupEnv } from '../../functions/_backup'

// The nightly backup. Cloudflare Pages cannot run scheduled jobs, so this small Worker does it
// (the same way /hub is a separate Worker). It shares the D1 database with the app.
async function nightly(env: BackupEnv): Promise<void> {
  let result = await runBackup(env, 'cron')
  if (result.notConnected) return // Google Drive not connected yet: nothing to do

  // One quick retry after a minute for a temporary Google/network problem (not when the person must reconnect).
  if (!result.ok && !result.reconnect) {
    await new Promise((resolve) => setTimeout(resolve, 60_000))
    result = await runBackup(env, 'cron')
  }
  if (!result.ok) console.error('Nightly backup failed:', result.error)
  else console.log(`Nightly backup done: ${result.file} (${result.size} bytes), ${result.trashed ?? 0} old file(s) moved to trash`)
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(nightly(env))
  },
  async fetch() {
    return new Response('mess-backup: runs once a day on a schedule.', { status: 200 })
  },
} satisfies ExportedHandler<BackupEnv>
