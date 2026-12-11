# Database updates for existing sites

`prisma/migrations/` is created on your machine by `npx prisma migrate dev --name init` (fresh install) — that
first migration already contains everything, so **a fresh install needs nothing from this folder**.

If your database was created with an older version, add each update below to your own `prisma/migrations/`
folder and apply it:

```bash
cp -r prisma/updates/20261121120000_login_security prisma/migrations/   # skip any you already copied
cp -r prisma/updates/20261205120000_invoices prisma/migrations/
cp -r prisma/updates/20261211120000_calendar_sync prisma/migrations/
cp -r prisma/updates/20261212120000_more_calendars prisma/migrations/
npx prisma migrate deploy      # VPS / production
# or, on your laptop:  npx prisma migrate dev
```

| Update | What it adds |
|---|---|
| `20261121120000_login_security` | `User.sessionVersion` (sign out everywhere) and the `LoginAttempt` table (3 wrong passwords → 1 hour lock) |
| `20261205120000_invoices` | The `Invoice` and `InvoiceCounter` tables (Admin → Invoices, PDF invoices on booking emails). New tables only — nothing existing is changed |
| `20261211120000_calendar_sync` | Airbnb / iCal calendar sync: four new columns on `Room` (`icalToken`, `icalImportUrl`, `icalSyncedAt`, `icalSyncError`) and the `ExternalBlock` table. Nothing existing is changed |
| `20261212120000_more_calendars` | More calendar links per room (Agoda, MakeMyTrip, Booking.com …): the new `CalendarFeed` table. Nothing existing is changed |
