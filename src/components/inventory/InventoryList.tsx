'use client'
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Camera, Handshake, LayoutGrid, MoreHorizontal, PackageSearch, Receipt, Rows3, SearchX } from 'lucide-react'
import { cn } from '@/lib/cn'
import { usePathname, useSearchParams } from 'next/navigation'
import { useListQuery } from '@/hooks/useListQuery'
import { useSelection } from '@/hooks/useSelection'
import { SelectAllBanner } from '@/components/ui/DataList'
import { useColumnPreferences } from '@/hooks/useColumnPreferences'
import { useDisplayMode, type DisplayMode } from '@/hooks/useDisplayMode'
import { useTradeShots } from '@/hooks/useTradeShots'
import {
  Table, THead, TBody, TR, TD, TH, Pagination,
  EmptyState, Button, LinkButton, SkeletonTable, useCurrency,
  Zoomable,
} from '@/components/ui'
import { formatDate } from '@/lib/dates'
import { parseMoneyInput } from '@/lib/money'
import { BulkActionBar } from './BulkActionBar'
import { ColumnPicker, type ColumnDefinition } from './ColumnPicker'
import {
  QuickSellModal, type QuickSellTarget, type SalesPersonOption, type SellCustomerOption,
  type SellDealOption,
} from './QuickSellModal'
import { HoldModal, type HoldTarget } from './HoldModal'
import { InlinePriceCell } from './InlinePriceCell'
import { InlineEditCell } from './InlineEditCell'
import { amendWatchAction } from '@/app/actions/watches'
import { StatusCell } from './StatusCell'
import { InventoryGallery } from './InventoryGallery'
import { CheckDot } from '@/components/compliance/CheckLight'
import { CHECK_TONE_LABELS, watchChecks } from '@/lib/checks'
import { VoidSaleModal, type VoidTarget } from './VoidSaleModal'
import { PRODUCT_TYPE_LABELS } from '@/lib/enums'
import type { WatchStatus } from '@/lib/enums'
import type { WatchListItem, WatchListResult } from '@/server/repositories/watch-repository'
import type { Capability } from '@/lib/permissions'

/**
 * Inventory columns.
 *
 * `locked` marks the two columns without which a row cannot be identified.
 * Serial and supplier are hidden by default: they matter when reconciling a
 * specific watch, but they crowd the everyday view.
 */
export const INVENTORY_COLUMNS: readonly ColumnDefinition[] = [
  // A watch is a thing you recognise before you read it. The table knew every
  // fact about a piece and showed none of what it looks like, so picking one
  // out of four hundred rows meant reading references — and the gallery, which
  // does show them, gives up the figures to do it. Sixty-four pixels is enough
  // to know a Daytona from a Datejust, and it opens full size on a click.
  { key: 'photo', label: 'Photo' },
  { key: 'stockNo', label: 'Stock no', locked: true },
  { key: 'watch', label: 'Reference', locked: true },
  { key: 'year', label: 'Year' },
  { key: 'serial', label: 'Serial' },
  { key: 'supplier', label: 'Supplier' },
  { key: 'purchased', label: 'Purchased' },
  { key: 'cost', label: 'Cost' },
  { key: 'trade', label: 'Trade' },
  { key: 'estSale', label: 'Retail' },
  { key: 'profit', label: 'Est. profit' },
  { key: 'location', label: 'Location' },
  { key: 'owner', label: 'Owner' },
  { key: 'status', label: 'Status' },
  { key: 'checks', label: 'Checks' },
]

/**
 * Column widths, in pixels, in one place.
 *
 * The table lays out `fixed`, so these are honoured exactly rather than
 * treated as hints — which is the point, but it means the table has to be
 * told how wide it needs to be before it will scroll instead of squeezing.
 * Both the headers and that minimum are computed from this map, so they
 * cannot drift apart.
 */
const COL_WIDTH = {
  select: 56, photo: 64, stockNo: 84, watch: 176, year: 72, serial: 116, supplier: 140,
  /*
   * The money columns hold seven figures, because some of these watches do.
   *
   * At 120 the cell had 88 pixels inside its padding, and "AED 1,200,000"
   * wants 96 — so a Richard Mille's price was clipped on every screen,
   * desktop included, while a Submariner's fitted. A column that truncates
   * the expensive stock and not the cheap stock is the wrong way round.
   * 136 carries fourteen characters; the profit column takes one more for
   * its sign.
   */
  purchased: 116, cost: 136, trade: 136, estSale: 136, profit: 144, location: 140,
  owner: 140, status: 118, checks: 92, actions: 104,
} as const

