import { tr, getLang } from './i18n.js';
export class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(s);
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const one = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(one).join('') : esc(v));
export const html = (strs, ...vals) => new Raw(strs.reduce((o, s, i) => o + s + (i < vals.length ? one(vals[i]) : ''), ''));

const CSS = `
:root{--bg:#f5f6f8;--card:#fff;--ink:#1c2230;--mut:#667085;--line:#e3e6ec;--acc:#1f5eff;--bad:#c62828;--ok:#1b7f3b}
*{box-sizing:border-box}body{margin:0;font:15px/1.6 'Noto Sans Khmer','Khmer OS Battambang','Leelawadee UI',system-ui,sans-serif;background:var(--bg);color:var(--ink)}
header{background:#111827;color:#fff;display:flex;flex-wrap:wrap;gap:6px 18px;align-items:center;padding:10px 16px}
header a{color:#cbd5e1;text-decoration:none}header a:hover{color:#fff}header b{color:#fff;margin-right:8px}header .sp{flex:1}
header nav{display:flex;gap:4px 18px;align-items:center}header nav a{padding:2px 0;border-bottom:2px solid transparent}header nav a.on{color:#fff;border-bottom-color:#60a5fa}
header .hr{display:flex;gap:6px 14px;align-items:center}
@media(max-width:720px){header{gap:8px 12px;padding:10px 12px}header .sp{display:none}header b{margin-right:0;flex:1}header .hr{order:2}header .who{display:none}
header nav{order:3;flex:0 0 100%;overflow-x:auto;white-space:nowrap;gap:6px;margin:0 -12px;padding:0 12px;scrollbar-width:none}header nav::-webkit-scrollbar{display:none}
header nav a{flex:none;padding:7px 12px;border:0;border-radius:999px;background:#1f2937}header nav a.on{background:#2563eb;color:#fff}}
main{max-width:1000px;margin:0 auto;padding:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:16px}
h1{font-size:22px;margin:4px 0 14px}h2{font-size:17px;margin:0 0 10px}
table{width:100%;border-collapse:collapse}th,td{padding:8px 6px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-size:12px;text-transform:uppercase;color:var(--mut)}td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
.tw{overflow-x:auto}
label{display:block;font-size:13px;color:var(--mut);margin:8px 0 3px}
input,select,textarea,button{font:inherit;padding:8px 10px;border:1px solid #cbd1db;border-radius:7px;background:#fff;max-width:100%}
input,select,textarea{width:100%}textarea{resize:vertical}
button,.btn{background:var(--acc);color:#fff;border:0;cursor:pointer;text-decoration:none;display:inline-block;padding:9px 14px;border-radius:7px}
button.sec,.btn.sec{background:#e8ebf2;color:var(--ink)}button.bad{background:var(--bad)}
.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.bform .row{display:flex;gap:8px;margin-top:4px}.bform .row input{flex:1;min-width:0}.bform .sum{margin-top:10px;font-size:13px;color:var(--mut)}.bform .sum b{color:var(--ink)}
.inline{display:flex;flex-wrap:wrap;gap:8px;align-items:end}.inline>div{flex:1;min-width:130px}.inline input,.inline select{width:100%}
.err{background:#fdecea;color:var(--bad);border:1px solid #f5c2bd;padding:10px;border-radius:8px;margin-bottom:12px}
.ok{background:#e8f5ec;color:var(--ok);border:1px solid #bfe3c9;padding:10px;border-radius:8px;margin-bottom:12px}
.tag{font-size:12px;padding:2px 8px;border-radius:99px;background:#e8ebf2}.tag.v{background:#fdecea;color:var(--bad)}.tag.p{background:#e8f5ec;color:var(--ok)}.tag.u{background:#fff4e0;color:#9a5b00}
tr.void td{color:#98a2b3;text-decoration:line-through}tr.void td:last-child,tr.void td .tag{text-decoration:none}
.mut{color:var(--mut)}.line{border:1px solid var(--line);border-radius:8px;padding:10px;margin-bottom:10px;background:#fafbfc}
.tot{font-size:20px;font-weight:700;text-align:right}
@media print{header,.noprint{display:none!important}body{background:#fff}.card{border:0}}
`;

export function layout({ title, user, body, flash }) {
  const lang = getLang(), other = lang === 'km' ? 'en' : 'km';
  return html`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${tr('TV Sales')}</title><style>${raw(CSS)}</style></head><body>
<header><b>📺 ${tr('TV Sales')}</b>${user ? html`<nav>
<a href="/">${tr('Sales')}</a><a href="/sales/new">${tr('+ New sale')}</a>
${user.role === 'admin' ? html`<a href="/reports">${tr('Reports')}</a><a href="/boost">${tr('Boost')}</a><a href="/catalog">${tr('Catalog')}</a><a href="/users">${tr('Users')}</a><a href="/export.csv">CSV</a>` : ''}</nav>` : ''}
<span class="sp"></span><div class="hr">${user ? html`<span class="who">${user.username} (${tr(user.role)})</span>` : ''}
<a href="/lang?set=${other}">${other === 'en' ? 'English' : 'ខ្មែរ'}</a>
${user ? html`<form method="post" action="/logout" style="margin:0"><button class="sec" style="padding:4px 10px">${tr('Log out')}</button></form>` : ''}</div></header>
<script>document.querySelectorAll('header nav a').forEach(function(a){var p=a.getAttribute('href'),l=location.pathname;if(p==='/'?l==='/'||l.indexOf('/sales/')===0&&l!=='/sales/new':l===p||l.indexOf(p+'/')===0)a.className='on'})</script>
<main>${flash ? html`<div class="${flash.err ? 'err' : 'ok'}">${flash.err || flash.ok}</div>` : ''}${body}</main></body></html>`;
}
