import { UserError, parseMoney } from './util.js';
import { saveTransaction } from './ledger.js';
import { matchPaypalMoves } from './budget.js';

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0];
  const count = (c) => firstLine.split(c).length;
  const sep = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean));
}

export function parseDate(raw, dayFirst = false) {
  const s = String(raw ?? '').trim();
  let y, m, d, x;
  if ((x = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) [, y, m, d] = x;
  else if ((x = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/))) {
    [, m, d, y] = x;
    if (dayFirst) [m, d] = [d, m];
    if (y.length === 2) y = `20${y}`;
  } else if (/[A-Za-z]{3}/.test(s) && !Number.isNaN(Date.parse(s))) {
    const t = new Date(s); [y, m, d] = [t.getFullYear(), t.getMonth() + 1, t.getDate()];
  } else return null;
  [y, m, d] = [y, m, d].map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  return check.toISOString().slice(0, 10);
}

const GUESS = {
  date: [/^(transaction )?date$/i, /posted|posting/i, /date/i],
  description: [/^description$/i, /^(payee|merchant|name)$/i, /descr|payee|merchant|details|memo|name/i],
  amount: [/^amount$/i, /amount|value/i],
  debit: [/^(debit|withdrawals?|outflow|money out)/i], credit: [/^(credit|deposits?|inflow|money in)/i],
  category: [/^category$/i, /category(?! ?group)/i],
};

export function previewCsv(text) {
  const rows = parseCsv(text);
  const head = rows.findIndex((r) => r.length >= 3 && r.some((c) => /date|posted/i.test(c)) && !r.some((c) => parseDate(c)));
  if (head < 0) throw new UserError("Couldn't find a header row with a date column. The file needs column names on top, such as Date, Description and Amount.");
  const headers = rows[head], body = rows.slice(head + 1);
  const mapping = {};
  for (const [field, tests] of Object.entries(GUESS)) {
    mapping[field] = -1;
    for (const re of tests) { const i = headers.findIndex((h) => re.test(h)); if (i >= 0) { mapping[field] = i; break; } }
  }
  if (mapping.debit >= 0 && mapping.credit >= 0) mapping.amount = -1; else mapping.debit = mapping.credit = -1;
  const dates = mapping.date < 0 ? [] : body.map((r) => r[mapping.date] ?? '');
  mapping.dayFirst = dates.some((d) => /^(1[3-9]|2\d|3[01])[-/.]\d{1,2}[-/.]/.test(d));
  // Some card exports list purchases as positive numbers.
  const amounts = mapping.amount < 0 ? [] : body.map((r) => parseMoney(r[mapping.amount])).filter((n) => n);
  // Amex, Discover and Apple Card do this, with only payments and refunds negative.
  const negative = mapping.amount < 0 ? [] : body.filter((r) => parseMoney(r[mapping.amount]) < 0);
  const paysCard = negative.some((r) => /thank you|\b(auto ?pay|payment|pymt|pmt)\b|internet transfer from/i.test(r[mapping.description] ?? ''));
  mapping.flip = amounts.length > 4 && (!negative.length || (paysCard && amounts.length - negative.length >= 3 * negative.length));
  return { headers, mapping, rows: body, count: body.length };
}

const CATEGORY_WORDS = [
  [/grocer/i, 'Groceries'], [/dining|restaurant|food|coffee/i, 'Dining out'], [/rent|mortgage|housing|home/i, 'Housing'],
  [/utilit|phone|internet|bills/i, 'Utilities'], [/transport|gas|auto|car\b/i, 'Transport'], [/subscri/i, 'Subscriptions'],
  [/health|medical|pharm/i, 'Health'], [/entertain|fun/i, 'Entertainment'], [/travel|vacation/i, 'Travel'],
  [/shop|merchandise|cloth/i, 'Shopping'], [/personal|beauty|fitness/i, 'Personal care'], [/loan|debt/i, 'Debt payments'],
  [/fee/i, 'Fees'], [/gift|donat|charit/i, 'Giving'], [/tax/i, 'Taxes'],
];

export function importCsv(db, account, text, mapping) {
  const { rows } = previewCsv(text);
  const known = db.all('SELECT name FROM categories').map((c) => c.name);
  const seen = new Map();
  const result = { added: 0, updated: 0, adopted: 0, skipped: 0 };
  if (!(mapping.date >= 0 && mapping.description >= 0 && (mapping.amount >= 0 || (mapping.debit >= 0 && mapping.credit >= 0)))) {
    throw new UserError('Choose the date, description and amount columns.');
  }
  db.tx(() => {
    for (const r of rows) {
      const date = parseDate(r[mapping.date], mapping.dayFirst);
      let cents;
      if (mapping.amount >= 0) cents = parseMoney(r[mapping.amount]);
      else {
        const [out, inn] = [parseMoney(r[mapping.debit]), parseMoney(r[mapping.credit])];
        cents = out === null && inn === null ? null : Math.abs(inn ?? 0) - Math.abs(out ?? 0);
      }
      if (cents && mapping.flip) cents = -cents;
      if (!date || !cents) { result.skipped++; continue; }
      const description = r[mapping.description] || 'No description';
      // Banks give no ids, so identical rows are told apart by their position among twins.
      // Importing an overlapping file later therefore adds nothing twice.
      const base = `csv:${date}|${cents}|${description.toUpperCase()}`;
      const n = seen.get(base) ?? 0; seen.set(base, n + 1);
      const raw = mapping.category >= 0 ? r[mapping.category] : '';
      const word = CATEGORY_WORDS.find(([re]) => re.test(raw))?.[1];
      const hint = !raw || /uncateg|income|paycheck|salary|^other$/i.test(raw) ? '' : /transfer|card payment/i.test(raw) ? raw
        : known.find((k) => k.toLowerCase() === raw.toLowerCase()) ?? word ?? '';
      result[saveTransaction(db, account, { externalId: `${base}|${n}`, date, description, cents, hint })]++;
    }
    matchPaypalMoves(db);
  });
  return result;
}

const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; // stop spreadsheets running text as a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
