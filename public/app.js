import { $, esc, money, day, monthName, shiftMonth, api, toast, form, field, amount, select, needAmount, tooltips, trendChart, bars } from './ui.js';

const VIEWS = { dashboard: 'Dashboard', income: 'Income', spending: 'Spending', envelopes: 'Envelopes', investing: 'Investing', accounts: 'Accounts' };
const KINDS = [['expense', 'Spending'], ['income', 'Income'], ['transfer', 'Transfer (not counted)']];
let S, month = null, filters = { q: '', category: '', kind: '' }, poll;
const view = () => (VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'dashboard');
const cats = () => S.categories.map((c) => [c.id, c.name]);
const manualAccounts = () => S.accounts.filter((a) => a.source === 'manual' && a.kind !== 'loan');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

async function refresh() {
  S = await api('GET', `/state${month ? `?month=${month}` : ''}`);
  month = S.summary.month;
  await render();
}
async function render() {
  const v = view();
  $('#nav').innerHTML = Object.entries(VIEWS).map(([k, t]) => `<a href="#${k}" ${k === v ? 'aria-current="page"' : ''}>${t}</a>`).join('');
  $('#demo').hidden = !S.demo;
  document.title = `${VIEWS[v]} · Personal budget`;
  $('#main').innerHTML = pages[v]();
  if (v === 'spending') await loadTransactions();
  clearTimeout(poll);
  if (S.investing.products.some((p) => p.status === 'building')) poll = setTimeout(async function check() {
    try {
      const was = S.investing.products.filter((p) => p.status === 'building').length;
      const next = await api('GET', `/state?month=${month}`);
      if (next.investing.products.filter((p) => p.status === 'building').length !== was) { S = next; toast('Your product is ready to look at.'); if (view() === 'investing') return render(); }
    } catch { /* the next check may work */ }
    poll = setTimeout(check, 4000);
  }, 4000);
}

const head = (title, right = '') => `<div class="top"><h1>${title}</h1><div class="row">${right}</div></div>`;
const monthPick = () => `<div class="month"><button data-do="month" data-n="-1" aria-label="Previous month">‹</button><strong>${monthName(month)}</strong><button data-do="month" data-n="1" aria-label="Next month" ${month >= S.today.slice(0, 7) ? 'disabled' : ''}>›</button></div>`;
const panel = (title, body, right = '') => `<section class="panel"><div class="row between"><h2>${title}</h2>${right}</div>${body}</section>`;
const empty = (text, button = '') => `<div class="empty"><p>${text}</p>${button}</div>`;

const PARTS = [['envelopes', 'Envelopes', '--s1'], ['investing', 'Investing', '--s2'], ['paypal', 'Heading to PayPal', '--s3'], ['ready', 'Ready to assign', '--s4']];
function hero() {
  const p = S.plan, total = PARTS.reduce((n, [k]) => n + Math.max(0, p[k]), 0);
  const parts = PARTS.filter(([k]) => p[k] > 0);
  return `<section class="panel"><div class="hero">
    <div><h2>Ready to assign</h2><p class="big">${money(p.ready)}</p><p class="muted">${p.ready < 0 ? 'More is set aside than you have. Take some back from an envelope.' : `of ${money(p.cash)} in your budget accounts`}</p></div>
    <div class="stack">${parts.length ? `<div class="split" role="img" aria-label="${parts.map(([k, t]) => `${t} ${money(p[k])}`).join(', ')}">${parts.map(([k, t, c]) => `<i style="flex:${p[k] / total};background:var(${c})" data-tip="${t}\n${money(p[k])} (${Math.round(p[k] / total * 100)}%)"></i>`).join('')}</div>` : ''}
      <div class="legend">${PARTS.map(([k, t, c]) => `<span><i class="dot" style="background:var(${c})"></i>${t} <b>${money(p[k])}</b></span>`).join('')}</div></div></div></section>`;
}
const categoryBars = () => S.summary.categories.length ? bars(S.summary.categories.map((c) => ({ name: c.name, cents: c.spent, tip: `${c.name}: ${money(c.spent)}\nMonth before: ${money(c.before)}`, action: `data-do="see-category" data-id="${c.id}"` }))) : empty('No spending this month.');
const incomeBars = () => { const r = S.income.filter((s) => s.month); return r.length ? bars(r.map((s) => ({ name: s.name, cents: s.month, tip: `${s.name}: ${money(s.month)}\nLast 12 months: ${money(s.year)}` }))) : empty('No income this month.'); };

