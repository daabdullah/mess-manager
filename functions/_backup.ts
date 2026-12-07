// Backup engine. Used by the app (functions/api/backup/*) AND by the nightly Worker (backup/src/index.ts).
// Keep this file free of Pages-only types so both can import it.

export interface BackupEnv {
  DB: D1Database
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
}

export const BACKUP_APP = 'mess-manager'
export const BACKUP_FORMAT_VERSION = 1
export const KEEP_BACKUPS = 15 // newest N daily backups stay in Drive, older ones go to the trash
export const FOLDER_NAME = 'Mess Manager Backups'
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'

// Parents first. Tables that are NOT here on purpose: sessions (temporary logins) and backup_settings (Google token).
export const TABLES = [
  'members',
  'users',
  'bills',
  'bazar_entries',
  'bazar_items',
  'meals',
  'accessories',
  'bill_amounts',
  'bill_fixed_shares',
  'month_status',
] as const
export type TableName = (typeof TABLES)[number]

type Row = Record<string, unknown>

export interface BackupFile {
  app: string
  format_version: number
  created_at: string
  counts?: Record<string, number>
  tables: Record<string, Row[]>
}

// ---------- dates (Bangladesh time, UTC+6, no daylight saving) ----------

function dhakaIso(): string {
  return new Date(Date.now() + 6 * 3600 * 1000).toISOString() // e.g. 2026-12-07T23:55:00.000Z (already shifted)
}
export const dhakaDate = () => dhakaIso().slice(0, 10)
const dhakaStamp = () => dhakaIso().slice(0, 19).replace('T', '_').replace(/:/g, '-')

// ---------- export ----------

export async function buildBackup(db: D1Database): Promise<BackupFile> {
  // One batch = one consistent snapshot of every table.
  const results = await db.batch(TABLES.map((t) => db.prepare(`SELECT * FROM ${t}`)))
  const tables: Record<string, Row[]> = {}
  const counts: Record<string, number> = {}
  TABLES.forEach((t, i) => {
    tables[t] = results[i].results as Row[]
    counts[t] = tables[t].length
  })
  return { app: BACKUP_APP, format_version: BACKUP_FORMAT_VERSION, created_at: new Date().toISOString(), counts, tables }
}

// ---------- import: validation ----------

export type Validation = { ok: true; backup: BackupFile; counts: Record<string, number> } | { ok: false; error: string }

const isPlainObject = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)

export function validateBackup(input: unknown): Validation {
  if (!isPlainObject(input) || input.app !== BACKUP_APP) return { ok: false, error: 'This is not a Mess Manager backup file.' }
  if (typeof input.format_version !== 'number' || input.format_version < 1) return { ok: false, error: 'This backup file has no valid version.' }
  if (input.format_version > BACKUP_FORMAT_VERSION) {
    return { ok: false, error: 'This backup was made by a newer version of the app. Please update the app first.' }
  }
  if (!isPlainObject(input.tables)) return { ok: false, error: 'The backup file is damaged (no data found).' }

  const tables: Record<string, Row[]> = {}
  const counts: Record<string, number> = {}
  for (const name of TABLES) {
    const rows = input.tables[name] ?? [] // a table missing from an older backup = empty
    if (!Array.isArray(rows)) return { ok: false, error: `The backup file is damaged (table "${name}").` }
    for (const row of rows) {
      if (!isPlainObject(row) || typeof row.id !== 'string' || !row.id) return { ok: false, error: `The backup file is damaged (table "${name}").` }
      for (const value of Object.values(row)) {
        const t = typeof value
        if (value !== null && t !== 'string' && t !== 'number' && t !== 'boolean') {
          return { ok: false, error: `The backup file is damaged (table "${name}").` }
        }
      }
    }
    tables[name] = rows as Row[]
    counts[name] = rows.length
  }
  // Without a login nobody could sign in after the restore.
  if (tables.users.length === 0 || tables.members.length === 0) {
    return { ok: false, error: 'This backup has no members or logins, so it cannot be restored.' }
  }
  // Every link between records must point to something that exists (a broken file would fail halfway otherwise).
  const ids = (t: string) => new Set(tables[t].map((r) => r.id as string))
  const memberIds = ids('members')
  const links: [string, string, Set<string>, boolean][] = [
    ['users', 'member_id', memberIds, true],
    ['bazar_entries', 'member_id', memberIds, false],
    ['bazar_items', 'entry_id', ids('bazar_entries'), false],
    ['meals', 'member_id', memberIds, false],
    ['accessories', 'paid_by', memberIds, false],
    ['bill_amounts', 'bill_id', ids('bills'), false],
    ['bill_fixed_shares', 'bill_id', ids('bills'), false],
    ['bill_fixed_shares', 'member_id', memberIds, false],
  ]
  for (const [table, column, targets, nullable] of links) {
    for (const row of tables[table]) {
      const value = row[column]
      if ((value === null || value === undefined) && nullable) continue
      if (typeof value !== 'string' || !targets.has(value)) {
        return { ok: false, error: `The backup file is inconsistent (a record in "${table}" points to something missing). Nothing was changed.` }
      }
    }
  }

  const created_at = typeof input.created_at === 'string' ? input.created_at : ''
  return { ok: true, backup: { app: BACKUP_APP, format_version: input.format_version, created_at, tables }, counts }
}

