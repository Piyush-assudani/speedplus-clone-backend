import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'node:url';
import { db, get, run } from './db.js';
import { saveVoucher } from './services/vouchers.js';

const localDate = (offsetDays = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

function fyStart() {
  const d = new Date();
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-04-01`;
}

const ITEMS = [
  // name, hsn, unit, gst, mrp, sale, purchase, opening, min, category, barcode
  ['Basmati Rice 5 Kg', '1006', 'Pcs.', 5, 650, 585, 540, 190, 40, 'Grocery', '8901000000011'],
  ['Sugar 1 Kg', '1701', 'Pcs.', 5, 50, 45, 41, 270, 60, 'Grocery', '8901000000028'],
  ['Mustard Oil 1 Ltr', '1514', 'Pcs.', 5, 180, 162, 150, 198, 40, 'Grocery', '8901000000035'],
  ['Tea Leaf 250 Gm', '0902', 'Pcs.', 5, 125, 115, 104, 205, 30, 'Grocery', '8901000000042'],
  ['Bath Soap 100 Gm', '3401', 'Pcs.', 18, 45, 41, 35, 180, 50, 'Personal Care', '8901000000059'],
  ['Desi Ghee 500 Gm', '0405', 'Pcs.', 12, 340, 318, 295, 180, 30, 'Dairy', '8901000000066'],
  ['Toor Dal 1 Kg', '0713', 'Pcs.', 0, 160, 152, 140, 210, 40, 'Grocery', '8901000000073'],
  ['Iodised Salt 1 Kg', '2501', 'Pcs.', 0, 28, 26, 22, 240, 50, 'Grocery', '8901000000080'],
  ['Detergent Powder 1 Kg', '3402', 'Pcs.', 18, 130, 118, 105, 200, 40, 'Home Care', '8901000000097'],
  ['Shampoo 340 Ml', '3305', 'Pcs.', 18, 285, 265, 238, 186, 25, 'Personal Care', '8901000000103'],
  ['Instant Coffee 100 Gm', '2101', 'Pcs.', 18, 260, 240, 218, 174, 20, 'Grocery', '8901000000110'],
  ['Cream Biscuits 100 Gm', '1905', 'Pcs.', 18, 20, 18, 15.5, 350, 80, 'Snacks', '8901000000127'],
  ['Namkeen Mix 400 Gm', '2106', 'Pcs.', 12, 110, 100, 88, 195, 30, 'Snacks', '8901000000134'],
  ['Toothpaste 150 Gm', '3306', 'Pcs.', 18, 98, 88, 78, 220, 40, 'Personal Care', '8901000000141'],
  ['Floor Cleaner 1 Ltr', '3402', 'Pcs.', 18, 175, 160, 140, 218, 30, 'Home Care', '8901000000158'],
  ['Refined Sunflower Oil 1 Ltr', '1512', 'Pcs.', 5, 150, 138, 128, 222, 40, 'Grocery', '8901000000165'],
  ['Mango Drink 1 Ltr', '2202', 'Pcs.', 12, 70, 64, 57, 230, 40, 'Beverages', '8901000000172'],
  ['Salted Chips 52 Gm', '2005', 'Pcs.', 12, 20, 18, 15, 300, 60, 'Snacks', '8901000000189'],
  ['Notebook 200 Pages', '4820', 'Pcs.', 12, 60, 55, 47, 240, 30, 'Stationery', '8901000000196'],
  ['Ball Pen (Pack of 10)', '9608', 'Pcs.', 18, 100, 90, 78, 190, 25, 'Stationery', '8901000000202'],
  ['Cotton Towel', '6302', 'Pcs.', 5, 249, 225, 190, 180, 20, 'Garments', '8901000000219'],
  ['Cotton T-Shirt', '6109', 'Pcs.', 5, 499, 449, 380, 175, 20, 'Garments', '8901000000226'],
  ['Denim Jeans', '6203', 'Pcs.', 12, 1499, 1399, 1180, 15, 20, 'Garments', '8901000000233'],
  ['Old Model Torch', '8513', 'Pcs.', 18, 350, 320, 260, 12, 0, 'Electricals', '8901000000240'],
];

const PARTIES = [
  // name, type, gstin, state, mobile, opening, credit days
  ['Cash', 'cash', '', 'Punjab', '', 15000, 0, 1],
  ['State Bank - Current A/c', 'bank', '', 'Punjab', '', 150000, 0, 1],
  ['HDFC Bank - OD A/c', 'bank', '', 'Punjab', '', 75000, 0, 0],
  ['Shop Rent', 'expense', '', '', '', 0, 0, 0],
  ['Electricity Bill', 'expense', '', '', '', 0, 0, 0],
  ['Staff Salary', 'expense', '', '', '', 0, 0, 0],
  ['Gupta Kirana Store', 'customer', '03AABPG1234C1Z5', 'Punjab', '9876500001', 18500, 30, 0],
  ['Singh Traders (Jalandhar)', 'customer', '03AAKFS4321D1Z2', 'Punjab', '9876500002', 12000, 21, 0],
  ['Arora Sweets & Bakers', 'customer', '', 'Punjab', '9876500003', 9000, 15, 0],
  ['Kaur Ladies Garments', 'customer', '', 'Punjab', '9876500004', 22000, 30, 0],
  ['Verma Hardware & Paints', 'customer', '06AAGFV7788K1Z9', 'Haryana', '9876500005', 6500, 30, 0],
  ['Sharma General Stores', 'customer', '', 'Punjab', '9876500006', 4500, 15, 0],
  ['Walk-in Customer', 'customer', '', 'Punjab', '', 0, 0, 0],
  ['Bharat Agro Foods Pvt Ltd', 'supplier', '03AACCB5566E1Z1', 'Punjab', '9815000001', -85000, 30, 0],
  ['Jain Wholesale Mart', 'supplier', '03AAEPJ9900F1Z7', 'Punjab', '9815000002', -48000, 15, 0],
  ['Delhi FMCG Distributors', 'supplier', '07AADFD1122G1Z3', 'Delhi', '9815000003', -32000, 30, 0],
];

export function seed() {
  run(`INSERT INTO company (id, name, address, city, state, state_code, gstin, phone, email, fy_start, bank_details, terms)
    VALUES (1, 'Demo Traders', 'Shop No. 12, Main Bazaar', 'Ludhiana', 'Punjab', '03', '03AAACD1234A1Z9', '9876543210', 'demo@example.com', ?,
    'State Bank of India, A/c 000000000000, IFSC SBIN0000000', '1. Goods once sold will not be taken back.\n2. Subject to local jurisdiction.')`, fyStart());
  run("INSERT INTO users (username, password_hash, full_name, role) VALUES ('admin', ?, 'Owner', 'admin')", bcrypt.hashSync('admin123', 10));
  run("INSERT INTO users (username, password_hash, full_name, role) VALUES ('cashier', ?, 'Counter Cashier', 'staff')", bcrypt.hashSync('cashier123', 10));

  const itemIns = db.prepare(`INSERT INTO items (name, hsn, unit, gst_rate, mrp, sale_price, purchase_price, opening_qty, min_qty, category, barcode)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const i of ITEMS) itemIns.run(...i);
  const partyIns = db.prepare(`INSERT INTO parties (name, type, gstin, state, mobile, opening_balance, credit_days, system) VALUES (?,?,?,?,?,?,?,?)`);
  for (const p of PARTIES) partyIns.run(...p);

  const items = db.prepare('SELECT * FROM items').all();
  const pid = (name) => get('SELECT id FROM parties WHERE name = ?', name).id;
  const line = (name, qty, disc = 0) => {
    const it = items.find((i) => i.name === name);
    return { item_id: it.id, qty, rate: it.sale_price, tax_rate: it.gst_rate, disc_pct: disc, mrp: it.mrp };
  };
  const pline = (name, qty) => {
    const it = items.find((i) => i.name === name);
    return { item_id: it.id, qty, rate: it.purchase_price, tax_rate: it.gst_rate, mrp: it.mrp };
  };

  // Purchases
  const purchases = [
    [-75, 'Bharat Agro Foods Pvt Ltd', 'INV-1049', [['Basmati Rice 5 Kg', 15], ['Desi Ghee 500 Gm', 75], ['Mustard Oil 1 Ltr', 40]]],
    [-52, 'Jain Wholesale Mart', 'INV-1056', [['Shampoo 340 Ml', 60], ['Detergent Powder 1 Kg', 60], ['Toothpaste 150 Gm', 30]]],
    [-35, 'Delhi FMCG Distributors', 'DF/882', [['Instant Coffee 100 Gm', 30], ['Namkeen Mix 400 Gm', 100], ['Cream Biscuits 100 Gm', 55]]],
    [-16, 'Bharat Agro Foods Pvt Ltd', 'INV-1063', [['Toor Dal 1 Kg', 70], ['Tea Leaf 250 Gm', 80], ['Refined Sunflower Oil 1 Ltr', 85]]],
    [-6, 'Jain Wholesale Mart', 'INV-1071', [['Cotton T-Shirt', 45], ['Cotton Towel', 40], ['Denim Jeans', 50]]],
  ];
  for (const [d, party, no, ls] of purchases) {
    saveVoucher({ vtype: 'purchase', date: localDate(d), party_id: pid(party), number: no, lines: ls.map(([n, q]) => pline(n, q)) }, 'admin');
  }

  // Credit sales
  const sales = [
    [-95, 'Kaur Ladies Garments', [['Cotton T-Shirt', 10], ['Denim Jeans', 4]]],
    [-88, 'Arora Sweets & Bakers', [['Desi Ghee 500 Gm', 12], ['Sugar 1 Kg', 20]]],
    [-70, 'Sharma General Stores', [['Bath Soap 100 Gm', 24], ['Toothpaste 150 Gm', 12]]],
    [-60, 'Singh Traders (Jalandhar)', [['Basmati Rice 5 Kg', 6], ['Mustard Oil 1 Ltr', 6]]],
    [-45, 'Gupta Kirana Store', [['Basmati Rice 5 Kg', 4], ['Tea Leaf 250 Gm', 6], ['Sugar 1 Kg', 10]]],
    [-40, 'Verma Hardware & Paints', [['Floor Cleaner 1 Ltr', 12], ['Detergent Powder 1 Kg', 10]]],
    [-28, 'Arora Sweets & Bakers', [['Desi Ghee 500 Gm', 8], ['Refined Sunflower Oil 1 Ltr', 10]]],
    [-20, 'Kaur Ladies Garments', [['Cotton Towel', 12], ['Cotton T-Shirt', 6]]],
    [-15, 'Gupta Kirana Store', [['Basmati Rice 5 Kg', 2], ['Sugar 1 Kg', 5], ['Mustard Oil 1 Ltr', 3], ['Tea Leaf 250 Gm', 4], ['Bath Soap 100 Gm', 1]]],
    [-9, 'Singh Traders (Jalandhar)', [['Instant Coffee 100 Gm', 10], ['Namkeen Mix 400 Gm', 16], ['Toor Dal 1 Kg', 12]]],
    [-5, 'Gupta Kirana Store', [['Shampoo 340 Ml', 8], ['Toothpaste 150 Gm', 10]]],
    [-3, 'Arora Sweets & Bakers', [['Sugar 1 Kg', 10], ['Desi Ghee 500 Gm', 4]]],
    [-1, 'Sharma General Stores', [['Salted Chips 52 Gm', 17], ['Mango Drink 1 Ltr', 28], ['Cream Biscuits 100 Gm', 31, 20]]],
  ];
  for (const [d, party, ls] of sales) {
    saveVoucher({ vtype: 'sale', date: localDate(d), party_id: pid(party), lines: ls.map(([n, q, disc]) => line(n, q, disc)) }, 'admin');
  }

  // POS cash bills over the last week
  const bank = pid('State Bank - Current A/c');
  const pos = [
    [-6, [['Notebook 200 Pages', 5], ['Ball Pen (Pack of 10)', 3]], 'cash'],
    [-4, [['Iodised Salt 1 Kg', 6], ['Sugar 1 Kg', 4]], 'upi'],
    [-2, [['Salted Chips 52 Gm', 10], ['Mango Drink 1 Ltr', 4]], 'cash'],
    [-1, [['Tea Leaf 250 Gm', 2], ['Cream Biscuits 100 Gm', 6]], 'card'],
    [0, [['Basmati Rice 5 Kg', 1], ['Desi Ghee 500 Gm', 1], ['Tea Leaf 250 Gm', 1]], 'upi'],
    [0, [['Bath Soap 100 Gm', 4], ['Shampoo 340 Ml', 1]], 'cash'],
  ];
  const cashId = pid('Cash');
  for (const [d, ls, mode] of pos) {
    const lines = ls.map(([n, q]) => line(n, q));
    const v = saveVoucher({ vtype: 'sale', is_pos: 1, date: localDate(d), party_id: cashId, terms: 'cash', lines }, 'cashier');
    if (mode !== 'cash') {
      const payment = mode === 'upi' ? { ewallet: { amount: v.total, account_id: bank, ref: 'UPI' } } : { card1: { amount: v.total, account_id: bank, ref: 'CARD' } };
      saveVoucher({ vtype: 'sale', is_pos: 1, date: localDate(d), party_id: cashId, terms: 'cash', lines, payment }, 'cashier', v.id);
    }
  }

  // Receipts and payments
  saveVoucher({ vtype: 'receipt', date: localDate(-30), party_id: pid('Gupta Kirana Store'), account_id: cashId, amount: 5000, narration: 'Cash recd.' }, 'admin');
  saveVoucher({ vtype: 'receipt', date: localDate(-12), party_id: pid('Singh Traders (Jalandhar)'), account_id: bank, amount: 10000, mode: 'upi', narration: 'UPI recd.' }, 'admin');
  saveVoucher({ vtype: 'payment', date: localDate(-25), party_id: pid('Bharat Agro Foods Pvt Ltd'), account_id: bank, amount: 50000, mode: 'neft', narration: 'NEFT paid' }, 'admin');
  saveVoucher({ vtype: 'payment', date: localDate(-10), party_id: pid('Shop Rent'), account_id: cashId, amount: 12000, narration: 'Rent for the month' }, 'admin');
  saveVoucher({ vtype: 'payment', date: localDate(-8), party_id: pid('Electricity Bill'), account_id: bank, amount: 3450, narration: 'PSPCL bill' }, 'admin');
}

export function ensureSeed() {
  if (!get('SELECT id FROM company WHERE id = 1')) {
    seed();
    console.log('Demo data loaded. Login: admin / admin123  (staff: cashier / cashier123)');
  }
}

// `npm run seed` wipes everything and reloads demo data
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--reset')) {
  db.exec(`DELETE FROM voucher_items; DELETE FROM vouchers; DELETE FROM items; DELETE FROM parties; DELETE FROM users; DELETE FROM audit_log; DELETE FROM company;
    DELETE FROM sqlite_sequence;`);
  seed();
  console.log('Database reset with demo data.');
}
