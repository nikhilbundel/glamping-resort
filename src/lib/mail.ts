import 'server-only';
import nodemailer from 'nodemailer';

/**
 * Outgoing email (booking confirmations, enquiry alerts).
 * .env: SMTP_HOST · SMTP_PORT · SMTP_SECURE · SMTP_USER · SMTP_PASS · MAIL_FROM
 * Gmail: SMTP_HOST=smtp.gmail.com, SMTP_PORT=465 (SSL) or 587 (STARTTLS), SMTP_PASS = a 16-letter App Password.
 */
export function mailConfigured() {
  return !!process.env.SMTP_HOST;
}

function smtpOptions() {
  const port = Number(process.env.SMTP_PORT || 587);
  // Port 465 always uses SSL from the start; 587 / 25 upgrade with STARTTLS. SMTP_SECURE=true/false overrides.
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
  return { host: process.env.SMTP_HOST, port, secure };
}

/** Safe summary of the mail settings for the admin (never includes the password). */
export function mailStatus() {
  const o = smtpOptions();
  return {
    configured: mailConfigured(),
    host: o.host || '',
    port: o.port,
    secure: o.secure,
    user: process.env.SMTP_USER || '',
    hasPassword: !!process.env.SMTP_PASS,
    from: process.env.MAIL_FROM || process.env.SMTP_USER || '',
  };
}

/** Sends one email. Returns false when SMTP isn't set up; throws if the mail server refuses it. */
export type MailAttachment = { filename: string; content: Buffer; contentType?: string };

export async function sendMail(opts: { to: string; subject: string; html: string; text?: string; replyTo?: string; attachments?: MailAttachment[] }) {
  if (!mailConfigured()) {
    console.info('[mail] SMTP not configured — skipping email:', opts.subject);
    return false;
  }
  const transport = nodemailer.createTransport({
    ...smtpOptions(),
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    // never let a slow / unreachable mail server hang a request
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  await transport.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, ...opts });
  return true;
}

export function escapeHtml(s: unknown) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