// ---------- import: restore (all or nothing) ----------

function bindable(value: unknown): string | number | null {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value === undefined) return null
  return value as string | number | null
}

// Multi-row INSERTs (D1 allows at most 100 bound values per statement).
function insertStatements(db: D1Database, table: string, tableCols: string[], rows: Row[]): D1PreparedStatement[] {
  const groups = new Map<string, { cols: string[]; rows: Row[] }>()
  for (const row of rows) {
    // Only columns that exist in BOTH the backup row and the current table: older/newer backups still import.
    const cols = tableCols.filter((c) => Object.prototype.hasOwnProperty.call(row, c))
    if (cols.length === 0) continue
    const key = cols.join(',')
    const group = groups.get(key) ?? { cols, rows: [] }
    group.rows.push(row)
    groups.set(key, group)
  }
  const out: D1PreparedStatement[] = []
  for (const { cols, rows: groupRows } of groups.values()) {
    const perStatement = Math.max(1, Math.floor(90 / cols.length))
    const one = `(${cols.map(() => '?').join(',')})`
    for (let i = 0; i < groupRows.length; i += perStatement) {
      const chunk = groupRows.slice(i, i + perStatement)
      const sql = `INSERT INTO ${table} (${cols.join(',')}) VALUES ${chunk.map(() => one).join(',')}`
      out.push(db.prepare(sql).bind(...chunk.flatMap((r) => cols.map((c) => bindable(r[c])))))
    }
  }
  return out
}

// Replaces ALL data with the backup, in ONE transaction (db.batch). If anything fails, nothing changes.
export async function restoreBackup(db: D1Database, backup: BackupFile): Promise<void> {
  const infos = await db.batch(TABLES.map((t) => db.prepare(`PRAGMA table_info(${t})`)))
  const columns: Record<string, string[]> = {}
  TABLES.forEach((t, i) => {
    columns[t] = (infos[i].results as { name: string }[]).map((c) => c.name)
  })

  // Keep the people who are logged in right now logged in, if their login exists in the backup.
  const backupUserIds = new Set(backup.tables.users.map((u) => u.id as string))
  const { results: sessions } = await db.prepare('SELECT token, user_id, expires_at, created_at FROM sessions').all<{
    token: string
    user_id: string
    expires_at: string
    created_at: string
  }>()

  const statements: D1PreparedStatement[] = [db.prepare('PRAGMA defer_foreign_keys = true'), db.prepare('DELETE FROM sessions')]
  for (const t of [...TABLES].reverse()) statements.push(db.prepare(`DELETE FROM ${t}`))
  for (const t of TABLES) statements.push(...insertStatements(db, t, columns[t], backup.tables[t]))
  for (const s of sessions) {
    if (backupUserIds.has(s.user_id)) {
      statements.push(
        db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind(s.token, s.user_id, s.expires_at, s.created_at),
      )
    }
  }
  await db.batch(statements)
}

// ---------- settings row (one row, id = 'main') ----------

