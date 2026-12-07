# TV Sales

Internal sales-record app for a TV shop. Node 22.5+, no dependencies (uses built-in `node:sqlite`).

    npm start            # http://localhost:3000, creates sales.db on first run
    npm test

Env: `PORT` (3000), `HOST` (0.0.0.0, so LAN devices can connect; use 127.0.0.1 to restrict), `DB_PATH`.

On first visit you are sent to `/setup` to create the admin account. Admins then add the TV catalog and staff users.
Back up by copying `sales.db` (stop the app first, or also copy the `-wal` file). Run behind HTTPS if exposed beyond the LAN.
