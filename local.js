import { createApp } from './shop.js';
const port = Number(process.env.PORT) || 3000, host = process.env.HOST || '0.0.0.0';
// Local file by default; set TURSO_DATABASE_URL (+ TURSO_AUTH_TOKEN) to use a hosted libSQL/Turso database.
const { server } = createApp(process.env.TURSO_DATABASE_URL || process.env.DB_PATH || new URL('./sales.db', import.meta.url).pathname, process.env.TURSO_AUTH_TOKEN);
server.listen(port, host, () => console.log(`TV Sales running on http://${host}:${port}`));
