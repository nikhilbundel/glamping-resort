/**
 * Invoice maths — shared by the server and the admin's invoice form (no secrets, no database).
 * Every price on the site INCLUDES GST, so the invoice works backwards:
 *   CGST = SGST = amount × (rate/2) / (100 + rate),  taxable = amount − CGST − SGST
 * All amounts are integers in paise to avoid rounding drift.
 */

export type Party = { name: string; email?: string; phone?: string; address?: string; gstin?: string };
export type Seller = Party & { stateName?: string; stateCode?: string; logoUrl?: string | null; footerNote?: string; siteUrl?: string };
export type InvoiceLine = {
  description: string;
  sac?: string;
  qty: number;
  unit: number; // paise per item, incl. GST
  amount: number; // paise, incl. GST (qty × unit)
  rate: number; // GST %
  taxable: number;
  cgst: number;
  sgst: number;
};
export type InvoiceRates = { gstMode?: string; threshold?: number | string; lowRate?: number | string; highRate?: number | string; fixedRate?: number | string };

// ── money ──
export const toPaise = (rupees: number) => Math.round(rupees * 100);
export const fmtPaise = (p: number) => (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Split a GST-inclusive amount. CGST and SGST are always equal (each half rounded to the paisa);
 * the taxable value takes whatever is left, so taxable + CGST + SGST is exactly the amount paid.
 */
export function splitGst(amount: number, rate: number) {
  if (!rate) return { taxable: amount, cgst: 0, sgst: 0 };
  const half = Math.round((amount * (rate / 2)) / (100 + rate));
  return { taxable: amount - 2 * half, cgst: half, sgst: half };
}

export function makeLine(description: string, unit: number, qty: number, rate: number, sac?: string, gst = true): InvoiceLine {
  const amount = unit * qty;
  const r = gst ? rate : 0;
  return { description, sac: sac || undefined, qty, unit, amount, rate: r, ...splitGst(amount, r) };
}

export function totals(lines: InvoiceLine[]) {
  return lines.reduce((t, l) => ({ total: t.total + l.amount, taxable: t.taxable + l.taxable, cgst: t.cgst + l.cgst, sgst: t.sgst + l.sgst }), { total: 0, taxable: 0, cgst: 0, sgst: 0 });
}

/**
 * GST rate for one room night. `nightIncl` is the guest's price for that night INCLUDING GST and extra-guest charges.
 * "auto": the lower rate applies when the value before GST is within the limit (e.g. ₹7,500), otherwise the higher rate.
 */
export function roomRateFor(nightIncl: number, inv: InvoiceRates) {
  const n = (v: unknown, d: number) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
  if (inv.gstMode === 'fixed') return n(inv.fixedRate, 18);
  const low = n(inv.lowRate, 5);
  const high = n(inv.highRate, 18);
  const limit = n(inv.threshold, 7500);
  return nightIncl / (1 + low / 100) <= limit ? low : high;
}

// ── dates ──
const IST = 5.5 * 36e5;
/** Indian financial year (April–March) of a moment, e.g. 2026-27. */
export function financialYear(d = new Date()) {
  const ist = new Date(d.getTime() + IST);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
export const dayLabel = (k: string | Date) => new Date(typeof k === 'string' ? `${k}T00:00:00Z` : k).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });


/** Amount in words, Indian style (lakh / crore). */
export function rupeesInWords(paise: number) {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ''}`);
  const three = (n: number) => `${n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? ' ' : ''}` : ''}${n % 100 ? two(n % 100) : ''}`;
  const words = (n: number): string => {
    if (n === 0) return 'Zero';
    const parts: string[] = [];
    const crore = Math.floor(n / 1e7);
    const lakh = Math.floor((n % 1e7) / 1e5);
    const thousand = Math.floor((n % 1e5) / 1e3);
    const rest = n % 1e3;
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (rest) parts.push(three(rest));
    return parts.join(' ');
  };
  const r = Math.floor(paise / 100);
  const p = paise % 100;
  return `Rupees ${words(r)}${p ? ` and ${two(p)} Paise` : ''} Only`;
}
