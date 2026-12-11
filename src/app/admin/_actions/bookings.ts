'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { run } from '@/lib/action';
import { logActivity, diff } from '@/lib/audit';
import { addDays, BookingError, createBooking, dayKey, expireStale, quote, roomCalendar, toDay } from '@/lib/booking';
import { checkImportUrl, ensureIcalToken, exportUrl, feedExportUrl, externalNights, feedSource, newIcalToken, SOURCE, syncFeed, syncIfStale, syncRoom } from '@/lib/ical';

/** Cancel a booking (frees the dates). Refunds, if any, are made by you in the Razorpay dashboard. */
export async function cancelBooking(id: string, note: string) {
  return run(async () => {
    const user = await requireUser();
    const b = await prisma.booking.findUniqueOrThrow({ where: { id } });
    if (b.status === 'CANCELLED') return;
    const stamp = `Cancelled by ${user.name} on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}${note.trim() ? ` — ${note.trim()}` : ''}`;
    await prisma.booking.update({ where: { id }, data: { status: 'CANCELLED', holdUntil: null, adminNote: b.adminNote ? `${b.adminNote}\n${stamp}` : stamp } });
    await logActivity(user, 'update', 'booking', id, `Cancelled booking ${b.code}`, { changes: [{ path: 'status', from: b.status, to: 'CANCELLED' }], note: note || undefined });
    revalidatePath('/admin/bookings');
  });
}

export async function saveBookingNote(id: string, adminNote: string) {
  return run(async () => {
    const user = await requireUser();
    const b = await prisma.booking.update({ where: { id }, data: { adminNote: adminNote.slice(0, 5000) || null } });
    await logActivity(user, 'update', 'booking', id, `Updated note on booking ${b.code}`);
    revalidatePath(`/admin/bookings/${id}`);
  });
}

const manual = z.object({
  roomId: z.string().min(1, 'Choose a room'),
  checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose check-in'),
  checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose check-out'),
  adults: z.coerce.number().int().min(1).max(30),
  children: z.coerce.number().int().min(0).max(20),
  name: z.string().trim().min(2, 'Enter the guest’s name'),
  email: z.string().trim().email().or(z.literal('')),
  phone: z.string().trim().max(30),
  amount: z.coerce.number().int().min(0),
  paid: z.boolean(),
  allowOverlap: z.boolean(),
  note: z.string().max(2000).optional(),
});

/** Price for the admin's manual booking form. */
export async function adminQuote(roomId: string, checkIn: string, checkOut: string, adults: number, children: number) {
  return run(async () => {
    await requireUser();
    const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    try {
      const q = await quote({ ...room, bookable: true, published: true }, checkIn, checkOut, adults, Array(children).fill(17), {});
      return { total: q.total, available: true, message: '' };
    } catch (e) {
      if (!(e instanceof BookingError)) throw e;
      const q = await quote({ ...room, bookable: true, published: true }, checkIn, checkOut, adults, Array(children).fill(17), { ignoreAvailability: true }).catch(() => null);
      return { total: q?.total ?? 0, available: false, message: e.message };
    }
  });
}

/** Add a booking taken by phone / in person / another website, so its dates are blocked online. */
export async function createManualBooking(values: z.input<typeof manual>) {
  return run(async () => {
    const user = await requireUser();
    const d = manual.parse(values);
    try {
      const b = await createBooking(
        { roomId: d.roomId, checkIn: d.checkIn, checkOut: d.checkOut, adults: d.adults, childAges: Array(d.children).fill(17), name: d.name, email: d.email || '-', phone: d.phone || '-', notes: undefined },
        { status: 'CONFIRMED', source: 'admin', amountOverride: d.amount, ignoreAvailability: d.allowOverlap, adminNote: [`Added by ${user.name}${d.paid ? ' (paid offline)' : ' (payment due at property)'}`, d.note].filter(Boolean).join(' — ') },
      );
      await logActivity(user, 'create', 'booking', b.id, `Added booking ${b.code} for ${d.name} — ${b.room.name}, ${d.checkIn} → ${d.checkOut}`);
      revalidatePath('/admin/bookings');
      return { id: b.id };
    } catch (e) {
      if (e instanceof BookingError) throw new Error(`${e.message} Tick “Allow overlap / ignore guest limits” to add it anyway.`);
      throw e;
    }
  });
}

