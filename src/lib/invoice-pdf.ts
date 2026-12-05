import 'server-only';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import type { Invoice } from '@prisma/client';
import { localPathFromUrl } from './media';
import { fmtPaise, rupeesInWords, type InvoiceLine, type InvoiceWithBooking, type Party, type Seller } from './invoice';

/**
 * Draws an invoice as an A4 PDF with pdfkit (pure Node — no headless browser needed on the VPS).
 * PDFs aren't stored: they're drawn again from the saved invoice whenever they're downloaded or emailed,
 * and the saved invoice never changes, so the PDF is always the same.
 */

const FONT_DIR = path.join(process.cwd(), 'node_modules', 'dejavu-fonts-ttf', 'ttf');
const REGULAR = path.join(FONT_DIR, 'DejaVuSans.ttf');
const BOLD = path.join(FONT_DIR, 'DejaVuSans-Bold.ttf');

async function logoPng(url?: string | null): Promise<Buffer | null> {
  if (!url) return null;
  try {
    let input: Buffer | null = null;
    const local = localPathFromUrl(url);
    const pub = path.resolve(process.cwd(), 'public');
    const inPublic = url.startsWith('/') ? path.resolve(pub, `.${decodeURIComponent(url.split('?')[0])}`) : null;
    if (local) input = await fs.promises.readFile(local);
    else if (inPublic && inPublic.startsWith(pub + path.sep) && fs.existsSync(inPublic)) input = await fs.promises.readFile(inPublic);
    else if (/^https:\/\//.test(url)) {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (r.ok) input = Buffer.from(await r.arrayBuffer());
    }
    if (!input) return null;
    // any format (SVG, WebP, AVIF…) → a small PNG that pdfkit can embed
    return await sharp(input, { density: 200 }).resize({ height: 140, withoutEnlargement: true }).png().toBuffer();
  } catch (e) {
    console.warn('[invoice] logo skipped:', (e as Error).message);
    return null;
  }
}

