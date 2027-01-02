import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { recoverBuilds } from './workshop.js';
import { plaidReady, syncBanks } from './plaid.js';
import { paypalReady, syncPaypal } from './paypal.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
// Empty lines left over from .env.example mean "not set".
for (const k of ['ANTHROPIC_API_KEY', 'PLAID_CLIENT_ID', 'PLAID_SECRET', 'PAYPAL_CLIENT_ID', 'PAYPAL_SECRET',
  'YOUTUBE_API_KEY', 'REDDIT_CLIENT_ID', 'REDDIT_SECRET', 'X_BEARER_TOKEN', 'ETSY_API_KEY', 'ETSY_SHARED_SECRET']) if (process.env[k] === '') delete process.env[k];

const demo = process.argv.includes('--demo');
const dir = path.join(root, 'data', demo ? 'demo' : 'real');
if (demo) fs.rmSync(dir, { recursive: true, force: true }); // the demo starts fresh every time
const db = openDb(path.join(dir, 'budget.db'));
const filesDir = path.join(dir, 'products');
fs.mkdirSync(filesDir, { recursive: true });
if (demo) await (await import('./demo.js')).seed(db, filesDir);
recoverBuilds(db);

const port = Number(process.env.PORT) || (demo ? 4174 : 4173);
createApp(db, { filesDir, demo }).listen(port, '127.0.0.1', (err) => {
  if (err) {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is busy. The app may already be running at http://localhost:${port}` : err.message);
    process.exit(1);
  }
  console.log(`\n  Your budget${demo ? ' (demo, made-up numbers)' : ''} is open at http://localhost:${port}\n  Press Ctrl+C to stop.\n`);
});

if (!demo) {
  const refresh = async () => {
    if (plaidReady()) (await syncBanks(db)).errors.forEach((e) => console.error(`Bank sync: ${e}`));
    if (paypalReady()) await syncPaypal(db);
  };
  const run = () => refresh().catch((e) => console.error(`Sync: ${e.message}`));
  run();
  setInterval(run, 6 * 3600_000);
}