const pages = {
  dashboard() {
    if (!S.accounts.some((a) => a.kind !== 'paypal')) return `${head('Welcome')}<section class="panel">${empty('Start by adding an account. Connect your bank, or import a CSV file from your bank.', `<div class="row"><button class="primary" data-do="import">Import a file</button><a class="button" href="#accounts">See all options</a></div>`)}</section>`;
    const m = S.summary, left = m.income - m.spent;
    return `${head('Dashboard', monthPick())}${hero()}
    <div class="cols">${panel('Money in and out', `${trendChart(m.trend)}<div class="tiles"><div>Money in<b>${money(m.income)}</b></div><div>Spending<b>${money(m.spent)}</b></div><div>Left over<b>${money(left)}</b></div></div>`)}
      ${panel('Where it went', categoryBars(), '<a href="#spending">All transactions</a>')}</div>
    <div class="cols">${panel('Where it came from', incomeBars(), '<a href="#income">Income details</a>')}
      ${panel('Envelopes', S.envelopes.length ? `<div class="stack">${S.envelopes.map((e) => `<div class="stack" style="gap:5px"><div class="row between"><span>${esc(e.name)}</span><span>${e.balance < 0 ? `<b class="neg">Over by ${money(-e.balance)}</b>` : `<b>${money(e.balance)}</b> left`}</span></div>${meter(e)}</div>`).join('')}</div>` : empty('Envelopes set money aside for each part of your life.', '<button data-do="envelope">Create an envelope</button>'), '<a href="#envelopes">Manage</a>')}</div>`;
  },

  income() {
    return `${head('Income', monthPick())}
    ${S.uncounted.length ? panel('Is any of this income?', `<p class="muted">These deposits look like transfers, so they aren't counted. Mark the ones you earned.</p><table><tbody>${S.uncounted.map((t) => `<tr><td>${day(t.date)}</td><td>${esc(t.merchant)}</td><td class="num">${money(t.cents)}</td><td class="num"><button data-do="edit-tx" data-id="${t.id}">Review</button></td></tr>`).join('')}</tbody></table>`) : ''}
    ${panel('Your income sources', S.income.length ? `<div class="scroll"><table><thead><tr><th>Source</th><th>How often</th><th>Next expected</th><th class="num">Typical payment</th><th class="num">${monthName(month, 'short')}</th><th class="num">12 months</th><th></th></tr></thead><tbody>
      ${S.income.map((s) => `<tr><td><b>${esc(s.name)}</b><br><span class="muted small">Last paid ${day(s.last)}</span></td><td>${s.cadence}</td><td>${s.next ? day(s.next) : '–'}</td><td class="num">${money(s.typical)}</td><td class="num">${money(s.month)}</td><td class="num">${money(s.year)}</td><td class="num"><button class="link" data-do="source" data-id="${s.id}" aria-label="Edit ${esc(s.name)}">Edit</button></td></tr>`).join('')}</tbody></table></div>` : empty('Income sources appear here on their own once you connect or import an account.', '<a class="button" href="#accounts">Add an account</a>'))}`;
  },

  spending() {
    return `${head('Spending', `${monthPick()}<button data-do="add-tx" ${manualAccounts().length ? '' : 'hidden'}>Add a transaction</button>`)}
    ${panel('By category', categoryBars())}
    ${panel('Transactions', `<div class="filters"><label>Search<input type="search" data-filter="q" value="${esc(filters.q)}"></label>${select('Category', 'c', [['', 'All categories'], ...cats()], filters.category).replace('<select', '<select data-filter="category"')}${select('Type', 'k', [['', 'All types'], ...KINDS], filters.kind).replace('<select', '<select data-filter="kind"')}</div><div id="tx"></div>`, '<a href="/api/export.csv">Download all (CSV)</a>')}`;
  },

  envelopes() {
    const need = S.envelopes.reduce((n, e) => n + Math.max(0, e.monthly - e.added), 0);
    return `${head('Envelopes', `<button data-do="move" ${S.envelopes.length ? '' : 'hidden'}>Move money</button><button class="primary" data-do="envelope">New envelope</button>`)}${hero()}
    ${need ? `<section class="panel"><div class="row between"><p>Your envelopes need <b>${money(need)}</b> more to reach this month's plan.</p><button data-do="fill" ${S.plan.ready > 0 ? '' : 'disabled'}>Fill envelopes</button></div></section>` : ''}
    ${S.envelopes.length ? `<div class="envelopes">${S.envelopes.map(envelope).join('')}</div>` : `<section class="panel">${empty('Create an envelope for each thing you want to set money aside for, such as groceries, rent or a trip. Spending in its categories comes out of it automatically.')}</section>`}`;
  },

  investing() {
    const v = S.investing, p = S.paypal, ideas = v.products.filter((x) => x.status === 'idea'), made = v.products.filter((x) => x.status !== 'idea');
    return `${head('Investing')}
    ${panel('Investing fund', `<div class="tiles" style="border:0;padding:0"><div>Free to spend<b>${money(v.available)}</b>${v.holds ? `<span class="muted small">${money(v.holds)} held for work in progress</span>` : ''}</div><div>Spent so far<b>${money(v.costs)}</b></div><div>Earned from sales<b>${money(v.earned)}</b></div></div>
      ${v.costLog.length ? `<details><summary>What it was spent on</summary><table><tbody>${v.costLog.map((c) => `<tr><td>${day(c.date)}</td><td>${esc(c.label)}</td><td class="num">${money(c.cents)}</td></tr>`).join('')}</tbody></table></details>` : ''}`,
      `<div class="row"><button data-do="cost">Record a cost</button><button data-do="unfund">Take money out</button><button class="primary" data-do="fund">Add money</button></div>`)}
    ${panel('Products', made.length ? `<div>${made.map(productCard).join('')}</div>` : empty('Products you make will show up here to review, list and track.'))}
    ${panel('Upload schedule', v.tasks.length ? `<p class="muted">Store launches go on Tuesdays and videos on Thursdays, one a week. Change any date that doesn't suit you.</p><div class="scroll"><table><thead><tr><th>Done</th><th>Due</th><th>Step</th><th>Where</th><th></th></tr></thead><tbody>${v.tasks.map(taskRow).join('')}</tbody></table></div>` : empty('When you approve a product, its upload dates appear here.'))}
    ${panel('Reviews and success stories', v.reviews.length ? `<div>${v.reviews.map(reviewCard).join('')}</div>` : empty('Save what buyers tell you, good or bad, so you can improve products and quote people who agree to it.'),
      `<div class="row"><button data-do="ask-review">Ask for a review</button>${v.reviews.some((r) => r.permission === 'yes') ? '<button data-do="copy-quotes">Copy approved quotes</button>' : ''}<button data-do="review">Add a review</button></div>`)}
    ${panel('Accounts to create', `<p class="muted">Create these yourself and tick them off. Keep your passwords to yourself: this app never needs them.</p><table><tbody>${v.platforms.map((x) => `<tr><td><input type="checkbox" data-do="platform" data-id="${x.id}" ${x.ready ? 'checked' : ''} aria-label="I have ${esc(x.name)}"></td><td><b><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.name)}</a></b> <span class="tag ${x.need === 'first' ? 'go' : ''}">${{ first: 'Start here', videos: 'If you make videos', later: 'Later' }[x.need]}</span><br><span class="muted">For ${esc(x.types.map((t) => ({ pdf: 'PDFs', generator: 'web tools', youtube: 'video packages' })[t]).join(', '))}. ${esc(x.why)}</span></td></tr>`).join('')}</tbody></table>`)}
    ${panel('What your results show', learned(v.learn))}
    ${panel('Ideas', `${S.setup.ai ? '' : '<p class="notice">AI needs an Anthropic key before it can suggest or make anything. The README explains how to add one.</p>'}${compare(ideas)}${ideas.length ? `<div>${ideas.map(productCard).join('')}</div>` : empty('Ask for suggestions, or add an idea of your own.')}`,
      '<div class="row"><button data-do="own-idea">Add my own idea</button><button data-do="ideas">Suggest ideas</button></div>')}
    ${panel('Where market checks look', `<table><tbody><tr><td><b>Web search</b><br><span class="muted">Similar products, prices and reviews.</span></td><td class="num"><span class="tag ${S.setup.ai ? 'go' : ''}">${S.setup.ai ? 'On' : 'Needs AI'}</span></td></tr>${v.sources.map((x) => `<tr><td><b>${esc(x.name)}</b><br><span class="muted">${esc(x.shows)} ${esc(x.setup)}</span></td><td class="num"><span class="tag ${x.ready ? 'go' : ''}">${x.ready ? 'On' : 'Not set up'}</span></td></tr>`).join('')}</tbody></table><p class="muted">The README has the steps for each one.</p>`)}
    ${panel('PayPal', `<div class="tiles" style="border:0;padding:0"><div>Balance<b>${money(p.balance)}</b><span class="muted small">${p.lastSync ? `Updated ${new Date(p.lastSync).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Tracked by hand'}</span></div><div>Sales this month<b>${money(p.months.find((m) => m.month === S.today.slice(0, 7))?.sales ?? 0)}</b></div><div>On its way<b>${money(S.plan.paypal)}</b></div></div>
      ${p.moves.some((m) => m.status === 'planned') ? `<div class="stack">${p.moves.filter((m) => m.status === 'planned').map((m) => `<div class="row between notice"><span>Send <b>${money(m.cents)}</b> from your bank to PayPal. This ticks itself off when your bank shows the transfer.</span><span class="row"><button data-do="move-done" data-id="${m.id}">I sent it</button><button data-do="move-cancel" data-id="${m.id}">Cancel</button></span></div>`).join('')}</div>` : ''}
      ${p.months.length ? `<table><thead><tr><th>Month</th><th class="num">Sales after fees</th><th class="num">Deposited by you</th></tr></thead><tbody>${p.months.map((m) => `<tr><td>${monthName(m.month)}</td><td class="num">${money(m.sales)}</td><td class="num">${money(m.deposited)}</td></tr>`).join('')}</tbody></table>` : ''}`,
      `<div class="row">${S.setup.paypal && !S.demo ? '<button data-do="sync-paypal">Update now</button>' : ''}<button data-do="to-paypal">Send extra money</button></div>`)}`;
  },

  accounts() {
    const s = S.setup;
    return `${head('Accounts', '<button data-do="account">Add by hand</button><button class="primary" data-do="import">Import a file</button>')}
    ${S.banks.filter((b) => b.error).map((b) => `<div class="notice bad row between"><span>${esc(b.institution)}: ${esc(b.error)}</span><button data-do="link" data-item="${esc(b.id)}">Sign in again</button></div>`).join('')}
    ${panel('Your accounts', S.accounts.length ? `${worth()}<div class="scroll"><table><thead><tr><th>Account</th><th>Type</th><th>Updates</th><th>In your budget</th><th class="num">Balance</th><th></th></tr></thead><tbody>${S.accounts.map((a) => `<tr><td><b>${esc(a.name)}</b></td><td>${KIND_NAME[a.kind]}</td><td>${a.connected ? 'Automatically' : 'By hand'}</td><td>${a.kind === 'paypal' ? 'Kept separate' : a.kind === 'loan' ? 'Balance only' : `<input type="checkbox" data-do="in-budget" data-id="${a.id}" ${a.in_budget ? 'checked' : ''} aria-label="Count ${esc(a.name)} in your budget">`}</td><td class="num">${money(a.balance)}</td><td class="num"><button class="link" data-do="account" data-id="${a.id}" aria-label="Edit ${esc(a.name)}">Edit</button></td></tr>`).join('')}</tbody></table></div>` : empty('No accounts yet.'))}
    ${panel('Connections', `<table><tbody>
      <tr><td><b>Your bank, through Plaid</b><br><span class="muted">Brings in income and spending by itself, every few hours while the app is open.</span></td><td class="num">${s.plaid && !S.demo ? `<div class="row" style="justify-content:flex-end">${S.banks.length ? '<button data-do="sync-banks">Update now</button>' : ''}<button data-do="link">Connect a bank</button></div>` : '<span class="tag">Not set up</span>'}</td></tr>
      <tr><td><b>PayPal</b><br><span class="muted">Reads your balance and sales. It can't move money.</span></td><td class="num">${s.paypal && !S.demo ? '<button data-do="sync-paypal">Update now</button>' : '<span class="tag">Not set up</span>'}</td></tr>
      <tr><td><b>AI, through Anthropic</b><br><span class="muted">Suggests and makes products. It never sees your transactions or balances.</span></td><td class="num"><span class="tag ${s.ai ? 'go' : ''}">${s.ai ? 'Ready' : 'Not set up'}</span></td></tr></tbody></table>
      <p class="muted">The README in the app's folder has the steps for each one.</p>`)}`;
  },
};

function meter(e) {
  const had = e.balance + e.spent, used = had > 0 ? Math.min(1, Math.max(0, e.spent / had)) : e.spent > 0 ? 1 : 0;
  return `<div class="meter ${e.balance < 0 ? 'over' : ''}" role="img" aria-label="${Math.round(used * 100)}% spent"><i style="width:${used * 100}%"></i></div>`;
}
function envelope(e) {
  const had = e.balance + e.spent, left = had > 0 ? Math.max(0, Math.min(1, e.balance / had)) : 0;
  return `<article class="envelope"><svg viewBox="0 0 300 62" preserveAspectRatio="none" aria-hidden="true"><defs><pattern id="l${e.id}" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0H7M0 0V7" stroke="var(--lining)" stroke-width="2.4"/></pattern></defs>
      <rect width="300" height="62" fill="url(#l${e.id})"/>${left ? `<rect x="42" y="${52 - left * 44}" width="216" height="60" rx="3" fill="var(--note)" stroke="var(--note-line)"/>` : ''}<path d="M0 6L138 52Q150 57 162 52L300 6V62H0Z" fill="var(--surface)" stroke="var(--line)"/></svg>
    <div class="in"><h2>${esc(e.name)}</h2><p class="bal">${money(e.balance)}</p>${meter(e)}
      <p class="small muted">${money(e.spent)} spent, ${money(e.added)} added this month${e.monthly ? `<br>Plan: ${money(e.monthly)} a month` : ''}</p>${e.balance < 0 ? `<p><span class="tag bad">Overspent. Move money in to cover it.</span></p>` : ''}
      <p class="small muted">${e.categories.length ? esc(e.categories.map((c) => c.name).join(', ')) : 'Savings only, no spending linked'}</p></div>
    <div class="acts"><button class="link" data-do="move" data-to="${e.id}">Add money</button><button class="link" data-do="envelope" data-id="${e.id}" aria-label="Edit ${esc(e.name)}">Edit</button></div></article>`;
}

function taskRow(t) {
  const late = !t.done && t.due < S.today;
  return `<tr class="${t.done ? 'done' : ''}"><td><input type="checkbox" data-do="task-done" data-id="${t.id}" ${t.done ? 'checked' : ''} aria-label="Done: ${esc(t.task)}"></td><td class="${late ? 'late' : ''}" style="white-space:nowrap">${late ? 'Late: ' : ''}${day(t.due)}</td><td>${esc(t.task)}<br><span class="muted small">${esc(t.title)}</span></td><td>${esc(S.investing.platforms.find((p) => p.id === t.platform)?.name)}</td><td class="num"><button class="link" data-do="task-date" data-id="${t.id}" aria-label="Change date: ${esc(t.task)}">Change date</button></td></tr>`;
}
const STATUS = { idea: ['Idea', ''], building: ['Being made', 'wait'], review: ['Needs your review', 'wait'], approved: ['Ready to list', 'go'], listed: ['On sale', 'go'] };
const reviewName = (r) => r.shown_as || r.author;
function reviewCard(r) {
  return `<article class="product"><div class="row">${r.story ? '<span class="tag go">Success story</span>' : ''}${r.rating ? `<span class="tag">${r.rating} out of 5</span>` : ''}<span class="tag ${{ yes: 'go', asked: 'wait' }[r.permission] ?? ''}">${esc(S.investing.permissions[r.permission])}</span></div>
    <p>“${esc(r.quote)}”</p><div class="row between"><p class="muted">${esc(r.author)}${r.shown_as ? ` (show as ${esc(r.shown_as)})` : ''} · ${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.source)}</a>` : esc(r.source)} · ${day(r.date)}${r.product ? ` · ${esc(r.product)}` : ''}</p><button class="link" data-do="review" data-id="${r.id}" aria-label="Edit review from ${esc(r.author)}">Edit</button></div></article>`;
}
async function copy(text, message) {
  try { await navigator.clipboard.writeText(text); toast(message); } catch { form({ title: 'Copy this', submit: 'Done', body: `<label>Text<textarea rows="10">${esc(text)}</textarea></label>`, onSubmit() {} }); }
}
const DECISION = { test: ['Worth testing', 'go'], mixed: ['Mixed evidence', 'wait'], skip: ['Skip for now', 'bad'], more: ['Not enough evidence', ''] };
const LEVEL = { strong: 3, fair: 2, weak: 1, none: 0 };
const from = (s) => s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>${s.place ? ` <span class="muted small">${esc(s.place)}</span>` : ''}` : 'Your own notes';
function research(p) {
  const r = p.research;
  const card = r.scores ? `<div class="scroll"><table class="scores"><thead><tr><th>What matters</th><th>Evidence</th><th>Why</th></tr></thead><tbody>${Object.entries(S.investing.factors).map(([k, name]) => { const s = r.scores[k]; return `<tr><td>${esc(name)}</td><td><span class="level" aria-hidden="true">${[1, 2, 3].map((i) => `<i class="${s.rating !== 'unknown' && LEVEL[s.rating] >= i ? 'on' : ''}"></i>`).join('')}</span> ${s.rating[0].toUpperCase() + s.rating.slice(1)}</td><td>${esc(s.reason)}${s.sources.length ? ` <details><summary>${plural(s.sources.length, 'source')}</summary><ul>${s.sources.map((x) => `<li>${from(x)}</li>`).join('')}</ul></details>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '<p class="muted">This is an older, simpler check. Check again for a full scorecard.</p>';
  return `<p>${esc(r.summary)}</p>${r.against ? `<p><b>Strongest reason not to:</b> ${esc(r.against)}</p>` : ''}${r.gap ? `<p><b>Possible gap:</b> ${esc(r.gap)}</p>` : ''}${r.high ? `<p>Similar products sell for ${money(r.low)} to ${money(r.high)}.</p>` : ''}${r.next ? `<p><b>Find out next:</b> ${esc(r.next)}</p>` : ''}
    ${card}<details><summary>Evidence (${r.findings.length})</summary><ul>${r.findings.map((f) => `<li>${esc(f.point)} ${from(f)}</li>`).join('')}</ul></details>
    ${r.places.length ? `<details><summary>Where it looked (${r.places.filter((x) => !x.error && !x.skipped).length})</summary><ul>${r.places.map((x) => `<li><b>${esc(x.name)}:</b> ${esc(x.error || x.skipped || x.metric)}</li>`).join('')}</ul><p class="muted small">Counts are everything the searches returned, so some results may be unrelated. Searched for: ${esc(r.searches.join('; '))}.</p></details>` : ''}
    <p class="muted small">Checked ${day(p.researched_on)}. AI rated the evidence and can misread it, so open the links before relying on them.</p>`;
}
// Ready-made searches to look through yourself, which needs no keys or approval.
function lookLinks(p) {
  const q = encodeURIComponent(p.research?.searches?.[2] ?? p.title), problem = encodeURIComponent(p.research?.searches?.[0] ?? p.title);
  return [['Reddit', `https://www.reddit.com/search/?q=${problem}&t=year`], ['X', `https://x.com/search?q=${problem}&f=live`], ['Etsy', `https://www.etsy.com/search?q=${q}`], ['Google Trends', `https://trends.google.com/trends/explore?geo=US&q=${q}`], ['YouTube', `https://www.youtube.com/results?search_query=${problem}`]]
    .map(([t, u]) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`).join(', ');
}
const LOOP = { positive: ['Paying for itself', 'go'], slowing: ['Slowing down', 'wait'], open: ['Not paid back yet', ''] };
function learned(l) {
  const todo = l.unlinked ? `<p class="notice">${plural(l.unlinked, 'PayPal payment')} ${l.unlinked === 1 ? "isn't" : "aren't"} credited to a product, so ${l.unlinked === 1 ? "it isn't" : "they aren't"} counted here. Edit them on the Spending page to fix that.</p>` : '';
  if (!l.loops.length) return todo + empty('Once a product is on sale, this tracks what it earns and uses the results to guide your next idea.');
  const button = (m) => m.act === 'follow' ? `<button data-do="ideas" data-id="${m.id}">Suggest follow-ups</button>` : m.act === 'lesson' ? `<button data-do="lesson" data-id="${m.id}">Write what you learned</button>` : '';
  return `${todo}${l.moves.length ? `<h3>What to do next</h3><div>${l.moves.map((m) => `<div class="move row between"><p><b>${esc(m.title)}:</b> ${esc(m.text)}</p>${button(m)}</div>`).join('')}</div>` : ''}
    <h3>Products and their follow-ups</h3><div class="scroll"><table><thead><tr><th>Started with</th><th>Status</th><th class="num">On sale</th><th class="num">Sales</th><th class="num">Put in</th><th class="num">Earned</th><th class="num">Ahead by</th><th class="num">Last 30 days</th></tr></thead><tbody>${l.loops.map((x) => `<tr><td><b>${esc(x.title)}</b></td><td><span class="tag ${LOOP[x.state][1]}">${LOOP[x.state][0]}</span></td><td class="num">${x.products}</td><td class="num">${x.sales}</td><td class="num">${money(x.put)}</td><td class="num">${money(x.earned)}</td><td class="num">${money(x.profit)}</td><td class="num">${money(x.recent)}</td></tr>`).join('')}</tbody></table></div><p class="muted small">Put in covers AI costs plus the value of your time, if you've entered hours. Earned is after fees.</p>
    <h3>Patterns</h3>${l.patterns.length ? `<ul class="patterns">${l.patterns.map((x) => `<li><span class="tag ${x.better ? 'go' : 'bad'}">${x.better ? 'Does better' : 'Does worse'}</span> <b>${esc(x.name)}:</b> ${x.won} of ${x.of} paid for themselves, against ${x.restWon} of ${x.restOf} others. ${x.solid ? '' : '<span class="muted">Early hint</span>'}</li>`).join('')}</ul><p class="muted small">These show what went together, not what caused it.</p>`
    : `<p class="muted">${l.judged < l.enough ? `${l.judged} of your products ${l.judged === 1 ? 'has' : 'have'} a result after 30 days on sale. Patterns need at least ${l.enough}, because fewer could just be luck.` : 'Nothing stands out between the products that paid for themselves and the ones that did not.'}</p>`}`;
}
const recordText = (r) => r.of ? `${r.won} of ${r.of} ${r.label} paid for ${r.of === 1 ? 'itself' : 'themselves'}${r.thin ? ', too few to rely on' : ''}` : 'no results yet';
function compare(ideas) {
  const order = { test: 0, mixed: 1, more: 2, skip: 3 }, rows = ideas.filter((p) => p.research).sort((a, b) => order[a.research.decision] - order[b.research.decision] || (b.research.score ?? 0) - (a.research.score ?? 0));
  return rows.length < 2 ? '' : `<h3>Compare ideas</h3><div class="scroll"><table><thead><tr><th>Idea</th><th>Market check</th><th class="num">Score</th><th>Demand test</th><th>Your results</th><th class="num">Sales to break even</th></tr></thead><tbody>${rows.map((p) => `<tr><td><b>${esc(p.title)}</b></td><td><span class="tag ${DECISION[p.research.decision][1]}">${DECISION[p.research.decision][0]}</span></td><td class="num">${p.research.score ?? '–'}</td><td>${{ none: 'Not started', running: 'Running', passed: 'Passed', missed: 'Missed' }[p.test]}</td><td>${p.record?.of ? `${p.record.won} of ${p.record.of} ${esc(p.record.label)}` : '–'}</td><td class="num">${p.breakEven.sales ?? '–'}</td></tr>`).join('')}</tbody></table></div>`;
}
function validation(p) {
  const idea = p.status === 'idea', r = p.research, m = p.breakEven, tag = (t, c = '') => `<span class="tag ${c}">${t}</span>`;
  const btn = (act, text, c = '') => `<button class="${c}" data-do="${act}" data-id="${p.id}">${text}</button>`;
  const step = (title, status, body, action) => `<li><div class="row between"><span class="row"><b>${title}</b>${status}</span><span class="row">${action}</span></div>${body}</li>`;
  const market = step('1. Market check', r ? tag(...DECISION[r.decision]) + (r.score === null ? '' : `<span class="muted">${r.score} out of 100</span>`) : '', (r ? research(p)
    : `<p class="muted">${idea ? 'Look for people who have this problem, and signs that they pay to solve it.' : 'Not done for this product.'}</p>`) + (p.own_notes ? `<p><b>Your notes:</b> ${esc(p.own_notes)}</p>` : ''), idea ? btn('notes', p.own_notes ? 'Edit notes' : 'Add what you found') + btn('market', r ? 'Check again' : 'Check the market') : '');
  const goal = `Goal: ${p.test_goal} of ${p.test_people}. What counts: ${esc((S.investing.methods[p.test_method] ?? '').toLowerCase())}.`;
  const demand = step('2. Demand test', { none: p.test_skipped ? tag('Skipped', 'wait') : '', running: tag('Running', 'wait'), passed: tag('Passed', 'go'), missed: tag('Missed its goal', 'bad') }[p.test],
    p.test === 'none' ? `<p class="muted">Ask real people before you make it.${p.test_first ? ` Suggestion: ${esc(p.test_first)}` : ''}</p>` : `<p>${goal}${p.test_yes !== null ? ` Result: ${p.test_yes} of ${p.test_asked}.` : ''}</p>${p.test === 'missed' ? '<p class="muted">Try a different audience or offer and test again, or drop the idea.</p>' : ''}`,
    !idea ? '' : p.test === 'none' ? btn('plan-test', 'Set up a test') : (p.test === 'running' ? btn('test-result', 'Record result') : '') + btn('plan-test', p.test === 'running' ? 'Change test' : 'Test again'));
  const sales = m.sales === null ? 'Set a price high enough to leave something after fees.' : `Sales needed: <b>${m.sales}</b>, at about ${money(m.perSale)} each after fees${m.estimated ? ' (estimate)' : ''}.${p.sales ? ` So far: ${p.sales}.` : ''}`;
  const even = step('3. Break-even', p.earned && !m.left ? tag('Reached', 'go') : '', `<p>${sales}</p><p class="muted">Covers ${money(m.spent)} ${idea ? 'to make it' : 'spent'}${m.time ? ` and ${money(m.time)} of your time (${plural(p.hours, 'hour')})` : '. Your time is not counted yet'}.</p>`, btn('effort', 'Edit numbers'));
  const v = p.verdict;
  const says = v && { waiting: ['', `Too early to judge. Decide on ${v.on ? day(v.on) : ''}, after 30 days on sale.`], keep: ['go', '<b>Keep going.</b> It has paid for itself. Consider making something else for the same buyers.'],
    change: ['wait', `<b>Change one thing.</b> It sells, but is still ${money(m.left)} short of break-even. Try a new title, preview or price, then give it another month.`], drop: ['bad', '<b>Consider dropping it.</b> No sales after 30 days. Put your time into an idea that passes its test.'] }[v.state];
  const steps = `<ol class="steps">${market}${demand}${even}</ol>`;
  return `${says ? `<p class="${says[0] ? `verdict ${says[0]}` : 'muted'}">${says[1]}</p>` : ''}${idea ? steps : `<details><summary>Validation and break-even</summary>${steps}</details>`}`;
}
function productCard(p) {
  const [label, cls] = p.type === 'youtube' && p.status === 'listed' ? ['Published', 'go'] : STATUS[p.status], idea = p.status === 'idea';
  const b = (act, text, c = '') => `<button class="${c}" data-do="${act}" data-id="${p.id}">${text}</button>`;
  const acts = { idea: b('build', 'Make this', p.test === 'passed' ? 'primary' : '') + b('delete-product', 'Remove'), building: '', review: b('approve', 'Approve', 'primary') + b('revise', 'Ask for changes') + b('delete-product', 'Delete', 'danger'),
    approved: b('list', p.type === 'youtube' ? 'Add video link' : 'Add sales link', 'primary') + b('revise', 'Ask for changes') + b('delete-product', 'Delete', 'danger'), listed: b('sale', 'Record a sale') + b('lesson', p.lesson ? 'Edit lesson' : 'Add a lesson') + b('list', 'Edit link or price') + b('revise', 'Ask for changes') }[p.status];
  return `<article class="product"><div class="row between"><h3>${esc(p.title)}</h3><span class="row">${p.easy ? '<span class="tag">Easy to use</span>' : ''}<span class="tag">${esc(S.investing.types[p.type])}</span>${idea ? '' : `<span class="tag ${cls}">${label}</span>`}</span></div>
    ${p.error ? `<p class="notice bad">${esc(p.error)}</p>` : ''}${p.brief ? `<p>${esc(p.brief)}</p>` : ''}
    ${idea && p.audience ? `<p class="muted"><b>For:</b> ${esc(p.audience)}</p>` : ''}${idea && p.why ? `<p class="muted"><b>Why they might pay (AI's judgment, not research):</b> ${esc(p.why)}</p>` : ''}
    ${p.record?.follows ? `<p class="muted"><b>Follows:</b> ${esc(p.record.follows)}</p>` : ''}${p.record?.of ? `<p class="muted"><b>Your results so far:</b> ${esc(recordText(p.record))}.</p>` : ''}${p.lesson ? `<p><b>What you learned:</b> ${esc(p.lesson)}</p>` : ''}
    ${p.status === 'building' ? '' : validation(p)}
    ${p.status === 'building' ? '<p class="muted">This usually takes a few minutes. You can leave this page, but keep the app running.</p>' : ''}
    ${p.files.length && p.status !== 'building' ? `<p class="row">${p.files.map((f) => `<a href="/files/${p.id}/${f.name}" target="_blank" rel="noopener">Open ${esc(f.label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()))}</a> <a class="small" href="/files/${p.id}/${f.name}?download" aria-label="Download ${esc(f.label)}">(download)</a>`).join('&ensp;')}</p>` : ''}
    <div class="row between"><p class="muted">${[p.price_cents !== null ? `Price ${money(p.price_cents)}` : '', p.cost ? `Cost ${money(p.cost)}` : '', p.status === 'listed' || p.sales ? `${plural(p.sales, 'sale')}, ${money(p.earned)} earned` : ''].filter(Boolean).join(' · ')}${p.url ? ` · <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${p.type === 'youtube' ? 'Video' : 'Sales page'}</a>` : ''}</p><div class="row">${acts}</div></div></article>`;
}

const CARD_OR_BANK = [['checking', 'Checking'], ['savings', 'Savings'], ['credit', 'Credit card'], ['cash', 'Cash']];
const KIND_NAME = { ...Object.fromEntries(CARD_OR_BANK), loan: 'Loan', paypal: 'PayPal', other: 'Other' };
const owes = (kind) => kind === 'credit' || kind === 'loan';
// What you owe is stored as a negative balance, whichever way it's typed.
const balanceOf = (text, kind) => { const cents = needAmount(text); return owes(kind) ? 0 - Math.abs(cents) : cents; };
function worth() {
  const have = S.accounts.reduce((n, a) => n + Math.max(0, a.balance), 0), owe = S.accounts.reduce((n, a) => n + Math.max(0, -a.balance), 0);
  return `<div class="tiles" style="border:0;padding:0">${[['You have', have], ['You owe', owe], ['Net worth', have - owe]].map(([t, c]) => `<div>${t}<b>${money(c)}</b></div>`).join('')}</div>`;
}

let txRows = [], txRequest = 0;
async function loadTransactions() {
  const mine = ++txRequest;
  const r = await api('GET', `/transactions?${new URLSearchParams({ month, ...filters })}`);
  if (mine !== txRequest || !$('#tx')) return;
  txRows = r.rows;
  $('#tx').innerHTML = r.rows.length ? `<div class="scroll"><table><thead><tr><th>Date</th><th>Description</th><th>Category</th><th>Account</th><th class="num">Amount</th><th></th></tr></thead><tbody>${r.rows.map((t) => `<tr><td style="white-space:nowrap">${day(t.date)}</td><td>${esc(t.merchant)}${t.pending ? ' <span class="tag">Pending</span>' : ''}</td><td>${t.kind === 'expense' ? esc(t.category) : t.kind === 'income' ? `Income: ${esc(t.source)}` : '<span class="muted">Transfer</span>'}</td><td class="muted">${esc(t.account)}</td><td class="num ${t.kind === 'income' ? 'pos' : ''}">${t.cents > 0 ? '+' : ''}${money(t.cents)}</td><td class="num"><button class="link" data-do="edit-tx" data-id="${t.id}" aria-label="Edit ${esc(t.merchant)}, ${day(t.date)}">Edit</button></td></tr>`).join('')}</tbody></table></div>${r.total > r.rows.length ? `<p class="muted">Showing the latest ${r.rows.length} of ${r.total}. Search to narrow it down.</p>` : ''}` : empty('No transactions match.');
}

const done = async (message) => { await refresh(); if (message) toast(message); };
const confirmForm = (title, text, submit, fn) => form({ title, body: `<p>${text}</p>`, submit, onSubmit: fn });

function importFile() {
  let csv = '', mapping = null;
  const accountOptions = [...manualAccounts().map((a) => [a.id, a.name]), ['', 'A new account']];
  form({
    title: 'Import a file', submit: 'Import', body: `<label>CSV file<span class="hint">Download it from your bank's or card's website, usually under "Download" or "Export" near your transactions.</span><input type="file" accept=".csv,.txt,text/csv" name="file"></label>
      ${select('Put it in', 'account_id', accountOptions, accountOptions[0][0])}
      <div class="two" id="new">${field('New account name', 'name', 'placeholder="Everyday checking"')}${select('Type', 'kind', CARD_OR_BANK)}</div>
      ${amount("Today's balance", 'balance', '', 'Optional, but envelopes need it to know what you have. For a credit card, enter what you owe.')}<div id="map" class="stack"></div>`,
    onOpen(f) {
      const toggle = () => { $('#new', f).hidden = Boolean(f.account_id.value); $('#new', f).style.display = f.account_id.value ? 'none' : ''; };
      f.account_id.onchange = toggle; toggle();
      f.file.onchange = async () => {
        $('.error', f).textContent = ''; mapping = null; $('#map', f).innerHTML = '';
        if (!f.file.files[0]) return;
        try {
          csv = await f.file.files[0].text();
          const p = await api('POST', '/import/preview', { csv }); mapping = p.mapping;
          const opts = [[-1, 'None'], ...p.headers.map((h, i) => [i, h || `Column ${i + 1}`])];
          $('#map', f).innerHTML = `<h3>${plural(p.count, 'row')} found. Check the columns:</h3><div class="two">${['date', 'description', 'amount', 'debit', 'credit', 'category'].map((k) => select({ date: 'Date', description: 'Description', amount: 'Amount', debit: 'Money out', credit: 'Money in', category: 'Category' }[k], `m_${k}`, opts, p.mapping[k])).join('')}</div>
            <label class="check"><input type="checkbox" name="flip" ${p.mapping.flip ? 'checked' : ''}>This file shows spending as positive numbers</label><label class="check"><input type="checkbox" name="dayFirst" ${p.mapping.dayFirst ? 'checked' : ''}>Dates start with the day (31/12/2026)</label>
            <div class="scroll" style="margin:0;padding:0"><table class="small"><thead><tr>${p.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${p.rows.slice(0, 3).map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
        } catch (e) { $('.error', f).textContent = e.message; }
      };
    },
    async onSubmit(v) {
      if (!mapping) throw new Error('Choose a CSV file first.');
      const m = { flip: Boolean(v.flip), dayFirst: Boolean(v.dayFirst) };
      for (const k of ['date', 'description', 'amount', 'debit', 'credit', 'category']) m[k] = Number(v[`m_${k}`]);
      const r = await api('POST', '/import', { csv, mapping: m, account_id: v.account_id || null, new_account: { name: v.name, kind: v.kind }, ...(v.balance.trim() ? { balance_cents: balanceOf(v.balance, v.account_id ? S.accounts.find((a) => a.id === Number(v.account_id)).kind : v.kind) } : {}) });
      await done(`Added ${plural(r.added, 'transaction')}.${r.updated ? ` ${r.updated} were already here.` : ''}${r.skipped ? ` ${r.skipped} rows had no usable date or amount.` : ''}`);
    },
  });
}

