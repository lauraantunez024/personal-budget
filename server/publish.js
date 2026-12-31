import { UserError, today, addDays } from './util.js';

// Where each type of product goes. "types" are the products that need the account.
export const PLATFORMS = [
  { id: 'paypal', name: 'PayPal Business', url: 'https://www.paypal.com/business', types: ['pdf', 'generator', 'youtube'], need: 'first',
    why: 'Receives the money from your sales. The Business type is free to open.' },
  { id: 'payhip', name: 'Payhip', url: 'https://payhip.com', types: ['pdf', 'generator', 'youtube'], need: 'first',
    why: 'Your store. It delivers the file to the buyer and pays each sale straight into PayPal. It takes a cut of each sale, plus PayPal\'s fee.' },
  { id: 'youtube', name: 'YouTube channel', url: 'https://www.youtube.com', types: ['youtube'], need: 'videos',
    why: 'Publishes the videos you record. Ads pay nothing until YouTube accepts the channel into its Partner Program, so use early videos to send people to your store.' },
  { id: 'etsy', name: 'Etsy shop', url: 'https://www.etsy.com/sell', types: ['pdf'], need: 'later',
    why: 'A second place for PDFs, where shoppers are already searching. It has its own fees and pays your bank instead of PayPal, so wait until something sells on Payhip.' },
];

const weekday = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
function freeDay(db, platform, day, from) { // one launch per week on each platform keeps the pace manageable
  let d = from;
  while (weekday(d) !== day) d = addDays(d, 1);
  while (db.get('SELECT 1 FROM publish_tasks WHERE platform=? AND launch=1 AND due=?', platform, d)) d = addDays(d, 7);
  return d;
}

/** Stores launch on Tuesdays and videos on Thursdays, each followed by a few small steps. */
export function schedule(db, product, from = today()) {
  if (db.get('SELECT 1 FROM publish_tasks WHERE product_id=?', product.id)) return;
  const add = (platform, task, due, launch = 0) => db.run('INSERT INTO publish_tasks (product_id,platform,task,due,launch) VALUES (?,?,?,?,?)', product.id, platform, task, due, launch);
  if (product.type === 'youtube') {
    const d = freeDay(db, 'youtube', 4, addDays(from, 9)); // leaves time to record
    add('youtube', 'Record and edit the video from the script', addDays(d, -3));
    add('youtube', 'Upload the video with its title, description and tags', d, 1);
    ['first', 'second', 'third'].forEach((n, i) => add('youtube', `Upload the ${n} short clip`, addDays(d, 2 * (i + 1))));
  } else {
    const d = freeDay(db, 'payhip', 2, addDays(from, 1));
    add('payhip', 'Upload the files and paste in the sales listing', d, 1);
    add('payhip', 'Share the link in one place your buyers already spend time', addDays(d, 2));
    add('payhip', 'Check views and sales. If few people looked, change the title. If many looked and none bought, change the price or preview.', addDays(d, 14));
  }
}

export const tasks = (db) => db.all(`SELECT t.*, p.title FROM publish_tasks t JOIN products p ON p.id=t.product_id
  WHERE t.done=0 OR t.due >= ? ORDER BY t.done, t.due, t.id`, addDays(today(), -14));

export function updateTask(db, id, { done, due }) {
  const t = db.get('SELECT * FROM publish_tasks WHERE id=?', id);
  if (!t) throw new UserError('That step no longer exists.', 404);
  if (due !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)))) throw new UserError('Choose a date.');
  db.run('UPDATE publish_tasks SET done=?, due=? WHERE id=?', done === undefined ? t.done : done ? 1 : 0, due ?? t.due, id);
}

export const platforms = (db) => PLATFORMS.map((p) => ({ ...p, ready: db.setting(`has_${p.id}`) === '1' }));
export function setPlatform(db, id, ready) {
  if (!PLATFORMS.some((p) => p.id === id)) throw new UserError('Unknown platform.', 404);
  db.setting(`has_${id}`, ready ? 1 : 0);
}