export interface BackupSettings {
  google_email: string | null
  refresh_token: string | null
  folder_id: string | null
  connected_at: string | null
  last_run_at: string | null
  last_ok_at: string | null
  last_status: string | null // 'ok' | 'error'
  last_error: string | null
  last_file: string | null
  last_size: number | null
  oauth_state: string | null
  oauth_state_expires: string | null
}

export async function getSettings(db: D1Database): Promise<BackupSettings | null> {
  return await db.prepare("SELECT * FROM backup_settings WHERE id = 'main'").first<BackupSettings>()
}

export async function updateSettings(db: D1Database, patch: Partial<BackupSettings>): Promise<void> {
  const keys = Object.keys(patch) as (keyof BackupSettings)[]
  if (keys.length === 0) return
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO backup_settings (id) VALUES ('main')"),
    db
      .prepare(`UPDATE backup_settings SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = 'main'`)
      .bind(...keys.map((k) => patch[k] ?? null)),
  ])
}

// ---------- Google OAuth ----------

export class DriveError extends Error {
  reconnect: boolean // true = the person must press "Connect Google Drive" again
  constructor(message: string, reconnect = false) {
    super(message)
    this.reconnect = reconnect
  }
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token'

function credentials(env: BackupEnv): { id: string; secret: string } {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new DriveError('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set on this Worker.')
  }
  return { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET }
}

export const isConfigured = (env: BackupEnv) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)

export function buildAuthUrl(env: BackupEnv, redirectUri: string, state: string): string {
  const { id } = credentials(env)
  const params = new URLSearchParams({
    client_id: id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: DRIVE_SCOPE,
    access_type: 'offline', // gives us a refresh token
    prompt: 'consent select_account', // always shows the account chooser, and always returns a refresh token
    state,
  })
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`
}

export async function exchangeCode(env: BackupEnv, code: string, redirectUri: string) {
  const { id, secret } = credentials(env)
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
  })
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string; error?: string; error_description?: string }
  if (!res.ok || !data.access_token) throw new DriveError(`Google refused the sign-in (${data.error_description || data.error || res.status}).`)
  return { accessToken: data.access_token, refreshToken: data.refresh_token ?? null, scope: data.scope ?? '' }
}

async function refreshAccessToken(env: BackupEnv, refreshToken: string): Promise<string> {
  const { id, secret } = credentials(env)
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
  })
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string }
  if (!res.ok || !data.access_token) {
    if (data.error === 'invalid_grant') {
      throw new DriveError('The Google connection expired or was removed. Please connect Google Drive again.', true)
    }
    throw new DriveError(`Could not sign in to Google (${data.error_description || data.error || res.status}).`)
  }
  return data.access_token
}

export async function revokeToken(token: string): Promise<void> {
  try {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    })
  } catch {
    // best effort: the person can always remove access at myaccount.google.com/permissions
  }
}

// ---------- Google Drive ----------

const DRIVE = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3'

async function drive(accessToken: string, url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${accessToken}`, ...(init.headers as Record<string, string>) } })
  return res
}

async function driveJson<T>(accessToken: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await drive(accessToken, url, init)
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
    throw new DriveError(`Google Drive error: ${body.error?.message || res.status}`)
  }
  return (await res.json()) as T
}

export async function getDriveEmail(accessToken: string): Promise<string | null> {
  try {
    const data = await driveJson<{ user?: { emailAddress?: string } }>(accessToken, `${DRIVE}/about?fields=user(emailAddress)`)
    return data.user?.emailAddress ?? null
  } catch {
    return null
  }
}

const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

