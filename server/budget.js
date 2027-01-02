import { UserError, today, addDays, addMonths, monthStart, daysBetween, usd } from './util.js';

const INVEST_CATEGORY = 'Investing costs';

export function accounts(db) {
  return db.all(`SELECT a.id, a.name, CASE WHEN a.is_loan=1 THEN 'loan' ELSE a.kind END AS kind, a.source, a.in_budget, a.item_id,
      coalesce(a.reported_cents, a.opening_cents + coalesce((SELECT sum(cents) FROM transactions t WHERE t.account_id=a.id), 0)) AS balance,
      CASE WHEN a.source='plaid' THEN coalesce((SELECT sum(cents) FROM transactions t WHERE t.account_id=a.id AND pending=1), 0) ELSE 0 END AS pending,
      a.reported_cents IS NOT NULL AS connected
    FROM accounts a ORDER BY a.in_budget DESC, a.id`);
}

export function envelopes(db, month = today().slice(0, 7)) {
  const from = monthStart(month), to = monthStart(addMonths(month, 1));
  const spend = `SELECT coalesce(sum(t.cents),0) FROM transactions t JOIN categories c ON c.id=t.category_id
    JOIN accounts a ON a.id=t.account_id WHERE c.envelope_id=e.id AND a.in_budget=1 AND t.date >= c.linked_since`;
  return db.all(`SELECT e.id, e.name, e.monthly_cents AS monthly,
      coalesce((SELECT sum(cents) FROM envelope_moves m WHERE m.envelope_id=e.id),0) + (${spend}) AS balance,
      coalesce((SELECT sum(cents) FROM envelope_moves m WHERE m.envelope_id=e.id AND adjustment=0 AND date>=? AND date<?),0) AS added,
      -(${spend} AND t.date>=? AND t.date<?) AS spent
    FROM envelopes e ORDER BY e.id`, from, to, from, to)
    .map((e) => ({ ...e, categories: db.all('SELECT id, name FROM categories WHERE envelope_id=? ORDER BY id', e.id) }));
}

export function investing(db) {
  const sum = (sql, ...a) => db.get(sql, ...a).n ?? 0;
  const funded = sum('SELECT sum(cents) n FROM invest_moves');
  const costs = sum('SELECT sum(cents) n FROM invest_costs');
  const holds = sum('SELECT sum(hold_cents) n FROM products') + Number(db.setting('ideas_hold') ?? 0) + Number(db.setting('research_hold') ?? 0);
  const first = db.get('SELECT min(date) d FROM invest_moves').d;
  // Costs are logged the moment they happen but leave the bank days later. Until the charge shows
  // up as an "Investing costs" transaction, that cash must stay reserved or it would look free.
  const billed = first ? -sum(`SELECT sum(t.cents) n FROM transactions t JOIN categories c ON c.id=t.category_id
    JOIN accounts a ON a.id=t.account_id WHERE c.name=? AND a.in_budget=1 AND t.date>=?`, INVEST_CATEGORY, first) : 0;
  const earned = sum("SELECT sum(cents) n FROM transactions WHERE product_id IS NOT NULL AND kind='income'");
  return { funded, costs, holds, available: funded - costs - holds, reserved: Math.max(0, funded - billed), earned };
}

// Cash that isn't spoken for. An overspent envelope already took its extra from here, so it counts as zero.
export function plan(db) {
  const cash = accounts(db).filter((a) => a.in_budget).reduce((n, a) => n + a.balance + a.pending, 0);
  const inEnvelopes = envelopes(db).reduce((n, e) => n + Math.max(0, e.balance), 0);
  const invest = investing(db).reserved;
  const paypal = db.get("SELECT coalesce(sum(cents),0) n FROM paypal_moves WHERE status='planned'").n;
  return { cash, envelopes: inEnvelopes, investing: invest, paypal, ready: cash - inEnvelopes - invest - paypal };
}

function requireReady(db, cents) {
  const { ready } = plan(db);
  if (cents > ready) throw new UserError(ready > 0
    ? `Only ${usd(ready)} is unassigned. Move a smaller amount, or free some up from an envelope.`
    : 'There is no unassigned money right now. Free some up from an envelope first.');
}
export function checkAmount(cents) {
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new UserError('Enter an amount above zero.');
  return cents;
}

