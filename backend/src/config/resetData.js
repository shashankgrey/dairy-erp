// Empties the database for a fresh start, keeping ONLY the login
// account(s). Deletes products, customers, bills, payments, stock
// history, suppliers, settings and SMS history, and restarts the
// customer / supplier codes at 0001. There is no undo: make a Neon
// backup branch first.
//
// Run:  node src/config/resetData.js
// It shows which database it is connected to and how much it will
// delete, then waits for you to type the confirmation.
require('dotenv').config();
const readline = require('readline');
const pool = require('./db');

const KEEP = ['users'];
const CONFIRM = 'DELETE EVERYTHING';

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a); }));
}

async function main() {
  const db = await pool.query('SELECT current_database() AS name, inet_server_addr()::text AS host');
  const where = process.env.DATABASE_URL
    ? new URL(process.env.DATABASE_URL).host
    : `${db.rows[0].host || 'local'} / ${db.rows[0].name}`;

  const tables = (await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
  )).rows.map((r) => r.tablename).filter((t) => !KEEP.includes(t));

  console.log(`\nDatabase: ${where}\n`);
  for (const t of tables) {
    const n = (await pool.query(`SELECT COUNT(*)::int AS n FROM "${t}"`)).rows[0].n;
    console.log(`  will empty  ${t.padEnd(20)} ${n} rows`);
  }
  const users = (await pool.query('SELECT email FROM users ORDER BY id')).rows.map((u) => u.email);
  console.log(`  will KEEP   users               ${users.join(', ') || '(none!)'}\n`);
  if (!users.length) console.log('  Warning: there is no login account. Create one afterwards with seedAdmin.js.\n');

  const answer = await ask(`Type ${CONFIRM} to continue (anything else cancels): `);
  if (answer.trim() !== CONFIRM) {
    console.log('Cancelled. Nothing was changed.');
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (tables.length) {
      await client.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
    }
    await client.query(`ALTER SEQUENCE IF EXISTS customer_code_seq RESTART WITH 1`);
    await client.query(`ALTER SEQUENCE IF EXISTS supplier_code_seq RESTART WITH 1`);
    await client.query('COMMIT');
    console.log(`\n✓ Done. ${tables.length} tables emptied; login account kept. Fresh start ready.`);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('\n✗ Reset failed, nothing was changed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
  }
}

main()
  .catch((err) => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());
