import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { basePrice, listingTotal, unpricedCount, withMargin, type ListingLine } from '@/lib/listing'

const read = (path: string) => readFileSync(path, 'utf8')
const pdf = read('src/server/services/listing-pdf.ts')
const route = read('src/app/api/listings/pdf/route.ts')
const modal = read('src/components/inventory/ListingModal.tsx')
const bar = read('src/components/inventory/BulkActionBar.tsx')

/*
 * Alex: "multi select watches and generate a PDF format product listing
 * based on either trade or retail with margin modification where
 * applicable."
 */

const line = (over: Partial<ListingLine> = {}): ListingLine => ({
  stockNo: 1, description: 'Rolex 126710GRNR', serial: null, year: null,
  condition: null, boxPapers: null, priceMinor: 1_000_00, imageId: null, ...over,
})

describe('which price a listing starts from', () => {
  it('takes the trade price for a trade list and the asking price for a retail one', () => {
    const source = { tradeMinor: 900_00, estSaleMinor: 1_100_00 }
    expect(basePrice(source, 'TRADE')).toBe(900_00)
    expect(basePrice(source, 'RETAIL')).toBe(1_100_00)
  })

  it('never falls back to the other basis', () => {
    /*
     * The one mistake this feature must not make. A watch with no trade
     * price, quietly printed at its retail price, puts a retail figure
     * in front of a dealer.
     */
    expect(basePrice({ tradeMinor: null, estSaleMinor: 1_100_00 }, 'TRADE')).toBeNull()
    expect(basePrice({ tradeMinor: 900_00, estSaleMinor: null }, 'RETAIL')).toBeNull()
  })

  it('treats a zero price as no price', () => {
    // A watch listed at nothing is a watch nobody priced.
    expect(basePrice({ tradeMinor: 0, estSaleMinor: 0 }, 'TRADE')).toBeNull()
  })
})

describe('the margin', () => {
  it('puts a percentage on and rounds to a whole unit', () => {
    // Nobody quotes a watch at 12,265.37.
    expect(withMargin(11_150_00, 10)).toBe(12_265_00)
  })

  it('discounts on a negative', () => {
    // Putting a list together at ten under is as ordinary as ten over.
    expect(withMargin(10_000_00, -10)).toBe(9_000_00)
  })

  it('leaves the price alone at zero, and on nonsense', () => {
    expect(withMargin(10_000_00, 0)).toBe(10_000_00)
    expect(withMargin(10_000_00, Number.NaN)).toBe(10_000_00)
  })

  it('cannot drive a price below nothing', () => {
    expect(withMargin(10_000_00, -200)).toBe(0)
  })
})

describe('the total', () => {
  it('leaves out what is quoted on application', () => {
    /*
     * A total that silently counts three watches as zero is a total
     * somebody quotes back at you.
     */
    const lines = [line({ priceMinor: 1_000_00 }), line({ priceMinor: null })]
    expect(listingTotal(lines)).toBe(1_000_00)
    expect(unpricedCount(lines)).toBe(1)
  })
})

