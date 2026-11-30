'use server'
import { revalidatePath } from 'next/cache'
import { requireCapability } from '@/server/auth/session'
import { rateLimit, LIMITS } from '@/server/auth/rate-limit'
import { fileUnfiledDeals } from '@/server/services/customer-book'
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
