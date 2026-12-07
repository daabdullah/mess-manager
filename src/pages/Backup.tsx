import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import { CircleAlert, CircleCheck, Cloud, Download, ExternalLink, FileUp, RefreshCw, Unplug, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { ErrorState, Loading } from '@/components/States'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { IconTile } from '@/components/ui/icon-tile'
import { Input } from '@/components/ui/input'
import { Notice } from '@/components/ui/notice'
import { api } from '@/lib/api'
import { useConfirm } from '@/lib/confirm'

interface BackupStatus {
  configured: boolean
  has_client_id: boolean
  has_client_secret: boolean
  stale: boolean
  connected: boolean
  email: string | null
  folder_url: string | null
  connected_at: string | null
  last_run_at: string | null
  last_ok_at: string | null
  last_status: 'ok' | 'error' | null
  last_error: string | null
  last_file: string | null
  last_size: number | null
  keep: number
  redirect_uri: string
}

interface Preview {
  counts: Record<string, number>
  created_at: string
  backup: unknown
  fileName: string
}

const COUNT_LABELS: [string, string][] = [
  ['members', 'Members'],
  ['users', 'Logins'],
  ['bazar_entries', 'Bazar trips'],
  ['bazar_items', 'Bazar items'],
  ['meals', 'Meal entries'],
  ['accessories', 'Accessories'],
  ['bills', 'Bills'],
  ['bill_amounts', 'Bill amounts'],
  ['bill_fixed_shares', 'Fixed shares'],
  ['month_status', 'Month statuses'],
]

const MAX_FILE_BYTES = 25 * 1024 * 1024

function formatTime(iso: string | null): string {
  if (!iso) return '-'
  return (
    new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) +
    ' (Dhaka time)'
  )
}

