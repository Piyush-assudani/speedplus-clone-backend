import { all, get } from '../db.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const shift = (date, days) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);

/*
 * Posting rules (party side of every voucher):
 *   sale, purchase_return, payment   -> party Dr
 *   purchase, sale_return, receipt   -> party Cr
 *   receipt  -> account (cash/bank) Dr ;  payment -> account Cr
 */
const PARTY_SIGN = `CASE WHEN v.vtype IN ('sale','purchase_return','payment') THEN v.total
                         WHEN v.vtype IN ('purchase','sale_return','receipt') THEN -v.total ELSE 0 END`;
const ACC_SIGN = `CASE WHEN v.vtype = 'receipt' THEN v.total WHEN v.vtype = 'payment' THEN -v.total ELSE 0 END`;

export function balances({ type, upto } = {}) {
  const d = upto || '9999-12-31';
  const rows = all(`SELECT p.*,
      p.opening_balance
      + IFNULL((SELECT SUM(${PARTY_SIGN}) FROM vouchers v WHERE v.party_id = p.id AND v.date <= ?), 0)
      + IFNULL((SELECT SUM(${ACC_SIGN}) FROM vouchers v WHERE v.account_id = p.id AND v.date <= ?), 0) AS balance
    FROM parties p WHERE p.active = 1 ${type ? 'AND p.type = ?' : ''} ORDER BY p.name`, d, d, ...(type ? [type] : []));
  return rows.map((r) => ({ ...r, balance: r2(r.balance) }));
}

export function ledger(partyId, from, to) {
  const party = get('SELECT * FROM parties WHERE id = ?', partyId);
  if (!party) return null;
  const before = get(`SELECT
      IFNULL((SELECT SUM(${PARTY_SIGN}) FROM vouchers v WHERE v.party_id = ? AND v.date < ?), 0)
    + IFNULL((SELECT SUM(${ACC_SIGN}) FROM vouchers v WHERE v.account_id = ? AND v.date < ?), 0) AS b`, partyId, from, partyId, from).b;
  const opening = r2(party.opening_balance + before);
  const rows = all(`SELECT * FROM (
    SELECT v.id, v.parent_id, v.date, v.vtype, v.number, v.narration, v.mode, v.ref_no, ${PARTY_SIGN} AS amt,
      CASE WHEN v.vtype IN ('receipt','payment') THEN a.name
           WHEN v.vtype IN ('sale','sale_return') THEN 'Sales' ELSE 'Purchase' END AS other, v.created_at
    FROM vouchers v LEFT JOIN parties a ON a.id = v.account_id
    WHERE v.party_id = ? AND v.date BETWEEN ? AND ?
    UNION ALL
    SELECT v.id, v.parent_id, v.date, v.vtype, v.number, v.narration, v.mode, v.ref_no, ${ACC_SIGN} AS amt, p.name AS other, v.created_at
    FROM vouchers v JOIN parties p ON p.id = v.party_id
    WHERE v.account_id = ? AND v.date BETWEEN ? AND ?
    ) ORDER BY date, created_at, id`, partyId, from, to, partyId, from, to);
  let bal = opening;
  let dr = 0;
  let cr = 0;
  const entries = rows.map((r) => {
    const debit = r.amt > 0 ? r2(r.amt) : 0;
    const credit = r.amt < 0 ? r2(-r.amt) : 0;
    dr += debit; cr += credit; bal = r2(bal + debit - credit);
    return { ...r, debit, credit, balance: bal };
  });
  return { party, from, to, opening, total_debit: r2(dr), total_credit: r2(cr), closing: bal, entries };
}

