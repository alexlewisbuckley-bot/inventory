import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { requireCapability } from '@/server/auth/session'
import { can } from '@/lib/permissions'
import { db } from '@/server/db/client'
import {
  customers, supplierDocuments, watchPurchaseLines, watchPurchases, watches,
} from '@/server/db/schema'
import { PageHeader } from '@/components/layout/PageHeader'
import { Card, CardBody, CardHeader, LinkButton } from '@/components/ui'
import {
  PAYMENT_METHOD_LABELS, VAT_SCHEME_LABELS,
  type CurrencyCode, type PaymentMethod, type VatScheme,
} from '@/lib/enums'
import { formatCurrency } from '@/lib/currency'
import { describeWatch, invoiceDate, invoiceMoney } from '@/lib/purchase-invoice'
import { DeletePurchase } from '@/components/inventory/DeletePurchase'
import { PurchaseShare } from '@/components/inventory/PurchaseShare'
import { purchaseMessage } from '@/lib/purchase-message'

export const metadata: Metadata = { title: 'Purchase' }
export const dynamic = 'force-dynamic'

/**
 * One purchase, and the document that came out of it.
 *
 * The page a dealer opens with the seller still standing there, so the
 * invoice link is the first thing on it and everything else is there to be
 * checked against the watch on the counter.
 */
