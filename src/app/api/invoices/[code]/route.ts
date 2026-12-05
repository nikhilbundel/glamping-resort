import crypto from 'node:crypto';
import { prisma } from '@/lib/db';
import { bookingToken } from '@/lib/booking-mail';
import { invoiceFilename, invoiceForBooking } from '@/lib/invoice';
import { renderInvoicePdf } from '@/lib/invoice-pdf';
import { clientIp, rateLimit } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The guest's own invoice: /api/invoices/GHC-XXXXX?t=<token> — the same secret link as their confirmation page. */
export async function GET(req: Request, { params }: { params: { code: string } }) {
  if (!rateLimit(`inv:${clientIp(req.headers)}`, 30, 10 * 60_000).ok) return new Response('Too many requests', { status: 429 });
  const code = params.code.toUpperCase();
  const t = new URL(req.url).searchParams.get('t') || '';
  if (!/^GHC-[A-Z0-9]{5}$/.test(code) || !same(t, bookingToken(code))) return new Response('Not found', { status: 404 });
  const b = await prisma.booking.findUnique({ where: { code }, select: { id: true, status: true } });
  if (!b || b.status !== 'CONFIRMED') return new Response('Not found', { status: 404 });
  // older bookings (from before invoices existed) get theirs now
  const invoice = await invoiceForBooking(b.id);
  const full = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { booking: { include: { room: { include: { stay: true } } } } } });
  const pdf = await renderInvoicePdf(full);
  return new Response(new Uint8Array(pdf), {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${invoiceFilename(invoice)}"`, 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' },
  });
}
