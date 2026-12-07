import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './shop.js';
import { parseMoney, createSale, voidSale, ValidationError } from './db.js';

let dir, app, base;
const jar = {};
const call = async (who, method, path, form, opts = {}) => {
  const r = await fetch(base + path, { method, redirect: 'manual', headers: { cookie: (jar[who] || '') + (opts.km ? '; lang=km' : '; lang=en'), 'content-type': 'application/x-www-form-urlencoded' }, body: form ? new URLSearchParams(form) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0];
  return { status: r.status, loc: r.headers.get('location'), text: await r.text() };
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tv-'));
  app = createApp(join(dir, 't.db'));
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + app.server.address().port;
});
after(() => { app.server.close(); rmSync(dir, { recursive: true }); });

test('parseMoney', () => {
  assert.equal(parseMoney('12.5'), 1250); assert.equal(parseMoney('0'), 0);
  assert.equal(parseMoney('-1'), null); assert.equal(parseMoney('1.234'), null); assert.equal(parseMoney(''), null);
});

test('setup, roles and sale flow', async () => {
  assert.equal((await call('a', 'GET', '/')).loc, '/setup');
  assert.equal((await call('a', 'POST', '/setup', { username: 'boss', password: 'password1' })).status, 303);
  await call('a', 'POST', '/catalog', { brand: 'Sony', model: 'X90', size: '55', price: '799.99' });
  await call('a', 'POST', '/users', { username: 'amy', password: 'password2', role: 'staff' });
  await call('s', 'POST', '/login', { username: 'amy', password: 'password2' });

  assert.equal((await call('s', 'GET', '/reports')).status, 403);
  assert.equal((await call('s', 'GET', '/export.csv')).status, 403);

  const sale = (serials, extra = {}) => call('s', 'POST', '/sales/new', { phone: '012345678', name: 'Bob', method: 'cash', paid: '1', tv_id: '1', qty: '2', unit: '799.99', discount: '10', serials, ...extra });
  let r = await sale('SN1\nSN2');
  assert.equal(r.status, 303, r.text.slice(0, 300));
  const id = r.loc.match(/sales\/(\d+)/)[1];
  assert.match((await call('s', 'GET', `/sales/${id}`)).text, /\$1,589\.98/);

  assert.match((await sale('SN3\nSN4\nSN5')).text, /at most 2 serial/);
  assert.match((await sale('sn1\nSN9')).text, /already sold in sale #1/);
  assert.match((await sale('A\nA')).text, /entered twice/);

  assert.equal((await call('s', 'POST', `/sales/${id}/void`, { reason: 'x' })).status, 403);
  assert.match((await call('a', 'POST', `/sales/${id}/void`, { reason: '' })).loc, /err=/);
  assert.match((await call('a', 'POST', `/sales/${id}/void`, { reason: 'wrong customer' })).loc, /ok=/);
  assert.equal((await sale('SN1\nSN2')).status, 303, 'serials reusable after void');

  const rep = (await call('a', 'GET', '/reports')).text;
  assert.match(rep, /\$1,589\.98/); assert.doesNotMatch(rep, /\$3,179\.96/);
  const csv = (await call('a', 'GET', '/export.csv')).text;
  assert.match(csv, /VOID/); assert.equal(csv.split('\r\n').length, 3);
  assert.match((await call('s', 'GET', '/?q=SN9')).text, /No sales found/);
});

test('XSS is escaped and 404 works', async () => {
  await call('s', 'POST', '/sales/new', { phone: '099999999', name: '<script>alert(1)</script>', method: 'QR', paid: '0', tv_id: '1', qty: '1', unit: '1', discount: '0', serials: 'XSS1' });
  const list = (await call('s', 'GET', '/')).text;
  assert.doesNotMatch(list, /<script>alert/); assert.match(list, /&lt;script&gt;/);
  assert.equal((await call('s', 'GET', '/sales/999')).status, 404);
});

test('catalog model is optional', async () => {
  const r = await call('a', 'POST', '/catalog', { brand: 'LG', model: '', size: '43', price: '300' });
  assert.match(r.loc, /ok=/);
  assert.match((await call('a', 'GET', '/catalog')).text, /LG 43&quot;/);
});

test('sales list shows total excluding voided', async () => {
  const list = (await call('a', 'GET', '/')).text;
  assert.match(list, /Total \(\d+ sales?, voided excluded\)/);
  assert.match((await call('a', 'GET', '/?q=nomatch-zzz')).text, /Total \(0 sales, voided excluded\)<\/b><\/td><td class="n"><b>\$0\.00/);
});

test('sales list has summary cards', async () => {
  assert.match((await call('a', 'GET', '/')).text, /Total paid amount/);
});

test('boost spending', async () => {
  assert.equal((await call('s', 'GET', '/boost')).status, 403);
  assert.equal((await call('s', 'POST', '/boost', { date: '2026-12-01', amount: '5' })).status, 403);
  assert.match((await call('a', 'POST', '/boost', { date: '2026-12-01', note: 'rent', amount: '150.50' })).loc, /ok=/);
  assert.match((await call('a', 'POST', '/boost', { date: '2026-12-01', amount: 'abc' })).loc, /err=/);
  assert.match((await call('a', 'GET', '/boost')).text, /\$150\.50/);
  assert.match((await call('a', 'GET', '/')).text, /Boost spending[\s\S]*\$150\.50/);
  assert.doesNotMatch((await call('s', 'GET', '/')).text, /Boost spending/);
  assert.match((await call('a', 'GET', '/?from=2027-01-01')).text, /Boost spending[\s\S]*\$0\.00/);
});

test('monthly profit', async () => {
  // seed: paid sales this month minus boost spending this month
  const m = new Date().toLocaleDateString('en-CA');
  await call('a', 'POST', '/boost', { date: m, note: 'p', amount: '10' });
  const home = (await call('a', 'GET', '/')).text;
  assert.match(home, /Monthly profit \(\d{4}-\d\d\)/);
  assert.doesNotMatch((await call('s', 'GET', '/')).text, /Monthly profit/);
  const rep = (await call('a', 'GET', '/reports')).text;
  assert.match(rep, /<th class="n">Profit<\/th>/);
});

test('khmer default, english toggle, every tr() key has a translation', async () => {
  const km = (await call('a', 'GET', '/', undefined, { km: true })).text;
  assert.match(km, /<html lang="km">/); assert.match(km, /ការលក់/); assert.doesNotMatch(km, />Sales</);
  assert.match((await call('a', 'GET', '/sales/new', undefined, { km: true })).text, /លេខស៊េរី/);
  const r = await fetch(base + '/lang?set=en', { redirect: 'manual' });
  assert.match(r.headers.get('set-cookie'), /lang=en/);
  assert.match((await call('a', 'GET', '/')).text, /<html lang="en">/);
  // Khmer validation error
  const bad = await call('s', 'POST', '/sales/new', { phone: '1', name: 'x', method: 'cash', paid: '1', tv_id: '1', qty: '1', unit: '1', discount: '0', serials: 'Q1' }, { km: true });
  assert.match(bad.text, /ទូរស័ព្ទ/);
  // static check: every English key used with tr() exists in km.js
  const { readFileSync } = await import('node:fs');
  const { KM } = await import('./km.js');
  const missing = new Set();
  for (const f of ['shop.js', 'views.js', 'db.js']) {
    const src = readFileSync(new URL('./' + f, import.meta.url), 'utf8');
    for (const m of src.matchAll(/\btr\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g)) { const k = (m[1] ?? m[2]).replace(/\\'/g, "'"); if (!(k in KM)) missing.add(f + ': ' + k); }
  }
  // db.js throws use ValidationError('..') templates
  const dbsrc = readFileSync(new URL('./db.js', import.meta.url), 'utf8');
  for (const m of dbsrc.matchAll(/ValidationError\('((?:[^'\\]|\\.)*)'/g)) if (!(m[1] in KM)) missing.add('db: ' + m[1]);
  for (const m of dbsrc.matchAll(/ValidationError\(\s*'([^']*)'/g)) if (!(m[1] in KM)) missing.add('db: ' + m[1]);
  assert.deepEqual([...missing], []);
});

test('date range picker keeps from/to as hidden inputs', async () => {
  const h = (await call('a', 'GET', '/?from=2026-01-01&to=2026-01-31')).text;
  assert.match(h, /id="rp"/); assert.match(h, /name="from" value="2026-01-01"/); assert.match(h, /name="to" value="2026-01-31"/);
  assert.match(h, /2026-01-01 → 2026-01-31/);
  assert.match((await call('a', 'GET', '/', undefined, { km: true })).text, /ជ្រើសរើសចន្លោះ/);
});

test('serial numbers are optional', async () => {
  const r = await call('s', 'POST', '/sales/new', { phone: '055555555', name: 'NoSerial', method: 'cash', paid: '1', tv_id: '1', qty: '2', unit: '10', discount: '0', serials: '' });
  assert.equal(r.status, 303, r.text.slice(0, 200));
  const sale = (await call('s', 'GET', r.loc.replace(/\?.*/, ''))).text;
  assert.match(sale, /\$20\.00/);
  const r2 = await call('s', 'POST', '/sales/new', { phone: '055555555', name: 'NoSerial', method: 'cash', paid: '1', tv_id: '1', qty: '2', unit: '10', discount: '0', serials: 'ONLY1' });
  assert.equal(r2.status, 303);
});

test('reports use a date range', async () => {
  const rep = (await call('a', 'GET', '/reports?from=2000-01-01&to=2000-01-31')).text;
  assert.match(rep, /id="rp"/); assert.match(rep, /2000-01-01 → 2000-01-31/); assert.match(rep, /No sales in this range/);
  const all = (await call('a', 'GET', '/reports?from=2000-01-01&to=2100-01-01')).text;
  assert.doesNotMatch(all, /No sales in this range/);
  assert.match((await call('a', 'GET', '/reports?month=2000-02')).text, /2000-02-01 → 2000-02-29/);
  assert.match((await call('a', 'GET', '/reports')).text, /id="rp"/);
});

test('sale detail has a Home button', async () => {
  assert.match((await call('a', 'GET', '/sales/1')).text, /<a class="btn" href="\/">Home<\/a>/);
});

test('receipt layout', async () => {
  const r = (await call('a', 'GET', '/sales/1/receipt')).text;
  assert.match(r, /Smart Tv Cambodia/); assert.doesNotMatch(r, /Receipt #1<\/h1>/);
  assert.match(r, /No\. 000001/); assert.match(r, /Subtotal/); assert.match(r, /Seller signature/);
  assert.match((await call('a', 'GET', '/sales/1/receipt', undefined, { km: true })).text, /ហត្ថលេខាអ្នកលក់/);
});

test('receipt shows shop address, and omits the phone line while unset', async () => {
  const r = (await call('a', 'GET', '/sales/1/receipt')).text;
  assert.match(r, /<div class="rc-contact">Phnom Penh, Cambodia<\/div>/);
  assert.doesNotMatch(r, /Tel:/);
});

test('print button sits after the receipt, not in the top bar', async () => {
  const r = (await call('a', 'GET', '/sales/1/receipt')).text;
  assert.ok(r.indexOf('Thank you for your purchase!') < r.indexOf('onclick="print()"'));
  assert.equal(r.split('onclick="print()"').length - 1, 1);
});

test('remaining balance for boost', async () => {
  assert.match((await call('a', 'GET', '/')).text, /Remaining balance for boost[\s\S]*Boost total price not set/);
  assert.equal((await call('s', 'POST', '/boost/deposit', { total: '1000' })).status, 403);
  assert.match((await call('a', 'POST', '/boost/deposit', { total: 'abc' })).loc, /err=/);
  assert.match((await call('a', 'POST', '/boost/deposit', { total: '1000' })).loc, /ok=/);
  const spent = (await app.db.prepare('SELECT coalesce(sum(amount_cents),0) t FROM boost_spends').get()).t;
  const exp = '$' + ((100000 - spent) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
  const home = (await call('a', 'GET', '/')).text;
  assert.ok(home.includes(exp), 'expected ' + exp);
  assert.match(home, /Boost total price \$1,000\.00/);
  assert.doesNotMatch((await call('s', 'GET', '/')).text, /Remaining balance for boost/);
  await call('a', 'POST', '/boost/deposit', { total: '50' });
  assert.match((await call('a', 'GET', '/')).text, /Boost total price \$1,050\.00/);
});

test('boost spending amount can be edited (admin only), entries cannot be deleted', async () => {
  const page = (await call('a', 'GET', '/boost')).text;
  assert.doesNotMatch(page, /\/delete/); assert.doesNotMatch(page, /Delete/);
  const id = (await app.db.prepare('SELECT id FROM boost_spends ORDER BY id LIMIT 1').get()).id;
  assert.match(page, new RegExp('action="/boost/' + id + '"'));
  assert.equal((await call('s', 'POST', '/boost/' + id, { amount: '1' })).status, 403);
  assert.match((await call('a', 'POST', '/boost/' + id, { amount: 'abc' })).loc, /err=/);
  assert.match((await call('a', 'POST', '/boost/' + id, { amount: '12.34' })).loc, /ok=/);
  assert.equal((await app.db.prepare('SELECT amount_cents a FROM boost_spends WHERE id=?').get(id)).a, 1234);
  for (const m of ['POST', 'PUT', 'DELETE']) assert.equal((await call('a', m, '/boost/1/delete')).status, 404);
});

test('boost spending card is display-only (no manage link)', async () => {
  const home = (await call('a', 'GET', '/')).text;
  const card = home.split('Boost spending')[1].split('</div>')[0];
  assert.doesNotMatch(card, /manage|href/);
});

test('boost page heading', async () => {
  const p = (await call('a', 'GET', '/boost')).text;
  assert.match(p, /<h1>Boost management<\/h1>/); assert.match(p, /<title>Boost management/);
});
