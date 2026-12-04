import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { watchCreateSchema } from '@/lib/validation'
import { ENTITY_TYPES } from '@/lib/enums'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

/** The fields every valid intake needs, so a case can say only what it tests. */
const intake = (over: Record<string, unknown> = {}) => ({
  productType: 'WATCH',
  brandId: 'brd_1',
  model: '116503',
  purchaseDate: '2026-11-01',
  purchaseAmount: 1000,
  locationId: 'loc_1',
  ...over,
})

describe('where a watch was bought', () => {
  it('still wants a supplier when it came from the trade', () => {
    const result = watchCreateSchema.safeParse(intake({ sourceKind: 'TRADE' }))
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.includes('supplierId'))).toBe(true)
    }
  })

  it('wants a person when it came from one, and not a supplier', () => {
    /*
     * The case the form could not express. A watch bought over the
     * counter has no supplier, and demanding one is what made somebody
     * invent a business for a member of the public.
     */
    const named = watchCreateSchema.safeParse(intake({ sourceKind: 'RETAIL', sellerFirstName: 'Daniel', sellerLastName: 'Buckley' }))
    expect(named.success).toBe(true)

    const picked = watchCreateSchema.safeParse(intake({ sourceKind: 'RETAIL', sellerCustomerId: 'cus_1' }))
    expect(picked.success).toBe(true)

    const neither = watchCreateSchema.safeParse(intake({ sourceKind: 'RETAIL' }))
    expect(neither.success).toBe(false)
    if (!neither.success) {
      expect(neither.error.issues.some((i) => i.path.includes('sellerLastName'))).toBe(true)
    }
  })

  it('assumes the trade when nobody says', () => {
    /*
     * Every caller that predates the choice — the importer, the photo
     * intake, the seed, the scripts — sends no `sourceKind` and must keep
     * behaving exactly as it did.
     */
    const parsed = watchCreateSchema.safeParse(intake({ supplierId: 'sup_1' }))
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.sourceKind).toBe('TRADE')
  })
})

describe('what the form actually submits', () => {
  /*
   * FormData gives strings, every one of them, and the action parses it
   * with `Object.fromEntries`. A schema that only ever sees the numbers a
   * test passed it can accept input the browser can never produce.
   */
  const asForm = (over: Record<string, string> = {}) => ({
    productType: 'WATCH', brandId: 'brd_1', model: '116503', serial: '',
    purchaseDate: '2026-11-30', purchaseAmount: '5000', purchaseCurrency: 'AED',
    estSaleAmount: '', estSaleCurrency: 'AED', tradeAmount: '', tradeCurrency: 'AED',
    locationId: 'loc_1', ownerId: '', notes: '', modelName: '', year: '',
    condition: 'UNKNOWN', boxPapers: 'FULL_SET',
    ...over,
  })

  it('accepts the trade form, exactly as the browser sends it', () => {
    // sourceKind and supplierId, and no seller fields at all.
    const parsed = watchCreateSchema.safeParse(
      asForm({ sourceKind: 'TRADE', supplierId: 'sup_1' }),
    )
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.supplierId).toBe('sup_1')
  })

  it('accepts the retail form, which carries no supplier field at all', () => {
    /*
     * The field is not merely blank — it is absent, because the form
     * stops rendering it. A schema that required a string here would
     * reject every counter purchase.
     */
    const parsed = watchCreateSchema.safeParse(
      asForm({ sourceKind: 'RETAIL', sellerCustomerId: '', sellerFirstName: 'Daniel', sellerLastName: 'Buckley' }),
    )
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.sourceKind).toBe('RETAIL')
      expect(parsed.data.sellerLastName).toBe('Buckley')
    }
  })

  it('still catches a trade form with the supplier box left empty', () => {
    // An untouched ComboSelect submits an empty string, not nothing.
    const parsed = watchCreateSchema.safeParse(asForm({ sourceKind: 'TRADE', supplierId: '' }))
    expect(parsed.success).toBe(false)
  })

  it('still catches a retail form with nobody named', () => {
    const parsed = watchCreateSchema.safeParse(
      asForm({ sourceKind: 'RETAIL', sellerCustomerId: '', sellerFirstName: '', sellerLastName: '' }),
    )
    expect(parsed.success).toBe(false)
  })
})

