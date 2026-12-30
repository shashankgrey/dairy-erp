require('dotenv').config();

const { validateEnv } = require('./src/config/env');

validateEnv();

const app = require('./src/app');
const { applySchema } = require('./src/config/applySchema');
const { startAutoScheduler } = require('./src/services/smsReminders');

const PORT = process.env.PORT || 4000;

// Render's free plan puts the server to sleep after 15 minutes with no
// visits, and the first visit after that waits up to a minute. With
// KEEP_AWAKE=true the server visits its own public address every 10
// minutes, so it never falls asleep and the app opens straight away.
// Turn it on for PRODUCTION only: the free plan gives 750 hours a month,
// enough for one always-on server but not two.
function startKeepAwake() {
  const base = process.env.KEEP_AWAKE_URL || process.env.RENDER_EXTERNAL_URL;
  if (process.env.KEEP_AWAKE !== 'true' || !base) return;
  const url = `${base.replace(/\/$/, '')}/api/health`;
  setInterval(() => {
    fetch(url).catch((err) => console.warn('Keep-awake ping failed:', err.message));
  }, 10 * 60 * 1000);
  console.log(`✓ Keep-awake on (${url} every 10 minutes)`);
}

async function start() {
  // Update the database first, so new code never meets an old schema.
  try {
    await applySchema();
    console.log('✓ Database schema is up to date');
  } catch (err) {
    // Stop here: Render then keeps the previous working version live
    // instead of switching to one that would fail on every request.
    console.error('✗ Could not update the database schema:', err.message);
    process.exit(1);
  }

  app.listen(PORT, () => {
    console.log(`Dairy ERP backend running on http://localhost:${PORT}`);
    startAutoScheduler();
    startKeepAwake();
  });
}

start();
