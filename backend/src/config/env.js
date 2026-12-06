// Fails fast at startup if required environment variables are missing,
// instead of letting the app start successfully and then fail later
// with a confusing error buried inside a request (e.g. jwt.sign()
// throwing "secretOrPrivateKey must have a value" on the first login
// attempt, with no indication that JWT_SECRET was the problem).

const REQUIRED = ['JWT_SECRET'];
const RECOMMENDED = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];

function validateEnv() {
  const missing = REQUIRED.filter((key) => !process.env[key] || !process.env[key].trim());
  if (missing.length > 0) {
    console.error('\nMissing required environment variable(s):');
    missing.forEach((key) => console.error(`   - ${key}`));
    console.error('\nAdd these to backend\\.env before starting the server.\n');
    process.exit(1);
  }

  // Cloud Postgres (Neon, Render, etc.) uses a single DATABASE_URL
  // instead of the discrete DB_* variables -- only warn about missing
  // discrete vars when DATABASE_URL isn't set as the alternative.
  if (!process.env.DATABASE_URL) {
    const usingDefaults = RECOMMENDED.filter((key) => !process.env[key] || !process.env[key].trim());
    if (usingDefaults.length > 0) {
      console.warn('\nUsing built-in defaults for:', usingDefaults.join(', '));
      console.warn('(fine for local dev, but set these explicitly -- or set DATABASE_URL -- for anything else)\n');
    }
  }
  warnSmsConfig();
}

// SMS is optional: without config the app stays in safe test mode.
function warnSmsConfig() {
  const mode = (process.env.SMS_MODE || 'test').toLowerCase();
  if (mode === 'test') {
    console.log('SMS_MODE=test: SMS reminders are recorded but NOT sent.');
    return;
  }
  const need = ['FAST2SMS_API_KEY'].concat(mode === 'dlt' ? ['FAST2SMS_SENDER_ID', 'FAST2SMS_TEMPLATE_ID', 'FAST2SMS_BILL_TEMPLATE_ID', 'FAST2SMS_PAYMENT_TEMPLATE_ID'] : []);
  const missing = need.filter((k) => !process.env[k] || !process.env[k].trim());
  if (missing.length) console.warn(`SMS_MODE=${mode} but missing: ${missing.join(', ')} -- SMS sending will fail.`);
}

module.exports = { validateEnv, warnSmsConfig };