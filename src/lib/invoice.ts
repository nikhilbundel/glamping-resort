import 'server-only';
import { Prisma, type Booking, type Invoice, type Room, type Stay } from '@prisma/client';
import { prisma } from './db';
import { getSettings, type Settings } from './data';
import { makeLine, toPaise, totals, roomRateFor, financialYear, dayLabel } from './invoice-calc';
export * from './invoice-calc';
import type { InvoiceLine, Party, Seller } from './invoice-calc';

/**
 * Invoices. Every price on the site INCLUDES GST, so the invoice works backwards:
 *   CGST = SGST = amount × (rate/2) / (100 + rate),  taxable = amount − CGST − SGST
 * (accommodation is always taxed where the property is, so it's CGST + SGST — never IGST).
 * All amounts here are integers in paise to avoid rounding drift.
 */

export type InvoiceWithBooking = Invoice & { booking: (Booking & { room: Room & { stay: Stay } }) | null };

// ── seller (copied onto each invoice at issue time) ──
export function sellerFrom(s: Settings): Seller {
  const inv = s.invoice;
  return {
    name: inv.legalName?.trim() || s.general.siteName,
    address: inv.address?.trim() || s.contact.address || '',
    gstin: inv.gstin?.trim().toUpperCase() || '',
    stateName: inv.stateName || '',
    stateCode: inv.stateCode || '',
    phone: inv.phone?.trim() || s.contact.phones?.[0] || '',
    email: inv.email?.trim() || s.contact.reservationsEmail || s.contact.email || '',
    logoUrl: inv.showLogo === false ? null : s.general.logoDark?.url || s.general.logoLight?.url || null,
    footerNote: inv.footerNote || '',
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL || '',
  };
}
/** GST split only when a GSTIN is entered — without one you can't issue a tax invoice. */
export const gstOn = (seller: Seller) => !!seller.gstin;

type Breakdown = { nights?: { date: string; price: number }[]; extraPerNight?: number; extraAdults?: number; extraChildren?: number; total?: number };

/** Lines for a booking: one per night (room price + extra-guest charge for that night), from the saved price breakdown. */
export function bookingLines(b: Booking & { room: Room & { stay: Stay } }, s: Settings, gst: boolean): InvoiceLine[] {
  const inv = s.invoice;
  const sac = inv.roomSac || '996311';
  const br = (b.breakdown || {}) as Breakdown;
  const nights = br.nights || [];
  const extra = Number(br.extraPerNight) || 0;
  const room = `${b.room.stay.name} — ${b.room.name}`;
  const sum = nights.reduce((a, n) => a + n.price + extra, 0);
  if (nights.length && sum === b.amount) {
    return nights.map((n) => {
      const incl = n.price + extra;
      const desc = `Accommodation — night of ${dayLabel(n.date)}${extra ? ` (room ₹${n.price.toLocaleString('en-IN')} + extra guests ₹${extra.toLocaleString('en-IN')})` : ''}`;
      return makeLine(desc, toPaise(incl), 1, roomRateFor(incl, inv), sac, gst);
    });
  }
  // Manual bookings with a custom amount (or old bookings without a breakdown): one line, rate from the average night.
  const perNight = b.nights ? b.amount / b.nights : b.amount;
  return [makeLine(`${room} · ${b.nights} night${b.nights === 1 ? '' : 's'}, ${dayLabel(b.checkIn)} → ${dayLabel(b.checkOut)}`, toPaise(b.amount), 1, roomRateFor(perNight, inv), sac, gst)];
}

// ── numbering ──
/** Next number in the financial year, inside the caller's transaction (the counter row is locked until commit). */
async function nextNumber(tx: Prisma.TransactionClient, prefix: string, when: Date) {
  const fy = financialYear(when);
  const c = await tx.invoiceCounter.upsert({ where: { fy }, create: { fy, last: 1 }, update: { last: { increment: 1 } } });
  // never reuse a number, even if invoices were imported or the counter was reset
  const max = await tx.invoice.aggregate({ where: { fy }, _max: { seq: true } });
  let seq = c.last;
  if ((max._max.seq || 0) >= seq) {
    seq = (max._max.seq || 0) + 1;
    await tx.invoiceCounter.update({ where: { fy }, data: { last: seq } });
  }
  const clean = (prefix || 'INV').trim().replace(/[^A-Za-z0-9-]/g, '').slice(0, 12) || 'INV';
  return { fy, seq, number: `${clean}/${fy}/${String(seq).padStart(4, '0')}` };
}

