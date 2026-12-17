import express from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import { all, get, run, audit, DB_PATH, db } from './db.js';
import { ensureSeed } from './seed.js';
import { saveVoucher, deleteVoucher, getVoucher, nextNumber, HttpError, VTYPES } from './services/vouchers.js';
import * as R from './services/reports.js';

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret-before-going-live';

ensureSeed();

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

const wrap = (fn) => (req, res, next) => {
  try {
    const out = fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) { next(e); }
};

// ---------- auth ----------
app.post('/api/auth/login', wrap((req) => {
  const { username, password } = req.body || {};
  const u = get('SELECT * FROM users WHERE username = ? AND active = 1', String(username || '').trim());
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) throw new HttpError(401, 'Wrong user name or password');
  audit(u.username, 'login', 'user', u.id);
  const token = jwt.sign({ id: u.id, username: u.username, role: u.role }, JWT_SECRET, { expiresIn: '12h' });
  return { token, user: { id: u.id, username: u.username, full_name: u.full_name, role: u.role } };
}));

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.use('/api', (req, res, next) => {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token;
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Please log in again' });
  }
});
const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Only the owner (admin) can do this' }));

app.get('/api/auth/me', wrap((req) => get('SELECT id, username, full_name, role FROM users WHERE id = ?', req.user.id)));

// ---------- company ----------
const COMPANY_FIELDS = ['name', 'address', 'city', 'state', 'state_code', 'gstin', 'phone', 'email', 'fy_start', 'sale_prefix', 'pos_prefix',
  'receipt_prefix', 'payment_prefix', 'sale_return_prefix', 'purchase_return_prefix', 'bank_details', 'terms', 'loyalty_per_100', 'point_value'];
app.get('/api/company', wrap(() => get('SELECT * FROM company WHERE id = 1')));
app.put('/api/company', adminOnly, wrap((req) => {
  const b = req.body;
  const cols = COMPANY_FIELDS.filter((f) => b[f] !== undefined);
  if (cols.length) run(`UPDATE company SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = 1`, ...cols.map((c) => b[c]));
  audit(req.user.username, 'update', 'company', 1);
  return get('SELECT * FROM company WHERE id = 1');
}));

