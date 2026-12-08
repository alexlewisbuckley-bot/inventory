import { NextResponse, type NextRequest } from 'next/server'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { requireCapability } from '@/server/auth/session'
import { rateLimit, LIMITS } from '@/server/auth/rate-limit'
import { db } from '@/server/db/client'
import { brands, watchImages, watches } from '@/server/db/schema'
import { buildListingPdf } from '@/server/services/listing-pdf'
import { recordAudit } from '@/server/services/audit'
import { LISTING_BASES, type ListingLine } from '@/lib/listing'
import { CURRENCIES, BOX_PAPERS_LABELS, CONDITION_LABELS } from '@/lib/enums'
import { isAppError } from '@/lib/errors'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

/** Embedding twenty photographs takes longer than a page render. */
export const maxDuration = 60

/** At most this many watches on one list, so a request cannot be unbounded. */
const MAX_LINES = 60

const bodySchema = z.object({
  title: z.string().trim().min(1).max(120),
  preparedFor: z.string().trim().max(120).optional().transform((v) => v || null),
  basis: z.enum(LISTING_BASES),
  currency: z.enum(CURRENCIES),
  showTotal: z.boolean(),
  lines: z.array(z.object({
    watchId: z.string().trim().min(1),
    /*
     * The price as it is to be printed, in minor units of the listing's
     * currency — not converted here.
     *
     * The screen is where the margin was applied and where somebody
     * corrected a figure by hand; converting a typed number back into
     * base and forward again would print something they did not type.
     * Null is quoted on application.
     */
    priceMinor: z.number().int().min(0).nullable(),
  })).min(1).max(MAX_LINES),
})

/**
 * A list of watches, as a PDF somebody can send.
 *
 * Alex: "multi select watches and generate a PDF format product listing
 * based on either trade or retail with margin modification where
 * applicable."
 *
 * Behind `revenue:read`, which is the permission that governs what a
 * watch is asked for — this document is nothing but those figures, laid
 * out to be sent outside the building. Audited for the same reason: a
 * trade list is a price sheet, and who produced one and when is worth
 * being able to say afterwards.
 */
export async function POST(request: NextRequest) {
  try {
    const actor = await requireCapability('revenue:read')
    rateLimit({ key: `read:${actor.id}`, ...LIMITS.read })

    const parsed = bodySchema.safeParse(await request.json())
    if (!parsed.success) {
      return NextResponse.json({ error: 'That listing could not be read.' }, { status: 400 })
    }
    const input = parsed.data

    const ids = input.lines.map((line) => line.watchId)
    const rows = await db
      .select({
        id: watches.id,
        stockNo: watches.stockNo,
        model: watches.model,
        modelName: watches.modelName,
        brandName: brands.name,
        serial: watches.serial,
        year: watches.year,
        condition: watches.condition,
        boxPapers: watches.boxPapers,
      })
      .from(watches)
      .leftJoin(brands, eq(brands.id, watches.brandId))
      .where(and(inArray(watches.id, ids), isNull(watches.deletedAt)))

    if (rows.length === 0) {
      return NextResponse.json({ error: 'None of those watches could be found.' }, { status: 404 })
    }

    /*
     * The lead photograph of each, fetched in one query rather than one
     * per watch. A list of twenty is twenty round trips otherwise, and
     * the bytes are the slow part of this request already.
     */
    const pictures = await db
      .select({
        id: watchImages.id,
        watchId: watchImages.watchId,
        mimeType: watchImages.mimeType,
        data: watchImages.data,
      })
      .from(watchImages)
      .where(and(inArray(watchImages.watchId, ids), eq(watchImages.kind, 'WATCH')))
      .orderBy(asc(watchImages.sortOrder))

    const lead = new Map<string, { id: string; mimeType: string; bytes: Uint8Array }>()
    for (const picture of pictures) {
      if (lead.has(picture.watchId) || !picture.data) continue
      lead.set(picture.watchId, {
        id: picture.id,
        mimeType: picture.mimeType,
        bytes: new Uint8Array(picture.data),
      })
    }

    const byId = new Map(rows.map((row) => [row.id, row]))
    /*
     * Ordered by the request, not by the query.
     *
     * Somebody put this list together in an order on the screen; `in`
     * returns whatever the planner feels like. A list that reorders
     * itself between the screen and the document is a list nobody
     * trusts.
     */
    const lines: ListingLine[] = []
    const images = new Map<string, { mimeType: string; bytes: Uint8Array }>()
    for (const line of input.lines) {
      const row = byId.get(line.watchId)
      if (!row) continue
      const picture = lead.get(row.id)
      if (picture) images.set(picture.id, { mimeType: picture.mimeType, bytes: picture.bytes })
      lines.push({
        stockNo: row.stockNo,
        description: [row.brandName, row.model].filter(Boolean).join(' ')
          || row.modelName || 'Watch',
        serial: row.serial,
        year: row.year,
        condition: row.condition && row.condition !== 'UNKNOWN'
          ? CONDITION_LABELS[row.condition as keyof typeof CONDITION_LABELS] : null,
        boxPapers: row.boxPapers && row.boxPapers !== 'UNKNOWN'
          ? BOX_PAPERS_LABELS[row.boxPapers as keyof typeof BOX_PAPERS_LABELS] : null,
        priceMinor: line.priceMinor,
        imageId: picture?.id ?? null,
      })
    }

    const { bytes, imagesSkipped } = await buildListingPdf({
      title: input.title,
      preparedFor: input.preparedFor,
      basis: input.basis,
      currency: input.currency,
      showTotal: input.showTotal,
      lines,
    }, images)

    await recordAudit({
      entityType: 'Watch', entityId: 'listing', action: 'EXPORT', actorId: actor.id,
      summary: `${input.basis === 'TRADE' ? 'Trade' : 'Retail'} listing of `
        + `${lines.length} ${lines.length === 1 ? 'watch' : 'watches'} produced: ${input.title}`,
    })
    logger.info('listing produced', {
      lines: lines.length, basis: input.basis, imagesSkipped, actorId: actor.id,
    })

    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${input.basis.toLowerCase()}-listing.pdf"`,
        // A price sheet is not a thing to leave in a shared cache.
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    if (isAppError(error)) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    logger.error('listing route failed', { error: (error as Error).message })
    return NextResponse.json({ error: 'That listing could not be produced.' }, { status: 500 })
  }
}
