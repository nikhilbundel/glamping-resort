import { prisma } from '@/lib/db';
import { buildRoomIcs } from '@/lib/ical';

export const dynamic = 'force-dynamic';

/**
 * GET /api/ical/<token>.ics → this room's bookings and closed nights as an iCal calendar.
 * Paste the link into Airbnb (Calendar → Availability → Connect calendars → Import calendar). The token is the secret.
 */
export async function GET(_req: Request, { params }: { params: { file: string } }) {
  const token = (params.file || '').replace(/\.ics$/i, '');
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return new Response('Not found', { status: 404 });
  const room = await prisma.room.findUnique({ where: { icalToken: token }, select: { id: true, name: true } });
  if (!room) return new Response('Not found', { status: 404 });
  const body = await buildRoomIcs(room);
  return new Response(body, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `inline; filename="${room.id}.ics"`,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
}
