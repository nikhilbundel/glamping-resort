import 'server-only';
import crypto from 'node:crypto';
import type { Booking, Invoice, Room, Stay } from '@prisma/client';
import { sendMail, escapeHtml, mailConfigured, type MailAttachment } from './mail';
import { bookingSettings, formatDay, formatINR } from './booking';
import { getSettings } from './data';

/** Token that lets a guest open their own confirmation page (so booking details can't be guessed from the code alone). */
export function bookingToken(code: string) {
  return crypto.createHmac('sha256', process.env.NEXTAUTH_SECRET || 'booking').update(code).digest('hex').slice(0, 16);
}
export const confirmationPath = (code: string) => `/book/confirmed/${code}?t=${bookingToken(code)}`;
/** Guest's own invoice download (same protection as the confirmation page). */
export const guestInvoicePath = (code: string) => `/api/invoices/${code}?t=${bookingToken(code)}`;

type Full = Booking & { room: Room & { stay: Stay } };

/** What happened to one email: sent, skipped (with why) or failed (with the mail server's reason). */
export type MailOutcome = { to: string; status: 'sent' | 'skipped' | 'failed'; reason?: string };
export type BookingMailResult = { guest: MailOutcome; owner: MailOutcome };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

async function attempt(to: string, send: () => Promise<boolean>): Promise<MailOutcome> {
  if (!to) return { to: '', status: 'skipped', reason: 'no address' };
  if (!mailConfigured()) return { to, status: 'skipped', reason: 'email not set up on the server (SMTP_HOST is empty in .env)' };
  try {
    await send();
    return { to, status: 'sent' };
  } catch (e) {
    return { to, status: 'failed', reason: errText(e) };
  }
}

export const describeOutcome = (who: string, o: MailOutcome) =>
  o.status === 'sent' ? `${who} (${o.to}) ✓ sent` : o.status === 'skipped' ? `${who} — not sent: ${o.reason}` : `${who} (${o.to}) ✗ FAILED: ${o.reason}`;

/** Where new-booking alerts go: Settings → Booking → "Email new bookings to", else the reservations / contact email. */
export async function ownerAddress() {
  const [s, bs] = await Promise.all([getSettings(), bookingSettings()]);
  return bs.notifyEmail || s.contact?.reservationsEmail || s.contact?.email || '';
}

/**
 * The guest's confirmation + your new-booking alert. The PDF invoice (if given) is attached to both.
 * Never throws: every problem is returned (and logged) so it can't undo or fail the booking.
 */
export async function sendBookingEmails(b: Full, invoice?: { invoice: Invoice; pdf: Buffer; filename: string } | null): Promise<BookingMailResult> {
  const [s, bs] = await Promise.all([getSettings(), bookingSettings()]);
  const site = s.general.siteName || 'Glamo Home Cheog';
  const base = process.env.NEXT_PUBLIC_SITE_URL || '';
  const rows: [string, string][] = [
    ['Booking code', b.code],
    ['Stay', `${b.room.stay.name} — ${b.room.name}`],
    ['Check-in', `${formatDay(b.checkIn)} (from ${bs.checkInTime})`],
    ['Check-out', `${formatDay(b.checkOut)} (by ${bs.checkOutTime})`],
    ['Nights', String(b.nights)],
    ['Guests', `${b.adults} adult${b.adults > 1 ? 's' : ''}${b.children ? `, ${b.children} child${b.children > 1 ? 'ren' : ''}` : ''}`],
    ['Amount paid', `${formatINR(b.amount)}${bs.taxNote ? ' (inclusive of all taxes)' : ''}`],
    ...(invoice ? ([['Invoice', invoice.invoice.number]] as [string, string][]) : []),
  ];
  const table = `<table cellpadding="6" style="border-collapse:collapse;font-family:sans-serif;font-size:14px">${rows.map(([k, v]) => `<tr><td style="color:#666">${k}</td><td><b>${escapeHtml(v)}</b></td></tr>`).join('')}</table>`;
  const contact = [s.contact?.phones?.[0], s.contact?.email].filter(Boolean).join(' · ');
  const attachments: MailAttachment[] | undefined = invoice ? [{ filename: invoice.filename, content: invoice.pdf, contentType: 'application/pdf' }] : undefined;
  const notifyTo = await ownerAddress();
  const guestTo = b.email.includes('@') ? b.email : '';

  const [guest, owner] = await Promise.all([
    attempt(guestTo, () =>
      sendMail({
        to: guestTo,
        subject: `Booking confirmed — ${b.code} · ${site}`,
        html: `<div style="font-family:sans-serif;font-size:15px;line-height:1.6"><p>Dear ${escapeHtml(b.name.split(' ')[0])},</p><p>Thank you — your stay at <b>${escapeHtml(site)}</b> is confirmed.</p>${table}${invoice ? '<p>Your invoice is attached as a PDF.</p>' : ''}<p style="font-size:13px;color:#555">${escapeHtml(bs.policy)}</p><p><a href="${base}${confirmationPath(b.code)}">View your booking</a></p>${contact ? `<p>Questions? ${escapeHtml(contact)}</p>` : ''}</div>`,
        replyTo: s.contact?.email || undefined,
        attachments,
      }),
    ),
    attempt(notifyTo, () =>
      sendMail({
        to: notifyTo,
        subject: `New booking ${b.code} — ${b.room.name}, ${formatDay(b.checkIn)}`,
        html: `<div style="font-family:sans-serif">${table}<p>Guest: ${escapeHtml(b.name)} · ${escapeHtml(b.email)} · ${escapeHtml(b.phone)}</p>${b.notes ? `<p>Notes: ${escapeHtml(b.notes)}</p>` : ''}${b.razorpayPaymentId ? `<p style="color:#666;font-size:13px">Razorpay payment ${escapeHtml(b.razorpayPaymentId)} · order ${escapeHtml(b.razorpayOrderId)}</p>` : ''}${b.adminNote ? `<p style="color:#b45309">${escapeHtml(b.adminNote)}</p>` : ''}<p><a href="${base}/admin/bookings/${b.id}">Open in admin</a></p></div>`,
        replyTo: guestTo || undefined,
        attachments,
      }),
    ),
  ]);
  // Problems go to the server log (`pm2 logs glamohome`) as well as the booking's email history.
  for (const [who, o] of [['guest confirmation', guest], ['new-booking alert', owner]] as const) {
    if (o.status === 'failed') console.error(`[mail] FAILED to send the ${who} for booking ${b.code} to ${o.to}: ${o.reason}`);
    else if (o.status === 'skipped') console.warn(`[mail] ${who} for booking ${b.code} not sent: ${o.reason}${who === 'new-booking alert' && o.reason === 'no address' ? ' — set Admin → Site Settings → Booking → “Email new bookings to”' : ''}`);
  }
  if (guest.status === 'sent' && owner.status === 'sent') console.info(`[mail] booking ${b.code}: confirmation sent to guest and to ${notifyTo}`);
  return { guest, owner };
}