/**
 * Every column is measured, and one empty column at the end takes what is
 * left over.
 *
 * The watch column used to be the elastic one, on the reasoning that it holds
 * the longest text. What that actually produced was a column sized to the
 * window rather than to its contents: on a wide screen it ran to four hundred
 * and fifty pixels for a reference and a brand name that need barely two
 * hundred, and put a hand's width of empty table between the watch and its
 * year. A gap in the middle of a row is read as a mistake, and it made the
 * row harder to follow across — which is the entire job of this table.
 *
 * So the data columns are all sized to their contents and sit together, and
 * the slack is collected at the end, where whitespace before the row's own
 * actions reads as the row finishing rather than as a hole.
 *
 * The widths are measured, not guessed. The watch column is 176px because the
 * longest reference and brand in stock render at 171px with the cell's own
 * padding, and the median at 85px; anything longer truncates with the full
 * value on hover. The first pass at this used 232px, which was 60px of empty
 * table on every row for no reason.
 *
 * The money columns are the exception to measuring against the stock on hand.
 * They are sized to hold a seven-figure price, not the largest figure that
 * happens to be in the list today, because a column that fits the current
 * data is a column that clips the day something dearer is booked in — and a
 * clipped price is not a shortened price, it is a different number. The
 * table scrolls sideways before a figure is cut.
 */

// Owner starts hidden like serial and supplier: it matters to whoever is
// reconciling ownership, not to everyone reading the list every day.
const DEFAULT_HIDDEN = ['serial', 'supplier', 'owner'] as const
const STORAGE_KEY = 'bluecroft.inventory.columns'

export interface InventoryListProps {
  result: WatchListResult
  locations: Array<{ id: string; name: string }>
  capabilities: Record<Capability, boolean>
  /** The customer book, so a sale can be attributed without leaving the row. */
  customers?: SellCustomerOption[]
  salesPeople?: SalesPersonOption[]
  /** Open deals keyed by watch, so selling one closes the deal it came from. */
  dealsByWatch?: Record<string, SellDealOption[]>
}

/**
 * Inventory list.
 *
 * Renders the same rows as a table or as a gallery of photographs — one
 * component rather than two routes, because selection, filters, paging, the
 * sell and void dialogs and the drawer are identical either way and only the
 * drawing differs. Splitting them would mean keeping two copies of all of it
 * in step.
 *
 * Selection is component state because it is ephemeral; sort, page, filters
 * and the chosen display live in the URL so a view can be shared. Clicking a
 * row or a card opens the detail drawer via `?watch=` rather than navigating,
 * so scroll position and selection survive.
 */
