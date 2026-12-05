'use server';

import { requireUser } from '@/lib/auth';
import { run } from '@/lib/action';
import { rateLimit } from '@/lib/rate-limit';
import { sendTestEmail } from '@/lib/booking-mail';
import { logActivity } from '@/lib/audit';

/** Admin → Site Settings → “Send test email” (Super Admin only). */
export async function sendTestEmailAction() {
  return run(async () => {
    const user = await requireUser('SUPER_ADMIN');
    if (!rateLimit(`test-mail:${user.id}`, 5, 10 * 60_000).ok) throw new Error('Please wait a few minutes before sending another test email.');
    const res = await sendTestEmail();
    await logActivity(user, 'update', 'mail', null, res.ok ? 'Sent a test email' : 'Test email failed', { note: res.message });
    return res;
  });
}