export default async function PurchasePage({ params }: { params: { id: string } }) {
  const user = await requireCapability('watch:read')

  const [purchase] = await db.select({
    id: watchPurchases.id,
    invoiceNo: watchPurchases.invoiceNo,
    invoiceDate: watchPurchases.invoiceDate,
    amount: watchPurchases.amount,
    currency: watchPurchases.currency,
    paymentMethod: watchPurchases.paymentMethod,
    bankAccountName: watchPurchases.bankAccountName,
    bankIban: watchPurchases.bankIban,
    notes: watchPurchases.notes,
    sellerKind: watchPurchases.sellerKind,
    companyName: watchPurchases.companyName,
    tradeLicence: watchPurchases.tradeLicence,
    taxNumber: watchPurchases.taxNumber,
    selfBilled: watchPurchases.selfBilled,
    supplierInvoiceNo: watchPurchases.supplierInvoiceNo,
    vatScheme: watchPurchases.vatScheme,
    customerId: watchPurchases.customerId,
    firstName: customers.firstName,
    lastName: customers.lastName,
    addressLine1: customers.addressLine1,
    city: customers.city,
    country: customers.country,
    phone: customers.phone,
    email: customers.email,
  })
    .from(watchPurchases)
    .innerJoin(customers, eq(customers.id, watchPurchases.customerId))
    .where(and(eq(watchPurchases.id, params.id), isNull(watchPurchases.deletedAt)))
    .limit(1)

  if (!purchase) notFound()

  // The watches it covers, in the order the invoice lists them.
  const lines = await db.select({
    watchId: watchPurchaseLines.watchId,
    stockNo: watches.stockNo,
    model: watches.model,
    serial: watches.serial,
    amount: watchPurchaseLines.amount,
  })
    .from(watchPurchaseLines)
    .innerJoin(watches, eq(watches.id, watchPurchaseLines.watchId))
    .where(eq(watchPurchaseLines.purchaseId, params.id))
    .orderBy(asc(watchPurchaseLines.sortOrder))

  /*
   * Whether there is an ID to go behind the invoice.
   *
   * Counted rather than fetched: this page has no business pulling several
   * megabytes of somebody's passport through it to decide whether to print
   * one sentence.
   */
  const documents = await db.select({ id: supplierDocuments.id })
    .from(supplierDocuments)
    .where(and(
      eq(supplierDocuments.customerId, purchase.customerId),
      isNull(supplierDocuments.deletedAt),
    ))

  const person = `${purchase.firstName ?? ''} ${purchase.lastName ?? ''}`.trim()
  const seller = purchase.sellerKind === 'COMPANY'
    ? (purchase.companyName?.trim() || person)
    : person

  return (
    <>
      <PageHeader
        title={purchase.invoiceNo ? `Invoice ${purchase.invoiceNo}` : 'Purchase'}
        description={`${lines.length === 1 ? 'A watch' : `${lines.length} watches`}`
          + ` bought from ${seller} on ${invoiceDate(purchase.invoiceDate)}.`}
        actions={(
          <div className="flex items-center gap-2">
            {/*
              Giving the seller their copy, which the flow stopped short
              of: it produced the document and then left somebody to find
              a way of actually handing it over.
            */}
            <PurchaseShare
              purchaseId={purchase.id}
              invoiceNo={purchase.invoiceNo}
              phone={purchase.phone}
              selfBilled={purchase.selfBilled}
              message={purchaseMessage({
                invoiceNo: purchase.invoiceNo,
                sellerName: person || seller,
                // The page's own line list has no brand on it; the model
                // and serial are what identify the piece anyway.
                lines: lines.map((line) => describeWatch({
                  brand: '', model: line.model, serial: line.serial,
                })),
                total: invoiceMoney(purchase.amount, purchase.currency),
                businessName: 'One Street Watches',
              })}
            />
            {/*
              The owner's alone. Drawn only for them, and asserted again on
              the server — a button that is not drawn is not a check.
            */}
            {can(user.role, 'purchase:delete') && (
              <DeletePurchase
                id={purchase.id}
                invoiceNo={purchase.invoiceNo}
                stockNo={lines[0]?.stockNo ?? 0}
              />
            )}
            {purchase.selfBilled && (
              <LinkButton href={`/api/purchases/${purchase.id}/invoice`} target="_blank">
                Open the invoice
              </LinkButton>
            )}
          </div>
        )}
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="What was bought" />
          <CardBody>
            <dl className="flex flex-col gap-2 text-small">
              {lines.map((line) => (
                <Row
                  key={line.watchId}
                  label={`Stock ${line.stockNo}`}
                  value={(
                    <Link href={`/inventory?watch=${line.watchId}`} className="underline">
                      {describeWatch({ brand: '', model: line.model, serial: line.serial })}
                      {' · '}
                      {formatCurrency(line.amount, purchase.currency as CurrencyCode)}
                    </Link>
                  )}
                />
              ))}
              <Row
                label={lines.length > 1 ? 'Total paid' : 'Paid'}
                value={`${formatCurrency(purchase.amount, purchase.currency as CurrencyCode)}`}
              />
              <Row
                label="How"
                value={PAYMENT_METHOD_LABELS[purchase.paymentMethod as PaymentMethod]}
              />
              {purchase.bankAccountName && (
                <Row label="To" value={`${purchase.bankAccountName}${purchase.bankIban ? ` · ${purchase.bankIban}` : ''}`} />
              )}
              <Row label="VAT" value={VAT_SCHEME_LABELS[purchase.vatScheme as VatScheme]} />
              <Row
                label="Invoice"
                value={purchase.selfBilled
                  ? 'Self-billed — we wrote it'
                  : `Theirs${purchase.supplierInvoiceNo ? ` · ${purchase.supplierInvoiceNo}` : ''}`}
              />
            </dl>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Who sold it" />
          <CardBody>
            <dl className="flex flex-col gap-2 text-small">
              <Row label="Name" value={(
                <Link href={`/customers/${purchase.customerId}`} className="underline">{seller}</Link>
              )} />
              <Row
                label="Address"
                value={[purchase.addressLine1, purchase.city, purchase.country]
                  .filter(Boolean).join(', ') || '—'}
              />
              <Row label="Phone" value={purchase.phone || '—'} />
              <Row label="Email" value={purchase.email || '—'} />
              <Row
                label="Identification"
                value={documents.length > 0
                  ? `On file — goes out with the invoice`
                  : 'Not on file — the invoice will go out without it'}
              />
            </dl>
          </CardBody>
        </Card>
      </div>

      {purchase.notes && (
        <Card className="mt-4">
          <CardHeader title="Notes" />
          <CardBody><p className="text-small text-content-secondary">{purchase.notes}</p></CardBody>
        </Card>
      )}
    </>
  )
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3">
      <dt className="w-28 shrink-0 text-caption text-content-secondary">{label}</dt>
      <dd className="min-w-0 flex-1 text-content-primary">{value}</dd>
    </div>
  )
}
