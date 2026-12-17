import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { FileText, Pencil } from 'lucide-react'
import { requireCapability } from '@/server/auth/session'
import { getWatchDetail } from '@/server/services/watch-service'
import { auditForEntity } from '@/server/services/audit'
import { interestInWatch, ownershipHistory, whoMightWant } from '@/server/repositories/crm-repository'
import { WhoMightWant } from '@/components/crm/WhoMightWant'
import { listImages } from '@/server/services/image-service'
import { ImageGallery } from '@/components/inventory/ImageGallery'
import { WhatsAppPost } from '@/components/inventory/WhatsAppPost'
import { pickPostImage } from '@/lib/whatsapp-post'
import { PageHeader } from '@/components/layout/PageHeader'
import { Card, CardHeader, CardBody, CardFooter, StatCard, StatusChip, Chip, LinkButton, StatGrid } from '@/components/ui'
import { formatPct } from '@/lib/money'
import { formatBase, formatBaseSigned, describeRate, isCurrency } from '@/lib/currency'
import { getRateTable } from '@/server/services/fx-service'
import { getPreferencesFor } from '@/server/services/settings-service'
import { formatDate, formatDateTime, daysHeld } from '@/lib/dates'
import {
  accessoriesLabel, AUDIT_ACTION_LABELS, BASE_CURRENCY, DEFAULT_DISPLAY_CURRENCY,
  BOX_PAPERS, BOX_PAPERS_LABELS, CONDITION_LABELS, CONDITIONS,
  PRODUCT_TYPE_LABELS, referenceLabel, SALE_CHANNEL_LABELS,
  type AuditAction, type ProductType, type WatchStatus,
} from '@/lib/enums'
import { QuickPick } from '@/components/inventory/QuickPick'
import { watchChecks } from '@/lib/checks'
import { WATCH_REGISTER_URL } from '@/server/services/compliance-service'
import { WatchChecksCard } from '@/components/compliance/WatchChecksCard'
import { changeValue, fieldLabel } from '@/lib/audit-format'
import { canSeeCost, can } from '@/lib/permissions'

export const dynamic = 'force-dynamic'

/** How much of a watch's history belongs on the record itself. */
const TIMELINE_SHOWN = 20

export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
  const record = await getWatchDetail(params.id).catch(() => null)
  return { title: record ? `${record.brand.name} ${record.watch.model}` : 'Watch not found' }
}

/**
 * Full record page.
 *
 * The drawer covers the common case; this page is the deep link — printable,
 * shareable and showing the complete history rather than a truncated timeline.
 */
