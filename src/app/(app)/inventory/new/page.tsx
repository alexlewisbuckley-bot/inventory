import type { Metadata } from 'next'
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm'
import { requireCapability } from '@/server/auth/session'
import { db } from '@/server/db/client'
import { brands, customers, locations, owners, suppliers } from '@/server/db/schema'
import { PageHeader } from '@/components/layout/PageHeader'
import { WatchForm } from '@/components/inventory/WatchForm'
import { sourcingPrefill } from '@/server/services/sourcing-service'
import { tradeSuppliers, pickableCustomers } from '@/server/services/trade-source'
import { watchAiConfigured } from '@/server/services/watch-ai'

export const metadata: Metadata = { title: 'Add an item' }
export const dynamic = 'force-dynamic'

/** Reading photographs takes longer than a page render. Vercel's ceiling is 60s. */
export const maxDuration = 60

export default async function NewWatchPage({ searchParams }: {
  searchParams: { request?: string; enquiry?: string }
}) {
  await requireCapability('watch:create')

  // Arriving from an accepted quote on the Wanted board: the form starts from
  // the request and the quote instead of blank. A prefill is a head start,
  // not a decision — everything stays editable.
  const prefill = searchParams.request
    ? await sourcingPrefill(searchParams.request, searchParams.enquiry ?? null)
    : null

  const [brandRows, supplierRows, customerRows, locationRows, ownerRows] = await Promise.all([
    db.select({ id: brands.id, name: brands.name }).from(brands).orderBy(asc(brands.name)),
    tradeSuppliers(),
    pickableCustomers(),
    db.select({ id: locations.id, name: locations.name }).from(locations)
      .where(isNull(locations.deletedAt)).orderBy(asc(locations.sortOrder)),
    db.select({ id: owners.id, name: owners.name }).from(owners)
      .where(and(isNull(owners.deletedAt), eq(owners.isActive, true))).orderBy(asc(owners.sortOrder)),
  ])

  return (
    <>
      <PageHeader
        title={prefill ? `Book in for ${prefill.customerName}` : 'Add an item'}
        description={prefill
          ? 'Started from their want and the accepted quote. Check it, complete it, and their request is marked fulfilled.'
          : 'Log a new purchase into stock. It appears in the inventory immediately.'}
        breadcrumbs={[{ label: 'Inventory', href: '/inventory' }, { label: 'Add an item' }]}
      />
      <div className="max-w-4xl">
        <WatchForm
          mode="create"
          aiEnabled={await watchAiConfigured()}
          brands={brandRows}
          suppliers={supplierRows}
          customers={customerRows}
          locations={locationRows}
          owners={ownerRows}
          requestId={prefill?.requestId}
          initial={prefill ? {
            brandId: prefill.brandId ?? '',
            model: prefill.model ?? '',
            supplierId: prefill.supplierId ?? '',
            purchaseAmount: prefill.purchaseAmount,
            estSaleAmount: prefill.estSaleAmount,
            notes: prefill.notes,
          } : undefined}
        />
      </div>
    </>
  )
}