export type AdminDay = { date: string; price: number | null; custom: boolean; closed: boolean; external: string | null; booked: number; guests: string[]; stays: { id: string; code: string; name: string; pending: boolean }[] };
export type CalendarFeedInfo = { id: string; name: string; url: string; exportUrl: string; syncedAt: string | null; error: string | null; blockedNights: number };
export type CalendarSync = { exportUrl: string; importUrl: string; syncedAt: string | null; error: string | null; blockedNights: number; feeds: CalendarFeedInfo[] };
export type AdminStay = { id: string; code: string; name: string; checkIn: string; checkOut: string; nights: number; status: string; pending: boolean; source: string };

/** Month view for Rates & availability. */
export async function loadRatesMonth(roomId: string, month: string) {
  return run(async () => {
    await requireUser();
    await Promise.all([expireStale(), syncIfStale([roomId], { waitMs: 5000 })]);
    const token = await ensureIcalToken(roomId);
    const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    const from = toDay(`${month}-01`);
    const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 2, 1));
    const [ext, upcoming, feeds] = await Promise.all([
      externalNights(roomId, from, to),
      prisma.externalBlock.groupBy({ by: ['source'], where: { roomId, date: { gte: addDays(new Date(), -1) } }, _count: { _all: true } }),
      prisma.calendarFeed.findMany({ where: { roomId }, orderBy: { createdAt: 'asc' } }),
    ]);
    const countFor = (source: string) => upcoming.find((u) => u.source === source)?._count._all ?? 0;
    const [rates, bookings] = await Promise.all([
      prisma.roomRate.findMany({ where: { roomId, date: { gte: from, lt: to } } }),
      prisma.booking.findMany({ where: { roomId, checkIn: { lt: to }, checkOut: { gt: from }, OR: [{ status: 'CONFIRMED' }, { status: 'PENDING', holdUntil: { gt: new Date() } }] }, select: { id: true, checkIn: true, checkOut: true, nights: true, name: true, code: true, status: true, source: true }, orderBy: { checkIn: 'asc' } }),
    ]);
    const rateMap = new Map(rates.map((r) => [dayKey(r.date), r]));
    const days: AdminDay[] = [];
    for (let d = from; d < to; d = addDays(d, 1)) {
      const k = dayKey(d);
      const r = rateMap.get(k);
      const here = bookings.filter((b) => b.checkIn <= d && b.checkOut > d);
      days.push({ date: k, price: r?.price ?? room.basePrice ?? null, custom: r?.price != null, closed: !!r?.closed, external: ext.get(k) ?? null, booked: here.length, guests: here.map((b) => `${b.name} (${b.code}${b.status === 'PENDING' ? ', paying now' : ''})`), stays: here.map((b) => ({ id: b.id, code: b.code, name: b.name, pending: b.status === 'PENDING' })) });
    }
    const stays: AdminStay[] = bookings.map((b) => ({ id: b.id, code: b.code, name: b.name, checkIn: dayKey(b.checkIn), checkOut: dayKey(b.checkOut), nights: b.nights, status: b.status, pending: b.status === 'PENDING', source: b.source }));
    return {
      days,
      stays,
      units: room.units,
      basePrice: room.basePrice,
      name: room.name,
      sync: {
        exportUrl: exportUrl(token),
        importUrl: room.icalImportUrl || '',
        syncedAt: room.icalSyncedAt?.toISOString() ?? null,
        error: room.icalSyncError,
        blockedNights: countFor(SOURCE),
        feeds: feeds.map((f) => ({ id: f.id, name: f.name, url: f.url, exportUrl: feedExportUrl(token, f.id), syncedAt: f.syncedAt?.toISOString() ?? null, error: f.error, blockedNights: countFor(feedSource(f.id)) })),
      } satisfies CalendarSync,
      guests: { basePrice: room.basePrice, baseGuests: room.baseGuests, maxGuests: room.maxGuests, maxAdults: room.maxAdults, maxChildren: room.maxChildren, extraGuestPrice: room.extraGuestPrice, extraChildPrice: room.extraChildPrice, minNights: room.minNights, occupancyNote: room.occupancyNote || '' },
    };
  });
}

