// Vercel entry point: every request is rewritten here (see vercel.json) and handled by the same app as `npm start`.
import { createApp } from '../app.js';

const { server } = createApp(process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN);
export default (req, res) => server.emit('request', req, res);
