'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Plus, Trash2 } from 'lucide-react';
import { Btn, Card, Input, Label, Select, Textarea } from '@/components/admin/ui';
import { createManualInvoiceAction } from '@/app/admin/_actions/invoices';
import { fmtPaise, makeLine, toPaise, totals } from '@/lib/invoice-calc';

type Item = { description: string; sac: string; qty: string; unit: string; rate: string };

/** Admin → Invoices → New invoice. Prices are typed INCLUDING GST, like everywhere else on the site. */
export function ManualInvoiceForm({ defaultRate, gst }: { defaultRate: number; gst: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [bill, setBill] = useState({ name: '', email: '', phone: '', address: '', gstin: '' });
  const blank = (): Item => ({ description: '', sac: '', qty: '1', unit: '', rate: String(defaultRate) });
  const [items, setItems] = useState<Item[]>([blank()]);
  const [status, setStatus] = useState<'PAID' | 'DUE'>('PAID');
  const [paymentRef, setPaymentRef] = useState('');
  const [notes, setNotes] = useState('');
  const [bookingCode, setBookingCode] = useState('');

  const lines = items.map((i) => makeLine(i.description, toPaise(Number(i.unit) || 0), Math.max(1, Math.floor(Number(i.qty) || 1)), Number(i.rate) || 0, i.sac, gst));
  const t = totals(lines);
  const setItem = (n: number, k: keyof Item, v: string) => setItems((xs) => xs.map((x, i) => (i === n ? { ...x, [k]: v } : x)));
  const setB = (k: keyof typeof bill, v: string) => setBill((b) => ({ ...b, [k]: v }));

  const submit = () =>
    start(async () => {
      const r = await createManualInvoiceAction({
        billTo: bill,
        items: items.map((i) => ({ description: i.description, sac: i.sac || undefined, qty: Number(i.qty) || 1, unit: Number(i.unit) || 0, rate: gst ? Number(i.rate) || 0 : 0 })),
        status,
        paymentRef: paymentRef || undefined,
        notes: notes || undefined,
        bookingCode: bookingCode || undefined,
      });
      if (!r.ok) return void toast.error(r.error);
      toast.success(`Invoice ${r.data.number} created`);
      router.push('/admin/invoices');
      router.refresh();
    });

  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_340px]" data-testid="manual-invoice">
      <div className="space-y-6">
        <Card title="Billed to">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2"><Label htmlFor="mi-name" required>Name (person or company)</Label><Input id="mi-name" value={bill.name} onChange={(e) => setB('name', e.target.value)} /></div>
            <div><Label htmlFor="mi-email">Email</Label><Input id="mi-email" type="email" value={bill.email} onChange={(e) => setB('email', e.target.value)} /></div>
            <div><Label htmlFor="mi-phone">Phone</Label><Input id="mi-phone" value={bill.phone} onChange={(e) => setB('phone', e.target.value)} /></div>
            <div className="sm:col-span-2"><Label htmlFor="mi-addr">Address (optional)</Label><Textarea id="mi-addr" rows={2} value={bill.address} onChange={(e) => setB('address', e.target.value)} /></div>
            <div><Label htmlFor="mi-gstin">Their GSTIN (business guests, optional)</Label><Input id="mi-gstin" value={bill.gstin} onChange={(e) => setB('gstin', e.target.value.toUpperCase())} maxLength={15} /></div>
            <div><Label htmlFor="mi-bk">Link to booking code (optional)</Label><Input id="mi-bk" value={bookingCode} onChange={(e) => setBookingCode(e.target.value)} placeholder="GHC-…" /></div>
          </div>
        </Card>
        <Card title="Items" actions={<span className="text-xs text-zinc-500">Prices include GST</span>}>
          <div className="space-y-3">
            <div className="hidden grid-cols-[1fr_80px_60px_110px_70px_32px] gap-2 text-xs uppercase text-zinc-500 md:grid"><span>Description</span><span>SAC</span><span>Qty</span><span>Price each ₹</span><span>{gst ? 'GST %' : ''}</span><span /></div>
            {items.map((it, n) => (
              <div key={n} className="grid gap-2 md:grid-cols-[1fr_80px_60px_110px_70px_32px]">
                <Input aria-label={`Item ${n + 1} description`} value={it.description} onChange={(e) => setItem(n, 'description', e.target.value)} placeholder="e.g. Café — dinner for 2" data-testid={`mi-desc-${n}`} />
                <Input aria-label="SAC" value={it.sac} onChange={(e) => setItem(n, 'sac', e.target.value)} placeholder="SAC" />
                <Input aria-label="Quantity" type="number" min={1} value={it.qty} onChange={(e) => setItem(n, 'qty', e.target.value)} />
                <Input aria-label="Price each" type="number" min={0} step="0.01" value={it.unit} onChange={(e) => setItem(n, 'unit', e.target.value)} data-testid={`mi-unit-${n}`} />
                {gst ? (
                  <Select aria-label="GST rate" value={it.rate} onChange={(e) => setItem(n, 'rate', e.target.value)}>
                    {['0', '5', '12', '18', '28'].concat([String(defaultRate)]).filter((v, i, a) => a.indexOf(v) === i).map((v) => <option key={v} value={v}>{v}%</option>)}
                  </Select>
                ) : <span />}
                <button type="button" aria-label="Remove line" disabled={items.length === 1} onClick={() => setItems((xs) => xs.filter((_, i) => i !== n))} className="flex h-10 w-8 items-center justify-center text-zinc-400 hover:text-red-600 disabled:opacity-30"><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
            <Btn size="sm" onClick={() => setItems((xs) => [...xs, blank()])}><Plus className="h-4 w-4" /> Add line</Btn>
          </div>
        </Card>
        <Card title="Payment">
          <div className="grid gap-4 sm:grid-cols-2">
            <div><Label htmlFor="mi-status">Status</Label><Select id="mi-status" value={status} onChange={(e) => setStatus(e.target.value as 'PAID' | 'DUE')}><option value="PAID">Paid</option><option value="DUE">Payment due</option></Select></div>
            <div><Label htmlFor="mi-ref">Payment reference (UPI / cash / card, optional)</Label><Input id="mi-ref" value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} /></div>
            <div className="sm:col-span-2"><Label htmlFor="mi-notes">Note printed on the invoice (optional)</Label><Textarea id="mi-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
          </div>
        </Card>
      </div>
      <Card title="Total" className="h-fit xl:sticky xl:top-6">
        <dl className="space-y-1.5 text-sm">
          {gst && (
            <>
              <div className="flex justify-between"><dt className="text-zinc-500">Taxable value</dt><dd>₹{fmtPaise(t.taxable)}</dd></div>
              <div className="flex justify-between"><dt className="text-zinc-500">CGST</dt><dd>₹{fmtPaise(t.cgst)}</dd></div>
              <div className="flex justify-between"><dt className="text-zinc-500">SGST</dt><dd>₹{fmtPaise(t.sgst)}</dd></div>
            </>
          )}
          <div className="flex justify-between border-t border-zinc-200 pt-2 text-base font-semibold dark:border-zinc-800"><dt>Total</dt><dd data-testid="mi-total">₹{fmtPaise(t.total)}</dd></div>
        </dl>
        <Btn variant="primary" className="mt-5 w-full" loading={pending} disabled={!bill.name.trim() || t.total <= 0 || items.some((i) => !i.description.trim())} onClick={submit} data-testid="mi-create">Create invoice</Btn>
        <p className="mt-2 text-xs text-zinc-500">The invoice number is given when you press Create and can’t be reused. You can email or download it from the list.</p>
      </Card>
    </div>
  );
}