const rates = z.object({
  roomId: z.string(),
  dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1).max(800),
  action: z.enum(['price', 'close', 'open', 'reset']),
  price: z.coerce.number().int().min(0).max(10_000_000).optional(),
});

/** Set a price for chosen nights, close / open them, or go back to the room's normal price. */
export async function setRates(values: z.input<typeof rates>) {
  return run(async () => {
    const user = await requireUser();
    const d = rates.parse(values);
    if (d.action === 'price' && d.price === undefined) throw new Error('Enter a price');
    const room = await prisma.room.findUniqueOrThrow({ where: { id: d.roomId } });
    const ops = d.dates.map((k) => {
      const date = toDay(k);
      const where = { roomId_date: { roomId: d.roomId, date } };
      if (d.action === 'reset') return prisma.roomRate.deleteMany({ where: { roomId: d.roomId, date } });
      const data = d.action === 'price' ? { price: d.price } : { closed: d.action === 'close' };
      return prisma.roomRate.upsert({ where, update: data, create: { roomId: d.roomId, date, ...data } });
    });
    await prisma.$transaction(ops);
    const sorted = [...d.dates].sort();
    const what = d.action === 'price' ? `price ₹${d.price!.toLocaleString('en-IN')}` : d.action === 'close' ? 'closed' : d.action === 'open' ? 'opened' : 'reset to normal price';
    await logActivity(user, 'update', 'rates', d.roomId, `${room.name}: ${what} for ${d.dates.length} night${d.dates.length > 1 ? 's' : ''} (${sorted[0]}${sorted.length > 1 ? ` … ${sorted[sorted.length - 1]}` : ''})`, { where: `Rates & availability › ${room.name}`, note: `Nights: ${sorted.join(', ')}` });
    revalidatePath('/book');
  });
}

/** Calendar used by the admin to preview what guests see. */
export async function guestCalendar(roomId: string, month: string) {
  return run(async () => {
    await requireUser();
    const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    const from = toDay(`${month}-01`);
    return roomCalendar(room, from, addDays(from, 31));
  });
}

const optInt = (max: number) => z.preprocess((v) => (v === '' || v === null || v === undefined ? null : v), z.coerce.number().int().min(0).max(max).nullable());
const guestsSchema = z
  .object({
    basePrice: optInt(10_000_000),
    baseGuests: z.coerce.number().int().min(1).max(20),
    maxGuests: z.coerce.number().int().min(1).max(30),
    maxAdults: optInt(30),
    maxChildren: optInt(20),
    extraGuestPrice: z.coerce.number().int().min(0).max(1_000_000),
    extraChildPrice: optInt(1_000_000),
    minNights: z.coerce.number().int().min(1).max(30),
    occupancyNote: z.string().max(200),
  });

/** Quick edit of a room's price and guest rules (Rates & availability page). */
export async function saveRoomGuests(roomId: string, values: Record<string, unknown>) {
  return run(async () => {
    const user = await requireUser();
    const d = guestsSchema.parse(values);
    if (d.maxGuests < d.baseGuests) throw new Error('Maximum guests can’t be less than the guests included in the price.');
    if (d.maxAdults !== null && d.maxAdults < 1) throw new Error('Maximum adults must be at least 1 (or leave it empty).');
    const before = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    const data = { ...d, occupancyNote: d.occupancyNote.trim() || null };
    await prisma.room.update({ where: { id: roomId }, data });
    const pick = (r: Record<string, unknown>) => Object.fromEntries(Object.keys(data).map((k) => [k, r[k] ?? null]));
    await logActivity(user, 'update', 'rooms', roomId, `Updated guests & price for “${before.name}”`, { where: `Rates & availability › ${before.name}`, changes: diff(pick(before), pick(data)) });
    revalidatePath('/book');
    revalidatePath('/', 'layout');
  });
}

