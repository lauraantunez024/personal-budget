import path from 'node:path';
import { today, addDays, addMonths } from './util.js';
import { saveTransaction } from './ledger.js';
import { saveEnvelope, fillEnvelopes, fundInvesting, paypalAccount, planPaypal } from './budget.js';
import { writeProduct } from './render.js';
import { schedule, setPlatform } from './publish.js';

// Made-up numbers so you can look around before adding anything real.
export async function seed(db, filesDir) {
  let s = 7;
  const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const between = (a, b) => Math.round((a + rand() * (b - a)) * 100);
  const now = today(), month = now.slice(0, 7);
  const account = (name, kind) => db.get('SELECT * FROM accounts WHERE id=?', db.insert("INSERT INTO accounts (name,kind,source) VALUES (?,?,'manual')", name, kind));
  const checking = account('Everyday Checking', 'checking'), card = account('Rewards Card', 'credit'), savings = account('Savings', 'savings');
  const paypal = paypalAccount(db);
  let n = 0;
  const add = (acct, date, description, cents, extra = {}) => date <= now && saveTransaction(db, acct, { externalId: `demo:${n++}`, date, description, cents, ...extra });

  const start = addMonths(month, -6);
  for (let d = addDays(now, -5 - 14 * 13); d <= now; d = addDays(d, 14)) add(checking, d, 'NORTHFIELD CLINIC DES:PAYROLL ID:88213', 148250);
  for (let i = 0; i <= 6; i++) {
    const m = addMonths(start, i), day = (x) => `${m}-${String(x).padStart(2, '0')}`;
    add(checking, day(1), 'Oakline Apartments Rent', -132000);
    add(checking, day(4), 'City Water & Electric', -between(88, 140));
    add(checking, day(9), 'Mint Mobile', -3000);
    add(checking, day(12), 'Harper Studio Freelance Invoice', between(260, 720));
    add(card, day(3), 'Netflix', -1799); add(card, day(6), 'Spotify', -1199);
    add(checking, day(15), 'Nelnet Student Loan', -21500);
    for (const x of [2, 8, 14, 20, 26]) add(card, day(x), ['Trader Joes', 'Kroger', 'Aldi'][Math.floor(rand() * 3)], -between(48, 118));
    for (const x of [5, 11, 17, 18, 23, 27]) add(card, day(x), ['Blue Door Cafe', 'Chipotle', 'Sakura Sushi', 'DoorDash'][Math.floor(rand() * 4)], -between(11, 46));
    for (const x of [7, 21]) add(card, day(x), 'Shell Fuel', -between(32, 52));
    add(card, day(13), 'Target', -between(24, 130)); add(card, day(24), 'CVS Pharmacy', -between(9, 41));
    add(checking, day(25), 'Credit card payment', -64000); add(card, day(25), 'Payment thank you', 64000);
    add(checking, day(16), 'Transfer to savings', -15000); add(savings, day(16), 'Transfer from checking', 15000);
  }
  db.run('UPDATE accounts SET opening_cents=210000 WHERE id=?', checking.id);
  db.run('UPDATE accounts SET opening_cents=180000 WHERE id=?', savings.id);
  db.run("INSERT INTO accounts (name,kind,source,opening_cents,in_budget,is_loan) VALUES ('Student loan','other','manual',-1420000,0,1)");

  const cat = (...names) => names.map((x) => db.get('SELECT id FROM categories WHERE name=?', x).id);
  const plans = [['Home', 145000, cat('Housing', 'Utilities')], ['Groceries', 42000, cat('Groceries')], ['Eating out', 16000, cat('Dining out')],
    ['Getting around', 9000, cat('Transport')], ['Everyday extras', 18000, cat('Shopping', 'Health', 'Subscriptions', 'Personal care')], ['Student loan', 21500, cat('Debt payments')], ['Trip fund', 20000, []], ['Emergency fund', 350000, []]];
  for (const [name, monthly_cents, category_ids] of plans) saveEnvelope(db, { name, monthly_cents, category_ids });
  fillEnvelopes(db);

  fundInvesting(db, 6000);
  const content = {
    title: 'The Freelancer’s First-Week Kit', subtitle: 'Checklists and fill-in pages for starting a new client project without loose ends.',
    sections: [
      { heading: 'Before you say yes', blocks: [
        { type: 'paragraph', text: 'Most project trouble starts before the work does. Use this page during the first call, while it is still easy to ask.', items: [], rows: [] },
        { type: 'checklist', text: 'Settle these on the call', items: ['What will be finished when this project is finished?', 'Who approves the work, and how many people is that?', 'What date does it have to be ready, and what happens on that date?', 'How many rounds of changes are included?'], rows: [] },
        { type: 'callout', text: 'If no one can name the person who approves the work, pause until they can.', items: [], rows: [] }] },
      { heading: 'Payment plan', blocks: [
        { type: 'table', text: 'Fill this in together', items: [], rows: [['Milestone', 'Due date', 'Amount', 'Paid'], ['Deposit', '', '', ''], ['First draft', '', '', ''], ['Final files', '', '', '']] },
        { type: 'writing_lines', text: 'What is not included in this price?', items: [], rows: [] }] }],
    listing: { title: 'Freelancer First-Week Kit: client project checklists and planner', description: 'A printable PDF with a client call checklist, a payment plan and scope pages to fill in before you start.', price_usd: 9, tags: ['freelance', 'client onboarding', 'printable planner'] },
  };
  const kit = db.insert(`INSERT INTO products (title,type,brief,audience,origin,status,price_cents,url,content,created) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    content.title.replace('’', "'"), 'pdf', content.subtitle, 'New freelancers', 'mine', 'listed', 900, 'https://example.com/first-week-kit', JSON.stringify(content), addDays(now, -40));
  db.run('UPDATE products SET files=? WHERE id=?', JSON.stringify(await writeProduct('pdf', content, path.join(filesDir, String(kit)))), kit);
  db.run('INSERT INTO invest_costs (date,cents,label,product_id) VALUES (?,?,?,?)', addDays(now, -40), 61, `Made: ${content.title}`, kit);
  schedule(db, { id: kit, type: 'pdf' }, addDays(now, -9));
  db.run('UPDATE publish_tasks SET done=1 WHERE launch=1');
  setPlatform(db, 'paypal', true); setPlatform(db, 'payhip', true);
  db.run(`INSERT INTO products (title,type,brief,audience,why,test_first,origin,price_cents,created) VALUES (?,?,?,?,?,?,'ai',?,?)`,
    'Pet-sitter handoff sheet generator', 'generator', 'A one-page tool where pet owners fill in feeding, medication and vet details, then print a clean handoff sheet.', 'Independent pet sitters',
    'Sitters collect the same details from every client by text message. A form they can reuse saves that back-and-forth.', 'Show three local pet sitters a paper version and ask which part they would use.', 1200, addDays(now, -3));
  db.run('UPDATE products SET listed_on=?, hours=1, test_method=?, test_goal=3, test_people=15, test_yes=4, test_asked=15 WHERE id=?', addDays(now, -35), 'preorder', kit);
  db.setting('hourly_cents', 2000);
  const other = (title, type, audience, price, listed, hours, parent) => db.insert(`INSERT INTO products (title,type,audience,origin,status,price_cents,url,created,listed_on,hours,parent_id) VALUES (?,?,?,'ai','listed',?,?,?,?,?,?)`,
    title, type, audience, price, 'https://example.com/demo', addDays(now, -50), addDays(now, listed), hours, parent);
  other('Freelance rate calculator', 'generator', 'New freelancers', 1200, -12, 1, kit);
  other('Daily gratitude pages', 'pdf', 'Anyone who journals', 400, -45, 3, null);
  const say = (...a) => db.run(`INSERT INTO reviews (product_id,quote,author,shown_as,source,rating,date,permission,story) VALUES (?,?,?,?,?,?,?,?,?)`, kit, ...a);
  say('The call checklist caught a missing approver before I started. That saved me a week of redoing work.', 'Sample Buyer One', 'S. B., web designer', 'Email', 5, addDays(now, -11), 'yes', 1);
  say('Useful, but I wish the payment table had more rows.', 'Sample Buyer Two', '', 'Payhip', 4, addDays(now, -6), 'no', 0);
  for (const ago of [34, 27, 21, 12, 9, 4]) {
    saveTransaction(db, paypal, { externalId: `demo:${n}`, date: addDays(now, -ago), description: `Sale: ${content.title}`, merchant: 'PayPal sales', cents: 828, labels: { kind: 'income' }, sourceKey: 'PAYPAL SALES', sourceName: 'PayPal sales' });
    db.run('UPDATE transactions SET product_id=? WHERE external_id=?', kit, `demo:${n++}`);
  }
  try { planPaypal(db, 5000); } catch { /* not enough spare money this month */ }
  db.run("UPDATE income_sources SET name='Northfield Clinic (salary)' WHERE name LIKE 'Northfield%'");
}
