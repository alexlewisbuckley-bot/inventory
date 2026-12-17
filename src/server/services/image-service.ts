import { createHash } from 'node:crypto'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db, withTransaction } from '../db/client'
import { referenceImages, watchImages, watches } from '../db/schema'
import { recordAudit } from './audit'
import { newId } from '@/lib/ids'
import { NotFoundError, ValidationError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import type { SessionUser } from '../auth/session'
import { IMAGE_KIND_LABELS } from '@/lib/enums'
import type { ImageKind, ImageOrigin } from '@/lib/enums'

/** Formats browsers render natively and that compress well for photographs. */
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

/**
 * Hard ceiling per image.
 *
 * The browser downscales before upload, so anything arriving above this is
 * either a very large original or a client that skipped the resize. 4 MB also
 * keeps requests inside the body limit serverless platforms impose.
 */
const MAX_BYTES = 4 * 1024 * 1024

export interface ImageSummary {
  id: string
  kind: ImageKind
  /**
   * Whether the public may be shown it. See migration 0082: a scanning
   * photograph contains a watch and was published on the strength of it.
   */
  origin: ImageOrigin
  mimeType: string
  byteSize: number
  width: number | null
  height: number | null
  caption: string | null
  sortOrder: number
  createdAt: Date
  /** How many photographs this one stood in for. Nought unless replacing. */
  replaced?: number
}

/** Metadata only — the bytes are fetched separately so lists stay light. */
export async function listImages(watchId: string): Promise<ImageSummary[]> {
  const rows = await db
    .select({
      id: watchImages.id, kind: watchImages.kind, origin: watchImages.origin,
      mimeType: watchImages.mimeType,
      byteSize: watchImages.byteSize, width: watchImages.width, height: watchImages.height,
      caption: watchImages.caption, sortOrder: watchImages.sortOrder, createdAt: watchImages.createdAt,
    })
    .from(watchImages)
    .where(eq(watchImages.watchId, watchId))
    .orderBy(asc(watchImages.kind), asc(watchImages.sortOrder), asc(watchImages.createdAt))
  return rows.map((row) => ({ ...row, kind: row.kind as ImageKind, origin: row.origin as ImageOrigin }))
}

/**
 * The bytes of one photograph, for a reader who is allowed some of them.
 *
 * `kinds` is the list the caller may see. It is a parameter rather than a
 * filter applied afterwards because the two readers of this are not equal: we
 * see everything a watch has, and a dealer signed in to the catalogue sees
 * the watch and the trade shot and no paperwork at all. Passing nothing means
 * every kind, which is what the inside of the building gets.
 */
export async function getImageBytes(id: string, kinds?: readonly ImageKind[]) {
  const rows = await db
    .select({ data: watchImages.data, mimeType: watchImages.mimeType, byteSize: watchImages.byteSize })
    .from(watchImages)
    .where(kinds
      ? and(eq(watchImages.id, id), inArray(watchImages.kind, [...kinds]))
      : eq(watchImages.id, id))
    .limit(1)
  return rows[0] ?? null
}

export async function addImage(
  input: {
    watchId: string; kind: ImageKind; mimeType: string; data: Buffer
    width?: number; height?: number; caption?: string | null
    /**
     * Where it came from, which decides whether the public may see it.
     *
     * Required rather than defaulted, because the default is the thing
     * that went wrong: a photograph taken to be read contains a watch,
     * was classified WATCH quite correctly, and was published on the
     * strength of it. A caller that has to say is a caller that cannot
     * forget. See migration 0082.
     */
    origin: ImageOrigin
    /**
     * Stand in for the photographs this watch already has of this kind,
     * rather than joining them.
     *
     * Added photographs sort after the ones already there, and everything
     * that shows one watch — the table, the gallery, the shop — shows the
     * first. So adding to a watch that already has a photograph changes
     * nothing anybody can see, which is right when you are building up a
     * gallery and wrong when you have just taken a better picture. The
     * caller has to say which it is; it is never assumed, because the
     * other reading deletes somebody's photographs.
     */
    replace?: boolean
  },
  actor: SessionUser,
): Promise<ImageSummary> {
  if (!(ALLOWED_TYPES as readonly string[]).includes(input.mimeType)) {
    throw new ValidationError('Only JPEG, PNG and WebP images can be uploaded.')
  }
  if (input.data.byteLength === 0) {
    throw new ValidationError('That file appears to be empty.')
  }
  if (input.data.byteLength > MAX_BYTES) {
    throw new ValidationError(
      `Images must be under ${Math.round(MAX_BYTES / 1024 / 1024)} MB. This one is ${(input.data.byteLength / 1024 / 1024).toFixed(1)} MB.`,
    )
  }

  const watch = await db
    .select({ id: watches.id, stockNo: watches.stockNo, brandId: watches.brandId, reference: watches.model })
    .from(watches).where(eq(watches.id, input.watchId)).limit(1)
  if (!watch[0]) throw new NotFoundError('Watch')

  const existing = await db.select({ id: watchImages.id }).from(watchImages)
    .where(and(eq(watchImages.watchId, input.watchId), eq(watchImages.kind, input.kind)))

  const replacing = input.replace ? existing.length : 0
  const sortOrder = input.replace ? 0 : existing.length
  const id = newId('img')

  // One transaction: a removal that commits without its replacement would
  // leave the watch with no photograph at all.
  await withTransaction(async () => {
    if (replacing > 0) {
      await db.delete(watchImages)
        .where(and(eq(watchImages.watchId, input.watchId), eq(watchImages.kind, input.kind)))
    }
    await db.insert(watchImages).values({
      id,
      watchId: input.watchId,
      kind: input.kind,
      origin: input.origin,
      mimeType: input.mimeType,
      byteSize: input.data.byteLength,
      width: input.width ?? null,
      height: input.height ?? null,
      data: input.data,
      caption: input.caption ?? null,
      sortOrder,
      createdById: actor.id,
    })
  })

  // Bank it against the reference as well, so the next watch of this model
  // does not need the photograph taken again. Photographs of the watch only,
  // and never allowed to fail the upload that produced them.
  if (input.kind === 'WATCH') {
    await bankPhotograph({
      brandId: watch[0].brandId,
      reference: watch[0].reference,
      mimeType: input.mimeType,
      data: input.data,
      width: input.width ?? null,
      height: input.height ?? null,
    }, actor.id)
  }

  await recordAudit({
    entityType: 'Watch', entityId: input.watchId, action: 'UPDATE', actorId: actor.id,
    summary: replacing > 0
      ? `Image replaced on stock ${watch[0].stockNo} (${replacing} removed)`
      : `Image added to stock ${watch[0].stockNo}`,
  })

  return {
    id, kind: input.kind, origin: input.origin, mimeType: input.mimeType, byteSize: input.data.byteLength,
    width: input.width ?? null, height: input.height ?? null,
    caption: input.caption ?? null, sortOrder, createdAt: new Date(), replaced: replacing,
  }
}

export async function deleteImage(id: string, actor: SessionUser): Promise<void> {
  const rows = await db.select({ watchId: watchImages.watchId }).from(watchImages)
    .where(eq(watchImages.id, id)).limit(1)
  if (!rows[0]) throw new NotFoundError('Image')

  await db.delete(watchImages).where(eq(watchImages.id, id))
  await recordAudit({
    entityType: 'Watch', entityId: rows[0].watchId, action: 'UPDATE', actorId: actor.id,
    summary: 'Image removed',
  })
}

export { ALLOWED_TYPES, MAX_BYTES }

/* ------------------------------------------------------------------ *
 * The reference library.
 *
 * A photograph of a 179383 is a photograph of every 179383, and until this
 * existed one lived only on the watch it was uploaded to — so when that watch
 * sold its picture went with it, and the next one of the same model was
 * photographed again from scratch.
 * ------------------------------------------------------------------ */

/** One reference, one shelf: upper-cased with every separator removed. */
export function referenceKey(reference: string): string {
  return reference.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export interface LibraryImage {
  id: string
  label: string
  width: number | null
  height: number | null
  byteSize: number
  createdAt: Date
}

/**
 * Put a photograph on the shelf for its reference.
 *
 * Quiet and idempotent. The unique index on the bytes is what makes it so:
 * the same photograph uploaded to three watches of one reference is banked
 * once, and a library that listed it three times is a library nobody scrolls
 * to the end of.
 *
 * Never throws into the caller. Banking is a convenience for next month; an
 * upload that worked must not be reported as failed because the shelf did
 * not take it.
 */
export async function bankPhotograph(
  input: {
    brandId: string; reference: string; mimeType: string; data: Buffer
    width: number | null; height: number | null
  },
  actorId: string | null,
): Promise<void> {
  const key = referenceKey(input.reference)
  if (!key) return
  try {
    await db.insert(referenceImages).values({
      id: newId('ref'),
      brandId: input.brandId,
      reference: key,
      label: input.reference,
      mimeType: input.mimeType,
      byteSize: input.data.byteLength,
      width: input.width,
      height: input.height,
      data: input.data,
      digest: createHash('sha256').update(input.data).digest('hex'),
      createdById: actorId,
    }).onConflictDoNothing()
  } catch (error) {
    logger.warn('could not bank a reference photograph', { error: (error as Error).message })
  }
}

/** Everything on the shelf for one reference, newest first. */
export async function listLibrary(brandId: string, reference: string): Promise<LibraryImage[]> {
  const key = referenceKey(reference)
  if (!key) return []
  return db
    .select({
      id: referenceImages.id,
      label: referenceImages.label,
      width: referenceImages.width,
      height: referenceImages.height,
      byteSize: referenceImages.byteSize,
      createdAt: referenceImages.createdAt,
    })
    .from(referenceImages)
    .where(and(eq(referenceImages.brandId, brandId), eq(referenceImages.reference, key)))
    .orderBy(desc(referenceImages.createdAt))
}

/** How many watches of each reference the shelf can already dress. */
export async function libraryCounts(): Promise<Map<string, number>> {
  const rows = await db
    .select({ brandId: referenceImages.brandId, reference: referenceImages.reference, n: sql<number>`count(*)::int` })
    .from(referenceImages)
    .groupBy(referenceImages.brandId, referenceImages.reference)
  return new Map(rows.map((r) => [`${r.brandId}:${r.reference}`, r.n]))
}

export async function getLibraryBytes(id: string) {
  const rows = await db
    .select({ data: referenceImages.data, mimeType: referenceImages.mimeType, byteSize: referenceImages.byteSize })
    .from(referenceImages)
    .where(eq(referenceImages.id, id))
    .limit(1)
  return rows[0] ?? null
}

/**
 * Take a copy of a banked photograph for one watch.
 *
 * A copy, not a share. The watch owns its own row exactly as it would for an
 * upload, so one watch selling and being cleaned up cannot pull a picture out
 * from under another listing — and nothing in the gallery says where it came
 * from, because to this watch it is simply its photograph.
 *
 * The shelf is only ever read here, so a watch may only take an image banked
 * under its own brand and reference.
 */
export async function useLibraryImage(
  input: { watchId: string; referenceImageId: string },
  actor: SessionUser,
): Promise<ImageSummary> {
  const watch = await db
    .select({ id: watches.id, stockNo: watches.stockNo, brandId: watches.brandId, reference: watches.model })
    .from(watches).where(eq(watches.id, input.watchId)).limit(1)
  if (!watch[0]) throw new NotFoundError('Watch')

  const source = await db.select().from(referenceImages)
    .where(eq(referenceImages.id, input.referenceImageId)).limit(1)
  if (!source[0]) throw new NotFoundError('Photograph')

  // Same brand, same reference. Otherwise this is a photograph of a different
  // watch being put on this one, which is the whole thing the matcher refuses
  // to do by accident.
  if (source[0].brandId !== watch[0].brandId
    || source[0].reference !== referenceKey(watch[0].reference)) {
    throw new ValidationError('That photograph belongs to a different reference.')
  }

  const existing = await db.select({ id: watchImages.id }).from(watchImages)
    .where(and(eq(watchImages.watchId, input.watchId), eq(watchImages.kind, 'WATCH')))

  const id = newId('img')
  await db.insert(watchImages).values({
    id,
    watchId: input.watchId,
    kind: 'WATCH',
    // Taken off the shelf by a person, so publishable like any other
    // gallery photograph.
    origin: 'UPLOAD',
    mimeType: source[0].mimeType,
    byteSize: source[0].byteSize,
    width: source[0].width,
    height: source[0].height,
    data: source[0].data,
    caption: null,
    sortOrder: existing.length,
    createdById: actor.id,
  })

  await recordAudit({
    entityType: 'Watch', entityId: input.watchId, action: 'UPDATE', actorId: actor.id,
    summary: `Photograph added to stock ${watch[0].stockNo} from the ${source[0].label} library`,
  })

  return {
    id, kind: 'WATCH', origin: 'UPLOAD', mimeType: source[0].mimeType, byteSize: source[0].byteSize,
    width: source[0].width, height: source[0].height,
    caption: null, sortOrder: existing.length, createdAt: new Date(),
  }
}

/**
 * Dress a freshly created watch from the shelf, if there is anything on it.
 *
 * Used by the importer: twenty watches booked in from a sheet, fourteen of
 * them references photographed before, and those fourteen arrive with a
 * picture rather than a grey box. Returns how many were dressed.
 */
export async function dressFromLibrary(
  watchIds: Array<{ id: string; brandId: string; reference: string }>,
  actorId: string,
): Promise<number> {
  let dressed = 0
  for (const watch of watchIds) {
    const key = referenceKey(watch.reference)
    if (!key) continue
    const found = await db.select().from(referenceImages)
      .where(and(eq(referenceImages.brandId, watch.brandId), eq(referenceImages.reference, key)))
      .orderBy(desc(referenceImages.createdAt))
      .limit(1)
    if (!found[0]) continue
    await db.insert(watchImages).values({
      id: newId('img'),
      watchId: watch.id,
      kind: 'WATCH',
      /*
       * The reference library is curated stock photography of a model,
       * put there deliberately — it is the one automatic path whose
       * output belongs on a website.
       */
      origin: 'UPLOAD',
      mimeType: found[0].mimeType,
      byteSize: found[0].byteSize,
      width: found[0].width,
      height: found[0].height,
      data: found[0].data,
      caption: null,
      sortOrder: 0,
      createdById: actorId,
    })
    dressed += 1
  }
  return dressed
}

/**
 * Take a photograph off the shelf.
 *
 * Only the library copy. Watches that already took one hold their own row and
 * keep it — the whole reason this is a copy and not a share is that a watch's
 * gallery should not change because something happened somewhere else.
 */
export async function removeLibraryImage(id: string, actor: SessionUser): Promise<void> {
  const rows = await db.select({ label: referenceImages.label }).from(referenceImages)
    .where(eq(referenceImages.id, id)).limit(1)
  if (!rows[0]) throw new NotFoundError('Photograph')

  await db.delete(referenceImages).where(eq(referenceImages.id, id))
  await recordAudit({
    entityType: 'Watch', entityId: 'library', action: 'UPDATE', actorId: actor.id,
    summary: `Photograph removed from the ${rows[0].label} library`,
  })
}

/**
 * Say whether photographs may be published, and record who said it.
 *
 * The audit entry is the point as much as the column is. Publishing a
 * photograph is a decision about what leaves the building, and the
 * question afterwards is never "what is published" — the page answers
 * that — but "who published it, and when".
 */
/**
 * Move a photograph into another section.
 *
 * The remedy for the ones already filed wrong, which is most of them: the
 * filing rule only decides where a picture arriving now goes, and every
 * scan taken before it existed is sitting in the Watch section. Without
 * this the only way to move one is to delete it and upload it again,
 * which loses the thing somebody wanted to keep.
 *
 * Moving out of WATCH never publishes anything, and moving into it does
 * not either — origin is a separate question with its own control, and a
 * picture dragged into the Watch section is still not on the website
 * until somebody says so.
 */
export async function setImageKind(
  imageIds: string[],
  kind: ImageKind,
  actor: SessionUser,
): Promise<number> {
  if (imageIds.length === 0) return 0

  const rows = await db
    .select({ id: watchImages.id, watchId: watchImages.watchId })
    .from(watchImages)
    .where(inArray(watchImages.id, imageIds))
  if (rows.length === 0) return 0

  await db.update(watchImages)
    .set({ kind })
    .where(inArray(watchImages.id, rows.map((row) => row.id)))

  for (const watchId of new Set(rows.map((row) => row.watchId))) {
    const count = rows.filter((row) => row.watchId === watchId).length
    await recordAudit({
      entityType: 'Watch',
      entityId: watchId,
      action: 'UPDATE',
      actorId: actor.id,
      summary: `${count} ${count === 1 ? 'photograph' : 'photographs'} moved to ${IMAGE_KIND_LABELS[kind]}`,
    })
  }

  logger.info('image kind set', { images: rows.length, kind, actorId: actor.id })
  return rows.length
}

export async function setImageOrigin(
  imageIds: string[],
  origin: ImageOrigin,
  actor: SessionUser,
): Promise<number> {
  if (imageIds.length === 0) return 0

  const rows = await db
    .select({ id: watchImages.id, watchId: watchImages.watchId })
    .from(watchImages)
    .where(inArray(watchImages.id, imageIds))
  if (rows.length === 0) return 0

  await db.update(watchImages)
    .set({ origin })
    .where(inArray(watchImages.id, rows.map((row) => row.id)))

  /*
   * One entry per watch rather than per photograph: the question asked
   * afterwards is which watch went on the website, not which of its six
   * pictures did.
   */
  for (const watchId of new Set(rows.map((row) => row.watchId))) {
    const count = rows.filter((row) => row.watchId === watchId).length
    await recordAudit({
      entityType: 'Watch',
      entityId: watchId,
      action: 'UPDATE',
      actorId: actor.id,
      summary: origin === 'UPLOAD'
        ? `${count} ${count === 1 ? 'photograph' : 'photographs'} confirmed for the website`
        : `${count} ${count === 1 ? 'photograph' : 'photographs'} taken off the website`,
    })
  }

  logger.info('image origin set', { images: rows.length, origin, actorId: actor.id })
  return rows.length
}
