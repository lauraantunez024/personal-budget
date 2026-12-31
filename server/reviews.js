import { UserError, today } from './util.js';

export const PERMISSION = { no: 'Not asked yet', asked: 'Asked, waiting', yes: 'Agreed to be quoted' };
const text = (v, max) => String(v ?? '').trim().slice(0, max);

export const reviews = (db) => db.all(`SELECT r.*, p.title AS product FROM reviews r LEFT JOIN products p ON p.id=r.product_id ORDER BY r.date DESC, r.id DESC`);

export function saveReview(db, id, b) {
  const quote = text(b.quote, 5000), author = text(b.author, 100), source = text(b.source, 100);
  if (!quote) throw new UserError('Paste what they said.');
  if (!author || !source) throw new UserError('Say who it came from and where you received it, so you can always show it is real.');
  if (!PERMISSION[b.permission]) throw new UserError('Choose whether they agreed to be quoted.');
  const rating = b.rating ? Number(b.rating) : null;
  if (rating !== null && ![1, 2, 3, 4, 5].includes(rating)) throw new UserError('Choose a rating from 1 to 5.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date ?? '') || Number.isNaN(Date.parse(b.date)) || b.date > today()) throw new UserError('Enter the date they said it.');
  let url = null;
  if (text(b.url, 1000)) {
    try { url = new URL(text(b.url, 1000)); } catch { /* handled below */ }
    if (!url || !/^https?:$/.test(url.protocol)) throw new UserError('Paste the full link, starting with https://');
    url = url.href;
  }
  const product = Number(b.product_id) || null;
  if (product && !db.get('SELECT 1 FROM products WHERE id=?', product)) throw new UserError('That product no longer exists.', 404);
  const values = [product, quote, author, text(b.shown_as, 100), source, url, rating, b.date, b.permission, b.story ? 1 : 0];
  if (id === null) return db.insert('INSERT INTO reviews (product_id,quote,author,shown_as,source,url,rating,date,permission,story) VALUES (?,?,?,?,?,?,?,?,?,?)', ...values);
  if (!db.run('UPDATE reviews SET product_id=?, quote=?, author=?, shown_as=?, source=?, url=?, rating=?, date=?, permission=?, story=? WHERE id=?', ...values, id).changes) throw new UserError('That review no longer exists.', 404);
}
