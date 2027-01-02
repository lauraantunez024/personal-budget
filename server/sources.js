import { UserError } from './util.js';

// Places to look for demand. Each uses the site's official API, never page scraping: Reddit forbids it,
// and accounts get banned for it. Nothing here returns usernames, and raw posts are never saved.
const LIMIT = 15;
const clip = (s, n = 240) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const unescape = (s) => String(s ?? '').replace(/&(amp|lt|gt|quot|#39|#x27);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" })[e]);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const sum = (a) => a.reduce((n, x) => n + x, 0);
const n = (x) => Math.round(x).toLocaleString('en-US');
const env = (...names) => names.every((k) => process.env[k]);
const unique = (items) => [...new Map(items.filter((i) => /^https?:\/\//.test(i.url)).map((i) => [i.url, i])).values()];
const AGENT = { 'user-agent': 'personal-budget-research/1.0' };

async function json(fetcher, name, url, options = {}) {
  let res;
  try { res = await fetcher(url, { ...options, headers: { ...AGENT, ...options.headers }, signal: AbortSignal.timeout(25_000) }); }
  catch { throw new UserError(`Couldn't reach ${name}.`); }
  if (res.ok) return res.json().catch(() => { throw new UserError(`${name} sent back something unreadable.`); });
  const why = { 401: 'did not accept the keys in your .env file', 402: 'needs more credit on your account', 403: 'refused access. Your app may still need approval', 429: 'has had too many requests. Try again later' }[res.status];
  const detail = why ? '' : clip((await res.json().catch(() => ({})))?.error?.message ?? '', 120);
  throw new UserError(`${name} ${why ?? `returned an error (${res.status})${detail ? `: ${detail}` : ''}`}.`);
}

export const STACK_SITES = ['crafts', 'woodworking', 'diy', 'genealogy', 'pets', 'gardening', 'cooking', 'travel', 'outdoors', 'photo', 'music',
  'parenting', 'workplace', 'freelancing', 'writing', 'academia', 'expatriates', 'mechanics', 'bicycles', 'boardgames', 'rpg', '3dprinting',
  'graphicdesign', 'webapps', 'softwarerecs', 'superuser', 'matheducators', 'languagelearning', 'sustainability', 'lifehacks'];

export const SOURCES = [
  {
    id: 'stack', name: 'Stack Exchange', ready: () => true, setup: 'No key needed.', shows: 'Questions people ask about hobbies, trades and tools, and how many people read them.',
    async run({ problems, sites }, get) {
      const calls = sites.filter((s) => STACK_SITES.includes(s)).slice(0, 2).flatMap((site) => problems.slice(0, 2).map((q) => ({ site, q })));
      if (!calls.length) return { skipped: 'No matching topic site.' };
      const found = [];
      for (const { site, q } of calls) {
        const r = await get(`https://api.stackexchange.com/2.3/search/advanced?${new URLSearchParams({ site, q, sort: 'relevance', order: 'desc', pagesize: LIMIT })}`);
        found.push(...(r.items ?? []).map((i) => ({ title: clip(unescape(i.title)), url: i.link, views: i.view_count ?? 0, detail: `${n(i.view_count ?? 0)} views, ${i.answer_count ?? 0} answers` })));
        if (r.backoff) break; // the site asked for a pause
      }
      const items = unique(found);
      return { items, metric: `${items.length} related questions, read ${n(sum(items.map((i) => i.views)))} times` };
    },
  },
  {
    id: 'hn', name: 'Hacker News', ready: () => true, setup: 'No key needed.', shows: 'Discussion among software and startup people. Only used for technical products.',
    async run({ problems, products, technical }, get) {
      if (!technical) return { skipped: 'Only used for technical products.' };
      const since = Math.floor(Date.now() / 1000) - 2 * 365 * 86400;
      const r = await Promise.all([problems[0], products[0]].filter(Boolean).map((query) => get(`https://hn.algolia.com/api/v1/search?${new URLSearchParams({ query, tags: 'story', numericFilters: `created_at_i>${since}`, hitsPerPage: LIMIT })}`)));
      const items = unique(r.flatMap((x) => x.hits ?? []).map((h) => ({ title: clip(h.title), url: `https://news.ycombinator.com/item?id=${h.objectID}`, comments: h.num_comments ?? 0, detail: `${h.points ?? 0} points, ${h.num_comments ?? 0} comments` })));
      return { items, metric: `${items.length} threads in two years, ${n(sum(items.map((i) => i.comments)))} comments` };
    },
  },
  {
    id: 'youtube', name: 'YouTube', ready: () => env('YOUTUBE_API_KEY'), setup: 'Free key from Google Cloud.', shows: 'How many people watch videos about the problem, and which ones do well.',
    async run({ problems }, get) {
      const headers = { 'x-goog-api-key': process.env.YOUTUBE_API_KEY };
      const publishedAfter = new Date(Date.now() - 2 * 365 * 864e5).toISOString().replace(/\.\d+Z/, 'Z');
      const found = await Promise.all(problems.slice(0, 2).map((q) => get(`https://youtube.googleapis.com/youtube/v3/search?${new URLSearchParams({ part: 'id', type: 'video', q, maxResults: LIMIT, publishedAfter, relevanceLanguage: 'en' })}`, { headers })));
      const ids = [...new Set(found.flatMap((r) => r.items ?? []).map((i) => i.id?.videoId).filter(Boolean))];
      if (!ids.length) return { items: [], metric: 'No videos found' };
      const r = await get(`https://youtube.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: 'snippet,statistics', id: ids.join(',') })}`, { headers });
      const items = (r.items ?? []).map((v) => ({ title: clip(v.snippet?.title), url: `https://www.youtube.com/watch?v=${v.id}`, views: Number(v.statistics?.viewCount ?? 0), detail: `${n(Number(v.statistics?.viewCount ?? 0))} views, ${n(Number(v.statistics?.commentCount ?? 0))} comments, ${String(v.snippet?.publishedAt).slice(0, 10)}` })).sort((a, b) => b.views - a.views);
      return { items, metric: `${items.length} videos in two years, typically ${n(median(items.map((i) => i.views)))} views` };
    },
  },
  {
    id: 'reddit', name: 'Reddit', ready: () => env('REDDIT_CLIENT_ID', 'REDDIT_SECRET'), setup: 'Needs approval from Reddit first.', shows: 'People describing the problem, asking for tools and complaining about what exists.',
    async run({ problems, products }, get) {
      const auth = Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_SECRET}`).toString('base64');
      const { access_token } = await get('https://www.reddit.com/api/v1/access_token', { method: 'POST', headers: { authorization: `Basic ${auth}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
      const r = await Promise.all([...problems.slice(0, 2), ...products.slice(0, 1)].map((q) => get(`https://oauth.reddit.com/search?${new URLSearchParams({ q, sort: 'relevance', t: 'year', limit: LIMIT, type: 'link', raw_json: 1 })}`, { headers: { authorization: `Bearer ${access_token}` } })));
      const items = unique(r.flatMap((x) => x.data?.children ?? []).map((c) => c.data).filter((d) => d && !d.over_18).map((d) => ({ title: clip(`${d.title} (r/${d.subreddit})`), url: `https://www.reddit.com${d.permalink}`, comments: d.num_comments ?? 0, text: clip(d.selftext), detail: `${d.score ?? 0} upvotes, ${d.num_comments ?? 0} comments` })));
      return { items, metric: `${items.length} posts in a year, ${n(sum(items.map((i) => i.comments)))} comments` };
    },
  },
  {
    id: 'x', name: 'X (Twitter)', ready: () => env('X_BEARER_TOKEN'), setup: 'Paid by X, about 20 cents a check.', shows: 'What people said in the last 7 days.', maxCents: 20,
    async run({ problems, products }, get) {
      const headers = { authorization: `Bearer ${process.env.X_BEARER_TOKEN}` };
      const done = await Promise.allSettled([problems[0], products[0]].filter(Boolean).map((q) => get(`https://api.x.com/2/tweets/search/recent?${new URLSearchParams({ query: `${q.replace(/[^\p{L}\p{N}\s'-]/gu, ' ')} -is:retweet lang:en`, max_results: 20, 'tweet.fields': 'public_metrics' })}`, { headers })));
      const ok = done.filter((d) => d.status === 'fulfilled').map((d) => d.value);
      if (!ok.length) throw done[0].reason;
      const posts = ok.flatMap((x) => x.data ?? []);
      const items = unique(posts.map((t) => ({ title: clip(t.text), url: `https://x.com/i/web/status/${t.id}`, detail: `${t.public_metrics?.like_count ?? 0} likes, ${t.public_metrics?.reply_count ?? 0} replies` })));
      return { items, metric: `${items.length} posts in 7 days (at most 40 are read)`, cents: Math.ceil(posts.length * 0.5) }; // $0.005 for each post read
    },
  },
  {
    id: 'etsy', name: 'Etsy', ready: () => env('ETSY_API_KEY', 'ETSY_SHARED_SECRET'), setup: 'Needs an app approved by Etsy.', shows: 'How many similar items are on sale, their prices and how many shoppers saved them.',
    async run({ products }, get) {
      const headers = { 'x-api-key': `${process.env.ETSY_API_KEY}:${process.env.ETSY_SHARED_SECRET}` };
      const r = await Promise.all(products.slice(0, 2).map((keywords) => get(`https://openapi.etsy.com/v3/application/listings/active?${new URLSearchParams({ keywords, limit: 25, sort_on: 'score' })}`, { headers })));
      const items = unique(r.flatMap((x) => x.results ?? []).map((l) => ({ title: clip(unescape(l.title)), url: l.url, saves: l.num_favorers ?? 0, price: l.price?.currency_code === 'USD' ? l.price.amount / l.price.divisor : null, detail: `${l.price ? `${(l.price.amount / l.price.divisor).toFixed(2)} ${l.price.currency_code}, ` : ''}saved by ${n(l.num_favorers ?? 0)}` }))).sort((a, b) => b.saves - a.saves);
      const prices = items.map((i) => i.price).filter((p) => p !== null);
      return { items, metric: `${n(Math.max(0, ...r.map((x) => x.count ?? 0)))} listings for the broadest search${prices.length ? `, typical price $${median(prices).toFixed(2)}` : ''}, typically saved ${n(median(items.map((i) => i.saves)))} times` };
    },
  },
];

export const sourceList = () => SOURCES.map(({ id, name, ready, setup, shows }) => ({ id, name, setup, shows, ready: ready() }));
export const sourceCents = () => sum(SOURCES.filter((s) => s.ready()).map((s) => s.maxCents ?? 0));

/** Asks every source that's set up. One failing never stops the others. */
export async function collect(plan, fetcher = fetch) {
  return Promise.all(SOURCES.filter((s) => s.ready()).map(async (s) => {
    try {
      const r = await s.run(plan, (url, options) => json(fetcher, s.name, url, options));
      return { id: s.id, name: s.name, items: (r.items ?? []).slice(0, LIMIT), metric: r.metric ?? '', skipped: r.skipped ?? '', error: '', cents: r.cents ?? 0 };
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      return { id: s.id, name: s.name, items: [], metric: '', skipped: '', error: e instanceof UserError ? e.message : `${s.name} sent back something unexpected.`, cents: 0 };
    }
  }));
}
