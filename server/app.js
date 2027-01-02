import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { UserError, today } from './util.js';
import * as budget from './budget.js';
import { saveTransaction, relabel, categoryId } from './ledger.js';
import { previewCsv, importCsv, toCsv } from './csv.js';
import { plaidReady, linkToken, exchange, syncBanks } from './plaid.js';
import { paypalReady, syncPaypal } from './paypal.js';
import * as insight from './learn.js';
import * as feedback from './reviews.js';
import * as validate from './validate.js';
import { checkMarket, isResearching, researchHold, FACTORS } from './research.js';
import { sourceList } from './sources.js';
import * as publish from './publish.js';
import { aiReady, suggestIdeas, startBuild, TYPES } from './workshop.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m ?? '');
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && !Number.isNaN(Date.parse(d));
const text = (v, max = 4000) => String(v ?? '').trim().slice(0, max);

export function createApp(db, { filesDir, demo = false }) {
  const app = express();
  app.disable('x-powered-by');

  // This app has no password because only this computer can reach it. These checks keep it that way:
  // they stop other websites open in your browser from reading or changing anything here.
  app.use((req, res, next) => {
    const host = req.headers.host ?? '';
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return res.status(403).send('Open this app at http://localhost');
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`) return res.status(403).send('Blocked');
    if (!['GET', 'HEAD'].includes(req.method) && !req.is('application/json')) return res.status(415).send('Blocked');
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' https://cdn.plaid.com; frame-src 'self' https://cdn.plaid.com; " +
        "connect-src 'self' https://production.plaid.com https://sandbox.plaid.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
    });
    next();
  });
  app.use(express.json({ limit: '20mb' }));
  app.use(express.static(path.join(root, 'public')));
  app.use('/fonts', express.static(path.join(root, 'node_modules/@fontsource-variable/schibsted-grotesk/files')));

  const get = (url, fn) => app.get(`/api${url}`, async (req, res) => res.json(await fn(req)));
  const send = (method, url, fn) => app[method](`/api${url}`, async (req, res) => {
    if (demo && /plaid|paypal\/sync/.test(url)) throw new UserError('This is the demo. Start the real app with "npm start" to connect accounts.');
    res.json((await fn(req)) ?? { ok: true });
  });
  const hourly = () => Number(db.setting('hourly_cents') ?? 0);
  const id = (req) => Number(req.params.id);
  const product = (req) => {
    const p = db.get('SELECT * FROM products WHERE id=?', id(req));
    if (!p) throw new UserError('That product no longer exists.', 404);
    return p;
  };

  const allProducts = () => db.all(`SELECT p.id, p.title, p.type, p.brief, p.audience, p.why, p.test_first, p.origin, p.status, p.price_cents, p.url, p.files, p.error, p.research, p.researched_on, p.test_method, p.test_goal, p.test_people, p.test_yes, p.test_asked, p.test_skipped, p.hours, p.listed_on, p.easy, p.own_notes, p.niche, p.lesson, p.parent_id,
    coalesce((SELECT sum(cents) FROM invest_costs c WHERE c.product_id=p.id),0) AS cost,
    coalesce((SELECT sum(cents) FROM transactions t WHERE t.product_id=p.id AND t.kind='income'),0) AS earned,
    (SELECT count(*) FROM transactions t WHERE t.product_id=p.id AND t.kind='income' AND t.cents>0) AS sales,
    coalesce((SELECT sum(cents) FROM transactions t WHERE t.product_id=p.id AND t.kind='income' AND t.date>=?),0) AS recent,
    coalesce((SELECT sum(cents) FROM transactions t WHERE t.product_id=p.id AND t.kind='income' AND t.date BETWEEN ? AND ?),0) AS before
  FROM products p ORDER BY p.id DESC`, ...insight.salesWindows()).map((p) => ({ ...validate.annotate(p, hourly()), files: JSON.parse(p.files) }));

  get('/state', (req) => {
    const made = allProducts();
    const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
    return {
      demo, today: today(), summary: budget.monthSummary(db, month), plan: budget.plan(db), envelopes: budget.envelopes(db),
      accounts: budget.accounts(db), income: budget.income(db, month), categories: db.all('SELECT id, name, envelope_id FROM categories ORDER BY name'),
      uncounted: db.all(`SELECT t.id, t.date, t.merchant, t.cents FROM transactions t JOIN accounts a ON a.id=t.account_id
        WHERE t.kind='transfer' AND t.cents>0 AND t.locked=0 AND a.kind IN ('checking','savings','cash') AND substr(t.date,1,7)=?
        AND NOT EXISTS (SELECT 1 FROM transactions o WHERE o.cents=-t.cents AND o.kind='transfer' AND o.account_id<>t.account_id AND abs(julianday(o.date)-julianday(t.date))<=5)
        ORDER BY t.date DESC`, month),
      investing: {
        ...budget.investing(db), types: TYPES, sources: sourceList(), researchHold: researchHold(), factors: Object.fromEntries(Object.entries(FACTORS).map(([k, f]) => [k, f.name])), reviews: feedback.reviews(db), permissions: feedback.PERMISSION, methods: validate.METHODS, hourly: hourly(), platforms: publish.platforms(db), tasks: publish.tasks(db), interests: db.setting('interests') ?? '', focus: db.setting('focus') ?? '', easy: db.setting('easy') === '1',
        costLog: db.all('SELECT * FROM invest_costs ORDER BY id DESC LIMIT 30'),
        products: made.map((p) => ({ ...p, record: p.status === 'idea' ? insight.trackRecord(p, made, TYPES) : null })),
        learn: insight.learn(made, TYPES, db.get("SELECT count(*) n FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE a.kind='paypal' AND t.kind='income' AND t.cents>0 AND t.product_id IS NULL").n),
      },
      paypal: {
        moves: db.all('SELECT * FROM paypal_moves ORDER BY id DESC LIMIT 20'), lastSync: db.setting('paypal_last_sync') ?? null,
        balance: budget.accounts(db).find((a) => a.kind === 'paypal')?.balance ?? 0,
        months: db.all(`SELECT substr(t.date,1,7) AS month, sum(CASE WHEN t.kind='income' THEN t.cents ELSE 0 END) AS sales,
            sum(CASE WHEN t.kind='transfer' AND t.cents>0 THEN t.cents ELSE 0 END) AS deposited
          FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE a.kind='paypal' GROUP BY 1 ORDER BY 1 DESC LIMIT 12`),
      },
      banks: db.all('SELECT id, institution, last_sync, error FROM plaid_items'),
      setup: { ai: aiReady(), plaid: plaidReady(), paypal: paypalReady() },
    };
  });

  get('/transactions', (req) => {
    const { month, q, category, kind } = req.query;
    const where = [], args = [];
    if (isMonth(month)) { where.push('substr(t.date,1,7)=?'); args.push(month); }
    if (['income', 'expense', 'transfer'].includes(kind)) { where.push('t.kind=?'); args.push(kind); }
    if (Number(category)) { where.push('t.category_id=?'); args.push(Number(category)); }
    if (q) { where.push("(t.description LIKE ? ESCAPE '\\' OR t.merchant LIKE ? ESCAPE '\\')"); const like = `%${String(q).replace(/[\\%_]/g, '\\$&')}%`; args.push(like, like); }
    const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return {
      total: db.get(`SELECT count(*) n FROM transactions t ${sql}`, ...args).n,
      rows: db.all(`SELECT t.*, a.name AS account, c.name AS category, s.name AS source, (t.external_id LIKE 'manual:%') AS manual FROM transactions t JOIN accounts a ON a.id=t.account_id
        LEFT JOIN categories c ON c.id=t.category_id LEFT JOIN income_sources s ON s.id=t.source_id ${sql} ORDER BY t.date DESC, t.id DESC LIMIT 500`, ...args),
    };
  });
  send('post', '/transactions', ({ body: b }) => {
    const account = db.get("SELECT * FROM accounts WHERE id=? AND source='manual' AND is_loan=0", Number(b.account_id));
    if (!account) throw new UserError('Choose an account you manage by hand. Connected accounts fill themselves in.');
    if (!isDay(b.date) || !text(b.description)) throw new UserError('Enter a date and a description.');
    if (!Number.isSafeInteger(b.cents) || !b.cents) throw new UserError('Enter an amount.');
    const name = db.get('SELECT name FROM categories WHERE id=?', Number(b.category_id))?.name;
    saveTransaction(db, account, { externalId: `manual:${randomUUID()}`, date: b.date, description: text(b.description, 200), cents: b.cents,
      labels: b.cents < 0 && name ? { kind: 'expense', category: name } : undefined });
  });
  send('patch', '/transactions/:id', (req) => relabel(db, id(req), req.body));
  send('delete', '/transactions/:id', (req) => {
    if (!db.run("DELETE FROM transactions WHERE id=? AND external_id LIKE 'manual:%' AND id NOT IN (SELECT transaction_id FROM paypal_moves WHERE transaction_id IS NOT NULL)", id(req)).changes) throw new UserError('Only transactions you typed in can be deleted.');
  });
  send('post', '/categories', ({ body }) => {
    const name = text(body.name, 40);
    if (!name) throw new UserError('Give the category a name.');
    return { id: categoryId(db, name) };
  });

  send('patch', '/income/:id', (req) => {
    const name = text(req.body.name, 60), into = Number(req.body.merge_into);
    db.tx(() => {
      if (into) {
        if (into === id(req) || !db.get('SELECT 1 FROM income_sources WHERE id=?', into)) throw new UserError('Choose a different source to combine with.');
        db.run('UPDATE transactions SET source_id=? WHERE source_id=?', into, id(req));
        db.run('UPDATE source_aliases SET source_id=? WHERE source_id=?', into, id(req));
        db.run('DELETE FROM income_sources WHERE id=?', id(req));
      } else if (name) db.run('UPDATE income_sources SET name=? WHERE id=?', name, id(req));
      else throw new UserError('Give the source a name.');
    });
  });

  const newAccount = ({ name, kind }) => {
    if (!text(name) || !['checking', 'savings', 'cash', 'credit', 'loan'].includes(kind)) throw new UserError('Give the account a name and a type.');
    const loan = kind === 'loan';
    return db.insert("INSERT INTO accounts (name,kind,source,in_budget,is_loan) VALUES (?,?,'manual',?,?)", text(name, 60), loan ? 'other' : kind, loan ? 0 : 1, loan ? 1 : 0);
  };
  // Works backwards from the balance you see today to what the account started with.
  const setBalance = (accountId, cents) => {
    if (!Number.isSafeInteger(cents)) throw new UserError('Enter the balance as a number.');
    if (!db.run("UPDATE accounts SET opening_cents = ? - coalesce((SELECT sum(cents) FROM transactions WHERE account_id=accounts.id),0) WHERE id=? AND reported_cents IS NULL", cents, accountId).changes)
      throw new UserError("A connected account's balance comes from the bank.");
  };
  send('post', '/accounts', ({ body }) => db.tx(() => { const a = newAccount(body); setBalance(a, body.balance_cents ?? 0); return { id: a }; }));
  send('patch', '/accounts/:id', (req) => db.tx(() => {
    const b = req.body;
    if (b.name !== undefined) { if (!text(b.name)) throw new UserError('Give the account a name.'); db.run('UPDATE accounts SET name=? WHERE id=?', text(b.name, 60), id(req)); }
    if (b.in_budget !== undefined) db.run("UPDATE accounts SET in_budget=? WHERE id=? AND kind<>'paypal' AND is_loan=0", b.in_budget ? 1 : 0, id(req));
    if (b.balance_cents !== undefined) setBalance(id(req), b.balance_cents);
  }));

  send('post', '/import/preview', ({ body }) => { const p = previewCsv(String(body.csv ?? '')); return { ...p, rows: p.rows.slice(0, 5) }; });
  send('post', '/import', ({ body: b }) => db.tx(() => {
    const accountId = Number(b.account_id) || newAccount(b.new_account ?? {});
    const account = db.get("SELECT * FROM accounts WHERE id=? AND source='manual' AND is_loan=0", accountId);
    if (!account) throw new UserError('Choose a bank account or card you manage by hand. Loans only have a balance, and connected accounts fill themselves in.');
    const result = importCsv(db, account, String(b.csv ?? ''), b.mapping ?? {});
    if (Number.isSafeInteger(b.balance_cents)) setBalance(accountId, b.balance_cents);
    return result;
  }));
  app.get('/api/export.csv', (req, res) => {
    const rows = db.all(`SELECT t.date, a.name account, t.description, t.cents, t.kind, c.name category, s.name source, p.title product FROM transactions t
      JOIN accounts a ON a.id=t.account_id LEFT JOIN categories c ON c.id=t.category_id LEFT JOIN income_sources s ON s.id=t.source_id LEFT JOIN products p ON p.id=t.product_id ORDER BY t.date`);
    res.attachment(`budget-${today()}.csv`).type('text/csv').send(toCsv([['Date', 'Account', 'Description', 'Amount', 'Type', 'Category', 'Income source', 'Product'],
      ...rows.map((r) => [r.date, r.account, r.description, (r.cents / 100).toFixed(2), r.kind === 'expense' ? 'spending' : r.kind, r.category, r.source, r.product])]));
  });

  send('post', '/envelopes', ({ body }) => ({ id: budget.saveEnvelope(db, { ...body, id: null }) }));
  send('patch', '/envelopes/:id', (req) => { budget.saveEnvelope(db, { ...req.body, id: id(req) }); });
  send('delete', '/envelopes/:id', (req) => budget.deleteEnvelope(db, id(req)));
  send('post', '/envelopes/move', ({ body }) => budget.moveMoney(db, body));
  send('post', '/envelopes/fill', () => budget.fillEnvelopes(db));

  send('post', '/invest/fund', ({ body }) => budget.fundInvesting(db, body.cents, Boolean(body.out)));
  send('post', '/invest/costs', ({ body }) => {
    budget.checkAmount(body.cents);
    if (!text(body.label)) throw new UserError('Say what the money was for.');
    if (body.cents > budget.investing(db).available) throw new UserError("That's more than the fund has free. Add money to it first.");
    db.run('INSERT INTO invest_costs (date,cents,label,product_id) VALUES (?,?,?,?)', today(), body.cents, text(body.label, 100), Number(body.product_id) || null);
  });
  send('post', '/invest/ideas', async ({ body }) => {
    if (!aiReady()) throw new UserError('AI is not set up yet. Add your Anthropic key to the .env file.');
    db.setting('interests', text(body.about, 2000));
    const made = allProducts(), parent = body.parent ? made.find((p) => p.id === Number(body.parent)) : null;
    if (body.parent && !parent) throw new UserError('That product no longer exists.', 404);
    const focus = parent ? parent.niche || parent.audience : text(body.focus, 500);
    if (!parent) db.setting('focus', focus); // following up one product shouldn't change your usual audience
    db.setting('easy', body.easy ? 1 : 0);
    return { count: await suggestIdeas(db, text(body.about, 2000), { focus, easy: Boolean(body.easy), parent, results: body.learn ? insight.forAi(made, TYPES) : '' }) };
  });
  send('post', '/products', ({ body: b }) => {
    if (!text(b.title) || !TYPES[b.type]) throw new UserError('Give your idea a name and a type.');
    return { id: db.insert("INSERT INTO products (title,type,brief,audience,origin,created,easy) VALUES (?,?,?,?,'mine',?,?)", text(b.title, 200), b.type, text(b.brief), text(b.audience, 300), today(), b.easy ? 1 : 0) };
  });
  send('post', '/products/:id/build', (req) => {
    const skipped = validate.requireTest(product(req), req.body.skip_test === true);
    startBuild(db, id(req), filesDir, text(req.body.changes), typeof req.body.easy === 'boolean' ? req.body.easy : undefined);
    if (skipped) db.run('UPDATE products SET test_skipped=1 WHERE id=?', id(req));
  });
  send('patch', '/products/:id', (req) => {
    const p = product(req), b = req.body;
    if (p.status === 'building') throw new UserError('Wait until this one is finished.');
    let { price_cents, url, status } = p;
    if (b.price_cents !== undefined) { if (!Number.isSafeInteger(b.price_cents) || b.price_cents < 0) throw new UserError('Enter a price of zero or more.'); price_cents = b.price_cents; }
    if (b.approve) { if (!['review', 'approved'].includes(status)) throw new UserError('There is nothing to approve yet.'); status = p.url ? 'listed' : 'approved'; publish.schedule(db, p); }
    if (b.url !== undefined) {
      if (!['approved', 'listed'].includes(status)) throw new UserError('Review and approve the product before listing it.');
      let u; try { u = new URL(text(b.url)); } catch { /* handled below */ }
      if (!u || !/^https?:$/.test(u.protocol)) throw new UserError('Paste the full link, starting with https://');
      url = u.href; status = 'listed';
      if (!p.listed_on) db.run('UPDATE products SET listed_on=? WHERE id=?', today(), p.id);
      db.run('UPDATE publish_tasks SET done=1 WHERE product_id=? AND launch=1', p.id);
    }
    db.run('UPDATE products SET price_cents=?, url=?, status=? WHERE id=?', price_cents, url, status, p.id);
  });
  send('post', '/products/:id/market', (req) => checkMarket(db, id(req)));
  send('post', '/products/:id/notes', (req) => { db.run('UPDATE products SET own_notes=? WHERE id=?', text(req.body.notes), product(req).id); });
  send('post', '/products/:id/lesson', (req) => { db.run('UPDATE products SET lesson=? WHERE id=?', text(req.body.lesson, 1000), product(req).id); });
  send('post', '/products/:id/test', (req) => validate.planTest(db, product(req).id, req.body));
  send('post', '/products/:id/test/result', (req) => validate.recordTest(db, product(req).id, req.body));
  send('post', '/products/:id/effort', (req) => {
    const { hours, hourly_cents, price_cents } = req.body, p = product(req);
    if (!Number.isFinite(hours) || hours < 0 || hours > 10000) throw new UserError('Enter the hours as a number.');
    for (const n of [hourly_cents, price_cents]) if (!Number.isSafeInteger(n) || n < 0) throw new UserError('Enter amounts of zero or more.');
    db.tx(() => { db.run('UPDATE products SET hours=?, price_cents=? WHERE id=?', hours, price_cents, p.id); db.setting('hourly_cents', hourly_cents); });
  });
  send('post', '/reviews', ({ body }) => ({ id: feedback.saveReview(db, null, body) }));
  send('patch', '/reviews/:id', (req) => feedback.saveReview(db, id(req), req.body));
  send('delete', '/reviews/:id', (req) => { db.run('DELETE FROM reviews WHERE id=?', id(req)); });
  send('patch', '/tasks/:id', (req) => publish.updateTask(db, id(req), req.body));
  send('patch', '/platforms/:name', (req) => publish.setPlatform(db, req.params.name, req.body.ready));
  send('delete', '/products/:id', (req) => {
    const p = product(req);
    if (p.status === 'building' || isResearching(p.id)) throw new UserError('Wait until this one is finished.');
    db.run('DELETE FROM products WHERE id=?', p.id);
    fs.rmSync(path.join(filesDir, String(p.id)), { recursive: true, force: true });
  });
  send('post', '/products/:id/sale', (req) => {
    const p = product(req); budget.checkAmount(req.body.cents);
    db.tx(() => {
      const account = budget.paypalAccount(db), externalId = `manual:${randomUUID()}`;
      saveTransaction(db, account, { externalId, date: isDay(req.body.date) ? req.body.date : today(), description: `Sale: ${p.title}`, merchant: 'PayPal sales',
        cents: req.body.cents, labels: { kind: 'income' }, sourceKey: 'PAYPAL SALES', sourceName: 'PayPal sales' });
      db.run('UPDATE transactions SET product_id=? WHERE external_id=?', p.id, externalId);
    });
  });
  app.get('/files/:id/:name', (req, res, next) => {
    const p = db.get('SELECT files FROM products WHERE id=?', id(req));
    const file = p && JSON.parse(p.files).find((f) => f.name === req.params.name);
    if (!file) return next();
    // AI-written pages run boxed in: no network, no access to this app.
    if (file.name.endsWith('.html')) res.set('Content-Security-Policy', "sandbox allow-scripts allow-downloads allow-modals; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:");
    if (/\.(md|txt)$/.test(file.name)) res.type('text/plain; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    if (req.query.download !== undefined) res.attachment(file.name);
    res.sendFile(path.join(String(id(req)), file.name), { root: filesDir });
  });

  send('post', '/paypal/moves', ({ body }) => budget.planPaypal(db, body.cents));
  send('post', '/paypal/moves/:id/done', (req) => budget.finishPaypalMove(db, id(req)));
  send('delete', '/paypal/moves/:id', (req) => { db.run("DELETE FROM paypal_moves WHERE id=? AND status='planned'", id(req)); });
  send('post', '/paypal/sync', () => syncPaypal(db));
  send('post', '/plaid/link-token', async ({ body }) => ({ token: await linkToken(db, body.item) }));
  send('post', '/plaid/exchange', async ({ body }) => { await exchange(db, body.public_token, text(body.institution, 60)); return syncBanks(db); });
  send('post', '/plaid/sync', () => syncBanks(db));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof UserError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is too large. The limit is 20 MB.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. The details are in the window where the app is running.' });
  });
  return app;
}
