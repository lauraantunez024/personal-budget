import PDFDocument from 'pdfkit';
import fs from 'node:fs';

// The PDF's built-in fonts cover Western European text. Swap common symbols, drop the rest.
const SWAPS = { '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '✓': '-', '✔': '-', '☐': '', '−': '-', '\u00A0': ' ', '\u202F': ' ', '\u2011': '-' };
const EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
export const clean = (s) => [...String(s ?? '')].map((c) => SWAPS[c] ?? (c === '\n' || (c >= ' ' && c <= '~') || (c >= '\u00A1' && c <= '\u00FF') || EXTRA.includes(c) ? c : '')).join('').trim();

const INK = '#1b2430', SOFT = '#5b6675', RULE = '#cfd6de', ACCENT = '#1f4fa3', WASH = '#eef3fb';

// Large print sets body text at 15pt instead of 11, with darker greys and bigger boxes to tick.
export function renderPdf(content, file, { easy = false } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margins: { top: 72, bottom: 78, left: 72, right: 72 }, bufferPages: true, info: { Title: clean(content.title) } });
    const out = fs.createWriteStream(file);
    out.on('finish', resolve).on('error', reject); doc.on('error', reject);
    doc.pipe(out);
    const left = 72, width = doc.page.width - 144, bottom = () => doc.page.height - 78;
    const room = (h) => { if (doc.y + h > bottom()) doc.addPage(); };
    const k = easy ? 1.36 : 1, soft = easy ? INK : SOFT, rule = easy ? SOFT : RULE;
    const font = (name, size, color = INK) => doc.font(name).fontSize(size < 12 ? size * k : size).fillColor(color);

    doc.rect(0, 0, doc.page.width, 14).fill(ACCENT);
    font('Helvetica-Bold', 34).text(clean(content.title), left, 230, { width, lineGap: 2 });
    font('Helvetica', 15, soft).moveDown(0.6).text(clean(content.subtitle), { width, lineGap: 3 });

    doc.addPage();
    for (const [n, section] of content.sections.entries()) {
      if (n) doc.moveDown(1.4);
      room(110);
      font('Helvetica-Bold', 19, ACCENT).text(clean(section.heading), left, doc.y, { width });
      doc.moveDown(0.5);
      for (const b of section.blocks) block(b);
    }

    function block(b) {
      doc.x = left;
      const text = clean(b.text), items = b.items.map(clean).filter(Boolean);
      if (b.type === 'callout') {
        font('Helvetica-Bold', 11.5);
        const h = doc.heightOfString(text, { width: width - 32, lineGap: 3 }) + 24;
        room(h);
        const y = doc.y;
        doc.rect(left, y, width, h).fill(WASH);
        doc.fillColor(INK).text(text, left + 16, y + 12, { width: width - 32, lineGap: 3 });
        doc.y = y + h;
      } else if (b.type === 'table') {
        if (text) lead(text);
        table(b.rows.map((r) => r.map(clean)));
      } else {
        if (text) b.type === 'paragraph' ? font('Helvetica', 11).text(text, { width, lineGap: 3.5 }) : lead(text);
        if (b.type === 'bullets' || b.type === 'checklist') for (const item of items) {
          font('Helvetica', 11);
          room(doc.heightOfString(item, { width: width - 24 * k, lineGap: 3 }) + 6);
          const y = doc.y;
          if (b.type === 'checklist') doc.lineWidth(1).roundedRect(left + 1, y, 10 * k, 10 * k, 2).stroke(soft);
          else doc.circle(left + 5, y + 5 * k, 2 * k).fill(ACCENT);
          doc.fillColor(INK).text(item, left + 24 * k, y, { width: width - 24 * k, lineGap: 3 });
          doc.y += 5 * k; doc.x = left;
        }
        if (b.type === 'writing_lines') for (let i = 0; i < 4; i++) {
          room(28 * k); doc.y += 26 * k;
          doc.lineWidth(0.7).moveTo(left, doc.y).lineTo(left + width, doc.y).stroke(rule);
        }
      }
      doc.x = left; doc.y += b.type === 'table' || b.type === 'callout' ? 16 : 10;
    }
    function lead(text) {
      font('Helvetica-Bold', 11.5); room(50);
      doc.text(text, left, doc.y, { width, lineGap: 3 }); doc.moveDown(0.4);
    }
    function table(rows) {
      const cols = Math.max(0, ...rows.map((r) => r.length));
      if (!cols) return;
      const w = width / cols;
      rows.forEach((r, i) => {
        font(i ? 'Helvetica' : 'Helvetica-Bold', 9.5);
        const h = Math.max(24, ...r.map((c) => doc.heightOfString(c || ' ', { width: w - 14 }) + 14));
        room(h);
        const y = doc.y;
        if (!i) doc.rect(left, y, width, h).fill(WASH);
        r.forEach((c, k) => doc.fillColor(INK).text(c, left + k * w + 7, y + 8, { width: w - 14 }));
        doc.lineWidth(0.7).moveTo(left, y + h).lineTo(left + width, y + h).stroke(rule);
        doc.y = y + h;
      });
    }

    const { count } = doc.bufferedPageRange();
    for (let i = 1; i < count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // otherwise writing in the footer starts a new page
      font('Helvetica', 9, soft).text(String(i), left, doc.page.height - 48, { width, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

const listing = (l) => `TITLE\n${l.title}\n\nSUGGESTED PRICE\n$${l.price_usd}\n\nDESCRIPTION\n${l.description}\n\nTAGS\n${l.tags.join(', ')}\n`;

// Writes a product's files and returns [{name, label}].
export async function writeProduct(type, content, dir, { easy = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const put = (name, text) => fs.writeFileSync(`${dir}/${name}`, text);
  const files = [];
  if (type === 'pdf') {
    await renderPdf(content, `${dir}/product.pdf`, { easy });
    files.push({ name: 'product.pdf', label: easy ? 'Large-print PDF' : 'PDF' });
  } else if (type === 'youtube') {
    put('video-package.md', [
      `# ${content.titles[0]}`, '## Other title options', ...content.titles.slice(1).map((t) => `- ${t}`),
      '## Thumbnail', `**Text on image:** ${content.thumbnail.text}`, content.thumbnail.picture,
      '## Script', ...content.script.flatMap((s) => [`### ${s.part}`, `**On screen:** ${s.on_screen}`, s.narration]),
      '## YouTube description', content.description, '## Tags', content.tags.join(', '),
      '## Short clips to cut', ...content.shorts.map((s) => `- ${s}`),
    ].join('\n\n') + '\n');
    put('narration.txt', content.script.map((s) => s.narration).join('\n\n') + '\n');
    files.push({ name: 'video-package.md', label: 'Video package' }, { name: 'narration.txt', label: 'Narration only' });
  } else {
    put('tool.html', content.html);
    put('instructions.txt', content.instructions + '\n');
    files.push({ name: 'tool.html', label: 'Tool' }, { name: 'instructions.txt', label: 'Buyer instructions' });
  }
  put('listing.txt', listing(content.listing));
  files.push({ name: 'listing.txt', label: 'Sales listing' });
  return files;
}
