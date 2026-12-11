'use client';

import { useEffect, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { CalendarDays as SyncIcon, Copy, RefreshCw, Save } from 'lucide-react';
import { Btn, Card, Input, Label } from '@/components/admin/ui';
import { resetExportLink, saveCalendarSync, syncCalendarNow, type CalendarSync } from '@/app/admin/_actions/bookings';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : null);

/** Two-way calendar sync with Airbnb for one room (iCal links). */
export function CalendarSyncCard({ roomId, roomName, sync, onSaved }: { roomId: string; roomName: string; sync: CalendarSync; onSaved: () => void }) {
  const [url, setUrl] = useState(sync.importUrl);
  const [exp, setExp] = useState(sync.exportUrl);
  const [pending, start] = useTransition();
  useEffect(() => {
    setUrl(sync.importUrl);
    setExp(sync.exportUrl);
  }, [sync.importUrl, sync.exportUrl, roomId]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(exp);
      toast.success('Link copied — paste it into Airbnb');
    } catch {
      toast.error('Couldn’t copy — select the link and copy it by hand');
    }
  };
  const save = () =>
    start(async () => {
      const r = await saveCalendarSync(roomId, url);
      if (!r.ok) {
        toast.error(r.error);
        return onSaved();
      }
      toast.success(url.trim() ? `Airbnb calendar imported — ${r.data!.nights} night(s) blocked` : 'Airbnb link removed');
      onSaved();
    });
  const syncNow = () =>
    start(async () => {
      const r = await syncCalendarNow(roomId);
      if (!r.ok) toast.error(r.error);
      else toast.success(`Synced — ${r.data!.nights} night(s) blocked from Airbnb`);
      onSaved();
    });
  const reset = () =>
    start(async () => {
      if (!window.confirm('Make a new export link? The old link stops working, so you must paste the new one into Airbnb.')) return;
      const r = await resetExportLink(roomId);
      if (!r.ok) return void toast.error(r.error);
      setExp(r.data!.exportUrl);
      toast.success('New link made — paste it into Airbnb');
    });

  return (
    <div data-testid="calendar-sync">
      <Card title={<span className="inline-flex items-center gap-2"><SyncIcon className="h-4 w-4" /> Airbnb calendar sync — {roomName}</span>}>
        <div className="space-y-6">
          <div>
            <p className="text-sm font-medium">1. Website → Airbnb</p>
            <p className="mt-1 text-sm text-zinc-500">
              In Airbnb open this listing’s <b>Calendar → Availability → Connect calendars → Import calendar</b>, paste this link and name it “Website”. Airbnb then blocks every night that is booked or closed here (Airbnb refreshes it every few hours).
            </p>
            <div className="mt-2 flex gap-2">
              <Input readOnly value={exp} onFocus={(e) => e.currentTarget.select()} aria-label="Export link" className="font-mono text-xs" />
              <Btn onClick={copy} aria-label="Copy export link"><Copy className="h-4 w-4" /> Copy</Btn>
            </div>
            <button type="button" onClick={reset} className="mt-1 text-xs text-zinc-500 underline" disabled={pending}>Make a new link</button>
          </div>
          <div>
            <p className="text-sm font-medium">2. Airbnb → Website</p>
            <p className="mt-1 text-sm text-zinc-500">
              In the same Airbnb screen choose <b>Export calendar</b>, copy the link and paste it here. Nights booked on Airbnb can then no longer be booked on this website. It refreshes automatically every few minutes while guests are looking, and right before anyone pays.
            </p>
            <Label htmlFor="ical-import">Airbnb “Export calendar” link</Label>
            <div className="flex gap-2">
              <Input id="ical-import" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.airbnb.co.in/calendar/ical/….ics?s=…" className="font-mono text-xs" />
              <Btn variant="primary" loading={pending} onClick={save} data-testid="save-ical"><Save className="h-4 w-4" /> Save</Btn>
            </div>
            {sync.importUrl && (
              <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
                {sync.error ? (
                  <span className="rounded bg-red-50 px-2 py-1 text-red-700 dark:bg-red-950/40 dark:text-red-300">Last import failed: {sync.error}</span>
                ) : (
                  <span className="text-zinc-600 dark:text-zinc-300">
                    {sync.syncedAt ? `Last synced ${when(sync.syncedAt)}` : 'Not synced yet'} · {sync.blockedNights} upcoming night{sync.blockedNights === 1 ? '' : 's'} blocked from Airbnb
                  </span>
                )}
                <Btn size="sm" onClick={syncNow} disabled={pending}><RefreshCw className="h-4 w-4" /> Sync now</Btn>
              </div>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
