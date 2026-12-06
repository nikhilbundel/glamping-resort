import { NextResponse } from 'next/server';
import { getSettings } from '@/lib/data';
import { siteUrl } from '@/lib/utils';

// Browsers and Google ask for /favicon.ico directly. Send them to whatever
// favicon is set in Site Settings → General, so changing it in the admin
// keeps working without another code change.
export const dynamic = 'force-dynamic';

export async function GET() {
  const s = await getSettings().catch(() => null);
  const url = s?.general?.favicon?.url;
  if (!url) return new NextResponse(null, { status: 404 });
  const res = NextResponse.redirect(new URL(url, siteUrl('/')), 302);
  res.headers.set('Cache-Control', 'public, max-age=3600');
  return res;
}
