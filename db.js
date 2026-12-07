import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

// Shop-local "now". Serverless hosts run in UTC, so offset explicitly there (override with SHOP_UTC_OFFSET, e.g. '+7 hours').
const NOW = process.env.SHOP_UTC_OFFSET ? `datetime('now','${process.env.SHOP_UTC_OFFSET}')` : process.env.VERCEL ? "datetime('now','+7 hours')" : "datetime('now','localtime')";

export const METHODS = ['cash', 'bank transfer', 'card', 'QR'];

const SCHEMA = () => `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('staff','admin')),
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS customers(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS tvs(
  id INTEGER PRIMARY KEY, brand TEXT NOT NULL, model TEXT NOT NULL,
  size_inch INTEGER NOT NULL, price_cents INTEGER NOT NULL CHECK(price_cents>=0),
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sales(
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  method TEXT NOT NULL, paid INTEGER NOT NULL, total_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (${NOW}),
  void_reason TEXT, voided_at TEXT, voided_by INTEGER REFERENCES users(id));
CREATE TABLE IF NOT EXISTS sale_items(
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id),
  tv_id INTEGER NOT NULL REFERENCES tvs(id), label TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK(qty>0), unit_cents INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS serials(
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES sale_items(id),
  sale_id INTEGER NOT NULL REFERENCES sales(id), serial TEXT NOT NULL COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS boost_spends(
  id INTEGER PRIMARY KEY, spent_on TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL CHECK(amount_cents>=0), user_id INTEGER NOT NULL REFERENCES users(id));
CREATE INDEX IF NOT EXISTS idx_serials ON serials(serial);
CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
`;

export const tvLabel = (t) => [t.brand, t.model, `${t.size_inch}"`].filter(Boolean).join(' ');

export class ValidationError extends Error {
  /** tpl: English template with {0}.. placeholders (translated at render time via tr()). */
  constructor(tpl, ...args) { super(tpl.replace(/\{(\d+)\}/g, (_, i) => args[i])); this.tpl = tpl; this.args = args; }
}

/**
 * Async SQLite-compatible store on libSQL. `url` is a local file path (dev/tests) or a libsql:// / https:// Turso URL.
 * db.prepare(sql).get/all/run(...args) return promises; db.transaction(fn) hands fn a db-like object bound to the transaction.
 */
export function openDb(url, authToken) {
  const remote = /^(libsql|https?|wss?):/.test(url);
  const target = remote || url.startsWith('file:') ? url : 'file:' + url;
  let client;
  const ready = (async () => {
    // Literal specifiers so serverless bundlers can trace them.
    const { createClient } = remote ? await import('@libsql/client/web') : await import('@libsql/client');
    client = createClient({ url: target, authToken });
    if (!remote) await client.execute('PRAGMA foreign_keys=ON');
    const has = async (n) => (await client.execute({ sql: "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", args: [n] })).rows.length > 0;
    // Migrate legacy "booth" naming to "boost".
    if (await has('booth_spends') && !(await has('boost_spends'))) await client.execute('ALTER TABLE booth_spends RENAME TO boost_spends');
    if (await has('settings')) await client.execute("UPDATE OR IGNORE settings SET key='boost_total_cents' WHERE key='booth_total_cents'");
    await client.executeMultiple(SCHEMA());
  })();
  ready.catch(() => {}); // surfaced to callers by their own await
  const rowsOf = (rs) => rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])));
  const bind = (exec) => ({
    prepare: (sql) => ({
      get: async (...args) => rowsOf(await exec(sql, args))[0],
      all: async (...args) => rowsOf(await exec(sql, args)),
      run: async (...args) => { const r = await exec(sql, args); return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid }; },
    }),
  });
  return {
    ...bind(async (sql, args) => { await ready; return client.execute({ sql, args }); }),
    ready,
    close: () => client?.close(),
    async transaction(fn) {
      await ready;
      const t = await client.transaction('write');
      try { const r = await fn(bind((sql, args) => t.execute({ sql, args }))); await t.commit(); return r; }
      catch (e) { await t.rollback().catch(() => {}); throw e; }
      finally { t.close(); }
    },
  };
}

export const tx = (db, fn) => db.transaction(fn);

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return salt.toString('hex') + ':' + scryptSync(pw, salt, 64).toString('hex');
}
export function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const a = Buffer.from(hash, 'hex');
  const b = scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** "12.50" -> 1250. Returns null when invalid. */
export function parseMoney(s) {
  s = String(s ?? '').trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100);
}
export const money = (c) => (c < 0 ? '-$' : '$') + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const lineTotal = (it) => it.qty * it.unit_cents - it.discount_cents;