/** Save (or clear) the Airbnb "Export calendar" link for a room, then import it straight away. */
export async function saveCalendarSync(roomId: string, importUrl: string) {
  return run(async () => {
    const user = await requireUser();
    const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    const url = importUrl.trim() ? checkImportUrl(importUrl) : null;
    if (!url) {
      await prisma.$transaction([
        prisma.room.update({ where: { id: roomId }, data: { icalImportUrl: null, icalSyncedAt: null, icalSyncError: null } }),
        prisma.externalBlock.deleteMany({ where: { roomId, source: SOURCE } }),
      ]);
      await logActivity(user, 'update', 'rates', roomId, `${room.name}: Airbnb calendar link removed`, { where: `Rates & availability › ${room.name}` });
      revalidatePath('/book');
      return { nights: 0 };
    }
    await prisma.room.update({ where: { id: roomId }, data: { icalImportUrl: url, icalSyncError: null } });
    const r = await syncRoom(roomId);
    await logActivity(user, 'update', 'rates', roomId, `${room.name}: Airbnb calendar link ${room.icalImportUrl ? 'changed' : 'added'}`, { where: `Rates & availability › ${room.name}` });
    revalidatePath('/book');
    if (!r.ok) throw new Error(`Link saved, but the import failed: ${r.error}`);
    return { nights: r.nights };
  });
}

/** Import the Airbnb calendar now. */
export async function syncCalendarNow(roomId: string) {
  return run(async () => {
    await requireUser();
    const r = await syncRoom(roomId);
    if (!r.ok) throw new Error(r.error);
    revalidatePath('/book');
    return { nights: r.nights };
  });
}

/** Make a new export link (the old one stops working — paste the new one into Airbnb). */
export async function resetExportLink(roomId: string) {
  return run(async () => {
    const user = await requireUser();
    const token = newIcalToken();
    const room = await prisma.room.update({ where: { id: roomId }, data: { icalToken: token } });
    await logActivity(user, 'update', 'rates', roomId, `${room.name}: new calendar export link made`, { where: `Rates & availability › ${room.name}` });
    return { exportUrl: exportUrl(token) };
  });
}

const feedSchema = z.object({ name: z.string().trim().min(2, 'Give the site a name, e.g. Agoda').max(60), url: z.string().trim().min(10, 'Paste the calendar link') });

/** Add another site's calendar link (Agoda, MakeMyTrip, Booking.com …) to a room and import it straight away. */
export async function addCalendarFeed(roomId: string, values: { name: string; url: string }) {
  return run(async () => {
    const user = await requireUser();
    const d = feedSchema.parse(values);
    const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    if ((await prisma.calendarFeed.count({ where: { roomId } })) >= 8) throw new Error('A room can have at most 8 extra calendar links.');
    const feed = await prisma.calendarFeed.create({ data: { roomId, name: d.name, url: checkImportUrl(d.url) } });
    const r = await syncFeed(feed.id);
    await logActivity(user, 'update', 'rates', roomId, `${room.name}: ${d.name} calendar link added`, { where: `Rates & availability › ${room.name}` });
    revalidatePath('/book');
    if (!r.ok) throw new Error(`Link saved, but the import failed: ${r.error}`);
    return { nights: r.nights };
  });
}

/** Remove an extra site's calendar link and the nights it blocked. */
export async function removeCalendarFeed(feedId: string) {
  return run(async () => {
    const user = await requireUser();
    const feed = await prisma.calendarFeed.findUniqueOrThrow({ where: { id: feedId }, include: { room: true } });
    await prisma.$transaction([prisma.externalBlock.deleteMany({ where: { roomId: feed.roomId, source: feedSource(feed.id) } }), prisma.calendarFeed.delete({ where: { id: feedId } })]);
    await logActivity(user, 'update', 'rates', feed.roomId, `${feed.room.name}: ${feed.name} calendar link removed`, { where: `Rates & availability › ${feed.room.name}` });
    revalidatePath('/book');
  });
}

/** Import one extra site's calendar now. */
export async function syncFeedNow(feedId: string) {
  return run(async () => {
    await requireUser();
    const r = await syncFeed(feedId);
    if (!r.ok) throw new Error(r.error);
    revalidatePath('/book');
    return { nights: r.nights };
  });
}
