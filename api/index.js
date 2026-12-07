// Vercel entry point: every request is rewritten here (see vercel.json) and handled by the same app as `npm start`.
// Startup/database errors are shown on the page (not just in the logs) so a misconfigured deployment is easy to diagnose.
import { createApp } from '../app.js';

let app, startupError;
try { app = createApp(process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN); }
catch (e) { startupError = e; }

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fail = (res, e) => {
  console.error(e);
  if (res.headersSent) return res.end();
  res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>Startup error</title><body style="font:15px system-ui;max-width:640px;margin:60px auto;padding:0 16px">
<h1>Startup error</h1><p>The app could not start:</p><pre style="background:#f4f5f8;padding:12px;border-radius:8px;white-space:pre-wrap">${esc(e?.message || e)}</pre>
<p>Check the TURSO_DATABASE_URL and TURSO_AUTH_TOKEN environment variables in the Vercel project settings, then redeploy.</p></body>`);
};

export default async (req, res) => {
  if (startupError) return fail(res, startupError);
  try { await app.db.ready; } catch (e) { return fail(res, e); }
  app.server.emit('request', req, res);
};
