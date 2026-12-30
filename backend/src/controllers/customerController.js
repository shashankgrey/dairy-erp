const pool = require('../config/db');

const SORTABLE_COLUMNS = [
  'full_name',
  'customer_code',
  'outstanding_balance',
  'total_amount',
  'created_at',
];

// The shop's own customer numbers: digits only, stored without leading
// zeros so "007" and "7" can't both exist. Old auto codes (CUST-0001)
// stay valid as long as they aren't changed.
function normalizeCode(raw) {
  const s = String(raw ?? '').trim();
  return /^\d{1,9}$/.test(s) ? String(Number(s)) : null;
}

// Returns an error message, or null if the number can be used.
async function checkCode(code, { ignoreId = null, existingCode = null } = {}) {
  if (existingCode !== null && code === existingCode) return null; // unchanged
  if (!normalizeCode(code)) return 'Customer number must be digits only, for example 1, 10 or 105';
  const r = await pool.query(
    'SELECT id, full_name, active FROM customers WHERE customer_code = $1 AND ($2::int IS NULL OR id <> $2)',
    [normalizeCode(code), ignoreId]
  );
  if (r.rows.length) {
    const c = r.rows[0];
    return `Number ${normalizeCode(code)} is already given to ${c.full_name}${c.active ? '' : ' (archived)'}`;
  }
  return null;
}

// GET /api/customers/next-code -- suggestion for the Add Customer form:
// one more than the highest number used so far.
async function nextCode(req, res) {
  const r = await pool.query(
    `SELECT COALESCE(MAX(customer_code::bigint), 0) + 1 AS next
     FROM customers WHERE customer_code ~ '^[0-9]{1,9}$'`
  );
  res.json({ next: String(r.rows[0].next) });
}

// GET /api/customers?search=&page=1&limit=20&sortBy=customer_code&sortOrder=asc&status=active|archived|all&balance=owing|clear
async function listCustomers(req, res) {
  const {
    search = '',
    page = 1,
    limit = 20,
    sortBy = 'customer_code',
    sortOrder = 'asc',
    status = 'active',
    balance = 'all',
  } = req.query;

  const sortColumn = SORTABLE_COLUMNS.includes(sortBy)
    ? sortBy
    : 'customer_code';

  const sortDir = sortOrder.toLowerCase() === 'desc'
    ? 'DESC'
    : 'ASC';

  // Customer numbers sort as numbers (2 before 10), old text codes after.
  const orderBy = sortColumn === 'customer_code'
    ? `CASE WHEN c.customer_code ~ '^[0-9]{1,9}$' THEN c.customer_code::bigint END ${sortDir} NULLS LAST, c.customer_code ${sortDir}`
    : `${sortColumn} ${sortDir}`;

  const pageNum = Math.max(1, parseInt(page) || 1);

  const requestedLimit = parseInt(limit) || 20;
  const pageSize = Math.min(1000, Math.max(1, requestedLimit));

  const offset = (pageNum - 1) * pageSize;

  const conditions = [];
  const params = [];

  if (status === 'active') {
    conditions.push('c.active = true');
  } else if (status === 'archived') {
    conditions.push('c.active = false');
  }

  if (balance === 'owing') {
    conditions.push('c.outstanding_balance > 0');
  } else if (balance === 'clear') {
    conditions.push('c.outstanding_balance <= 0');
  }

  if (search.trim()) {
    params.push(`%${search.trim()}%`);

    conditions.push(`
      (
        c.full_name ILIKE $${params.length}
        OR c.mobile_number ILIKE $${params.length}
        OR c.customer_code ILIKE $${params.length}
      )
    `);
  }

  const whereClause = conditions.length
    ? `WHERE ${conditions.join(' AND ')}`
    : '';

  const countResult = await pool.query(
    `SELECT COUNT(*)
     FROM customers c
     ${whereClause}`,
    params
  );

  const total = parseInt(countResult.rows[0].count);

  // Typing a number (e.g. "10") puts customer No. 10 at the top.
  let exactFirst = '';
  if (/^\d+$/.test(search.trim())) {
    params.push(normalizeCode(search.trim()) ?? search.trim());
    exactFirst = `(c.customer_code = $${params.length}::text) DESC, `;
  }

  params.push(pageSize, offset);

  const dataResult = await pool.query(
    `SELECT
        c.*,
        COALESCE(p.total_amount, 0) AS total_amount,
        COALESCE(pay.total_paid, 0) AS total_paid
     FROM customers c
     LEFT JOIN (
       SELECT customer_id, SUM(total_amount) AS total_amount
       FROM purchases
       GROUP BY customer_id
     ) p ON p.customer_id = c.id
     LEFT JOIN (
       SELECT customer_id, SUM(amount) AS total_paid
       FROM payments
       GROUP BY customer_id
     ) pay ON pay.customer_id = c.id
     ${whereClause}
     ORDER BY ${exactFirst}${orderBy}
     LIMIT $${params.length - 1}
     OFFSET $${params.length}`,
    params
  );


  res.json({
    data: dataResult.rows,
    pagination: {
      page: pageNum,
      limit: pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    },
  });
}


