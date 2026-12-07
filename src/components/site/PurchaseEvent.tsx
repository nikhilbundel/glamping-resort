'use client';

import { useEffect } from 'react';

type Gtag = (...args: unknown[]) => void;

/**
 * Tells Google Analytics / Google Ads that a booking was paid: value, currency and booking code
 * (so a page refresh isn't counted twice). The guest's email is passed for enhanced conversions;
 * Google hashes it before it leaves the browser.
 */
export function PurchaseEvent({ code, value, email, item }: { code: string; value: number; email: string; item: string }) {
  useEffect(() => {
    const key = `purchase-sent:${code}`;
    try {
      if (localStorage.getItem(key)) return;
    } catch {}
    const w = window as unknown as { dataLayer?: unknown[]; gtag?: Gtag };
    w.dataLayer = w.dataLayer || [];
    const gtag: Gtag =
      w.gtag ||
      function () {
        // eslint-disable-next-line prefer-rest-params
        w.dataLayer!.push(arguments);
      };
    if (email) gtag('set', 'user_data', { email: email.trim().toLowerCase() });
    gtag('event', 'purchase', {
      transaction_id: code,
      value,
      currency: 'INR',
      items: [{ item_id: code, item_name: item, price: value, quantity: 1 }],
    });
    try {
      localStorage.setItem(key, '1');
    } catch {}
  }, [code, value, email, item]);
  return null;
}
