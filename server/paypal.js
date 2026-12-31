import { UserError, toCents, today, addDays, isoDate } from './util.js';
import { saveTransaction } from './ledger.js';
import { paypalAccount } from './budget.js';

export const paypalReady = () => Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_SECRET);
const base = () => process.env.PAYPAL_BASE_URL || (process.env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');

async function request(path, options) {
  let res;
  try { res = await fetch(base() + path, { ...options, signal: AbortSignal.timeout(60_000) }); }
  catch { throw new UserError("Couldn't reach PayPal. Check your internet connection and try again.", 502); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 403) throw new UserError('PayPal refused the request. Turn on "Transaction search" for your app at developer.paypal.com. It can take a few hours to start working.', 502);
  if (res.status === 401) throw new UserError('PayPal did not accept the client ID and secret in your .env file. Check they match PAYPAL_ENV (sandbox or live).', 502);
  if (!res.ok) throw new UserError(`PayPal: ${data.message || data.error_description || `error ${res.status}`}`, 502);
  return data;
}

// PayPal event codes say what kind of movement each line is.
export function paypalLabels(code, cents, bankFunded) {
  const group = code.slice(0, 3);
  if (group === 'T00') {
    if (cents > 0) return { kind: 'income' };
    // Paying with PayPal from your bank shows up in both places. The bank line is the one that counts.
    return bankFunded ? { kind: 'transfer' } : null; // null: work out the category from the description
  }
  if (group === 'T01') return { kind: 'expense', category: 'Fees' };
  if (group === 'T11') return cents < 0 ? { kind: 'income' } : { kind: 'expense', category: 'Other' }; // refund given / received
  return { kind: 'transfer' };
}

export function applyPaypal(db, details, balanceCents) {
  const account = paypalAccount(db);
  const result = { added: 0, updated: 0, skipped: 0 };
  const infos = details.map((d) => d.transaction_info);
  const funded = new Set(infos.filter((i) => i.transaction_event_code?.startsWith('T03')).map((i) => i.paypal_reference_id).filter(Boolean));
  db.tx(() => {
    for (const d of details) {
      const i = d.transaction_info;
      if (!['S', 'V'].includes(i.transaction_status) || i.transaction_amount?.currency_code !== 'USD') { result.skipped++; continue; }
      const cents = toCents(i.transaction_amount.value) + toCents(i.fee_amount?.value ?? 0); // after PayPal's fee
      if (!cents) { result.skipped++; continue; }
      const who = d.payer_info?.payer_name?.alternate_full_name || '';
      const what = d.cart_info?.item_details?.map((x) => x.item_name).filter(Boolean).join(', ') || i.transaction_subject || i.transaction_note || '';
      const labels = paypalLabels(i.transaction_event_code, cents, funded.has(i.transaction_id)) ?? undefined;
      const outcome = saveTransaction(db, account, {
        externalId: `${i.transaction_id}:${i.transaction_event_code}`, adopt: true,
        date: isoDate(new Date(i.transaction_initiation_date)), cents, labels,
        description: [what, who].filter(Boolean).join(' · ') || (labels?.kind === 'transfer' ? 'PayPal transfer' : 'PayPal payment'),
        merchant: labels?.kind === 'income' ? 'PayPal sales' : who || what || 'PayPal', sourceKey: 'PAYPAL SALES', sourceName: 'PayPal sales',
      });
      result[outcome === 'added' ? 'added' : 'updated']++;
    }
    if (balanceCents !== undefined) db.run('UPDATE accounts SET reported_cents=? WHERE id=?', balanceCents, account.id);
    db.setting('paypal_last_sync', new Date().toISOString());
  });
  return result;
}

export async function syncPaypal(db) {
  if (!paypalReady()) throw new UserError('PayPal is not connected yet. Add your PayPal keys to the .env file.');
  const auth = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_SECRET}`).toString('base64');
  const { access_token } = await request('/v1/oauth2/token', {
    method: 'POST', headers: { authorization: `Basic ${auth}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials',
  });
  const get = (path) => request(path, { headers: { authorization: `Bearer ${access_token}` } });

  const last = db.setting('paypal_last_sync');
  let from = last ? addDays(last.slice(0, 10), -10) : addDays(today(), -365);
  const details = new Map();
  while (from <= today()) { // PayPal allows at most 31 days per request
    const to = addDays(from, 29);
    const end = to >= today() ? new Date() : new Date(`${to}T23:59:59Z`);
    for (let page = 1, pages = 1; page <= pages; page++) {
      const q = new URLSearchParams({
        start_date: `${from}T00:00:00Z`, end_date: end.toISOString().replace(/\.\d+Z/, 'Z'),
        fields: 'transaction_info,payer_info,cart_info', page_size: '500', page: String(page),
      });
      const r = await get(`/v1/reporting/transactions?${q}`);
      pages = r.total_pages || 1;
      for (const d of r.transaction_details ?? []) details.set(`${d.transaction_info.transaction_id}:${d.transaction_info.transaction_event_code}`, d);
    }
    from = addDays(to, 1);
  }
  const balances = await get('/v1/reporting/balances?currency_code=USD');
  const usd = balances.balances?.find((b) => b.currency === 'USD');
  return applyPaypal(db, [...details.values()], usd ? toCents(usd.total_balance.value) : 0);
}
