const pool = require('../config/db');

const rows = async (sql, params) => (await pool.query(sql, params)).rows;
const fail = (status, message) => Object.assign(new Error(message), { status });

// Due = old due + bills on account - payments. Cash bills are already paid.
const CLIENTS = `
  SELECT c.id, c.name, c.mobile, c.address, c.pay_mode, c.active, c.opening_due::float8,
    (c.opening_due
     + COALESCE((SELECT SUM(i.amount) FROM bulk_bills b JOIN bulk_bill_items i ON i.bill_id = b.id
                 WHERE b.client_id = c.id AND NOT b.cancelled AND b.pay_mode = 'account'), 0)
     - COALESCE((SELECT SUM(amount) FROM bulk_payments p WHERE p.client_id = c.id AND NOT p.cancelled), 0)
    )::float8 AS due
  FROM bulk_clients c`;

const BILLS = `
  SELECT b.id, b.client_id, b.bill_date::text, b.pay_mode, b.cancelled, SUM(i.amount)::float8 AS total,
    json_agg(json_build_object('name', i.name, 'unit', i.unit, 'quantity', i.quantity,
                               'rate', i.rate, 'amount', i.amount) ORDER BY i.id) AS items
  FROM bulk_bills b JOIN bulk_bill_items i ON i.bill_id = b.id
  WHERE b.bill_date BETWEEN $1 AND $2 AND ($3::int IS NULL OR b.client_id = $3)
  GROUP BY b.id ORDER BY b.bill_date, b.id`;

const PAYMENTS = `
  SELECT id, client_id, amount::float8, pay_date::text, method, cancelled FROM bulk_payments
  WHERE pay_date BETWEEN $1 AND $2 AND ($3::int IS NULL OR client_id = $3)
  ORDER BY pay_date, id`;

async function listProducts(req, res) {
  res.json(await rows(`SELECT id, name, unit FROM products
                       WHERE status = 'active' AND NOT is_other ORDER BY name`));
}

async function listClients(req, res) {
  res.json(await rows(`${CLIENTS} ORDER BY c.active DESC, c.name`));
}

