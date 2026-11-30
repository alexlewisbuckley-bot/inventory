import type { Metadata } from 'next'
import Link from 'next/link'
import { requireCapability } from '@/server/auth/session'
import { listPurchases } from '@/server/services/purchase-service'
import { PageHeader } from '@/components/layout/PageHeader'
import { Card, CardBody, LinkButton } from '@/components/ui'
import { PAYMENT_METHOD_LABELS } from '@/lib/enums'
import { formatCurrency } from '@/lib/currency'
import type { CurrencyCode } from '@/lib/enums'

export const metadata: Metadata = { title: 'Purchases' }
export const dynamic = 'force-dynamic'

/**
 * What the business has bought from private sellers.
 *
 * A ledger rather than a worklist: a purchase is finished the moment it is
 * recorded, and the only thing anybody comes back for is the document.
 * So every row is a link to the invoice.
 */
export default async function PurchasesPage() {
  await requireCapability('watch:read')
  const purchases = await listPurchases()

  return (
    <>
      <PageHeader
        title="Purchases"
        description="Watches bought from private sellers."
        actions={<LinkButton href="/purchases/new">Buy a watch</LinkButton>}
      />

      {purchases.length === 0 ? (
        <Card>
          <CardBody>
            <p className="text-small text-content-secondary">
              Nothing bought from a private seller yet. “Buy a watch” records one and
              writes the invoice to hand over.
            </p>
          </CardBody>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y divide-line-subtle">
            {purchases.map((purchase) => (
              <li key={purchase.id}>
                <Link
                  href={`/purchases/${purchase.id}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:bg-surface-subtle"
                >
                  <span className="font-mono text-caption text-content-secondary">
                    {purchase.invoiceNo}
                  </span>
                  <span className="min-w-0 flex-1 text-small font-semibold text-content-primary">
                    {purchase.sellerName}
                  </span>
                  <span className="text-caption text-content-secondary">
                    {purchase.watches === 1
                      ? `Stock ${purchase.stockNos[0]}`
                      : `${purchase.watches} watches · stock ${purchase.stockNos.join(', ')}`}
                  </span>
                  <span className="text-caption text-content-secondary">
                    {PAYMENT_METHOD_LABELS[purchase.paymentMethod]}
                  </span>
                  <span className="text-small font-semibold tabular-nums text-content-primary">
                    {formatCurrency(purchase.amount, purchase.currency as CurrencyCode)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}
