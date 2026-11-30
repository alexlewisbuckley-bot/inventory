import type { Metadata } from 'next'
import { asc } from 'drizzle-orm'
import { requireCapability } from '@/server/auth/session'
import { db } from '@/server/db/client'
import { brands } from '@/server/db/schema'
import { PageHeader } from '@/components/layout/PageHeader'
import { PurchaseForm } from '@/components/inventory/PurchaseForm'

export const metadata: Metadata = { title: 'Buy a watch' }
export const dynamic = 'force-dynamic'

export default async function NewPurchasePage() {
  await requireCapability('watch:create')
  // Every brand the book knows, so nobody retypes "Rolex" and nobody
  // invents "ROLEX" beside it.
  const known = await db.select({ id: brands.id, name: brands.name })
    .from(brands).orderBy(asc(brands.name))

  return (
    <>
      <PageHeader
        title="Buy a watch"
        description="From a private seller. Takes the watch into stock and writes the self-billing invoice."
      />
      <PurchaseForm brands={known} />
    </>
  )
}