/**
 * input: {userId, customer:{name,phone,address,email}, method, paid,
 *         items:[{tv_id, qty, unit_cents, discount_cents, serials:[..]}]}
 */
export async function createSale(db, input) {
  const c = input.customer;
  const name = (c.name || '').trim(), phone = (c.phone || '').trim();
  if (!name) throw new ValidationError('Customer name is required.');
  if (!/^[0-9+\-() ]{6,20}$/.test(phone)) throw new ValidationError('Enter a valid customer phone number.');
  if (!METHODS.includes(input.method)) throw new ValidationError('Choose a payment method.');
  if (!input.items.length) throw new ValidationError('Add at least one TV.');

  return tx(db, async (db) => {
    const seen = new Set();
    const items = [];
    for (const [i, it] of input.items.entries()) {
      const n = i + 1;
      const tv = await db.prepare('SELECT * FROM tvs WHERE id=? AND active=1').get(it.tv_id);
      if (!tv) throw new ValidationError('Line {0}: choose a TV model.', n);
      if (!Number.isInteger(it.qty) || it.qty < 1 || it.qty > 100) throw new ValidationError('Line {0}: quantity must be 1-100.', n);
      if (it.unit_cents == null) throw new ValidationError('Line {0}: invalid price.', n);
      if (it.discount_cents == null) throw new ValidationError('Line {0}: invalid discount.', n);
      if (it.discount_cents > it.qty * it.unit_cents) throw new ValidationError('Line {0}: discount exceeds line total.', n);
      const serials = it.serials.map((s) => s.trim().toUpperCase()).filter(Boolean);
      if (serials.length > it.qty) throw new ValidationError('Line {0}: enter at most {1} serial number(s), one per line (got {2}).', n, it.qty, serials.length);
      for (const s of serials) {
        if (s.length > 40) throw new ValidationError('Line {0}: serial "{1}…" is too long.', n, s.slice(0, 12));
        if (seen.has(s)) throw new ValidationError('Serial {0} is entered twice.', s);
        seen.add(s);
        const dup = await db.prepare(`SELECT sa.id FROM serials s JOIN sales sa ON sa.id=s.sale_id
          WHERE s.serial=? AND sa.voided_at IS NULL`).get(s);
        if (dup) throw new ValidationError('Serial {0} was already sold in sale #{1}.', s, dup.id);
      }
      items.push({ tv, qty: it.qty, unit_cents: it.unit_cents, discount_cents: it.discount_cents, serials });
    }

    const existing = await db.prepare('SELECT * FROM customers WHERE phone=?').get(phone);
    let customerId;
    if (existing) {
      customerId = existing.id;
      await db.prepare('UPDATE customers SET name=?, address=CASE WHEN ?<>\'\' THEN ? ELSE address END, email=CASE WHEN ?<>\'\' THEN ? ELSE email END WHERE id=?')
        .run(name, c.address || '', c.address || '', c.email || '', c.email || '', customerId);
    } else {
      customerId = Number((await db.prepare('INSERT INTO customers(name,phone,address,email) VALUES(?,?,?,?)')
        .run(name, phone, (c.address || '').trim(), (c.email || '').trim())).lastInsertRowid);
    }

    const total = items.reduce((t, it) => t + lineTotal(it), 0);
    const saleId = Number((await db.prepare('INSERT INTO sales(customer_id,user_id,method,paid,total_cents) VALUES(?,?,?,?,?)')
      .run(customerId, input.userId, input.method, input.paid ? 1 : 0, total)).lastInsertRowid);
    for (const it of items) {
      const itemId = Number((await db.prepare('INSERT INTO sale_items(sale_id,tv_id,label,qty,unit_cents,discount_cents) VALUES(?,?,?,?,?,?)')
        .run(saleId, it.tv.id, tvLabel(it.tv), it.qty, it.unit_cents, it.discount_cents)).lastInsertRowid);
      for (const s of it.serials) await db.prepare('INSERT INTO serials(item_id,sale_id,serial) VALUES(?,?,?)').run(itemId, saleId, s);
    }
    return saleId;
  });
}

export async function voidSale(db, saleId, userId, reason) {
  reason = (reason || '').trim();
  if (!reason) throw new ValidationError('A void reason is required.');
  const r = await db.prepare(`UPDATE sales SET void_reason=?, voided_at=${NOW}, voided_by=?
    WHERE id=? AND voided_at IS NULL`).run(reason, userId, saleId);
  if (!r.changes) throw new ValidationError('Sale not found or already void.');
}