export default async function WatchDetailPage({ params }: { params: { id: string } }) {
  const user = await requireCapability('watch:read')
  const record = await getWatchDetail(params.id).catch(() => null)
  if (!record) notFound()

  const [timeline, images, rates, preferences, suggestions, interest, owners] = await Promise.all([
    // One more than we show, so the footer knows whether to offer the rest.
    auditForEntity('Watch', params.id, TIMELINE_SHOWN + 1),
    listImages(params.id),
    getRateTable(),
    getPreferencesFor(user.id),
    // Who wants it, drawn from what people have bought and asked for.
    can(user.role, 'customer:read') ? whoMightWant(params.id) : Promise.resolve([]),
    can(user.role, 'deal:read') ? interestInWatch(params.id) : Promise.resolve(null),
    can(user.role, 'customer:read') ? ownershipHistory(params.id) : Promise.resolve([]),
  ])
  const { watch, brand, supplier, location, owner, sale, invoice, registerCheckedByName } = record

  // Trade shot first, then the watch shot, never a card or a document. The
  // rule lives in one place so this and the drawer cannot disagree.
  const postImageId = pickPostImage(images)

  // Both lights, computed on the server so the table, the drawer and this page
  // cannot disagree about what green means.
  const checks = watchChecks({
    vatNo: supplier.vatNo,
    entityType: supplier.entityType,
    vatCheckStatus: supplier.vatCheckStatus,
    vatCheckedAt: supplier.vatCheckedAt,
    directorName: supplier.directorName,
    idCheckStatus: supplier.idCheckStatus,
    idCheckedAt: supplier.idCheckedAt,
    idDocumentExpiresOn: supplier.idDocumentExpiresOn,
    serial: watch.serial,
    registerCheckStatus: watch.registerCheckStatus,
    registerCheckedAt: watch.registerCheckedAt,
  })

  const currency = isCurrency(preferences?.displayCurrency) ? preferences.displayCurrency : DEFAULT_DISPLAY_CURRENCY
  const money = (base: number | null) => formatBase(base, currency, rates)
  const signed = (base: number | null) => formatBaseSigned(base, currency, rates)

  // Estimate and cost are both held in GBP, so the margin is computed there
  // and only converted for display — never the other way round.
  const estProfit = watch.estSaleGbp !== null
    ? watch.estSaleGbp - watch.purchasePriceGbp
    : null
  const held = daysHeld(watch.purchaseDate)

  return (
    <>
      <PageHeader
        breadcrumbs={[
          { label: 'Inventory', href: '/inventory' },
          { label: `Stock ${watch.stockNo}` },
        ]}
        title={`${brand.name} ${watch.model}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusChip status={watch.status as WatchStatus} />
            <span>Stock No. {watch.stockNo}</span>
            {watch.serial && <span>· Serial {watch.serial}</span>}
          </span>
        }
        actions={
          <>
            {/* The owner's alone. Everybody selling can read the trade price;
                putting it into a group chat that can be forwarded on is a
                different act, so it has its own capability. */}
            {can(user.role, 'watch:broadcast') && watch.status !== 'SOLD' && (
              <WhatsAppPost
                watch={{
                  brandName: brand.name,
                  model: watch.model,
                  modelName: watch.modelName,
                  year: watch.year,
                }}
                tradePrice={watch.tradePriceGbp
                  ? formatBase(watch.tradePriceGbp, BASE_CURRENCY, rates)
                  : null}
                imageId={postImageId}
              />
            )}
            {can(user.role, 'watch:update') && (
              <LinkButton href={`/inventory/${watch.id}/edit`} variant="secondary" icon={<Pencil className="h-4 w-4" />}>Edit</LinkButton>
            )}
          </>
        }
      />

      {/* Cost and margin leave the server only for roles that may see them.
          Absent, not blanked: a tile reading "•••" is an advertisement for a
          number the reader is not allowed, and it invites asking somebody who
          is. */}
      <StatGrid label="Financial summary" wide>
        {canSeeCost(user.role) && (
          <StatCard
            label="Purchase price"
            value={money(watch.purchasePriceGbp)}
            caption={currency === BASE_CURRENCY ? undefined : describeRate(currency, rates)}
          />
        )}
        {/* What another dealer pays, beside what a customer does. It was a
            column of the stock table and nothing else — Alex: "You also
            can't see trade pricing on mobile view - this is info you need
            very quickly at a glance" — and this is the page somebody opens
            to answer exactly that. */}
        {can(user.role, 'revenue:read') && (
          <StatCard
            label="Trade price"
            value={watch.tradePriceGbp !== null ? money(watch.tradePriceGbp) : '—'}
            caption={watch.tradePriceGbp !== null ? 'What the trade pays' : 'Not offered to the trade'}
          />
        )}
        {can(user.role, 'revenue:read') && (
          <StatCard
            label="Retail price"
            value={watch.estSaleGbp !== null ? money(watch.estSaleGbp) : 'Not set'}
            caption={watch.estSaleGbp === null ? 'Needs a price' : 'Target'}
          />
        )}
        {canSeeCost(user.role) && (
          <StatCard
            label={sale ? 'Actual profit' : 'Est. profit'}
            value={sale ? signed(sale.profitGbp) : estProfit !== null ? signed(estProfit) : '—'}
            caption={sale
              ? formatPct(sale.marginBps / 100)
              : estProfit !== null && watch.purchasePriceGbp > 0
                ? `${formatPct((estProfit / watch.purchasePriceGbp) * 100)} margin`
                : undefined}
            tone="accent"
          />
        )}
        <StatCard label="Days held" value={held ?? '—'} caption={`Purchased ${formatDate(watch.purchaseDate)}`} />
      </StatGrid>

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title="Details" />
          <CardBody>
            <dl className="flex flex-col">
              <Row label="Type" value={PRODUCT_TYPE_LABELS[watch.productType as ProductType]} />
              <Row label="Brand" value={brand.name} />
              <Row label={referenceLabel(watch.productType as ProductType)} value={watch.model} />
              <Row label="Serial" value={watch.serial ?? 'Not recorded'} />
              <Row label="Year" value={watch.year ? String(watch.year) : '—'} />
              {/* Answerable here too, and by the same control: the drawer
                  and the full record showing one fact two different ways is
                  how somebody learns the panel is read-only. */}
              <Row
                label="Condition"
                value={
                  <QuickPick
                    watchId={watch.id}
                    field="condition"
                    label="Condition"
                    value={watch.condition}
                    options={CONDITIONS.map((value) => ({ value, label: CONDITION_LABELS[value] }))}
                    canEdit={can(user.role, 'watch:amend')}
                  />
                }
              />
              <Row
                label={accessoriesLabel(watch.productType as ProductType)}
                value={
                  <QuickPick
                    watchId={watch.id}
                    field="boxPapers"
                    label={accessoriesLabel(watch.productType as ProductType)}
                    value={watch.boxPapers}
                    options={BOX_PAPERS.map((value) => ({ value, label: BOX_PAPERS_LABELS[value] }))}
                    canEdit={can(user.role, 'watch:amend')}
                  />
                }
              />
              <Row label="Supplier" value={supplier.name} />
              <Row label="Location" value={location.name} />
              <Row label="Owner" value={owner?.name ?? 'Not recorded'} />
              {invoice && (
                <Row
                  label="Invoice"
                  value={
                    <a
                      href={`/api/invoices/${invoice.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 font-bold text-content-accent hover:underline"
                    >
                      <FileText className="h-3.5 w-3.5" aria-hidden />
                      {invoice.invoiceNo ?? invoice.fileName}
                    </a>
                  }
                />
              )}
              <Row label="Added" value={formatDateTime(watch.createdAt)} />
              <Row label="Last updated" value={formatDateTime(watch.updatedAt)} />
            </dl>
            {watch.notes && (
              <div className="mt-5 border-t border-line-subtle pt-4">
                <h3 className="mb-1.5 text-caption font-semibold text-content-secondary">Notes</h3>
                <p className="whitespace-pre-wrap text-small text-content-primary">{watch.notes}</p>
              </div>
            )}
          </CardBody>
        </Card>

        <div className="flex flex-col gap-6 lg:col-span-2">
          <WatchChecksCard
            watchId={watch.id}
            serial={watch.serial}
            vat={checks.vat}
            id={checks.id}
            register={checks.register}
            supplierName={supplier.name}
            registeredName={supplier.vatCheckName}
            registerCheckedAt={watch.registerCheckedAt?.toISOString() ?? null}
            registerCheckedBy={registerCheckedByName}
            registerCheckRef={watch.registerCheckRef}
            registerCheckNotes={watch.registerCheckNotes}
            registerUrl={WATCH_REGISTER_URL}
            canRecord={can(user.role, 'watch:update')}
          />

          <Card>
            <CardHeader title="Images" description="Photographs of the watch and its paperwork" />
            <CardBody>
              <ImageGallery
                watchId={watch.id}
                initial={images.map((image) => ({
                  id: image.id, kind: image.kind, origin: image.origin,
                  caption: image.caption, byteSize: image.byteSize,
                }))}
                canEdit={can(user.role, 'watch:update')}
              />
            </CardBody>
          </Card>

          {sale && (
            <Card>
              <CardHeader title="Sale" description={`Invoice ${sale.invoiceNo}`} />
              <CardBody>
                <dl className="grid gap-4 sm:grid-cols-2">
                  <Row label="Sale date" value={formatDate(sale.saleDate)} />
                  {can(user.role, 'revenue:read') && (
                    <Row label="Sale amount" value={money(sale.saleAmountGbp)} />
                  )}
                  <Row label="Customer" value={sale.customerName ?? '—'} />
                  {/* The label, not the stored value: everywhere else
                      this reads "Retail", and only here did it shout
                      RETAIL back at the reader. */}
                  <Row label="Channel" value={SALE_CHANNEL_LABELS[sale.channel]} />
                </dl>
              </CardBody>
            </Card>
          )}

          {suggestions.length > 0 && <WhoMightWant suggestions={suggestions} />}

          {owners.length > 0 && (
            <Card as="section">
              <CardHeader
                title="Who has owned it"
                description="Every time this watch has left the building through us."
              />
              <ul className="divide-y divide-line-subtle">
                {owners.map((owner) => (
                  <li key={owner.saleId} className="flex items-center justify-between gap-3 px-6 py-3.5">
                    <span className="min-w-0">
                      <span className="block truncate text-small font-bold text-content-primary">
                        {owner.customerId ? (
                          <Link href={`/customers/${owner.customerId}`} className="hover:underline">
                            {owner.customerName ?? 'Unnamed buyer'}
                          </Link>
                        ) : (owner.customerName ?? 'Unnamed buyer')}
                      </span>
                      <span className="block text-caption text-content-secondary">
                        {owner.invoiceNo} · {formatDate(owner.saleDate)}
                      </span>
                    </span>
                    <span className="shrink-0 text-small font-bold tabular-nums text-content-primary">
                      {money(owner.amountGbp)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {interest && (interest.deals.length > 0 || interest.offers.length > 0) && (
            <Card as="section">
              <CardHeader title="Deals and offers on this watch" />
              <ul className="divide-y divide-line-subtle">
                {interest.deals.map((deal) => (
                  <li key={deal.id} className="flex items-center justify-between gap-3 px-6 py-3.5">
                    <span className="min-w-0">
                      <span className="block truncate text-small font-bold text-content-primary">{deal.title}</span>
                      <span className="block truncate text-caption text-content-secondary">
                        {deal.customerName ?? 'No customer'} · {deal.stage.replace('_', ' ').toLowerCase()}
                      </span>
                    </span>
                    <span className="shrink-0 text-small font-bold tabular-nums text-content-primary">
                      {money(deal.valueGbp)}
                    </span>
                  </li>
                ))}
                {interest.offers.map((offer) => (
                  <li key={offer.id} className="flex items-center justify-between gap-3 px-6 py-3.5">
                    <span className="min-w-0">
                      <span className="block truncate text-small text-content-primary">
                        Offer to {offer.customerName ?? 'a customer'}
                      </span>
                      <span className="block text-caption text-content-secondary">{offer.status.toLowerCase()}</span>
                    </span>
                    <span className="shrink-0 text-small font-bold tabular-nums text-content-primary">
                      {money(offer.amountGbp)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card>
            <CardHeader
              title="History"
              description={timeline.length > TIMELINE_SHOWN
                ? `The ${TIMELINE_SHOWN} most recent changes to this watch`
                : 'Every change to this watch, newest first'}
            />
            <ol className="divide-y divide-line-subtle">
              {timeline.slice(0, TIMELINE_SHOWN).map((entry) => (
                <li key={entry.id} className="flex items-start gap-4 px-6 py-4">
                  <Chip tone="neutral">{AUDIT_ACTION_LABELS[entry.action as AuditAction]}</Chip>
                  <div className="min-w-0 flex-1">
                    <p className="text-small text-content-primary">{entry.summary ?? '—'}</p>
                    {entry.changes && (
                      <ul className="mt-1.5 flex flex-col gap-0.5">
                        {Object.entries(entry.changes).map(([field, change]) => (
                          <li key={field} className="text-caption text-content-secondary">
                            <span className="font-semibold">{fieldLabel(field)}</span>:{' '}
                            {changeValue(change.from, field)} → {changeValue(change.to, field)}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="mt-1 text-caption text-content-secondary">
                      {entry.actor?.name ?? 'System'} · {formatDateTime(entry.createdAt)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
            {/* A watch that has been repriced fifty times rendered fifty
                entries and a page nine thousand pixels tall. The rest are one
                click away rather than in front of you. */}
            {timeline.length > TIMELINE_SHOWN && (
              <CardFooter>
                <span className="text-caption text-content-secondary">Older changes are kept in full.</span>
                <Link
                  href={`/settings/audit?entityType=Watch&entityId=${watch.id}`}
                  className="text-small font-bold text-content-accent hover:underline"
                >
                  See this watch&rsquo;s full history →
                </Link>
              </CardFooter>
            )}
          </Card>
        </div>
      </div>

      <p className="mt-8">
        <Link href="/inventory" className="text-small font-bold text-content-accent hover:underline">← Back to inventory</Link>
      </p>
    </>
  )
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line-subtle py-2.5 last:border-0">
      <dt className="text-small text-content-secondary">{label}</dt>
      <dd className="text-right text-small font-bold text-content-primary">{value}</dd>
    </div>
  )
}