// ---------- items ----------
const ITEM_FIELDS = ['name', 'barcode', 'category', 'hsn', 'unit', 'alt_unit', 'conversion', 'gst_rate', 'mrp', 'sale_price', 'purchase_price', 'opening_qty', 'min_qty'];
app.get('/api/items', wrap((req) => {
  const { q, barcode, with_stock } = req.query;
  let rows;
  if (barcode) rows = all('SELECT * FROM items WHERE active = 1 AND barcode = ?', barcode);
  else if (q) rows = all("SELECT * FROM items WHERE active = 1 AND (name LIKE ? OR barcode = ? OR hsn LIKE ?) ORDER BY name LIMIT 50", `%${q}%`, q, `${q}%`);
  else rows = all('SELECT * FROM items WHERE active = 1 ORDER BY name');
  if (with_stock) {
    const st = new Map(R.stockReport('1900-01-01', '9999-12-31').map((s) => [s.id, s.cl_qty]));
    rows = rows.map((r) => ({ ...r, stock: st.get(r.id) ?? 0 }));
  }
  return rows;
}));
app.get('/api/items/:id', wrap((req) => {
  const it = get('SELECT * FROM items WHERE id = ?', req.params.id);
  if (!it) throw new HttpError(404, 'Item not found');
  it.stock = R.currentStock(it.id);
  return it;
}));
function itemData(b) {
  if (!String(b.name || '').trim()) throw new HttpError(400, 'Item name is required');
  return ITEM_FIELDS.map((f) => (['name', 'barcode', 'category', 'hsn', 'unit', 'alt_unit'].includes(f) ? String(b[f] ?? '').trim() : Number(b[f]) || 0));
}
app.post('/api/items', wrap((req) => {
  const d = itemData(req.body);
  if (req.body.barcode && get('SELECT id FROM items WHERE barcode = ? AND active = 1', req.body.barcode)) throw new HttpError(400, 'This barcode is already on another item');
  const r = run(`INSERT INTO items (${ITEM_FIELDS.join(', ')}) VALUES (${ITEM_FIELDS.map(() => '?').join(', ')})`, ...d);
  audit(req.user.username, 'create', 'item', Number(r.lastInsertRowid), req.body.name);
  return get('SELECT * FROM items WHERE id = ?', r.lastInsertRowid);
}));
app.put('/api/items/:id', wrap((req) => {
  const d = itemData(req.body);
  if (req.body.barcode && get('SELECT id FROM items WHERE barcode = ? AND active = 1 AND id != ?', req.body.barcode, req.params.id)) throw new HttpError(400, 'This barcode is already on another item');
  run(`UPDATE items SET ${ITEM_FIELDS.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, ...d, req.params.id);
  audit(req.user.username, 'update', 'item', Number(req.params.id), req.body.name);
  return get('SELECT * FROM items WHERE id = ?', req.params.id);
}));
app.delete('/api/items/:id', wrap((req) => {
  const used = get('SELECT COUNT(*) AS c FROM voucher_items WHERE item_id = ?', req.params.id).c;
  if (used) run('UPDATE items SET active = 0 WHERE id = ?', req.params.id);
  else run('DELETE FROM items WHERE id = ?', req.params.id);
  audit(req.user.username, 'delete', 'item', Number(req.params.id));
  return { ok: true };
}));

// ---------- parties / accounts ----------
const PARTY_FIELDS = ['name', 'type', 'gstin', 'state', 'mobile', 'email', 'address', 'opening_balance', 'credit_days', 'credit_limit'];
const PARTY_TYPES = ['customer', 'supplier', 'cash', 'bank', 'expense', 'income'];
app.get('/api/parties', wrap((req) => {
  const { type, q, with_balance } = req.query;
  const types = type ? String(type).split(',') : null;
  let rows = with_balance ? R.balances() : all('SELECT * FROM parties WHERE active = 1 ORDER BY name');
  if (types) rows = rows.filter((r) => types.includes(r.type));
  if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(String(q).toLowerCase()) || (r.mobile || '').includes(q));
  return rows;
}));
app.get('/api/parties/:id', wrap((req) => {
  const p = R.balances().find((x) => x.id === Number(req.params.id));
  if (!p) throw new HttpError(404, 'Party not found');
  return p;
}));
function partyData(b) {
  if (!String(b.name || '').trim()) throw new HttpError(400, 'Name is required');
  if (!PARTY_TYPES.includes(b.type)) throw new HttpError(400, 'Choose a valid account group');
  if (b.gstin && String(b.gstin).trim() && String(b.gstin).trim().length !== 15) throw new HttpError(400, 'GSTIN must be 15 characters');
  return PARTY_FIELDS.map((f) => {
    if (['opening_balance', 'credit_days', 'credit_limit'].includes(f)) return Number(b[f]) || 0;
    const s = String(b[f] ?? '').trim();
    return f === 'gstin' ? s.toUpperCase() : s;
  });
}
app.post('/api/parties', wrap((req) => {
  const r = run(`INSERT INTO parties (${PARTY_FIELDS.join(', ')}) VALUES (${PARTY_FIELDS.map(() => '?').join(', ')})`, ...partyData(req.body));
  audit(req.user.username, 'create', 'party', Number(r.lastInsertRowid), req.body.name);
  return get('SELECT * FROM parties WHERE id = ?', r.lastInsertRowid);
}));
app.put('/api/parties/:id', wrap((req) => {
  run(`UPDATE parties SET ${PARTY_FIELDS.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, ...partyData(req.body), req.params.id);
  audit(req.user.username, 'update', 'party', Number(req.params.id), req.body.name);
  return get('SELECT * FROM parties WHERE id = ?', req.params.id);
}));
app.delete('/api/parties/:id', wrap((req) => {
  const p = get('SELECT * FROM parties WHERE id = ?', req.params.id);
  if (!p) throw new HttpError(404, 'Not found');
  if (p.system) throw new HttpError(400, 'This account is needed by the software and cannot be deleted');
  const used = get('SELECT COUNT(*) AS c FROM vouchers WHERE party_id = ? OR account_id = ?', p.id, p.id).c;
  if (used) run('UPDATE parties SET active = 0 WHERE id = ?', p.id);
  else run('DELETE FROM parties WHERE id = ?', p.id);
  audit(req.user.username, 'delete', 'party', p.id, p.name);
  return { ok: true };
}));

// ---------- vouchers ----------
app.get('/api/vouchers', wrap((req) => {
  const { vtype, from = '1900-01-01', to = '9999-12-31', party_id, is_pos, q } = req.query;
  const where = ['v.date BETWEEN ? AND ?'];
  const p = [from, to];
  if (vtype) { const t = String(vtype).split(','); where.push(`v.vtype IN (${t.map(() => '?').join(',')})`); p.push(...t); }
  if (party_id) { where.push('(v.party_id = ? OR v.account_id = ?)'); p.push(party_id, party_id); }
  if (is_pos !== undefined && is_pos !== '') { where.push('v.is_pos = ?'); p.push(Number(is_pos)); }
  if (q) { where.push('(v.number LIKE ? OR pa.name LIKE ?)'); p.push(`%${q}%`, `%${q}%`); }
  return all(`SELECT v.*, pa.name AS party_name, pa.gstin AS party_gstin, a.name AS account_name
    FROM vouchers v JOIN parties pa ON pa.id = v.party_id LEFT JOIN parties a ON a.id = v.account_id
    WHERE ${where.join(' AND ')} ORDER BY v.date, v.id`, ...p);
}));
app.get('/api/vouchers/next-number', wrap((req) => nextNumber(req.query.vtype, Number(req.query.is_pos || 0))));
app.get('/api/vouchers/nav', wrap((req) => {
  const { vtype, dir, id, is_pos = 0 } = req.query;
  if (!VTYPES.includes(vtype)) throw new HttpError(400, 'Invalid type');
  const base = 'SELECT id FROM vouchers WHERE vtype = ? AND is_pos = ? AND parent_id IS NULL';
  const a = [vtype, Number(is_pos)];
  const cur = Number(id) || 0;
  let row;
  if (dir === 'first') row = get(`${base} ORDER BY id ASC LIMIT 1`, ...a);
  else if (dir === 'last') row = get(`${base} ORDER BY id DESC LIMIT 1`, ...a);
  else if (dir === 'prev') row = cur ? get(`${base} AND id < ? ORDER BY id DESC LIMIT 1`, ...a, cur) : get(`${base} ORDER BY id DESC LIMIT 1`, ...a);
  else if (dir === 'next') row = cur ? get(`${base} AND id > ? ORDER BY id ASC LIMIT 1`, ...a, cur) : null;
  return { id: row?.id || null };
}));
app.get('/api/vouchers/:id', wrap((req) => {
  const v = getVoucher(Number(req.params.id));
  if (!v) throw new HttpError(404, 'Bill not found');
  audit(req.user.username, 'view', v.vtype, v.id, v.number);
  return v;
}));
app.post('/api/vouchers', wrap((req) => saveVoucher(req.body, req.user.username)));
app.put('/api/vouchers/:id', wrap((req) => saveVoucher(req.body, req.user.username, Number(req.params.id))));
app.delete('/api/vouchers/:id', wrap((req) => deleteVoucher(Number(req.params.id), req.user.username)));

// ---------- held bills (POS) ----------
app.get('/api/held-bills', wrap((req) => {
  const { vtype = 'sale', is_pos = 1 } = req.query;
  return all('SELECT * FROM held_bills WHERE vtype = ? AND is_pos = ? ORDER BY id DESC', String(vtype), Number(is_pos)).map((r) => ({
    id: r.id,
    vtype: r.vtype,
    is_pos: r.is_pos,
    party: JSON.parse(r.party_json || 'null'),
    lines: JSON.parse(r.lines_json || '[]'),
    mobile: r.mobile || '',
    total: Number(r.total) || 0,
    created_by: r.created_by || '',
    at: r.created_at,
  }));
}));
app.post('/api/held-bills', wrap((req) => {
  const { vtype = 'sale', is_pos = 1, party = null, lines = [], mobile = '', total = 0 } = req.body || {};
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'Add at least one item before holding');
  const r = run(
    'INSERT INTO held_bills (vtype, is_pos, party_json, lines_json, mobile, total, created_by) VALUES (?,?,?,?,?,?,?)',
    String(vtype), Number(is_pos) ? 1 : 0, JSON.stringify(party), JSON.stringify(lines), String(mobile || ''), Number(total) || 0, req.user.username
  );
  audit(req.user.username, 'hold', String(vtype), Number(r.lastInsertRowid), `${lines.length} items`);
  return { id: Number(r.lastInsertRowid) };
}));
app.delete('/api/held-bills/:id', wrap((req) => {
  const row = get('SELECT id, vtype FROM held_bills WHERE id = ?', Number(req.params.id));
  if (!row) throw new HttpError(404, 'Held bill not found');
  run('DELETE FROM held_bills WHERE id = ?', row.id);
  audit(req.user.username, 'recall', row.vtype, row.id);
  return { ok: true };
}));