export function stockReport(from, to, { itemId } = {}) {
  const rows = all(`
    SELECT i.id, i.name, i.unit, i.category, i.hsn, i.gst_rate, i.purchase_price, i.sale_price, i.mrp, i.min_qty, i.barcode,
      i.opening_qty
       + IFNULL(SUM(CASE WHEN v.date < ? AND v.vtype IN ('purchase','sale_return') THEN vi.qty + vi.free END), 0)
       - IFNULL(SUM(CASE WHEN v.date < ? AND v.vtype IN ('sale','purchase_return') THEN vi.qty + vi.free END), 0) AS op_qty,
      IFNULL(SUM(CASE WHEN v.date BETWEEN ? AND ? AND v.vtype = 'purchase' THEN vi.qty + vi.free END), 0) AS p_qty,
      IFNULL(SUM(CASE WHEN v.date BETWEEN ? AND ? AND v.vtype = 'purchase' THEN vi.taxable END), 0) AS p_amt,
      IFNULL(SUM(CASE WHEN v.date BETWEEN ? AND ? AND v.vtype = 'purchase_return' THEN vi.qty + vi.free END), 0) AS pr_qty,
      IFNULL(SUM(CASE WHEN v.date BETWEEN ? AND ? AND v.vtype = 'sale' THEN vi.qty + vi.free END), 0) AS s_qty,
      IFNULL(SUM(CASE WHEN v.date BETWEEN ? AND ? AND v.vtype = 'sale' THEN vi.taxable END), 0) AS s_amt,
      IFNULL(SUM(CASE WHEN v.date BETWEEN ? AND ? AND v.vtype = 'sale_return' THEN vi.qty + vi.free END), 0) AS sr_qty,
      MAX(CASE WHEN v.vtype = 'sale' THEN v.date END) AS last_sale
    FROM items i
    LEFT JOIN voucher_items vi ON vi.item_id = i.id
    LEFT JOIN vouchers v ON v.id = vi.voucher_id AND v.date <= ?
    WHERE i.active = 1 ${itemId ? 'AND i.id = ?' : ''}
    GROUP BY i.id ORDER BY i.name`,
  from, from, from, to, from, to, from, to, from, to, from, to, from, to, to, ...(itemId ? [itemId] : []));
  return rows.map((r) => {
    const cl = r.op_qty + r.p_qty - r.pr_qty - r.s_qty + r.sr_qty;
    return {
      ...r,
      op_qty: r2(r.op_qty), op_val: r2(r.op_qty * r.purchase_price),
      p_amt: r2(r.p_amt), s_amt: r2(r.s_amt),
      cl_qty: r2(cl), cl_val: r2(cl * r.purchase_price),
    };
  });
}

export function currentStock(itemId) {
  const r = stockReport('1900-01-01', '9999-12-31', { itemId })[0];
  return r ? r.cl_qty : 0;
}

/** FIFO: which unpaid bills make up a party's balance, and how old is the oldest. */
export function overdueParties(asOn = today()) {
  const out = [];
  for (const p of balances({ type: 'customer', upto: asOn })) {
    if (p.balance <= 0.5) continue;
    const bills = all("SELECT date, number, total FROM vouchers WHERE party_id = ? AND vtype = 'sale' AND date <= ? ORDER BY date DESC, id DESC", p.id, asOn);
    let left = p.balance;
    let oldest = null;
    for (const b of bills) {
      if (left <= 0) break;
      oldest = b.date;
      left -= b.total;
    }
    const days = oldest ? daysBetween(oldest, asOn) : 999;
    const overdue = days > (p.credit_days || 0);
    out.push({ id: p.id, name: p.name, mobile: p.mobile, balance: p.balance, credit_days: p.credit_days, oldest_bill: oldest, days, overdue, overdue_by: Math.max(0, days - (p.credit_days || 0)) });
  }
  return out.sort((a, b) => b.overdue_by - a.overdue_by || b.balance - a.balance);
}

