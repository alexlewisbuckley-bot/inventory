import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { feeInBase } from '@/server/services/brokerage-service'
import { feeArms, matchesNeedle, type LedgerRow } from '@/server/services/sales-ledger'
import type { SaleQuery } from '@/server/repositories/sale-repository'
import { RATE_SCALE } from '@/lib/currency'

const read = (path: string) => readFileSync(path, 'utf8')

/**
 * A fee earned selling somebody else's watch. No stock, no cost, no margin —
 * which is the whole reason it could not be recorded as a sale.
 */

describe('converting the fee', () => {
  const rates = { USD: 9806, GBP: 21000 } as never

  it('leaves a fee already agreed in dirhams alone', () => {
    const { feeBase, feeFxRate } = feeInBase(500000, 'AED', rates)
    expect(feeBase).toBe(500000)
    expect(feeFxRate).toBe(RATE_SCALE)
  })

  it('converts a dollar fee to base minor units', () => {
    // $5,000.00 at the stored rate, the same arithmetic a sale uses.
    const { feeBase } = feeInBase(500000, 'USD', rates)
    expect(feeBase).toBe(Math.round((500000 * RATE_SCALE) / 9806))
  })

  it('falls back to parity rather than inventing a rate', () => {
    // An unknown currency must not silently scale the figure by zero or
    // explode — a fee that quietly becomes 0 is worse than one left as typed.
    const { feeBase } = feeInBase(500000, 'CHF' as never, {} as never)
    expect(feeBase).toBe(500000)
  })
})

describe('why it is not a sale', () => {
  const migration = read('src/server/db/migrations/0045_brokerage.sql')
  const schema = read('src/server/db/schema.ts')

  it('is its own table, leaving sales.watchId required', () => {
    // Seven queries inner-join sales to watches. A nullable watch_id would
    // drop these rows from the sales list, the customer history and the
    // reports, and the queries that did show them would average a sale
    // price and a margin over something that was never stock.
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS brokerages/)
    expect(schema).toMatch(/watchId: text\('watch_id'\)\.notNull\(\)/)
  })

  it('keeps the agreed figure as well as the base figure', () => {
    // The paperwork says $5,000; the reports add up dirhams. Losing either
    // makes one of those two conversations impossible.
    for (const column of ['fee_amount', 'fee_currency', 'fee_base', 'fee_fx_rate']) {
      expect(migration).toContain(column)
    }
  })

  it('voids rather than deletes, as a sale does', () => {
    expect(migration).toMatch(/voided_at/)
    expect(read('src/server/services/brokerage-service.ts')).toMatch(/export async function voidBrokerage/)
  })

  it('uses snake_case columns the mapper can actually find', () => {
    // Postgres folds unquoted identifiers to lowercase, so a soldFor column
    // becomes soldfor and the mapping silently misses it.
    expect(migration).not.toMatch(/\b(soldFor|soldTo|feeAmount|brokeredOn)\b/)
  })
})

describe('where the money lands', () => {
  const pnl = read('src/server/services/pnl-service.ts')
  const service = read('src/server/services/brokerage-service.ts')

  it('is income, added after gross profit rather than into it', () => {
    expect(pnl).toMatch(/trading\.grossProfit \+ brokered\.total \+ interest\.total - totalCosts/)
    // Not folded into the trading lines, which would inflate revenue and
    // margin on stock that never existed.
    expect(pnl).not.toMatch(/invoiced: trading\.invoiced \+/)
  })

  it('counts towards the salesperson, because the fee is the profit', () => {
    expect(service).toMatch(/export async function commissionBaseForMonth/)
    expect(service).toMatch(/paidProfit: Number\(row\.paidProfit\) \+ fees\.paidProfit/)
  })

  it('is read through one function everywhere, so the reports agree', () => {
    for (const path of [
      'src/server/services/pnl-service.ts',
      'src/app/(app)/reports/commission/page.tsx',
      'src/app/(app)/reports/costs/page.tsx',
    ]) {
      expect(read(path), path).toMatch(/commissionBaseForMonth/)
    }
  })

  it('separates settled from unsettled, as the sales ledger does', () => {
    expect(service).toMatch(/paymentStatus} = 'PAID'/)
    expect(service).toMatch(/paymentStatus} <> 'PAID'/)
  })

  it('excludes voided and deleted rows from every total', () => {
    expect(service).toMatch(/const live = \(\) => and\(isNull\(brokerages\.voidedAt\), isNull\(brokerages\.deletedAt\)\)/)
  })
})