export function InventoryList({
  result, locations, capabilities, customers = [], salesPeople = [], dealsByWatch = {},
}: InventoryListProps) {
  const query = useListQuery()
  const router = useRouter()
  // Selection knows the difference between "these rows" and "everything that
  // matches", which is the whole reason a filtered list of three hundred can
  // now be acted on at all.
  const selection = useSelection(result.total)
  const [sellTarget, setSellTarget] = useState<QuickSellTarget | null>(null)
  // Hold and deposit ask who it is for before anything is written, so they
  // carry which of the two was chosen alongside the watch.
  const [holdTarget, setHoldTarget] = useState<{ watch: HoldTarget; status: 'RESERVED' | 'SALE_AGREED' } | null>(null)
  const canHold = capabilities['deal:create'] && capabilities['watch:update']
  const [voidTarget, setVoidTarget] = useState<VoidTarget | null>(null)

  // Money columns the role may not see are not columns at all here — not
  // hidden, absent. The page has already nulled the figures; this stops the
  // headers advertising data that will never arrive.
  const visibleColumns = useMemo(() => INVENTORY_COLUMNS.filter((column) => {
    if ((column.key === 'cost' || column.key === 'profit') && !capabilities['cost:read']) return false
    if (column.key === 'estSale' && !capabilities['revenue:read']) return false
    return true
  }), [capabilities])

  const columnKeys = useMemo(() => visibleColumns.map((c) => c.key), [visibleColumns])
  const columns = useColumnPreferences(STORAGE_KEY, columnKeys, DEFAULT_HIDDEN)
  const show = (key: string) => !columns.isHidden(key) && columnKeys.includes(key)
  const { mode, setMode } = useDisplayMode()
  const { showTrade, setShowTrade } = useTradeShots()
  // The gallery cards link to the drawer the same way the table rows do, so
  // the URL is built once here rather than twice in two components.
  const listPath = usePathname()
  const listParams = useSearchParams()

  const sort = useMemo(
    () => ({ field: query.get('sort') ?? 'stockNo', dir: (query.get('dir') ?? 'desc') as 'asc' | 'desc' }),
    [query],
  )

  // Broadcasting is a reason to pick rows, the same as moving or deleting
  // them — and the only one of the three anybody does from a phone.
  const selectable = capabilities['watch:move'] || capabilities['watch:delete']
    || capabilities['watch:broadcast']

  /**
   * How wide the table needs to be for every column to hold its stated width.
   * Below it the wrapper scrolls, which is the honest answer when twelve
   * columns are switched on at once — better than every one of them being
   * quietly squeezed. Above it the surplus goes to the spacer, not to a data
   * column.
   */
  const tableMinWidth = `${
    (selectable ? COL_WIDTH.select : 0) + COL_WIDTH.stockNo + COL_WIDTH.watch + COL_WIDTH.actions
    + (['photo', 'year', 'serial', 'supplier', 'purchased', 'cost', 'trade', 'estSale', 'profit',
        'location', 'owner', 'status', 'checks'] as const)
      .reduce((sum, key) => sum + (show(key) ? COL_WIDTH[key] : 0), 0)
  }px`
  const pageIds = useMemo(() => result.items.map((item) => item.id), [result.items])
  const allOnPageSelected = pageIds.length > 0 && pageIds.every((id) => selection.isSelected(id))

  const toggleAll = () => selection.togglePage(pageIds)
  const toggleOne = (id: string) => selection.toggle(id)

  // ⌘A selects the page, and the banner then offers the rest. Two steps rather
  // than one: silently selecting four hundred rows because somebody pressed a
  // familiar shortcut is how a bulk delete goes wrong.
  useEffect(() => {
    if (!selectable) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'a' || (!event.metaKey && !event.ctrlKey)) return
      const target = event.target as HTMLElement | null
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
      event.preventDefault()
      selection.togglePage(pageIds)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectable, pageIds, selection])

  if (query.isPending && result.items.length === 0) return <SkeletonTable rows={8} columns={8} />

  if (result.total === 0) {
    return query.activeFilterCount > 0 ? (
      <EmptyState
        variant="search"
        icon={<SearchX className="h-6 w-6" />}
        title="No watches match those filters"
        description="Try widening the date range, clearing a filter, or searching a different reference."
        action={<Button variant="secondary" onClick={query.clearAll}>Clear all filters</Button>}
      />
    ) : (
      <EmptyState
        icon={<PackageSearch className="h-6 w-6" />}
        title="No stock yet"
        description="Add your first item and it will appear here with its cost, target price and location."
        action={capabilities['watch:create'] ? <LinkButton href="/inventory/new">Add an item</LinkButton> : undefined}
      />
    )
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b border-line-subtle px-6 py-3">
        <p className="text-small text-content-secondary">
          {result.total} {result.total === 1 ? 'watch' : 'watches'}
          {capabilities['watch:price'] && mode === 'table' && (
            <span className="ml-2 hidden text-caption text-content-secondary sm:inline">
              · click a price to edit it
            </span>
          )}
        </p>
        <div className="flex items-center gap-2">
          <DisplaySwitch mode={mode} onChange={setMode} />
          {/* Only in the gallery: the table shows no photograph, so there
              would be nothing for it to change. */}
          {mode === 'gallery' && (
            <TradeShotToggle on={showTrade} onChange={setShowTrade} />
          )}
          {/* The picker chooses table columns: nothing for it to do in the
              gallery, and below sm there is no table either. */}
          {mode === 'table' && (
            <div className="hidden sm:block">
              <ColumnPicker
                columns={visibleColumns}
                isHidden={columns.isHidden}
                onToggle={columns.toggle}
                onReset={columns.showAll}
                hiddenCount={columns.hiddenCount}
              />
            </div>
          )}
        </div>
      </div>

      <div className={cn('transition-opacity', query.isPending && 'opacity-60')} aria-busy={query.isPending}>
        {mode === 'gallery' ? (
          <InventoryGallery
            items={result.items}
            selectable={selectable}
            isSelected={selection.isSelected}
            onToggle={toggleOne}
            canSeeCost={capabilities['cost:read']}
            canSeeRevenue={capabilities['revenue:read']}
            href={(id) => `${listPath}?${withParam(listParams, 'watch', id)}`}
            showTrade={showTrade}
          />
        ) : (
        <>
        {/* Below sm the table would need to be scrolled sideways to reach any
            figure, so the same rows are rendered as cards instead: the two
            numbers that matter and the status, in one tap-sized target. */}
        <ul className="divide-y divide-line-subtle sm:hidden">
          {result.items.map((watch) => (
            <MobileRow
              key={watch.id}
              watch={watch}
              selectable={selectable}
              selected={selection.isSelected(watch.id)}
              onToggle={() => toggleOne(watch.id)}
              canEditStatus={capabilities['watch:update']}
              canSell={capabilities['sale:create']}
              canVoid={capabilities['sale:delete']}
              onVoid={() => setVoidTarget({
                id: watch.id,
                stockNo: watch.stockNo,
                label: `${watch.brandName} ${watch.model}`,
              })}
              onSell={() => setSellTarget({
                id: watch.id,
                stockNo: watch.stockNo,
                model: watch.model,
                brandName: watch.brandName,
                purchasePriceGbp: watch.purchasePriceGbp,
                estSaleGbp: watch.estSaleGbp,
              })}
              canHold={canHold}
              onHold={(next) => setHoldTarget({
                status: next,
                watch: {
                  id: watch.id,
                  stockNo: watch.stockNo,
                  model: watch.model,
                  brandName: watch.brandName,
                  estSaleGbp: watch.estSaleGbp,
                },
              })}
            />
          ))}
        </ul>

        <div className="hidden sm:block">
        <Table layout="fixed" minWidth={tableMinWidth}>
          <THead>
            <TR>
              {selectable && (
                <TH width={`${COL_WIDTH.select}px`} className="hidden sm:table-cell">
                  <input
                    type="checkbox"
                    checked={allOnPageSelected}
                    onChange={toggleAll}
                    aria-label="Select all watches on this page"
                    className="h-4 w-4 rounded-xs accent-teal-500"
                  />
                </TH>
              )}
              {show('photo') && (
                <TH width={`${COL_WIDTH.photo}px`}><span className="sr-only">Photograph</span></TH>
              )}
              <TH width={`${COL_WIDTH.stockNo}px`} sortKey="stockNo" sort={sort} onSort={query.sortBy}>Stock</TH>
              <TH width={`${COL_WIDTH.watch}px`} sortKey="model" sort={sort} onSort={query.sortBy}>Watch</TH>
              {show('year') && <TH width={`${COL_WIDTH.year}px`} sortKey="year" sort={sort} onSort={query.sortBy}>Year</TH>}
              {show('serial') && <TH width={`${COL_WIDTH.serial}px`}>Serial</TH>}
              {show('supplier') && <TH width={`${COL_WIDTH.supplier}px`}>Supplier</TH>}
              {show('purchased') && <TH width={`${COL_WIDTH.purchased}px`} sortKey="purchaseDate" sort={sort} onSort={query.sortBy}>Purchased</TH>}
              {show('cost') && <TH width={`${COL_WIDTH.cost}px`} align="right" sortKey="purchasePriceGbp" sort={sort} onSort={query.sortBy}>Cost</TH>}
              {show('trade') && <TH width={`${COL_WIDTH.trade}px`} align="right" sortKey="tradePriceGbp" sort={sort} onSort={query.sortBy}>Trade</TH>}
              {show('estSale') && <TH width={`${COL_WIDTH.estSale}px`} align="right" sortKey="estSaleUsd" sort={sort} onSort={query.sortBy}>Retail</TH>}
              {show('profit') && <TH width={`${COL_WIDTH.profit}px`} align="right" sortKey="margin" sort={sort} onSort={query.sortBy}>Est. profit</TH>}
              {show('location') && <TH width={`${COL_WIDTH.location}px`} sortKey="location" sort={sort} onSort={query.sortBy}>Location</TH>}
              {show('owner') && <TH width={`${COL_WIDTH.owner}px`} sortKey="owner" sort={sort} onSort={query.sortBy}>Owner</TH>}
              {show('status') && <TH width={`${COL_WIDTH.status}px`}>Status</TH>}
              {show('checks') && <TH width={`${COL_WIDTH.checks}px`} align="center">Checks</TH>}
              {/* The column that takes up the slack — the only one without a
                  width, so under `table-fixed` everything the others leave
                  comes here. Its contents are pinned to the right regardless,
                  so the actions stay at the edge of the row while the data
                  stays packed together on the left. No phantom column, and
                  nothing in the table that does not mean something. */}
              <TH align="right"><span className="sr-only">Actions</span></TH>
            </TR>
          </THead>
          <TBody>
            {result.items.map((watch) => (
              <Row
                key={watch.id}
                watch={watch}
                show={show}
                selectable={selectable}
                selected={selection.isSelected(watch.id)}
                onToggle={() => toggleOne(watch.id)}
                canSell={capabilities['sale:create']}
                canPrice={capabilities['watch:price']}
                canAmend={capabilities['watch:amend']}
                canEditStatus={capabilities['watch:update']}
                canVoid={capabilities['sale:delete']}
                onVoid={() => setVoidTarget({
                  id: watch.id,
                  stockNo: watch.stockNo,
                  label: `${watch.brandName} ${watch.model}`,
                })}
                onSell={() => setSellTarget({
                  id: watch.id,
                  stockNo: watch.stockNo,
                  model: watch.model,
                  brandName: watch.brandName,
                  purchasePriceGbp: watch.purchasePriceGbp,
                  estSaleGbp: watch.estSaleGbp,
                })}
                canHold={canHold}
                onHold={(next) => setHoldTarget({
                  status: next,
                  watch: {
                    id: watch.id,
                    stockNo: watch.stockNo,
                    model: watch.model,
                    brandName: watch.brandName,
                    estSaleGbp: watch.estSaleGbp,
                  },
                })}
              />
            ))}
          </TBody>
        </Table>
        </div>
        </>
        )}

        {selectable && allOnPageSelected && (
          <SelectAllBanner
            pageCount={pageIds.length}
            total={result.total}
            allMatching={selection.isAllMatching}
            onSelectAll={selection.selectAllMatching}
            onClear={selection.clear}
          />
        )}

        <Pagination
          page={result.page}
          perPage={result.perPage}
          total={result.total}
          noun="watch"
          onPage={(page) => query.set('page', String(page))}
          onPerPage={(perPage) => query.set('perPage', String(perPage))}
        />
      </div>

      {!selection.empty && (
        <BulkActionBar
          count={selection.count}
          watchIds={selection.state.ids as string[]}
          /*
            The rows themselves, not just their ids. Selling needs what is
            on them — the stock number to point at, the reference to read
            back, the asking price to start the amount from — and fetching
            that again from ids when it is already on screen would be a
            round trip to learn what we are looking at.
          */
          watches={result.items
            .filter((watch) => selection.isSelected(watch.id))
            .map((watch) => ({
              id: watch.id,
              stockNo: watch.stockNo,
              model: watch.model,
              brandName: watch.brandName,
              estSaleGbp: watch.estSaleGbp ?? null,
              tradePriceGbp: watch.tradePriceGbp ?? null,
            }))}
          customers={customers}
          salesPeople={salesPeople}
          allMatching={selection.isAllMatching}
          locations={locations}
          capabilities={capabilities}
          onClear={selection.clear}
        />
      )}

      <HoldModal
        open={holdTarget !== null}
        watch={holdTarget?.watch ?? null}
        status={holdTarget?.status ?? 'RESERVED'}
        customers={customers}
        onClose={() => setHoldTarget(null)}
        onDone={() => router.refresh()}
      />

      <QuickSellModal
        salesPeople={salesPeople}
        open={sellTarget !== null}
        watch={sellTarget}
        customers={customers}
        deals={sellTarget ? dealsByWatch[sellTarget.id] ?? [] : []}
        onClose={() => setSellTarget(null)}
        onSold={() => router.refresh()}
      />

      <VoidSaleModal
        open={voidTarget !== null}
        target={voidTarget}
        onClose={() => setVoidTarget(null)}
        onVoided={() => router.refresh()}
      />
    </>
  )
}

