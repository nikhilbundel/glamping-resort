import 'server-only';
import { randomBytes } from 'crypto';
import { prisma } from './db';
import { addDays, dayKey, nightsBetween, todayIST } from './booking';

/**
 * Calendar sync with Airbnb (or any site that offers an iCal link).
 *
 * Export: every bookable room has a secret link (/api/ical/<token>.ics) listing its confirmed bookings and closed
 *         nights. Paste it into Airbnb → Calendar → Availability → Connect calendars → Import calendar.
 * Import: paste Airbnb's "Export calendar" link into Admin → Rates & availability. Its reserved nights are stored as
 *         ExternalBlock rows and can't be booked on this website. Imports run when the guest calendar or the admin
 *         calendar is opened (at most every few minutes) and again right before a guest pays, so no cron job is needed.
 */

export const SOURCE = 'airbnb';
const FRESH_MS = 10 * 60_000; // calendar views re-import if older than this
const RETRY_MS = 3 * 60_000; // after a failed import, wait this long before trying again
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 2_000_000;

export const newIcalToken = () => randomBytes(24).toString('base64url');

export function siteUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXTAUTH_URL || '').replace(/\/+$/, '');
}
export const exportUrl = (token: string) => `${siteUrl()}/api/ical/${token}.ics`;
/**
 * Link for one extra site (e.g. MakeMyTrip): the room's bookings and closed nights PLUS nights booked on Airbnb and the
 * other extra sites — everything except that site's own nights, so its bookings never come back to it. Sites that
 * can't import Airbnb's link directly get Airbnb's bookings this way.
 */
export const feedExportUrl = (token: string, feedId: string) => `${siteUrl()}/api/ical/${token}.${feedId}.ics`;

/** Give a room an export link if it doesn't have one yet. */
export async function ensureIcalToken(roomId: string): Promise<string> {
  const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId }, select: { icalToken: true } });
  if (room.icalToken) return room.icalToken;
  const token = newIcalToken();
  await prisma.room.update({ where: { id: roomId }, data: { icalToken: token } });
  return token;
}

/** Only https links to public hosts (blocks localhost / private networks). */
export function checkImportUrl(raw: string): string {
  const s = raw.trim().replace(/^webcal:\/\//i, 'https://');
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error('That doesn’t look like a link. Copy the full “Export calendar” link from Airbnb.');
  }
  if (u.protocol !== 'https:') throw new Error('The calendar link must start with https://');
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/.test(h) || /^\d+$/.test(h)) {
    throw new Error('That calendar link points to a private address.');
  }
  return u.toString();
}

// ───────────────────────────── parsing ─────────────────────────────

type Range = { start: string; end: string; summary: string };

const unfold = (text: string) => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '');
const unescape = (v: string) => v.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();

/** "20261212" or "20261212T140000Z" (with an optional TZID) → the calendar day in India. */
function toDayString(value: string, params: string): string | null {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss, z] = m;
  if (!hh || /VALUE=DATE(?!-)/i.test(params)) return `${y}-${mo}-${d}`;
  if (z) {
    // a UTC moment → the date it falls on in India
    const t = Date.UTC(+y, +mo - 1, +d, +hh, +mi, +ss) + 5.5 * 36e5;
    return new Date(t).toISOString().slice(0, 10);
  }
  return `${y}-${mo}-${d}`; // local time (TZID or floating) — the date as written
}

export function parseIcal(text: string): Range[] {
  const lines = unfold(text).split('\n');
  const out: Range[] = [];
  let ev: { start?: string; end?: string; summary?: string; cancelled?: boolean } | null = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) ev = {};
    else if (/^END:VEVENT/i.test(line)) {
      if (ev?.start && !ev.cancelled) {
        let end = ev.end && ev.end > ev.start ? ev.end : dayKey(addDays(new Date(`${ev.start}T00:00:00Z`), 1));
        // keep it sane: at most 400 nights per event
        const cap = dayKey(addDays(new Date(`${ev.start}T00:00:00Z`), 400));
        if (end > cap) end = cap;
        out.push({ start: ev.start, end, summary: (ev.summary || 'Booked elsewhere').slice(0, 200) });
      }
      ev = null;
    } else if (ev) {
      const i = line.indexOf(':');
      if (i < 0) continue;
      const head = line.slice(0, i);
      const value = line.slice(i + 1).trim();
      const [name, ...rest] = head.split(';');
      const params = rest.join(';');
      const key = name.toUpperCase();
      if (key === 'DTSTART') ev.start = toDayString(value, params) || undefined;
      else if (key === 'DTEND') ev.end = toDayString(value, params) || undefined;
      else if (key === 'SUMMARY') ev.summary = unescape(value);
      else if (key === 'STATUS' && /CANCELLED/i.test(value)) ev.cancelled = true;
    }
  }
  return out;
}

// ───────────────────────────── import ─────────────────────────────