function formatSize(bytes: number | null): string {
  if (bytes === null) return ''
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// Saves a copy of the CURRENT data on this device before a restore replaces it.
async function saveSafetyCopyOnDevice(): Promise<void> {
  let res: Response
  try {
    res = await fetch('/api/backup/download', { credentials: 'same-origin' })
  } catch {
    throw new Error('Could not save a safety copy of the current data, so nothing was restored.')
  }
  if (!res.ok) throw new Error('Could not save a safety copy of the current data, so nothing was restored.')
  const url = URL.createObjectURL(await res.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = `mess-before-restore-${new Date().toISOString().slice(0, 10)}.json`
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export default function Backup() {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [params, setParams] = useSearchParams()

  const status = useQuery({
    queryKey: ['backup-status'],
    queryFn: () => api.get<BackupStatus>('/api/backup/status'),
  })

  // Google sends the browser back here with ?connected=1 or ?error=...
  const handled = useRef(false)
  useEffect(() => {
    if (handled.current) return
    const error = params.get('error')
    const connected = params.get('connected')
    const warn = params.get('warn')
    if (!error && !connected) return
    handled.current = true
    if (error) toast.error(error)
    else if (warn) toast.warning(`Google Drive connected, but the first backup failed: ${warn}`)
    else toast.success('Google Drive connected. The first backup is saved.')
    void queryClient.invalidateQueries({ queryKey: ['backup-status'] })
    setParams({}, { replace: true })
  }, [params, setParams, queryClient])

  // ----- backup now / disconnect -----
  const backupNow = useMutation({
    mutationFn: () => api.post<{ file: string }>('/api/backup/run'),
    onSuccess: (r) => toast.success(`Backup saved to Google Drive (${r.file}).`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['backup-status'] }),
  })

  const disconnect = useMutation({
    mutationFn: () => api.post('/api/backup/google/disconnect'),
    onSuccess: () => toast.success('Google Drive disconnected.'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['backup-status'] }),
  })

  async function onDisconnect() {
    const ok = await confirm({
      title: 'Disconnect Google Drive?',
      description: 'Daily backups will stop until you connect again. Backup files already in Google Drive stay there.',
      confirmLabel: 'Disconnect',
      destructive: true,
    })
    if (ok) disconnect.mutate()
  }

  async function onChangeAccount() {
    const ok = await confirm({
      title: 'Change Google account?',
      description: 'You will choose another Gmail account. Backups go to the new account from now on and one is saved right away. Old backups stay in the old account.',
      confirmLabel: 'Choose account',
    })
    if (ok) window.location.assign('/api/backup/google/connect')
  }

  // ----- restore -----
  const fileInput = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [confirmText, setConfirmText] = useState('')
  const [restored, setRestored] = useState<string | null>(null)

  const checkFile = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > MAX_FILE_BYTES) throw new Error('This file is too large to be a backup.')
      let backup: unknown
      try {
        backup = JSON.parse(await file.text())
      } catch {
        throw new Error('This is not a valid backup file.')
      }
      const r = await api.post<{ counts: Record<string, number>; created_at: string }>('/api/backup/import', { mode: 'preview', backup })
      return { counts: r.counts, created_at: r.created_at, backup, fileName: file.name } satisfies Preview
    },
    onSuccess: (p) => {
      setPreview(p)
      setFileError(null)
    },
    onError: (e: Error) => {
      setPreview(null)
      setFileError(e.message)
    },
  })

  const restore = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error('Choose a backup file first.')
      await saveSafetyCopyOnDevice()
      return api.post<{ safety_copy: string | null }>('/api/backup/import', { mode: 'restore', backup: preview.backup, confirm: 'RESTORE' })
    },
    onSuccess: (r) => {
      setRestored(
        `Data restored from ${preview?.fileName}. A copy of the previous data was saved on this device${r.safety_copy ? ` and in Google Drive (${r.safety_copy})` : ''}.`,
      )
      setPreview(null)
      setConfirmText('')
      if (fileInput.current) fileInput.current.value = ''
      void queryClient.invalidateQueries()
    },
  })

  function onPickFile(file: File | undefined) {
    setRestored(null)
    setConfirmText('')
    if (!file) {
      setPreview(null)
      setFileError(null)
      return
    }
    checkFile.mutate(file)
  }

  const s = status.data

  return (
    <div className="space-y-5">
      {/* ---------- Google Drive ---------- */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-3">
            <IconTile icon={Cloud} tone="blue" size="sm" />
            Daily backup to Google Drive
            {s?.connected && <Badge tone="success">Connected</Badge>}
          </CardTitle>
          <CardDescription>Every night at 11:55 PM (Dhaka time) the app saves all data to your Google Drive and keeps the last {s?.keep ?? 15} backups.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {status.isPending && <Loading />}
          {status.isError && !s && <ErrorState error={status.error} onRetry={() => void status.refetch()} />}

          {s && !s.connected && (
            <>
              <div className="space-y-2">
                <p className="type-sub flex items-center gap-2">
                  {s.has_client_id ? <CircleCheck className="size-4 text-success" aria-hidden /> : <CircleAlert className="size-4 text-danger" aria-hidden />}
                  GOOGLE_CLIENT_ID {s.has_client_id ? 'is set' : 'is missing'}
                </p>
                <p className="type-sub flex items-center gap-2">
                  {s.has_client_secret ? <CircleCheck className="size-4 text-success" aria-hidden /> : <CircleAlert className="size-4 text-danger" aria-hidden />}
                  GOOGLE_CLIENT_SECRET {s.has_client_secret ? 'is set' : 'is missing'}
                </p>
              </div>
              <Field label="Redirect URI for your Google OAuth client" htmlFor="redirect-uri" hint="Paste this into Google Cloud, under Authorized redirect URIs.">
                <Input id="redirect-uri" readOnly value={s.redirect_uri} onFocus={(e) => e.currentTarget.select()} />
              </Field>
              {!s.configured && <Notice tone="warning">Finish the one-time Google setup first, then come back and press Connect.</Notice>}
              <Button size="lg" className="w-full sm:w-auto" disabled={!s.configured} onClick={() => window.location.assign('/api/backup/google/connect')}>
                <Cloud /> Connect Google Drive
              </Button>
            </>
          )}

          {s?.connected && (
            <>
              <dl className="type-sub grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
                <dt className="text-muted-foreground">Google account</dt>
                <dd className="font-medium">{s.email ?? 'Connected'}</dd>
                <dt className="text-muted-foreground">Last backup</dt>
                <dd className="font-medium">
                  {s.last_ok_at ? `${formatTime(s.last_ok_at)} · ${s.last_file ?? ''} ${s.last_size ? `· ${formatSize(s.last_size)}` : ''}` : 'No backup yet'}
                </dd>
                {s.folder_url && (
                  <>
                    <dt className="text-muted-foreground">Folder</dt>
                    <dd>
                      <a href={s.folder_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                        Mess Manager Backups <ExternalLink className="size-3.5" aria-hidden />
                      </a>
                    </dd>
                  </>
                )}
              </dl>

              {s.last_status === 'error' && (
                <Notice tone="error">
                  The last backup failed ({formatTime(s.last_run_at)}): {s.last_error}
                </Notice>
              )}
              {s.stale && s.last_status !== 'error' && (
                <Notice tone="warning">
                  No backup has been saved for more than a day. Check that the nightly Worker "mess-backup" is deployed, or press Backup now.
                </Notice>
              )}

              <div className="flex flex-wrap gap-2">
                <Button disabled={backupNow.isPending} onClick={() => backupNow.mutate()}>
                  <RefreshCw className={backupNow.isPending ? 'animate-spin' : undefined} /> {backupNow.isPending ? 'Backing up…' : 'Backup now'}
                </Button>
                <Button variant="outline" onClick={() => void onChangeAccount()}>
                  Change account
                </Button>
                <Button variant="ghost-destructive" disabled={disconnect.isPending} onClick={() => void onDisconnect()}>
                  <Unplug /> Disconnect
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* ---------- Download ---------- */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-3">
            <IconTile icon={Download} tone="teal" size="sm" />
            Download backup now
          </CardTitle>
          <CardDescription>Saves all current data on this device as a .json file. You can restore from it below.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="secondary">
            <a href="/api/backup/download" download>
              <Download /> Download backup
            </a>
          </Button>
        </CardContent>
      </Card>

      {/* ---------- Restore ---------- */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-3">
            <IconTile icon={Upload} tone="orange" size="sm" />
            Restore from a backup file
          </CardTitle>
          <CardDescription>Choose a .json backup (downloaded from this page or from Google Drive).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Notice tone="warning">
            Restoring replaces ALL current data (members, meals, bazar, bills, logins) with the data in the file. A copy of the current data is saved on this device first.
          </Notice>

          <Field label="Backup file" htmlFor="backup-file">
            <Input
              id="backup-file"
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              className="h-auto py-2.5"
              disabled={checkFile.isPending || restore.isPending}
              onChange={(e) => onPickFile(e.target.files?.[0])}
            />
          </Field>

          {checkFile.isPending && <p className="type-sub text-muted-foreground">Checking the file…</p>}
          {fileError && <Notice tone="error">{fileError}</Notice>}
          {restored && <Notice tone="success">{restored}</Notice>}

          {preview && (
            <div className="space-y-4">
              <div className="rounded-2xl bg-fill p-4">
                <p className="type-body flex items-center gap-2 font-semibold">
                  <FileUp className="size-4" aria-hidden /> {preview.fileName}
                </p>
                <p className="type-sub text-muted-foreground">Backup made: {formatTime(preview.created_at || null)}</p>
                <ul className="type-sub mt-3 grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
                  {COUNT_LABELS.map(([key, label]) => (
                    <li key={key} className="flex justify-between gap-2">
                      <span className="text-muted-foreground">{label}</span>
                      <span className="font-medium tabular-nums">{preview.counts[key] ?? 0}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <Field label="Type RESTORE to confirm" htmlFor="restore-confirm">
                <Input id="restore-confirm" autoComplete="off" autoCapitalize="characters" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="RESTORE" />
              </Field>
              <Button variant="destructive" size="lg" className="w-full sm:w-auto" disabled={confirmText !== 'RESTORE' || restore.isPending} onClick={() => restore.mutate()}>
                <Upload /> {restore.isPending ? 'Restoring…' : 'Restore data'}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
