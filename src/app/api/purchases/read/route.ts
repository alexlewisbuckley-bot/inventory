import { NextResponse, type NextRequest } from 'next/server'
import { eq } from 'drizzle-orm'
import { requireCapability } from '@/server/auth/session'
import { rateLimit, LIMITS } from '@/server/auth/rate-limit'
import { db } from '@/server/db/client'
import { brands } from '@/server/db/schema'
import { readPurchasePhotos } from '@/server/services/purchase-intake-ai'
import type { SellerReading } from '@/lib/purchase-reading'
import type { WatchReading } from '@/server/services/watch-ai'
import { slugify } from '@/lib/ids'
import { isAppError } from '@/lib/errors'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

/** Reading photographs takes longer than a page render. Vercel's ceiling is 60s. */
export const maxDuration = 60

export interface PurchaseReadResponse {
  watch: (WatchReading & { brandId: string | null }) | null
  seller: SellerReading | null
  /** Why there is nothing, in a sentence somebody can act on. */
  error: string | null
  /** False when no key is configured: not a failure, just nothing on offer. */
  configured: boolean
}

/**
 * Read a whole purchase off the documents on the counter.
 *
 * A route handler rather than a server action, for the reason the stock
 * intake is one: server actions serialise their payload as JSON, which
 * base64s the bytes and inflates them by a third — and these are
 * photographs that have already been downscaled to earn their size.
 *
 * Nothing is written. This reads files and returns what they say; the
 * purchase is recorded later, by the form, once somebody has looked at
 * every field it filled in.
 */
export async function POST(request: NextRequest) {
  try {
    // Writes nothing, but spends the shop's money and is only useful to
    // somebody about to take a watch in.
    const actor = await requireCapability('watch:create')
    rateLimit({ key: `read:${actor.id}`, ...LIMITS.read })

    const form = await request.formData()
    const files = form.getAll('files').filter((entry): entry is File => entry instanceof File)
    if (files.length === 0) {
      return NextResponse.json({ error: 'No photographs received.' }, { status: 400 })
    }

    const images = await Promise.all(
      files.slice(0, 8).map(async (file) => ({
        mimeType: file.type,
        buffer: await file.arrayBuffer(),
      })),
    )

    const { reading, error, configured } = await readPurchasePhotos(images)
    if (!reading) {
      return NextResponse.json<PurchaseReadResponse>({
        watch: null, seller: null, error, configured,
      })
    }

    return NextResponse.json<PurchaseReadResponse>({
      watch: { ...reading.watch, brandId: await resolveBrand(reading.watch.brand) },
      seller: reading.seller,
      error: null,
      configured: true,
    })
  } catch (error) {
    if (isAppError(error)) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    logger.error('purchase reading route failed', { error: (error as Error).message })
    return NextResponse.json({ error: 'Could not read those photographs.' }, { status: 500 })
  }
}

/**
 * The word on the dial, matched to a brand the shop already keeps.
 *
 * Matched, never created — the same distinction the stock intake makes,
 * for the same reason: looking at a file should not create a brand as a
 * side effect.
 */
async function resolveBrand(name: string | null): Promise<string | null> {
  if (!name) return null
  const slug = slugify(name)
  if (!slug) return null
  const [found] = await db.select({ id: brands.id }).from(brands).where(eq(brands.slug, slug)).limit(1)
  return found?.id ?? null
}