// ---------- reports ----------
const fy = () => {
  const c = get('SELECT fy_start FROM company WHERE id = 1');
  return c?.fy_start || `${R.today().slice(0, 4)}-04-01`;
};
const range = (q) => ({ from: q.from || fy(), to: q.to || R.today() });

app.get('/api/reports/dashboard', wrap(() => R.dashboard()));
app.get('/api/reports/stock', wrap((req) => { const { from, to } = range(req.query); return R.stockReport(from, to); }));
app.get('/api/reports/ledger', wrap((req) => {
  const { from, to } = range(req.query);
  const l = R.ledger(Number(req.query.party_id), from, to);
  if (!l) throw new HttpError(404, 'Select an account');
  return l;
}));
app.get('/api/reports/outstanding', wrap((req) => {
  const type = req.query.type === 'payable' ? 'supplier' : 'customer';
  const rows = R.balances({ type, upto: req.query.to });
  const od = new Map(R.overdueParties(req.query.to || R.today()).map((o) => [o.id, o]));
  return rows.filter((r) => Math.abs(r.balance) > 0.5).map((r) => ({ ...r, ...(od.get(r.id) ? { days: od.get(r.id).days, overdue_by: od.get(r.id).overdue_by, oldest_bill: od.get(r.id).oldest_bill } : {}) }));
}));
app.get('/api/reports/balances', wrap((req) => R.balances({ upto: req.query.to })));
app.get('/api/reports/gst/:kind', wrap((req) => { const { from, to } = range(req.query); return R.gst(req.params.kind, from, to); }));
app.get('/api/reports/profit', wrap((req) => { const { from, to } = range(req.query); return R.profit(from, to); }));
app.get('/api/reports/insights', wrap((req) => { const { from, to } = range(req.query); return R.insights(from, to); }));
app.get('/api/reports/item-history/:id', wrap((req) => all(`SELECT v.id, v.date, v.vtype, v.number, p.name AS party_name, vi.qty, vi.free, vi.rate, vi.total
  FROM voucher_items vi JOIN vouchers v ON v.id = vi.voucher_id JOIN parties p ON p.id = v.party_id WHERE vi.item_id = ? ORDER BY v.date DESC, v.id DESC LIMIT 100`, req.params.id)));

