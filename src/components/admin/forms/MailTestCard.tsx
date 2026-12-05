'use client';

import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { sendTestEmailAction } from '@/app/admin/_actions/mail';
import { Badge, Btn, Card } from '../ui';

type Status = { configured: boolean; host: string; port: number; secure: boolean; user: string; hasPassword: boolean; from: string };

/** Site Settings → email check (Super Admin only). Shows the SMTP setup from .env and sends a test message. */
export function MailTestCard({ status, notifyTo }: { status: Status; notifyTo: string }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  return (
    <Card title="Email check" className="mt-6" actions={<Badge tone={status.configured ? 'green' : 'amber'}>{status.configured ? 'SMTP set up' : 'SMTP not set up'}</Badge>}>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[180px_1fr]">
        <dt className="text-zinc-500">Mail server</dt>
        <dd>{status.configured ? `${status.host} : ${status.port} (${status.secure ? 'SSL' : 'STARTTLS'})` : <span className="text-amber-700">SMTP_HOST missing in .env</span>}</dd>
        <dt className="text-zinc-500">Sign-in</dt>
        <dd>{status.user ? `${status.user}${status.hasPassword ? ' · password set' : ' · SMTP_PASS missing!'}` : '—'}</dd>
        <dt className="text-zinc-500">Sent from</dt>
        <dd>{status.from || '—'}</dd>
        <dt className="text-zinc-500">New-booking alerts go to</dt>
        <dd>{notifyTo || <span className="text-amber-700">not set — fill in Booking → “Email new bookings to”</span>}</dd>
      </dl>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Btn
          variant="primary"
          loading={pending}
          disabled={!notifyTo}
          data-testid="send-test-email"
          onClick={() =>
            start(async () => {
              const r = await sendTestEmailAction();
              if (!r.ok) return void toast.error(r.error);
              setResult(r.data);
              if (r.data.ok) toast.success('Test email sent');
              else toast.error('Test email failed');
            })
          }
        >
          Send test email
        </Btn>
        <span className="text-xs text-zinc-500">Sends one message to the alert address. Change the SMTP settings in the server’s .env file, then restart.</span>
      </div>
      {result && <p data-testid="test-email-result" className={result.ok ? 'mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900' : 'mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800'}>{result.message}</p>}
    </Card>
  );
}
