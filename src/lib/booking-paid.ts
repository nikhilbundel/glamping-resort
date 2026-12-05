import 'server-only';
import { prisma } from './db';
import type { Invoice } from '@prisma/client';
import { logActivity } from './audit';
import type { SessionUser } from './auth';
import { invoiceForBooking, invoiceFilename } from './invoice';
import { renderInvoicePdf } from './invoice-pdf';
import { describeOutcome, sendBookingEmails, type BookingMailResult } from './booking-mail';

export type PaperworkResult = BookingMailResult & { invoiceNumber?: string; invoiceError?: string; summary: string };

/**
 * After a booking is paid (or when an admin presses "Resend emails"):
 * makes sure it has an invoice, then emails the guest's confirmation and your alert with the PDF attached,
 * and records exactly what happened in the booking's email history (Activity log).
 * Never throws — a problem here must never undo or fail a booking.
 */
export async function deliverBookingPaperwork(bookingId: string, opts: { resend?: boolean; user?: SessionUser | null } = {}): Promise<PaperworkResult> {
  let invoice: Invoice | null = null;
  let attach: { invoice: Invoice; pdf: Buffer; filename: string } | null = null;
  let invoiceError = '';
  try {
    invoice = await invoiceForBooking(bookingId, opts.user?.name);
    const full = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { booking: { include: { room: { include: { stay: true } } } } } });
    attach = { invoice, pdf: await renderInvoicePdf(full), filename: invoiceFilename(invoice) };
  } catch (e) {
    invoiceError = (e as Error).message.slice(0, 200);
    console.error(`[invoice] could not create the invoice for booking ${bookingId}:`, e);
  }
  const b = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { room: { include: { stay: true } } } });
  const res = await sendBookingEmails(b, attach);
  if (invoice && res.guest.status === 'sent') await prisma.invoice.update({ where: { id: invoice.id }, data: { emailedTo: res.guest.to, emailedAt: new Date() } }).catch(() => {});
  const summary = `Emails for ${b.code}${opts.resend ? ' (resent)' : ''}: ${describeOutcome('guest', res.guest)} · ${describeOutcome('owner alert', res.owner)}${invoice ? ` · invoice ${invoice.number} attached` : invoiceError ? ` · no invoice: ${invoiceError}` : ''}`;
  await logActivity(opts.user ?? null, 'email', 'booking', bookingId, summary.slice(0, 900));
  return { ...res, invoiceNumber: invoice?.number, invoiceError: invoiceError || undefined, summary };
}
