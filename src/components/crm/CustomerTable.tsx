'use client'

import Link from 'next/link'
import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Combine, Trash2, Users2 } from 'lucide-react'
import { useListQuery } from '@/hooks/useListQuery'
import { useSelection } from '@/hooks/useSelection'
import { deleteCustomersAction } from '@/app/actions/crm'
import { MergeCustomers } from './MergeCustomers'
import {
  Avatar, Button, Card, Chip, ConfirmDialog, EmptyState, LinkButton, Pagination, Table,
  TBody, TD, TH, THead, TR, useCurrency, useToast,
} from '@/components/ui'
import { RelativeTime } from '@/components/ui/RelativeTime'
import {
  CUSTOMER_TIER_LABELS, CUSTOMER_TYPES, CUSTOMER_TYPE_LABELS,
  type CustomerTier, type CustomerType,
} from '@/lib/enums'
import { cn } from '@/lib/cn'
import type { CustomerListResult } from '@/server/repositories/crm-repository'

const TIER_TONE: Record<CustomerTier, 'gold' | 'accent' | 'neutral'> = {
  VIP: 'gold',
  PRIORITY: 'accent',
  STANDARD: 'neutral',
}

/**
 * The customer book.
 *
 * Sorted by name by default, because that is how somebody looks for a person
 * they have already met. The two columns that decide who to ring — what they
 * have spent and when anybody last spoke to them — are on the row rather than
 * one click inside it.
 */
