import type { AuthData, Env } from '../../_types'
import { buildBackup, dhakaDate } from '../../_backup'

// GET /api/backup/download -> the current data as a .json file (same format as the Drive backups).
export const onRequestGet: PagesFunction<Env, string, AuthData> = async ({ env }) => {
  const backup = await buildBackup(env.DB)
  return new Response(JSON.stringify(backup), {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="mess-backup-${dhakaDate()}.json"`,
      'Cache-Control': 'no-store',
    },
  })
}
