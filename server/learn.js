import { today, addDays } from './util.js';

// Learns from what really sold. Fixed rules, not AI, and quiet until there's enough to go on.
const ENOUGH = 3; // products needed on each side of a comparison before it's shown
const SOLID = 8;  // and before it's called more than an early hint
const LUCK = 3;   // fewer sales than this could be friends or chance

const TEST = { passed: 'Passed its demand test', missed: 'Missed its demand test', running: 'No finished demand test', none: 'No finished demand test' };
const CHECK = { test: 'Market check: worth testing', mixed: 'Market check: mixed evidence', skip: 'Market check: skip for now', more: 'Market check: not enough evidence' };
const same = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const buyers = (p) => p.niche || p.audience;
const priceBand = (c) => c === null ? null : c < 500 ? 'Priced under $5' : c < 1500 ? 'Priced $5 to $14.99' : 'Priced $15 or more';

/** Products with a fair result: 30 days on sale. Videos without recorded sales can't be judged by sales. */
export const judged = (products) => products.filter((p) => p.verdict && p.verdict.state !== 'waiting' && (p.type !== 'youtube' || p.sales));
const paidBack = (p) => p.verdict.state === 'keep';

function traits(p, types) {
  return [buyers(p) && { key: `for:${same(buyers(p))}`, name: `For ${buyers(p)}` }, { key: `type:${p.type}`, name: types[p.type] },
    priceBand(p.price_cents) && { key: priceBand(p.price_cents), name: priceBand(p.price_cents) },
    { key: `easy:${p.easy}`, name: p.easy ? 'Easy to use' : 'Standard layout' }, { key: TEST[p.test], name: TEST[p.test] },
    p.research && { key: CHECK[p.research.decision], name: CHECK[p.research.decision] }].filter(Boolean);
}

/** Compares products that share something with all the others. Only clear differences are worth showing. */
export function patterns(products, types) {
  const done = judged(products), groups = new Map();
  for (const p of done) for (const t of traits(p, types)) groups.set(t.key, { ...t, in: [...(groups.get(t.key)?.in ?? []), p] });
  return [...groups.values()].flatMap((g) => {
    const rest = done.filter((p) => !g.in.includes(p));
    if (g.in.length < ENOUGH || rest.length < ENOUGH) return [];
    const won = g.in.filter(paidBack).length, restWon = rest.filter(paidBack).length, gap = won / g.in.length - restWon / rest.length;
    if (Math.abs(gap) < 0.3) return [];
    return [{ name: g.name, won, of: g.in.length, restWon, restOf: rest.length, better: gap > 0, gap, solid: Math.min(g.in.length, rest.length) >= SOLID }];
  }).sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).slice(0, 6);
}

/** A loop is a product plus everything made to follow it. It's positive once sales cover the whole family's money and time. */
export function loops(products) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const root = (p) => { const seen = new Set(); while (byId.has(p.parent_id) && !seen.has(p.id)) { seen.add(p.id); p = byId.get(p.parent_id); } return p; };
  const families = new Map();
  for (const p of products) { const r = root(p); families.set(r.id, [...(families.get(r.id) ?? []), p]); }
  const total = (ps, f) => ps.reduce((n, p) => n + f(p), 0);
  return [...families].map(([id, ps]) => {
    const earned = total(ps, (p) => p.earned), put = total(ps, (p) => p.cost + p.breakEven.time), sales = total(ps, (p) => p.sales);
    const recent = total(ps, (p) => p.recent), before = total(ps, (p) => p.before);
    const covered = earned > 0 && earned >= put && sales >= LUCK;
    const state = !covered ? 'open' : recent <= 0 || (before > 0 && recent < before / 2) ? 'slowing' : 'positive';
    return { id, title: byId.get(id).title, products: ps.filter((p) => p.listed_on && p.url).length, ideas: ps.filter((p) => p.status === 'idea').length, sales, earned, put, profit: earned - put, recent, before, state };
  }).filter((l) => l.products).sort((a, b) => b.profit - a.profit);
}

/** How products like this idea have done. The closest match is the same buyers, then the same type. */
export function trackRecord(idea, products, types) {
  const done = judged(products).filter((p) => p.id !== idea.id);
  const parent = products.find((p) => p.id === idea.parent_id);
  const note = parent ? { follows: parent.title } : {};
  const who = same(buyers(idea));
  for (const [label, set] of [['for the same buyers', who ? done.filter((p) => same(buyers(p)) === who) : []], [`of the same type (${types[idea.type]})`, done.filter((p) => p.type === idea.type)]]) {
    if (set.length) return { ...note, label, won: set.filter(paidBack).length, of: set.length, thin: set.length < ENOUGH };
  }
  return parent ? { ...note, of: 0 } : null;
}

function nextMoves(products, families) {
  const moves = [];
  for (const l of families) {
    if (l.state === 'positive' && !l.ideas) moves.push({ act: 'follow', id: l.id, title: l.title, text: 'It has covered its costs and is still selling. Make something else for the same buyers.' });
    if (l.state === 'slowing') moves.push({ title: l.title, text: 'It paid for itself, but sales have dropped in the last 30 days. Refresh the listing or update the product before making more like it.' });
  }
  for (const p of products.filter((x) => x.status === 'idea' && x.parent_id && x.test === 'none')) moves.push({ title: p.title, text: 'This follows something that sold. Run its market check and demand test next.' });
  for (const p of judged(products)) {
    if (p.verdict.state === 'change') moves.push({ title: p.title, text: "It sells but hasn't paid for itself. Change one thing, such as the price or title, and give it two weeks." });
    if (p.verdict.state === 'drop') moves.push({ title: p.title, text: `No sales after 30 days. Stop spending on it${p.lesson ? '.' : ' and write down why you think it missed.'}`, act: p.lesson ? null : 'lesson', id: p.id });
  }
  return moves.slice(0, 4);
}

export function learn(products, types, unlinked = 0) {
  const done = judged(products), families = loops(products);
  return { judged: done.length, paidBack: done.filter(paidBack).length, enough: ENOUGH * 2, loops: families, patterns: patterns(products, types), moves: nextMoves(products, families), unlinked };
}

/** What the AI is told when asked to learn from results: counts and your own lessons, never the money you made. */
export function forAi(products, types) {
  const rows = products.filter((p) => p.listed_on && p.url && (p.type !== 'youtube' || p.sales)).slice(0, 30).map((p) => {
    const result = p.verdict.state === 'waiting' ? 'less than 30 days on sale' : { keep: 'paid for itself', change: 'sold, but has not paid for itself', drop: 'no sales' }[p.verdict.state];
    return `- ${p.title} | ${types[p.type]} | for: ${buyers(p) || 'not stated'}${p.price_cents === null ? '' : ` | $${(p.price_cents / 100).toFixed(2)}`} | ${p.sales} sales | ${result}${p.lesson ? ` | seller's lesson: ${p.lesson}` : ''}`;
  });
  const found = patterns(products, types).map((x) => `- ${x.name}: ${x.won} of ${x.of} paid for themselves, against ${x.restWon} of ${x.restOf} others${x.solid ? '' : ' (early hint)'}`);
  return rows.length ? `${rows.join('\n')}${found.length ? `\nPatterns:\n${found.join('\n')}` : ''}` : '';
}

/** Payments in the last 30 days, and the 30 before, for each product. */
export const salesWindows = () => [addDays(today(), -29), addDays(today(), -59), addDays(today(), -30)];