export function CustomerTable({ result, canDelete = false }: {
  result: CustomerListResult
  /**
   * Whether this reader may remove people from the book.
   *
   * The ticks appear only with it. A checkbox whose only action is one the
   * reader cannot take is a column of furniture.
   */
  canDelete?: boolean
}) {
  const query = useListQuery()
  const router = useRouter()
  const toast = useToast()
  const { money } = useCurrency()
  const selection = useSelection(result.total)
  const [confirming, setConfirming] = useState(false)
  const [merging, setMerging] = useState(false)
  const [busy, setBusy] = useState(false)

  const pageIds = useMemo(() => result.items.map((customer) => customer.id), [result.items])
  const chosen = pageIds.filter((id) => selection.isSelected(id))
  const allOnPage = chosen.length > 0 && chosen.length === pageIds.length
  // Said in the confirmation rather than discovered afterwards: these are the
  // people whose names are on invoices.
  const withPurchases = result.items.filter(
    (customer) => selection.isSelected(customer.id) && customer.purchaseCount > 0,
  ).length

  const remove = async () => {
    setBusy(true)
    const result = await deleteCustomersAction(chosen)
    setBusy(false)
    setConfirming(false)
    if (result.ok) {
      toast.success(result.message ?? 'Removed')
      selection.clear()
      router.refresh()
    } else {
      toast.error('Could not remove those customers', result.message)
    }
  }

  return (
    <>
      {/* The first cut anyone makes on this list, so it is one click rather
          than a filter buried in a dropdown beside four others. */}
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {[
          { value: '', label: 'Everyone' },
          ...CUSTOMER_TYPES.map((type) => ({ value: type, label: CUSTOMER_TYPE_LABELS[type] })),
        ].map((segment) => {
          const active = (query.get('customerType') ?? '') === segment.value
          return (
            <button
              key={segment.value || 'all'}
              type="button"
              aria-pressed={active}
              onClick={() => query.set('customerType', segment.value || null)}
              className={cn(
                'inline-flex h-9 items-center rounded-md px-3.5 text-small font-semibold transition-colors',
                active
                  ? 'bg-navy-700 text-content-on-brand'
                  : 'text-content-secondary hover:bg-surface-subtle hover:text-content-primary',
              )}
            >
              {segment.label}
            </button>
          )
        })}
      </div>


      {canDelete && chosen.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-line-subtle bg-surface-subtle px-4 py-2.5">
          <p className="text-small text-content-primary">
            <span className="font-bold">{chosen.length}</span>
            {' '}selected on this page
          </p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={selection.clear}>Clear</Button>
            {/*
              * Two or more. One is nothing to merge with.
              *
              * This was "exactly two", which met real data badly: a
              * company entered twice and the person who works there a
              * third time is three records of one account, and picking
              * all three made the button disappear with no explanation.
              */}
            {chosen.length >= 2 && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Combine className="h-4 w-4" />}
                onClick={() => setMerging(true)}
              >
                Merge
              </Button>
            )}
            <Button
              variant="danger"
              size="sm"
              icon={<Trash2 className="h-4 w-4" />}
              onClick={() => setConfirming(true)}
            >
              Remove
            </Button>
          </div>
        </div>
      )}

      {merging && chosen.length >= 2 && (
        <MergeCustomers
          ids={chosen}
          onClose={() => setMerging(false)}
          onMerged={() => {
            setMerging(false)
            selection.clear()
            router.refresh()
          }}
        />
      )}

      {result.items.length === 0 ? (
        <EmptyState
          icon={<Users2 className="h-6 w-6" />}
          title={query.activeFilterCount > 0 ? 'Nobody matches that' : 'No customers yet'}
          description={query.activeFilterCount > 0
            ? 'Try a wider search, or clear the filters to see the whole book.'
            : 'Add the people you sell to and every enquiry, offer and sale will collect against them.'}
          action={query.activeFilterCount > 0
            ? <button type="button" onClick={query.clearAll} className="text-small font-bold text-content-accent hover:underline">Clear the filters</button>
            : <LinkButton href="/customers?new=1">Add a customer</LinkButton>}
        />
      ) : (
        <Card className={`overflow-hidden ${query.isPending ? 'opacity-60' : ''} transition-opacity`}>
          {/* Cards on a phone, as everywhere else in the application. */}
          <ul className="divide-y divide-line-subtle sm:hidden">
            {result.items.map((customer) => (
              <li key={customer.id}>
                <Link href={`/customers/${customer.id}`} className="flex items-start gap-3 px-4 py-3.5">
                  <Avatar initials={initialsOf(customer)} id={customer.id} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-body font-bold text-content-primary">
                        {customer.firstName} {customer.lastName}
                      </span>
                      {customer.tier !== 'STANDARD' && (
                        <Chip tone={TIER_TONE[customer.tier as CustomerTier]}>
                          {CUSTOMER_TIER_LABELS[customer.tier as CustomerTier]}
                        </Chip>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-caption text-content-secondary">
                      {CUSTOMER_TYPE_LABELS[customer.customerType as CustomerType]}
                      {' · '}
                      {customer.company ?? customer.email ?? customer.phone ?? 'No contact details'}
                    </span>
                    <span className="mt-1.5 block text-caption text-content-secondary">
                      {customer.purchaseCount} bought · {money(customer.lifetimeValueGbp)} lifetime
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>

          <div className="hidden sm:block">
            <Table layout="fixed" minWidth={canDelete ? "1258px" : "1210px"}>
              <THead>
                <TR>
                  {canDelete && (
                    <TH width="48px">
                      <input
                        type="checkbox"
                        checked={allOnPage}
                        onChange={() => selection.togglePage(pageIds)}
                        aria-label="Select every customer on this page"
                        className="h-4 w-4 rounded-xs accent-teal-500"
                      />
                    </TH>
                  )}
                  {/* elastic: the only column without a width */}
                  <TH>Customer</TH>
                  <TH width="90px">Side</TH>
                  <TH width="190px">Contact</TH>
                  <TH width="120px">Country</TH>
                  <TH width="120px">Owner</TH>
                  <TH width="88px" align="right">Bought</TH>
                  <TH width="120px" align="right">Lifetime</TH>
                  <TH width="132px">Last contact</TH>
                  <TH width="150px" align="right">Open</TH>
                </TR>
              </THead>
              <TBody>
                {result.items.map((customer) => (
                  <TR key={customer.id} peek={{ kind: 'contact', id: customer.id }}>
                    {canDelete && (
                      <TD>
                        {/* Stops the click reaching the row, which opens the
                            person. Ticking somebody and landing on their
                            record instead is the kind of small betrayal that
                            makes people stop using a checkbox. */}
                        <input
                          type="checkbox"
                          checked={selection.isSelected(customer.id)}
                          onChange={() => selection.toggle(customer.id)}
                          onClick={(event) => event.stopPropagation()}
                          aria-label={`Select ${customer.firstName} ${customer.lastName}`}
                          className="h-4 w-4 rounded-xs accent-teal-500"
                        />
                      </TD>
                    )}
                    <TD>
                      <Link href={`/customers/${customer.id}`} className="flex items-center gap-3">
                        <Avatar initials={initialsOf(customer)} id={customer.id} />
                        <span className="min-w-0">
                          <span className="flex items-center gap-2">
                            <span className="truncate font-bold text-content-primary hover:underline">
                              {customer.firstName} {customer.lastName}
                            </span>
                            {customer.tier !== 'STANDARD' && (
                              <Chip tone={TIER_TONE[customer.tier as CustomerTier]}>
                                {CUSTOMER_TIER_LABELS[customer.tier as CustomerTier]}
                              </Chip>
                            )}
                          </span>
                          <span className="block truncate text-caption text-content-secondary">
                            {customer.company ?? customer.reference}
                          </span>
                        </span>
                      </Link>
                    </TD>
                    <TD>
                      <Chip tone={customer.customerType === 'TRADE' ? 'navy' : 'accent'}>
                        {CUSTOMER_TYPE_LABELS[customer.customerType as CustomerType]}
                      </Chip>
                    </TD>
                    <TD className="text-content-secondary">
                      <span className="block truncate" title={customer.email ?? undefined}>
                        {customer.email ?? customer.phone ?? '—'}
                      </span>
                    </TD>
                    <TD className="text-content-secondary">
                      <span className="block truncate">{customer.country ?? '—'}</span>
                    </TD>
                    <TD className="text-content-secondary">
                      <span className="block truncate">{customer.ownerName ?? 'Unassigned'}</span>
                    </TD>
                    <TD align="right" className="tabular-nums">{customer.purchaseCount}</TD>
                    <TD align="right" className="font-bold tabular-nums">
                      {customer.lifetimeValueGbp > 0 ? money(customer.lifetimeValueGbp) : '—'}
                    </TD>
                    <TD className="text-content-secondary">
                      {customer.lastContactedAt
                        ? <RelativeTime value={customer.lastContactedAt as unknown as string} />
                        : 'Never'}
                    </TD>
                    <TD align="right">
                      <span className="flex items-center justify-end gap-1.5">
                        {customer.openDeals > 0 && <Chip tone="accent">{customer.openDeals} deal{customer.openDeals === 1 ? '' : 's'}</Chip>}
                        {customer.openRequests > 0 && <Chip tone="neutral">{customer.openRequests} wanted</Chip>}
                        {customer.openDeals === 0 && customer.openRequests === 0 && (
                          <span className="text-caption text-content-secondary">—</span>
                        )}
                      </span>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>

          <ConfirmDialog
        open={confirming}
        title={`Remove ${chosen.length} ${chosen.length === 1 ? 'customer' : 'customers'}?`}
        message={
          withPurchases > 0
            ? `${withPurchases} of them ${withPurchases === 1 ? 'has' : 'have'} bought from you. Their sales stay on the ledger and keep pointing at them — the record is hidden from the book, not erased.`
            : 'They are hidden from the book rather than erased, so anything that already refers to them still reads.'
        }
        confirmLabel="Remove"
        tone="danger"
        loading={busy}
        onConfirm={() => { void remove() }}
        onCancel={() => setConfirming(false)}
      />

      <Pagination
            page={result.page}
            perPage={result.perPage}
            total={result.total}
            noun="customer"
            onPage={(page) => query.set('page', String(page))}
            onPerPage={(perPage) => query.set('perPage', String(perPage))}
          />
        </Card>
      )}
    </>
  )
}

function initialsOf(customer: { firstName: string; lastName: string }): string {
  return `${customer.firstName[0] ?? ''}${customer.lastName[0] ?? ''}`.toUpperCase()
}
