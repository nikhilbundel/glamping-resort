import { requirePageUser } from '@/lib/auth';
import { getSettings } from '@/lib/data';
import { bookingSettings } from '@/lib/booking';
import { mailStatus } from '@/lib/mail';
import { PageHeader } from '@/components/admin/ui';
import { SettingsTabs } from '@/components/admin/forms/SettingsTabs';
import { MailTestCard } from '@/components/admin/forms/MailTestCard';

export default async function SettingsPage({ searchParams }: { searchParams: { tab?: string } }) {
  const user = await requirePageUser();
  const [s, bs] = await Promise.all([getSettings(), bookingSettings()]);
  const notifyTo = bs.notifyEmail || s.contact?.reservationsEmail || s.contact?.email || '';
  return (
    <>
      <PageHeader title="Site Settings" description="Global details used across the whole website." />
      <SettingsTabs values={s as unknown as Record<string, Record<string, unknown>>} role={user.role} initial={searchParams.tab} />
      {user.role === 'SUPER_ADMIN' && <MailTestCard status={mailStatus()} notifyTo={notifyTo} />}
    </>
  );
}
