import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// All money is stored as whole cents. Money in is positive, money out is negative.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS plaid_items (
  id TEXT PRIMARY KEY, institution TEXT NOT NULL, access_token TEXT NOT NULL,
  cursor TEXT NOT NULL DEFAULT '', last_sync TEXT, error TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('checking','savings','cash','credit','paypal','other')),
  source TEXT NOT NULL CHECK (source IN ('manual','plaid','paypal')),
  external_id TEXT UNIQUE, item_id TEXT REFERENCES plaid_items(id),
  opening_cents INTEGER NOT NULL DEFAULT 0,
  reported_cents INTEGER,            -- balance given by the bank or PayPal, when connected
  in_budget INTEGER NOT NULL DEFAULT 1,
  is_loan INTEGER NOT NULL DEFAULT 0 -- stored with kind 'other', tracked but never part of the budget
);

CREATE TABLE IF NOT EXISTS envelopes (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, monthly_cents INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS envelope_moves (
  id INTEGER PRIMARY KEY, envelope_id INTEGER NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  date TEXT NOT NULL, cents INTEGER NOT NULL,
  adjustment INTEGER NOT NULL DEFAULT 0  -- 1 keeps the balance steady when a category is unlinked
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  envelope_id INTEGER REFERENCES envelopes(id) ON DELETE SET NULL,
  linked_since TEXT, unlinked_on TEXT
);

CREATE TABLE IF NOT EXISTS income_sources (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS source_aliases (
  key TEXT PRIMARY KEY, source_id INTEGER NOT NULL REFERENCES income_sources(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('pdf','youtube','generator')),
  brief TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '',
  why TEXT NOT NULL DEFAULT '', test_first TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL CHECK (origin IN ('mine','ai')),
  status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea','building','review','approved','listed')),
  price_cents INTEGER, url TEXT, content TEXT, files TEXT NOT NULL DEFAULT '[]',
  hold_cents INTEGER NOT NULL DEFAULT 0, error TEXT, created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
  external_id TEXT NOT NULL, date TEXT NOT NULL,
  description TEXT NOT NULL, merchant TEXT NOT NULL, merchant_key TEXT NOT NULL,
  cents INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income','expense','transfer')),
  category_id INTEGER REFERENCES categories(id),
  source_id INTEGER REFERENCES income_sources(id),
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  pending INTEGER NOT NULL DEFAULT 0,
  locked INTEGER NOT NULL DEFAULT 0,  -- edited by hand, so imports leave its labels alone
  UNIQUE (account_id, external_id)
);
CREATE INDEX IF NOT EXISTS tx_date ON transactions(date);

CREATE TABLE IF NOT EXISTS rules (
  merchant_key TEXT NOT NULL, money_in INTEGER NOT NULL,
  kind TEXT NOT NULL, category_id INTEGER REFERENCES categories(id),
  PRIMARY KEY (merchant_key, money_in)
);

CREATE TABLE IF NOT EXISTS invest_moves (id INTEGER PRIMARY KEY, date TEXT NOT NULL, cents INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invest_costs (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, cents INTEGER NOT NULL, label TEXT NOT NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS publish_tasks (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  platform TEXT NOT NULL, task TEXT NOT NULL, due TEXT NOT NULL,
  launch INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY, product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  quote TEXT NOT NULL, author TEXT NOT NULL, shown_as TEXT NOT NULL DEFAULT '', source TEXT NOT NULL, url TEXT,
  rating INTEGER, date TEXT NOT NULL, permission TEXT NOT NULL CHECK (permission IN ('no','asked','yes')),
  story INTEGER NOT NULL DEFAULT 0  -- 1 when they describe a result they got
);
CREATE TABLE IF NOT EXISTS paypal_moves (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done')),
  transaction_id INTEGER REFERENCES transactions(id)
);
`;

export const CATEGORIES = [
  'Housing', 'Utilities', 'Groceries', 'Dining out', 'Transport', 'Shopping', 'Health',
  'Entertainment', 'Subscriptions', 'Travel', 'Personal care', 'Debt payments', 'Fees',
  'Giving', 'Taxes', 'Investing costs', 'Other',
];

// Columns added after the first version, so existing budgets keep working.
const ADDED = {
  research: 'TEXT', researched_on: 'TEXT', test_method: 'TEXT', test_goal: 'INTEGER', test_people: 'INTEGER', test_yes: 'INTEGER',
  test_asked: 'INTEGER', test_skipped: 'INTEGER NOT NULL DEFAULT 0', hours: 'REAL', listed_on: 'TEXT',
  easy: 'INTEGER NOT NULL DEFAULT 0', own_notes: "TEXT NOT NULL DEFAULT ''",
  niche: "TEXT NOT NULL DEFAULT ''", lesson: "TEXT NOT NULL DEFAULT ''", parent_id: 'INTEGER REFERENCES products(id) ON DELETE SET NULL',
};
function migrate(db) {
  const have = new Set(db.prepare('PRAGMA table_info(products)').all().map((c) => c.name));
  for (const [name, type] of Object.entries(ADDED)) if (!have.has(name)) db.exec(`ALTER TABLE products ADD COLUMN ${name} ${type}`);
  if (!db.prepare('PRAGMA table_info(accounts)').all().some((c) => c.name === 'is_loan')) db.exec('ALTER TABLE accounts ADD COLUMN is_loan INTEGER NOT NULL DEFAULT 0');
  // Older versions didn't record when something went on sale, so its 30 days start now.
  db.exec("UPDATE products SET listed_on=date('now','localtime') WHERE url IS NOT NULL AND listed_on IS NULL");
}

export function openDb(file) {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(file);
  if (file !== ':memory:') fs.chmodSync(file, 0o600);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  const add = db.prepare('INSERT OR IGNORE INTO categories (name) VALUES (?)');
  for (const name of CATEGORIES) add.run(name);

  const cache = new Map();
  const stmt = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  let depth = 0;
  return {
    all: (sql, ...args) => stmt(sql).all(...args),
    get: (sql, ...args) => stmt(sql).get(...args),
    run: (sql, ...args) => stmt(sql).run(...args),
    insert: (sql, ...args) => Number(stmt(sql).run(...args).lastInsertRowid),
    // Everything inside succeeds together or not at all. fn must be synchronous.
    tx(fn) {
      if (depth) return fn();
      db.exec('BEGIN IMMEDIATE');
      depth = 1;
      try { const out = fn(); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
      finally { depth = 0; }
    },
    setting(key, value) {
      if (value === undefined) return stmt('SELECT value FROM settings WHERE key=?').get(key)?.value;
      stmt('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
    },
    close: () => db.close(),
  };
}