async function ensureFolder(accessToken: string, settings: BackupSettings | null, db: D1Database): Promise<string> {
  if (settings?.folder_id) {
    const res = await drive(accessToken, `${DRIVE}/files/${settings.folder_id}?fields=id,trashed`)
    if (res.ok) {
      const f = (await res.json()) as { id: string; trashed?: boolean }
      if (!f.trashed) return f.id
    }
  }
  const found = await driveJson<{ files: { id: string }[] }>(
    accessToken,
    `${DRIVE}/files?` +
      new URLSearchParams({
        q: `mimeType='application/vnd.google-apps.folder' and name='${q(FOLDER_NAME)}' and trashed=false`,
        fields: 'files(id)',
        pageSize: '1',
      }),
  )
  let id = found.files[0]?.id
  if (!id) {
    const created = await driveJson<{ id: string }>(accessToken, `${DRIVE}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
    })
    id = created.id
  }
  await updateSettings(db, { folder_id: id })
  return id
}

// Creates the file, or overwrites it when a file with the same name is already in the folder (same-day re-run).
async function putFile(accessToken: string, folderId: string, name: string, content: string): Promise<void> {
  const existing = await driveJson<{ files: { id: string }[] }>(
    accessToken,
    `${DRIVE}/files?` +
      new URLSearchParams({ q: `name='${q(name)}' and '${folderId}' in parents and trashed=false`, fields: 'files(id)', pageSize: '1' }),
  )
  const existingId = existing.files[0]?.id
  const boundary = `mess_${crypto.randomUUID()}`
  const metadata = existingId ? { name } : { name, parents: [folderId] }
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--`
  const url = existingId ? `${UPLOAD}/files/${existingId}?uploadType=multipart&fields=id` : `${UPLOAD}/files?uploadType=multipart&fields=id`
  await driveJson(accessToken, url, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  })
}

const BACKUP_NAME = /^mess-backup-(\d{4}-\d{2}-\d{2})\.json$/

// Keeps the newest KEEP_BACKUPS daily files and moves the rest to the Drive trash (recoverable for 30 days).
// Only files in OUR folder whose name is exactly mess-backup-YYYY-MM-DD.json are ever touched.
async function enforceRetention(accessToken: string, folderId: string): Promise<number> {
  const list = await driveJson<{ files: { id: string; name: string }[] }>(
    accessToken,
    `${DRIVE}/files?` +
      new URLSearchParams({
        q: `'${folderId}' in parents and trashed=false and name contains 'mess-backup-'`,
        fields: 'files(id,name)',
        pageSize: '1000',
      }),
  )
  const mine = list.files.filter((f) => BACKUP_NAME.test(f.name)).sort((a, b) => b.name.localeCompare(a.name)) // newest first
  const old = mine.slice(KEEP_BACKUPS)
  for (const f of old) {
    await driveJson(accessToken, `${DRIVE}/files/${f.id}?fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    })
  }
  return old.length
}

// ---------- the backup job ----------

export type BackupTrigger = 'cron' | 'manual' | 'connect' | 'pre-restore'
export interface BackupResult {
  ok: boolean
  file?: string
  size?: number
  trashed?: number
  error?: string
  reconnect?: boolean
  notConnected?: boolean
}

export async function runBackup(env: BackupEnv, trigger: BackupTrigger): Promise<BackupResult> {
  const preRestore = trigger === 'pre-restore'
  let settings: BackupSettings | null = null
  try {
    settings = await getSettings(env.DB)
    if (!settings?.refresh_token) return { ok: false, notConnected: true, error: 'Google Drive is not connected yet.' }

    const accessToken = await refreshAccessToken(env, settings.refresh_token)
    const folderId = await ensureFolder(accessToken, settings, env.DB)

    const content = JSON.stringify(await buildBackup(env.DB))
    const file = preRestore ? `mess-pre-restore-${dhakaStamp()}.json` : `mess-backup-${dhakaDate()}.json`
    await putFile(accessToken, folderId, file, content)

    // Old files are removed only AFTER the new upload succeeded.
    const trashed = preRestore ? 0 : await enforceRetention(accessToken, folderId)

    if (!preRestore) {
      await updateSettings(env.DB, {
        last_run_at: new Date().toISOString(),
        last_ok_at: new Date().toISOString(),
        last_status: 'ok',
        last_error: null,
        last_file: file,
        last_size: content.length,
      })
    }
    return { ok: true, file, size: content.length, trashed }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Backup failed.'
    const reconnect = err instanceof DriveError && err.reconnect
    if (!preRestore && settings?.refresh_token) {
      await updateSettings(env.DB, { last_run_at: new Date().toISOString(), last_status: 'error', last_error: message }).catch(() => {})
    }
    return { ok: false, error: message, reconnect }
  }
}