describe('the document', () => {
  it('prints which list it is, where the eye lands first', () => {
    /*
     * Two lists of the same watches differ only in their figures, and the
     * figures are the part somebody acts on. Set in the house sage at the
     * top right, in capitals, so it is read before the prices are.
     */
    expect(pdf).toContain('const basis = `${LISTING_BASIS_LABELS[document.basis].toUpperCase()} LIST`')
    expect(pdf).toContain('draw(pen, basis, { size: 9, font: pen.bold, colour: SAGE')
  })

  it('says on application rather than printing a zero', () => {
    expect(pdf).toContain("const priceText = line.priceMinor === null\n      ? 'On application'")
  })

  it('uses the supplied mark, and falls back to the name without it', () => {
    /*
     * The brand README's rule is that the mark is never retyped or
     * redrawn. A PNG of the supplied SVG is a format conversion and is
     * neither; typesetting the name is what the application already does
     * when artwork is missing.
     */
    expect(pdf).toContain("join(process.cwd(), 'public', 'brand', 'wordmark.png')")
    expect(pdf).toContain('} catch {\n    return null\n  }')
    expect(pdf).toContain("draw(pen, 'ONE STREET', { size: 24, font: pen.serif })")
  })

  it('names the list again on a page that is not the first', () => {
    // A second page of nothing but rows is a sheet of watches belonging
    // to nobody.
    expect(pdf).toContain('function runningHead(pen: Pen, document: ListingDocument)')
    expect(pdf).toContain("draw(pen, 'continued'")
  })

  it('numbers the pages once it knows how many there are', () => {
    expect(pdf).toContain('pages > 1\n      ? `${basisLabel} · page ${index + 1} of ${pages}`')
  })

  it('does not print a total of nothing', () => {
    // It would read "AED 0", which is the one number on the page somebody
    // might act on.
    expect(pdf).toContain('if (priced > 0) {')
    expect(pdf).toContain('further on application, not in this total')
  })

  it('keeps a photograph in proportion', () => {
    // A watch squashed into a square is a worse advertisement than none.
    expect(pdf).toContain('Math.min(THUMB / image.width, THUMB / image.height)')
  })

  it('does not lose the list over one picture it cannot decode', () => {
    expect(pdf).toContain('embedded.set(line.imageId, null)')
    expect(pdf).toContain('imagesSkipped += 1')
  })

  it('advances a whole row at a time', () => {
    /*
     * This read `pen.y + THUMB - 10` and advanced 26 points a row instead
     * of 80, so six watches printed on top of each other with only the
     * last stock number legible. Caught by rendering the PDF and looking
     * at it, which no test does.
     */
    expect(pdf).toContain('pen.y = top - ROW_HEIGHT')
    expect(pdf).not.toContain('const top = pen.y + THUMB')
  })
})

describe('the route', () => {
  it('is behind the permission that governs what a watch is asked for', () => {
    // The document is nothing but those figures, laid out to be sent
    // outside the building.
    expect(route).toContain("requireCapability('revenue:read')")
    expect(route).toContain('await recordAudit(')
  })

  it('prints the figure it was given rather than converting it again', () => {
    /*
     * The screen is where the margin was applied and where somebody
     * corrected a line by hand. Converting a typed number back into base
     * and forward again prints something they did not type.
     */
    expect(route).toContain('priceMinor: z.number().int().min(0).nullable()')
    expect(route).not.toMatch(/convert\(|toDisplay\(/)
  })

  it('keeps the order the list was put together in', () => {
    // `in` returns whatever the planner feels like; a list that reorders
    // itself between the screen and the document is not trusted.
    expect(route).toContain('for (const line of input.lines) {')
    expect(route).toContain('const byId = new Map(rows.map((row) => [row.id, row]))')
  })

  it('reads the photographs in one query, not one per watch', () => {
    expect(route).toContain('inArray(watchImages.watchId, ids)')
  })

  it('caps how long a list can be', () => {
    expect(route).toContain('const MAX_LINES = 60')
    expect(route).toContain('.max(MAX_LINES)')
  })

  it('is not left in a shared cache', () => {
    expect(route).toContain("'Cache-Control': 'private, no-store'")
  })
})

describe('the screen', () => {
  it('lets a typed figure win outright', () => {
    // Somebody who writes a number on a line means that number, not that
    // number plus ten per cent.
    const fn = modal.slice(modal.indexOf('const priceOf ='), modal.indexOf('const lines ='))
    expect(fn.indexOf('overrides[watch.id]')).toBeLessThan(fn.indexOf('withMargin('))
    expect(fn).toContain('return parseMoneyInput(typed)')
  })

  it('says how many have no price on the chosen basis', () => {
    expect(modal).toContain('with no {LISTING_BASIS_LABELS[basis].toLowerCase()} price')
  })

  it('is offered on picked rows only', () => {
    const at = bar.indexOf("capabilities['revenue:read']")
    expect(bar.slice(at - 20, at)).toContain('!allMatching')
  })
})
