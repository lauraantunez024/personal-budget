import { UserError, toCents } from './util.js';
import { saveTransaction } from './ledger.js';
import { matchPaypalMoves } from './budget.js';

export const plaidReady = () => Boolean(process.env.PLAID_CLIENT_ID && process.env.PLAID_SECRET);
const base = () => process.env.PLAID_BASE_URL || `https://${process.env.PLAID_ENV === 'production' ? 'production' : 'sandbox'}.plaid.com`;

async function call(path, body) {
  if (!plaidReady()) throw new UserError('Bank connections are not set up yet. Add your Plaid keys to the .env file.');
  let res;
  try {
    res = await fetch(base() + path, {
      method: 'POST', signal: AbortSignal.timeout(60_000),
      headers: { 'content-type': 'application/json', 'PLAID-CLIENT-ID': process.env.PLAID_CLIENT_ID, 'PLAID-SECRET': process.env.PLAID_SECRET },
      body: JSON.stringify(body),
    });
  } catch { throw new UserError("Couldn't reach Plaid. Check your internet connection and try again.", 502); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new UserError(data.display_message || data.error_message || `Plaid returned an error (${res.status}).`, 502);
    e.code = data.error_code; throw e;
  }
  return data;
}

export async function linkToken(db, itemId) {
  const item = itemId && db.get('SELECT * FROM plaid_items WHERE id=?', itemId);
  const { link_token } = await call('/link/token/create', {
    client_name: 'Personal Budget', language: 'en', country_codes: ['US'], user: { client_user_id: 'owner' },
    ...(item ? { access_token: item.access_token } : { products: ['transactions'], transactions: { days_requested: 730 } }),
  });
  return link_token;
}

export async function exchange(db, publicToken, institution) {
  const r = await call('/item/public_token/exchange', { public_token: publicToken });
  db.run('INSERT INTO plaid_items (id, institution, access_token) VALUES (?,?,?)', r.item_id, institution || 'Bank', r.access_token);
  return r.item_id;
}

async function pull(item) {
  // If data changes while paging, Plaid asks for a restart from the first cursor.
  for (let attempt = 0; ; attempt++) {
    let cursor = item.cursor;
    const out = { accounts: [], added: [], modified: [], removed: [] };
    try {
      for (;;) {
        const r = await call('/transactions/sync', { access_token: item.access_token, count: 500, ...(cursor ? { cursor } : {}) });
        if (r.accounts?.length) out.accounts = r.accounts;
        for (const k of ['added', 'modified', 'removed']) out[k].push(...r[k]);
        cursor = r.next_cursor;
        if (!r.has_more) break;
      }
      if (!out.accounts.length) out.accounts = (await call('/accounts/get', { access_token: item.access_token })).accounts;
      return { ...out, cursor };
    } catch (e) {
      if (e.code !== 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' || attempt >= 3) throw e;
    }
  }
}

export function applySync(db, item, data) {
  const result = { added: 0, updated: 0, removed: 0, skipped: 0 };
  db.tx(() => {
    const mine = new Map();
    for (const a of data.accounts) {
      const kind = a.type === 'credit' ? 'credit' : a.type === 'depository' ? (/savings|cd|money market/.test(a.subtype ?? '') ? 'savings' : 'checking') : 'other';
      const raw = a.balances.current ?? a.balances.available ?? 0;
      const cents = toCents(raw) * (a.type === 'credit' || a.type === 'loan' ? -1 : 1); // what you owe is negative
      db.run(`INSERT INTO accounts (name,kind,source,external_id,item_id,reported_cents,in_budget,is_loan) VALUES (?,?,'plaid',?,?,?,?,?)
        ON CONFLICT(external_id) DO UPDATE SET reported_cents=excluded.reported_cents, is_loan=excluded.is_loan, in_budget=CASE WHEN excluded.is_loan=1 THEN 0 ELSE in_budget END`,
        `${item.institution} ${a.name}${a.mask ? ` ••${a.mask}` : ''}`, kind, a.account_id, item.id, cents, kind === 'other' ? 0 : 1, a.type === 'loan' ? 1 : 0);
      mine.set(a.account_id, db.get('SELECT * FROM accounts WHERE external_id=?', a.account_id));
    }
    for (const t of [...data.added, ...data.modified]) {
      const account = mine.get(t.account_id) ?? db.get('SELECT * FROM accounts WHERE external_id=?', t.account_id);
      if (!account || account.kind === 'other' || (t.iso_currency_code && t.iso_currency_code !== 'USD') || !t.amount) { result.skipped++; continue; }
      const outcome = saveTransaction(db, account, {
        externalId: t.transaction_id, replaces: t.pending_transaction_id, date: t.authorized_date ?? t.date,
        description: t.name || t.merchant_name || 'No description', merchant: t.merchant_name || t.name,
        cents: -toCents(t.amount), pending: t.pending, pfc: t.personal_finance_category, // Plaid counts money out as positive
      });
      result[outcome === 'added' ? 'added' : 'updated']++;
    }
    for (const r of data.removed) {
      db.run('UPDATE paypal_moves SET transaction_id=NULL WHERE transaction_id IN (SELECT id FROM transactions WHERE external_id=?)', r.transaction_id);
      result.removed += Number(db.run(`DELETE FROM transactions WHERE external_id=? AND account_id IN (SELECT id FROM accounts WHERE item_id=?)`, r.transaction_id, item.id).changes);
    }
    db.run("UPDATE plaid_items SET cursor=?, last_sync=?, error=NULL WHERE id=?", data.cursor, new Date().toISOString(), item.id);
    matchPaypalMoves(db);
  });
  return result;
}

export async function syncBanks(db) {
  const total = { added: 0, updated: 0, removed: 0, errors: [] };
  for (const item of db.all('SELECT * FROM plaid_items')) {
    try {
      const r = applySync(db, item, await pull(item));
      for (const k of ['added', 'updated', 'removed']) total[k] += r[k];
    } catch (e) {
      const message = e.code === 'ITEM_LOGIN_REQUIRED' ? 'needs you to sign in again' : e.message;
      db.run('UPDATE plaid_items SET error=? WHERE id=?', message, item.id);
      total.errors.push(`${item.institution}: ${message}`);
    }
  }
  return total;
}