/**
 * One watch as a card, for phones.
 *
 * The desktop row carries ten columns. On a 390px screen the same markup can
 * only show two of them without a sideways scroll, which means the price — the
 * reason anyone opens this list — is off-screen. The card keeps the identity,
 * both figures and the status visible, and the whole card opens the record.
 */
function MobileRow({
  watch, canEditStatus, canSell, canVoid, onSell, onVoid, canHold, onHold,
  selectable, selected, onToggle,
}: {
  watch: WatchListItem
  selectable: boolean
  selected: boolean
  onToggle: () => void
  canEditStatus: boolean
  canSell: boolean
  canVoid: boolean
  onSell: () => void
  onVoid: () => void
  canHold: boolean
  onHold: (next: 'RESERVED' | 'SALE_AGREED') => void
}) {
  const query = useListQuery()
  const pathname = usePathname()
  const params = useSearchParams()
  const { money, signed } = useCurrency()
  const sold = watch.status === 'SOLD'
  const profit = sold ? watch.actualProfitGbp : watch.estProfitGbp

  return (
    <li className={cn('px-4 py-3.5', watch.deletedAt && 'opacity-50', selected && 'bg-surface-subtle')}>
      <div className="flex items-start justify-between gap-3">
        {/* The phone had no way to pick a row at all, so sending a handful of
            watches to a group — the one bulk job anybody does standing up —
            could only be started from a desk. A thumb-sized target rather
            than the table's 16px box. */}
        {selectable && (
          <label className="-m-2 shrink-0 cursor-pointer p-2">
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggle}
              aria-label={`Select stock number ${watch.stockNo}`}
              className="h-5 w-5 rounded-xs accent-teal-500"
            />
          </label>
        )}
        <button
          type="button"
          onClick={() => query.set('watch', watch.id)}
          className="min-w-0 flex-1 text-left"
        >
          <span className="block truncate text-body font-bold text-content-primary">
            {watch.brandName} {watch.model}
          </span>
          <span className="mt-0.5 block truncate text-caption text-content-secondary">
            Stock {watch.stockNo} · {watch.locationName}
            {watch.productType !== 'WATCH' && ` · ${PRODUCT_TYPE_LABELS[watch.productType]}`}
          </span>
        </button>
        <StatusCell
          watchId={watch.id}
          status={watch.status as WatchStatus}
          editable={canEditStatus && !watch.deletedAt}
          canSell={canSell}
          onSell={onSell}
          canVoid={canVoid}
          onVoid={onVoid}
          canHold={canHold}
          onHold={onHold}
        />
      </div>

      {/*
        Four figures, in the order the table puts them in.

        Alex: "You also can't see trade pricing on mobile view - this is
        info you need very quickly at a glance." It was a column of the
        desktop table and nowhere else, so the one number somebody standing
        in front of another dealer needs was the one number the phone did
        not have.

        Two to a line, label and figure together on one. Four across was
        tried first and measured: it gives each figure 75 pixels, and this
        business prices in six and seven figures — "AED 620,000" wants 96,
        so three cards in five broke after the currency and the row went
        ragged. Two across gives 171, which holds a seven-figure price
        whole, and putting the label beside the figure rather than above it
        means the card is no taller than it was with three.

        A grid, so the trade price is in the same place on every card and
        the eye goes straight to it rather than hunting past a long model
        name.
      */}
      <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 text-caption">
        <Figure label="Cost" value={money(watch.purchasePriceGbp)} />
        {/* A watch never offered to the trade says so rather than showing a
            zero, exactly as its column does. */}
        <Figure
          label="Trade"
          value={watch.tradePriceGbp !== null ? money(watch.tradePriceGbp) : '—'}
          muted={watch.tradePriceGbp === null}
        />
        <Figure
          label={sold ? 'Sold for' : 'Retail'}
          value={sold && watch.soldAmountGbp !== null
            ? money(watch.soldAmountGbp)
            : watch.estSaleGbp !== null ? money(watch.estSaleGbp) : 'No price'}
          muted={!sold && watch.estSaleGbp === null}
        />
        <Figure
          label={sold ? 'Profit' : 'Est. profit'}
          value={profit !== null ? signed(profit) : '—'}
          tone={profit === null ? undefined : profit >= 0 ? 'good' : 'bad'}
          muted={profit === null}
        />
      </dl>
    </li>
  )
}