describe('recording one', () => {
  const action = read('src/app/actions/watches.ts')
  const ledger = read('src/server/services/sales-ledger.ts')

  it('is behind sale:create, the same door as booking a sale', () => {
    expect(action).toMatch(/recordBrokerageAction/)
    expect(action).toMatch(/requireCapability\('sale:create'\)/)
  })

  it('lands in the sales ledger rather than a list of its own', () => {
    const page = read('src/app/(app)/sales/page.tsx')
    expect(page).toMatch(/findSalesLedger\(query\)/)
    expect(ledger).toMatch(/kind: 'COMMISSION'/)
  })

  it('is offered even before the first stock sale', () => {
    // A business that has not sold its own stock yet may still have
    // brokered a deal, and that is exactly when it needs somewhere to go.
    const page = read('src/app/(app)/sales/page.tsx')
    expect(page).toMatch(/<RecordCommission/)
    expect(page).toMatch(/Always offered, including on a first run/)
  })

  /** A channel clause as the filter bar writes it. */
  const channelIs = (operator: 'is' | 'isNot', ...values: string[]) =>
    ({ f: [{ field: 'channel', operator, values }] } as unknown as SaleQuery)

  it('drops out of a view filtered to stock sales', () => {
    expect(feeArms({ channel: ['RETAIL'] } as SaleQuery)).toEqual({ commissions: false, charges: false })
  })

  it('stays in the ledger when something is typed in the search box', () => {
    /*
     * This used to be the opposite, and it hid sales.
     *
     * The rule was that a text search is a question about stock, because a
     * fee had no stock number and no watch for the needle to match. Then a
     * linked commission started carrying its real stock number, model and
     * brand, and nobody came back to this. Searching a reference returned
     * the one watch we had owned and silently dropped every brokered deal
     * on the same model — Alex searched 116503, saw one row, and knew the
     * business had sold several.
     *
     * The needle is answered by `matchesNeedle` against the same fields
     * the sales query matches, so the arms must stay open for it to reach
     * them.
     */
    expect(feeArms({ q: '116655' } as SaleQuery)).toEqual({ commissions: true, charges: true })
  })

  it('answers the needle on the fields a fee row actually carries', () => {
    const row = {
      invoiceNo: 'INV-900', customerName: 'Buyer A', soldByName: 'Alex',
      model: 'Rolex 116503', brandName: 'Rolex', stockNo: 4312,
    } as unknown as LedgerRow

    // The reference is the case that was reported.
    expect(matchesNeedle(row, '116503')).toBe(true)
    // Case and padding are not the customer's problem.
    expect(matchesNeedle(row, '  ROLEX ')).toBe(true)
    // The stock number is a number in the row and text in the box.
    expect(matchesNeedle(row, '4312')).toBe(true)
    expect(matchesNeedle(row, 'INV-900')).toBe(true)
    expect(matchesNeedle(row, 'Buyer')).toBe(true)
    // And a needle that matches nothing must not let the row through,
    // or the search is decoration.
    expect(matchesNeedle(row, '126710')).toBe(false)
    // An empty box is not a search.
    expect(matchesNeedle(row, '   ')).toBe(true)
  })

  it('does not fall over on a fee row with nothing filled in', () => {
    // A buy-back charge has no salesperson and no stock number, and a
    // commission can be recorded with a description and nothing else.
    const bare = {
      invoiceNo: '—', customerName: null, soldByName: null,
      model: 'Interest, month 4', brandName: 'Buy-back', stockNo: 0,
    } as unknown as LedgerRow
    expect(matchesNeedle(bare, 'interest')).toBe(true)
    expect(matchesNeedle(bare, '116503')).toBe(false)
  })

  it('drops out for a filter on any field but channel', () => {
    /*
     * The clause is applied in SQL against the sales table, and the fee
     * ledgers are not in it — so a payment status that was never tested
     * against these rows must not be allowed to appear to have been.
     */
    const payment = { f: [{ field: 'paymentStatus', operator: 'is', values: ['PENDING'] }] }
    expect(feeArms(payment as unknown as SaleQuery)).toEqual({ commissions: false, charges: false })
    // And a channel clause alongside another field is still that other
    // question, so both go.
    const mixed = { f: [
      { field: 'channel', operator: 'is', values: ['COMMISSION'] },
      { field: 'paymentStatus', operator: 'is', values: ['PENDING'] },
    ] }
    expect(feeArms(mixed as unknown as SaleQuery)).toEqual({ commissions: false, charges: false })
  })

  it('stays in a view filtered to its own channel, through the filter bar', () => {
    /*
     * The rule used to read `channel=` and make an exception for
     * Commission. Then channel moved into the shared filter bar, which
     * writes `f=` clauses, and the exception stopped applying to the only
     * path the interface still uses — so picking Commission returned an
     * empty list, silently, for the filter these rows are the point of.
     */
    expect(feeArms(channelIs('is', 'COMMISSION'))).toEqual({ commissions: true, charges: false })
    expect(feeArms(channelIs('is', 'TRADE', 'COMMISSION'))).toEqual({ commissions: true, charges: false })
  })

  it('does the same for buy-back charges, which never worked at all', () => {
    // Buy-back is a channel too and had an exception on neither path, so
    // filtering to it returned an empty list from the day it existed. One
    // boolean could not have fixed that without also putting commissions
    // in the Buy-back view.
    expect(feeArms(channelIs('is', 'BUYBACK'))).toEqual({ commissions: false, charges: true })
    expect(feeArms(channelIs('is', 'COMMISSION', 'BUYBACK')))
      .toEqual({ commissions: true, charges: true })
  })

  it('reads "is not" as the other side of the same question', () => {
    // "Everything except the fees" is how the stock-only view is written,
    // and it has to drop both rather than be treated as an unknown clause.
    expect(feeArms(channelIs('isNot', 'COMMISSION', 'BUYBACK')))
      .toEqual({ commissions: false, charges: false })
    expect(feeArms(channelIs('isNot', 'RETAIL')))
      .toEqual({ commissions: true, charges: true })
  })

  it('still honours the older channel= parameter', () => {
    // Nothing writes it any more, but a bookmarked URL from before the
    // filter bar took channel over still can.
    expect(feeArms({ channel: ['COMMISSION'] } as SaleQuery))
      .toEqual({ commissions: true, charges: false })
    expect(feeArms({ channel: ['BUYBACK'] } as SaleQuery))
      .toEqual({ commissions: false, charges: true })
  })

  it('shows both kinds when nothing is filtered', () => {
    expect(feeArms({} as SaleQuery)).toEqual({ commissions: true, charges: true })
  })

  it('carries the commission channel rather than defaulting to retail', () => {
    // The column printed a dash, so a stored 'RETAIL' on a brokered deal
    // was an invisible lie. It reads "Commission" there now.
    expect(ledger).toMatch(/channel: 'COMMISSION'/)
  })

  it('puts the commission marker in the channel column, not under the name', () => {
    const table = read('src/components/sales/SalesTable.tsx')
    expect(table).toMatch(/sale\.channel === 'COMMISSION' \? 'navy' : 'neutral'/)
    // The old badge sat beside the watch name, which is not where a
    // reader looks to ask how something sold.
    expect(table).not.toMatch(/<Chip tone="navy">Commission<\/Chip>/)
  })

  it('prints a dash for cost and margin rather than a zero', () => {
    // Margin on something with no cost is undefined, not 100%, and a zero
    // would be averaged into the weighted margin above the table.
    const table = read('src/components/sales/SalesTable.tsx')
    expect(table).toMatch(/stockless\(sale\) \? '—' : money\(sale\.costGbp\)/)
    expect(table).toMatch(/stockless\(sale\) \? '—' : formatPct/)
    // One idea, named once. The four consequences of "no watch under this
    // row" drifted apart the last time a kind was added, and a commission
    // briefly offered the verbs of a sale.
    const kinds = readFileSync('src/lib/ledger-kind.ts', 'utf8')
    expect(kinds).toMatch(/kind === 'COMMISSION' \|\| row\.kind === 'BUYBACK'/)
  })

  it('never fails silently on a rejected form', () => {
    // It did: it rejected on two fields the form does not render and the
    // panel printed nothing, so the button looked dead.
    const action = read('src/app/actions/watches.ts')
    expect(action).toMatch(/message: 'Check the highlighted fields and try again\.'/)
    const modal = read('src/components/sales/RecordCommission.tsx')
    expect(modal).toMatch(/useEffect\(\(\) => \{/)
    // Closing from the render body is a state update during render; React
    // refuses it and the panel sits open looking broken.
    expect(modal).not.toMatch(/if \(state\.ok && open\) \{/)
  })

  it('tolerates form fields that are absent entirely', () => {
    // formData.get() returns null, and optional() accepts undefined only.
    const validation = read('src/lib/validation.ts')
    expect(validation).toMatch(/customerId: z\.string\(\)\.trim\(\)\.nullish\(\)/)
    expect(validation).toMatch(/reference: z\.string\(\)\.trim\(\)\.max\(60\)\.nullish\(\)/)
  })
})

describe('a commission counts as a sale, and as profit', () => {
  const page = read('src/app/(app)/sales/page.tsx')

  it('is in the sales count', () => {
    // Both the tile and the header read one expression now, so they cannot
    // drift apart again; its definition is pinned in sales-by-person-link.
    expect(page).toMatch(/value=\{ledgerCount\}/)
    expect(page).toMatch(/const ledgerCount = summary\.count \+ brokerTotals\.count \+ interest\.count/)
  })

  it('is in revenue', () => {
    /*
     * Interest on a buy-back is money the business took in, and it has a
     * row in the list under this card. Revenue counted the commissions and
     * stopped, so a view holding a charge showed a figure its own rows
     * added up past — the count said four, the revenue covered three.
     */
    expect(page).toMatch(/money\(summary\.revenueGbp \+ brokerTotals\.total \+ interest\.total\)/)
  })

  it('is in realised profit', () => {
    expect(page).toMatch(/formatBaseSigned\(summary\.profitGbp \+ brokerTotals\.total \+ interest\.total, currency, rates\)/)
  })

  it('is not in the weighted margin, and the caption says so', () => {
    // Margin is profit over cost. A fee has no cost under it, so it has no
    // margin — undefined rather than a hundred per cent — and folding it
    // in would replace the figure with one that cannot be compared to last
    // month's. So the figure is still read off the stock-only average...
    expect(page).toMatch(/formatPct\(summary\.avgMarginBps \/ 100\)/)
    expect(page).toMatch(/'on stock sold'/)
    /*
     * ...and now says nothing at all where the view holds no stock to have
     * a margin on. The average is zero then, and zero prints as "0.0%",
     * which reads as "we made nothing on these" rather than "this does not
     * apply" — the same mistake this test exists to stop, one level up.
     * Unreachable until the view bar put a Commission chip one click away.
     */
    expect(page).toMatch(/summary\.count > 0 \? formatPct\(summary\.avgMarginBps \/ 100\) : '—'/)
    expect(page).toMatch(/nothing sold from stock in this view/)
  })

  it('leaves the header agreeing with the tiles', () => {
    // A header counting them apart from the rows they sit beside would be
    // describing a different table.
    expect(page).toMatch(/\$\{ledgerCount\} \$\{ledgerCount === 1 \? 'sale' : 'sales'\}/)
    expect(page).toMatch(/money\(summary\.revenueGbp \+ brokerTotals\.total \+ interest\.total\)\} revenue/)
  })
})

describe('a fee on one of our own watches', () => {
  const service = read('src/server/services/brokerage-service.ts')
  const migration = read('src/server/db/migrations/0047_commission_on_our_own.sql')

  it('takes the watch off the shelf in the same transaction', () => {
    // A fee recorded while the watch stayed in stock is the failure this
    // exists to prevent: the piece is gone, the website still offers it,
    // and the stock list still counts its capital.
    expect(service).toMatch(/await withTransaction\(async \(\) => \{/)
    expect(service).toMatch(/\.set\(\{ status: 'SOLD', updatedAt: new Date\(\) \}\)/)
  })

  it('refuses a watch that already has a sale', () => {
    // Two records of one event. The message points at the conversion,
    // which is the thing they actually wanted.
    expect(service).toMatch(/already has a sale recorded against it/)
    expect(service).toMatch(/Record as commission/)
  })

  it('refuses a second fee on the same watch', () => {
    expect(service).toMatch(/already has a commission recorded against it/)
    // Belt and braces: the database will not hold two either.
    expect(migration).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS brokerages_watch_idx/)
    expect(migration).toMatch(/WHERE watch_id IS NOT NULL AND voided_at IS NULL/)
  })

  it('keeps the fee if the watch record is ever removed', () => {
    // The money is an accounting fact that outlives tidying of the stock.
    expect(migration).toMatch(/REFERENCES watches\(id\) ON DELETE SET NULL/)
  })

  it('offers only stock we still hold', () => {
    expect(service).toMatch(/inArray\(watches\.status, \['IN_STOCK', 'RESERVED', 'SALE_AGREED'\]\)/)
  })
})

describe('a sale that should have been a commission', () => {
  const service = read('src/server/services/brokerage-service.ts')
  const action = read('src/app/actions/watches.ts')
  const table = read('src/components/sales/SalesTable.tsx')

  it('voids the sale rather than deleting it', () => {
    // An invoice that was issued is a fact, and the reports already skip
    // voided rows.
    expect(service).toMatch(/voidReason: 'Recorded as a commission instead'/)
    expect(service).not.toMatch(/delete\(sales\)/)
  })

  it('carries the watch, the date and the salesperson across', () => {
    expect(service).toMatch(/watchId: sale\.watchId/)
    expect(service).toMatch(/brokeredOn: sale\.saleDate/)
    expect(service).toMatch(/soldById: sale\.soldById/)
  })

  it('leaves the watch sold, because it did sell', () => {
    // Only what the business earned on it changes.
    const convert = service.slice(service.indexOf('convertSaleToBrokerage'))
    expect(convert).not.toMatch(/status: 'IN_STOCK'/)
  })

  it('is behind the same capability as voiding, which is half of what it does', () => {
    expect(action).toMatch(/saleToCommissionAction/)
    const fn = action.slice(action.indexOf('export async function saleToCommissionAction'))
    expect(fn.slice(0, 400)).toMatch(/requireCapability\('sale:delete'\)/)
  })

  it('is offered where somebody works out that it was one', () => {
    /*
     * Alex, looking at the correction dialog: "correction of sale cannot be
     * updated to commision of sale this is a feature we need to include."
     *
     * It could, from the row menu — which is not where he was standing. The
     * correction dialog is where you read the cost and the price and realise
     * neither was ever the firm's money, and it already lists what it cannot
     * do ("void it and record it again — that is a different sale, not a
     * typo") without mentioning this one. So a door out of it, to the same
     * dialog the row menu opens.
     */
    const edit = read('src/components/sales/EditSaleModal.tsx')
    expect(edit).toContain('Was this a commission rather than a sale of our own watch?')
    expect(edit).toContain('Record it as a commission…')
    expect(edit).toContain('onConvertToCommission')
  })

  it('offers that door only to somebody who may void', () => {
    // Converting is half a void, and the row menu has always put it behind
    // the same capability. A second route at a lower bar is the same power
    // through a side door.
    expect(table).toContain('onConvertToCommission={canVoid && editTarget ?')
    // And it hands over the sale that is actually open, not the last one
    // somebody looked at.
    expect(table).toMatch(/id: editTarget\.id/)
    expect(table).toMatch(/invoiceNo: editTarget\.invoiceNo/)
  })

  it('closes the correction as it opens the commission', () => {
    // Two dialogs about one sale, stacked, with the one underneath still
    // offering to save a correction that is about to be voided.
    const table2 = read('src/components/sales/SalesTable.tsx')
    /*
     * The callback body alone. Sliced wider, this passes on the `onClose`
     * handler sitting two lines below it — which is a different thing
     * closing a different way, and was exactly what the first version of
     * this test matched.
     */
    const from = table2.indexOf('onConvertToCommission={')
    const callback = table2.slice(from, table2.indexOf('onClose=', from))
    expect(callback).toContain('setCommissionTarget({')
    expect(callback).toContain('setEditTarget(null)')
  })

  it('is offered on a sale row but not on a commission row', () => {
    // A commission row returns its own two verbs before reaching the sale
    // menu at all, which is stronger than filtering an item out of it.
    expect(table).toMatch(/if \(sale\.kind === 'COMMISSION'\) \{/)
    expect(table).toMatch(/label: 'Record as a commission…'/)
  })

  it('never offers a sale verb on a commission', () => {
    // "Correct this sale" opened on a commission showing Stock 0 and a
    // cost of nothing: a form editing a record that does not exist,
    // addressed by an id belonging to another table.
    /*
     * Anchored on the menu itself, not on the kind check.
     *
     * The row's void handler now asks the same question — a commission
     * voids on its own ledger — so slicing from the first `sale.kind ===
     * 'COMMISSION'` started the slice in the component body and swept in
     * the comments that explain why the sale verbs were taken off.
     */
    const branch = table.slice(table.indexOf('const commissionItems: MenuItem[]'))
    const ownVerbs = branch.slice(0, branch.indexOf('const items: MenuItem[]'))
    expect(ownVerbs).not.toMatch(/Correct this sale/)
    expect(ownVerbs).not.toMatch(/Void the sale/)
    expect(ownVerbs).toMatch(/Link one of our watches…/)
    expect(ownVerbs).toMatch(/Void this commission…/)
  })
})

describe('voiding is about the sale, not the watch', () => {
  const service = read('src/server/services/watch-service.ts')

  it('does not refuse because the watch reads something other than sold', () => {
    // Eight of ten live sales on the development book sit against a watch
    // reading "In stock", and every one of them was unvoidable. However
    // the drift arose, the invoice is still there to cancel.
    const fn = service.slice(service.indexOf('export async function voidSale'))
    expect(fn.slice(0, 1800)).not.toMatch(/This watch is not marked as sold/)
  })

  it('still refuses when there is no live sale to void', () => {
    expect(service).toMatch(/No live sale was found against this watch/)
  })

  it('returns only a sold watch to stock', () => {
    // One on hold or with a deposit taken is somewhere deliberate; forcing
    // it back would undo that as a side effect of an unrelated correction.
    expect(service).toMatch(/const returning = watch\.status === 'SOLD'/)
    expect(service).toMatch(/left as \$\{watch\.status\}/)
  })
})

describe('a linked commission shows its watch', () => {
  const service = read('src/server/services/brokerage-service.ts')
  const ledger = read('src/server/services/sales-ledger.ts')
  const table = read('src/components/sales/SalesTable.tsx')

  it('reads the watch back out of the database', () => {
    // The link was recorded and then thrown away on the way to the screen:
    // the query never selected it.
    expect(service).toMatch(/watchId: brokerages\.watchId/)
    expect(service).toMatch(/leftJoin\(watches, eq\(watches\.id, brokerages\.watchId\)\)/)
  })

  it('carries it onto the ledger row instead of hardcoding blanks', () => {
    expect(ledger).toMatch(/stockNo: row\.stockNo \?\? 0/)
    expect(ledger).toMatch(/watchId: row\.watchId \?\? ''/)
    expect(ledger).toMatch(/model: row\.model \?\? row\.description/)
  })

  it('opens the watch when there is one, and does not when there is not', () => {
    // A fee on somebody else's watch has no record to open, so it must not
    // render a link to nowhere.
    expect(table).toMatch(/stockless\(sale\) && !sale\.watchId \? '—' : sale\.stockNo/)
    expect(table).toMatch(/\{sale\.watchId \? \(/)
  })
})

/**
 * A fee that was really a sale.
 *
 * Alex: "this deal was recorded as a commission, but it actually turns out
 * that it was a purchase and sale invoice. So I'm unable to void the sale
 * because it doesn't have a watch assigned against it. And I'm also unable to
 * rectify it and update it and make it a purchase of a watch."
 *
 * Two separate faults in one sentence: a void that went to the wrong ledger,
 * and a conversion that only ran one way.
 */
describe('a commission that should have been a sale', () => {
  const table = read('src/components/sales/SalesTable.tsx')
  const service = read('src/server/services/brokerage-service.ts')
  const actions = read('src/app/actions/watches.ts')
  const modal = read('src/components/sales/CommissionToSaleModal.tsx')

  it('voids on its own ledger rather than through a watch', () => {
    /*
     * The bug Alex hit. Every row shared one void handler, and it took
     * `sale.watchId` because voiding a sale walks from the watch to its one
     * live sale. A commission has no such sale to walk to — the watch, where
     * there is one at all, went out on a fee — so the dialog opened on
     * nothing. `VoidCommissionModal` was built, mounted, and unreachable.
     */
    const handler = table.slice(table.indexOf('onVoid={() => {'), table.indexOf('onVoid={() => {') + 600)
    expect(handler).toContain("if (sale.kind === 'COMMISSION')")
    expect(handler).toContain('setVoidCommissionTarget({')
    // And it takes the fee's own id, not the watch's.
    expect(handler).toMatch(/setVoidCommissionTarget\(\{\s*id: sale\.id/)
  })

  it('offers the conversion both ways round', () => {
    // "Record as a commission" existed on a sale row from the start. Its
    // opposite number did not, so a fee booked by mistake could only be
    // voided and retyped as a whole sale.
    expect(table).toContain("label: 'Record as a sale of our watch…'")
    expect(service).toContain('export async function convertBrokerageToSale')
    expect(service).toContain('export async function convertSaleToBrokerage')
  })

  it('keeps the fee on the record rather than deleting it', () => {
    // An invoice that was issued is a fact, and the reports already skip
    // voided rows — the same reasoning the other direction follows.
    const fn = service.slice(service.indexOf('export async function convertBrokerageToSale'))
    expect(fn).toContain("voidReason: 'Recorded as a sale instead'")
    expect(fn).not.toContain('delete(brokerages)')
  })

  it('works out profit from the cost rather than claiming the invoice', () => {
    /*
     * The whole point of the conversion. A fee is all profit because nothing
     * was bought; a sale is a price less what we paid. Converting one into
     * the other without a cost would leave the row claiming the entire
     * invoice as margin, which is the error being corrected, more loudly.
     */
    const fn = service.slice(service.indexOf('export async function convertBrokerageToSale'))
    expect(fn).toContain('let costBase = watch.purchasePriceGbp')
    expect(fn).toMatch(/saleMoney\(\s*Math\.round\(input\.saleAmount \* 100\),[\s\S]*costBase,/)
  })

  it('lets only the owner restate what the watch cost', () => {
    // The same line the sale correction dialog draws: `sale:delete` is a
    // manager's, and what the business paid is not theirs to change by way
    // of the invoice screen.
    const fn = service.slice(service.indexOf('export async function convertBrokerageToSale'))
    expect(fn).toContain("if (!can(actor.role, 'watch:amend'))")
    expect(modal).toContain('canAmendCost && (')
  })

  it('refuses to move a fee onto a different watch', () => {
    // That is not a correction, it is a different deal — and the answer to
    // a different deal is to void this one and record it properly.
    const fn = service.slice(service.indexOf('export async function convertBrokerageToSale'))
    expect(fn).toContain('if (fee.watchId && fee.watchId !== input.watchId)')
  })

  it('keeps one live sale per watch', () => {
    /*
     * `assertBrokerable` asks the same question the other way round and
     * cannot be reused here: the fee being converted is itself a live
     * commission against this watch, so that guard would refuse every
     * conversion on the strength of the row being converted.
     */
    const fn = service.slice(service.indexOf('export async function convertBrokerageToSale'))
    expect(fn).toContain('That watch already has a sale recorded against it.')
    expect(fn).not.toContain('await assertBrokerable(')
  })

  it('carries the Xero reconciliation across', () => {
    // Converting a fee is not news about Xero. Starting the sale blank would
    // put a row that reconciled last month back on the "not in Xero" pile.
    const fn = service.slice(service.indexOf('export async function convertBrokerageToSale'))
    expect(fn).toContain('xeroSeenImportId: fee.xeroSeenImportId')
  })

  it('is behind the same door as voiding, because that is half of it', () => {
    const fn = actions.slice(actions.indexOf('export async function commissionToSaleAction'))
    expect(fn.slice(0, 500)).toContain("requireCapability('sale:delete')")
  })
})
