# Backup feature: how to install

Copy these files over your project (same folders). Then:

## 1. Database (once)
```
npx wrangler d1 execute mess-db --remote --file=db/migration-backup.sql
```
(local testing: use `--local` instead of `--remote`)

## 2. Deploy the app as usual
Build and deploy Pages the way you already do. A new **Backup** item appears in the menu.

## 3. Deploy the nightly backup Worker (once)
```
cd backup
npm install
npx wrangler deploy
```
Open `backup/wrangler.toml` first and check that `database_id` is the SAME as your real D1 database / Pages project.
The schedule is 17:55 UTC = 11:55 PM Dhaka.

## 4. Google setup (once) - the steps I gave you earlier
On step 6 (OAuth client) the redirect URI is shown on the app's Backup page, so you can copy it from there.
Then save the Client ID and Secret in BOTH places:

- Pages project: Settings -> Variables and Secrets -> `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (then redeploy)
- Backup Worker (inside the `backup` folder):
  ```
  npx wrangler secret put GOOGLE_CLIENT_ID
  npx wrangler secret put GOOGLE_CLIENT_SECRET
  ```

## 5. Connect
App -> Backup -> **Connect Google Drive** -> choose Gmail -> Allow.
The first backup is saved immediately. To test the nightly job without waiting: Cloudflare dashboard -> Workers -> mess-backup -> Triggers -> run the cron, or press **Backup now** in the app.

## Notes
- A backup contains everything, including login password hashes. Keep the files private.
- Not included in backups: temporary login sessions and the Google connection (so the Google token never ends up in a file).
- Restore: Backup page -> choose file -> check the preview -> type RESTORE. It saves a safety copy of the current data (on your device, and in Drive as `mess-pre-restore-...json` if connected) before replacing anything. Those pre-restore files are never auto-deleted.
- Retention: the newest 15 `mess-backup-YYYY-MM-DD.json` files stay; older ones go to the Drive trash. Nothing else in Drive is touched.
