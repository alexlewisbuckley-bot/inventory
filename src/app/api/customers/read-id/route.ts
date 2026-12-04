import { NextResponse, type NextRequest } from 'next/server'
import { requireCapability } from '@/server/auth/session'
import { rateLimit, LIMITS } from '@/server/auth/rate-limit'
import { readIdentityDocument } from '@/server/services/identity-ai'
import type { SellerReading } from '@/lib/purchase-reading'
import { isAppError } from '@/lib/errors'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

/** Reading a document takes longer than a page render. Vercel's ceiling is 60s. */
export const maxDuration = 60

export interface IdentityReadResponse {
  seller: SellerReading | null
  /** Why there is nothing, in a sentence somebody can act on. */
  error: string | null
  /** False when no key is configured: not a failure, just nothing on offer. */
  configured: boolean
}

/**
 * Read a customer's identity document.
 *
 * Alex: "Need to be able to add a customer ID against a sale that scans the
 * information and adds them to the customer book."
 *
 * A route handler rather than a server action, for the reason the purchase
 * intake is one: server actions serialise their payload as JSON, which
 * base64s the bytes and inflates them by a third.
 *
 * Nothing is written here. This reads a photograph and says what it shows;
 * the customer is created and the document filed by the sale itself, once
 * somebody has looked at every field it filled in. That ordering is not an
 * implementation detail — a reader that wrote to the customer book would
 * create a person from a blurry photograph nobody had checked.
 */
export async function POST(request: NextRequest) {
  try {
    /*
     * Spends the shop's money and reads somebody's identity document, so
     * it is behind the permission for adding to the book rather than for
     * reading it. Looking somebody up is not the same as photographing
     * their card.
     */
    const actor = await requireCapability('customer:create')
    rateLimit({ key: `read:${actor.id}`, ...LIMITS.read })

    const form = await request.formData()
    const files = form.getAll('files').filter((entry): entry is File => entry instanceof File)
    if (files.length === 0) {
      return NextResponse.json({ error: 'No photograph received.' }, { status: 400 })
    }

    const images = await Promise.all(
      files.slice(0, 3).map(async (file) => ({
        mimeType: file.type,
        buffer: await file.arrayBuffer(),
      })),
    )

    const { seller, error, configured } = await readIdentityDocument(images)
    return NextResponse.json<IdentityReadResponse>({ seller, error, configured })
  } catch (error) {
    if (isAppError(error)) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    logger.error('identity reading route failed', { error: (error as Error).message })
    return NextResponse.json({ error: 'Could not read that document.' }, { status: 500 })
  }
}
