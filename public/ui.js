export const $ = (s, el = document) => el.querySelector(s);
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const money = (c, whole = false) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', ...(whole ? { maximumFractionDigits: 0 } : {}) }).replace('-', '\u2212');
const local = (iso) => { const [y, m, d = 1] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
export const day = (iso) => local(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
export const monthName = (m, style = 'long') => local(m).toLocaleDateString('en-US', style === 'long' ? { month: 'long', year: 'numeric' } : { month: 'short' });
export const shiftMonth = (m, n) => { const d = local(m); d.setMonth(d.getMonth() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
export const cents = (s) => { const t = String(s ?? '').replace(/[$,\s]/g, '').replace('\u2212', '-'); return /^-?(\d+\.?\d{0,2}|\.\d{1,2})$/.test(t) ? Math.round(Number(t) * 100) : NaN; };

export async function api(method, url, body) {
  let res;
  try { res = await fetch(`/api${url}`, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }); }
  catch { throw new Error('The app has stopped running. Start it again, then reload this page.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

let timer;
export function toast(message) {
  $('#toast').innerHTML = `<p>${esc(message)}</p>`;
  clearTimeout(timer); timer = setTimeout(() => { $('#toast').innerHTML = ''; }, 5000);
}

// Opens a form. onSubmit gets the form's values; throwing keeps it open and shows the message.
export function form({ title, body, submit = 'Save', onSubmit, extra = '', onOpen }) {
  const d = $('#dialog');
  d.innerHTML = `<form novalidate><h2 id="dialog-title">${esc(title)}</h2>${body}<p class="error" role="alert"></p>
    <div class="row">${extra}<button type="button" data-close>Cancel</button><button class="primary">${esc(submit)}</button></div></form>`;
  const f = $('form', d);
  $('[data-close]', d).onclick = () => d.close();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const go = $('.primary', f); go.disabled = true; $('.error', f).textContent = '';
    try { const data = new FormData(f); await onSubmit(Object.fromEntries(data), data); d.close(); }
    catch (err) { $('.error', f).textContent = err.message; }
    finally { go.disabled = false; }
  };
  if (!d.open) d.showModal();
  onOpen?.(f, d);
  return d;
}
export const field = (label, name, attrs = '', hint = '') => `<label>${esc(label)}${hint ? `<span class="hint">${esc(hint)}</span>` : ''}<input name="${name}" ${attrs}></label>`;
export const amount = (label, name = 'amount', value = '', hint = '') => field(label, name, `inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(value)}"`, hint);
export const select = (label, name, options, chosen, hint = '') => `<label>${esc(label)}${hint ? `<span class="hint">${esc(hint)}</span>` : ''}<select name="${name}">${options.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(chosen) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
export const needAmount = (v) => { const c = cents(v); if (Number.isNaN(c)) throw new Error('Enter an amount, such as 25 or 25.50.'); return c; };

// Tooltips for anything with data-tip, by mouse or keyboard.
export function tooltips() {
  const tip = $('#tip');
  const show = (el, x, y) => {
    tip.textContent = el.dataset.tip; tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - w - 8))}px`; tip.style.top = `${y - h - 12 < 8 ? y + 18 : y - h - 12}px`;
  };
  const find = (e) => e.target.closest?.('[data-tip]');
  document.addEventListener('pointermove', (e) => { const el = find(e); el ? show(el, e.clientX, e.clientY) : (tip.hidden = true); });
  document.addEventListener('focusin', (e) => { const el = find(e); if (el?.matches(':focus-visible')) { const r = el.getBoundingClientRect(); show(el, r.left + r.width / 2, r.top); } else tip.hidden = true; });
  document.addEventListener('scroll', () => { tip.hidden = true; }, true);
}

// Income and spending side by side for each month.
export function trendChart(trend) {
  const W = 560, H = 230, L = 52, B = 28, T = 10, max = Math.max(...trend.flatMap((t) => [t.income, t.spent]), 10000);
  const raw = max / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw);
  const top = Math.ceil(max / step) * step, y = (v) => T + (H - T - B) * (1 - Math.max(0, v) / top), band = (W - L) / trend.length;
  const col = (x, v, color) => { const h = y(0) - y(v), r = Math.min(4, h); return h < 0.5 ? '' : `<path fill="${color}" d="M${x} ${y(0)}V${y(v) + r}q0 ${-r} ${r} ${-r}h${22 - 2 * r}q${r} 0 ${r} ${r}V${y(0)}z"/>`; };
  let grid = '';
  for (let v = 0; v <= top; v += step) grid += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--grid)"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${money(v, true)}</text>`;
  return `<div class="legend"><span><i class="dot" style="background:var(--s1)"></i>Money in</span><span><i class="dot" style="background:var(--s2)"></i>Spending</span></div>
  <svg class="chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="Money in and spending by month">${trend.map((t, i) => `<rect class="band" tabindex="0" role="img" x="${L + i * band}" y="${T}" width="${band}" height="${H - T}" rx="6"
    data-tip="${monthName(t.month)}\nMoney in: ${money(t.income)}\nSpending: ${money(t.spent)}\nLeft over: ${money(t.income - t.spent)}" aria-label="${monthName(t.month)}: money in ${money(t.income)}, spending ${money(t.spent)}"/>`).join('')}
    <g pointer-events="none">${grid}${trend.map((t, i) => { const c = L + (i + 0.5) * band; return col(c - 23, t.income, 'var(--s1)') + col(c + 1, t.spent, 'var(--s2)') + `<text x="${c}" y="${H - 8}" text-anchor="middle">${monthName(t.month, 'short')}</text>`; }).join('')}</g></svg>
  <details><summary>Show as a table</summary><table><thead><tr><th>Month</th><th class="num">Money in</th><th class="num">Spending</th><th class="num">Left over</th></tr></thead><tbody>${trend.map((t) => `<tr><td>${monthName(t.month)}</td><td class="num">${money(t.income)}</td><td class="num">${money(t.spent)}</td><td class="num">${money(t.income - t.spent)}</td></tr>`).join('')}</tbody></table></details>`;
}

export function bars(rows) {
  const max = Math.max(...rows.map((r) => r.cents), 1);
  return `<div class="bars">${rows.map((r) => `<${r.action ? 'button' : 'div'} class="bar" ${r.action ?? ''} data-tip="${esc(r.tip)}"><span>${esc(r.name)}</span><span><i class="fill" style="display:block;width:${Math.max(0, r.cents / max * 100)}%"></i></span><span class="num">${money(r.cents)}</span></${r.action ? 'button' : 'div'}>`).join('')}</div>`;
}