// The client and their agreed prices are saved together, or not at all.
async function createClient(req, res) {
  const c = req.body;
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const saved = await db.query(
      `INSERT INTO bulk_clients (name, mobile, address, pay_mode, opening_due, active)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [c.name, c.mobile, c.address, c.pay_mode, c.opening_due, c.active]);
    for (const r of c.rates) {
      await db.query('INSERT INTO bulk_rates (client_id, product_id, rate) VALUES ($1,$2,$3)',
        [saved.rows[0].id, r.product_id, r.rate]);
    }
    await db.query('COMMIT');
    res.status(201).json(saved.rows[0]);
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

async function updateClient(req, res) {
  const c = req.body;
  const [saved] = await rows(
    `UPDATE bulk_clients SET name=$1, mobile=$2, address=$3, pay_mode=$4, opening_due=$5, active=$6
     WHERE id=$7 RETURNING id`,
    [c.name, c.mobile, c.address, c.pay_mode, c.opening_due, c.active, req.params.id]);
  if (!saved) throw fail(404, 'Client not found');
  res.json(saved);
}

// Client, rates and one period's entries, with the balance brought forward.
async function getStatement(req, res) {
  const { from, to } = req.query;
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw fail(400, 'Invalid client');
  const [client] = await rows(`${CLIENTS} WHERE c.id = $1`, [id]);
  if (!client) throw fail(404, 'Client not found');
  const [{ brought }] = await rows(
    `SELECT (c.opening_due
       + COALESCE((SELECT SUM(i.amount) FROM bulk_bills b JOIN bulk_bill_items i ON i.bill_id = b.id
                   WHERE b.client_id = c.id AND NOT b.cancelled AND b.pay_mode = 'account' AND b.bill_date < $2), 0)
       - COALESCE((SELECT SUM(amount) FROM bulk_payments p
                   WHERE p.client_id = c.id AND NOT p.cancelled AND p.pay_date < $2), 0))::float8 AS brought
     FROM bulk_clients c WHERE c.id = $1`, [id, from]);
  res.json({
    client,
    brought_forward: brought,
    rates: await rows('SELECT product_id, rate::float8 FROM bulk_rates WHERE client_id = $1', [id]),
    bills: await rows(BILLS, [from, to, id]),
    payments: await rows(PAYMENTS, [from, to, id]),
  });
}

async function getRates(req, res) {
  res.json(await rows('SELECT product_id, rate::float8 FROM bulk_rates WHERE client_id = $1', [req.params.id]));
}

async function setRate(req, res) {
  const key = [req.params.id, req.params.productId];
  if (req.body.rate === null) {
    await pool.query('DELETE FROM bulk_rates WHERE client_id = $1 AND product_id = $2', key);
  } else {
    await pool.query(
      `INSERT INTO bulk_rates (client_id, product_id, rate) VALUES ($1,$2,$3)
       ON CONFLICT (client_id, product_id) DO UPDATE SET rate = EXCLUDED.rate`,
      [...key, req.body.rate]);
  }
  res.json({ success: true });
}

async function getDay(req, res) {
  const { from, to } = req.query;
  res.json({
    bills: await rows(BILLS, [from, to, null]),
    payments: await rows(PAYMENTS, [from, to, null]),
  });
}

async function createBill(req, res) {
  const { client_id, bill_date, pay_mode, items } = req.body;
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const client = await db.query('SELECT 1 FROM bulk_clients WHERE id = $1 AND active', [client_id]);
    if (!client.rows.length) throw fail(400, 'Choose an active client');
    const bill = await db.query(
      'INSERT INTO bulk_bills (client_id, bill_date, pay_mode) VALUES ($1,$2,$3) RETURNING id',
      [client_id, bill_date, pay_mode]);
    for (const item of items) {
      // Only the price agreed with this client; there is no fallback.
      const product = await db.query(
        `SELECT p.name, p.unit, r.rate FROM products p
         JOIN bulk_rates r ON r.product_id = p.id AND r.client_id = $2
         WHERE p.id = $1 AND p.status = 'active' AND NOT p.is_other`,
        [item.product_id, client_id]);
      if (!product.rows.length) throw fail(400, 'A product on this bill has no price for this client');
      const p = product.rows[0];
      await db.query(
        `INSERT INTO bulk_bill_items (bill_id, product_id, name, unit, quantity, rate)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [bill.rows[0].id, item.product_id, p.name, p.unit, item.quantity, p.rate]);
    }
    await db.query('COMMIT');
    res.status(201).json(bill.rows[0]);
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

async function createPayment(req, res) {
  const { client_id, amount, pay_date, method } = req.body;
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // Lock the client so two payments cannot both pass the check below.
    await db.query('SELECT 1 FROM bulk_clients WHERE id = $1 FOR UPDATE', [client_id]);
    const client = await db.query(`${CLIENTS} WHERE c.id = $1`, [client_id]);
    if (!client.rows.length) throw fail(404, 'Client not found');
    if (amount > client.rows[0].due) throw fail(400, 'Payment cannot be greater than the pending amount');
    const saved = await db.query(
      'INSERT INTO bulk_payments (client_id, amount, pay_date, method) VALUES ($1,$2,$3,$4) RETURNING id',
      [client_id, amount, pay_date, method]);
    await db.query('COMMIT');
    res.status(201).json(saved.rows[0]);
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

// Entries are cancelled, never deleted, so the history stays visible.
async function cancelBill(req, res) {
  await pool.query('UPDATE bulk_bills SET cancelled = true WHERE id = $1', [req.params.id]);
  res.json({ success: true });
}
async function cancelPayment(req, res) {
  await pool.query('UPDATE bulk_payments SET cancelled = true WHERE id = $1', [req.params.id]);
  res.json({ success: true });
}

module.exports = {
  listProducts, listClients, createClient, updateClient, getStatement, getRates, setRate,
  getDay, createBill, createPayment, cancelBill, cancelPayment,
};