/**
 * READ COMMITTED matters: after waiting for the row lock, each query must see what the other request just committed
 * (MySQL's default, REPEATABLE READ, can keep reading an older snapshot — and then two invoices get made).
 */
const TX = { timeout: 20_000, maxWait: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      // two invoices created at the very same moment can both try to create the year's first counter row
      if (i < 3 && (e as { code?: string }).code === 'P2002') continue;
      throw e;
    }
  }
}

/** The invoice for a paid booking — creates it the first time, then always returns the same one. */
export async function invoiceForBooking(bookingId: string, createdBy?: string): Promise<Invoice> {
  const s = await getSettings();
  return withRetry(() =>
    prisma.$transaction(async (tx) => {
      // lock the booking row so two calls can't both create an invoice
      const b = await tx.booking.update({ where: { id: bookingId }, data: { updatedAt: new Date() }, include: { room: { include: { stay: true } } } });
      const existing = await tx.invoice.findFirst({ where: { bookingId, status: { not: 'VOID' } }, orderBy: { createdAt: 'asc' } });
      if (existing) return existing;
      if (b.status !== 'CONFIRMED') throw new Error('Only confirmed bookings get an invoice.');
      const seller = sellerFrom(s);
      const gst = gstOn(seller);
      const lines = bookingLines(b, s, gst);
      const t = totals(lines);
      const issuedAt = new Date();
      const n = await nextNumber(tx, s.invoice.prefix, issuedAt);
      return tx.invoice.create({
        data: {
          ...n,
          kind: 'booking',
          bookingId: b.id,
          issuedAt,
          // website bookings are paid by Razorpay; admin-added ones are paid if the form's “paid” box was ticked
          status: b.paidAt || b.source === 'website' || /\(paid offline\)/.test(b.adminNote || '') ? 'PAID' : 'DUE',
          billTo: { name: b.name, email: b.email.includes('@') ? b.email : '', phone: b.phone === '-' ? '' : b.phone } as Prisma.InputJsonValue,
          seller: seller as Prisma.InputJsonValue,
          lines: lines as unknown as Prisma.InputJsonValue,
          ...t,
          gst,
          paymentRef: b.razorpayPaymentId || null,
          paidAt: b.paidAt,
          createdBy: createdBy || null,
        },
      });
    }, TX),
  );
}

export type ManualInvoiceInput = { billTo: Party; items: { description: string; qty: number; unit: number; rate: number; sac?: string }[]; status: 'PAID' | 'DUE'; paymentRef?: string; notes?: string; bookingId?: string | null };

/** A walk-in / café / extras invoice typed in the admin. `unit` is in rupees, incl. GST. */
export async function createManualInvoice(input: ManualInvoiceInput, createdBy?: string): Promise<Invoice> {
  const s = await getSettings();
  const seller = sellerFrom(s);
  const gst = gstOn(seller);
  const lines = input.items.map((i) => makeLine(i.description, toPaise(i.unit), i.qty, i.rate, i.sac, gst));
  const t = totals(lines);
  if (t.total <= 0) throw new Error('The invoice total must be more than ₹0.');
  return withRetry(() =>
    prisma.$transaction(async (tx) => {
      const issuedAt = new Date();
      const n = await nextNumber(tx, s.invoice.prefix, issuedAt);
      return tx.invoice.create({
        data: {
          ...n,
          kind: 'manual',
          bookingId: input.bookingId || null,
          issuedAt,
          status: input.status,
          billTo: input.billTo as Prisma.InputJsonValue,
          seller: seller as Prisma.InputJsonValue,
          lines: lines as unknown as Prisma.InputJsonValue,
          ...t,
          gst,
          paymentRef: input.paymentRef || null,
          paidAt: input.status === 'PAID' ? issuedAt : null,
          notes: input.notes || null,
          createdBy: createdBy || null,
        },
      });
    }, TX),
  );
}

export const invoiceFilename = (inv: Pick<Invoice, 'number'>) => `Invoice-${inv.number.replace(/\//g, '-')}.pdf`;
