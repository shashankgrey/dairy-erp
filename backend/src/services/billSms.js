const pool = require('../config/db');
const { sendSms, smsMode, missingConfig } = require('../utils/fast2sms');
const { istParts, getSmsSettings, normalizeMobile } = require('./smsReminders');

// SMS to a permanent customer after every bill:
//   "Dear Ramesh, you bought Milk 500 ml, Curd 250 g for Rs.60 on 30-11-2026.
//    Total due Rs.1,240. - Sri Sai Esha Dairy Products"
//
// The bill is queued when it is saved and sent once the 10-minute undo
// window has passed. If the owner undoes the bill, the SMS is cancelled,
// so a customer never gets a message about a mistake.
const TEMPLATE_ENV = 'FAST2SMS_BILL_TEMPLATE_ID';
const DELAY_MINUTES = 10; // same as the Billing undo window
const VAR_MAX = 30;       // DLT allows up to 30 characters per variable

const money = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
function fmtDay(isoDay) {
  const [y, m, d] = isoDay.split('-');
  return `${d}-${m}-${y}`;
}

async function isEnabled(db = pool) {
  const r = await db.query(`SELECT value FROM settings WHERE key = 'bill_sms_enabled'`);
  return r.rows[0]?.value === 'true';
}

// Same rules as the Billing screen: 0.5 L -> "500 ml", 1.5 kg -> "1.5 kg".
function kindFor(unit) {
  const u = (unit || '').trim().toLowerCase();
  if (/^(l|lt|ltr|ltrs|litre|litres|liter|liters)$/.test(u)) return 'volume';
  if (/^(kg|kgs|kilo|kilos|kilogram|kilograms)$/.test(u)) return 'weight';
  return 'count';
}
function qtyLabel(q, unit) {
  const n = Math.round(Number(q) * 100) / 100;
  const kind = kindFor(unit);
  if (kind === 'count') return n === 1 ? '' : `${n}`;
  const big = kind === 'volume' ? 'L' : 'kg';
  const small = kind === 'volume' ? 'ml' : 'g';
  return n < 1 ? `${Math.round(n * 1000)} ${small}` : `${n} ${big}`;
}

// "Milk 500 ml, Curd 250 g" -- kept within one DLT variable (30 chars);
// longer bills end in "+2 more".
function itemsText(lines) {
  const parts = lines.map((l) => {
    const q = qtyLabel(l.quantity, l.unit);
    return q ? `${l.name} ${q}` : l.name;
  });
  let out = '';
  for (let i = 0; i < parts.length; i += 1) {
    const rest = parts.length - i - 1;
    const tail = rest ? ` +${rest} more` : '';
    const next = out ? `${out}, ${parts[i]}` : parts[i];
    if (next.length + tail.length <= VAR_MAX) { out = next; continue; }
    const left = parts.length - i;
    if (!out) return `${parts[i].slice(0, VAR_MAX - 8)} +${left - 1} more`.slice(0, VAR_MAX);
    return `${out} +${left} more`.slice(0, VAR_MAX);
  }
  return out;
}

// The 5 variables, in the exact order of the DLT template below.
function buildVariables({ name, items, total, day, due }) {
  return [String(name).slice(0, 20), items, money(total), fmtDay(day), money(due)];
}

function templateText(shopName) {
  return `Dear {#var#}, you bought {#var#} for Rs.{#var#} on {#var#}. Total due Rs.{#var#}. - ${shopName}`;
}