export function moveMoney(db, { from = null, to = null, cents }) {
  checkAmount(cents);
  if (from === to) throw new UserError('Choose two different places.');
  db.tx(() => {
    const all = new Map(envelopes(db).map((e) => [e.id, e]));
    for (const id of [from, to]) if (id !== null && !all.has(id)) throw new UserError('That envelope no longer exists.', 404);
    if (from === null) requireReady(db, cents);
    else if (all.get(from).balance < cents) throw new UserError(`${all.get(from).name} only has ${usd(Math.max(0, all.get(from).balance))}.`);
    const add = (id, n) => id !== null && db.run('INSERT INTO envelope_moves (envelope_id,date,cents) VALUES (?,?,?)', id, today(), n);
    add(from, -cents); add(to, cents);
  });
}

// Top every envelope up to its monthly amount, in order, for as long as there is money.
export function fillEnvelopes(db) {
  return db.tx(() => {
    let { ready } = plan(db), moved = 0, short = 0;
    for (const e of envelopes(db)) {
      const want = Math.max(0, e.monthly - e.added);
      const give = Math.min(want, Math.max(0, ready));
      if (give) db.run('INSERT INTO envelope_moves (envelope_id,date,cents) VALUES (?,?,?)', e.id, today(), give);
      // Money that covers an overspend was already taken out of "ready".
      ready -= Math.max(0, e.balance + give) - Math.max(0, e.balance);
      moved += give; short += want - give;
    }
    return { moved, short };
  });
}

export function saveEnvelope(db, { id, name, monthly_cents, category_ids }) {
  name = String(name ?? '').trim();
  if (!name) throw new UserError('Give the envelope a name.');
  if (!Number.isSafeInteger(monthly_cents) || monthly_cents < 0) throw new UserError('Enter a monthly amount of zero or more.');
  return db.tx(() => {
    if (id) {
      if (!db.run('UPDATE envelopes SET name=?, monthly_cents=? WHERE id=?', name, monthly_cents, id).changes) throw new UserError('That envelope no longer exists.', 404);
    } else id = db.insert('INSERT INTO envelopes (name, monthly_cents) VALUES (?,?)', name, monthly_cents);
    const want = new Set(category_ids ?? []);
    for (const c of db.all('SELECT * FROM categories')) {
      if (c.envelope_id === id && !want.has(c.id)) unlink(db, c);
      else if (c.envelope_id !== id && want.has(c.id)) {
        if (c.envelope_id) unlink(db, c);
        // Count this month's spending so far, but never spending another envelope already covered.
        const last = db.get('SELECT unlinked_on d FROM categories WHERE id=?', c.id).d;
        const first = monthStart(today().slice(0, 7));
        const since = last && addDays(last, 1) > first ? addDays(last, 1) : first;
        db.run('UPDATE categories SET envelope_id=?, linked_since=? WHERE id=?', id, since, c.id);
      }
    }
    return id;
  });
}
function unlink(db, c) {
  const spent = db.get(`SELECT coalesce(sum(t.cents),0) n FROM transactions t JOIN accounts a ON a.id=t.account_id
    WHERE t.category_id=? AND a.in_budget=1 AND t.date>=?`, c.id, c.linked_since).n;
  if (spent) db.run('INSERT INTO envelope_moves (envelope_id,date,cents,adjustment) VALUES (?,?,?,1)', c.envelope_id, today(), spent);
  db.run('UPDATE categories SET envelope_id=NULL, linked_since=NULL, unlinked_on=? WHERE id=?', today(), c.id);
}
export function deleteEnvelope(db, id) {
  db.tx(() => {
    db.run('UPDATE categories SET envelope_id=NULL, linked_since=NULL, unlinked_on=? WHERE envelope_id=?', today(), id);
    db.run('DELETE FROM envelopes WHERE id=?', id);
  });
}

export function fundInvesting(db, cents, out = false) {
  checkAmount(cents);
  db.tx(() => {
    if (out) {
      const { available } = investing(db);
      if (cents > available) throw new UserError(`Only ${usd(Math.max(0, available))} of the investing money is unspent.`);
    } else requireReady(db, cents);
    db.run('INSERT INTO invest_moves (date,cents) VALUES (?,?)', today(), out ? -cents : cents);
  });
}

