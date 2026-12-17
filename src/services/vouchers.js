import { db, all, get, run, tx, audit } from '../db.js';

export const ITEM_VTYPES = ['sale', 'purchase', 'sale_return', 'purchase_return'];
export const CASH_VTYPES = ['receipt', 'payment'];
export const VTYPES = [...ITEM_VTYPES, ...CASH_VTYPES];

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (n) => Number(n) || 0;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function prefixFor(vtype, isPos) {
  const c = get('SELECT * FROM company WHERE id = 1');
  if (vtype === 'sale') return isPos ? c.pos_prefix : c.sale_prefix;
  return {
    receipt: c.receipt_prefix,
    payment: c.payment_prefix,
    sale_return: c.sale_return_prefix,
    purchase_return: c.purchase_return_prefix,
    purchase: 'PUR/',
  }[vtype] || '';
}

export function nextNumber(vtype, isPos = 0) {
  const row = get('SELECT MAX(seq) AS m FROM vouchers WHERE vtype = ? AND is_pos = ?', vtype, isPos ? 1 : 0);
  const seq = (row?.m || 0) + 1;
  return { seq, number: `${prefixFor(vtype, isPos)}${String(seq).padStart(3, '0')}` };
}

/** Server-side calculation: the client's totals are never trusted. */
export function computeLines(lines) {
  return lines
    .filter((l) => l.item_id && (num(l.qty) || num(l.free)))
    .map((l) => {
      const qty = num(l.qty);
      const rate = num(l.rate);
      const basic = r2(qty * rate);
      const disc_pct = num(l.disc_pct);
      const disc_amt = l.disc_amt !== undefined && l.disc_amt !== '' && !disc_pct
        ? r2(l.disc_amt)
        : r2((basic * disc_pct) / 100);
      const taxable = r2(basic - disc_amt);
      const tax_rate = num(l.tax_rate);
      const tax = r2((taxable * tax_rate) / 100);
      return {
        item_id: Number(l.item_id), qty, free: num(l.free), rate, basic, disc_pct, disc_amt,
        taxable, tax_rate, tax, total: r2(taxable + tax), mrp: num(l.mrp),
      };
    });
}

export function computeTotals(lines, charges = 0, addDiscount = 0) {
  const t = lines.reduce((a, l) => ({
    qty: a.qty + l.qty, basic: a.basic + l.basic, discount: a.discount + l.disc_amt,
    taxable: a.taxable + l.taxable, tax: a.tax + l.tax,
  }), { qty: 0, basic: 0, discount: 0, taxable: 0, tax: 0 });
  const net = t.taxable + t.tax + num(charges) - num(addDiscount);
  const total = Math.round(net);
  return {
    qty: r2(t.qty), basic: r2(t.basic), discount: r2(t.discount), taxable: r2(t.taxable),
    tax: r2(t.tax), charges: r2(charges), add_discount: r2(addDiscount),
    round_off: r2(total - net), total,
  };
}