const dateIN = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');
const dayUTC = (d: Date) => d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export async function renderInvoicePdf(inv: InvoiceWithBooking | Invoice): Promise<Buffer> {
  const seller = inv.seller as Seller;
  const bill = inv.billTo as Party;
  const lines = inv.lines as InvoiceLine[];
  const booking = 'booking' in inv ? inv.booking : null;
  const hasFont = fs.existsSync(REGULAR) && fs.existsSync(BOLD);
  const R = hasFont ? 'R' : 'Helvetica';
  const B = hasFont ? 'B' : 'Helvetica-Bold';
  const rs = hasFont ? '₹' : 'Rs. ';
  const logo = await logoPng(seller.logoUrl);

  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `Invoice ${inv.number}`, Author: seller.name } });
  if (hasFont) {
    doc.registerFont('R', REGULAR);
    doc.registerFont('B', BOLD);
  }
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const L = 40;
  const W = doc.page.width - 80;
  const right = L + W;
  const ink = '#1f2937';
  const muted = '#6b7280';
  const line = '#e5e7eb';
  const accent = '#1E3127';

  // ── header ──
  let y = 40;
  if (logo) {
    try {
      doc.image(logo, L, y, { fit: [170, 56] });
    } catch {
      /* unreadable logo — leave it out */
    }
  } else {
    doc.font(B).fontSize(16).fillColor(accent).text(seller.name, L, y + 14, { width: 280 });
  }
  const title = inv.gst ? 'TAX INVOICE' : 'INVOICE';
  doc.font(B).fontSize(18).fillColor(accent).text(title, L, y, { width: W, align: 'right' });
  doc.font(R).fontSize(9).fillColor(ink);
  doc.text(`Invoice no.  ${inv.number}`, L, y + 26, { width: W, align: 'right' });
  doc.text(`Date  ${dateIN(inv.issuedAt)}`, L, y + 39, { width: W, align: 'right' });
  if (inv.status === 'PAID' || inv.status === 'VOID') {
    const label = inv.status;
    const color = inv.status === 'PAID' ? '#15803d' : '#b91c1c';
    doc.font(B).fontSize(10);
    const w = doc.widthOfString(label) + 16;
    doc.roundedRect(right - w, y + 54, w, 18, 4).lineWidth(1.2).strokeColor(color).stroke();
    doc.fillColor(color).text(label, right - w, y + 58, { width: w, align: 'center' });
  }
  y = 118;
  doc.moveTo(L, y).lineTo(right, y).lineWidth(0.8).strokeColor(line).stroke();

  // ── from / bill to ──
  y += 12;
  const colW = (W - 20) / 2;
  const block = (x: number, heading: string, rows: (string | undefined | false)[], boldFirst = true) => {
    doc.font(B).fontSize(8).fillColor(muted).text(heading.toUpperCase(), x, y, { width: colW, characterSpacing: 0.5 });
    let yy = y + 13;
    rows.filter(Boolean).forEach((r, i) => {
      doc.font(i === 0 && boldFirst ? B : R).fontSize(i === 0 ? 10.5 : 9).fillColor(ink);
      doc.text(String(r), x, yy, { width: colW });
      yy = doc.y + 1.5;
    });
    return yy;
  };
  const fromEnd = block(L, 'From', [
    seller.name,
    seller.address,
    seller.gstin ? `GSTIN: ${seller.gstin}` : undefined,
    seller.stateName ? `State: ${seller.stateName}${seller.stateCode ? ` (code ${seller.stateCode})` : ''}` : undefined,
    [seller.phone, seller.email].filter(Boolean).join(' · ') || undefined,
  ]);
  const toEnd = block(L + colW + 20, 'Billed to', [bill.name, bill.address, bill.gstin ? `GSTIN: ${bill.gstin}` : undefined, bill.phone, bill.email]);
  y = Math.max(fromEnd, toEnd) + 10;

  // ── booking details ──
  if (booking) {
    const g = `${booking.adults} adult${booking.adults > 1 ? 's' : ''}${booking.children ? `, ${booking.children} child${booking.children > 1 ? 'ren' : ''}` : ''}`;
    const items: [string, string][] = [
      ['Booking code', booking.code],
      ['Stay', `${booking.room.stay.name} — ${booking.room.name}`],
      ['Check-in', dayUTC(booking.checkIn)],
      ['Check-out', dayUTC(booking.checkOut)],
      ['Nights', String(booking.nights)],
      ['Guests', g],
    ];
    const boxH = 66;
    doc.roundedRect(L, y, W, boxH, 6).fillColor('#f6f7f4').fill();
    const cw = (W - 24) / 3;
    items.forEach(([k, v], i) => {
      const cx = L + 12 + (i % 3) * cw;
      const cy = y + 9 + Math.floor(i / 3) * 28;
      doc.font(R).fontSize(7).fillColor(muted).text(k.toUpperCase(), cx, cy, { width: cw - 10, characterSpacing: 0.4, lineBreak: false });
      doc.font(B).fontSize(8.5).fillColor(ink).text(v, cx, cy + 10, { width: cw - 10, height: 11, ellipsis: true });
    });
    y += boxH + 14;
  }

  // ── items table ──
  const cols = inv.gst
    ? [
        { k: '#', w: 18, a: 'left' },
        { k: 'Description', w: 0, a: 'left' },
        { k: 'SAC', w: 42, a: 'left' },
        { k: 'GST', w: 30, a: 'right' },
        { k: 'Taxable', w: 62, a: 'right' },
        { k: 'CGST', w: 52, a: 'right' },
        { k: 'SGST', w: 52, a: 'right' },
        { k: 'Amount', w: 66, a: 'right' },
      ]
    : [
        { k: '#', w: 18, a: 'left' },
        { k: 'Description', w: 0, a: 'left' },
        { k: 'Qty', w: 36, a: 'right' },
        { k: 'Rate', w: 76, a: 'right' },
        { k: 'Amount', w: 80, a: 'right' },
      ];
  const fixed = cols.reduce((a, c) => a + c.w, 0);
  cols[1].w = W - fixed - 8 * (cols.length - 1);
  const xs: number[] = [];
  cols.reduce((x, c) => (xs.push(x), x + c.w + 8), L);

  const header = () => {
    doc.rect(L, y, W, 20).fillColor(accent).fill();
    doc.font(B).fontSize(8).fillColor('#ffffff');
    cols.forEach((c, i) => doc.text(c.k, xs[i], y + 6, { width: c.w, align: c.a as 'left' | 'right' }));
    y += 24;
  };
  header();
  const bottom = doc.page.height - 60;
  lines.forEach((l, i) => {
    const cells = inv.gst
      ? [String(i + 1), l.description + (l.qty > 1 ? `  (${l.qty} × ${rs}${fmtPaise(l.unit)})` : ''), l.sac || '', `${l.rate}%`, fmtPaise(l.taxable), fmtPaise(l.cgst), fmtPaise(l.sgst), fmtPaise(l.amount)]
      : [String(i + 1), l.description, String(l.qty), fmtPaise(l.unit), fmtPaise(l.amount)];
    doc.font(R).fontSize(8.5);
    const h = Math.max(12, doc.heightOfString(cells[1], { width: cols[1].w })) + 6;
    if (y + h > bottom) {
      doc.addPage();
      y = 40;
      header();
    }
    doc.fillColor(ink);
    cells.forEach((t, ci) => doc.font(ci === cols.length - 1 ? B : R).fontSize(8.5).text(t, xs[ci], y, { width: cols[ci].w, align: cols[ci].a as 'left' | 'right' }));
    y += h;
    doc.moveTo(L, y - 3).lineTo(right, y - 3).lineWidth(0.5).strokeColor(line).stroke();
  });

  // ── totals ──
  if (y + 150 > bottom) {
    doc.addPage();
    y = 40;
  }
  y += 6;
  const tW = 230;
  const tx = right - tW;
  const row = (k: string, v: string, strong = false) => {
    doc.font(strong ? B : R).fontSize(strong ? 11 : 9).fillColor(strong ? accent : ink);
    doc.text(k, tx, y, { width: tW - 100 });
    doc.text(v, tx + tW - 100, y, { width: 100, align: 'right' });
    y += strong ? 18 : 14;
  };
  if (inv.gst) {
    row('Taxable value', `${rs}${fmtPaise(inv.taxable)}`);
    row('CGST', `${rs}${fmtPaise(inv.cgst)}`);
    row('SGST', `${rs}${fmtPaise(inv.sgst)}`);
    doc.moveTo(tx, y).lineTo(right, y).lineWidth(0.8).strokeColor(line).stroke();
    y += 5;
    row('Total (incl. GST)', `${rs}${fmtPaise(inv.total)}`, true);
  } else {
    row('Total (inclusive of all taxes)', `${rs}${fmtPaise(inv.total)}`, true);
  }
  doc.font(R).fontSize(8).fillColor(muted).text(rupeesInWords(inv.total), L, y + 2, { width: W, align: 'right' });
  y = doc.y + 14;

  // ── payment ──
  const pay =
    inv.status === 'PAID'
      ? `Paid${inv.paidAt ? ` on ${dateIN(inv.paidAt)}` : ''}${inv.paymentRef ? ` · ${inv.paymentRef.startsWith('pay_') ? 'Razorpay payment ' : 'Ref. '}${inv.paymentRef}` : ''}`
      : inv.status === 'VOID'
        ? 'This invoice has been cancelled.'
        : 'Payment due.';
  doc.font(B).fontSize(9).fillColor(inv.status === 'PAID' ? '#15803d' : ink).text(pay, L, y, { width: W });
  y = doc.y + 6;
  if (inv.notes) {
    doc.font(R).fontSize(8.5).fillColor(ink).text(inv.notes, L, y, { width: W });
    y = doc.y + 6;
  }
  if (inv.gst) {
    doc.font(R).fontSize(7.5).fillColor(muted).text(booking ? 'Prices include GST. Accommodation is taxed in the state where the property is located (CGST + SGST).' : 'Prices include GST.', L, y, { width: W });
  }

  // ── footer on every page ──
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // the footer sits in the margin — don't let it start a new page
    const fy = doc.page.height - 50;
    doc.moveTo(L, fy - 6).lineTo(right, fy - 6).lineWidth(0.5).strokeColor(line).stroke();
    doc.font(R).fontSize(7.5).fillColor(muted);
    doc.text([seller.footerNote, seller.siteUrl?.replace(/^https?:\/\//, '')].filter(Boolean).join('   ·   '), L, fy, { width: W - 60, lineBreak: false, ellipsis: true });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, right - 60, fy, { width: 60, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