export function dashboard() {
  const t = today();
  const y = shift(t, -1);
  const monthStart = t.slice(0, 8) + '01';
  const lmDate = new Date(t + 'T00:00:00Z');
  lmDate.setUTCMonth(lmDate.getUTCMonth() - 1);
  const lastMonthSameDay = lmDate.toISOString().slice(0, 10);
  const lastMonthStart = lastMonthSameDay.slice(0, 8) + '01';
  const saleSum = (a, b) => get("SELECT IFNULL(SUM(total),0) AS s, COUNT(*) AS c FROM vouchers WHERE vtype = 'sale' AND date BETWEEN ? AND ?", a, b);

  const todaySale = saleSum(t, t);
  const yesterday = saleSum(y, y);
  const month = saleSum(monthStart, t);
  const lastMonth = saleSum(lastMonthStart, lastMonthSameDay);
  const lastMonthFull = saleSum(lastMonthStart, shift(monthStart, -1));
  const collected = get("SELECT IFNULL(SUM(total),0) AS s FROM vouchers WHERE vtype = 'receipt' AND date = ?", t).s;

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = shift(t, -i);
    days.push({ date: d, total: r2(saleSum(d, d).s) });
  }
  const hourly = all(`SELECT CAST(strftime('%H', created_at) AS INTEGER) AS h, SUM(total) AS s, COUNT(*) AS c
    FROM vouchers WHERE vtype = 'sale' AND date = ? GROUP BY h`, t);

  const parties = balances();
  const recv = parties.filter((p) => p.type === 'customer' && p.balance > 0.5);
  const pay = parties.filter((p) => p.type === 'supplier' && p.balance < -0.5);
  const cash = parties.filter((p) => p.type === 'cash').reduce((a, p) => a + p.balance, 0);
  const bank = parties.filter((p) => p.type === 'bank').reduce((a, p) => a + p.balance, 0);
  const overdue = overdueParties(t).filter((o) => o.overdue);

  const stock = stockReport(t.slice(0, 4) + '-01-01', t);
  const low = stock.filter((s) => s.min_qty > 0 && s.cl_qty < s.min_qty);

  const recent = all(`SELECT v.id, v.date, v.vtype, v.number, v.total, v.is_pos, p.name AS party_name
    FROM vouchers v JOIN parties p ON p.id = v.party_id WHERE v.parent_id IS NULL ORDER BY v.date DESC, v.id DESC LIMIT 30`);

  const attention = [];
  if (overdue.length) {
    attention.push({ level: 'red', title: `${overdue.length} parties crossed their credit days - Rs. ${Math.round(overdue.reduce((a, o) => a + o.balance, 0)).toLocaleString('en-IN')}`, detail: overdue.slice(0, 4).map((o) => o.name).join(', '), link: '/insights?tab=call' });
  }
  if (low.length) {
    attention.push({ level: 'amber', title: `${low.length} items below minimum stock`, detail: low.slice(0, 4).map((o) => o.name).join(', '), link: '/insights?tab=buy' });
  }
  const neg = stock.filter((s) => s.cl_qty < 0);
  if (neg.length) attention.push({ level: 'grey', title: `${neg.length} items in negative stock`, detail: neg.slice(0, 4).map((o) => o.name).join(', '), link: '/reports/stock' });

  return {
    today: t,
    today_sale: r2(todaySale.s), today_bills: todaySale.c, yesterday_sale: r2(yesterday.s), today_collected: r2(collected),
    month_sale: r2(month.s), last_month_same_day: r2(lastMonth.s), last_month_sale: r2(lastMonthFull.s),
    to_receive: r2(recv.reduce((a, p) => a + p.balance, 0)), receive_parties: recv.length, overdue_parties: overdue.length,
    to_pay: r2(-pay.reduce((a, p) => a + p.balance, 0)), pay_parties: pay.length,
    cash_in_hand: r2(cash), bank_balance: r2(bank),
    days, hourly, recent, attention,
  };
}

function gstSplit(row) {
  const igst = row.inter_state ? r2(row.tax) : 0;
  const half = row.inter_state ? 0 : r2(row.tax / 2);
  return { igst, cgst: half, sgst: row.inter_state ? 0 : r2(row.tax - half) };
}

