'use client';

import { useEffect, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { CalendarDays as SyncIcon, Copy, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { Btn, Card, Input, Label } from '@/components/admin/ui';
import { addCalendarFeed, removeCalendarFeed, resetExportLink, saveCalendarSync, syncCalendarNow, syncFeedNow, type CalendarSync } from '@/app/admin/_actions/bookings';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : null);

/** Two-way calendar sync with Airbnb for one room (iCal links). */
export function CalendarSyncCard({ roomId, roomName, sync, onSaved }: { roomId: string; roomName: string; sync: CalendarSync; onSaved: () => void }) {
  const [url, setUrl] = useState(sync.importUrl);
  const [exp, setExp] = useState(sync.exportUrl);
  const [pending, start] = useTransition();
  const [feedName, setFeedName] = useState('');
  const [feedUrl, setFeedUrl] = useState('');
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
  const copyFeedLink = async (link: string, name: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success(`Link copied — paste it into ${name} (it includes Airbnb bookings)`);
    } catch {
      toast.error('Couldn’t copy — try again');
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

  const addFeed = () =>
    start(async () => {
      const r = await addCalendarFeed(roomId, { name: feedName, url: feedUrl });
      if (!r.ok) toast.error(r.error);
      else {
        toast.success(`${feedName} calendar imported — ${r.data!.nights} night(s) blocked`);
        setFeedName('');
        setFeedUrl('');
      }
      onSaved();
    });
  const syncFeed = (id: string, name: string) =>
    start(async () => {
      const r = await syncFeedNow(id);
      if (!r.ok) toast.error(r.error);
      else toast.success(`Synced — ${r.data!.nights} night(s) blocked from ${name}`);
      onSaved();
    });
  const removeFeed = (id: string, name: string) =>
    start(async () => {
      if (!window.confirm(`Remove the ${name} calendar link? Nights booked on ${name} will no longer be blocked here.`)) return;
      const r = await removeCalendarFeed(id);
      if (!r.ok) return void toast.error(r.error);
      toast.success(`${name} link removed`);
      onSaved();
    });

  return (
    <div data-testid="calendar-sync">
      <Card title={<span className="inline-flex items-center gap-2"><SyncIcon className="h-4 w-4" /> Calendar sync — {roomName}</span>}>
        <div className="space-y-6">
          <div>
            <p className="text-sm font-medium">1. Website → Airbnb, Agoda, MakeMyTrip …</p>
            <p className="mt-1 text-sm text-zinc-500">
              In Airbnb open this listing’s <b>Calendar → Availability → Connect calendars → Import calendar</b>, paste this link and name it “Website”. Airbnb then blocks every night that is booked or closed here (Airbnb refreshes it every few hours). Give the same link to Agoda, MakeMyTrip or any site that can import a calendar.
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
          <div data-testid="calendar-feeds">
            <p className="text-sm font-medium">3. Other sites → Website</p>
            <p className="mt-1 text-sm text-zinc-500">
              Agoda, MakeMyTrip, Booking.com … : copy that site’s calendar (.ics) export link for this room and add it here. Their booked nights then can’t be booked on this website. Then click “Link for …” and paste that link into the site: it carries this website’s bookings plus Airbnb’s (useful where the site won’t accept Airbnb’s link). Also add the site’s link in Airbnb.
            </p>
            {sync.feeds.length > 0 && (
              <ul className="mt-3 divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
                {sync.feeds.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-2.5">
                    <span className="font-medium">{f.name}</span>
                    {f.error ? (
                      <span className="rounded bg-red-50 px-2 py-0.5 text-red-700 dark:bg-red-950/40 dark:text-red-300">Last import failed: {f.error}</span>
                    ) : (
                      <span className="text-zinc-500">{f.syncedAt ? `synced ${when(f.syncedAt)}` : 'not synced yet'} · {f.blockedNights} upcoming night{f.blockedNights === 1 ? '' : 's'} blocked</span>
                    )}
                    <span className="ml-auto flex gap-2">
                      <Btn size="sm" variant="ghost" onClick={() => copyFeedLink(f.exportUrl, f.name)} aria-label={`Copy link for ${f.name}`} title={`Website link to paste into ${f.name} — includes Airbnb bookings`}><Copy className="h-4 w-4" /> Link for {f.name}</Btn>
                      <Btn size="sm" onClick={() => syncFeed(f.id, f.name)} disabled={pending} aria-label={`Sync ${f.name} now`}><RefreshCw className="h-4 w-4" /> Sync</Btn>
                      <Btn size="sm" variant="ghost" onClick={() => removeFeed(f.id, f.name)} disabled={pending} aria-label={`Remove ${f.name}`}><Trash2 className="h-4 w-4" /></Btn>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 grid gap-2 sm:grid-cols-[160px_1fr_auto]">
              <Input value={feedName} onChange={(e) => setFeedName(e.target.value)} placeholder="Site, e.g. Agoda" aria-label="Site name" maxLength={60} />
              <Input value={feedUrl} onChange={(e) => setFeedUrl(e.target.value)} placeholder="https://….ics" aria-label="Site calendar link" className="font-mono text-xs" />
              <Btn loading={pending} onClick={addFeed} disabled={!feedName.trim() || !feedUrl.trim()} data-testid="add-feed"><Plus className="h-4 w-4" /> Add</Btn>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