async function getCustomer(req, res) {
  const result = await pool.query(
    'SELECT * FROM customers WHERE id = $1',
    [req.params.id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'Customer not found' });
  }

  res.json(result.rows[0]);
}


async function getPurchaseHistory(req, res) {
  const { page = 1, limit = 20, product_id, from_date, to_date } = req.query;

  const pageNum = Math.max(1, parseInt(page) || 1);
  const pageSize = Math.min(1000, Math.max(1, parseInt(limit) || 20));
  const offset = (pageNum - 1) * pageSize;

  const conditions = ['p.customer_id = $1'];
  const params = [req.params.id];

  if (product_id) {
    params.push(product_id);
    conditions.push(`p.product_id = $${params.length}`);
  }
  if (from_date) {
    params.push(from_date);
    conditions.push(`p.purchase_date >= $${params.length}`);
  }
  if (to_date) {
    params.push(to_date);
    conditions.push(`p.purchase_date <= $${params.length}`);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  const countResult = await pool.query(
    `SELECT COUNT(*) FROM purchases p ${whereClause}`,
    params
  );

  const total = parseInt(countResult.rows[0].count);
  const dataParams = [...params, pageSize, offset];

  const result = await pool.query(
    `SELECT p.*,
            COALESCE(pr.name, p.custom_product_name || COALESCE(' (' || p.notes || ')', '')) AS product_name,
            COALESCE(pr.unit, p.custom_unit) AS unit
     FROM purchases p
     LEFT JOIN products pr ON pr.id = p.product_id
     ${whereClause}
     ORDER BY p.purchase_date DESC, p.id DESC
     LIMIT $${dataParams.length - 1}
     OFFSET $${dataParams.length}`,
    dataParams
  );

  res.json({
    data: result.rows,
    pagination: {
      page: pageNum,
      limit: pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    },
  });
}


async function createCustomer(req, res) {
  const { full_name, mobile_number, address, email, notes } = req.body;

  const existing = await pool.query(
    'SELECT * FROM customers WHERE mobile_number = $1',
    [mobile_number]
  );

  if (existing.rows.length > 0) {
    const match = existing.rows[0];

    if (match.active) {
      return res.status(409).json({
        error: `This mobile number is already registered to ${match.full_name}`,
      });
    }

    const codeError = await checkCode(req.body.customer_code, { ignoreId: match.id, existingCode: match.customer_code });
    if (codeError) return res.status(409).json({ error: codeError });
    const code = normalizeCode(req.body.customer_code) ?? match.customer_code;

    const restored = await pool.query(
      `UPDATE customers
       SET active = true, full_name = $1, address = $2, email = $3, notes = $4, customer_code = $5
       WHERE id = $6
       RETURNING *`,
      [full_name, address || null, email || null, notes || null, code, match.id]
    );

    return res.status(201).json({ ...restored.rows[0], restored: true });
  }

  const codeError = await checkCode(req.body.customer_code);
  if (codeError) return res.status(409).json({ error: codeError });

  const result = await pool.query(
    `INSERT INTO customers (customer_code, full_name, mobile_number, address, email, notes)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [normalizeCode(req.body.customer_code), full_name, mobile_number, address || null, email || null, notes || null]
  );

  res.status(201).json({ ...result.rows[0], restored: false });
}


async function updateCustomer(req, res) {
  const { full_name, mobile_number, address, email, notes } = req.body;

  const conflict = await pool.query(
    `SELECT id, full_name FROM customers WHERE mobile_number = $1 AND id != $2`,
    [mobile_number, req.params.id]
  );

  if (conflict.rows.length > 0) {
    return res.status(409).json({
      error: `This mobile number is already registered to ${conflict.rows[0].full_name}`,
    });
  }

  const current = await pool.query('SELECT customer_code FROM customers WHERE id = $1', [req.params.id]);
  if (current.rows.length === 0) {
    return res.status(404).json({ error: 'Customer not found' });
  }
  const existingCode = current.rows[0].customer_code;
  const codeError = await checkCode(req.body.customer_code, { ignoreId: Number(req.params.id), existingCode });
  if (codeError) return res.status(409).json({ error: codeError });
  const code = req.body.customer_code === existingCode ? existingCode : normalizeCode(req.body.customer_code);

  const result = await pool.query(
    `UPDATE customers
     SET full_name = $1, mobile_number = $2, address = $3, email = $4, notes = $5, customer_code = $6
     WHERE id = $7
     RETURNING *`,
    [full_name, mobile_number, address || null, email || null, notes || null, code, req.params.id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'Customer not found' });
  }

  res.json(result.rows[0]);
}


async function deleteCustomer(req, res) {
  const hasPurchases = await pool.query(
    `SELECT 1 FROM purchases WHERE customer_id = $1 LIMIT 1`,
    [req.params.id]
  );

  if (hasPurchases.rows.length > 0) {
    await pool.query('UPDATE customers SET active = false WHERE id = $1', [req.params.id]);
    return res.json({ success: true, archived: true });
  }

  await pool.query('DELETE FROM customers WHERE id = $1', [req.params.id]);
  res.json({ success: true, archived: false });
}


async function restoreCustomer(req, res) {
  await pool.query('UPDATE customers SET active = true WHERE id = $1', [req.params.id]);
  res.json({ success: true });
}


async function getMonthlyBill(req, res) {
  const { year, month } = req.query;

  const customer = await pool.query('SELECT * FROM customers WHERE id = $1', [req.params.id]);

  if (customer.rows.length === 0) {
    return res.status(404).json({ error: 'Customer not found' });
  }

  const items = await pool.query(
    `SELECT COALESCE(pr.name, p.custom_product_name) AS product,
        COALESCE(pr.unit, p.custom_unit) AS unit, SUM(p.quantity) AS quantity,
        ROUND(SUM(p.total_amount) / SUM(p.quantity), 2) AS avg_price,
        SUM(p.total_amount) AS subtotal
     FROM purchases p
     LEFT JOIN products pr ON pr.id = p.product_id
     WHERE p.customer_id = $1
       AND EXTRACT(YEAR FROM p.purchase_date) = $2
       AND EXTRACT(MONTH FROM p.purchase_date) = $3
     GROUP BY 1, 2
     ORDER BY (COALESCE(pr.name, p.custom_product_name) = 'Others'), 1`,
    [req.params.id, year, month]
  );

  const paymentsResult = await pool.query(
    `SELECT COALESCE(SUM(amount), 0) AS total
     FROM payments
     WHERE customer_id = $1
       AND EXTRACT(YEAR FROM payment_date) = $2
       AND EXTRACT(MONTH FROM payment_date) = $3`,
    [req.params.id, year, month]
  );

  const total = items.rows.reduce((sum, i) => sum + parseFloat(i.subtotal), 0);

  res.json({
    customer: customer.rows[0],
    year,
    month,
    items: items.rows,
    total: Math.round(total * 100) / 100,
    paidThisMonth: parseFloat(paymentsResult.rows[0].total),
  });
}


module.exports = {
  nextCode,
  getMonthlyBill,
  listCustomers,
  getCustomer,
  getPurchaseHistory,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  restoreCustomer,
};