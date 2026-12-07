export interface Env {
  DB: D1Database
  HUB: DurableObjectNamespace
  // Google Drive backup (secrets, see the backup setup steps). Optional so the app still runs without them.
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
}

// The logged-in user, put on `data` by functions/api/_middleware.ts
export interface AuthUser {
  id: string
  email: string
  member_id: string | null // the member this login belongs to, if any
}
export type AuthData = { user: AuthUser }
