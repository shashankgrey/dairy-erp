const pool = require('../config/db');
const { sendSms, smsMode, missingConfig } = require('../utils/fast2sms');
const { istParts, getSmsSettings, normalizeMobile } = require('./smsReminders');

// Thank-you SMS after a payment is recorded:
//   "Dear Ramesh, we received Rs.1,240 on 30-11-2026. Balance due Rs.0.
//    Thank you - Sri Sai Esha Dairy Products"
// Sent a few minutes later, so a payment typed by mistake and deleted
// straight away never reaches the customer.
const TEMPLATE_ENV = 'FAST2SMS_PAYMENT_TEMPLATE_ID';
const DELAY_MINUTES = 5;

const money = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
function fmtDay(isoDay) {
  const [y, m, d] = isoDay.split('-');
  return `${d}-${m}-${y}`;
}

async function isEnabled(db = pool) {
  const r = await db.query(`SELECT value FROM settings WHERE key = 'payment_sms_enabled'`);
  return r.rows[0]?.value === 'true';
}

// The 4 variables, in the exact order of the DLT template below.
function buildVariables({ name, amount, day, due }) {
  return [String(name).slice(0, 20), money(amount), fmtDay(day), money(due)];
}

function templateText(shopName) {
  return `Dear {#var#}, we received Rs.{#var#} on {#var#}. Balance due Rs.{#var#}. Thank you - ${shopName}`;
}

function renderText(shopName, vars) {
  let i = 0;
  return templateText(shopName).replace(/\{#var#\}/g, () => vars[i++]);
}

// Never throws: SMS trouble must never stop a payment being recorded.
async function queueForPayment(payment) {
  try {
    if (!(await isEnabled())) return false;
    const c = await pool.query('SELECT mobile_number FROM customers WHERE id = $1', [payment.customer_id]);
    const mobile = normalizeMobile(c.rows[0]?.mobile_number);
    if (!mobile) return false;
    await pool.query(
      `INSERT INTO payment_sms (payment_id, customer_id, mobile, amount, status, mode, send_after)
       VALUES ($1, $2, $3, $4, 'queued', $5, NOW() + make_interval(mins => $6))`,
      [payment.id, payment.customer_id, mobile, payment.amount, smsMode(), DELAY_MINUTES]
    );
    return true;
  } catch (err) {
    console.error('[sms] could not queue payment SMS:', err.message);
    return false;
  }
}

async function processQueue() {
  const client = await pool.connect();
  let handled = 0;
  try {
    for (;;) {
      await client.query('BEGIN');
      const q = await client.query(
        `SELECT s.id, s.payment_id, s.mobile, c.full_name, c.outstanding_balance,
                p.amount, to_char(p.payment_date, 'YYYY-MM-DD') AS day
         FROM payment_sms s
         JOIN customers c ON c.id = s.customer_id
         LEFT JOIN payments p ON p.id = s.payment_id
         WHERE s.status = 'queued' AND s.send_after <= NOW()
         ORDER BY s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED`
      );
      const row = q.rows[0];
      if (!row) { await client.query('COMMIT'); break; }
      if (!row.payment_id) { // payment was deleted
        await client.query(`UPDATE payment_sms SET status = 'cancelled' WHERE id = $1`, [row.id]);
        await client.query('COMMIT');
        continue;
      }
      const settings = await getSmsSettings(client);
      const variables = buildVariables({ name: row.full_name, amount: row.amount, day: row.day, due: row.outstanding_balance });
      const text = renderText(settings.shopName, variables);
      const result = await sendSms({ mobile: row.mobile, text, variables, templateEnv: TEMPLATE_ENV });
      await client.query(
        `UPDATE payment_sms SET status = $2, message = $3, error = $4, provider_request_id = $5,
                amount = $6, mode = $7, sent_at = NOW() WHERE id = $1`,
        [row.id, result.status, text, result.error || null, result.requestId || null, row.amount, smsMode()]
      );
      await client.query('COMMIT');
      handled += 1;
      if (!result.ok) console.error(`[sms] payment SMS to ${row.full_name} failed: ${result.error}`);
    }
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
  return handled;
}

async function getOverview() {
  const [settings, enabled, recent] = await Promise.all([
    getSmsSettings(),
    isEnabled(),
    pool.query(
      `SELECT s.id, s.status, s.error, s.amount, s.created_at, s.sent_at, c.full_name
       FROM payment_sms s LEFT JOIN customers c ON c.id = s.customer_id
       WHERE s.status <> 'cancelled'
       ORDER BY s.id DESC LIMIT 15`
    ),
  ]);
  const { today } = istParts();
  return {
    enabled,
    delayMinutes: DELAY_MINUTES,
    templateText: templateText(settings.shopName),
    preview: renderText(settings.shopName, buildVariables({ name: 'Ramesh', amount: 1240, day: today, due: 0 })),
    missingConfig: missingConfig(smsMode(), TEMPLATE_ENV),
    recent: recent.rows,
  };
}

module.exports = { buildVariables, templateText, renderText, queueForPayment, processQueue, getOverview, TEMPLATE_ENV };
