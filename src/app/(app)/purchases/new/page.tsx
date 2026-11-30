import type { Metadata } from 'next'
import { requireCapability } from '@/server/auth/session'
import { PageHeader } from '@/components/layout/PageHeader'
import { PurchaseForm } from '@/components/inventory/PurchaseForm'

export const metadata: Metadata = { title: 'Buy a watch' }
export const dynamic = 'force-dynamic'

export default async function NewPurchasePage() {
  await requireCapability('watch:create')
  return (
    <>
      <PageHeader
        title="Buy a watch"
        description="From a private seller. Takes the watch into stock and writes the self-billing invoice."
      />
      <PurchaseForm />
    </>
  )
}
