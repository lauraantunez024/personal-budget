import { UserError, today, addDays } from './util.js';
import { readResearch } from './research.js';

export const METHODS = { preorder: 'Paid pre-orders', signup: 'Sign-ups to hear when it launches', ask: 'People who say they would buy' };
const TRIAL_DAYS = 30;

/** none, running, passed or missed. The goal is fixed once a result is in, so it can't be moved to fit. */
export function testState(p) {
  if (!p.test_goal) return 'none';
  if (p.test_yes === null) return 'running';
  // Asking more people than planned only passes if the share who said yes held up.
  return p.test_yes >= p.test_goal && (p.test_asked <= p.test_people || p.test_yes / p.test_asked >= p.test_goal / p.test_people) ? 'passed' : 'missed';
}

const count = (n, label, min = 0) => {
  if (!Number.isSafeInteger(n) || n < min) throw new UserError(`${label} needs to be a whole number${min ? `, ${min} or more` : ''}.`);
  return n;
};
export function planTest(db, id, { method, goal, people }) {
  if (!METHODS[method]) throw new UserError('Choose what counts as a yes.');
  count(goal, 'The goal', 1); count(people, 'The number of people', 1);
  if (goal > people) throw new UserError("The goal can't be more than the number of people you reach.");
  db.run('UPDATE products SET test_method=?, test_goal=?, test_people=?, test_yes=NULL, test_asked=NULL WHERE id=?', method, goal, people, id);
}
export function recordTest(db, id, { yes, asked }) {
  const p = db.get('SELECT * FROM products WHERE id=?', id);
  if (!p?.test_goal) throw new UserError('Set up the test first.');
  count(yes, 'The number who said yes'); count(asked, 'The number of people reached', 1);
  if (yes > asked) throw new UserError("More people can't say yes than you reached.");
  db.run('UPDATE products SET test_yes=?, test_asked=? WHERE id=?', yes, asked, id);
}

// Payhip's free plan (5%) plus PayPal's usual US rate (3.49% + 49 cents). An estimate until real sales come in.
export const afterFees = (price) => Math.max(0, Math.round(price * (1 - 0.05 - 0.0349) - 49));
const MAKE_ALLOWANCE = 100; // the most a build normally costs, counted before one has happened

/** Sales needed to cover money spent and, if you put a value on it, your time. */
export function breakEven(p, hourly) {
  const spent = p.cost + (p.status === 'idea' ? MAKE_ALLOWANCE : 0);
  const time = Math.round((p.hours ?? 0) * hourly);
  const perSale = p.sales ? Math.round(p.earned / p.sales) : afterFees(p.price_cents ?? 0);
  const total = spent + time;
  return { spent, time, total, perSale, estimated: !p.sales, sales: perSale > 0 ? Math.ceil(total / perSale) : null, left: Math.max(0, total - p.earned) };
}

/** After 30 days on sale, what the numbers suggest. */
export function verdict(p, money) {
  if (!p.listed_on || !p.url) return null;
  const on = addDays(p.listed_on, TRIAL_DAYS);
  if (today() < on) return { state: 'waiting', on };
  if (p.earned > 0 && money.left === 0) return { state: 'keep' };
  return { state: p.sales ? 'change' : 'drop' };
}

export function annotate(p, hourly) {
  const money = breakEven(p, hourly);
  return { ...p, test: testState(p), breakEven: money, verdict: verdict(p, money), research: readResearch(p.research) };
}

/** Making something that hasn't passed its test is allowed, but only on purpose. */
export function requireTest(p, skip) {
  if (p.content || testState(p) === 'passed') return false;
  if (!skip) throw new UserError("This idea hasn't passed a demand test. Run one first, or confirm that you want to make it anyway.");
  return true;
}
