'use server'
import { revalidatePath } from 'next/cache'
import { requireCapability } from '@/server/auth/session'
import { rateLimit, LIMITS } from '@/server/auth/rate-limit'
import { fileUnfiledDeals, fillCustomerBlanks } from '@/server/services/customer-book'
import { mergeCustomers, mergePreview } from '@/server/services/customer-merge'
import { ConflictError, isAppError, NotFoundError } from '@/lib/errors'
import { logger } from '@/lib/logger'

/**
 * File the ledger's loose names against customer records.
 *
 * Behind `customer:create` and a rate limit, because one press can open
 * several hundred accounts. It is the same `linkCustomer` a new sale goes
 * through, so a name that matches somebody already in the book joins them
 * rather than opening a second record — which is the whole point of doing
 * this through the service instead of in SQL.
 */
export async function fileUnfiledAction(): Promise<{
  ok: boolean
  filed?: number
  left?: number
  error?: string
}> {
  const user = await requireCapability('customer:create')
  rateLimit({ key: `file-customers:${user.id}`, ...LIMITS.mutation })

  try {
    const { filed, left } = await fileUnfiledDeals(user)
    revalidatePath('/customers')
    revalidatePath('/sales')
    return { ok: true, filed, left }
  } catch (error) {
    logger.error('filing unfiled deals failed', { error: (error as Error).message })
    return { ok: false, error: 'They could not be filed. Nothing was changed.' }
  }
}

/**
 * What merging these two would do, before anybody commits to it.
 *
 * Read-only. The screen shows the counts and the blanks that would be
 * filled, because "merge these" is irreversible in practice — the records
 * can be separated again only by somebody who knows which sale came from
 * which — and the person pressing it should see the size of it first.
 */
export async function mergePreviewAction(keepId: string, loseIds: string[]): Promise<{
  ok: boolean
  preview?: Awaited<ReturnType<typeof mergePreview>>
  error?: string
}> {
  await requireCapability('customer:read')
  try {
    return { ok: true, preview: await mergePreview(keepId, loseIds) }
  } catch (error) {
    return { ok: false, error: messageFor(error) }
  }
}

/**
 * Merge them.
 *
 * Behind `customer:delete` rather than `customer:update`: one of the two
 * records goes away, and whoever may not remove a customer may not remove
 * one by merging it either.
 */
export async function mergeCustomersAction(keepId: string, loseIds: string[]): Promise<{
  ok: boolean
  moved?: number
  merged?: number
  keepReference?: string
  loseReferences?: string[]
  error?: string
}> {
  const user = await requireCapability('customer:delete')
  rateLimit({ key: `merge-customers:${user.id}`, ...LIMITS.mutation })

  try {
    const result = await mergeCustomers(keepId, loseIds, user)
    revalidatePath('/customers')
    revalidatePath('/sales')
    return { ok: true, ...result }
  } catch (error) {
    logger.error('merging customers failed', { error: (error as Error).message })
    return { ok: false, error: messageFor(error) }
  }
}

/**
 * The reason, where it is one somebody can act on.
 *
 * A conflict or a missing record says something useful — "that is the
 * same customer twice" — and anything else is ours, not theirs, so it
 * says so plainly rather than leaking a database error onto the screen.
 */
function messageFor(error: unknown): string {
  if (error instanceof ConflictError || error instanceof NotFoundError) {
    return (error as Error).message
  }
  return 'They could not be merged. Nothing was changed.'
}

/**
 * What the book already knows about somebody, for the intake form.
 *
 * So picking a customer shows their phone and address rather than an
 * empty set of boxes that look like they need filling in. Behind
 * `customer:read` — it is the customer book, and the intake form is not a
 * way around who may see it.
 */
export async function sellerDetailsAction(customerId: string): Promise<{
  ok: boolean
  details?: {
    firstName: string
    lastName: string
    email: string
    phone: string
    addressLine1: string
    city: string
    country: string
  }
}> {
  await requireCapability('customer:read')
  const { db } = await import('@/server/db/client')
  const { customers } = await import('@/server/db/schema')
  const { and, eq, isNull } = await import('drizzle-orm')

  const [row] = await db.select({
    firstName: customers.firstName, lastName: customers.lastName,
    email: customers.email, phone: customers.phone,
    addressLine1: customers.addressLine1, city: customers.city, country: customers.country,
  }).from(customers)
    .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)))
    .limit(1)

  if (!row) return { ok: false }
  return {
    ok: true,
    details: {
      firstName: row.firstName ?? '', lastName: row.lastName ?? '',
      email: row.email ?? '', phone: row.phone ?? '',
      addressLine1: row.addressLine1 ?? '', city: row.city ?? '', country: row.country ?? '',
    },
  }
}

/**
 * File identification against somebody already in the book.
 *
 * Alex, of the purchase flow: "it isn't seamless at all for recording and
 * documenting both at the time or after the sale."
 *
 * After was the half that could not be done at all. A purchase is
 * create-only, so a seller who handed their card over an hour after the
 * watch had nowhere for it to go — the purchase page said "Not on file"
 * and offered nothing to do about it. The document itself has always had
 * a home; what was missing was a way to put the numbers off it onto the
 * record the invoice reads.
 *
 * Blanks only, like every other route into the book: an expiry somebody
 * confirmed is not overwritten by a reading of a photograph.
 */
export async function fileIdentityAction(
  customerId: string,
  given: { idKind?: string | null; idNumber?: string | null; idIssuer?: string | null; idExpiresOn?: string | null },
): Promise<{ ok: boolean; message?: string }> {
  try {
    const actor = await requireCapability('customer:update')
    rateLimit({ key: `mutate:${actor.id}`, ...LIMITS.mutation })

    await fillCustomerBlanks(customerId, given)
    revalidatePath(`/customers/${customerId}`)
    revalidatePath('/purchases')
    return { ok: true }
  } catch (error) {
    if (isAppError(error)) return { ok: false, message: error.message }
    logger.error('filing identity failed', { error: (error as Error).message })
    return { ok: false, message: 'That could not be saved against them.' }
  }
}
