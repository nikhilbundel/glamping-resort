import 'server-only';
import type { Metadata } from 'next';
import type { Settings } from './data';
import type { ImageValue } from './types';
import { siteUrl } from './utils';

type SeoInput = {
  title?: string | null;
  seoTitle?: string | null;
  description?: string | null;
  ogImage?: ImageValue | null;
  canonical?: string | null;
  noindex?: boolean;
  path: string;
  type?: 'website' | 'article';
  publishedTime?: string;
};

export function buildMetadata(s: Settings, input: SeoInput): Metadata {
  const rawTitle = input.seoTitle || input.title;
  const title = rawTitle ? (s.seo.titleTemplate || '%s').replace('%s', rawTitle) : s.seo.defaultTitle;
  const description = input.description || s.seo.defaultDescription;
  const img = input.ogImage?.url ? input.ogImage : s.seo.ogImage;
  const imageUrl = img?.url ? (img.url.startsWith('http') ? img.url : siteUrl(img.url)) : undefined;
  const noindex = input.noindex || s.seo.noindexSite;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: input.canonical || siteUrl(input.path) },
    robots: noindex ? { index: false, follow: false } : { index: true, follow: true },
    openGraph: {
      title,
      description,
      url: siteUrl(input.path),
      siteName: s.general.siteName,
      type: input.type || 'website',
      images: imageUrl ? [{ url: imageUrl, width: img?.width || 1200, height: img?.height || 630, alt: img?.alt }] : undefined,
      ...(input.publishedTime ? { publishedTime: input.publishedTime } : {}),
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: imageUrl ? [imageUrl] : undefined,
      site: s.seo.twitterHandle || undefined,
    },
  };
}

/** "1:00 PM" → "13:00" (schema.org wants 24-hour times). */
function to24h(t?: string | null) {
  const m = String(t || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/i);
  if (!m) return undefined;
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase() === 'p') h += 12;
  return `${String(h).padStart(2, '0')}:${m[2] || '00'}`;
}

const AMENITIES = ['Private outdoor hot tub', 'Free Wi-Fi', 'Heated rooms', 'On-site café (Cafe Bistro)', 'Outdoor projector', 'Pool table', 'Table tennis', 'Bonfire area', 'Mountain views'];

export function lodgingJsonLd(s: Settings) {
  const sameAs = s.social.links.map((l) => l.url).filter(Boolean);
  return {
    '@context': 'https://schema.org',
    '@type': 'LodgingBusiness',
    name: s.general.siteName,
    description: s.seo.defaultDescription,
    url: siteUrl('/'),
    telephone: s.contact.phones[0],
    email: s.contact.email,
    priceRange: s.seo.priceRange || undefined,
    image: s.seo.ogImage?.url ? [s.seo.ogImage.url.startsWith('http') ? s.seo.ogImage.url : siteUrl(s.seo.ogImage.url)] : undefined,
    address: { '@type': 'PostalAddress', streetAddress: s.contact.address, addressLocality: s.general.location, addressRegion: 'Himachal Pradesh', addressCountry: 'IN' },
    ...(s.contact.latitude && s.contact.longitude ? { geo: { '@type': 'GeoCoordinates', latitude: s.contact.latitude, longitude: s.contact.longitude } } : {}),
    sameAs: sameAs.length ? sameAs : undefined,
    ...(s.contact.latitude && s.contact.longitude ? { hasMap: `https://www.google.com/maps?q=${s.contact.latitude},${s.contact.longitude}` } : {}),
    checkinTime: to24h(s.booking?.checkInTime),
    checkoutTime: to24h(s.booking?.checkOutTime),
    amenityFeature: AMENITIES.map((name) => ({ '@type': 'LocationFeatureSpecification', name, value: true })),
  };
}

export function breadcrumbJsonLd(items: { name: string; path: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: siteUrl(it.path) })),
  };
}

/** Rooms on a stay page, with their starting price, so Google can show prices in results. */
export function roomsJsonLd(s: Settings, path: string, rooms: { name: string; description?: string | null; image?: string | null; price?: number | null; maxGuests?: number | null }[]) {
  const abs = (u?: string | null) => (u ? (u.startsWith('http') ? u : siteUrl(u)) : undefined);
  return {
    '@context': 'https://schema.org',
    '@graph': rooms.map((r) => ({
      '@type': 'HotelRoom',
      name: r.name,
      description: r.description || undefined,
      image: abs(r.image),
      url: siteUrl(path),
      ...(r.maxGuests ? { occupancy: { '@type': 'QuantitativeValue', maxValue: r.maxGuests } } : {}),
      containedInPlace: { '@type': 'LodgingBusiness', name: s.general.siteName, url: siteUrl('/') },
      ...(r.price
        ? { offers: { '@type': 'Offer', price: r.price, priceCurrency: 'INR', availability: 'https://schema.org/InStock', url: siteUrl(path), priceSpecification: { '@type': 'UnitPriceSpecification', price: r.price, priceCurrency: 'INR', unitText: 'night' } } }
        : {}),
    })),
  };
}

export function attractionJsonLd(s: Settings, a: { title: string; description?: string | null; image?: string | null; path: string }) {
  const img = a.image ? (a.image.startsWith('http') ? a.image : siteUrl(a.image)) : undefined;
  return {
    '@context': 'https://schema.org',
    '@type': 'TouristAttraction',
    name: a.title,
    description: a.description || undefined,
    image: img,
    url: siteUrl(a.path),
    address: { '@type': 'PostalAddress', addressLocality: s.general.location, addressRegion: 'Himachal Pradesh', addressCountry: 'IN' },
    isAccessibleForFree: true,
  };
}

export function faqJsonLd(items: { question: string; answer: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
  };
}
