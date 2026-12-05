'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { run } from '@/lib/action';
import { logActivity } from '@/lib/audit';
import { createManualInvoice, invoiceFilename, invoiceForBooking } from '@/lib/invoice';
import { renderInvoicePdf } from '@/lib/invoice-pdf';
import { describeOutcome, sendInvoiceEmail } from '@/lib/booking-mail';
import { deliverBookingPaperwork } from '@/lib/booking-paid';
import { rateLimit } from '@/lib/rate-limit';

/** Invoice for an existing booking (by its id or its code, e.g. GHC-7K3P9). Returns the existing one if it already has one. */
export async function invoiceForBookingAction(ref: string) {
  return run(async () => {
    const user = await requireUser();
    const r = ref.trim();
    const b = await prisma.booking.findFirst({ where: { OR: [{ id: r }, { code: r.toUpperCase() }] }, select: { id: true, code: true, status: true } });
    if (!b) throw new Error(`No booking “${r}” found.`);
    if (b.status !== 'CONFIRMED') throw new Error(`Booking ${b.code} is ${b.status.toLowerCase()} — only confirmed bookings get an invoice.`);
    const before = await prisma.invoice.count({ where: { bookingId: b.id, status: { not: 'VOID' } } });
    const inv = await invoiceForBooking(b.id, user.name);
    if (!before) await logActivity(user, 'create', 'invoice', inv.id, `Created invoice ${inv.number} for booking ${b.code}`);
    revalidatePath('/admin/invoices');
    revalidatePath(`/admin/bookings/${b.id}`);
    return { id: inv.id, number: inv.number, existed: before > 0 };
  });
}

const manual = z.object({
  billTo: z.object({
    name: z.string().trim().min(2, 'Enter who the invoice is for').max(160),
    email: z.string().trim().email('Enter a valid email').max(200).or(z.literal('')),
    phone: z.string().trim().max(40),
    address: z.string().trim().max(400),
    gstin: z.string().trim().toUpperCase().max(15).regex(/^$|^[0-9A-Z]{15}$/, 'A GSTIN has 15 letters/numbers'),
  }),
  items: z
    .array(
      z.object({
        description: z.string().trim().min(1, 'Every line needs a description').max(200),
        sac: z.string().trim().max(10).optional(),
        qty: z.coerce.number().int().min(1).max(10_000),
        unit: z.coerce.number().min(0).max(10_000_000),
        rate: z.coerce.number().min(0).max(28),
      }),
    )
    .min(1, 'Add at least one line')
    .max(60),
  status: z.enum(['PAID', 'DUE']),
  paymentRef: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(1000).optional(),
  bookingCode: z.string().trim().max(20).optional(),
});

/** Admin → Invoices → New invoice: walk-in guests, café, extras… */
export async function createManualInvoiceAction(values: z.input<typeof manual>) {
  return run(async () => {
    const user = await requireUser();
    const d = manual.parse(values);
    let bookingId: string | null = null;
    if (d.bookingCode) {
      const b = await prisma.booking.findUnique({ where: { code: d.bookingCode.toUpperCase() }, select: { id: true } });
      if (!b) throw new Error(`No booking “${d.bookingCode}” found — leave the booking code empty for a stand-alone invoice.`);
      bookingId = b.id;
    }
    const inv = await createManualInvoice({ billTo: d.billTo, items: d.items, status: d.status, paymentRef: d.paymentRef, notes: d.notes, bookingId }, user.name);
    await logActivity(user, 'create', 'invoice', inv.id, `Created invoice ${inv.number} for ${d.billTo.name} — ₹${(inv.total / 100).toLocaleString('en-IN')}`);
    revalidatePath('/admin/invoices');
    return { id: inv.id, number: inv.number };
  });
}

/** Email an invoice PDF to the guest (and a copy to you). */
export async function emailInvoiceAction(id: string, to: string, copyOwner: boolean) {
  return run(async () => {
    const user = await requireUser();
    if (!rateLimit(`inv-mail:${user.id}`, 20, 10 * 60_000).ok) throw new Error('Too many emails — please wait a few minutes.');
    const email = z.string().trim().email('Enter a valid email address').parse(to);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id }, include: { booking: { include: { room: { include: { stay: true } } } } } });
    if (inv.status === 'VOID') throw new Error('This invoice was cancelled — it can’t be sent.');
    const pdf = await renderInvoicePdf(inv);
    const res = await sendInvoiceEmail(inv, pdf, invoiceFilename(inv), email, copyOwner);
    const summary = `Invoice ${inv.number}: ${describeOutcome('to', res.guest)}${res.owner ? ` · ${describeOutcome('copy', res.owner)}` : ''}`;
    await logActivity(user, 'email', 'invoice', inv.id, summary);
    if (inv.bookingId) await logActivity(user, 'email', 'booking', inv.bookingId, summary);
    if (res.guest.status === 'sent') await prisma.invoice.update({ where: { id }, data: { emailedTo: email, emailedAt: new Date() } });
    revalidatePath('/admin/invoices');
    if (res.guest.status !== 'sent') throw new Error(res.guest.reason ? `Not sent: ${res.guest.reason}` : 'Not sent');
    return { message: `Sent to ${email}${res.owner?.status === 'sent' ? ' (copy to you)' : ''}` };
  });
}

/** Booking page → “Resend emails”: guest confirmation + your alert, with the invoice attached. */
export async function resendBookingEmailsAction(bookingId: string) {
  return run(async () => {
    const user = await requireUser();
    if (!rateLimit(`resend:${user.id}`, 10, 10 * 60_000).ok) throw new Error('Too many resends — please wait a few minutes.');
    const b = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true, code: true } });
    if (b.status !== 'CONFIRMED') throw new Error(`Booking ${b.code} is ${b.status.toLowerCase()} — emails are only sent for confirmed bookings.`);
    const res = await deliverBookingPaperwork(bookingId, { resend: true, user });
    revalidatePath(`/admin/bookings/${bookingId}`);
    revalidatePath('/admin/invoices');
    return { ok: res.guest.status === 'sent' && res.owner.status === 'sent', summary: res.summary };
  });
}

/** Cancel an invoice (Super Admin). Its number is never reused; a booking can then get a fresh invoice. */
export async function voidInvoiceAction(id: string, reason: string) {
  return run(async () => {
    const user = await requireUser('SUPER_ADMIN');
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id } });
    if (inv.status === 'VOID') return;
    const note = `Cancelled by ${user.name} on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}${reason.trim() ? ` — ${reason.trim()}` : ''}`;
    await prisma.invoice.update({ where: { id }, data: { status: 'VOID', notes: [inv.notes, note].filter(Boolean).join('\n') } });
    await logActivity(user, 'update', 'invoice', id, `Cancelled invoice ${inv.number}`, { changes: [{ path: 'status', from: inv.status, to: 'VOID' }], note: reason || undefined });
    revalidatePath('/admin/invoices');
    if (inv.bookingId) revalidatePath(`/admin/bookings/${inv.bookingId}`);
  });
}
