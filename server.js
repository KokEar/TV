import { createApp } from './app.js';
const port = Number(process.env.PORT) || 3000, host = process.env.HOST || '0.0.0.0';
const { server } = createApp(process.env.DB_PATH || new URL('./sales.db', import.meta.url).pathname);
server.listen(port, host, () => console.log(`TV Sales running on http://${host}:${port}`));
