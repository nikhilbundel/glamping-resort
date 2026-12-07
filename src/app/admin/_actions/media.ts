'use server';

import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { run } from '@/lib/action';
import { cropStored, deleteStoredFile } from '@/lib/media';
import { logActivity, diff } from '@/lib/audit';
import { slugify } from '@/lib/utils';
import { revalidateSite } from '@/lib/revalidate';

export async function listMedia(params: { q?: string; folder?: string; type?: 'image' | 'file' | 'video' | 'all'; take?: number; skip?: number }) {
  return run(async () => {
    await requireUser();
    const where: Prisma.MediaWhereInput = {};
    if (params.q) where.OR = [{ alt: { contains: params.q } }, { filename: { contains: params.q } }];
    if (params.folder) where.folder = params.folder;
    if (params.type === 'image') where.mime = { startsWith: 'image/' };
    if (params.type === 'file') where.mime = { startsWith: 'application/' };
    if (params.type === 'video') where.mime = { startsWith: 'video/' };
    const [items, total, folders] = await Promise.all([
      prisma.media.findMany({ where, orderBy: { createdAt: 'desc' }, take: params.take ?? 60, skip: params.skip ?? 0 }),
      prisma.media.count({ where }),
      prisma.media.findMany({ distinct: ['folder'], select: { folder: true }, orderBy: { folder: 'asc' } }),
    ]);
    return { items, total, folders: folders.map((f) => f.folder) };
  });
}

const updateSchema = z.object({
  alt: z.string().trim().min(1, 'Alt text is required').max(500),
  folder: z.string().trim().min(1).max(60).transform((f) => slugify(f) || 'general'),
  focalX: z.coerce.number().min(0).max(100),
  focalY: z.coerce.number().min(0).max(100),
});


/** Pages keep their own copy of each image's alt text, so copy a new alt from the
 *  Media Library into every place that uses this file (sections, settings, collections). */
function withAlt(value: unknown, url: string, alt: string): { value: unknown; changed: boolean } {
  let changed = false;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(o)) out[k] = walk(o[k]);
      if (o.url === url && out.alt !== alt) {
        out.alt = alt;
        changed = true;
      }
      return out;
    }
    return v;
  };
  const value2 = walk(value);
  return { value: value2, changed };
}

async function syncAlt(url: string, alt: string) {
  const J = (v: unknown) => v as Prisma.InputJsonValue;
  for (const s of await prisma.section.findMany()) {
    const a = withAlt(s.data, url, alt);
    const b = s.draftData == null ? { value: s.draftData, changed: false } : withAlt(s.draftData, url, alt);
    if (a.changed || b.changed) await prisma.section.update({ where: { id: s.id }, data: { data: J(a.value), ...(b.changed ? { draftData: J(b.value) } : {}) } });
  }
  for (const s of await prisma.setting.findMany()) {
    const a = withAlt(s.value, url, alt);
    if (a.changed) await prisma.setting.update({ where: { key: s.key }, data: { value: J(a.value) } });
  }
  for (const p of await prisma.page.findMany({ select: { id: true, ogImage: true } })) {
    if (p.ogImage == null) continue;
    const a = withAlt(p.ogImage, url, alt);
    if (a.changed) await prisma.page.update({ where: { id: p.id }, data: { ogImage: J(a.value) } });
  }
  for (const r of await prisma.room.findMany({ select: { id: true, images: true } })) {
    if (r.images == null) continue;
    const a = withAlt(r.images, url, alt);
    if (a.changed) await prisma.room.update({ where: { id: r.id }, data: { images: J(a.value) } });
  }
  for (const r of await prisma.stay.findMany({ select: { id: true, image: true } })) {
    if (r.image == null) continue;
    const a = withAlt(r.image, url, alt);
    if (a.changed) await prisma.stay.update({ where: { id: r.id }, data: { image: J(a.value) } });
  }
  for (const r of await prisma.instagramPost.findMany({ select: { id: true, image: true } })) {
    if (r.image == null) continue;
    const a = withAlt(r.image, url, alt);
    if (a.changed) await prisma.instagramPost.update({ where: { id: r.id }, data: { image: J(a.value) } });
  }
  for (const r of await prisma.activity.findMany({ select: { id: true, image: true, gallery: true } })) {
    const a = r.image == null ? { value: r.image, changed: false } : withAlt(r.image, url, alt);
    const b = r.gallery == null ? { value: r.gallery, changed: false } : withAlt(r.gallery, url, alt);
    if (a.changed || b.changed) await prisma.activity.update({ where: { id: r.id }, data: { ...(a.changed ? { image: J(a.value) } : {}), ...(b.changed ? { gallery: J(b.value) } : {}) } });
  }
}

