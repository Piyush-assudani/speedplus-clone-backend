import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
export const DB_PATH = path.join(dataDir, 'app.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS company (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  address TEXT DEFAULT '',
  city TEXT DEFAULT '',
  state TEXT DEFAULT '',
  state_code TEXT DEFAULT '',
  gstin TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  fy_start TEXT NOT NULL,
  sale_prefix TEXT DEFAULT 'INV/',
  pos_prefix TEXT DEFAULT 'POS/',
  receipt_prefix TEXT DEFAULT 'RC/',
  payment_prefix TEXT DEFAULT 'PY/',
  sale_return_prefix TEXT DEFAULT 'SR/',
  purchase_return_prefix TEXT DEFAULT 'PR/',
  bank_details TEXT DEFAULT '',
  terms TEXT DEFAULT '',
  loyalty_per_100 REAL DEFAULT 1,
  point_value REAL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'staff',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  barcode TEXT DEFAULT '',
  category TEXT DEFAULT '',
  hsn TEXT DEFAULT '',
  unit TEXT DEFAULT 'Pcs.',
  alt_unit TEXT DEFAULT '',
  conversion REAL DEFAULT 1,
  gst_rate REAL DEFAULT 0,
  mrp REAL DEFAULT 0,
  sale_price REAL DEFAULT 0,
  purchase_price REAL DEFAULT 0,
  opening_qty REAL DEFAULT 0,
  min_qty REAL DEFAULT 0,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_items_barcode ON items(barcode);

CREATE TABLE IF NOT EXISTS parties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'customer', -- customer | supplier | cash | bank | expense | income
  gstin TEXT DEFAULT '',
  state TEXT DEFAULT '',
  mobile TEXT DEFAULT '',
  email TEXT DEFAULT '',
  address TEXT DEFAULT '',
  opening_balance REAL DEFAULT 0, -- positive = Dr, negative = Cr
  credit_days INTEGER DEFAULT 0,
  credit_limit REAL DEFAULT 0,
  loyalty_points REAL DEFAULT 0,
  system INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vtype TEXT NOT NULL, -- sale | purchase | sale_return | purchase_return | receipt | payment
  is_pos INTEGER DEFAULT 0,
  seq INTEGER DEFAULT 0,
  number TEXT NOT NULL,
  date TEXT NOT NULL,
  party_id INTEGER NOT NULL REFERENCES parties(id),
  account_id INTEGER REFERENCES parties(id),
  parent_id INTEGER REFERENCES vouchers(id) ON DELETE CASCADE,
  terms TEXT DEFAULT 'credit',
  due_date TEXT,
  mode TEXT DEFAULT '',
  ref_no TEXT DEFAULT '',
  customer_mobile TEXT DEFAULT '',
  inter_state INTEGER DEFAULT 0,
  narration TEXT DEFAULT '',
  qty REAL DEFAULT 0,
  basic REAL DEFAULT 0,
  discount REAL DEFAULT 0,
  add_discount REAL DEFAULT 0,
  taxable REAL DEFAULT 0,
  tax REAL DEFAULT 0,
  charges REAL DEFAULT 0,
  round_off REAL DEFAULT 0,
  total REAL DEFAULT 0,
  payment_json TEXT DEFAULT '',
  points_earned REAL DEFAULT 0,
  points_redeemed REAL DEFAULT 0,
  created_by TEXT DEFAULT '',
  updated_by TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_vouchers_type_date ON vouchers(vtype, date);
CREATE INDEX IF NOT EXISTS idx_vouchers_party ON vouchers(party_id);
CREATE INDEX IF NOT EXISTS idx_vouchers_account ON vouchers(account_id);

CREATE TABLE IF NOT EXISTS voucher_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL DEFAULT 0,
  free REAL DEFAULT 0,
  rate REAL DEFAULT 0,
  basic REAL DEFAULT 0,
  disc_pct REAL DEFAULT 0,
  disc_amt REAL DEFAULT 0,
  taxable REAL DEFAULT 0,
  tax_rate REAL DEFAULT 0,
  tax REAL DEFAULT 0,
  total REAL DEFAULT 0,
  mrp REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_vi_voucher ON voucher_items(voucher_id);
CREATE INDEX IF NOT EXISTS idx_vi_item ON voucher_items(item_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT DEFAULT (datetime('now','localtime')),
  username TEXT,
  action TEXT,
  entity TEXT,
  entity_id INTEGER,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS held_bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vtype TEXT NOT NULL,
  is_pos INTEGER NOT NULL DEFAULT 1,
  party_json TEXT DEFAULT '{}',
  lines_json TEXT NOT NULL DEFAULT '[]',
  mobile TEXT DEFAULT '',
  total REAL DEFAULT 0,
  created_by TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
`);

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export function audit(username, action, entity, entityId, detail = '') {
  run('INSERT INTO audit_log (username, action, entity, entity_id, detail) VALUES (?,?,?,?,?)',
    username || 'system', action, entity, entityId ?? null, detail);
}