function renderText(shopName, vars) {
  let i = 0;
  return templateText(shopName).replace(/\{#var#\}/g, () => vars[i++]);
}

// Called right after a bill is saved. Never throws: a problem with SMS
// must never stop a bill from being saved. Returns true when queued.
async function queueForBill({ customerId, purchaseIds, total }) {
  try {
    if (!customerId || !purchaseIds?.length) return false;
    if (!(await isEnabled())) return false;
    const c = await pool.query('SELECT mobile_number FROM customers WHERE id = $1', [customerId]);
    const mobile = normalizeMobile(c.rows[0]?.mobile_number);
    if (!mobile) return false;
    await pool.query(
      `INSERT INTO bill_sms (customer_id, purchase_ids, mobile, amount, status, mode, send_after)
       VALUES ($1, $2, $3, $4, 'queued', $5, NOW() + make_interval(mins => $6))`,
      [customerId, purchaseIds, mobile, total, smsMode(), DELAY_MINUTES]
    );
    return true;
  } catch (err) {
    console.error('[sms] could not queue bill SMS:', err.message);
    return false;
  }
}

// Called when a bill is undone.
async function cancelForPurchases(purchaseIds, db = pool) {
  await db.query(
    `UPDATE bill_sms SET status = 'cancelled' WHERE status = 'queued' AND purchase_ids && $1::int[]`,
    [purchaseIds]
  );
}

// Sends every queued bill SMS whose wait is over. Runs every minute.
// FOR UPDATE SKIP LOCKED means two servers can never send the same one.
async function processQueue() {
  const client = await pool.connect();
  let handled = 0;
  try {
    for (;;) {
      await client.query('BEGIN');
      const q = await client.query(
        `SELECT b.id, b.customer_id, b.purchase_ids, b.mobile, c.full_name, c.outstanding_balance
         FROM bill_sms b JOIN customers c ON c.id = b.customer_id
         WHERE b.status = 'queued' AND b.send_after <= NOW()
         ORDER BY b.id LIMIT 1 FOR UPDATE OF b SKIP LOCKED`
      );
      const row = q.rows[0];
      if (!row) { await client.query('COMMIT'); break; }

      // Use what is still on the bill (an entry may have been deleted since).
      const lines = await client.query(
        `SELECT COALESCE(pr.name, CASE WHEN p.notes IS NOT NULL THEN p.notes ELSE p.custom_product_name END) AS name,
                COALESCE(pr.unit, p.custom_unit) AS unit,
                p.quantity, p.total_amount, to_char(p.purchase_date, 'YYYY-MM-DD') AS day
         FROM purchases p LEFT JOIN products pr ON pr.id = p.product_id
         WHERE p.id = ANY($1::int[]) ORDER BY p.id`,
        [row.purchase_ids]
      );
      if (!lines.rows.length) {
        await client.query(`UPDATE bill_sms SET status = 'cancelled' WHERE id = $1`, [row.id]);
        await client.query('COMMIT');
        continue;
      }

      const settings = await getSmsSettings(client);
      const total = lines.rows.reduce((s, l) => s + Number(l.total_amount), 0);
      const variables = buildVariables({
        name: row.full_name,
        items: itemsText(lines.rows),
        total,
        day: lines.rows[0].day,
        due: row.outstanding_balance,
      });
      const text = renderText(settings.shopName, variables);
      const result = await sendSms({ mobile: row.mobile, text, variables, templateEnv: TEMPLATE_ENV });
      await client.query(
        `UPDATE bill_sms SET status = $2, message = $3, error = $4, provider_request_id = $5,
                amount = $6, mode = $7, sent_at = NOW() WHERE id = $1`,
        [row.id, result.status, text, result.error || null, result.requestId || null, total, smsMode()]
      );
      await client.query('COMMIT');
      handled += 1;
      if (!result.ok) console.error(`[sms] bill SMS to ${row.full_name} failed: ${result.error}`);
    }
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
  return handled;
}

// For the SMS Reminders page.
async function getOverview() {
  const [settings, enabled, recent] = await Promise.all([
    getSmsSettings(),
    isEnabled(),
    pool.query(
      `SELECT b.id, b.status, b.error, b.amount, b.created_at, b.sent_at, c.full_name
       FROM bill_sms b LEFT JOIN customers c ON c.id = b.customer_id
       WHERE b.status <> 'cancelled'
       ORDER BY b.id DESC LIMIT 15`
    ),
  ]);
  const { today } = istParts();
  const sample = buildVariables({ name: 'Ramesh', items: 'Milk 500 ml, Curd 250 g', total: 60, day: today, due: 1240 });
  return {
    enabled,
    delayMinutes: DELAY_MINUTES,
    templateText: templateText(settings.shopName),
    preview: renderText(settings.shopName, sample),
    missingConfig: missingConfig(smsMode(), TEMPLATE_ENV),
    recent: recent.rows,
  };
}

module.exports = {
  itemsText, buildVariables, templateText, renderText,
  queueForBill, cancelForPurchases, processQueue, getOverview, TEMPLATE_ENV,
};
