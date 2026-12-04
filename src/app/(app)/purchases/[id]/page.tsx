import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { requireCapability } from '@/server/auth/session'
import { can } from '@/lib/permissions'
import { db } from '@/server/db/client'
import {
  brands, customers, supplierDocuments, users, watchImages, watchPurchaseLines,
  watchPurchases, watches,
} from '@/server/db/schema'
import { PageHeader } from '@/components/layout/PageHeader'
import { Card, CardBody, CardHeader, LinkButton } from '@/components/ui'
import {
  ID_DOCUMENT_KIND_LABELS, PAYMENT_METHOD_LABELS, VAT_SCHEME_LABELS,
  type CurrencyCode, type IdDocumentKind, type PaymentMethod, type VatScheme,
} from '@/lib/enums'
import { formatCurrency } from '@/lib/currency'
import { describeWatch, invoiceDate, invoiceMoney } from '@/lib/purchase-invoice'
import { DeletePurchase } from '@/components/inventory/DeletePurchase'
import { PurchaseShare } from '@/components/inventory/PurchaseShare'
import { PurchaseIdentity } from '@/components/inventory/PurchaseIdentity'
import { purchaseBrief } from '@/lib/purchase-message'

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
    // The document the purchase was taken against, which an internal
    // update is largely about.
    idKind: customers.idKind,
    idNumber: customers.idNumber,
    idExpiresOn: customers.idExpiresOn,
    recordedBy: users.name,
  })
    .from(watchPurchases)
    .innerJoin(customers, eq(customers.id, watchPurchases.customerId))
    // Left: a purchase whose author has since been removed is still a
    // purchase, and an inner join would make the page disappear.
    .leftJoin(users, eq(users.id, watchPurchases.createdById))
    .where(and(eq(watchPurchases.id, params.id), isNull(watchPurchases.deletedAt)))
    .limit(1)

  if (!purchase) notFound()

  // The watches it covers, in the order the invoice lists them.
  const lines = await db.select({
    watchId: watchPurchaseLines.watchId,
    stockNo: watches.stockNo,
    model: watches.model,
    serial: watches.serial,
    brandName: brands.name,
    amount: watchPurchaseLines.amount,
  })
    .from(watchPurchaseLines)
    .innerJoin(watches, eq(watches.id, watchPurchaseLines.watchId))
    .innerJoin(brands, eq(brands.id, watches.brandId))
    .where(eq(watchPurchaseLines.purchaseId, params.id))
    .orderBy(asc(watchPurchaseLines.sortOrder))

  /*
   * The photographs taken when it came in, to go on the message.
   *
   * Only where there are watches to have them, and only their ids — the
   * bytes are fetched by the browser from the route that already serves
   * every other picture in the application.
   */
  const photographs = lines.length === 0 ? [] : await db
    .select({ id: watchImages.id })
    .from(watchImages)
    .where(inArray(watchImages.watchId, lines.map((line) => line.watchId)))
    .orderBy(asc(watchImages.sortOrder))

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
              selfBilled={purchase.selfBilled}
              imageIds={photographs.map((photo) => photo.id)}
              hasIdentity={documents.length > 0}
              /*
                The same facts again, laid out rather than written into
                a paragraph: the card is drawn from these, so a serial
                lands under its watch and the total lands on its own
                line, which a paragraph cannot do.
              */
              card={{
                title: purchase.invoiceNo ? `Invoice ${purchase.invoiceNo}` : 'Purchase',
                invoiceDate: invoiceDate(purchase.invoiceDate),
                sellerName: seller,
                sellerDetail: [
                  seller,
                  [purchase.addressLine1, purchase.city, purchase.country]
                    .filter(Boolean).join(', ') || null,
                  purchase.phone,
                  purchase.email,
                  purchase.idNumber
                    ? `${purchase.idKind ? ID_DOCUMENT_KIND_LABELS[purchase.idKind as IdDocumentKind] : 'ID'} ${purchase.idNumber}`
                    : null,
                  purchase.tradeLicence ? `Trade licence ${purchase.tradeLicence}` : null,
                  purchase.taxNumber ? `TRN ${purchase.taxNumber}` : null,
                ].filter(Boolean) as string[],
                lines: lines.map((line) => ({
                  description: [line.brandName, line.model].filter(Boolean).join(' '),
                  serial: line.serial,
                  amount: invoiceMoney(line.amount, purchase.currency),
                })),
                total: invoiceMoney(purchase.amount, purchase.currency),
                terms: [
                  PAYMENT_METHOD_LABELS[purchase.paymentMethod as PaymentMethod],
                  VAT_SCHEME_LABELS[purchase.vatScheme as VatScheme],
                  purchase.selfBilled
                    ? 'Self-billing invoice, written by us'
                    : `Invoiced by the seller${purchase.supplierInvoiceNo ? `, ${purchase.supplierInvoiceNo}` : ''}`,
                ],
                recordedBy: purchase.recordedBy,
                photoUrls: photographs.map((photo) => `/api/images/${photo.id}`),
                identityUrl: documents.length > 0 ? `/api/purchases/${purchase.id}/identity` : null,
              }}
              message={purchaseBrief({
                invoiceNo: purchase.invoiceNo,
                invoiceDate: invoiceDate(purchase.invoiceDate),
                lines: lines.map((line) => ({
                  description: [line.brandName, line.model].filter(Boolean).join(' '),
                  serial: line.serial,
                  amount: invoiceMoney(line.amount, purchase.currency),
                })),
                total: invoiceMoney(purchase.amount, purchase.currency),
                paymentMethod: PAYMENT_METHOD_LABELS[purchase.paymentMethod as PaymentMethod],
                vatScheme: VAT_SCHEME_LABELS[purchase.vatScheme as VatScheme],
                selfBilled: purchase.selfBilled,
                supplierInvoiceNo: purchase.supplierInvoiceNo,
                sellerName: seller,
                sellerKind: purchase.sellerKind,
                address: [purchase.addressLine1, purchase.city, purchase.country]
                  .filter(Boolean).join(', ') || null,
                phone: purchase.phone,
                email: purchase.email,
                idKind: purchase.idKind ? ID_DOCUMENT_KIND_LABELS[purchase.idKind as IdDocumentKind] : null,
                idNumber: purchase.idNumber,
                idExpiresOn: purchase.idExpiresOn,
                tradeLicence: purchase.tradeLicence,
                taxNumber: purchase.taxNumber,
                recordedBy: purchase.recordedBy,
                attachments: [
                  purchase.selfBilled ? 'the invoice with their ID' : null,
                  photographs.length > 0
                    ? `${photographs.length} photograph${photographs.length === 1 ? '' : 's'}`
                    : null,
                ].filter(Boolean) as string[],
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
              {/*
                The card that turned up afterwards.

                Alex: "it isn't seamless at all for recording and
                documenting both at the time or after the sale." After
                could not be done at all — this row stated the problem
                and offered nothing to do about it. The invoice is
                rebuilt from the record every time it is opened, so a
                document filed an hour late is on every copy issued from
                then on.
              */}
              {documents.length === 0 && can(user.role, 'customer:update') && (
                <PurchaseIdentity customerId={purchase.customerId} sellerName={seller} />
              )}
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
