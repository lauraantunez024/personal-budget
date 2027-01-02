import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../server/db.js';
import { today, addDays, parseMoney } from '../server/util.js';
import { merchantKey, classify, saveTransaction, relabel } from '../server/ledger.js';
import * as b from '../server/budget.js';
import { importCsv, previewCsv, parseDate, toCsv } from '../server/csv.js';
import { applySync, syncBanks } from '../server/plaid.js';
import { applyPaypal, syncPaypal } from '../server/paypal.js';
import { startBuild, suggestIdeas, recoverBuilds } from '../server/workshop.js';
import * as v from '../server/validate.js';
import { checkMarket, decide, readResearch } from '../server/research.js';
import { collect } from '../server/sources.js';
import { learn, trackRecord, forAi } from '../server/learn.js';
import { reviews, saveReview } from '../server/reviews.js';
import { schedule } from '../server/publish.js';
import { createApp } from '../server/app.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const setup = (opening = 100000) => {
  const db = openDb(':memory:');
  const id = db.insert("INSERT INTO accounts (name,kind,source,opening_cents) VALUES ('Checking','checking','manual',?)", opening);
  return { db, acct: db.get('SELECT * FROM accounts WHERE id=?', id) };
};
let n = 0;
const tx = (db, acct, cents, description, date = today(), more = {}) => saveTransaction(db, acct, { externalId: `t${n++}`, date, description, cents, ...more });
const cat = (db, name) => db.get('SELECT id FROM categories WHERE name=?', name).id;
const listen = (handler) => new Promise((ok) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${s.address().port}`, close: () => { s.closeAllConnections(); s.close(); } })); });

test('money and dates parse the ways banks write them', () => {
  assert.deepEqual(['1,234.50', '($8.00)', '-3', '12.00-', '', 'abc'].map(parseMoney), [123450, -800, -300, -1200, null, null]);
  assert.equal(parseDate('12/31/2026'), '2026-12-31');
  assert.equal(parseDate('31/12/2026', true), '2026-12-31');
  assert.equal(parseDate('02/30/2026'), null);
});

test('one payer under several spellings is one income source', () => {
  assert.equal(merchantKey('ACME CORP DES:PAYROLL ID:99812'), merchantKey('Acme Corp Direct Dep 7731'));
  const { db, acct } = setup();
  for (const [i, d] of ['ACME CORP PAYROLL 001', 'Acme Corp Direct Dep 2', 'ACME CORP PAYROLL 003'].entries()) tx(db, acct, 100000, d, addDays(today(), -28 + 14 * i));
  const [s, ...rest] = b.income(db, today().slice(0, 7));
  assert.equal(rest.length, 0);
  assert.equal(s.cadence, 'Every 2 weeks');
  assert.equal(s.next, addDays(today(), 14));
});

test('refunds lower spending and transfers count as neither', () => {
  const c = (o) => classify({ accountKind: 'checking', ...o });
  assert.deepEqual(c({ description: 'TARGET REFUND', cents: 500 }), { kind: 'expense', category: 'Shopping' });
  assert.equal(c({ description: 'Online transfer from savings', cents: 500 }).kind, 'transfer');
  assert.equal(c({ description: 'x', cents: -500, pfc: { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' } }).kind, 'transfer');
  assert.equal(c({ description: 'x', cents: -500, pfc: { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES' } }).category, 'Groceries');
});

test('envelopes: funding, spending, overspending and unlinking keep the totals honest', () => {
  const { db, acct } = setup(100000);
  const id = b.saveEnvelope(db, { name: 'Food', monthly_cents: 20000, category_ids: [cat(db, 'Groceries')] });
  b.moveMoney(db, { to: id, cents: 20000 });
  assert.equal(b.plan(db).ready, 80000);
  tx(db, acct, -5000, 'Kroger');
  assert.equal(b.envelopes(db)[0].balance, 15000);
  assert.equal(b.plan(db).ready, 80000); // envelope spending never touches unassigned money
  tx(db, acct, -18000, 'Kroger');
  assert.equal(b.envelopes(db)[0].balance, -3000);
  assert.equal(b.plan(db).ready, 77000); // the overspend does
  assert.throws(() => b.moveMoney(db, { to: id, cents: 77001 }), /unassigned/);
  b.saveEnvelope(db, { id, name: 'Food', monthly_cents: 20000, category_ids: [] });
  assert.equal(b.envelopes(db)[0].balance, -3000);
  const other = b.saveEnvelope(db, { name: 'Food 2', monthly_cents: 0, category_ids: [cat(db, 'Groceries')] });
  assert.equal(b.envelopes(db).find((e) => e.id === other).balance, 0); // not charged twice
});

test('filling envelopes stops when the money runs out', () => {
  const { db } = setup(30000);
  b.saveEnvelope(db, { name: 'A', monthly_cents: 20000 }); b.saveEnvelope(db, { name: 'B', monthly_cents: 20000 });
  assert.deepEqual(b.fillEnvelopes(db), { moved: 30000, short: 10000 });
  assert.equal(b.plan(db).ready, 0);
});

test('investing money stays reserved until the bank shows the charge', () => {
  const { db, acct } = setup(100000);
  b.fundInvesting(db, 10000);
  db.run("INSERT INTO invest_costs (date,cents,label) VALUES (?,300,'x')", today());
  assert.equal(b.investing(db).available, 9700);
  assert.equal(b.plan(db).ready, 90000);
  tx(db, acct, -300, 'ANTHROPIC');
  assert.equal(b.plan(db).ready, 90000);
  assert.throws(() => b.fundInvesting(db, 9701, true), /unspent/);
});

test('a planned PayPal transfer ticks itself off when the bank shows it', () => {
  const { db, acct } = setup(100000);
  b.planPaypal(db, 5000);
  assert.equal(b.plan(db).ready, 95000);
  tx(db, acct, -5000, 'PAYPAL INST XFER'); b.matchPaypalMoves(db);
  assert.equal(db.get('SELECT status FROM paypal_moves').status, 'done');
  assert.equal(b.plan(db).ready, 95000);
  assert.equal(b.accounts(db).find((a) => a.kind === 'paypal').balance, 5000);
  assert.equal(b.monthSummary(db, today().slice(0, 7)).spent, 0);
});

test('CSV: overlapping files add nothing twice, and same-day twins both count', () => {
  const { db, acct } = setup(0);
  const csv = 'Date,Description,Debit,Credit\n12/01/2026,"Coffee, Blue Door",4.50,\n12/01/2026,"Coffee, Blue Door",4.50,\n12/02/2026,Acme Payroll,,1000.00\n';
  const { mapping } = previewCsv(csv);
  assert.equal(importCsv(db, acct, csv, mapping).added, 3);
  assert.deepEqual(importCsv(db, acct, `${csv}12/03/2026,Kroger,20.00,\n`, mapping), { added: 1, updated: 3, adopted: 0, skipped: 0 });
  assert.equal(b.accounts(db)[0].balance, 97100);
  assert.match(toCsv([['=HYPERLINK("x")', '-5.00']]), /^"'=HYPERLINK\(""x""\)",-5.00/);
});

test('labels set by hand and rules survive later imports', () => {
  const { db, acct } = setup();
  tx(db, acct, -900, 'Mystery Vendor', today(), { externalId: 'a' });
  const { id } = db.get("SELECT id FROM transactions WHERE external_id='a'");
  relabel(db, id, { kind: 'expense', category_id: cat(db, 'Travel'), remember: true });
  tx(db, acct, -900, 'Mystery Vendor', today(), { externalId: 'a' });
  tx(db, acct, -100, 'MYSTERY VENDOR 22', today(), { externalId: 'b' });
  assert.deepEqual(db.all('SELECT DISTINCT category_id c FROM transactions').map((r) => r.c), [cat(db, 'Travel')]);
});

const plaidTx = (o) => ({ transaction_id: 'p1', account_id: 'acc', amount: 12.34, date: today(), name: 'KROGER 12', pending: false, iso_currency_code: 'USD', personal_finance_category: { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES' }, ...o });
const plaidAcct = (current, type = 'depository') => ({ account_id: 'acc', name: 'Chk', mask: '1', type, subtype: 'checking', balances: { current, available: null } });

test('Plaid: signs flip, and a pending charge that posts keeps its edits', () => {
  const { db } = setup(0);
  db.run("INSERT INTO plaid_items (id,institution,access_token) VALUES ('i','Bank','t')");
  const item = db.get('SELECT * FROM plaid_items');
  applySync(db, item, { accounts: [plaidAcct(100)], added: [plaidTx({ pending: true })], modified: [], removed: [], cursor: 'c1' });
  assert.equal(b.plan(db).cash, 10000 - 1234);
  relabel(db, db.get('SELECT id FROM transactions').id, { kind: 'expense', category_id: cat(db, 'Travel') });
  applySync(db, item, { accounts: [plaidAcct(87.66)], added: [plaidTx({ transaction_id: 'p2', pending_transaction_id: 'p1' })], modified: [], removed: [{ transaction_id: 'p1' }], cursor: 'c2' });
  const rows = db.all('SELECT * FROM transactions');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].cents, rows[0].category_id, rows[0].pending], [-1234, cat(db, 'Travel'), 0]);
  assert.equal(b.plan(db).cash, 8766);
});

test('Plaid: pages through results and restarts when data changes midway', async () => {
  const { db } = setup(0);
  db.run("INSERT INTO plaid_items (id,institution,access_token) VALUES ('i','Bank','t')");
  let calls = 0;
  const s = await listen(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const { cursor } = JSON.parse(body); calls++;
    if (calls === 2) { res.statusCode = 400; return res.end(JSON.stringify({ error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' })); }
    res.end(JSON.stringify({ accounts: [plaidAcct(50)], added: [plaidTx({ transaction_id: cursor ?? 'first' })], modified: [], removed: [], next_cursor: cursor ? 'end' : 'mid', has_more: !cursor }));
  });
  Object.assign(process.env, { PLAID_CLIENT_ID: 'x', PLAID_SECRET: 'y', PLAID_BASE_URL: s.url });
  try { assert.deepEqual(await syncBanks(db), { added: 2, updated: 0, removed: 0, errors: [] }); } finally { s.close(); }
  assert.equal(db.get('SELECT cursor FROM plaid_items').cursor, 'end');
});

const pp = (id, code, value, more = {}) => ({ transaction_info: { transaction_id: id, transaction_event_code: code, transaction_status: 'S', transaction_initiation_date: new Date().toISOString(), transaction_amount: { currency_code: 'USD', value }, ...more } });
test('PayPal: sales net of fees, hand-logged sales are not doubled, bank-funded payments are not spending', () => {
  const { db } = setup(0);
  const account = b.paypalAccount(db);
  const p = db.insert("INSERT INTO products (title,type,origin,created) VALUES ('Kit','pdf','mine','2026-01-01')");
  saveTransaction(db, account, { externalId: 'manual:1', date: today(), description: 'Sale', merchant: 'PayPal sales', cents: 828, labels: { kind: 'income' }, sourceKey: 'PAYPAL SALES', sourceName: 'PayPal sales' });
  db.run('UPDATE transactions SET product_id=?', p);
  applyPaypal(db, [pp('S1', 'T0006', '9.00', { fee_amount: { currency_code: 'USD', value: '-0.72' } }), pp('B1', 'T0003', '-20.00'), pp('F1', 'T0300', '20.00', { paypal_reference_id: 'B1' })], 828);
  assert.equal(db.get('SELECT count(*) n FROM transactions').n, 3);
  assert.equal(b.investing(db).earned, 828);
  const m = b.monthSummary(db, today().slice(0, 7));
  assert.deepEqual([m.income, m.spent], [828, 0]);
});

test('PayPal: asks for at most 31 days at a time', async () => {
  const { db } = setup(0); let longest = 0;
  const s = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.endsWith('/token')) return res.end('{"access_token":"t"}');
    if (u.pathname.endsWith('/balances')) return res.end('{"balances":[{"currency":"USD","total_balance":{"value":"12.34"}}]}');
    longest = Math.max(longest, (Date.parse(u.searchParams.get('end_date')) - Date.parse(u.searchParams.get('start_date'))) / 864e5);
    res.end(JSON.stringify({ transaction_details: [], total_pages: 0 }));
  });
  Object.assign(process.env, { PAYPAL_CLIENT_ID: 'x', PAYPAL_SECRET: 'y', PAYPAL_BASE_URL: s.url });
  try { await syncPaypal(db); } finally { s.close(); }
  assert.ok(longest > 28 && longest <= 31);
  assert.equal(b.accounts(db).find((a) => a.kind === 'paypal').balance, 1234);
});

// A stand-in for Anthropic that streams back whatever it is given.
const fakeAi = (reply, seen, stop = 'end_turn') => listen(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  seen.push(JSON.parse(body));
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } });
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: JSON.stringify(reply) } });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10000 } });
  send('message_stop', {}); res.end();
});
const listing = { title: 'T', description: 'D', price_usd: 9, tags: ['a'] };
const replies = {
  pdf: { title: 'Guide → one', subtitle: 'Sub', listing, sections: [{ heading: 'H', blocks: ['paragraph', 'bullets', 'checklist', 'table', 'callout', 'writing_lines'].map((type) => ({ type, text: 'Text '.repeat(60), items: Array(12).fill('Item'), rows: Array(30).fill(['a', 'b', 'c']) })) }] },
  youtube: { titles: ['A', 'B'], thumbnail: { text: 't', picture: 'p' }, script: [{ part: 'Open', on_screen: 'x', narration: 'Hello' }], description: 'd', tags: ['t'], shorts: ['s'], listing },
  generator: { html: '<!doctype html><script>1</script>', instructions: 'Open it', listing },
};
const newProduct = (db, type) => db.insert("INSERT INTO products (title,type,origin,created) VALUES ('P',?,'mine','2026-01-01')", type);

test('AI: makes every product type, charges real usage, and never spends past the fund', async () => {
  process.env.ANTHROPIC_API_KEY = 'test';
  const { db } = setup(100000);
  assert.throws(() => startBuild(db, newProduct(db, 'pdf'), tmp), /Add money to the fund/);
  b.fundInvesting(db, 60);
  for (const type of ['pdf', 'youtube', 'generator']) {
    const seen = [], s = await fakeAi(replies[type], seen); process.env.ANTHROPIC_BASE_URL = s.url;
    const id = newProduct(db, type), before = b.investing(db).available;
    const job = startBuild(db, id, tmp);
    const { available, holds } = b.investing(db);
    assert.ok(holds > 0 && available >= 0, 'the most it could cost is set aside and fits in the fund');
    await job; s.close();
    const p = db.get('SELECT * FROM products WHERE id=?', id);
    assert.deepEqual([p.error, p.status, p.hold_cents], [null, 'review', 0]);
    for (const f of JSON.parse(p.files)) assert.ok(fs.statSync(path.join(tmp, String(id), f.name)).size > 0);
    assert.equal(before - b.investing(db).available, 21); // 1,000 tokens in and 10,000 out, rounded up to the cent
    assert.ok((seen[0].max_tokens * 20) / 1e4 <= before);
    b.fundInvesting(db, 21);
  }
});

test('AI: a failed build is still charged and can be tried again', async () => {
  const { db } = setup(100000); b.fundInvesting(db, 500);
  const s = await fakeAi({}, [], 'max_tokens'); process.env.ANTHROPIC_BASE_URL = s.url;
  const id = newProduct(db, 'pdf'); await startBuild(db, id, tmp); s.close();
  const p = db.get('SELECT * FROM products WHERE id=?', id);
  assert.equal(p.status, 'idea'); assert.match(p.error, /ran out of budget/);
  assert.equal(b.investing(db).available, 479);
  db.run("UPDATE products SET status='building', hold_cents=100 WHERE id=?", id); recoverBuilds(db);
  assert.equal(b.investing(db).available, 379);
});

test('AI: suggestions are saved and your finances are never sent', async () => {
  const { db, acct } = setup(100000); b.fundInvesting(db, 500); tx(db, acct, 123456, 'SECRET EMPLOYER');
  const seen = [], s = await fakeAi({ ideas: [{ title: 'I', type: 'pdf', brief: 'b', audience: 'a', why: 'w', test_first: 't', price_usd: 7 }] }, seen);
  process.env.ANTHROPIC_BASE_URL = s.url;
  assert.equal(await suggestIdeas(db, 'I bake'), 1); s.close();
  assert.doesNotMatch(JSON.stringify(seen), /SECRET|1234/);
  assert.match(JSON.stringify(seen), /I bake/);
});

const KEYS = ['YOUTUBE_API_KEY', 'REDDIT_CLIENT_ID', 'REDDIT_SECRET', 'X_BEARER_TOKEN', 'ETSY_API_KEY', 'ETSY_SHARED_SECRET'];
const plan = { problems: ['quilt yardage math', 'fabric waste'], products: ['quilt calculator', 'yardage chart'], sites: ['crafts', 'not-a-site'], technical: true };
// Stand-ins shaped like each site's documented replies.
const internet = (calls = [], fail = {}) => async (url, options = {}) => {
  const u = new URL(url); calls.push({ u, options });
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
  if (fail[u.host]) return reply({}, fail[u.host]);
  if (u.host === 'api.stackexchange.com') return reply({ items: [{ title: 'How much fabric &amp; batting?', link: 'https://crafts.stackexchange.com/q/1', view_count: 4200, answer_count: 2, owner: { display_name: 'SECRETUSER' } }] });
  if (u.host === 'hn.algolia.com') return reply({ hits: [{ objectID: '7', title: 'Show HN: Quilt', points: 5, num_comments: 3, author: 'SECRETUSER' }] });
  if (u.pathname.endsWith('/search') && u.host.startsWith('youtube')) return reply({ items: [{ id: { videoId: 'v1' } }] });
  if (u.pathname.endsWith('/videos')) return reply({ items: [{ id: 'v1', snippet: { title: 'Yardage', publishedAt: '2026-05-01T00:00:00Z', channelTitle: 'SECRETUSER' }, statistics: { viewCount: '12000', commentCount: '40' } }] });
  if (u.pathname.endsWith('/access_token')) return reply({ access_token: 'tok' });
  if (u.host === 'oauth.reddit.com') return reply({ data: { children: [{ data: { title: 'Need a calculator', subreddit: 'quilting', permalink: '/r/quilting/1', num_comments: 30, score: 12, selftext: 'I waste fabric', author: 'SECRETUSER' } }, { data: { title: 'nsfw', over_18: true, permalink: '/x' } }] } });
  if (u.host === 'api.x.com') return reply({ data: [{ id: '55', text: 'ugh yardage', author_id: 'SECRETUSER', public_metrics: { like_count: 1, reply_count: 0 } }] });
  if (u.host === 'openapi.etsy.com') return reply({ count: 812, results: [{ title: 'Quilt chart', url: 'https://www.etsy.com/listing/1', num_favorers: 340, price: { amount: 650, divisor: 100, currency_code: 'USD' } }] });
  throw new Error(`unexpected ${url}`);
};

test('sources: each is read correctly, usernames are dropped, and one failing leaves the rest', async () => {
  for (const k of KEYS) process.env[k] = 'k';
  try {
    const calls = [], all = await collect(plan, internet(calls));
    assert.deepEqual(all.map((s) => [s.id, s.error, s.items.length]), ['stack', 'hn', 'youtube', 'reddit', 'x', 'etsy'].map((i) => [i, '', 1]));
    const by = Object.fromEntries(all.map((s) => [s.id, s]));
    assert.match(by.stack.metric, /1 related questions, read 4,200 times/); assert.equal(by.stack.items[0].title, 'How much fabric & batting?');
    assert.match(by.youtube.metric, /12,000 views/); assert.match(by.etsy.metric, /812 listings.*\$6\.50.*340/);
    assert.equal(by.x.cents, 1); // one post read at half a cent, rounded up
    assert.doesNotMatch(JSON.stringify(all), /SECRETUSER|nsfw/);
    assert.ok(calls.every((c) => c.u.searchParams.get('site') !== 'not-a-site'));
    assert.equal(calls.find((c) => c.u.host === 'openapi.etsy.com').options.headers['x-api-key'], 'k:k');
    const some = await collect(plan, internet([], { 'oauth.reddit.com': 403, 'api.x.com': 402 }));
    assert.match(some.find((s) => s.id === 'reddit').error, /approval/); assert.match(some.find((s) => s.id === 'x').error, /credit/);
    assert.equal(some.filter((s) => !s.error).length, 4);
  } finally { for (const k of KEYS) delete process.env[k]; }
  const free = await collect({ ...plan, technical: false }, internet());
  assert.deepEqual(free.map((s) => s.id), ['stack', 'hn']); assert.ok(free[1].skipped);
});

test('decision: paying buyers matter most, and thin evidence is never a yes', () => {
  const d = (paying, problem, interest, gap, reach) => decide(Object.fromEntries(Object.entries({ paying, problem, interest, gap, reach }).map(([k, rating]) => [k, { rating }]))).decision;
  assert.equal(d('strong', 'fair', 'fair', 'fair', 'fair'), 'test');
  assert.equal(d('weak', 'strong', 'strong', 'strong', 'strong'), 'mixed');
  assert.equal(d('unknown', 'strong', 'strong', 'strong', 'strong'), 'more');
  assert.equal(d('strong', 'strong', 'unknown', 'unknown', 'unknown'), 'more');
  assert.equal(d('none', 'weak', 'weak', 'none', 'fair'), 'skip');
  assert.equal(readResearch('{"signal":"weak","findings":[]}').decision, 'skip');
});

test('market check: every rating and fact needs something really found, and all costs are charged', async () => {
  const { db } = setup(100000); const id = newProduct(db, 'pdf');
  await assert.rejects(() => checkMarket(db, id), /needs \$0\.50/);
  b.fundInvesting(db, 500); db.run("UPDATE products SET own_notes='My guild asks for this'");
  const score = (rating, ...sources) => ({ rating, reason: 'r', sources });
  const verdict = { summary: 's', gap: '', against: 'a', next: 'n', price_low_usd: 5, price_high_usd: 12,
    scores: { paying: score('strong', 1), problem: score('strong', 2), interest: score('fair', 2), gap: score('strong', 99), reach: score('strong') },
    findings: [{ point: 'real', source: 1 }, { point: 'made up', source: 99 }, { point: 'mine', source: 3 }] };
  const seen = [];
  const s = await listen(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const q = JSON.parse(body); seen.push(q);
    const first = q.tools && q.messages.length === 1;
    const blocks = first ? [{ type: 'server_tool_use', id: 'srv1', name: 'web_search', input: { query: 'x' } },
      { type: 'web_search_tool_result', tool_use_id: 'srv1', content: [{ type: 'web_search_result', url: 'https://shop.example/a', title: 'Shop', encrypted_content: 'e', page_age: null }, { type: 'web_search_result', url: 'javascript:alert(1)', title: 'Bad', encrypted_content: 'e', page_age: null }] }]
      : [{ type: 'text', text: q.tools ? 'notes' : JSON.stringify(q.messages[0].content.startsWith('Plan') ? { ...plan, technical: false } : verdict) }];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10000, output_tokens: 1 } } });
    blocks.forEach((content_block, index) => { send('content_block_start', { index, content_block }); send('content_block_stop', { index }); });
    send('message_delta', { delta: { stop_reason: first ? 'pause_turn' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1000, ...(first ? { server_tool_use: { web_search_requests: 2 } } : {}) } });
    send('message_stop', {}); res.end();
  });
  process.env.ANTHROPIC_BASE_URL = s.url;
  const r = await checkMarket(db, id, internet()).finally(s.close);
  assert.deepEqual(r.findings.map((f) => [f.point, f.url]), [['real', 'https://shop.example/a'], ['mine', null]]);
  assert.deepEqual([r.scores.gap.rating, r.scores.reach.rating], ['unknown', 'unknown']);
  assert.deepEqual([r.decision, r.score, r.low, r.high], ['test', 90, 500, 1200]);
  const last = seen.at(-1).messages[0].content;
  assert.match(last, /My guild asks for this/); assert.doesNotMatch(last, /javascript:/);
  assert.equal(seen.filter((q) => q.tools)[1].messages.length, 2); // a paused search carries on where it stopped
  assert.equal(b.investing(db).available, 500 - 6 * 4 - 2); // four AI requests and two web searches
});

test('audience focus and easy to use reach the AI, and easy PDFs print larger', async () => {
  const { db } = setup(100000); b.fundInvesting(db, 1000);
  const seen = []; let s = await fakeAi({ ideas: [{ title: 'I', type: 'pdf', brief: 'b', audience: 'Quilters', why: 'w', test_first: 't', price_usd: 7 }] }, seen);
  process.env.ANTHROPIC_BASE_URL = s.url;
  await suggestIdeas(db, '', { focus: 'Quilters', easy: true }); s.close();
  assert.match(seen[0].messages[0].content, /<focus>\nQuilters/);
  const { id, easy } = db.get('SELECT id, easy FROM products'); assert.equal(easy, 1);
  const pages = () => fs.readFileSync(path.join(tmp, String(id), 'product.pdf'), 'latin1').match(/\/Type \/Page\b/g).length;
  s = await fakeAi(replies.pdf, seen); process.env.ANTHROPIC_BASE_URL = s.url;
  await startBuild(db, id, tmp); const large = pages();
  assert.match(seen[1].messages[0].content, /printed in large type/);
  await startBuild(db, id, tmp, 'Standard layout', false); s.close();
  assert.doesNotMatch(seen[2].messages[0].content, /printed in large type/);
  assert.equal(db.get('SELECT easy FROM products').easy, 0);
  assert.ok(large > pages());
});

test('reviews need a real source and survive their product being deleted', () => {
  const { db } = setup(); const id = newProduct(db, 'pdf');
  const r = { quote: 'Great', author: 'Dana', source: 'Email', date: today(), permission: 'no', product_id: id, rating: '5' };
  for (const bad of [{ quote: ' ' }, { author: '' }, { source: '' }, { permission: 'maybe' }, { rating: 9 }, { date: addDays(today(), 1) }, { url: 'javascript:alert(1)' }]) assert.throws(() => saveReview(db, null, { ...r, ...bad }));
  const rid = saveReview(db, null, r);
  saveReview(db, rid, { ...r, permission: 'yes', story: 'on' });
  db.run('DELETE FROM products WHERE id=?', id);
  const [saved] = reviews(db);
  assert.deepEqual([saved.permission, saved.story, saved.rating, saved.product_id], ['yes', 1, 5, null]);
});

test('demand test: the goal decides, and asking more people does not water it down', () => {
  const { db } = setup(); const id = newProduct(db, 'pdf');
  const state = () => v.testState(db.get('SELECT * FROM products WHERE id=?', id));
  assert.equal(state(), 'none');
  assert.throws(() => v.planTest(db, id, { method: 'ask', goal: 6, people: 5 }), /more than/);
  v.planTest(db, id, { method: 'ask', goal: 5, people: 20 }); assert.equal(state(), 'running');
  assert.throws(() => v.recordTest(db, id, { yes: NaN, asked: 5 }), /whole number/);
  v.recordTest(db, id, { yes: 5, asked: 20 }); assert.equal(state(), 'passed');
  v.recordTest(db, id, { yes: 5, asked: 200 }); assert.equal(state(), 'missed');
  v.planTest(db, id, { method: 'ask', goal: 1, people: 20 }); assert.equal(state(), 'running');
});

test('break-even counts your time, and the verdict waits 30 days', () => {
  const p = { cost: 100, status: 'listed', hours: 2, price_cents: 1000, sales: 0, earned: 0, url: 'https://a.co', listed_on: addDays(today(), -29) };
  const m = v.breakEven(p, 2000);
  assert.deepEqual([m.total, m.perSale, m.sales], [4100, 866, 5]);
  assert.equal(v.verdict(p, m).state, 'waiting');
  const judge = (o) => { const q = { ...p, listed_on: addDays(today(), -30), ...o }; return v.verdict(q, v.breakEven(q, 2000)).state; };
  assert.deepEqual([judge({}), judge({ sales: 1, earned: 866 }), judge({ sales: 5, earned: 4330 })], ['drop', 'change', 'keep']);
  assert.equal(v.breakEven({ ...p, price_cents: 0 }, 0).sales, null);
});

const types = { pdf: 'PDF', generator: 'Tool', youtube: 'Video' };
let pid = 1000;
const sold = (o = {}) => {
  const p = { id: pid++, title: 'T', type: 'pdf', status: 'listed', niche: '', audience: 'Quilters', price_cents: 900, easy: 0, cost: 100, hours: 0, sales: 0, earned: 0, recent: 0, before: 0, url: 'https://a.co', listed_on: addDays(today(), -40), test_goal: null, research: null, lesson: '', parent_id: null, ...o };
  return v.annotate(p, 0);
};
const win = (o) => sold({ sales: 4, earned: 3000, recent: 1500, before: 1500, ...o });

test('accounts: card payments are never spending, and loan payments are', async () => {
  const { classify } = await import('../server/ledger.js');
  const label = (description, cents = -5000, accountKind = 'checking') => { const r = classify({ description, cents, accountKind }); return r.category ?? r.kind; };
  for (const d of ['CHASE CREDIT CRD AUTOPAY PPD', 'AMEX EPAYMENT ACH PMT', 'AMERICAN EXPRESS ACH PMT', 'DISCOVER E-PAYMENT 1234', 'CAPITAL ONE MOBILE PMT', 'CAPITAL ONE CRCARDPMT', 'CITI CARD ONLINE PAYMENT',
    'APPLECARD GSBANK PAYMENT', 'BARCLAYCARD US CREDITCARD', 'WELLS FARGO CARD CCPYMT', 'SYNCHRONY BANK PAYMENT', 'BK OF AMER VISA ONLINE PMT']) assert.equal(label(d), 'transfer', d);
  for (const d of ['TOYOTA FINANCIAL AUTO LOAN', 'CAPITAL ONE AUTO PAYMENT', 'CAPITAL ONE AUTO LOAN PMT', 'DISCOVER PERSONAL LOAN PAYMENT', 'CHASE AUTO PMT', 'NELNET STUDENT LN', 'ALLY AUTO PAYMENT', 'DEPT EDUCATION STUDENT LN', 'HONDA PMT', 'AFFIRM PAYMENT']) assert.equal(label(d), 'Debt payments', d);
  assert.equal(label('ROCKET MORTGAGE PAYMENT'), 'Housing'); assert.equal(label('CHASE MORTGAGE PAYMENT'), 'Housing');
  assert.equal(label('CAPITAL ONE CAFE'), 'Dining out'); assert.equal(label('STARBUCKS CREDIT'), 'Dining out');
  for (const d of ['CAPITAL ONE AUTOPAY PYMT', 'ONLINE PMT', 'Payment Thank You-Mobile']) assert.equal(label(d, 5000, 'credit'), 'transfer', d);
});

test('CSV: card files with purchases as positive numbers are spotted', async () => {
  const { previewCsv } = await import('../server/csv.js');
  const flip = (...rows) => previewCsv(['Date,Description,Amount', ...rows.map(([d, a]) => `2026-05-01,${d},${a}`)].join('\n')).mapping.flip;
  const buys = ['A', 'B', 'C', 'D', 'E', 'F'].map((d) => [d, 10]);
  assert.equal(flip(...buys, ['AUTOPAY PAYMENT - THANK YOU', -60]), true); // Amex
  assert.equal(flip(...buys.map(([d, a]) => [d, -a]), ['Payment Thank You', 60]), false); // Chase
  assert.equal(flip(['PAYROLL', 900], ['RENT', -500], ['AMEX EPAYMENT', -100], ['PAYROLL', 900], ['SHOP', -5]), false); // checking
});

test('accounts: a loan is tracked but never touches the budget', () => {
  const { db } = setup(100000); const ready = b.plan(db).ready;
  db.run("INSERT INTO plaid_items (id,institution,access_token) VALUES ('i','Bank','t')");
  applySync(db, { id: 'i', institution: 'Bank' }, { added: [], modified: [], removed: [], cursor: 'c', accounts: [{ account_id: 'L', name: 'Car', type: 'loan', subtype: 'auto', balances: { current: 9000 } }] });
  const loan = b.accounts(db).find((a) => a.kind === 'loan');
  assert.deepEqual([loan.balance, loan.in_budget, b.plan(db).ready], [-900000, 0, ready]);
});

test('learning: patterns wait for enough products and stay quiet without a clear difference', () => {
  const a = [win(), win(), win()], b2 = [sold({ type: 'generator', audience: 'Pilots' }), sold({ type: 'generator', audience: 'Pilots' })];
  assert.deepEqual(learn([...a, ...b2], types).patterns, []);
  const all = [...a, ...b2, sold({ type: 'generator', audience: ' pilots ' })];
  const quilters = learn(all, types).patterns.find((x) => x.name === 'For Quilters');
  assert.deepEqual([quilters.won, quilters.of, quilters.restWon, quilters.restOf, quilters.better, quilters.solid], [3, 3, 0, 3, true, false]);
  assert.deepEqual(learn(all.map((p) => ({ ...p, verdict: { state: 'keep' } })), types).patterns, []);
  assert.equal(learn([...all, sold({ type: 'youtube' }), win({ listed_on: addDays(today(), -5) })], types).judged, 6);
});

test('learning: a loop counts the whole family, needs three sales, and notices a slowdown', () => {
  const state = (...ps) => learn(ps, types).loops.map((l) => l.state);
  const top = win();
  assert.deepEqual(state(top), ['positive']);
  assert.deepEqual(state(win({ sales: 2 })), ['open']);
  assert.deepEqual(state(win({ recent: 700 })), ['slowing']);
  assert.deepEqual(state(win({ recent: 0, before: 0 })), ['slowing']);
  const child = sold({ parent_id: top.id, cost: 5000 }), grandchild = sold({ parent_id: child.id });
  const [family, ...rest] = learn([top, child, grandchild], types).loops;
  assert.deepEqual([family.products, family.put, family.profit, family.state, rest.length], [3, 5200, -2200, 'open', 0]);
  assert.equal(learn([top], types).moves[0].act, 'follow');
  assert.ok(!learn([top, sold({ status: 'idea', url: null, listed_on: null, parent_id: top.id })], types).moves.some((m) => m.act === 'follow'));
  const r = trackRecord({ id: 1, type: 'generator', niche: 'quilters', audience: 'x', parent_id: top.id }, [top], types);
  assert.deepEqual([r.won, r.of, r.thin, r.label, r.follows], [1, 1, true, 'for the same buyers', 'T']);
});

test('learning: AI gets results and lessons but not earnings, and follow-ups are linked', async () => {
  const text = forAi([win({ earned: 987654, lesson: 'Borders matter' })], types);
  assert.match(text, /4 sales \| paid for itself \| seller's lesson: Borders matter/); assert.doesNotMatch(text, /9876/);
  const { db } = setup(100000); b.fundInvesting(db, 500); const id = newProduct(db, 'pdf');
  const seen = [], s = await fakeAi({ ideas: [{ title: 'Next', type: 'pdf', brief: 'b', audience: 'a', why: 'w', test_first: 't', price_usd: 7 }] }, seen);
  process.env.ANTHROPIC_BASE_URL = s.url;
  await suggestIdeas(db, '', { focus: 'Quilters', results: text, parent: db.get('SELECT * FROM products WHERE id=?', id) }); s.close();
  assert.match(seen[0].messages[0].content, /<selling_product>[\s\S]*Borders matter/);
  const made = db.get("SELECT niche, parent_id FROM products WHERE title='Next'"); assert.deepEqual([made.niche, made.parent_id], ['Quilters', id]);
  db.run('DELETE FROM products WHERE id=?', id);
  assert.equal(db.get("SELECT parent_id FROM products WHERE title='Next'").parent_id, null);
});

test('a budget made with the first version gains the new columns', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const file = path.join(tmp, 'old', 'b.db'); let db = openDb(file);
  newProduct(db, 'pdf'); db.run("UPDATE products SET url='https://a.co', status='listed'"); db.close();
  const raw = new DatabaseSync(file);
  for (const c of ['research', 'researched_on', 'test_method', 'test_goal', 'test_people', 'test_yes', 'test_asked', 'test_skipped', 'hours', 'listed_on', 'easy', 'own_notes', 'niche', 'lesson', 'parent_id']) raw.exec(`ALTER TABLE products DROP COLUMN ${c}`);
  raw.exec('ALTER TABLE accounts DROP COLUMN is_loan');
  raw.close(); db = openDb(file);
  assert.ok(db.all('PRAGMA table_info(accounts)').some((c) => c.name === 'is_loan'));
  assert.equal(db.get('SELECT listed_on FROM products').listed_on, today()); db.close();
});

test('schedule: stores on Tuesdays, videos on Thursdays, one launch a week', () => {
  const { db } = setup();
  for (const type of ['pdf', 'generator', 'youtube', 'youtube']) schedule(db, { id: newProduct(db, type), type }, '2026-12-31');
  const launches = db.all('SELECT platform, due FROM publish_tasks WHERE launch=1').map((t) => ({ ...t }));
  assert.deepEqual(launches, [{ platform: 'payhip', due: '2027-01-05' }, { platform: 'payhip', due: '2027-01-12' }, { platform: 'youtube', due: '2027-01-14' }, { platform: 'youtube', due: '2027-01-21' }]);
});

test('web server: blocks other sites, boxes in generated pages, and requires approval before listing', async () => {
  const { db } = setup();
  const id = newProduct(db, 'generator');
  db.run(`UPDATE products SET status='review', files='[{"name":"tool.html","label":"Tool"}]' WHERE id=?`, id);
  fs.mkdirSync(path.join(tmp, String(id)), { recursive: true }); fs.writeFileSync(path.join(tmp, String(id), 'tool.html'), 'hi');
  const s = await listen(createApp(db, { filesDir: tmp }));
  const json = { 'content-type': 'application/json' };
  const call = (p, o) => fetch(s.url + p, o);
  try {
    assert.equal((await call('/api/state')).status, 200);
    assert.equal((await call('/api/state', { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await call('/api/envelopes/fill', { method: 'POST', body: 'x' })).status, 415);
    const status = await new Promise((ok) => http.get(`${s.url}/api/state`, { headers: { host: 'evil.example' } }, (r) => { r.resume(); ok(r.statusCode); }));
    assert.equal(status, 403);
    assert.match((await call(`/files/${id}/tool.html`)).headers.get('content-security-policy'), /^sandbox allow-scripts.*default-src 'none'/);
    assert.equal((await call(`/files/${id}/..%2f..%2fpackage.json`)).status, 404);
    const untested = newProduct(db, 'pdf');
    const build = (body) => call(`/api/products/${untested}/build`, { method: 'POST', headers: json, body: JSON.stringify(body) }).then((r) => r.json());
    assert.match((await build({})).error, /demand test/);
    assert.match((await build({ skip_test: true })).error, /Add money to the fund/); // past the gate, stopped only by the empty fund
    assert.equal(db.get('SELECT test_skipped s FROM products WHERE id=?', untested).s, 0);
    const patch = (body) => call(`/api/products/${id}`, { method: 'PATCH', headers: json, body: JSON.stringify(body) });
    assert.equal((await patch({ url: 'https://a.co/x' })).status, 400);
    assert.equal((await patch({ approve: true })).status, 200);
    assert.equal((await patch({ url: 'javascript:alert(1)' })).status, 400);
    assert.equal((await patch({ url: 'https://a.co/x' })).status, 200);
    assert.equal(db.get('SELECT done FROM publish_tasks WHERE launch=1').done, 1);
  } finally { s.close(); }
});
