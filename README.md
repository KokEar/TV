# TV Sales

Internal sales-record app for a TV shop. Node 22.5+, SQLite via `@libsql/client` (local file, or hosted Turso).

    npm start            # http://localhost:3000, creates sales.db on first run
    npm test

Env: `PORT` (3000), `HOST` (0.0.0.0, so LAN devices can connect; use 127.0.0.1 to restrict), `DB_PATH`.

On first visit you are sent to `/setup` to create the admin account. Admins then add the TV catalog and staff users.
Back up by copying `sales.db` (stop the app first, or also copy the `-wal` file). Run behind HTTPS if exposed beyond the LAN.

## Deploy on Vercel
Vercel functions have no persistent disk, so the database must be hosted (Turso). The app is wired up via `api/index.js` + `vercel.json`.

    turso db create tv-sales --from-file sales.db      # optional: uploads your existing data
    turso db show tv-sales --url                        # -> TURSO_DATABASE_URL
    turso db tokens create tv-sales                     # -> TURSO_AUTH_TOKEN

Add both as Vercel Environment Variables (Production), then redeploy. Times use Asia/Phnom_Penh (UTC+7); override with `SHOP_TZ` / `SHOP_UTC_OFFSET`.
