import type { AuthData, Env } from '../../_types'
import { restoreBackup, runBackup, validateBackup } from '../../_backup'
import { notify } from '../../_notify'
import { error, json, readJson } from '../../_utils'

const TOPICS = ['members', 'users', 'bazar', 'meals', 'accessories', 'bills', 'month_status']

// POST /api/backup/import  { mode: 'preview' | 'restore', backup: <the parsed .json file>, confirm?: 'RESTORE' }
//   preview -> checks the file and returns what is inside (nothing is changed)
//   restore -> replaces ALL data with the file, in one transaction (all or nothing)
export const onRequestPost: PagesFunction<Env, string, AuthData> = async ({ request, env, waitUntil }) => {
  const body = await readJson<{ mode?: unknown; backup?: unknown; confirm?: unknown }>(request)
  if (!body) return error('Please choose a backup file.')

  const checked = validateBackup(body.backup)
  if (!checked.ok) return error(checked.error)

  if (body.mode === 'preview') {
    return json({ ok: true, counts: checked.counts, created_at: checked.backup.created_at })
  }
  if (body.mode !== 'restore') return error('Unknown action.')
  if (body.confirm !== 'RESTORE') return error('Type RESTORE to confirm.')

  // Safety copy of the CURRENT data in Google Drive (the page also saves one on this device first).
  // If Drive is not connected or fails, the restore still goes ahead.
  const safety = await runBackup(env, 'pre-restore')

  try {
    await restoreBackup(env.DB, checked.backup)
  } catch (err) {
    console.error(err)
    return error('The backup could not be restored, so nothing was changed. The file may be damaged or inconsistent.', 400)
  }

  for (const topic of TOPICS) waitUntil(notify(env, topic))
  return json({ ok: true, counts: checked.counts, safety_copy: safety.ok ? safety.file : null })
}
