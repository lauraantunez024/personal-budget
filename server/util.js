// An error whose message is safe and useful to show in the app.
export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const pad = (n) => String(n).padStart(2, '0');
export const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => isoDate(new Date());
export const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDate(new Date(y, m - 1, d + n, 12));
};
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
export const monthStart = (month) => `${month}-01`;
export const addMonths = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1, 12);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
export const usd = (cents) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

// "1,234.50", "$12", "(8.00)", "-3" -> cents. Returns null when it isn't money.
export function parseMoney(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  s = s.replace(/[$,\s]/g, '').replace(/\u2212/g, '-');
  if (/-$/.test(s)) { sign = -sign; s = s.slice(0, -1); }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  return sign * Math.round(Number(s) * 100);
}
export const toCents = (n) => Math.round(Number(n) * 100);