function addDays(date, days) {
  const d = new Date(date + 'T00:00:00');
  d.setDate(d.getDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

export function getVoucher(id) {
  const v = get(`SELECT v.*, p.name AS party_name, p.gstin AS party_gstin, p.state AS party_state,
      p.mobile AS party_mobile, p.address AS party_address, p.type AS party_type, a.name AS account_name
    FROM vouchers v JOIN parties p ON p.id = v.party_id LEFT JOIN parties a ON a.id = v.account_id
    WHERE v.id = ?`, id);
  if (!v) return null;
  v.lines = all(`SELECT vi.*, i.name AS item_name, i.unit, i.hsn, i.barcode
    FROM voucher_items vi JOIN items i ON i.id = vi.item_id WHERE vi.voucher_id = ? ORDER BY vi.id`, id);
  v.payment = v.payment_json ? JSON.parse(v.payment_json) : null;
  v.children = all('SELECT id, number, mode, total, account_id FROM vouchers WHERE parent_id = ?', id);
  return v;
}

/**
 * Create or update a voucher.
 * data: { vtype, is_pos, date, party_id, terms, due_date, number, narration, charges, add_discount,
 *         lines: [...], account_id, amount, mode, ref_no, payment: {...}, points_redeemed }
 */
export function saveVoucher(data, username, id = null) {
  const vtype = data.vtype;
  if (!VTYPES.includes(vtype)) throw new HttpError(400, 'Invalid voucher type');
  if (!data.date) throw new HttpError(400, 'Date is required');
  const party = get('SELECT * FROM parties WHERE id = ?', data.party_id);
  if (!party) throw new HttpError(400, 'Select a party / account');
  const company = get('SELECT * FROM company WHERE id = 1');
  const isPos = data.is_pos ? 1 : 0;

  return tx(() => {
    let existing = null;
    if (id) {
      existing = get('SELECT * FROM vouchers WHERE id = ?', id);
      if (!existing) throw new HttpError(404, 'Voucher not found');
      if (existing.parent_id) throw new HttpError(400, 'This entry was made by a bill. Edit the bill instead.');
    }

    let header;
    let lines = [];
    if (ITEM_VTYPES.includes(vtype)) {
      lines = computeLines(data.lines || []);
      if (!lines.length) throw new HttpError(400, 'Add at least one item');
      for (const l of lines) {
        if (!get('SELECT id FROM items WHERE id = ?', l.item_id)) throw new HttpError(400, 'Unknown item in bill');
      }
      const pointsRedeemed = num(data.points_redeemed);
      const pointValue = num(company.point_value) || 1;
      header = computeTotals(lines, data.charges, num(data.add_discount) + pointsRedeemed * pointValue);
    } else {
      const amount = r2(data.amount);
      if (amount <= 0) throw new HttpError(400, 'Enter an amount');
      if (!data.account_id) throw new HttpError(400, 'Select cash / bank account');
      header = { qty: 0, basic: 0, discount: 0, add_discount: 0, taxable: 0, tax: 0, charges: 0, round_off: 0, total: amount };
    }

    let number = (data.number || '').trim();
    let seq = existing?.seq || 0;
    if (!existing) {
      const n = nextNumber(vtype, isPos);
      seq = n.seq;
      if (!number) number = n.number;
    } else if (!number) {
      number = existing.number;
    }
    const dup = get('SELECT id FROM vouchers WHERE vtype = ? AND number = ? AND party_id = ? AND id != ? AND parent_id IS NULL',
      vtype, number, data.party_id, id || 0);
    if (dup) throw new HttpError(400, `Bill No. ${number} already exists`);

    const interState = party.state && company.state && party.state.trim().toLowerCase() !== company.state.trim().toLowerCase() ? 1 : 0;
    const terms = data.terms || (party.type === 'cash' ? 'cash' : 'credit');
    const dueDate = data.due_date || addDays(data.date, party.credit_days || 0);
    const pointsEarned = vtype === 'sale' && party.type === 'customer' && company.loyalty_per_100
      ? Math.floor(header.total / 100) * num(company.loyalty_per_100) : 0;

    const fields = {
      vtype, is_pos: isPos, seq, number, date: data.date, party_id: party.id,
      account_id: data.account_id || null, terms, due_date: dueDate, mode: data.mode || '',
      ref_no: data.ref_no || '', customer_mobile: data.customer_mobile || '', inter_state: interState,
      narration: data.narration || '', ...header,
      payment_json: data.payment ? JSON.stringify(data.payment) : '',
      points_earned: pointsEarned, points_redeemed: num(data.points_redeemed),
    };

    let vid;
    if (existing) {
      // reverse old loyalty effect
      run('UPDATE parties SET loyalty_points = loyalty_points - ? + ? WHERE id = ?',
        existing.points_earned, existing.points_redeemed, existing.party_id);
      const cols = Object.keys(fields);
      run(`UPDATE vouchers SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_by = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
        ...cols.map((c) => fields[c]), username, id);
      run('DELETE FROM voucher_items WHERE voucher_id = ?', id);
      run('DELETE FROM vouchers WHERE parent_id = ?', id);
      vid = id;
      audit(username, 'update', vtype, id, `${number} amount ${existing.total} -> ${header.total}`);
    } else {
      const cols = Object.keys(fields);
      const res = run(`INSERT INTO vouchers (${cols.join(', ')}, created_by, updated_by) VALUES (${cols.map(() => '?').join(', ')}, ?, ?)`,
        ...cols.map((c) => fields[c]), username, username);
      vid = Number(res.lastInsertRowid);
      audit(username, 'create', vtype, vid, `${number} amount ${header.total}`);
    }

    const ins = db.prepare(`INSERT INTO voucher_items (voucher_id, item_id, qty, free, rate, basic, disc_pct, disc_amt, taxable, tax_rate, tax, total, mrp)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const l of lines) {
      ins.run(vid, l.item_id, l.qty, l.free, l.rate, l.basic, l.disc_pct, l.disc_amt, l.taxable, l.tax_rate, l.tax, l.total, l.mrp);
    }

    run('UPDATE parties SET loyalty_points = loyalty_points + ? - ? WHERE id = ?', pointsEarned, num(data.points_redeemed), party.id);

    // Money taken against the bill (POS payment options) becomes linked receipts / payments
    if (data.payment && (vtype === 'sale' || vtype === 'purchase')) {
      const childType = vtype === 'sale' ? 'receipt' : 'payment';
      const cashAcc = get("SELECT id FROM parties WHERE type = 'cash' ORDER BY id LIMIT 1");
      const entries = [];
      const p = data.payment;
      if (num(p.cash) > 0) entries.push({ mode: 'cash', amount: num(p.cash), account_id: cashAcc?.id, ref: '' });
      for (const k of ['card1', 'card2', 'ewallet', 'cheque']) {
        const e = p[k];
        if (e && num(e.amount) > 0) {
          entries.push({ mode: k.startsWith('card') ? 'card' : k, amount: num(e.amount), account_id: e.account_id || cashAcc?.id, ref: e.ref || e.cheque_no || '' });
        }
      }
      const paid = entries.reduce((a, e) => a + e.amount, 0);
      if (paid > header.total + 0.01) throw new HttpError(400, `Payment (${paid}) is more than the bill amount (${header.total})`);
      for (const e of entries) {
        if (!e.account_id || Number(e.account_id) === party.id) continue; // cash bill paid in cash: nothing to post
        run(`INSERT INTO vouchers (vtype, seq, number, date, party_id, account_id, parent_id, terms, mode, ref_no, narration, total, created_by, updated_by)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, childType, 0, number, data.date, party.id, e.account_id, vid, 'cash', e.mode, e.ref,
          `Against bill ${number}`, r2(e.amount), username, username);
      }
    }
    return getVoucher(vid);
  });
}

export function deleteVoucher(id, username) {
  return tx(() => {
    const v = get('SELECT * FROM vouchers WHERE id = ?', id);
    if (!v) throw new HttpError(404, 'Voucher not found');
    if (v.parent_id) throw new HttpError(400, 'This entry was made by a bill. Delete the bill instead.');
    run('UPDATE parties SET loyalty_points = loyalty_points - ? + ? WHERE id = ?', v.points_earned, v.points_redeemed, v.party_id);
    run('DELETE FROM vouchers WHERE parent_id = ?', id);
    run('DELETE FROM vouchers WHERE id = ?', id);
    audit(username, 'delete', v.vtype, id, `${v.number} dated ${v.date} amount ${v.total}`);
    return { ok: true };
  });
}