export function gst(kind, from, to) {
  const company = get('SELECT * FROM company WHERE id = 1');
  if (kind === 'b2b' || kind === 'b2cl' || kind === 'b2cs' || kind === 'cdnr' || kind === 'cdnur') {
    const vt = kind.startsWith('cdn') ? "('sale_return')" : "('sale')";
    const rows = all(`SELECT v.id, v.number, v.date, v.inter_state, p.name AS party_name, p.gstin, p.state,
        vi.tax_rate, SUM(vi.taxable) AS taxable, SUM(vi.tax) AS tax, v.total AS invoice_value
      FROM vouchers v JOIN parties p ON p.id = v.party_id JOIN voucher_items vi ON vi.voucher_id = v.id
      WHERE v.vtype IN ${vt} AND v.date BETWEEN ? AND ?
      GROUP BY v.id, vi.tax_rate ORDER BY v.date, v.id`, from, to)
      .map((r) => ({ ...r, taxable: r2(r.taxable), tax: r2(r.tax), place_of_supply: r.state || company.state, ...gstSplit(r) }));
    const reg = (r) => r.gstin && r.gstin.trim().length >= 15;
    if (kind === 'b2b') return rows.filter(reg);
    if (kind === 'cdnr') return rows.filter(reg);
    if (kind === 'cdnur') return rows.filter((r) => !reg(r));
    if (kind === 'b2cl') return rows.filter((r) => !reg(r) && r.inter_state && r.invoice_value > 100000);
    // B2C small: grouped by place of supply + rate
    const map = new Map();
    for (const r of rows.filter((x) => !reg(x) && !(x.inter_state && x.invoice_value > 100000))) {
      const k = `${r.place_of_supply}|${r.tax_rate}`;
      const m = map.get(k) || { place_of_supply: r.place_of_supply, tax_rate: r.tax_rate, taxable: 0, tax: 0, igst: 0, cgst: 0, sgst: 0, bills: 0 };
      m.taxable = r2(m.taxable + r.taxable); m.tax = r2(m.tax + r.tax); m.igst = r2(m.igst + r.igst); m.cgst = r2(m.cgst + r.cgst); m.sgst = r2(m.sgst + r.sgst); m.bills += 1;
      map.set(k, m);
    }
    return [...map.values()];
  }
  if (kind === 'hsn') {
    return all(`SELECT i.hsn, i.unit, vi.tax_rate,
        SUM(CASE WHEN v.vtype = 'sale' THEN vi.qty + vi.free ELSE -(vi.qty + vi.free) END) AS qty,
        SUM(CASE WHEN v.vtype = 'sale' THEN vi.taxable ELSE -vi.taxable END) AS taxable,
        SUM(CASE WHEN v.vtype = 'sale' THEN vi.tax ELSE -vi.tax END) AS tax,
        SUM(CASE WHEN v.vtype = 'sale' AND v.inter_state = 1 THEN vi.tax WHEN v.inter_state = 1 THEN -vi.tax ELSE 0 END) AS igst,
        GROUP_CONCAT(DISTINCT i.name) AS items
      FROM voucher_items vi JOIN vouchers v ON v.id = vi.voucher_id JOIN items i ON i.id = vi.item_id
      WHERE v.vtype IN ('sale','sale_return') AND v.date BETWEEN ? AND ?
      GROUP BY i.hsn, vi.tax_rate ORDER BY i.hsn`, from, to)
      .map((r) => {
        const local = r2(r.tax - r.igst);
        return { ...r, qty: r2(r.qty), taxable: r2(r.taxable), tax: r2(r.tax), igst: r2(r.igst), cgst: r2(local / 2), sgst: r2(local - r2(local / 2)) };
      });
  }
  if (kind === 'docs') {
    return all(`SELECT vtype, is_pos, COUNT(*) AS count, MIN(number) AS first, MAX(number) AS last
      FROM vouchers WHERE vtype IN ('sale','sale_return') AND parent_id IS NULL AND date BETWEEN ? AND ? GROUP BY vtype, is_pos`, from, to);
  }
  if (kind === 'summary' || kind === '3b') {
    const rate = all(`SELECT v.vtype, vi.tax_rate, v.inter_state, SUM(vi.taxable) AS taxable, SUM(vi.tax) AS tax
      FROM voucher_items vi JOIN vouchers v ON v.id = vi.voucher_id
      WHERE v.date BETWEEN ? AND ? GROUP BY v.vtype, vi.tax_rate, v.inter_state`, from, to);
    const agg = (types) => {
      const m = new Map();
      for (const r of rate.filter((x) => types.includes(x.vtype))) {
        const sign = r.vtype.endsWith('return') ? -1 : 1;
        const k = r.tax_rate;
        const o = m.get(k) || { tax_rate: k, taxable: 0, igst: 0, cgst: 0, sgst: 0, tax: 0 };
        const s = gstSplit(r);
        o.taxable = r2(o.taxable + sign * r.taxable); o.tax = r2(o.tax + sign * r.tax);
        o.igst = r2(o.igst + sign * s.igst); o.cgst = r2(o.cgst + sign * s.cgst); o.sgst = r2(o.sgst + sign * s.sgst);
        m.set(k, o);
      }
      return [...m.values()].sort((a, b) => a.tax_rate - b.tax_rate);
    };
    const outward = agg(['sale', 'sale_return']);
    const inward = agg(['purchase', 'purchase_return']);
    const sum = (arr, k) => r2(arr.reduce((a, x) => a + x[k], 0));
    const tot = (arr) => ({ taxable: sum(arr, 'taxable'), igst: sum(arr, 'igst'), cgst: sum(arr, 'cgst'), sgst: sum(arr, 'sgst'), tax: sum(arr, 'tax') });
    const o = tot(outward);
    const i = tot(inward);
    return {
      outward, inward, outward_total: o, inward_total: i,
      payable: { igst: r2(o.igst - i.igst), cgst: r2(o.cgst - i.cgst), sgst: r2(o.sgst - i.sgst), tax: r2(o.tax - i.tax) },
    };
  }
  return [];
}