// ---------- users / audit / backup ----------
app.get('/api/users', adminOnly, wrap(() => all('SELECT id, username, full_name, role, active, created_at FROM users ORDER BY id')));
app.post('/api/users', adminOnly, wrap((req) => {
  const { username, password, full_name = '', role = 'staff' } = req.body;
  if (!username || !password || password.length < 4) throw new HttpError(400, 'User name and a password of 4+ characters are required');
  if (get('SELECT id FROM users WHERE username = ?', username)) throw new HttpError(400, 'User name already taken');
  const r = run('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)', username.trim(), bcrypt.hashSync(password, 10), full_name, role === 'admin' ? 'admin' : 'staff');
  audit(req.user.username, 'create', 'user', Number(r.lastInsertRowid), username);
  return { id: Number(r.lastInsertRowid) };
}));
app.put('/api/users/:id', adminOnly, wrap((req) => {
  const { password, full_name, role, active } = req.body;
  const u = get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!u) throw new HttpError(404, 'User not found');
  if (password) run('UPDATE users SET password_hash = ? WHERE id = ?', bcrypt.hashSync(password, 10), u.id);
  run('UPDATE users SET full_name = ?, role = ?, active = ? WHERE id = ?', full_name ?? u.full_name, role ?? u.role, active ?? u.active, u.id);
  audit(req.user.username, 'update', 'user', u.id, u.username);
  return { ok: true };
}));
app.put('/api/me/password', wrap((req) => {
  const { old_password, new_password } = req.body;
  const u = get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!bcrypt.compareSync(String(old_password || ''), u.password_hash)) throw new HttpError(400, 'Old password is wrong');
  if (!new_password || new_password.length < 4) throw new HttpError(400, 'New password must be 4+ characters');
  run('UPDATE users SET password_hash = ? WHERE id = ?', bcrypt.hashSync(new_password, 10), u.id);
  return { ok: true };
}));
app.get('/api/audit', adminOnly, wrap((req) => all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', Number(req.query.limit) || 300)));
app.get('/api/backup', adminOnly, (req, res) => {
  db.exec('PRAGMA wal_checkpoint(FULL)');
  audit(req.user.username, 'backup', 'company', 1);
  res.download(DB_PATH, `backup-${R.today()}.db`);
});

// ---------- errors ----------
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Something went wrong on the server' : err.message });
});

if (!fs.existsSync(DB_PATH)) console.warn('Database file missing');
app.listen(PORT, () => console.log(`Backend running on http://localhost:${PORT}`));