describe('the supplier row behind a private seller', () => {
  const service = read('src/server/services/trade-source.ts')

  it('marks it as what it is, using the type that already existed', () => {
    /*
     * PRIVATE_SELLER has been in the enum since the beginning and nothing
     * had ever set it — every supplier in the book read UNKNOWN. That is
     * why a customer and a dealer were indistinguishable in the list.
     */
    expect(ENTITY_TYPES).toContain('PRIVATE_SELLER')
    expect(service).toContain("entityType: 'PRIVATE_SELLER'")
  })

  it('keeps one per customer rather than one per spelling', () => {
    /*
     * Matching on the name, which is what the purchase screen did, makes
     * a second row the first time somebody's name is typed differently —
     * and then the book has two suppliers for one person again.
     */
    expect(service).toContain('if (customer.supplierId) {')
    expect(service).toContain('supplierId: id')
  })

  it('files the person through the one customer book', () => {
    // Not a second way of making a person, which is how duplicates start.
    expect(service).toContain('await linkCustomer({')
    expect(service).toContain('trade: false')
  })
})

describe('keeping the two lists apart', () => {
  it('leaves private sellers out of the supplier dropdown', () => {
    // Offering them is what filled the list with customers in the first
    // place: the only way to record a counter purchase was to invent one.
    const service = read('src/server/services/trade-source.ts')
    expect(service).toContain("ne(suppliers.entityType, 'PRIVATE_SELLER')")
  })

  it('serves both forms from the one pair of lists', () => {
    /*
     * The regression this exists to stop, because it already happened.
     *
     * The queries lived in the intake page and nowhere else. The edit
     * page renders the same form, so it showed the same "bought from"
     * choice over an empty customer list and a supplier list that still
     * included private sellers — the choice worked on one screen and was
     * decoration on the other. Alex found it before any test did.
     */
    for (const page of [
      'src/app/(app)/inventory/new/page.tsx',
      'src/app/(app)/inventory/[id]/edit/page.tsx',
    ]) {
      const source = read(page)
      expect(source).toContain('tradeSuppliers()')
      expect(source).toContain('pickableCustomers()')
      expect(source).toContain('customers={customerRows}')
    }
  })

  it('lets a watch be corrected into having come from a person', () => {
    /*
     * The edit form offered the choice and the update ignored it: it
     * wrote whatever was in the supplier box, which on the retail path is
     * empty. Stock entered wrongly could not be put right.
     *
     * Guarded both ways — the retail path must resolve, and every other
     * caller (inline cells, bulk edits, the importer) sends no
     * `sourceKind` and must not have its supplier touched.
     */
    const service = read('src/server/services/watch-service.ts')
    const update = service.slice(service.indexOf('export async function updateWatch'))
    expect(update).toContain("input.sourceKind === 'RETAIL'")
    expect(update).toContain('if (source) patch.supplierId = source.supplierId')
    expect(update).toContain('else if (input.supplierId) patch.supplierId = input.supplierId')
  })

  it('sends a purchase from an individual down the same road', () => {
    /*
     * Both screens buy from people, and before this they disagreed about
     * what that meant: the purchase screen made a plain supplier by name.
     */
    const purchases = read('src/server/services/purchase-service.ts')
    expect(purchases).toContain('await privateSellerFor(customerId, actor)')
    /*
     * A company still goes down the supplier road — now by id where one
     * was chosen, and by name only for a dealer somebody has just typed.
     * Asserted as the branch rather than as one spelling of it, because
     * the previous version of this pinned the exact two lines and went
     * red when the picker was added without the rule changing at all.
     */
    const seller = purchases.slice(
      purchases.indexOf('const chosen = input.sellerKind'),
      purchases.indexOf(': { id: await privateSellerFor'),
    )
    expect(seller).toContain('chosen ?? await createOrFindSupplier(sellerName, actor)')
    expect(seller).toContain('await supplierById(input.supplierId.trim())')
  })

  it('finds the misfiled ones on evidence, not on the shape of a name', () => {
    /*
     * A supplier is only proposed as a private individual when there is a
     * customer of the same name already in the book. Guessing from the
     * name alone would reclassify real sole traders.
     */
    const service = read('src/server/services/trade-source.ts')
    const finder = service.slice(service.indexOf('export async function misfiledSuppliers'))
    expect(finder).toContain('join customers c')
    expect(finder).toContain("s.entity_type = 'UNKNOWN'")
    expect(finder).toContain('c.supplier_id is null')
  })

  it('reclassifies without moving any stock', () => {
    // The supplier row stays exactly where it is, because watches point
    // at it. Only what the book says about it changes.
    const service = read('src/server/services/trade-source.ts')
    const marker = service.slice(
      service.indexOf('export async function markPrivateSellers'),
      service.indexOf('The two lists the intake and edit forms offer'),
    )
    expect(marker).not.toContain('delete')
    expect(marker).not.toContain('watches')
    expect(marker).toContain("entityType: 'PRIVATE_SELLER'")
  })
})
