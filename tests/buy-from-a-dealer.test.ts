import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { refusalFor } from '@/server/services/purchase-service'

const read = (path: string) => readFileSync(path, 'utf8')
const service = read('src/server/services/purchase-service.ts')
const form = read('src/components/inventory/PurchaseForm.tsx')
const page = read('src/app/(app)/purchases/new/page.tsx')
const action = read('src/app/actions/purchases.ts')

/*
 * Alex: "we have two ways we can purchase a watch — 1) from a dealer,
 * supplier or other watch trader, or a retail customer that should be
 * logged against their ID — the functionality does not work well and it
 * isn't seamless at all."
 *
 * The dealer half of that. A company purchase carried a typed company
 * name and nothing else, and the name was matched against the supplier
 * book on the way in — so "Chrono Hub" and "Chrono hub" were two dealers,
 * their stock and their balances split between them, with nothing on the
 * screen to say so. The private-seller side fixed exactly this mistake a
 * while ago; it was left standing on the side that does the volume.
 */

/** A company purchase, with only the fields these rules read. */
const dealerPurchase = (over: Record<string, unknown> = {}) => ({
  invoiceDate: new Date('2026-12-01'),
  firstName: '', lastName: '', addressLine1: '',
  sellerKind: 'COMPANY' as const,
  selfBilled: false,
  supplierInvoiceNo: 'CH-2026-114',
  // Cash, so these cases are about the seller and not about the bank block.
  paymentMethod: 'CASH' as const,
  vatScheme: 'MARGIN' as const,
  currency: 'AED' as const,
  watches: [{ brand: 'Rolex', model: '126710GRNR', amount: 50_000 }],
  ...over,
}) as Parameters<typeof refusalFor>[0]

describe('buying from a dealer', () => {
  it('is satisfied by a dealer chosen from the book', () => {
    expect(refusalFor(dealerPurchase({ supplierId: 'sup_chronohub' }))).toBeNull()
  })

  it('is still satisfied by a dealer typed in', () => {
    // A dealer new to the book is a normal way to start.
    expect(refusalFor(dealerPurchase({ companyName: 'Chrono Hub' }))).toBeNull()
  })

  it('refuses a company purchase made out to nobody', () => {
    const refusal = refusalFor(dealerPurchase())
    expect(refusal?.fields.companyName).toBeTruthy()
  })

  it('does not take a blank id as a choice', () => {
    // An empty string is what the picker reports for a typed name, and it
    // must not read as "a dealer was chosen".
    const refusal = refusalFor(dealerPurchase({ supplierId: '   ' }))
    expect(refusal?.fields.companyName).toBeTruthy()
  })
})

describe('which dealer the purchase lands on', () => {
  it('uses the chosen one rather than matching a name', () => {
    /*
     * The whole bug. Given an id, nothing here gets to decide it meant
     * somebody else.
     */
    expect(service).toContain('await supplierById(input.supplierId.trim())')
    const seller = service.slice(
      service.indexOf('const chosen = input.sellerKind'),
      service.indexOf(': { id: await privateSellerFor'),
    )
    expect(seller).toContain('chosen ?? await createOrFindSupplier(sellerName, actor)')
  })

  it('says so rather than inventing one when the dealer has been retired', () => {
    // A purchase filed against a supplier somebody deleted is a purchase
    // nobody will find again.
    expect(service).toContain('That dealer is no longer on the supplier book.')
    expect(service).toContain('isNull(suppliers.deletedAt)')
  })

  it('leaves a private seller on their own road', () => {
    // Their supplier row exists so the accounts balance; they are not a
    // dealer and must not appear in the list of dealers.
    expect(service).toContain('await privateSellerFor(customerId, actor)')
    expect(page).toContain('await tradeSuppliers()')
  })
})

describe('the screen that records it', () => {
  it('offers the suppliers the shop already buys from', () => {
    expect(form).toContain('options={suppliers.map((s) => ({ value: s.id, label: s.name }))}')
    expect(form).toContain('name="supplierId"')
  })

  it('still lets a new dealer be typed', () => {
    // Named here, opened on the server, through the same door as every
    // other supplier.
    expect(form).toContain("setSupplierId('')")
    expect(form).toContain('setSupplierName(label)')
  })

  it('carries both the id and the name to the server', () => {
    expect(form).toContain('<input type="hidden" name="companyName" value={supplierName} />')
    expect(action).toContain("supplierId: text(form, 'supplierId') || null,")
  })
})

/*
 * Found by recording the same dealer twice on purpose, which is the only
 * way this shows up: the picker and the typed box disagreed about who
 * "Dad Dad Watches" was.
 *
 *   chosen from the book        -> sup_0mx4o9i1vcf8wpfeq8jzr | Dad Dad Watches
 *   typed as DAD DAD WATCHES    -> sup_0mx9hp4phe5ukthwbbrpa | dad dad watches
 *
 * Two dealers, that dealer's stock and balances split between them, and
 * nothing on any screen to say so.
 */
describe('one dealer, however their name is typed', () => {
  const reference = read('src/server/services/reference-service.ts')

  it('matches without regard to case or stray space', () => {
    expect(reference).toContain('lower(trim(${suppliers.name})) = lower(trim(${wanted}))')
  })

  it('does not rewrite a trading name somebody already set', () => {
    /*
     * Only the comparison is relaxed. The name is stored as first given,
     * so nobody's trading name is recapitalised by the next person to
     * type it in a hurry.
     */
    const fn = reference.slice(reference.indexOf('export async function createOrFindSupplier'))
    expect(fn).toContain('if (existing[0]) return { ...existing[0], created: false }')
    expect(fn).not.toContain('set({ name')
  })

  it('leaves the brand book alone', () => {
    // Brands match on a slug, which already does this job.
    expect(reference).toContain('.where(eq(brands.slug, slug))')
  })
})