export function planPaypal(db, cents) {
  checkAmount(cents);
  db.tx(() => { requireReady(db, cents); db.run('INSERT INTO paypal_moves (date,cents) VALUES (?,?)', today(), cents); });
}
export function paypalAccount(db) {
  const a = db.get("SELECT * FROM accounts WHERE kind='paypal'");
  if (a) return a;
  const id = db.insert("INSERT INTO accounts (name,kind,source,in_budget) VALUES ('PayPal','paypal','paypal',0)");
  return db.get('SELECT * FROM accounts WHERE id=?', id);
}
export function finishPaypalMove(db, id, txId = null) {
  const move = db.get("SELECT * FROM paypal_moves WHERE id=? AND status='planned'", id);
  if (!move) throw new UserError('That transfer is already finished.', 404);
  db.tx(() => {
    db.run("UPDATE paypal_moves SET status='done', transaction_id=? WHERE id=?", txId, id);
    const pp = paypalAccount(db);
    if (pp.reported_cents === null) { // not connected, so keep PayPal's balance up to date by hand
      db.run(`INSERT INTO transactions (account_id,external_id,date,description,merchant,merchant_key,cents,kind,locked)
        VALUES (?,?,?,'Transfer from bank','Transfer from bank','BANK',?,'transfer',1)`, pp.id, `manual:move-${id}`, today(), move.cents);
    }
  });
}
// When the bank shows the money leaving for PayPal, tick the planned transfer off.
export function matchPaypalMoves(db) {
  for (const m of db.all("SELECT * FROM paypal_moves WHERE status='planned' ORDER BY id")) {
    const t = db.get(`SELECT t.id FROM transactions t JOIN accounts a ON a.id=t.account_id
      WHERE a.in_budget=1 AND t.cents=? AND upper(t.description) LIKE '%PAYPAL%' AND t.date>=? AND t.date<=?
      AND t.id NOT IN (SELECT transaction_id FROM paypal_moves WHERE transaction_id IS NOT NULL) ORDER BY t.date LIMIT 1`,
      -m.cents, addDays(m.date, -1), addDays(m.date, 21));
    if (!t) continue;
    db.run("UPDATE transactions SET kind='transfer', category_id=NULL, locked=1 WHERE id=?", t.id);
    finishPaypalMove(db, m.id, t.id);
  }
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) / 2)]; };
export function cadence(dates) {
  const d = [...new Set(dates)].sort();
  if (d.length < 3) return null;
  const gaps = d.slice(1).map((x, i) => daysBetween(d[i], x));
  const gap = median(gaps);
  const slack = Math.min(4, Math.ceil(gap * 0.2));
  const steady = gaps.filter((g) => Math.abs(g - gap) <= slack).length / gaps.length >= 0.7;
  const label = !steady ? null : gap >= 6 && gap <= 8 ? 'Every week' : gap === 14 ? 'Every 2 weeks'
    : gap >= 13 && gap <= 17 ? 'Twice a month' : gap >= 27 && gap <= 33 ? 'Every month' : null;
  if (!label) return { label: 'Varies', next: null };
  const next = addDays(d.at(-1), gap);
  return { label, next: next >= addDays(today(), -5) ? next : null };
}

export function income(db, month) {
  const from = monthStart(month), to = monthStart(addMonths(month, 1)), yearAgo = monthStart(addMonths(month, -11));
  return db.all('SELECT id, name FROM income_sources').map((s) => {
    const rows = db.all("SELECT date, cents FROM transactions WHERE source_id=? AND kind='income' ORDER BY date", s.id);
    const c = cadence(rows.filter((r) => r.cents > 0).slice(-14).map((r) => r.date));
    const total = (f) => rows.filter(f).reduce((n, r) => n + r.cents, 0);
    return {
      ...s, count: rows.length, last: rows.at(-1)?.date, typical: rows.length ? median(rows.slice(-6).map((r) => r.cents)) : 0,
      cadence: c?.label ?? 'New', next: c?.next ?? null,
      month: total((r) => r.date >= from && r.date < to), year: total((r) => r.date >= yearAgo && r.date < to),
    };
  }).filter((s) => s.count).sort((a, b) => b.month - a.month || b.year - a.year);
}

export function monthSummary(db, month) {
  const from = monthStart(month), to = monthStart(addMonths(month, 1));
  const total = (kind, a, b) => db.get('SELECT coalesce(sum(cents),0) n FROM transactions WHERE kind=? AND date>=? AND date<?', kind, a, b).n;
  const trend = [];
  for (let i = -5; i <= 0; i++) {
    const m = addMonths(month, i), a = monthStart(m), b = monthStart(addMonths(m, 1));
    trend.push({ month: m, income: total('income', a, b), spent: 0 - total('expense', a, b) });
  }
  const previous = monthStart(addMonths(month, -1));
  const categories = db.all(`SELECT c.id, c.name,
      -coalesce(sum(CASE WHEN t.date>=? THEN t.cents END),0) AS spent, -coalesce(sum(CASE WHEN t.date<? THEN t.cents END),0) AS before
    FROM transactions t JOIN categories c ON c.id=t.category_id WHERE t.kind='expense' AND t.date>=? AND t.date<?
    GROUP BY c.id HAVING spent<>0 ORDER BY spent DESC`, from, from, previous, to);
  return { month, trend, categories, income: trend[5].income, spent: trend[5].spent };
}
