import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { invoiceFilename } from '@/lib/invoice';
import { renderInvoicePdf } from '@/lib/invoice-pdf';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Admin download / preview of an invoice PDF (?download=1 saves it instead of opening it). */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    await requireUser();
  } catch {
    return new Response('Please sign in', { status: 401 });
  }
  const inv = await prisma.invoice.findUnique({ where: { id: params.id }, include: { booking: { include: { room: { include: { stay: true } } } } } });
  if (!inv) return new Response('Not found', { status: 404 });
  const pdf = await renderInvoicePdf(inv);
  const name = invoiceFilename(inv);
  const download = new URL(req.url).searchParams.get('download') === '1';
  return new Response(new Uint8Array(pdf), {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`, 'Cache-Control': 'private, no-store' },
  });
}
