'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Download, Eye, FilePlus2, Mail, RotateCw, XCircle } from 'lucide-react';
import { Btn, Card, Input, Label, Modal } from '@/components/admin/ui';
import { emailInvoiceAction, invoiceForBookingAction, resendBookingEmailsAction, voidInvoiceAction } from '@/app/admin/_actions/invoices';

const pdfUrl = (id: string, download = false) => `/api/admin/invoices/${id}${download ? '?download=1' : ''}`;

/** Admin → Invoices: make (or find) the invoice for a booking code. */
export function InvoiceFromBooking() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [pending, start] = useTransition();
  return (
    <Card title="Invoice for a booking">
      <p className="mb-3 text-sm text-zinc-500">For any confirmed booking — website or added by you, old or new. If it already has an invoice, you’ll get that one.</p>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await invoiceForBookingAction(code);
            if (!r.ok) return void toast.error(r.error);
            toast.success(r.data.existed ? `Booking already has invoice ${r.data.number}` : `Invoice ${r.data.number} created`);
            setCode('');
            router.refresh();
          });
        }}
      >
        <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Booking code, e.g. GHC-7K3P9" className="w-64" aria-label="Booking code" data-testid="inv-booking-code" />
        <Btn type="submit" variant="primary" loading={pending} disabled={!code.trim()} data-testid="inv-from-booking"><FilePlus2 className="h-4 w-4" /> Create invoice</Btn>
      </form>
    </Card>
  );
}

/** Buttons on each invoice row: view, download, email, cancel. */
export function InvoiceRowActions({ id, number, email, status, canVoid }: { id: string; number: string; email: string; status: string; canVoid: boolean }) {
  const router = useRouter();
  const [mailOpen, setMailOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [to, setTo] = useState(email);
  const [copy, setCopy] = useState(true);
  const [reason, setReason] = useState('');
  const [pending, start] = useTransition();
  const icon = 'inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 hover:border-emerald-600 hover:text-emerald-700 dark:border-zinc-700';
  return (
    <div className="flex items-center justify-end gap-1.5">
      <a href={pdfUrl(id)} target="_blank" rel="noreferrer" className={icon} title="View PDF" aria-label={`View ${number}`}><Eye className="h-4 w-4" /></a>
      <a href={pdfUrl(id, true)} className={icon} title="Download PDF" aria-label={`Download ${number}`} data-testid="inv-download"><Download className="h-4 w-4" /></a>
      {status !== 'VOID' && <button type="button" className={icon} title="Email" aria-label={`Email ${number}`} onClick={() => setMailOpen(true)} data-testid="inv-email"><Mail className="h-4 w-4" /></button>}
      {canVoid && status !== 'VOID' && <button type="button" className={icon} title="Cancel invoice" aria-label={`Cancel ${number}`} onClick={() => setVoidOpen(true)}><XCircle className="h-4 w-4" /></button>}
      <Modal
        open={mailOpen}
        onClose={() => setMailOpen(false)}
        title={`Email invoice ${number}`}
        footer={
          <Btn variant="primary" loading={pending} data-testid="inv-email-send" onClick={() => start(async () => {
            const r = await emailInvoiceAction(id, to, copy);
            if (!r.ok) return void toast.error(r.error);
            toast.success(r.data.message);
            setMailOpen(false);
            router.refresh();
          })}><Mail className="h-4 w-4" /> Send</Btn>
        }
      >
        <Label htmlFor={`to-${id}`} required>Send to</Label>
        <Input id={`to-${id}`} type="email" value={to} onChange={(e) => setTo(e.target.value)} data-testid="inv-email-to" />
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} /> Send me a copy (the booking-alert address)</label>
      </Modal>
      <Modal
        open={voidOpen}
        onClose={() => setVoidOpen(false)}
        title={`Cancel invoice ${number}?`}
        footer={<Btn variant="danger" loading={pending} onClick={() => start(async () => {
          const r = await voidInvoiceAction(id, reason);
          if (!r.ok) return void toast.error(r.error);
          toast.success(`Invoice ${number} cancelled`);
          setVoidOpen(false);
          router.refresh();
        })}>Cancel invoice</Btn>}
      >
        <p className="text-sm text-zinc-600 dark:text-zinc-400">The invoice stays in the list marked <b>VOID</b> and its number is never used again. For a booking, you can then create a corrected invoice (it gets the next number).</p>
        <Label htmlFor={`r-${id}`}>Reason (optional)</Label>
        <Input id={`r-${id}`} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Modal>
    </div>
  );
}

/** Booking page: invoice + emails. */
export function BookingPaperwork({
  bookingId,
  confirmed,
  invoices,
  history,
  canVoid,
}: {
  bookingId: string;
  confirmed: boolean;
  invoices: { id: string; number: string; status: string; total: string; email: string; emailedAt: string | null }[];
  history: { id: string; when: string; who: string; text: string }[];
  canVoid: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const live = invoices.filter((i) => i.status !== 'VOID');
  return (
    <Card title="Invoice & emails">
      {invoices.length ? (
        <ul className="mb-4 space-y-2 text-sm" data-testid="booking-invoices">
          {invoices.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-2">
              <span>
                <span className={i.status === 'VOID' ? 'font-mono line-through text-zinc-400' : 'font-mono'}>{i.number}</span>
                <span className="ml-2 text-xs text-zinc-500">{i.total} · {i.status.toLowerCase()}{i.emailedAt ? ` · emailed ${i.emailedAt}` : ''}</span>
              </span>
              <InvoiceRowActions id={i.id} number={i.number} email={i.email} status={i.status} canVoid={canVoid} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-sm text-zinc-500">{confirmed ? 'No invoice yet — one is made automatically when the guest pays, or press the button below.' : 'Invoices are made once a booking is confirmed.'}</p>
      )}
      {confirmed && (
        <div className="flex flex-wrap gap-2">
          {!live.length && (
            <Btn loading={pending} data-testid="booking-make-invoice" onClick={() => start(async () => {
              const r = await invoiceForBookingAction(bookingId);
              if (!r.ok) return void toast.error(r.error);
              toast.success(`Invoice ${r.data.number} created`);
              router.refresh();
            })}><FilePlus2 className="h-4 w-4" /> Create invoice</Btn>
          )}
          <Btn variant="primary" loading={pending} data-testid="resend-emails" onClick={() => start(async () => {
            const r = await resendBookingEmailsAction(bookingId);
            if (!r.ok) return void toast.error(r.error);
            if (r.data.ok) toast.success('Emails sent to the guest and to you');
            else toast.error(r.data.summary, { duration: 12000 });
            router.refresh();
          })}><RotateCw className="h-4 w-4" /> Resend emails</Btn>
        </div>
      )}
      <p className="mt-2 text-xs text-zinc-500">Resend: the guest’s confirmation and your new-booking alert, with the PDF invoice attached.</p>
      <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <p className="mb-2 text-sm font-medium">Email history</p>
        {history.length ? (
          <ul className="space-y-2.5 text-xs" data-testid="email-history">
            {history.map((h) => (
              <li key={h.id}>
                <p className={/FAILED|not sent/.test(h.text) ? 'text-red-700 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-300'}>{h.text}</p>
                <p className="text-zinc-400">{h.when} · {h.who}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-zinc-500">Nothing sent yet.</p>
        )}
      </div>
    </Card>
  );
}
