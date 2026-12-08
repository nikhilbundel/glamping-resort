'use client';

import { useEffect } from 'react';

type Tag = (...args: unknown[]) => void;

const wasSent = (key: string) => {
  try {
    return !!localStorage.getItem(key);
  } catch {
    return false;
  }
};
const markSent = (key: string) => {
  try {
    localStorage.setItem(key, '1');
  } catch {}
};

/**
 * Tells Google Analytics / Google Ads and the Meta Pixel that a booking was paid: value, currency and
 * booking code (so a page refresh isn't counted twice). The guest's email is passed to Google only, for
 * enhanced conversions; Google hashes it before it leaves the browser.
 */
export function PurchaseEvent({ code, value, email, item }: { code: string; value: number; email: string; item: string }) {
  // Google
  useEffect(() => {
    const key = `purchase-sent:${code}`;
    if (wasSent(key)) return;
    const w = window as unknown as { dataLayer?: unknown[]; gtag?: Tag };
    w.dataLayer = w.dataLayer || [];
    const gtag: Tag =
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
    markSent(key);
  }, [code, value, email, item]);

  // Meta: the Pixel only exists once cookies are accepted and may load after this page, so wait for it.
  useEffect(() => {
    const key = `meta-purchase-sent:${code}`;
    if (wasSent(key)) return;
    let tries = 0;
    const send = () => {
      const fbq = (window as unknown as { fbq?: Tag }).fbq;
      if (typeof fbq !== 'function') return false;
      fbq('track', 'Purchase', { value, currency: 'INR', content_name: item, content_type: 'product', content_ids: [code] }, { eventID: code });
      markSent(key);
      return true;
    };
    if (send()) return;
    const timer = setInterval(() => {
      if (send() || ++tries >= 240) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [code, value, item]);
  return null;
}
