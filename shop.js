import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { openDb, tx, hashPassword, checkPassword, parseMoney, money, lineTotal, createSale, voidSale, tvLabel, ValidationError, METHODS } from './db.js';
import { html, raw, esc, layout } from './views.js';
import { rangePicker } from './picker.js';
import { tr, runWithLang, DEFAULT_LANG } from './i18n.js';

const DAY = 86400000;
const TZ = process.env.SHOP_TZ || (process.env.VERCEL ? 'Asia/Phnom_Penh' : undefined);
const SHOP_NAME = process.env.SHOP_NAME || 'Smart Tv Cambodia';
const SHOP_ADDRESS = process.env.SHOP_ADDRESS ?? 'Phnom Penh, Cambodia';
const SHOP_PHONE = process.env.SHOP_PHONE || '';
const RECEIPT_CSS = `
.rc-bar{max-width:760px;margin:0 auto 12px;display:flex;gap:8px;flex-wrap:wrap}.rc-bottom{justify-content:flex-end;margin:12px auto 0}
.rc{max-width:760px;margin:0 auto;background:#fff;border:1px solid var(--line);border-radius:10px;padding:36px 40px;position:relative}
.rc-head{text-align:center;border-bottom:3px double #1c2230;padding-bottom:16px;margin-bottom:20px}
.rc-shop{font-size:30px;font-weight:800;letter-spacing:.5px}.rc-contact{margin-top:4px;font-size:14px}.rc-sub{margin-top:4px;color:var(--mut);text-transform:uppercase;letter-spacing:2px;font-size:13px}
.rc-meta{display:flex;justify-content:space-between;gap:24px;margin-bottom:20px}.rc-r{text-align:right}
.rc-k{font-size:11px;text-transform:uppercase;letter-spacing:1px;color:var(--mut)}.rc-v{font-size:15px}
.rc-t th{background:#f3f4f7;border-top:1px solid #1c2230;border-bottom:1px solid #1c2230;padding:8px 6px}.rc-t td{padding:10px 6px}
.rc-sn{font-size:12px;color:var(--mut);font-family:ui-monospace,monospace;margin-top:2px}
.rc-sum{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-top:14px}
.rc-tot{min-width:260px}.rc-tot>div{display:flex;justify-content:space-between;padding:4px 0}
.rc-tot .g{border-top:2px solid #1c2230;margin-top:6px;padding-top:8px;font-size:20px;font-weight:800}
.rc-stamp{display:inline-block;border:3px solid;border-radius:8px;padding:4px 18px;font-size:22px;font-weight:800;letter-spacing:3px;text-transform:uppercase;transform:rotate(-6deg);margin-top:6px}
.rc-stamp.p{color:#1b7f3b}.rc-stamp.u{color:#c77700}.rc-stamp.v{color:#c62828}
.rc-void{color:var(--bad);font-weight:600}
.rc-sign{display:flex;justify-content:space-between;gap:40px;margin-top:56px}.rc-sign>div{flex:1;text-align:center;font-size:13px;color:var(--mut)}
.rc-sign span{display:block;border-top:1px solid #1c2230;margin-bottom:6px}
.rc-thanks{text-align:center;margin-top:28px;color:var(--mut);font-style:italic}
html[lang=km] .rc-sub,html[lang=km] .rc-k,html[lang=km] .rc-stamp{letter-spacing:0}
@media(max-width:640px){.rc{padding:20px 16px}.rc-meta,.rc-sum{flex-direction:column}.rc-r{text-align:left}.rc-tot{min-width:0;width:100%}}
@media print{.rc{border:0;border-radius:0;padding:0;max-width:none}main{padding:0}@page{margin:14mm}}
`;

