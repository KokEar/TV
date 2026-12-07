import { DatabaseSync } from 'node:sqlite';
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const METHODS = ['cash', 'bank transfer', 'card', 'QR'];

const SCHEMA = `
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
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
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

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  // Migrate legacy "booth" naming to "boost".
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='booth_spends'").get()
    && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='boost_spends'").get()) db.exec('ALTER TABLE booth_spends RENAME TO boost_spends');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get()) db.exec("UPDATE OR IGNORE settings SET key='boost_total_cents' WHERE key='booth_total_cents'");
  db.exec(SCHEMA);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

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
export function createSale(db, input) {
  const c = input.customer;
  const name = (c.name || '').trim(), phone = (c.phone || '').trim();
  if (!name) throw new ValidationError('Customer name is required.');
  if (!/^[0-9+\-() ]{6,20}$/.test(phone)) throw new ValidationError('Enter a valid customer phone number.');
  if (!METHODS.includes(input.method)) throw new ValidationError('Choose a payment method.');
  if (!input.items.length) throw new ValidationError('Add at least one TV.');

  return tx(db, () => {
    const seen = new Set();
    const items = input.items.map((it, i) => {
      const n = i + 1;
      const tv = db.prepare('SELECT * FROM tvs WHERE id=? AND active=1').get(it.tv_id);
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
        const dup = db.prepare(`SELECT sa.id FROM serials s JOIN sales sa ON sa.id=s.sale_id
          WHERE s.serial=? AND sa.voided_at IS NULL`).get(s);
        if (dup) throw new ValidationError('Serial {0} was already sold in sale #{1}.', s, dup.id);
      }
      return { tv, qty: it.qty, unit_cents: it.unit_cents, discount_cents: it.discount_cents, serials };
    });

    const existing = db.prepare('SELECT * FROM customers WHERE phone=?').get(phone);
    let customerId;
    if (existing) {
      customerId = existing.id;
      db.prepare('UPDATE customers SET name=?, address=CASE WHEN ?<>\'\' THEN ? ELSE address END, email=CASE WHEN ?<>\'\' THEN ? ELSE email END WHERE id=?')
        .run(name, c.address || '', c.address || '', c.email || '', c.email || '', customerId);
    } else {
      customerId = Number(db.prepare('INSERT INTO customers(name,phone,address,email) VALUES(?,?,?,?)')
        .run(name, phone, (c.address || '').trim(), (c.email || '').trim()).lastInsertRowid);
    }

    const total = items.reduce((t, it) => t + lineTotal(it), 0);
    const saleId = Number(db.prepare('INSERT INTO sales(customer_id,user_id,method,paid,total_cents) VALUES(?,?,?,?,?)')
      .run(customerId, input.userId, input.method, input.paid ? 1 : 0, total).lastInsertRowid);
    for (const it of items) {
      const itemId = Number(db.prepare('INSERT INTO sale_items(sale_id,tv_id,label,qty,unit_cents,discount_cents) VALUES(?,?,?,?,?,?)')
        .run(saleId, it.tv.id, tvLabel(it.tv), it.qty, it.unit_cents, it.discount_cents).lastInsertRowid);
      for (const s of it.serials) db.prepare('INSERT INTO serials(item_id,sale_id,serial) VALUES(?,?,?)').run(itemId, saleId, s);
    }
    return saleId;
  });
}

export function voidSale(db, saleId, userId, reason) {
  reason = (reason || '').trim();
  if (!reason) throw new ValidationError('A void reason is required.');
  const r = db.prepare(`UPDATE sales SET void_reason=?, voided_at=datetime('now','localtime'), voided_by=?
    WHERE id=? AND voided_at IS NULL`).run(reason, userId, saleId);
  if (!r.changes) throw new ValidationError('Sale not found or already void.');
}
