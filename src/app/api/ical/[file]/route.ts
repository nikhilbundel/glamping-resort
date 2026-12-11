import { prisma } from '@/lib/db';
import { buildRoomIcs } from '@/lib/ical';

export const dynamic = 'force-dynamic';

/**
 * GET /api/ical/<token>.ics → this room's bookings and closed nights as an iCal calendar.
 * Paste the link into Airbnb (Calendar → Availability → Connect calendars → Import calendar). The token is the secret.
 */
export async function GET(_req: Request, { params }: { params: { file: string } }) {
  // <token>.ics, or <token>.<feedId>.ics for an extra site's link (adds Airbnb + other sites' nights)
  const m = (params.file || '').match(/^([A-Za-z0-9_-]{20,64})(?:\.([a-z0-9]{10,40}))?\.ics$/i);
  if (!m) return new Response('Not found', { status: 404 });
  const [, token, feedId] = m;
  const room = await prisma.room.findUnique({ where: { icalToken: token }, select: { id: true, name: true } });
  if (!room) return new Response('Not found', { status: 404 });
  if (feedId && !(await prisma.calendarFeed.findFirst({ where: { id: feedId, roomId: room.id }, select: { id: true } }))) return new Response('Not found', { status: 404 });
  const body = await buildRoomIcs(room, { forFeedId: feedId });
  return new Response(body, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `inline; filename="${room.id}.ics"`,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
}