/**
 * One figure on a phone's card: what it is, then what it is.
 *
 * Beside rather than above, which is what lets four of them sit in the
 * height two used to take.
 */
function Figure({ label, value, tone, muted }: {
  label: string
  value: string
  tone?: 'good' | 'bad'
  muted?: boolean
}) {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5">
      <dt className="shrink-0 text-content-secondary">{label}</dt>
      <dd className={cn(
        'min-w-0 font-bold tabular-nums',
        muted ? 'font-normal text-content-muted'
          : tone === 'good' ? 'text-content-accent'
          : tone === 'bad' ? 'text-state-danger'
          : 'text-content-primary',
      )}>
        {value}
      </dd>
    </div>
  )
}

/** The current query with one parameter set, for a link that opens a drawer. */
function withParam(params: URLSearchParams, key: string, value: string): string {
  const next = new URLSearchParams(params.toString())
  next.set(key, value)
  return next.toString()
}

/**
 * Table or gallery.
 *
 * Two icon buttons rather than a dropdown: there are two options, both are
 * one glance to understand, and a menu would hide the choice behind a click.
 * Labelled for anybody who cannot see the icons, and pressed-state carried on
 * the button so it is announced as a toggle rather than as a link.
 */
function DisplaySwitch({ mode, onChange }: { mode: DisplayMode; onChange: (mode: DisplayMode) => void }) {
  const options = [
    { value: 'table' as const, label: 'Table', icon: Rows3 },
    { value: 'gallery' as const, label: 'Gallery', icon: LayoutGrid },
  ]
  return (
    <div className="inline-flex rounded-md border border-line-subtle bg-surface-subtle p-0.5" role="group" aria-label="How to show the stock">
      {options.map((option) => {
        const Icon = option.icon
        const active = mode === option.value
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            aria-pressed={active}
            aria-label={`${option.label} view`}
            title={`${option.label} view`}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-caption font-semibold transition-colors',
              active
                ? 'bg-surface-raised text-content-primary shadow-sm'
                : 'text-content-secondary hover:text-content-primary',
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}

/**
 * Show the trade photographs instead of the published ones.
 *
 * One switch rather than a pair, because this is not a choice between two
 * equal views: the published photograph is what the stock list is, and this
 * is a mode you are briefly in. Pressed, it says so — the label stays on
 * screen at every width, which a view that changes what the pictures mean
 * has to do.
 */
function TradeShotToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!on)}
      aria-pressed={on}
      title={on
        ? 'Showing trade photographs — these never reach the website'
        : 'Show the trade photograph of each watch instead'}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-caption font-semibold transition-colors',
        on
          ? 'border-teal-500 bg-teal-100 text-teal-900'
          : 'border-line-subtle bg-surface-subtle text-content-secondary hover:text-content-primary',
      )}
    >
      <Handshake className="h-3.5 w-3.5" aria-hidden />
      Trade shots
    </button>
  )
}