async function download(url: string, site = 'Airbnb'): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store', headers: { 'User-Agent': 'GlamoHomeCalendarSync/1.0', Accept: 'text/calendar, */*' }, redirect: 'follow' });
    if (!res.ok) throw new Error(`${site} answered ${res.status}${res.status === 404 ? ` — the link may be old; copy it again from ${site}` : ''}.`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new Error('The calendar file is too large.');
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new Error('The calendar file is too large.');
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error(`That link didn’t return a calendar. Copy the calendar (.ics) link from ${site} again.`);
    return text;
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error(`${site} took too long to answer. It will try again in a few minutes.`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Upcoming nights (yesterday … 2 years ahead) covered by the events → date → summary. */
function toNights(ranges: Range[]) {
  const today = todayIST();
  const until = addDays(today, 730);
  const nights = new Map<string, string>();
  for (const r of ranges) {
    for (const n of nightsBetween(new Date(`${r.start}T00:00:00Z`), new Date(`${r.end}T00:00:00Z`))) {
      if (n >= addDays(today, -1) && n < until && !nights.has(dayKey(n))) nights.set(dayKey(n), r.summary);
    }
  }
  return nights;
}

export const feedSource = (feedId: string) => `feed:${feedId}`;

/** Download one extra site's calendar (Agoda, MakeMyTrip …) and replace its blocked nights. On error the old blocks are kept. */
export async function syncFeed(feedId: string): Promise<SyncResult> {
  const feed = await prisma.calendarFeed.findUnique({ where: { id: feedId } });
  if (!feed) return { ok: false, error: 'That calendar link no longer exists.' };
  lastAttempt.set(feedSource(feedId), Date.now());
  try {
    const nights = toNights(parseIcal(await download(feed.url, feed.name)));
    const at = new Date();
    const source = feedSource(feedId);
    await prisma.$transaction([
      prisma.externalBlock.deleteMany({ where: { roomId: feed.roomId, source } }),
      prisma.externalBlock.createMany({ data: [...nights].map(([k, summary]) => ({ roomId: feed.roomId, date: new Date(`${k}T00:00:00Z`), source, summary })), skipDuplicates: true }),
      prisma.calendarFeed.update({ where: { id: feedId }, data: { syncedAt: at, error: null } }),
    ]);
    return { ok: true, nights: nights.size, at };
  } catch (e) {
    const error = ((e as Error).message || 'Calendar import failed').slice(0, 500);
    console.error(`[ical] import failed for ${feed.name} (room ${feed.roomId}):`, error);
    await prisma.calendarFeed.update({ where: { id: feedId }, data: { error } }).catch(() => undefined);
    return { ok: false, error };
  }
}

export type SyncResult = { ok: true; nights: number; at: Date } | { ok: false; error: string };

/** Download one room's Airbnb calendar and replace its blocked nights. On error the old blocks are kept. */
export async function syncRoom(roomId: string): Promise<SyncResult> {
  const room = await prisma.room.findUnique({ where: { id: roomId }, select: { id: true, icalImportUrl: true } });
  if (!room?.icalImportUrl) return { ok: false, error: 'No Airbnb calendar link is saved for this room.' };
  lastAttempt.set(roomId, Date.now());
  try {
    const nights = toNights(parseIcal(await download(room.icalImportUrl, 'Airbnb')));
    const at = new Date();
    await prisma.$transaction([
      prisma.externalBlock.deleteMany({ where: { roomId, source: SOURCE } }),
      prisma.externalBlock.createMany({ data: [...nights].map(([k, summary]) => ({ roomId, date: new Date(`${k}T00:00:00Z`), source: SOURCE, summary })), skipDuplicates: true }),
      prisma.room.update({ where: { id: roomId }, data: { icalSyncedAt: at, icalSyncError: null } }),
    ]);
    return { ok: true, nights: nights.size, at };
  } catch (e) {
    const error = ((e as Error).message || 'Calendar import failed').slice(0, 500);
    console.error(`[ical] import failed for room ${roomId}:`, error);
    await prisma.room.update({ where: { id: roomId }, data: { icalSyncError: error } }).catch(() => undefined);
    return { ok: false, error };
  }
}

const lastAttempt = new Map<string, number>();
const running = new Map<string, Promise<SyncResult>>();

/**
 * Re-import the rooms whose Airbnb calendar is older than `maxAgeMs`. Waits at most `waitMs` (the import carries on
 * in the background after that), so a slow Airbnb never makes a page hang. Never throws.
 */
export async function syncIfStale(roomIds: string[], opts: { maxAgeMs?: number; waitMs?: number } = {}) {
  const maxAge = opts.maxAgeMs ?? FRESH_MS;
  try {
    const [rooms, feeds] = await Promise.all([
      prisma.room.findMany({ where: { id: { in: roomIds }, icalImportUrl: { not: null } }, select: { id: true, icalSyncedAt: true } }),
      prisma.calendarFeed.findMany({ where: { roomId: { in: roomIds } }, select: { id: true, syncedAt: true } }),
    ]);
    const due = (key: string, at: Date | null) => (!at || Date.now() - at.getTime() > maxAge) && Date.now() - (lastAttempt.get(key) || 0) > Math.min(RETRY_MS, maxAge);
    const start = (key: string, fn: () => Promise<SyncResult>) => {
      let p = running.get(key);
      if (!p) {
        p = fn().finally(() => running.delete(key));
        running.set(key, p);
      }
      return p;
    };
    const jobs = [
      ...rooms.filter((r) => due(r.id, r.icalSyncedAt)).map((r) => start(r.id, () => syncRoom(r.id))),
      ...feeds.filter((f) => due(feedSource(f.id), f.syncedAt)).map((f) => start(feedSource(f.id), () => syncFeed(f.id))),
    ];
    if (!jobs.length) return;
    await Promise.race([Promise.allSettled(jobs), new Promise((res) => setTimeout(res, opts.waitMs ?? 6000))]);
  } catch (e) {
    console.error('[ical] sync check failed:', e);
  }
}