export function profit(from, to) {
  const rows = all(`SELECT i.id, i.name, i.unit, i.purchase_price,
      SUM(CASE WHEN v.vtype = 'sale' THEN vi.qty + vi.free ELSE -(vi.qty + vi.free) END) AS qty,
      SUM(CASE WHEN v.vtype = 'sale' THEN vi.taxable ELSE -vi.taxable END) AS sale_amt,
      (SELECT SUM(pvi.taxable) / NULLIF(SUM(pvi.qty + pvi.free), 0) FROM voucher_items pvi JOIN vouchers pv ON pv.id = pvi.voucher_id
        WHERE pvi.item_id = i.id AND pv.vtype = 'purchase' AND pv.date <= ?) AS avg_cost
    FROM voucher_items vi JOIN vouchers v ON v.id = vi.voucher_id JOIN items i ON i.id = vi.item_id
    WHERE v.vtype IN ('sale','sale_return') AND v.date BETWEEN ? AND ?
    GROUP BY i.id ORDER BY sale_amt DESC`, to, from, to);
  return rows.map((r) => {
    const cost = r.avg_cost ?? r.purchase_price;
    const costAmt = r2(r.qty * cost);
    const p = r2(r.sale_amt - costAmt);
    return { ...r, qty: r2(r.qty), sale_amt: r2(r.sale_amt), cost_rate: r2(cost), cost_amt: costAmt, profit: p, margin: r.sale_amt ? r2((p / r.sale_amt) * 100) : 0 };
  });
}

export function insights(from, to) {
  const t = today();
  const stock = stockReport(from, to);
  const span = Math.max(1, daysBetween(from, to) + 1);
  const whatToBuy = stock
    .map((s) => {
      const perDay = s.s_qty / span;
      const need = Math.max(s.min_qty * 2, Math.ceil(perDay * 30)) - s.cl_qty;
      return { id: s.id, name: s.name, unit: s.unit, closing: s.cl_qty, min_qty: s.min_qty, per_day: r2(perDay), days_left: perDay > 0 ? Math.floor(s.cl_qty / perDay) : null, order: Math.ceil(need) };
    })
    .filter((s) => s.order > 0 && (s.cl_qty < s.min_qty || (s.days_left !== null && s.days_left < 15)))
    .sort((a, b) => (a.days_left ?? 9999) - (b.days_left ?? 9999));

  const moneyStuck = stock
    .filter((s) => s.cl_qty > 0 && (!s.last_sale || daysBetween(s.last_sale, t) > 60))
    .map((s) => ({ id: s.id, name: s.name, closing: s.cl_qty, value: s.cl_val, last_sale: s.last_sale, days: s.last_sale ? daysBetween(s.last_sale, t) : null }))
    .sort((a, b) => b.value - a.value);

  const marginLeak = all(`SELECT v.id, v.number, v.date, p.name AS party_name, i.name AS item_name, vi.qty, vi.rate, vi.disc_pct,
      ROUND(vi.taxable / NULLIF(vi.qty, 0), 2) AS net_rate, i.purchase_price
    FROM voucher_items vi JOIN vouchers v ON v.id = vi.voucher_id JOIN items i ON i.id = vi.item_id JOIN parties p ON p.id = v.party_id
    WHERE v.vtype = 'sale' AND v.date BETWEEN ? AND ? AND (vi.taxable / NULLIF(vi.qty, 0) <= i.purchase_price OR vi.disc_pct >= 15)
    ORDER BY v.date DESC`, from, to);

  const billChanges = all(`SELECT * FROM audit_log WHERE action IN ('update','delete') AND date(at) BETWEEN ? AND ? ORDER BY id DESC LIMIT 200`, from, to);

  const lapse = all(`SELECT p.id, p.name, p.mobile, MAX(v.date) AS last_bill, COUNT(v.id) AS bills, SUM(v.total) AS total
    FROM parties p JOIN vouchers v ON v.party_id = p.id AND v.vtype = 'sale'
    WHERE p.type = 'customer' GROUP BY p.id HAVING bills >= 2 AND julianday(?) - julianday(last_bill) > 30 ORDER BY total DESC`, t);

  const callList = overdueParties(t).filter((o) => o.overdue);

  const todayList = [];
  if (callList.length) todayList.push({ section: `${callList.length} parties crossed their credit days - Rs. ${Math.round(callList.reduce((a, o) => a + o.balance, 0)).toLocaleString('en-IN')}`, rows: callList.map((c) => ({ what: c.name, detail: `${c.overdue_by} days overdue`, amount: c.balance })) });
  if (whatToBuy.length) todayList.push({ section: `${whatToBuy.length} items need ordering`, rows: whatToBuy.slice(0, 8).map((w) => ({ what: w.name, detail: `${w.closing} left, order ${w.order}`, amount: null })) });
  if (marginLeak.length) todayList.push({ section: `${marginLeak.length} bill lines sold at/below cost or with heavy discount`, rows: marginLeak.slice(0, 8).map((m) => ({ what: `${m.number} - ${m.item_name}`, detail: `net ${m.net_rate} vs cost ${m.purchase_price}`, amount: null })) });

  return { today: todayList, call: callList, buy: whatToBuy, margin: marginLeak, changes: billChanges, stuck: moneyStuck, lapse };
}
