import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requirePageUser } from '@/lib/auth';
import { getSettings } from '@/lib/data';
import { PageHeader } from '@/components/admin/ui';
import { ManualInvoiceForm } from '@/components/admin/forms/ManualInvoiceForm';

export const dynamic = 'force-dynamic';

export default async function NewInvoicePage() {
  await requirePageUser();
  const s = await getSettings();
  const rate = Number(s.invoice?.otherRate);
  return (
    <>
      <PageHeader
        back={<Link href="/admin/invoices" className="inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-800"><ArrowLeft className="h-4 w-4" /> Invoices</Link>}
        title="New invoice"
        description="For walk-in guests, the café, extras or anything not booked on the website. For a website booking, use “Invoice for a booking” on the Invoices page instead."
      />
      <ManualInvoiceForm defaultRate={Number.isFinite(rate) ? rate : 5} gst={!!s.invoice?.gstin} />
    </>
  );
}