function Row({
  watch, show, selectable, selected, onToggle,
  canSell, canPrice, canAmend, canEditStatus, canVoid, onSell, onVoid, canHold, onHold,
}: {
  watch: WatchListItem
  show: (key: string) => boolean
  selectable: boolean
  selected: boolean
  onToggle: () => void
  canSell: boolean
  canPrice: boolean
  /** The owner's alone: correcting a booked-in figure from the list. */
  canAmend: boolean
  canEditStatus: boolean
  canVoid: boolean
  onSell: () => void
  onVoid: () => void
  canHold: boolean
  onHold: (next: 'RESERVED' | 'SALE_AGREED') => void
}) {
  const query = useListQuery()
  const pathname = usePathname()
  const params = useSearchParams()
  const { money, signed, currency, convert } = useCurrency()
  const sold = watch.status === 'SOLD'
  /**
   * A figure is edited in whatever currency is on display and sent back in
   * that currency, exactly as the retail price already works — nobody should
   * have to convert by hand to correct a cost.
   */
  const asInput = (baseMinor: number | null) =>
    baseMinor === null ? '' : String(convert(baseMinor) / 100)
  /**
   * Renaming the piece.
   *
   * Parsed here rather than trusted to the server's coercion so that "1,502"
   * and " 1502 " — a number pasted out of a spreadsheet, which is where these
   * come from — are read as the number they plainly are.
   */
  const amendStockNo = async (raw: string) => {
    const digits = raw.replace(/[^0-9]/g, '')
    if (!digits) return 'Enter a stock number.'
    const next = Number(digits)
    if (next === watch.stockNo) return null
    const result = await amendWatchAction({ field: 'stockNo', id: watch.id, stockNo: next })
    return result.ok ? null : (result.errors?.stockNo ?? result.message ?? 'The change was rejected.')
  }

  const amendMoney = (field: 'purchase' | 'trade') => async (raw: string) => {
    const entered = parseMoneyInput(raw)
    if (entered === null) return 'Enter an amount.'
    const result = await amendWatchAction({ field, id: watch.id, amount: entered / 100, currency })
    return result.ok ? null : (result.message ?? 'The change was rejected.')
  }
  // Sold rows show realised figures; everything else shows the estimate.
  const profit = sold ? watch.actualProfitGbp : watch.estProfitGbp
  const checks = watchChecks({
    vatNo: watch.supplierVatNo,
    entityType: watch.supplierEntityType,
    vatCheckStatus: watch.supplierVatCheckStatus,
    vatCheckedAt: watch.supplierVatCheckedAt,
    directorName: watch.supplierDirectorName,
    idCheckStatus: watch.supplierIdCheckStatus,
    idCheckedAt: watch.supplierIdCheckedAt,
    idDocumentExpiresOn: watch.supplierIdDocumentExpiresOn,
    serial: watch.serial,
    registerCheckStatus: watch.registerCheckStatus,
    registerCheckedAt: watch.registerCheckedAt,
  })

  return (
    <TR
      selected={selected}
      peek={{ kind: 'watch', id: watch.id }}
      className={cn('group', watch.deletedAt && 'opacity-50')}
    >
      {selectable && (
        <TD className="hidden sm:table-cell">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Select stock number ${watch.stockNo}`}
            className="h-4 w-4 rounded-xs accent-teal-500"
          />
        </TD>
      )}
      {show('photo') && (
        <TD>
          {/* The trade shot when there is no published photograph: on this
              screen the question is "which watch is this", and the one taken
              on the desk answers it as well as the catalogue one. */}
          <Thumb watch={watch} dimmed={sold} />
        </TD>
      )}
      {/* The number the piece is called by, and now correctable.
          It was unchangeable everywhere — no form, no cell, and an importer
          that refused a number it did not already know. That held while
          nothing else owned the numbering; the accounts do, and a figure the
          business is reconciled against cannot be the one thing that can
          only be fixed by rebuilding the row. Behind the owner's own
          capability, beside cost and serial, because renaming a piece is at
          least as consequential as repricing it. */}
      <TD align="left" className="relative font-bold text-navy-700">
        <InlineEditCell
          label="stock number" kind="number" editable={canAmend && !watch.deletedAt}
          value={String(watch.stockNo)}
          display={watch.stockNo}
          placeholder="Set stock number"
          onSave={amendStockNo}
        />
      </TD>
      <TD>
        {/* A link, not a button. It goes to a URL — `?watch=…` opens the
            drawer — so it should be middle-clickable and copyable like every
            other route to a record. It was also the only two-line "control"
            in the product, which is how a 38px height nothing else uses got
            into the computed-style audit. */}
        <Link
          href={`${pathname}?${withParam(params, 'watch', watch.id)}`}
          scroll={false}
          className="block text-left"
        >
          <span className="block truncate font-bold text-content-primary hover:underline" title={watch.model}>{watch.model}</span>
          <span className="block truncate text-caption text-content-secondary">
            {watch.brandName}
            {/* Marked only when it is not a watch. Nearly every row is one, so
                a type on every row would be a column of the same word — the
                thing worth seeing at a glance is the exception. */}
            {watch.productType !== 'WATCH' && (
              <> · <span className="font-bold text-navy-700">{PRODUCT_TYPE_LABELS[watch.productType]}</span></>
            )}
          </span>
        </Link>
      </TD>
      {/* Tabular figures so the years line up as a column of digits rather
          than drifting against each other. */}
      {show('year') && (
        <TD className="relative tabular-nums text-content-secondary">
          <InlineEditCell
            label="year" kind="number" editable={canAmend && !watch.deletedAt}
            value={watch.year === null ? '' : String(watch.year)}
            display={watch.year ?? <span className="text-content-muted">—</span>}
            placeholder="Add year"
            onSave={async (raw) => {
              const text = raw.trim()
              const result = await amendWatchAction({
                field: 'year', id: watch.id, year: text === '' ? null : Number(text),
              })
              return result.ok ? null : (result.message ?? 'The change was rejected.')
            }}
          />
        </TD>
      )}
      {show('serial') && (
        <TD className="relative text-content-secondary" title={watch.serial ?? undefined}>
          <InlineEditCell
            label="serial number" editable={canAmend && !watch.deletedAt}
            value={watch.serial ?? ''}
            display={watch.serial ?? <span className="text-content-muted">—</span>}
            placeholder="Add serial"
            onSave={async (raw) => {
              const result = await amendWatchAction({ field: 'serial', id: watch.id, serial: raw.trim() })
              return result.ok ? null : (result.message ?? 'The change was rejected.')
            }}
          />
        </TD>
      )}
      {show('supplier') && (
        <TD className="text-content-secondary">
          <span className="block truncate" title={watch.supplierName}>{watch.supplierName}</span>
        </TD>
      )}
      {show('purchased') && <TD className="text-content-secondary">{formatDate(watch.purchaseDate)}</TD>}
      {show('cost') && (
        <TD align="right" className="relative font-bold">
          <InlineEditCell
            label="cost" kind="money" align="right" editable={canAmend && !watch.deletedAt}
            value={asInput(watch.purchasePriceGbp)}
            display={money(watch.purchasePriceGbp)}
            placeholder="Set cost"
            onSave={amendMoney('purchase')}
          />
        </TD>
      )}
      {/* Between the two it sits between, in the same order as the form. A
          watch never offered to the trade says so rather than showing a
          zero. */}
      {show('trade') && (
        <TD align="right" className="relative text-content-secondary">
          <InlineEditCell
            label="trade price" kind="money" align="right" editable={canAmend && !watch.deletedAt}
            value={asInput(watch.tradePriceGbp)}
            display={watch.tradePriceGbp === null
              ? <span className="text-content-muted">—</span>
              : money(watch.tradePriceGbp)}
            placeholder="Set trade"
            onSave={amendMoney('trade')}
          />
        </TD>
      )}
      {show('estSale') && (
        <TD align="right" className="relative">
          {/* A sold watch shows what it actually made, not what somebody once
              hoped it would. */}
          {sold
            ? money(watch.soldAmountGbp ?? watch.estSaleGbp)
            : <InlinePriceCell watchId={watch.id} baseMinor={watch.estSaleGbp} editable={canPrice} />}
        </TD>
      )}
      {show('profit') && (
        <TD align="right" className={cn('font-bold', profit !== null && profit >= 0 ? 'text-content-accent' : profit !== null ? 'text-state-danger' : '')}>
          {profit !== null ? signed(profit) : '—'}
        </TD>
      )}
      {show('location') && (
        <TD className="text-content-secondary">
          <span className="block truncate" title={watch.locationName}>{watch.locationName}</span>
        </TD>
      )}
      {show('owner') && (
        <TD className="text-content-secondary">
          {/* Not a dash. Unowned stock is a question nobody has answered yet,
              and saying so is what gets it answered. */}
          {watch.ownerName
            ? <span className="block truncate" title={watch.ownerName}>{watch.ownerName}</span>
            : <span className="text-content-tertiary">Unassigned</span>}
        </TD>
      )}
      {show('status') && (
        <TD>
          <StatusCell
            watchId={watch.id}
            status={watch.status as WatchStatus}
            editable={canEditStatus && !watch.deletedAt}
            canSell={canSell}
            onSell={onSell}
            canVoid={canVoid}
            onVoid={onVoid}
            canHold={canHold}
            onHold={onHold}
          />
        </TD>
      )}
      {show('checks') && (
        <TD align="center">
          <CheckDot tone={checks.tone} label={`${CHECK_TONE_LABELS[checks.tone]} — ${checks.summary}`} />
        </TD>
      )}
      <TD>
        <div className="flex items-center justify-end gap-0.5">
          {canSell && !sold && !watch.deletedAt && (
            <button
              type="button"
              onClick={onSell}
              title={`Mark stock ${watch.stockNo} as sold`}
              aria-label={`Mark stock number ${watch.stockNo} as sold`}
              className="inline-flex h-8 items-center gap-1 rounded-sm px-2 text-caption font-bold text-content-accent opacity-0 transition-opacity hover:bg-teal-100 focus-visible:opacity-100 group-hover:opacity-100"
            >
              <Receipt className="h-3.5 w-3.5" aria-hidden />
              Sell
            </button>
          )}
          <Link
            href={`/inventory/${watch.id}`}
            aria-label={`Open full record for stock number ${watch.stockNo}`}
            className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-content-secondary hover:bg-surface-subtle hover:text-content-primary"
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </Link>
        </div>
      </TD>
    </TR>
  )
}

/**
 * A watch, small enough for a table row and openable.
 *
 * Deliberately `object-cover` at this size — a 40-pixel square showing the
 * whole of a portrait photograph is mostly background, and what identifies a
 * watch across a list is the dial, which is in the middle. The viewer it opens
 * shows the whole frame uncropped.
 */
function Thumb({ watch, dimmed }: { watch: WatchListItem; dimmed: boolean }) {
  const id = watch.primaryImageId ?? watch.tradeImageId
  const alt = `${watch.brandName} ${watch.model}, stock ${watch.stockNo}`

  if (!id) {
    return (
      <span
        className="flex h-10 w-10 items-center justify-center rounded-sm bg-surface-subtle text-content-muted"
        title="No photograph"
      >
        <Camera className="h-3.5 w-3.5" aria-hidden />
      </span>
    )
  }

  return (
    <Zoomable
      src={`/api/images/${id}`}
      alt={alt}
      caption={alt}
      className={cn(
        'h-10 w-10 rounded-sm border border-line-subtle object-cover',
        dimmed && 'opacity-60',
      )}
    />
  )
}
