import { UserError } from './util.js';

const NOISE = new Set(('ACH CREDIT DEBIT DIRECT DEP DEPOSIT DIRDEP DD PAYROLL PPD CCD WEB DES ID INDN CO POS PURCHASE ' +
  'CHECKCARD CARD PAYMENT RECURRING ONLINE INST XFER TRANSFER FROM TO REF CONF THE INC LLC LTD CORP COM WWW EDI PYMNTS ' +
  'SALARY PMT TST SQ AUTHORIZED ON').split(' '));

// "ACME CORP DES:PAYROLL ID:99812" and "Acme Corp Direct Dep 7731" both become "ACME".
export function merchantKey(text) {
  const words = text.toUpperCase().replace(/['’]/g, '').replace(/[^A-Z0-9&]+/g, ' ').trim().split(' ')
    .filter((w) => w && !/\d/.test(w));
  const kept = words.filter((w) => !NOISE.has(w) && w.length > 1);
  return (kept.length ? kept : words).slice(0, 3).join(' ') || text.toUpperCase().trim() || 'UNKNOWN';
}
export const titleCase = (s) => s.toLowerCase().replace(/(^|[\s&-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

const TRANSFER = /\b(TRANSFER|XFER|CREDIT CARD PAYMENT|CARD ?MEMBER PAYMENT|AUTOPAY PAYMENT|PAYMENT THANK YOU|THANK YOU FOR YOUR PAYMENT|CREDIT CRD AUTOPAY|EPAY|CASH APP|VENMO CASHOUT)\b/;
// Paying a card from your bank isn't spending: the purchases on the card already are.
const CARD_PAYMENT = new RegExp([
  /\b(CRCARDPMT|CCPYMT|CREDIT ?CARD (PMT|PYMT|PAYMENT|AUTO ?PAY)|CREDITCARD|CARD (PMT|PYMT))\b/,
  /\b(AMEX|AMERICAN EXPRESS|DISCOVER|CITI(BANK)?( ?CARDS?)?|APPLE ?CARD|BARCLAYCARD|SYNCHRONY( BANK)?|CAPITAL ONE|CHASE|BANKCARD)\b.*\b(E-?PAYMENT|EPAY|PMT|PYMT|PAYMENT|AUTO ?PAY)\b/,
  /\b(VISA|MASTERCARD) (ONLINE |BILL |WEB )?(PMT|PYMT|PAYMENT)\b/].map((r) => r.source).join('|'));
const LENDER = /\b(LOANS?|MORTGAGE|AUTO (FIN\w*|PMT|PYMT|PAYMENT)|RENT)\b/;
const REFUND = /\b(REFUND|RETURN|REVERSAL|CASHBACK|CASH BACK|REWARDS?|STATEMENT CREDIT)\b/;
const KEYWORDS = [
  ['Investing costs', /\b(ANTHROPIC|CLAUDE)\b/],
  ['Housing', /\b(RENT|MORTGAGE|APARTMENTS?|PROPERTY MGMT|HOA|LANDLORD|HOME DEPOT|LOWES)\b/],
  ['Utilities', /\b(ELECTRIC|ENERGY|POWER|WATER|SEWER|GAS CO|UTILIT\w*|COMCAST|XFINITY|SPECTRUM|VERIZON|AT&T|ATT|T-?MOBILE|INTERNET|WIRELESS|PG&E|MINT MOBILE)\b/],
  ['Dining out', /\b(RESTAURANT|CAFE|COFFEE|STARBUCKS|DUNKIN|MCDONALDS?|CHIPOTLE|PIZZA|TACO|TAQUERIA|DOORDASH|UBER ?EATS|GRUBHUB|BURGER|WENDYS|SUBWAY|PANERA|BAKERY|GRILL|SUSHI|CHICK-?FIL-?A)\b/],
  ['Groceries', /\b(GROCER\w*|MARKET|KROGER|SAFEWAY|TRADER JOES?|WHOLE ?FOODS|WHOLEFDS|ALDI|PUBLIX|H-?E-?B|COSTCO|WEGMANS|FOOD LION|INSTACART|SPROUTS)\b/],
  ['Transport', /\b(UBER|LYFT|SHELL|CHEVRON|EXXON\w*|BP|FUEL|PARKING|TRANSIT|METRO|AMTRAK|TOLL|GEICO|AUTO ?ZONE|CAR WASH|GAS)\b/],
  ['Subscriptions', /\b(NETFLIX|SPOTIFY|HULU|DISNEY ?PLUS|APPLE BILL|ICLOUD|YOUTUBE PREMIUM|PRIME VIDEO|PATREON|ADOBE|OPENAI|CANVA|DROPBOX|HBO)\b/],
  ['Health', /\b(PHARMACY|CVS|WALGREENS|DENTAL|DENTIST|MEDICAL|HOSPITAL|CLINIC|DOCTOR|OPTICAL|THERAPY|HEALTH)\b/],
  ['Entertainment', /\b(CINEMA|THEAT(ER|RE)|AMC|STEAM|NINTENDO|PLAYSTATION|XBOX|TICKETMASTER|CONCERT|MUSEUM)\b/],
  ['Travel', /\b(AIRLINES?|HOTEL|AIRBNB|MARRIOTT|HILTON|DELTA AIR|EXPEDIA|BOOKING|SOUTHWES\w*)\b/],
  ['Personal care', /\b(SALON|BARBER|SPA|GYM|FITNESS|SEPHORA|ULTA)\b/],
  ['Debt payments', /\b(LOANS?|STUDENT LN|DEPT (OF )?ED\w*|NELNET|NAVIENT|MOHELA|AIDVANTAGE|EDFINANCIAL|SALLIE MAE|AFFIRM|KLARNA|AFTERPAY|ALLY AUTO|AUTO (FIN\w*|PMT|PYMT|PAYMENT)|(TOYOTA|HONDA|NISSAN|HYUNDAI|FORD|GM) (FIN\w*|MOTOR\w*|CREDIT|PMT|PYMT|PAYMENT))\b/],
  ['Fees', /\b(FEE|OVERDRAFT|INTEREST CHARGE)\b/],
  ['Taxes', /\b(IRS|TAX|TREASURY)\b/],
  ['Giving', /\b(DONATION|CHARITY|CHURCH|GOFUNDME|RED CROSS)\b/],
  ['Shopping', /\b(AMAZON|AMZN|TARGET|WALMART|WAL-MART|BEST BUY|ETSY|EBAY|IKEA|TJ ?MAXX|MACYS|NORDSTROM|OLD NAVY)\b/],
];

// Plaid's primary categories (v1 and v2 taxonomies) to ours.
const PLAID = {
  FOOD_AND_DRINK: 'Dining out', GENERAL_MERCHANDISE: 'Shopping', HOME_IMPROVEMENT: 'Housing', MEDICAL: 'Health',
  PERSONAL_CARE: 'Personal care', GENERAL_SERVICES: 'Other', GOVERNMENT_AND_NON_PROFIT: 'Other', TRANSPORTATION: 'Transport',
  TRAVEL: 'Travel', RENT_AND_UTILITIES: 'Utilities', LOAN_PAYMENTS: 'Debt payments', BANK_FEES: 'Fees', ENTERTAINMENT: 'Entertainment',
};

function fromPlaid(pfc, cents) {
  const { primary = '', detailed = '' } = pfc ?? {};
  if (!primary) return null;
  if (primary === 'INCOME') return cents > 0 ? { kind: 'income' } : null;
  if (/^TRANSFER|^LOAN_DISBURSEMENT/.test(primary) || /CREDIT_CARD_PAYMENT/.test(detailed)) return { kind: 'transfer' };
  let category = PLAID[primary];
  if (/GROCERIES/.test(detailed)) category = 'Groceries';
  else if (/UTILITIES_RENT$/.test(detailed)) category = 'Housing';
  else if (/TAX_PAYMENT/.test(detailed)) category = 'Taxes';
  else if (/DONATIONS/.test(detailed)) category = 'Giving';
  // Money in under a spending category is a refund: it lowers that category's total.
  return category ? { kind: 'expense', category } : null;
}

export function classify({ description, merchant = '', cents, accountKind, pfc, hint }) {
  const text = `${merchant} ${description}`.toUpperCase().replace(/['’]/g, '');
  const plaid = fromPlaid(pfc, cents);
  const keyword = KEYWORDS.find(([, re]) => re.test(text))?.[0];
  if (keyword === 'Investing costs' && cents < 0) return { kind: 'expense', category: keyword };
  if (plaid) {
    if (plaid.category === 'Other' || (plaid.category === 'Entertainment' && keyword === 'Subscriptions')) plaid.category = keyword ?? plaid.category;
    return plaid;
  }
  if (TRANSFER.test(text) || /\btransfers?\b|credit card payment/i.test(hint ?? '')) return { kind: 'transfer' };
  if (cents < 0 && accountKind !== 'credit' && CARD_PAYMENT.test(text) && !LENDER.test(text)) return { kind: 'transfer' };
  if (cents > 0) {
    if (accountKind === 'credit') return /\b(PAYMENT|PYMT|PMT|AUTO ?PAY)\b/.test(text) ? { kind: 'transfer' } : { kind: 'expense', category: hint || keyword || 'Other' };
    if (REFUND.test(text)) return { kind: 'expense', category: hint || keyword || 'Other' };
    return { kind: 'income' };
  }
  return { kind: 'expense', category: hint || keyword || 'Other' };
}

export function categoryId(db, name) {
  const found = db.get('SELECT id FROM categories WHERE name = ? COLLATE NOCASE', name);
  return found ? found.id : db.insert('INSERT INTO categories (name) VALUES (?)', name);
}

export function sourceFor(db, key, name) {
  const alias = db.get('SELECT source_id FROM source_aliases WHERE key=?', key);
  if (alias) return alias.source_id;
  const id = db.insert('INSERT INTO income_sources (name) VALUES (?)', name);
  db.run('INSERT INTO source_aliases VALUES (?,?)', key, id);
  return id;
}

/**
 * Add or refresh one transaction. Returns 'added', 'updated' or 'adopted'.
 * Labels you set by hand always survive. `labels` skips classification.
 */
export function saveTransaction(db, account, t) {
  const merchant = (t.merchant || t.description).trim();
  const key = merchantKey(merchant);
  let existing = db.get('SELECT * FROM transactions WHERE account_id=? AND external_id=?', account.id, t.externalId);
  let outcome = existing ? 'updated' : 'added';
  if (!existing && t.replaces) { // a pending charge that has now posted under a new id
    existing = db.get('SELECT * FROM transactions WHERE account_id=? AND external_id=?', account.id, t.replaces);
    if (existing) outcome = 'updated';
  }
  if (!existing && t.adopt) { // something typed in by hand that the connection now reports
    existing = db.get(`SELECT * FROM transactions WHERE account_id=? AND external_id LIKE 'manual:%' AND cents=?
      AND abs(julianday(date) - julianday(?)) <= 4 ORDER BY abs(julianday(date) - julianday(?)) LIMIT 1`, account.id, t.cents, t.date, t.date);
    if (existing) outcome = 'adopted';
  }

  let { kind, category_id, source_id } = existing ?? {};
  if (!existing?.locked) {
    const rule = db.get('SELECT * FROM rules WHERE merchant_key=? AND money_in=?', key, t.cents > 0 ? 1 : 0);
    const label = rule ?? t.labels ?? classify({ ...t, merchant, accountKind: account.kind });
    kind = label.kind;
    category_id = kind === 'expense' ? rule?.category_id ?? categoryId(db, label.category ?? 'Other') : null;
    source_id = kind === 'income' ? sourceFor(db, t.sourceKey ?? key, t.sourceName ?? titleCase(key)) : null;
  }
  if (existing) {
    db.run(`UPDATE transactions SET external_id=?, date=?, description=?, merchant=?, merchant_key=?, cents=?, pending=?,
      kind=?, category_id=?, source_id=? WHERE id=?`,
      t.externalId, t.date, t.description, merchant, key, t.cents, t.pending ? 1 : 0, kind, category_id, source_id, existing.id);
  } else {
    db.run(`INSERT INTO transactions (account_id, external_id, date, description, merchant, merchant_key, cents, pending, kind, category_id, source_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      account.id, t.externalId, t.date, t.description, merchant, key, t.cents, t.pending ? 1 : 0, kind, category_id, source_id);
  }
  return outcome;
}

export function relabel(db, id, { kind, category_id, source_id, product_id, remember }) {
  const t = db.get('SELECT * FROM transactions WHERE id=?', id);
  if (!t) throw new UserError('That transaction no longer exists.', 404);
  if (kind !== undefined && !['income', 'expense', 'transfer'].includes(kind)) throw new UserError('Choose income, spending or transfer.');
  db.tx(() => {
    const next = kind ?? t.kind;
    const cat = next === 'expense' ? category_id ?? t.category_id ?? categoryId(db, 'Other') : null;
    const src = next === 'income' ? source_id ?? t.source_id ?? sourceFor(db, t.merchant_key, titleCase(t.merchant_key)) : null;
    const product = next === 'income' ? (product_id === undefined ? t.product_id : product_id) : null;
    db.run('UPDATE transactions SET kind=?, category_id=?, source_id=?, product_id=?, locked=1 WHERE id=?', next, cat, src, product, id);
    if (remember) {
      const moneyIn = t.cents > 0 ? 1 : 0;
      db.run(`INSERT INTO rules VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET kind=excluded.kind, category_id=excluded.category_id`,
        t.merchant_key, moneyIn, next, cat);
      db.run(`UPDATE transactions SET kind=?, category_id=?, source_id=? WHERE merchant_key=? AND (cents > 0) = ? AND locked=0`,
        next, cat, src, t.merchant_key, moneyIn);
    }
  });
}
