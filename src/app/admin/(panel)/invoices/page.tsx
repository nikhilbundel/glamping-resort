import Link from 'next/link';
import type { Prisma } from '@prisma/client';
import { Plus } from 'lucide-react';
import { prisma } from '@/lib/db';
import { requirePageUser } from '@/lib/auth';
import { getSettings } from '@/lib/data';
import { fmtPaise, type Party } from '@/lib/invoice-calc';
import { Badge, Card, Empty, PageHeader } from '@/components/admin/ui';
import { InvoiceFromBooking, InvoiceRowActions } from '@/components/admin/forms/InvoiceTools';
import { cn } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const VIEWS = { all: 'All', booking: 'Bookings', manual: 'Manual', due: 'Payment due', void: 'Cancelled' } as const;
type View = keyof typeof VIEWS;
const TONE = { PAID: 'green', DUE: 'amber', VOID: 'red' } as const;

export default async function InvoicesPage({ searchParams }: { searchParams: { view?: string; q?: string } }) {
  const user = await requirePageUser();
  const view: View = (searchParams.view as View) in VIEWS ? (searchParams.view as View) : 'all';
  const q = searchParams.q?.trim();
  const where: Prisma.InvoiceWhereInput = {
    ...(view === 'booking' ? { kind: 'booking' } : {}),
    ...(view === 'manual' ? { kind: 'manual' } : {}),
    ...(view === 'due' ? { status: 'DUE' } : {}),
    ...(view === 'void' ? { status: 'VOID' } : {}),
    ...(q ? { OR: [{ number: { contains: q } }, { booking: { code: { contains: q.toUpperCase() } } }, { emailedTo: { contains: q.toLowerCase() } }] } : {}),
  };
  const [rows, s, fyTotal] = await Promise.all([
    prisma.invoice.findMany({ where, include: { booking: { select: { id: true, code: true } } }, orderBy: [{ issuedAt: 'desc' }, { seq: 'desc' }], take: 300 }),
    getSettings(),
    prisma.invoice.groupBy({ by: ['fy'], where: { status: { not: 'VOID' } }, _sum: { total: true, cgst: true, sgst: true }, _count: true, orderBy: { fy: 'desc' }, take: 1 }),
  ]);
  const fy = fyTotal[0];
  return (
    <>
      <PageHeader
        title="Invoices"
        description="Every booking paid on the website gets a PDF invoice automatically (attached to the guest’s email, with a copy to you). Create invoices for other bookings or walk-in guests here."
        actions={<Link href="/admin/invoices/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-medium text-white hover:bg-emerald-800" data-testid="new-invoice"><Plus className="h-4 w-4" /> New invoice</Link>}
      />
      {!s.invoice?.gstin && (
        <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <b>No GSTIN yet.</b> Invoices are issued as plain invoices (“inclusive of all taxes”) without the CGST/SGST split.{' '}
          {user.role === 'SUPER_ADMIN' ? <>Add your business details and GSTIN in <Link href="/admin/settings?tab=invoice" className="underline">Site Settings → Invoice</Link>.</> : 'A Super Admin can add them in Site Settings → Invoice.'}
        </div>
      )}
      <div className="mb-6 grid gap-4 lg:grid-cols-[1fr_1.4fr]">
        <Card>
          <p className="text-sm text-zinc-500">{fy ? `Financial year ${fy.fy}` : 'This financial year'}</p>
          <p className="mt-1 text-2xl font-semibold">₹{fmtPaise(fy?._sum.total || 0)}</p>
          <p className="mt-1 text-xs text-zinc-500">{fy?._count || 0} invoice{fy?._count === 1 ? '' : 's'} · GST ₹{fmtPaise((fy?._sum.cgst || 0) + (fy?._sum.sgst || 0))}</p>
        </Card>
        <InvoiceFromBooking />
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Link key={v} href={`/admin/invoices?view=${v}`} className={cn('rounded-full border px-3 py-1.5 text-sm', v === view ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800')}>{VIEWS[v]}</Link>
        ))}
        <form className="ml-auto"><input type="hidden" name="view" value={view} /><input name="q" defaultValue={q} placeholder="Search number or booking code" className="h-9 w-64 rounded-lg border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900" /></form>
      </div>
      <Card className="overflow-hidden p-0">
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm" data-testid="invoices-table">
              <thead className="bg-zinc-50 text-left text-xs uppercase tracking-wider text-zinc-500 dark:bg-zinc-900">
                <tr><th className="px-4 py-3">Number</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Billed to</th><th className="px-4 py-3">Booking</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3">Status</th><th className="px-4 py-3" /></tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {rows.map((r) => {
                  const bill = r.billTo as Party;
                  return (
                    <tr key={r.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                      <td className="px-4 py-3 font-mono"><a href={`/api/admin/invoices/${r.id}`} target="_blank" rel="noreferrer" className="text-emerald-700 underline">{r.number}</a>{r.kind === 'manual' && <span className="ml-1.5 rounded bg-zinc-100 px-1 text-[10px] uppercase text-zinc-500 dark:bg-zinc-800">manual</span>}</td>
                      <td className="px-4 py-3">{r.issuedAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'Asia/Kolkata' })}</td>
                      <td className="px-4 py-3">{bill.name}<span className="block text-xs text-zinc-500">{bill.email || bill.phone}</span></td>
                      <td className="px-4 py-3">{r.booking ? <Link href={`/admin/bookings/${r.booking.id}`} className="font-mono text-emerald-700 underline">{r.booking.code}</Link> : '—'}</td>
                      <td className="px-4 py-3 text-right">₹{fmtPaise(r.total)}{r.gst && <span className="block text-xs text-zinc-500">GST ₹{fmtPaise(r.cgst + r.sgst)}</span>}</td>
                      <td className="px-4 py-3"><Badge tone={TONE[r.status as keyof typeof TONE] || 'zinc'}>{r.status === 'DUE' ? 'payment due' : r.status.toLowerCase()}</Badge>{r.emailedAt && <span className="block text-xs text-zinc-500">emailed</span>}</td>
                      <td className="px-4 py-3"><InvoiceRowActions id={r.id} number={r.number} email={bill.email || ''} status={r.status} canVoid={user.role === 'SUPER_ADMIN'} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-6"><Empty>No invoices here yet.</Empty></div>
        )}
      </Card>
    </>
  );
}