const loadPlaid = () => window.Plaid ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js'; s.onload = ok; s.onerror = () => no(new Error("Couldn't load Plaid. Check your internet connection.")); document.head.append(s); });

const easyBox = (on) => `<label class="check"><input type="checkbox" name="easy" ${on ? 'checked' : ''}><span>Easy to use <span class="muted small">(large print, strong contrast, plain steps, printable)</span></span></label>`;
const product = (d) => S.investing.products.find((p) => p.id === Number(d.id));
const actions = {
  month: (d) => { month = shiftMonth(month, Number(d.n)); return refresh(); },
  'see-category': async (d) => { filters = { q: '', category: d.id, kind: '' }; if (view() === 'spending') { await render(); $('#tx').scrollIntoView({ block: 'center' }); } else location.hash = 'spending'; },
  import: importFile,
  async 'edit-tx'(d) {
    const t = txRows.find((x) => x.id === Number(d.id)) ?? (await api('GET', `/transactions?month=${month}`)).rows.find((x) => x.id === Number(d.id));
    const products = S.investing.products.filter((p) => p.status !== 'idea' && p.status !== 'building');
    const NEW = 'new';
    form({
      title: t.merchant, body: `<p class="muted">${day(t.date)} · ${esc(t.account)} · ${money(t.cents)}<br>${esc(t.description)}</p>${select('Type', 'kind', KINDS, t.kind)}
        <div data-for="expense" class="stack">${select('Category', 'category_id', [...cats(), [NEW, 'New category…']], t.category_id)}<div id="newcat" hidden>${field('New category name', 'newcat')}</div></div>
        <div data-for="income" class="stack">${select('Income source', 'source_id', [['', 'Work it out from the name'], ...S.income.map((s) => [s.id, s.name])], t.source_id ?? '')}${products.length ? select('Sale of', 'product_id', [['', 'Not a product sale'], ...products.map((p) => [p.id, p.title])], t.product_id ?? '') : ''}</div>
        <label class="check"><input type="checkbox" name="remember">Do this for every payment like this one</label>`,
      extra: t.manual && !t.product_id ? '<button type="button" class="danger" id="del">Delete</button>' : '',
      onOpen(f, dlg) {
        const sync = () => { f.querySelectorAll('[data-for]').forEach((el) => { el.style.display = el.dataset.for === f.kind.value ? '' : 'none'; }); $('#newcat', f).hidden = f.category_id.value !== NEW; };
        f.kind.onchange = f.category_id.onchange = sync; sync();
        if ($('#del', f)) $('#del', f).onclick = async () => { try { await api('DELETE', `/transactions/${t.id}`); dlg.close(); await done('Transaction deleted.'); } catch (e) { $('.error', f).textContent = e.message; } };
      },
      async onSubmit(v) {
        let category_id = Number(v.category_id);
        if (v.kind === 'expense' && v.category_id === NEW) category_id = (await api('POST', '/categories', { name: v.newcat })).id;
        await api('PATCH', `/transactions/${t.id}`, { kind: v.kind, remember: Boolean(v.remember), ...(v.kind === 'expense' ? { category_id } : {}),
          ...(v.kind === 'income' ? { ...(v.source_id ? { source_id: Number(v.source_id) } : {}), ...(v.product_id !== undefined ? { product_id: Number(v.product_id) || null } : {}) } : {}) });
        await done('Saved.');
      },
    });
  },
  'add-tx': () => form({
    title: 'Add a transaction', body: `<div class="two">${select('This is', 'dir', [['-1', 'Money out'], ['1', 'Money in']])}${amount('Amount')}</div>${field('Description', 'description')}
      <div class="two">${field('Date', 'date', `type="date" value="${S.today}"`)}${select('Account', 'account_id', manualAccounts().map((a) => [a.id, a.name]))}</div>${select('Category', 'category_id', [['', 'Work it out from the description'], ...cats()])}`,
    async onSubmit(v) { await api('POST', '/transactions', { ...v, cents: Math.abs(needAmount(v.amount)) * Number(v.dir) }); await done('Transaction added.'); },
  }),
  source(d) {
    const s = S.income.find((x) => x.id === Number(d.id));
    form({ title: 'Edit income source', body: `${field('Name', 'name', `value="${esc(s.name)}"`)}${select('Combine with', 'merge_into', [['', "Don't combine"], ...S.income.filter((x) => x !== s).map((x) => [x.id, x.name])], '', 'Use this when one employer shows up under two names.')}`,
      async onSubmit(v) { await api('PATCH', `/income/${s.id}`, v); await done('Saved.'); } });
  },
  envelope(d) {
    const e = S.envelopes.find((x) => x.id === Number(d.id)), names = new Map(S.envelopes.map((x) => [x.id, x.name]));
    form({
      title: e ? 'Edit envelope' : 'New envelope', body: `${field('Name', 'name', `value="${esc(e?.name)}"`)}${amount('Plan to add each month', 'monthly', e ? (e.monthly / 100).toFixed(2) : '')}
        <fieldset><legend>Spending that comes out of it</legend><div class="checks">${S.categories.map((c) => `<label class="check"><input type="checkbox" name="cat" value="${c.id}" ${e && c.envelope_id === e.id ? 'checked' : ''}><span>${esc(c.name)}${c.envelope_id && c.envelope_id !== e?.id ? ` <span class="muted small">(now in ${esc(names.get(c.envelope_id))})</span>` : ''}</span></label>`).join('')}</div></fieldset>`,
      extra: e ? '<button type="button" class="danger" id="del">Delete</button>' : '',
      onOpen(f, dlg) { if (e) $('#del', f).onclick = async () => { try { await api('DELETE', `/envelopes/${e.id}`); dlg.close(); await done(`${e.name} deleted. Its money is ready to assign again.`); } catch (err) { $('.error', f).textContent = err.message; } }; },
      async onSubmit(v, data) { await api(e ? 'PATCH' : 'POST', `/envelopes${e ? `/${e.id}` : ''}`, { name: v.name, monthly_cents: v.monthly.trim() ? needAmount(v.monthly) : 0, category_ids: data.getAll('cat').map(Number) }); await done(e ? 'Saved.' : 'Envelope created.'); },
    });
  },
  move(d) {
    const places = [['', `Ready to assign (${money(S.plan.ready)})`], ...S.envelopes.map((e) => [e.id, `${e.name} (${money(e.balance)})`])];
    const to = S.envelopes.find((e) => e.id === Number(d.to));
    form({ title: 'Move money', body: `${select('From', 'from', places)}${select('To', 'to', places, d.to ?? S.envelopes[0].id)}${amount('Amount', 'amount', to?.balance < 0 ? (-to.balance / 100).toFixed(2) : '')}`, submit: 'Move',
      async onSubmit(v) { await api('POST', '/envelopes/move', { from: Number(v.from) || null, to: Number(v.to) || null, cents: needAmount(v.amount) }); await done('Money moved.'); } });
  },
  async fill() { const r = await api('POST', '/envelopes/fill'); await done(r.short ? `Added ${money(r.moved)}. Still ${money(r.short)} short of your plan.` : `Added ${money(r.moved)}. Every envelope is full.`); },

  fund: () => form({ title: 'Add money to investing', submit: 'Add money', body: `<p>This sets money aside in your budget. It stays in your bank until something is bought.</p>${amount('Amount', 'amount', '', `${money(S.plan.ready)} is ready to assign.`)}`,
    async onSubmit(v) { await api('POST', '/invest/fund', { cents: needAmount(v.amount) }); await done('Added to your investing fund.'); } }),
  unfund: () => form({ title: 'Take money out of investing', submit: 'Take out', body: amount('Amount', 'amount', '', `${money(S.investing.available)} is free.`),
    async onSubmit(v) { await api('POST', '/invest/fund', { cents: needAmount(v.amount), out: true }); await done('Moved back to ready to assign.'); } }),
  cost: () => form({ title: 'Record a cost', body: `<p>For anything you paid yourself, such as a design tool or a listing fee. AI costs are recorded for you.</p>${field('What was it for?', 'label')}${amount('Amount')}${select('Product', 'product_id', [['', 'Not for one product'], ...S.investing.products.map((p) => [p.id, p.title])])}`,
    async onSubmit(v) { await api('POST', '/invest/costs', { label: v.label, cents: needAmount(v.amount), product_id: v.product_id }); await done('Cost recorded.'); } }),
  'own-idea': () => form({ title: 'Add my own idea', submit: 'Add idea', body: `${field('Name', 'title')}${select('Type', 'type', Object.entries(S.investing.types))}<label>What should it be?<span class="hint">The more specific you are, the closer the first version will be.</span><textarea name="brief"></textarea></label>${field('Who is it for?', 'audience', `value="${esc(S.investing.focus)}"`)}${easyBox(S.investing.easy)}`,
    async onSubmit(v) { await api('POST', '/products', v); await done('Idea added.'); } }),
  ideas(d) {
    const parent = d.id ? product(d) : null, sold = S.investing.learn.loops.length;
    form({ title: parent ? `Follow up ${parent.title}` : 'Suggest ideas', submit: 'Suggest ideas', body: `${parent ? '<p>You get four ideas for the same buyers, each solving their next problem.</p>' : `<label>Who do you want to sell to?<span class="hint">Name a group with a specific need, such as quilters, RV travelers or people downsizing a home. Leave it empty for a mix.</span><input name="focus" value="${esc(S.investing.focus)}"></label>`}${easyBox(parent ? parent.easy : S.investing.easy)}
        ${sold ? '<label class="check"><input type="checkbox" name="learn" checked><span>Learn from my results <span class="muted small">(sends each product\'s title, buyers, price, number of sales, whether it paid for itself and your lessons)</span></span></label>' : ''}
        <label>About you<span class="hint">Skills, hobbies, jobs you've had, or topics to avoid. Everything on this form is sent to Anthropic. Your budget and the money you've made are not.</span><textarea name="about">${esc(S.investing.interests)}</textarea></label><p class="muted">This takes about a minute and is paid for from your investing fund, usually well under $0.25.</p>`,
      async onSubmit(v) { const r = await api('POST', '/invest/ideas', { ...v, parent: parent?.id }); await done(`${plural(r.count, 'new idea')} added.`); } });
  },
  lesson: (d) => form({ title: 'What did you learn?', body: `<label>Your lesson from ${esc(product(d).title)}<span class="hint">Why you think it sold or didn't. Leave out people's names. It's sent to AI only when you ask for ideas that learn from your results.</span><textarea name="lesson">${esc(product(d).lesson)}</textarea></label>`,
    async onSubmit(v) { await api('POST', `/products/${d.id}/lesson`, v); await done('Lesson saved.'); } }),
  review(d) {
    const r = S.investing.reviews.find((x) => x.id === Number(d.id));
    form({
      title: r ? 'Edit review' : 'Add a review', body: `<label>What they said<span class="hint">Use their exact words. Keep the critical ones too, since they show what to fix.</span><textarea name="quote">${esc(r?.quote)}</textarea></label>
        <div class="two">${field('Who said it?', 'author', `value="${esc(r?.author)}"`)}${field('Where did you get it?', 'source', `placeholder="Email, Payhip, Etsy…" value="${esc(r?.source)}"`)}</div>
        ${select('Product', 'product_id', [['', 'Not about one product'], ...S.investing.products.filter((p) => p.status !== 'idea').map((p) => [p.id, p.title])], r?.product_id ?? '')}
        <div class="two">${field('Date', 'date', `type="date" max="${S.today}" value="${r?.date ?? S.today}"`)}${select('Rating', 'rating', [['', 'None given'], ...[5, 4, 3, 2, 1].map((n) => [n, `${n} out of 5`])], r?.rating ?? '')}</div>
        ${field('Link', 'url', `type="url" placeholder="https://" value="${esc(r?.url)}"`, 'Optional. Handy if it was posted publicly.')}
        ${select('Can you quote them?', 'permission', Object.entries(S.investing.permissions), r?.permission ?? 'no')}${field('Name to show', 'shown_as', `value="${esc(r?.shown_as)}"`, 'Optional. How they agreed to be named, such as "Dana R., quilter".')}
        <label class="check"><input type="checkbox" name="story" ${r?.story ? 'checked' : ''}>This is a success story: they describe a result they got</label>`,
      extra: r ? '<button type="button" class="danger" id="del">Delete</button>' : '',
      onOpen(f, dlg) { if (r) $('#del', f).onclick = async () => { try { await api('DELETE', `/reviews/${r.id}`); dlg.close(); await done('Review deleted.'); } catch (e) { $('.error', f).textContent = e.message; } }; },
      async onSubmit(v) { await api(r ? 'PATCH' : 'POST', `/reviews${r ? `/${r.id}` : ''}`, v); await done(r ? 'Saved.' : 'Review added.'); },
    });
  },
  'copy-quotes'() {
    const ok = S.investing.reviews.filter((r) => r.permission === 'yes');
    return copy(ok.map((r) => `"${r.quote}"\n${reviewName(r)}${r.product ? `, about ${r.product}` : ''}`).join('\n\n'), `${plural(ok.length, 'approved quote')} copied.`);
  },
  'ask-review': () => copy(`Hi, thanks for buying from me. How has it worked for you? A sentence or two is plenty: what you used it for, what changed, and anything you'd improve.\n\nMay I quote your reply on my sales page? If so, tell me how you'd like to be named, such as first name and last initial. It's fine to say no.`, 'Message copied. Paste it into an email to a buyer.'),
  market: (d) => form({ title: 'Check the market?', submit: 'Check the market', body: `<p>This looks for demand for <b>${esc(product(d).title)}</b> on the web and ${esc(S.investing.sources.filter((x) => x.ready).map((x) => x.name).join(', '))}, then rates the evidence. It takes a few minutes.</p><p class="muted">${money(S.investing.researchHold)} of your investing fund is held while it runs, and you're charged what it really costs. Short searches go to those sites, and the idea and your notes go to Anthropic. Your budget is never sent.</p>`,
    async onSubmit() { await api('POST', `/products/${d.id}/market`); await done('Market check finished.'); } }),
  notes: (d) => form({ title: 'What did you find?', body: `<p>Look around for yourself: ${lookLinks(product(d))}.</p><label>Your notes<span class="hint">What people ask for, complain about or pay for, with links if you have them. The next market check weighs these too. Leave out people's names.</span><textarea name="notes" rows="7">${esc(product(d).own_notes)}</textarea></label>`,
    async onSubmit(v) { await api('POST', `/products/${d.id}/notes`, v); await done('Notes saved.'); } }),
  'plan-test'(d) {
    const p = product(d);
    form({ title: 'Set up a demand test', body: `${p.test_first ? `<p><b>Suggestion:</b> ${esc(p.test_first)}</p>` : ''}${select('What counts as a yes?', 'method', Object.entries(S.investing.methods), p.test_method ?? 'preorder', 'Paying is the strongest proof. Saying "I would buy it" is the weakest.')}
      <div class="two">${field('Yes answers needed', 'goal', `type="number" min="1" value="${p.test_goal ?? 3}"`)}${field('People to reach', 'people', `type="number" min="1" value="${p.test_people ?? 20}"`)}</div>
      <p class="muted">Choose people who would really use it, not friends being kind. If you take pre-orders, refund everyone if you don't make it.${p.test_yes !== null ? ' Saving clears the last result.' : ''}</p>`,
      async onSubmit(v) { await api('POST', `/products/${d.id}/test`, { method: v.method, goal: Number(v.goal), people: Number(v.people) }); await done('Test set up. Record the result when you have it.'); } });
  },
  'test-result': (d) => form({ title: 'Record the result', body: `<div class="two">${field('How many said yes?', 'yes', 'type="number" min="0"')}${field('How many did you reach?', 'asked', `type="number" min="1" value="${product(d).test_people}"`)}</div>`,
    async onSubmit(v) { if (!v.yes.trim()) throw new Error('Enter how many said yes. Zero is fine.'); await api('POST', `/products/${d.id}/test/result`, { yes: Number(v.yes), asked: Number(v.asked) }); await refresh(); toast(product(d).test === 'passed' ? 'It passed. Time to make it.' : 'It missed the goal. Better to learn that now.'); } }),
  effort(d) {
    const p = product(d);
    form({ title: 'Break-even numbers', body: `${amount('Price', 'price', ((p.price_cents ?? 0) / 100).toFixed(2))}${field('Your hours', 'hours', `inputmode="decimal" value="${p.hours ?? ''}"`, 'Reviewing, recording, listing and promoting. Guess if you have not started.')}${amount('What an hour of your time is worth', 'hourly', (S.investing.hourly / 100).toFixed(2), 'Used for every product. Enter 0 to leave your time out.')}`,
      async onSubmit(v) { await api('POST', `/products/${d.id}/effort`, { hours: Number(v.hours || 0), hourly_cents: needAmount(v.hourly || '0'), price_cents: needAmount(v.price || '0') }); await done('Saved.'); } });
  },
  build: (d) => product(d).test !== 'passed' && product(d).status === 'idea' ? form({ title: 'Make this without a passed test?', submit: 'Make it anyway', body: `<p class="notice">${product(d).test === 'missed' ? 'This idea missed its demand goal.' : "This idea hasn't passed a demand test yet."} You could spend time on something nobody buys.</p><p>Making it costs up to about $1 from your investing fund.</p>${easyBox(product(d).easy)}<label class="check"><input type="checkbox" name="sure">I want to make it anyway</label>`,
    async onSubmit(v) { if (!v.sure) throw new Error('Tick the box to go ahead, or cancel and set up a test.'); await api('POST', `/products/${d.id}/build`, { skip_test: true, easy: Boolean(v.easy) }); await done('Started. This usually takes a few minutes.'); } }) : form({ title: 'Make this product?', submit: 'Make it', body: `<p>AI will write <b>${esc(product(d).title)}</b>. The cost comes from your investing fund: up to about $1, and never more than what's in the fund. Nothing goes on sale until you approve it.</p>${easyBox(product(d).easy)}`, onSubmit: async (v) => { await api('POST', `/products/${d.id}/build`, { easy: Boolean(v.easy) }); await done('Started. This usually takes a few minutes.'); } }),
  revise: (d) => form({ title: 'Ask for changes', submit: 'Make changes', body: `<label>What should change?<textarea name="changes"></textarea></label>${easyBox(product(d).easy)}<p class="muted">This makes a new version that replaces the current one, and costs about the same as the first.</p>`,
    async onSubmit(v) { const easy = Boolean(v.easy), toggled = easy !== Boolean(product(d).easy); if (!v.changes.trim() && !toggled) throw new Error('Say what should change.'); await api('POST', `/products/${d.id}/build`, { easy, changes: v.changes.trim() || (easy ? 'Make it easier to use, following the ease-of-use instructions.' : 'Use a standard layout and style instead of the easy-to-use one.') }); await done('Started. This usually takes a few minutes.'); } }),
  approve: (d) => form({ title: 'Approve for sale?', submit: 'Approve', body: `<p>You're the seller, so check it the way a buyer would:</p><fieldset class="stack">${['I opened every file and it works', 'The facts and instructions are right', "Nothing copies someone else's work or brand"].map((t) => `<label class="check"><input type="checkbox" name="ok">${t}</label>`).join('')}</fieldset><p class="muted">Some marketplaces, including Etsy, ask you to say when AI helped make an item.</p>`,
    async onSubmit(v, data) { if (data.getAll('ok').length < 3) throw new Error('Tick all three before approving.'); await api('PATCH', `/products/${d.id}`, { approve: true }); await done('Approved. Its upload dates are in the schedule.'); } }),
  list(d) {
    const p = product(d);
    form({ title: p.type === 'youtube' ? 'Where is the video?' : 'Where is it for sale?', body: `<p>${p.type === 'youtube' ? 'Upload the finished video to your channel, then paste its link. If you sell the package itself, paste the store link instead.' : 'Upload the files to your store, using the text in the sales listing file. Then paste the link.'}</p>${field('Link', 'url', `type="url" placeholder="https://" value="${esc(p.url)}"`)}${amount('Price', 'price', ((p.price_cents ?? 0) / 100).toFixed(2))}`,
      async onSubmit(v) { await api('PATCH', `/products/${d.id}`, { url: v.url, price_cents: needAmount(v.price) }); await done('Saved.'); } });
  },
  sale: (d) => form({ title: 'Record a sale', body: `${S.paypal.lastSync ? '<p class="notice">PayPal is connected, so its payments arrive by themselves. To credit one to this product, edit it on the Spending page.</p>' : ''}${amount('Amount you received', 'amount', '', 'After any store and PayPal fees.')}${field('Date', 'date', `type="date" value="${S.today}"`)}`,
    async onSubmit(v) { await api('POST', `/products/${d.id}/sale`, { cents: needAmount(v.amount), date: v.date }); await done('Sale recorded.'); } }),
  'delete-product': (d) => confirmForm('Delete this?', `<b>${esc(product(d).title)}</b> and its files will be gone for good. Costs and sales stay in your records.`, 'Delete', async () => { await api('DELETE', `/products/${d.id}`); await done('Deleted.'); }),

  async platform(d, el) { await api('PATCH', `/platforms/${d.id}`, { ready: el.checked }); await refresh(); },
  async 'task-done'(d, el) { await api('PATCH', `/tasks/${d.id}`, { done: el.checked }); await refresh(); },
  'task-date'(d) {
    const t = S.investing.tasks.find((x) => x.id === Number(d.id));
    form({ title: 'Change date', body: `<p>${esc(t.task)}</p>${field('New date', 'due', `type="date" value="${t.due}"`)}`, async onSubmit(v) { await api('PATCH', `/tasks/${t.id}`, { due: v.due }); await done('Date changed.'); } });
  },

  'to-paypal': () => form({ title: 'Send extra money to PayPal', submit: 'Set it aside', body: `<p>The app sets this money aside and keeps track of it. You make the transfer yourself in PayPal, under Transfer money, because PayPal doesn't let apps pull money from your bank.</p>${amount('Amount', 'amount', '', `${money(S.plan.ready)} is ready to assign.`)}`,
    async onSubmit(v) { await api('POST', '/paypal/moves', { cents: needAmount(v.amount) }); await done('Set aside. Now make the transfer in PayPal.'); } }),
  async 'move-done'(d) { await api('POST', `/paypal/moves/${d.id}/done`); await done('Marked as sent.'); },
  async 'move-cancel'(d) { await api('DELETE', `/paypal/moves/${d.id}`); await done('Cancelled. The money is ready to assign again.'); },
  async 'sync-paypal'() { const r = await api('POST', '/paypal/sync'); await done(r.added ? `${plural(r.added, 'new PayPal transaction')}.` : 'PayPal is up to date.'); },
  async 'sync-banks'() { const r = await api('POST', '/plaid/sync'); await done(r.errors.length ? r.errors.join(' ') : r.added ? `${plural(r.added, 'new transaction')}.` : 'Your accounts are up to date.'); },
  async link(d) {
    const { token } = await api('POST', '/plaid/link-token', { item: d.item });
    await loadPlaid();
    window.Plaid.create({ token, onSuccess: async (public_token, meta) => {
      try { if (d.item) await api('POST', '/plaid/sync'); else await api('POST', '/plaid/exchange', { public_token, institution: meta.institution?.name }); await done('Bank connected. Older transactions can take a few minutes to arrive.'); } catch (e) { toast(e.message); }
    } }).open();
  },
  async 'in-budget'(d, el) { await api('PATCH', `/accounts/${d.id}`, { in_budget: el.checked }); await done(); },
  account(d) {
    const a = S.accounts.find((x) => x.id === Number(d.id));
    const shown = a ? ((owes(a.kind) ? -a.balance : a.balance) / 100).toFixed(2) : '';
    form({ title: a ? 'Edit account' : 'Add an account', body: `${field('Name', 'name', `value="${esc(a?.name)}"`)}${a ? '' : select('Type', 'kind', [...CARD_OR_BANK, ['loan', 'Loan or mortgage']])}${a?.connected ? '' : amount("Today's balance", 'balance', shown, 'For a credit card or loan, enter what you owe.')}`,
      async onSubmit(v) { const b = { name: v.name, kind: v.kind, ...(v.balance !== undefined && v.balance !== shown ? { balance_cents: v.balance.trim() ? balanceOf(v.balance, a?.kind ?? v.kind) : 0 } : {}) }; await api(a ? 'PATCH' : 'POST', `/accounts${a ? `/${a.id}` : ''}`, b); await done(a ? 'Saved.' : 'Account added.'); } });
  },
};

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-do]');
  if (!el) return;
  const button = el.tagName === 'BUTTON';
  if (button) el.disabled = true;
  try { await actions[el.dataset.do](el.dataset, el); } catch (err) { toast(err.message); } finally { if (button) el.disabled = false; }
});
let typing;
document.addEventListener('input', (e) => {
  const k = e.target.dataset?.filter; if (!k) return;
  filters[k] = e.target.value; clearTimeout(typing); typing = setTimeout(() => loadTransactions().catch((err) => toast(err.message)), 200);
});
addEventListener('hashchange', async () => { if (!VIEWS[location.hash.slice(1)]) return; await render().catch((e) => toast(e.message)); scrollTo(0, 0); $('#main').focus({ preventScroll: true }); });
tooltips();
refresh().catch((e) => { $('#main').innerHTML = `<p class="notice bad">${esc(e.message)}</p>`; });
