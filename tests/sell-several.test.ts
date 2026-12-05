import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const service = read('src/server/services/watch-service.ts')
const action = read('src/app/actions/watches.ts')
const modal = read('src/components/inventory/BulkSellModal.tsx')
const bar = read('src/components/inventory/BulkActionBar.tsx')
const list = read('src/components/inventory/InventoryList.tsx')

/*
 * Alex, with two rows ticked: "still can't sell 2 watches in 1 go."
 *
 * The bar could move them, export them and delete them. The one verb a
 * shop uses every day was not on it, and the ledger's one-row-per-watch
 * shape meant booking a pair to one buyer twice — inventing a second
 * invoice number or reusing the first by hand, and leaving that buyer's
 * record showing two unrelated purchases on the same afternoon.
 */

describe('selling several watches as one sale', () => {
  it('is one transaction, so half a sale cannot happen', () => {
    /*
     * `withTransaction` joins an outer transaction rather than opening a
     * nested one, so every watch is written inside this one. Half a sale
     * is worse than a refusal: the watch is gone from stock, the invoice
     * is short, and nothing says which.
     */
    const batch = service.slice(service.indexOf('export async function recordSaleBatch'))
    expect(batch).toContain('return withTransaction(async () => {')
    expect(batch.indexOf('withTransaction')).toBeLessThan(batch.indexOf('await recordSale('))
  })

  it('resolves the buyer once and gives the rest that id', () => {
    /*
     * Letting each line find its own would work — the first one's record
     * is visible inside the transaction — but it rests on the matcher
     * agreeing with itself twice, and the failure is two customer records
     * for one person on one invoice.
     */
    expect(service).toContain('customerId: customerId ?? input.customerId')
    expect(service).toContain('customerId ??= sale.customerId')
  })

  it('refuses an empty batch rather than booking nothing quietly', () => {
    expect(service).toContain("throw new ValidationError('Choose at least one watch to sell.')")
  })

  it('keeps a price per watch rather than splitting a total', () => {
    // A margin belongs to a piece. An evenly split total makes every
    // figure on the invoice fiction.
    expect(action).toContain('lines: Array<{ watchId: string; saleAmount: string }>')
    expect(modal).toContain('watches.map((watch) => ({ watchId: watch.id, saleAmount: amounts[watch.id] ?? \'\' }))')
  })

  it('names which watch is wrong when one line fails', () => {
    // "Check the details" on a four-watch invoice is a hunt.
    expect(action).toContain('Watch ${index + 1} of ${lines.length}')
  })

  it('takes every sold watch off the website', () => {
    expect(action).toContain('for (const input of inputs) await mirror(input.watchId)')
  })
})

describe('the verb on the selection bar', () => {
  it('is there, beside the ones that were', () => {
    expect(bar).toContain("{!allMatching && capabilities['sale:create'] && watches.length > 0 && (")
    expect(bar).toContain('onClick={() => setSellOpen(true)}')
  })

  it('is withheld when the selection is a filter rather than rows', () => {
    /*
     * The same reason Delete is withheld: the bar would say 312 and sell
     * the 25 on screen, and nobody would find out until the next report
     * disagreed.
     */
    const at = bar.indexOf("capabilities['sale:create']")
    // The guard reads `!allMatching && capabilities[...]`, so look just
    // before it rather than after.
    expect(bar.slice(at - 20, at)).toContain('!allMatching')
  })

  it('is given the rows themselves, not just their ids', () => {
    // Selling needs the stock number to point at, the reference to read
    // back and the asking price to start from.
    expect(list).toContain('estSaleGbp: watch.estSaleGbp ?? null,')
    expect(list).toContain('.filter((watch) => selection.isSelected(watch.id))')
  })
})

describe('the figures on the dialog', () => {
  it('totals in minor units and divides only to print', () => {
    /*
     * Found by looking at it: the sum shown raw read "AED 2,196,200" for
     * an invoice of 21,962 — the sort of figure somebody signs off
     * without looking twice.
     */
    expect(modal).toContain('const totalMinor = watches.reduce(')
    expect(modal).toContain('{(totalMinor / 100).toLocaleString(')
  })

  it('converts the asking price into the currency on screen', () => {
    // A GBP number in a box marked AED is how a watch is sold for a
    // quarter of its price.
    expect(modal).toContain('String(Math.round(convert(watch.estSaleGbp) / 100))')
  })

  it('refuses a watch with no price before the server has to', () => {
    // So the message can point at the row rather than at a position.
    expect(modal).toContain('has no price on it. Every watch on the invoice needs one.')
  })
})