/** Nights blocked by other sites in [from, to) → date → site name(s), e.g. "Airbnb" or "Agoda, MakeMyTrip". */
export async function externalNights(roomId: string, from: Date, to: Date) {
  const [rows, feeds] = await Promise.all([
    prisma.externalBlock.findMany({ where: { roomId, date: { gte: from, lt: to } }, select: { date: true, source: true }, orderBy: { source: 'asc' } }),
    prisma.calendarFeed.findMany({ where: { roomId }, select: { id: true, name: true } }),
  ]);
  const names = new Map(feeds.map((f) => [feedSource(f.id), f.name]));
  const out = new Map<string, string>();
  for (const r of rows) {
    const label = r.source === SOURCE ? 'Airbnb' : names.get(r.source) || 'Other site';
    const k = dayKey(r.date);
    out.set(k, out.has(k) && !out.get(k)!.split(', ').includes(label) ? `${out.get(k)}, ${label}` : out.get(k) || label);
  }
  return out;
}

// ───────────────────────────── export ─────────────────────────────

const icsDate = (k: string) => k.replace(/-/g, '');
const icsEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Fold long lines at 74 characters, as the iCal format requires. */
const fold = (line: string) => (line.length <= 74 ? line : line.match(/.{1,74}/g)!.join('\r\n '));

/** This room's bookings and closed nights as an iCal file (what Airbnb imports). Airbnb-imported nights are left out. */
export async function buildRoomIcs(room: { id: string; name: string }, opts: { forFeedId?: string } = {}) {
  const today = todayIST();
  const from = addDays(today, -30);
  const to = addDays(today, 730);
  const [bookings, closed] = await Promise.all([
    prisma.booking.findMany({
      where: { roomId: room.id, checkOut: { gt: from }, checkIn: { lt: to }, OR: [{ status: 'CONFIRMED' }, { status: 'PENDING', holdUntil: { gt: new Date() } }] },
      select: { id: true, checkIn: true, checkOut: true, updatedAt: true },
      orderBy: { checkIn: 'asc' },
    }),
    prisma.roomRate.findMany({ where: { roomId: room.id, closed: true, date: { gte: from, lt: to } }, select: { date: true }, orderBy: { date: 'asc' } }),
  ]);
  // For an extra site's link: also nights booked elsewhere (Airbnb, other extra sites), never that site's own.
  const external = opts.forFeedId
    ? await prisma.externalBlock.findMany({ where: { roomId: room.id, date: { gte: from, lt: to }, NOT: { source: feedSource(opts.forFeedId) } }, select: { date: true }, distinct: ['date'], orderBy: { date: 'asc' } })
    : [];

  // merge closed nights into ranges
  const closedRanges: { start: string; end: string }[] = [];
  for (const r of closed) {
    const k = dayKey(r.date);
    const last = closedRanges[closedRanges.length - 1];
    if (last && last.end === k) last.end = dayKey(addDays(r.date, 1));
    else closedRanges.push({ start: k, end: dayKey(addDays(r.date, 1)) });
  }

  const host = (() => {
    try {
      return new URL(siteUrl()).hostname || 'glamping-resort';
    } catch {
      return 'glamping-resort';
    }
  })();
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Resort CMS//Calendar sync//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsEscape(room.name)}`];
  const event = (uid: string, start: string, end: string, summary: string) =>
    lines.push('BEGIN:VEVENT', `UID:${uid}@${host}`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${icsDate(start)}`, `DTEND;VALUE=DATE:${icsDate(end)}`, `SUMMARY:${icsEscape(summary)}`, 'TRANSP:OPAQUE', 'END:VEVENT');
  for (const b of bookings) event(`booking-${b.id}`, dayKey(b.checkIn), dayKey(b.checkOut), 'Booked');
  for (const c of closedRanges) event(`closed-${room.id}-${c.start}`, c.start, c.end, 'Not available');
  const extRanges: { start: string; end: string }[] = [];
  for (const r of external) {
    const k = dayKey(r.date);
    const last = extRanges[extRanges.length - 1];
    if (last && last.end === k) last.end = dayKey(addDays(r.date, 1));
    else extRanges.push({ start: k, end: dayKey(addDays(r.date, 1)) });
  }
  for (const c of extRanges) event(`other-${room.id}-${c.start}`, c.start, c.end, 'Booked elsewhere');
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