/** Email an invoice PDF (Admin → Invoices → Email). `copyOwner` also sends it to the booking-alert address. */
export async function sendInvoiceEmail(inv: Invoice, pdf: Buffer, filename: string, to: string, copyOwner: boolean): Promise<{ guest: MailOutcome; owner: MailOutcome | null }> {
  const s = await getSettings();
  const site = s.general.siteName || 'Glamo Home Cheog';
  const name = ((inv.billTo as { name?: string }).name || '').split(' ')[0];
  const amount = `₹${(inv.total / 100).toLocaleString('en-IN', { minimumFractionDigits: inv.total % 100 ? 2 : 0 })}`;
  const html = `<div style="font-family:sans-serif;font-size:15px;line-height:1.6"><p>${name ? `Dear ${escapeHtml(name)},` : 'Hello,'}</p><p>Please find attached invoice <b>${escapeHtml(inv.number)}</b> from ${escapeHtml(site)} for ${amount}.</p><p>Thank you for staying with us.</p></div>`;
  const attachments = [{ filename, content: pdf, contentType: 'application/pdf' }];
  const guest = await attempt(to, () => sendMail({ to, subject: `Invoice ${inv.number} · ${site}`, html, replyTo: s.contact?.email || undefined, attachments }));
  let owner: MailOutcome | null = null;
  if (copyOwner) {
    const o = await ownerAddress();
    if (o && o.toLowerCase() !== to.toLowerCase()) owner = await attempt(o, () => sendMail({ to: o, subject: `Copy: invoice ${inv.number} sent to ${to}`, html, attachments }));
  }
  if (guest.status === 'failed') console.error(`[mail] FAILED to send invoice ${inv.number} to ${to}: ${guest.reason}`);
  return { guest, owner };
}

/** Admin → Settings → “Send test email”. Sends one message to the booking-alert address and reports what happened. */
export async function sendTestEmail() {
  const s = await getSettings();
  const siteName = s.general.siteName || 'Glamo Home Cheog';
  const to = await ownerAddress();
  if (!to) return { ok: false, message: 'There is no address to send to. Fill in Booking → “Email new bookings to” and save first.' };
  try {
    const sent = await sendMail({
      to,
      subject: `Test email from ${siteName}`,
      html: `<div style="font-family:sans-serif;font-size:15px;line-height:1.6"><p>This is a test from your website’s admin panel.</p><p>If you can read this, booking confirmations and new-booking alerts will reach <b>${escapeHtml(to)}</b>.</p><p style="color:#666;font-size:13px">Sent ${escapeHtml(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }))} IST</p></div>`,
    });
    if (!sent) return { ok: false, message: 'Email isn’t set up: SMTP_HOST is missing from the server’s .env file. Add the SMTP lines and restart the site.' };
    return { ok: true, message: `Test email sent to ${to}. Check the inbox (and the spam folder).` };
  } catch (e) {
    console.error('[mail] test email failed:', errText(e));
    return { ok: false, message: `The mail server refused it: ${errText(e)}` };
  }
}