export function createApp(dbPath, authToken) {
  if (!dbPath) throw new Error('Database not configured: set TURSO_DATABASE_URL (and TURSO_AUTH_TOKEN).');
  const db = openDb(dbPath, authToken);
  const routes = [];
  const route = (method, path, handler, role) => routes.push({ method, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, role });
  const attempts = new Map(); // ip -> {n, until}

  // ---------- helpers ----------
  // Profit = paid sales - boost spending (no TV cost price is stored). Voided sales excluded.
  const monthlyFigures = async () => {
    const m = new Map(); const get = (k) => m.get(k) || m.set(k, { m: k, n: 0, sales: 0, paid: 0, boost: 0 }).get(k);
    for (const r of await db.prepare(`SELECT strftime('%Y-%m',created_at) m, count(*) n, sum(total_cents) t, sum(CASE WHEN paid=1 THEN total_cents ELSE 0 END) p FROM sales WHERE voided_at IS NULL GROUP BY m`).all()) Object.assign(get(r.m), { n: r.n, sales: r.t, paid: r.p });
    for (const r of await db.prepare(`SELECT strftime('%Y-%m',spent_on) m, sum(amount_cents) t FROM boost_spends GROUP BY m`).all()) get(r.m).boost = r.t;
    return [...m.values()].map((x) => ({ ...x, profit: x.paid - x.boost })).sort((p, q) => q.m.localeCompare(p.m));
  };
  // Boost total price (one boost): null when not set. Remaining = total - ALL boost spending.
  const boostTotal = async () => { const r = await db.prepare("SELECT value FROM settings WHERE key='boost_total_cents'").get(); return r ? Number(r.value) : null; };
  const boostSpentAll = async () => (await db.prepare('SELECT coalesce(sum(amount_cents),0) t FROM boost_spends').get()).t;
  const thisMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ }).slice(0, 7);

  const cookie = (req, name) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];
  const userFor = async (req) => {
    const t = cookie(req, 'sid');
    if (!t) return null;
    return await db.prepare(`SELECT u.id,u.username,u.role FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token=? AND s.expires_at>? AND u.active=1`).get(t, Date.now()) || null;
  };
  const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', ...headers }); res.end(String(body)); };
  const redirect = (res, to, headers = {}) => send(res, 303, '', { Location: to, ...headers });
  const flashTo = (to, msg, err) => `${to}${to.includes('?') ? '&' : '?'}${err ? 'err' : 'ok'}=${encodeURIComponent(msg)}`;
  const page = (c, title, body, extra = {}) => send(c.res, extra.status || 200, layout({ title, user: c.user, body, flash: extra.flash ?? (c.url.searchParams.get('err') ? { err: c.url.searchParams.get('err') } : c.url.searchParams.get('ok') ? { ok: c.url.searchParams.get('ok') } : null) }));
  const readBody = (req) => new Promise((ok, no) => {
    let d = ''; req.on('data', (ch) => { d += ch; if (d.length > 200_000) { no(new Error('too large')); req.destroy(); } });
    req.on('end', () => ok(new URLSearchParams(d))); req.on('error', no);
  });
  const needsSetup = async () => !await db.prepare('SELECT 1 FROM users LIMIT 1').get();
  const startSession = async (res, userId) => {
    const token = randomBytes(32).toString('hex');
    await db.prepare('INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)').run(token, userId, Date.now() + 7 * DAY);
    return { 'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${7 * 86400}` };
  };
  const methodOptions = (sel) => METHODS.map((m) => html`<option value="${m}" ${m === sel ? raw('selected') : ''}>${tr(m)}</option>`);
  const flashErr = (to, e) => flashTo(to, tr(e.tpl, ...e.args), true);
  const payTag = (s) => s.voided_at ? html`<span class="tag v">${tr("VOID")}</span>` : s.paid ? html`<span class="tag p">${tr("paid")}</span>` : html`<span class="tag u">${tr("unpaid")}</span>`;

  // ---------- language ----------
  route('GET', '/lang', async (c) => {
    const set = c.url.searchParams.get('set') === 'en' ? 'en' : 'km';
    let back = '/';
    try { const r = new URL(c.req.headers.referer || ''); if (r.host === c.req.headers.host) back = r.pathname + r.search; } catch {}
    redirect(c.res, back, { 'Set-Cookie': `lang=${set}; SameSite=Lax; Path=/; Max-Age=31536000` });
  });

  // ---------- auth ----------
  route('GET', '/setup', async (c) => await needsSetup() ? page(c, tr('Setup'), html`<div class="card" style="max-width:420px;margin:auto"><h1>${tr("Create admin account")}</h1>
    <form method="post"><label>${tr("Username")}</label><input name="username" required autofocus><label>${tr("Password (min 8 chars)")}</label><input type="password" name="password" minlength="8" required><br><br><button>${tr("Create admin")}</button></form></div>`) : redirect(c.res, '/'));
  route('POST', '/setup', async (c) => {
    if (!await needsSetup()) return redirect(c.res, '/');
    const u = c.body.get('username')?.trim(), p = c.body.get('password') || '';
    if (!u || p.length < 8) return redirect(c.res, flashTo('/setup', tr(tr('Username and a password of 8+ characters are required.')), true));
    const id = Number((await db.prepare("INSERT INTO users(username,pass_hash,role) VALUES(?,?,'admin')").run(u, hashPassword(p))).lastInsertRowid);
    redirect(c.res, '/', await startSession(c.res, id));
  });
  route('GET', '/login', async (c) => await needsSetup() ? redirect(c.res, '/setup') : c.user ? redirect(c.res, '/') : page(c, tr('Log in'), html`<div class="card" style="max-width:380px;margin:auto"><h1>${tr("Log in")}</h1>
    <form method="post"><label>${tr("Username")}</label><input name="username" required autofocus autocomplete="username"><label>${tr("Password")}</label><input type="password" name="password" required autocomplete="current-password"><br><br><button>${tr("Log in")}</button></form></div>`));
  route('POST', '/login', async (c) => {
    const ip = (c.req.headers['x-forwarded-for'] || '').split(',')[0].trim() || c.req.socket.remoteAddress, a = attempts.get(ip);
    if (a && a.n >= 5 && a.until > Date.now()) return redirect(c.res, flashTo('/login', tr(tr('Too many attempts. Wait a minute.')), true));
    const u = await db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(c.body.get('username') || '');
    if (!u || !checkPassword(c.body.get('password') || '', u.pass_hash)) {
      attempts.set(ip, { n: (a && a.until > Date.now() ? a.n : 0) + 1, until: Date.now() + 60000 });
      return redirect(c.res, flashTo('/login', tr(tr('Wrong username or password.')), true));
    }
    attempts.delete(ip);
    redirect(c.res, '/', await startSession(c.res, u.id));
  });
  route('POST', '/logout', async (c) => {
    const t = cookie(c.req, 'sid'); if (t) await db.prepare('DELETE FROM sessions WHERE token=?').run(t);
    redirect(c.res, '/login', { 'Set-Cookie': 'sid=; Max-Age=0; Path=/' });
  }, 'any');

  // ---------- sales list ----------
  function filterSales(url) {
    const q = (url.searchParams.get('q') || '').trim(), from = url.searchParams.get('from') || '', to = url.searchParams.get('to') || '';
    const where = [], args = [];
    if (q) { where.push(`(c.name LIKE ? OR c.phone LIKE ? OR s.id=? OR s.id IN (SELECT sale_id FROM serials WHERE serial LIKE ?))`); const l = `%${q}%`; args.push(l, l, parseInt(q) || -1, l); }
    if (/^\d{4}-\d\d-\d\d$/.test(from)) { where.push('date(s.created_at)>=?'); args.push(from); }
    if (/^\d{4}-\d\d-\d\d$/.test(to)) { where.push('date(s.created_at)<=?'); args.push(to); }
    return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', args, q, from, to };
  }
  route('GET', '/', async (c) => {
    const f = filterSales(c.url);
    const rows = await db.prepare(`SELECT s.*, c.name cname, c.phone, u.username,
      (SELECT group_concat(label||' ×'||qty, ', ') FROM sale_items WHERE sale_id=s.id) items
      FROM sales s JOIN customers c ON c.id=s.customer_id JOIN users u ON u.id=s.user_id ${f.where} ORDER BY s.id DESC LIMIT 200`).all(...f.args);
    const agg = await db.prepare(`SELECT count(*) n, coalesce(sum(s.total_cents),0) t, coalesce(sum(CASE WHEN s.paid=0 THEN s.total_cents END),0) owed, coalesce(sum(CASE WHEN s.paid=1 THEN s.total_cents END),0) paid
      FROM sales s JOIN customers c ON c.id=s.customer_id ${f.where ? f.where + ' AND' : 'WHERE'} s.voided_at IS NULL`).get(...f.args);
    const bw = [], ba = [];
    if (f.from) { bw.push('spent_on>=?'); ba.push(f.from); } if (f.to) { bw.push('spent_on<=?'); ba.push(f.to); }
    const boost = c.user ? (await db.prepare(`SELECT coalesce(sum(amount_cents),0) t FROM boost_spends ${bw.length ? 'WHERE ' + bw.join(' AND ') : ''}`).get(...ba)).t : null;
    const bt = c.user ? await boostTotal() : null, remaining = bt == null ? null : bt - await boostSpentAll();
    const mp = c.user ? ((await monthlyFigures()).find((x) => x.m === thisMonth())?.profit ?? 0) : null;
    page(c, tr('Sales'), html`<h1>${tr("Sales")}</h1>
    <div class="row" style="margin-bottom:16px">
      <div class="card" style="margin:0"><div class="mut">${tr("Total sales amount")}</div><div style="font-size:24px;font-weight:700">${money(agg.t)}</div></div>
      <div class="card" style="margin:0"><div class="mut">${tr("Total paid amount")}</div><div style="font-size:24px;font-weight:700;color:var(--ok)">${money(agg.paid)}</div></div>
      ${boost == null ? '' : html`<div class="card" style="margin:0"><div class="mut">${tr("Boost spending")}</div><div style="font-size:24px;font-weight:700;color:var(--bad)">${money(boost)}</div></div>
      <div class="card" style="margin:0"><div class="mut">${tr("Monthly profit")} (${thisMonth()})</div><div style="font-size:24px;font-weight:700;color:${mp < 0 ? 'var(--bad)' : 'var(--ok)'}">${money(mp)}</div><div class="mut" style="font-size:12px">${tr("paid sales − boost spending")}</div></div>
      <div class="card" style="margin:0"><div class="mut">${tr("Remaining balance for boost")} ${c.user.role === 'admin' ? html`<a href="/boost">${tr("(manage)")}</a>` : ''}</div>${remaining == null
        ? html`<div style="font-size:24px;font-weight:700;color:var(--mut)">—</div><div class="mut" style="font-size:12px">${tr("Boost total price not set")}</div>`
        : html`<div style="font-size:24px;font-weight:700;color:${remaining < 0 ? 'var(--bad)' : 'var(--ok)'}">${money(remaining)}</div><div class="mut" style="font-size:12px">${tr("Boost total price")} ${money(bt)} − ${tr("Boost spending")}</div>`}</div>`}
    </div>
    <form class="card inline"><div><label>${tr("Search (customer, phone, sale #, serial)")}</label><input name="q" value="${f.q}"></div>
    <div>${rangePicker(f.from, f.to)}</div>
    <button>${tr("Apply")}</button><a class="btn sec" href="/">${tr("Clear")}</a></form>
    <div class="card tw"><table><tr><th>#</th><th>${tr("Date")}</th><th>${tr("Customer")}</th><th>${tr("Items")}</th><th class="n">${tr("Total")}</th><th>${tr("Status")}</th><th>${tr("By")}</th></tr>
    ${rows.map((s) => html`<tr class="${s.voided_at ? 'void' : ''}"><td><a href="/sales/${s.id}">${s.id}</a></td><td>${s.created_at.slice(0, 16)}</td>
      <td>${s.cname}<div class="mut">${s.phone}</div></td><td>${s.items}</td><td class="n">${money(s.total_cents)}</td><td>${payTag(s)}</td><td>${s.username}</td></tr>`)}
    <tr><td colspan="4"><b>${agg.n === 1 ? tr('Total ({0} sale, voided excluded)', agg.n) : tr('Total ({0} sales, voided excluded)', agg.n)}</b></td><td class="n"><b>${money(agg.t)}</b></td><td colspan="2" class="mut">${agg.owed ? tr('{0} unpaid', money(agg.owed)) : ''}</td></tr>
    </table>${rows.length ? '' : html`<p class="mut">${tr("No sales found.")}</p>`}${rows.length === 200 ? html`<p class="mut">${tr("Showing the latest 200. Narrow the filter to see more.")}</p>` : ''}</div>`);
  }, 'any');

  // ---------- new sale ----------
  const tvList = async () => await db.prepare('SELECT * FROM tvs WHERE active=1 ORDER BY brand,model').all();
  async function saleForm(c, form = {}, error) {
    const tvs = (await tvList()).map((t) => ({ id: t.id, label: tvLabel(t), price: (t.price_cents / 100).toFixed(2) }));
    const init = JSON.stringify({ tvs, lines: form.lines || [{}] }).replace(/</g, '\\u003c');
    page(c, tr('New sale'), html`<h1>${tr("New sale")}</h1>${tvs.length ? '' : html`<div class="err">${tr('The catalog is empty.')} ${c.user ? html`<a href="/catalog">${tr("Add TV models first.")}</a>` : tr(tr('Ask an admin to add TV models.'))}</div>`}
    <style>.cb{position:relative}.cb-list{position:absolute;left:0;right:0;top:100%;z-index:30;background:#fff;border:1px solid #cbd1db;border-radius:8px;max-height:240px;overflow:auto;box-shadow:0 8px 24px rgba(16,24,40,.15);margin-top:2px}.cb-o{padding:8px 10px;cursor:pointer}.cb-o.on,.cb-o:hover{background:#e8efff}.cb-none{padding:8px 10px;color:var(--mut)}</style>
    <form method="post" id="f">
    <div class="card"><h2>${tr("Customer")}</h2><div class="row">
      <div><label>${tr("Phone *")}</label><input name="phone" id="phone" value="${form.phone || ''}" required inputmode="tel"></div>
      <div><label>${tr("Name *")}</label><input name="name" id="cname" value="${form.name || ''}" required></div>
      <div><label>${tr("Address")}</label><input name="address" id="addr" value="${form.address || ''}"></div></div>
      <p class="mut" id="cinfo" style="margin:6px 0 0"></p></div>
    <div class="card"><h2>${tr("TVs")}</h2><div id="lines"></div><button type="button" class="sec" id="add">${tr("+ Add line")}</button>
      <div class="tot">${tr("Total:")} <span id="total">$0.00</span></div></div>
    <div class="card"><h2>${tr("Payment")}</h2><div class="row"><div><label>${tr("Method")}</label><select name="method">${methodOptions(form.method)}</select></div>
      <div><label>${tr("Status")}</label><select name="paid"><option value="1" ${form.paid !== '0' ? raw('selected') : ''}>${tr("Paid in full")}</option><option value="0" ${form.paid === '0' ? raw('selected') : ''}>${tr("Unpaid (owes)")}</option></select></div></div></div>
    ${error ? html`<div class="err">${error}</div>` : ''}
    <button>${tr("Create sale")}</button></form>
    <script>${raw(`
const I=${init};const L=document.getElementById('lines');
const fmt=n=>'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
function add(d){d=d||{};const el=document.createElement('div');el.className='line';
el.innerHTML='<div class="row"><div><label>${tr("Model")}</label><div class="cb"><input class="cb-in" required autocomplete="off" placeholder="${tr("Search TV model…")}"><input type="hidden" name="tv_id"><div class="cb-list" hidden></div></div></div>'+
'<div><label>${tr("Qty")}</label><input name="qty" type="number" min="1" max="100" value="1" required></div>'+
'<div><label>${tr("Unit price ($)")}</label><input name="unit" inputmode="decimal" required></div>'+
'<div><label>${tr("Discount ($, whole line)")}</label><input name="discount" inputmode="decimal" value="0"></div></div>'+
'<label>${tr("Serial numbers (optional, one per line)")}</label><textarea name="serials" rows="2"></textarea>'+
'<div style="text-align:right;margin-top:6px"><button type="button" class="sec rm">${tr("Remove line")}</button></div>';
const q=s=>el.querySelector('[name='+s+']');
q('qty').value=d.qty||1;q('unit').value=d.unit||'';q('discount').value=d.discount||'0';q('serials').value=d.serials||'';
combo(el,d,q);
el.querySelector('.rm').onclick=()=>{if(L.children.length>1){el.remove();sum()}};
el.addEventListener('input',sum);L.appendChild(el);sum()}
function combo(el,d,q){
const inp=el.querySelector('.cb-in'),hid=q('tv_id'),list=el.querySelector('.cb-list');let hi=-1,shown=[];
const txt=t=>t.label+' — $'+t.price, cur=()=>I.tvs.find(t=>t.id==hid.value);
function mark(){[...list.children].forEach((c,i)=>c.classList.toggle('on',i===hi));const c=list.children[hi];if(c&&c.scrollIntoView)c.scrollIntoView({block:'nearest'})}
function pick(t){hid.value=t.id;inp.value=txt(t);q('unit').value=t.price;list.hidden=true;sum()}
function render(){const c=cur(),all=c&&inp.value===txt(c),w=inp.value.toLowerCase().split(/\\s+/).filter(Boolean);
shown=all?I.tvs:I.tvs.filter(t=>w.every(x=>txt(t).toLowerCase().includes(x)));hi=shown.length?0:-1;list.textContent='';
shown.forEach((t,i)=>{const o=document.createElement('div');o.className='cb-o';o.textContent=txt(t);o.onmousedown=e=>{e.preventDefault();pick(shown[i])};list.appendChild(o)});
if(!shown.length){const n=document.createElement('div');n.className='cb-none';n.textContent='${tr("No matching TV.")}';list.appendChild(n)}
list.hidden=false;mark()}
inp.addEventListener('focus',()=>{inp.select();render()});
inp.addEventListener('input',()=>{hid.value='';render()});
inp.addEventListener('blur',()=>{list.hidden=true;const c=cur();inp.value=c?txt(c):''});
inp.addEventListener('keydown',e=>{if(list.hidden&&(e.key==='ArrowDown'||e.key==='ArrowUp')){render();e.preventDefault();return}if(list.hidden)return;
if(e.key==='ArrowDown'){hi=Math.min(hi+1,shown.length-1);mark();e.preventDefault()}
else if(e.key==='ArrowUp'){hi=Math.max(hi-1,0);mark();e.preventDefault()}
else if(e.key==='Enter'){if(shown[hi])pick(shown[hi]);e.preventDefault()}
else if(e.key==='Escape'){list.hidden=true}});
const t0=d.tv_id&&I.tvs.find(t=>t.id==d.tv_id);if(t0){hid.value=t0.id;inp.value=txt(t0);if(!d.unit)q('unit').value=t0.price}
}
function sum(){let t=0;for(const el of L.children){const g=s=>parseFloat(el.querySelector('[name='+s+']').value)||0;t+=g('qty')*g('unit')-g('discount')}document.getElementById('total').textContent=fmt(t)}
document.getElementById('add').onclick=()=>add();I.lines.forEach(add);
document.getElementById('phone').addEventListener('change',async e=>{const p=e.target.value.trim();if(p.length<6)return;
try{const r=await fetch('/api/customer?phone='+encodeURIComponent(p));const c=await r.json();const i=document.getElementById('cinfo');
if(c){document.getElementById('cname').value=c.name;document.getElementById('addr').value=c.address;i.textContent='${tr("Existing customer found.")}'}else i.textContent='${tr("New customer.")}'}catch(_){}});
`)}</script>`);
  }
  route('GET', '/sales/new', async (c) => await saleForm(c), 'any');
  route('POST', '/sales/new', async (c) => {
    const g = (k) => c.body.getAll(k);
    const lines = g('tv_id').map((tv, i) => ({ tv_id: tv, qty: g('qty')[i], unit: g('unit')[i], discount: g('discount')[i], serials: g('serials')[i] || '' }));
    const form = { phone: c.body.get('phone'), name: c.body.get('name'), address: c.body.get('address'), method: c.body.get('method'), paid: c.body.get('paid'), lines };
    try {
      const id = await createSale(db, {
        userId: c.user.id, method: form.method, paid: form.paid !== '0',
        customer: form,
        items: lines.map((l) => ({ tv_id: parseInt(l.tv_id) || 0, qty: /^\d+$/.test(l.qty) ? parseInt(l.qty) : 0, unit_cents: parseMoney(l.unit), discount_cents: parseMoney(l.discount || '0'), serials: l.serials.split(/[\r\n,]+/) })),
      });
      redirect(c.res, flashTo(`/sales/${id}`, tr('Sale #{0} created.', id)));
    } catch (e) { if (e instanceof ValidationError) return await saleForm(c, form, tr(e.tpl, ...e.args)); throw e; }
  }, 'any');
  route('GET', '/api/customer', async (c) => {
    const r = await db.prepare('SELECT name,address,email FROM customers WHERE phone=?').get((c.url.searchParams.get('phone') || '').trim());
    send(c.res, 200, JSON.stringify(r || null), { 'Content-Type': 'application/json' });
  }, 'any');

  // ---------- sale detail / void / receipt ----------
  const loadSale = async (id) => {
    const s = await db.prepare(`SELECT s.*, c.name cname, c.phone, c.address, c.email, u.username, vu.username vname
      FROM sales s JOIN customers c ON c.id=s.customer_id JOIN users u ON u.id=s.user_id LEFT JOIN users vu ON vu.id=s.voided_by WHERE s.id=?`).get(id);
    if (!s) return null;
    s.items = await Promise.all((await db.prepare('SELECT * FROM sale_items WHERE sale_id=? ORDER BY id').all(id)).map(async (it) => ({ ...it, serials: (await db.prepare('SELECT serial FROM serials WHERE item_id=? ORDER BY id').all(it.id)).map((r) => r.serial) })));
    return s;
  };
  const itemsTable = (s) => html`<div class="tw"><table><tr><th>${tr("Item")}</th><th>${tr("Serials")}</th><th class="n">${tr("Qty")}</th><th class="n">${tr("Unit")}</th><th class="n">${tr("Discount")}</th><th class="n">${tr("Line")}</th></tr>
    ${s.items.map((it) => html`<tr><td>${it.label}</td><td>${it.serials.join(', ')}</td><td class="n">${it.qty}</td><td class="n">${money(it.unit_cents)}</td><td class="n">${money(it.discount_cents)}</td><td class="n">${money(lineTotal(it))}</td></tr>`)}
    </table></div><div class="tot">${tr("Total:")} ${money(s.total_cents)}</div>`;
  const notFound = (c) => page(c, tr('Not found'), html`<h1>${tr("Not found")}</h1>`, { status: 404 });
  route('GET', '/sales/:id', async (c) => {
    const s = await loadSale(c.params.id); if (!s) return notFound(c);
    page(c, tr('Sale #{0}', s.id), html`<h1>Sale #${s.id} ${payTag(s)}</h1>
    <div class="card"><div class="row"><div><b>${s.cname}</b><div class="mut">${s.phone}</div><div class="mut">${s.address}</div></div>
    <div>${s.created_at}<div class="mut">${tr("by")} ${s.username} · ${tr(s.method)}</div></div></div></div>
    <div class="card">${itemsTable(s)}</div>
    ${s.voided_at ? html`<div class="err"><b>${tr("Voided")}</b> ${s.voided_at} ${tr("by")} ${s.vname}. ${tr("Reason:")} ${s.void_reason}</div>` : ''}
    <a class="btn" href="/">${tr("Home")}</a> <a class="btn sec" href="/sales/${s.id}/receipt">${tr("Receipt")}</a>
    ${c.user && !s.voided_at ? html`<form method="post" action="/sales/${s.id}/void" class="card inline" style="margin-top:16px"><div><label>${tr("Void reason (required)")}</label><input name="reason" required></div><button class="bad" onclick="return confirm(${JSON.stringify(tr('Void this sale? This cannot be undone.'))})">${tr("Void sale")}</button></form>` : ''}`);
  }, 'any');
  route('POST', '/sales/:id/void', async (c) => {
    try { await voidSale(db, parseInt(c.params.id), c.user.id, c.body.get('reason')); redirect(c.res, flashTo(`/sales/${c.params.id}`, tr(tr('Sale voided.')))); }
    catch (e) { if (e instanceof ValidationError) return redirect(c.res, flashErr(`/sales/${c.params.id}`, e)); throw e; }
  });
  route('GET', '/sales/:id/receipt', async (c) => {
    const s = await loadSale(c.params.id); if (!s) return notFound(c);
    const subtotal = s.items.reduce((t, it) => t + it.qty * it.unit_cents, 0), disc = s.items.reduce((t, it) => t + it.discount_cents, 0);
    const stamp = s.voided_at ? html`<div class="rc-stamp v">${tr('VOID')}</div>` : s.paid ? html`<div class="rc-stamp p">${tr('paid')}</div>` : html`<div class="rc-stamp u">${tr('unpaid')}</div>`;
    page(c, tr('Receipt #{0}', s.id), html`<style>${raw(RECEIPT_CSS)}</style>
    <div class="noprint rc-bar"><a class="btn sec" href="/sales/${s.id}">← ${tr('Back to sale')}</a><a class="btn sec" href="/">${tr('Home')}</a></div>
    <div class="rc">
      <div class="rc-head"><div class="rc-shop">${SHOP_NAME}</div>${SHOP_ADDRESS ? html`<div class="rc-contact">${SHOP_ADDRESS}</div>` : ''}${SHOP_PHONE ? html`<div class="rc-contact">${tr('Tel')}: ${SHOP_PHONE}</div>` : ''}
        <div class="rc-sub">${tr('Receipt')} · ${tr('No.')} ${String(s.id).padStart(6, '0')}</div></div>
      <div class="rc-meta">
        <div><div class="rc-k">${tr('Billed to')}</div><div class="rc-v"><b>${s.cname}</b></div><div>${s.phone}</div>${s.address ? html`<div>${s.address}</div>` : ''}</div>
        <div class="rc-r"><div class="rc-k">${tr('Date')}</div><div class="rc-v">${s.created_at}</div>
          <div class="rc-k" style="margin-top:8px">${tr('Payment method')}</div><div class="rc-v">${tr(s.method)}</div></div>
      </div>
      <table class="rc-t"><tr><th>#</th><th>${tr('Item')}</th><th class="n">${tr('Qty')}</th><th class="n">${tr('Unit')}</th><th class="n">${tr('Discount')}</th><th class="n">${tr('Amount')}</th></tr>
      ${s.items.map((it, n) => html`<tr><td>${n + 1}</td><td>${it.label}${it.serials.length ? html`<div class="rc-sn">${tr('Serials')}: ${it.serials.join(', ')}</div>` : ''}</td>
        <td class="n">${it.qty}</td><td class="n">${money(it.unit_cents)}</td><td class="n">${money(it.discount_cents)}</td><td class="n">${money(lineTotal(it))}</td></tr>`)}</table>
      <div class="rc-sum"><div class="rc-stampwrap">${stamp}</div><div class="rc-tot">
        <div><span>${tr('Subtotal')}</span><span>${money(subtotal)}</span></div>
        <div><span>${tr('Total discount')}</span><span>−${money(disc)}</span></div>
        <div class="g"><span>${tr('Total')}</span><span>${money(s.total_cents)}</span></div></div></div>
      ${s.voided_at ? html`<p class="rc-void">${tr('Voided')} ${s.voided_at} — ${s.void_reason}</p>` : ''}
      <div class="rc-sign"><div><span></span>${tr('Customer signature')}</div><div><span></span>${tr('Seller signature')} (${s.username})</div></div>
      <div class="rc-thanks">${tr('Thank you for your purchase!')}</div>
    </div>
    <div class="noprint rc-bar rc-bottom"><button onclick="print()">${tr('Print')}</button></div>`);
  }, 'any');

  // ---------- reports ----------
  route('GET', '/reports', async (c) => {
    const isDate = (s) => /^\d{4}-\d\d-\d\d$/.test(s || '');
    const monthRange = (m) => { const [y, mo] = m.split('-').map(Number); return [`${m}-01`, `${m}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`]; };
    const q = c.url.searchParams, legacy = /^\d{4}-\d\d$/.test(q.get('month') || '') ? monthRange(q.get('month')) : null;
    let from = isDate(q.get('from')) ? q.get('from') : legacy?.[0], to = isDate(q.get('to')) ? q.get('to') : legacy?.[1];
    if (!from || !to) [from, to] = monthRange(thisMonth()); // default: this month
    if (from > to) [from, to] = [to, from];
    const rangeLabel = from === to ? from : `${from} → ${to}`;
    const ok = 'voided_at IS NULL';
    const daily = await db.prepare(`SELECT date(created_at) d, count(*) n, sum(total_cents) t FROM sales WHERE ${ok} AND date(created_at) BETWEEN ? AND ? GROUP BY d ORDER BY d`).all(from, to);
    const monthly = (await monthlyFigures()).slice(0, 12);
    const top = await db.prepare(`SELECT i.label, sum(i.qty) q, sum(i.qty*i.unit_cents-i.discount_cents) t FROM sale_items i JOIN sales s ON s.id=i.sale_id
      WHERE s.${ok} AND date(s.created_at) BETWEEN ? AND ? GROUP BY i.tv_id ORDER BY q DESC, t DESC LIMIT 10`).all(from, to);
    const sum = daily.reduce((a, r) => a + r.t, 0);
    page(c, tr('Reports'), html`<h1>${tr("Reports")}</h1><p class="mut">${tr("Voided sales are excluded.")}</p>
    <form class="card inline"><div style="max-width:420px">${rangePicker(from, to)}</div></form>
    <div class="card"><h2>${tr('Daily totals — {0} ({1})', rangeLabel, money(sum))}</h2><div class="tw"><table><tr><th>${tr("Date")}</th><th class="n">${tr("Sales")}</th><th class="n">${tr("Total")}</th></tr>
    ${daily.map((r) => html`<tr><td>${r.d}</td><td class="n">${r.n}</td><td class="n">${money(r.t)}</td></tr>`)}</table>${daily.length ? '' : html`<p class="mut">${tr("No sales in this range.")}</p>`}</div></div>
    <div class="card"><h2>${tr('Top models — {0}', rangeLabel)}</h2><div class="tw"><table><tr><th>${tr("Model")}</th><th class="n">${tr("Units")}</th><th class="n">${tr("Revenue")}</th></tr>
    ${top.map((r) => html`<tr><td>${r.label}</td><td class="n">${r.q}</td><td class="n">${money(r.t)}</td></tr>`)}</table></div></div>
    <div class="card"><h2>${tr("Monthly totals (last 12)")}</h2><p class="mut" style="margin-top:0">${tr("Profit = paid sales − boost spending. TV purchase cost is not recorded, so it is not deducted.")}</p><div class="tw"><table><tr><th>${tr("Month")}</th><th class="n">${tr("Sales")}</th><th class="n">${tr("Total")}</th><th class="n">${tr("Paid")}</th><th class="n">${tr("Boost")}</th><th class="n">${tr("Profit")}</th></tr>
    ${monthly.map((r) => html`<tr><td><a href="/reports?from=${monthRange(r.m)[0]}&to=${monthRange(r.m)[1]}">${r.m}</a></td><td class="n">${r.n}</td><td class="n">${money(r.sales)}</td><td class="n">${money(r.paid)}</td><td class="n">${money(r.boost)}</td><td class="n"><b>${money(r.profit)}</b></td></tr>`)}</table></div></div>`);
  });

  route('GET', '/export.csv', async (c) => {
    const f = filterSales(c.url);
    const cell = (v) => { v = String(v ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const rows = await db.prepare(`SELECT s.id, s.created_at, c.name, c.phone, i.label, i.qty, i.unit_cents, i.discount_cents, s.method, s.paid, s.voided_at, s.void_reason, u.username,
      (SELECT group_concat(serial,' ') FROM serials WHERE item_id=i.id) serials
      FROM sales s JOIN customers c ON c.id=s.customer_id JOIN users u ON u.id=s.user_id JOIN sale_items i ON i.sale_id=s.id ${f.where} ORDER BY s.id, i.id`).all(...f.args);
    const out = [['sale_id', 'date', 'customer', 'phone', 'item', 'qty', 'unit_price', 'discount', 'line_total', 'serials', 'method', 'paid', 'void', 'void_reason', 'staff']].concat(
      rows.map((r) => [r.id, r.created_at, r.name, r.phone, r.label, r.qty, (r.unit_cents / 100).toFixed(2), (r.discount_cents / 100).toFixed(2), (lineTotal(r) / 100).toFixed(2), r.serials, r.method, r.paid ? 'yes' : 'no', r.voided_at ? 'VOID' : '', r.void_reason, r.username]));
    send(c.res, 200, out.map((r) => r.map(cell).join(',')).join('\r\n'), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="sales.csv"' });
  });

  // ---------- boost spending ----------
  route('GET', '/boost', async (c) => {
    const rows = await db.prepare('SELECT b.*, u.username FROM boost_spends b JOIN users u ON u.id=b.user_id ORDER BY spent_on DESC, b.id DESC LIMIT 500').all();
    const total = (await db.prepare('SELECT coalesce(sum(amount_cents),0) t FROM boost_spends').get()).t;
    const bt = await boostTotal();
    page(c, tr('Boost management'), html`<script>function boostEdit(b,on){var r=b.closest('tr');r.querySelectorAll('.bview').forEach(function(e){e.hidden=on});var f=r.querySelector('.bedit');f.hidden=!on;f.style.display=on?'flex':'none';if(on)f.amount.focus()}</script><h1>${tr("Boost management")}</h1>
    <div class="card inline"><div><label>${tr("Date")}</label><input type="date" name="date" form="boostform" value="${new Date().toLocaleDateString('en-CA', { timeZone: TZ })}" required></div></div>
    ${c.user.role === 'admin' ? html`    <form method="post" action="/boost/deposit" class="card bform"><label>${tr("Deposit boost money ($)")}</label>
    <div class="row"><input name="total" inputmode="decimal" placeholder="0.00" required><button>${tr("Deposit")}</button></div>
    <div class="sum">${bt == null ? tr("No boost money deposited yet.") : html`${tr("Total deposited")}: <b>${money(bt)}</b> · ${tr("Remaining balance for boost")}: <b>${money(bt - total)}</b>`}</div></form>` : html`<div class="card bform"><div class="sum">${bt == null ? tr("No boost money deposited yet.") : html`${tr("Total deposited")}: <b>${money(bt)}</b> · ${tr("Remaining balance for boost")}: <b>${money(bt - total)}</b>`}</div></div>`}
    <form method="post" id="boostform" class="card bform"><label>${tr("Boost price ($)")}</label>
    <div class="row"><input name="amount" inputmode="decimal" placeholder="0.00" required><button>${tr("Boost")}</button></div></form>
    <div class="card tw"><table><tr><th>${tr("Date")}</th><th class="n">${tr("Amount")}</th><th>${tr("By")}</th><th></th></tr>
    ${rows.map((r) => html`<tr><td>${r.spent_on}</td>
      <td class="n"><span class="bview">${money(r.amount_cents)}</span><form class="bedit" method="post" action="/boost/${r.id}" hidden style="margin:0;display:none;gap:6px;justify-content:flex-end"><input name="amount" inputmode="decimal" value="${(r.amount_cents / 100).toFixed(2)}" required style="width:100px;text-align:right"><button>${tr("Save")}</button><button type="button" class="sec" onclick="boostEdit(this,false)">${tr("Cancel")}</button></form></td>
      <td>${r.username}</td><td class="n"><button type="button" class="bview" onclick="boostEdit(this,true)">${tr("Edit")}</button></td></tr>`)}
    <tr><td><b>${tr("Total boost spending")}</b></td><td class="n"><b>${money(total)}</b></td><td></td><td></td></tr></table>
    ${rows.length ? '' : html`<p class="mut">${tr("No boost spending yet.")}</p>`}</div>`);
  });
  route('POST', '/boost', async (c) => {
    const amt = parseMoney(c.body.get('amount')), date = c.body.get('date') || '';
    if (amt == null || !/^\d{4}-\d\d-\d\d$/.test(date)) return redirect(c.res, flashTo('/boost', tr(tr('Enter a date and a valid price.')), true));
    await db.prepare('INSERT INTO boost_spends(spent_on,note,amount_cents,user_id) VALUES(?,?,?,?)').run(date, (c.body.get('note') || '').trim().slice(0, 200), amt, c.user.id);
    redirect(c.res, flashTo('/boost', tr(tr('Boost spending added.'))));
  });
  route('POST', '/boost/deposit', async (c) => {
    if (c.user.role !== 'admin') return send(c.res, 403, layout({ title: tr('Forbidden'), user: c.user, body: html`<h1>${tr("Admins only")}</h1>` }));
    const raw_ = (c.body.get('total') || '').trim();
    if (raw_ === '') return redirect(c.res, flashTo('/boost', tr('Invalid price.'), true));
    const v = parseMoney(raw_);
    if (v == null) return redirect(c.res, flashTo('/boost', tr('Invalid price.'), true));
    // Entered amount is added to the existing boost total (top-up), raising the remaining balance.
    await db.prepare("INSERT INTO settings(key,value) VALUES('boost_total_cents',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String((await boostTotal() || 0) + v));
    redirect(c.res, flashTo('/boost', tr('Deposited.')));
  });
  route('POST', '/boost/:id', async (c) => {
    const amt = parseMoney(c.body.get('amount'));
    if (amt == null) return redirect(c.res, flashTo('/boost', tr('Invalid price.'), true));
    await db.prepare('UPDATE boost_spends SET amount_cents=? WHERE id=?').run(amt, c.params.id);
    redirect(c.res, flashTo('/boost', tr('Saved.')));
  });

  // ---------- catalog ----------
  route('GET', '/catalog', async (c) => {
    const tvs = await db.prepare('SELECT * FROM tvs ORDER BY active DESC, brand, model').all();
    page(c, tr('Catalog'), html`<h1>${tr("TV catalog")}</h1>
    <form method="post" class="card inline"><div><label>${tr("Brand")}</label><input name="brand" required></div><div><label>${tr("Model (optional)")}</label><input name="model"></div>
    <div><label>${tr("Size (inch)")}</label><input name="size" type="number" min="1" max="200" required></div><div><label>${tr("Price ($)")}</label><input name="price" inputmode="decimal" required></div><button>${tr("Add model")}</button></form>
    <div class="card tw"><table><tr><th>${tr("TV")}</th><th>${tr("Price ($)")}</th><th>${tr("Active")}</th><th></th></tr>
    ${tvs.map((t) => html`<tr><td>${tvLabel(t)}</td>
      <td><input form="c${t.id}" name="price" value="${(t.price_cents / 100).toFixed(2)}" style="width:110px"></td>
      <td><select form="c${t.id}" name="active" style="width:90px"><option value="1" ${t.active ? raw('selected') : ''}>${tr("yes")}</option><option value="0" ${t.active ? '' : raw('selected')}>${tr("no")}</option></select></td>
      <td><button form="c${t.id}" class="sec">${tr("Save")}</button></td></tr>`)}</table>${tvs.map((t) => html`<form id="c${t.id}" method="post" action="/catalog/${t.id}"></form>`)}</div>`);
  });
  route('POST', '/catalog', async (c) => {
    const price = parseMoney(c.body.get('price')), size = parseInt(c.body.get('size')), brand = c.body.get('brand')?.trim(), model = (c.body.get('model') || '').trim();
    if (price == null || !size || !brand) return redirect(c.res, flashTo('/catalog', tr(tr('Brand, size and a valid price are required.')), true));
    await db.prepare('INSERT INTO tvs(brand,model,size_inch,price_cents) VALUES(?,?,?,?)').run(brand, model, size, price);
    redirect(c.res, flashTo('/catalog', tr(tr('Model added.'))));
  });
  route('POST', '/catalog/:id', async (c) => {
    const price = parseMoney(c.body.get('price'));
    if (price == null) return redirect(c.res, flashTo('/catalog', tr(tr('Invalid price.')), true));
    await db.prepare('UPDATE tvs SET price_cents=?, active=? WHERE id=?').run(price, c.body.get('active') === '0' ? 0 : 1, c.params.id);
    redirect(c.res, flashTo('/catalog', tr(tr('Saved.'))));
  });

  // ---------- users ----------
  route('GET', '/users', async (c) => {
    const us = await db.prepare('SELECT * FROM users ORDER BY username').all();
    page(c, tr('Users'), html`<h1>${tr("Users")}</h1>
    <form method="post" class="card inline"><div><label>${tr("Username")}</label><input name="username" required></div><div><label>${tr("Password (8+)")}</label><input name="password" type="password" minlength="8" required></div>
    <div><label>${tr("Role")}</label><select name="role"><option value="staff">${tr("staff")}</option><option value="admin">${tr("admin")}</option></select></div><button>${tr("Add user")}</button></form>
    <div class="card tw"><table><tr><th>${tr("User")}</th><th>${tr("Role")}</th><th>${tr("Active")}</th><th>${tr("New password (optional)")}</th><th></th></tr>
    ${us.map((u) => html`<tr><td>${u.username}</td>
      <td><select form="u${u.id}" name="role" style="width:100px"><option value="staff" ${u.role === 'staff' ? raw('selected') : ''}>${tr("staff")}</option><option value="admin" ${u.role === 'admin' ? raw('selected') : ''}>${tr("admin")}</option></select></td>
      <td><select form="u${u.id}" name="active" style="width:90px"><option value="1" ${u.active ? raw('selected') : ''}>${tr("yes")}</option><option value="0" ${u.active ? '' : raw('selected')}>${tr("no")}</option></select></td>
      <td><input form="u${u.id}" name="password" type="password" minlength="8" autocomplete="new-password"></td><td><button form="u${u.id}" class="sec">${tr("Save")}</button></td></tr>`)}</table>${us.map((u) => html`<form id="u${u.id}" method="post" action="/users/${u.id}"></form>`)}</div>`);
  });
  route('POST', '/users', async (c) => {
    const u = c.body.get('username')?.trim(), p = c.body.get('password') || '', r = c.body.get('role') === 'admin' ? 'admin' : 'staff';
    if (!u || p.length < 8) return redirect(c.res, flashTo('/users', tr(tr('Username and 8+ character password required.')), true));
    try { await db.prepare('INSERT INTO users(username,pass_hash,role) VALUES(?,?,?)').run(u, hashPassword(p), r); }
    catch { return redirect(c.res, flashTo('/users', tr(tr('That username already exists.')), true)); }
    redirect(c.res, flashTo('/users', tr(tr('User added.'))));
  });
  route('POST', '/users/:id', async (c) => {
    const id = parseInt(c.params.id), role = c.body.get('role') === 'admin' ? 'admin' : 'staff', active = c.body.get('active') === '0' ? 0 : 1, p = c.body.get('password') || '';
    if (id === c.user.id && (role !== 'admin' || !active)) return redirect(c.res, flashTo('/users', tr(tr("You can't demote or deactivate yourself.")), true));
    if (p && p.length < 8) return redirect(c.res, flashTo('/users', tr(tr('Password must be 8+ characters.')), true));
    await tx(db, async (db) => {
      await db.prepare('UPDATE users SET role=?, active=? WHERE id=?').run(role, active, id);
      if (p) await db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(p), id);
      if (!active || p) await db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    });
    redirect(c.res, flashTo('/users', tr(tr('Saved.'))));
  });

  // ---------- dispatcher ----------
  const server = http.createServer((req, res) => {
    const lc = cookie(req, 'lang');
    const lang = lc === 'en' || lc === 'km' ? lc : DEFAULT_LANG;
    runWithLang(lang, () => handle(req, res));
  });
  const handle = async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const r = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!r) return send(res, 404, layout({ title: tr('Not found'), body: html`<h1>${tr("Not found")}</h1>` }));
      const c = { req, res, url, params: url.pathname.match(r.re).groups || {}, user: await userFor(req), body: null };
      const open = ['/login', '/setup'].includes(url.pathname) || (url.pathname === '/lang' && req.method === 'GET');
      if (!open) {
        if (await needsSetup()) return redirect(res, '/setup');
        if (!c.user) return redirect(res, '/login');
        if (r.role === 'admin' && c.user.role !== 'admin') return send(res, 403, layout({ title: tr('Forbidden'), user: c.user, body: html`<h1>${tr("Admins only")}</h1>` }));
      }
      if (req.method === 'POST') {
        const o = req.headers.origin;
        if (o && new URL(o).host !== req.headers.host) return send(res, 403, 'Bad origin');
        c.body = await readBody(req);
      }
      await r.handler(c);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) send(res, 500, layout({ title: tr('Error'), body: html`<h1>${tr("Something went wrong")}</h1>` }));
    }
  };
  server.on('close', () => db.close());
  return { server, db };
}