export async function updateMedia(id: string, values: unknown) {
  return run(async () => {
    const user = await requireUser();
    const d = updateSchema.parse(values);
    const before = await prisma.media.findUnique({ where: { id } });
    const m = await prisma.media.update({ where: { id }, data: d });
    if (before && before.alt !== m.alt) {
      await syncAlt(m.url, m.alt);
      revalidateSite();
    }
    await logActivity(user, 'update', 'media', id, `Updated media "${m.filename}"`, { where: `Media › ${m.url}`, changes: diff(before && { alt: before.alt, folder: before.folder, focalX: before.focalX, focalY: before.focalY }, d) });
    return m;
  });
}

/** Find every place a media URL is referenced (sections, settings, all collection rows). */
async function findUsage(url: string) {
  const needle = url;
  const hits: string[] = [];
  const check = (label: string, value: unknown) => {
    if (value && JSON.stringify(value).includes(needle)) hits.push(label);
  };
  const [sections, settings, menus, pages] = await Promise.all([
    prisma.section.findMany({ include: { page: { select: { title: true } } } }),
    prisma.setting.findMany(),
    prisma.menu.findMany(),
    prisma.page.findMany({ select: { title: true, ogImage: true } }),
  ]);
  sections.forEach((s) => check(`Page "${s.page.title}" → ${s.label || s.type}`, [s.data, s.draftData]));
  settings.forEach((s) => check(`Settings → ${s.key}`, s.value));
  menus.forEach((m) => check(`Menu → ${m.location}`, m.items));
  pages.forEach((p) => check(`Page SEO → ${p.title}`, p.ogImage));
  const collections: [string, Promise<Record<string, unknown>[]>][] = [
    ['Stay', prisma.stay.findMany()], ['Room', prisma.room.findMany()], ['Activity', prisma.activity.findMany()], ['Special arrangement', prisma.specialArrangement.findMany()],
    ['Testimonial', prisma.testimonial.findMany()], ['Media mention', prisma.mediaMention.findMany()], ['Award', prisma.award.findMany()], ['Team', prisma.teamMember.findMany()],
    ['Instagram', prisma.instagramPost.findMany()], ['Post', prisma.post.findMany()], ['Author', prisma.author.findMany()], ['FAQ', prisma.faq.findMany()],
  ];
  for (const [label, p] of collections) {
    for (const row of await p) check(`${label} → ${String(row.title || row.name || row.question || row.caption || row.id).slice(0, 60)}`, row);
  }
  return hits;
}

export async function mediaUsage(id: string) {
  return run(async () => {
    await requireUser();
    const m = await prisma.media.findUniqueOrThrow({ where: { id } });
    return findUsage(m.url);
  });
}

export async function deleteMedia(id: string, force = false) {
  return run(async () => {
    const user = await requireUser();
    const m = await prisma.media.findUniqueOrThrow({ where: { id } });
    const usage = await findUsage(m.url);
    if (usage.length && !force) return { deleted: false, usage };
    if (usage.length && user.role !== 'SUPER_ADMIN') throw new Error('This file is in use. Only a Super Admin can force-delete it.');
    const sameFileElsewhere = m.publicId ? await prisma.media.count({ where: { publicId: m.publicId, id: { not: id } } }) : 0;
    await prisma.media.delete({ where: { id } });
    if (!sameFileElsewhere) await deleteStoredFile(m.url, m.publicId, m.mime);
    await logActivity(user, 'delete', 'media', id, `Deleted media "${m.filename}"${usage.length ? ' (forced)' : ''}`, { where: `Media › ${m.url}`, note: usage.length ? `Was still used in: ${usage.join('; ')}` : undefined });
    return { deleted: true, usage: [] as string[] };
  });
}

export async function cropMedia(id: string, rect: { x: number; y: number; width: number; height: number }) {
  return run(async () => {
    const user = await requireUser();
    const m = await prisma.media.findUniqueOrThrow({ where: { id } });
    if (!m.mime.startsWith('image/')) throw new Error('Only images can be cropped');
    const stored = await cropStored(m, rect);
    const created = await prisma.media.create({ data: { ...stored, mime: stored.mime || m.mime, alt: m.alt, folder: m.folder } });
    await logActivity(user, 'create', 'media', created.id, `Cropped "${m.filename}" into a new image`, { where: `Media › ${created.url}`, note: `Cropped from ${m.url}` });
    return created;
  });
}
