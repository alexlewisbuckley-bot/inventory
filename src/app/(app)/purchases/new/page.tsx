import type { Metadata } from 'next'
import { asc } from 'drizzle-orm'
import { requireCapability } from '@/server/auth/session'
import { db } from '@/server/db/client'
import { brands } from '@/server/db/schema'
import { PageHeader } from '@/components/layout/PageHeader'
import { PurchaseForm } from '@/components/inventory/PurchaseForm'
import { tradeSuppliers } from '@/server/services/trade-source'

export const metadata: Metadata = { title: 'Buy a watch' }
export const dynamic = 'force-dynamic'

export default async function NewPurchasePage() {
  await requireCapability('watch:create')
  // Every brand the book knows, so nobody retypes "Rolex" and nobody
  // invents "ROLEX" beside it.
  const known = await db.select({ id: brands.id, name: brands.name })
    .from(brands).orderBy(asc(brands.name))

  /*
   * Who the shop already buys from.
   *
   * Private sellers are excluded: they have supplier rows of their own so
   * the accounts balance, but they are people, and a list of dealers to
   * buy from should not be padded with everybody who ever sold a watch
   * over the counter.
   */
  const dealers = await tradeSuppliers()

  return (
    <>
      <PageHeader
        title="Buy a watch"
        description="A private seller or a dealer. Takes the watch into stock, and writes the self-billing invoice where we are the ones issuing it."
      />
      <PurchaseForm brands={known} suppliers={dealers} />
    </>
  )
}
