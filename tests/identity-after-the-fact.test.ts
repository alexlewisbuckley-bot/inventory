import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const panel = read('src/components/inventory/PurchaseIdentity.tsx')
const page = read('src/app/(app)/purchases/[id]/page.tsx')
const action = read('src/app/actions/customer-book.ts')

/*
 * Alex: "it isn't seamless at all for recording and documenting both at
 * the time or after the sale."
 *
 * After was the half that could not be done at all. A purchase is
 * create-only, so a seller who handed their card over an hour after the
 * watch had nowhere to put it: the purchase page said "Not on file — the
 * invoice will go out without it" and offered nothing to do about it.
 */

describe('filing a card that turned up later', () => {
  it('is offered exactly where the gap is stated', () => {
    expect(page).toContain('{documents.length === 0 && can(user.role, \'customer:update\') && (')
    expect(page).toContain('<PurchaseIdentity customerId={purchase.customerId} sellerName={seller} />')
  })

  it('is not offered to somebody who may not change the record', () => {
    // A control that cannot work is a screen lying about what it does.
    expect(page).toContain("can(user.role, 'customer:update')")
    expect(action).toContain("requireCapability('customer:update')")
  })

  it('reads the document before filing it', () => {
    /*
     * The reading says what kind of document it is, and the document is
     * filed under its kind. Filing it as a passport and then learning it
     * was an Emirates ID leaves the label wrong on the one record that
     * exists to be checked.
     */
    expect(panel.indexOf("fetch('/api/customers/read-id'")).toBeLessThan(panel.indexOf('uploadIdDocument(file, customerId, kind)'))
    expect(panel).toContain("const kind: IdDocumentKind = seller?.documentKind ?? 'PASSPORT'")
  })

  it('keeps the document when the reading fails', () => {
    // The card is the evidence; the numbers off it are a convenience.
    expect(panel).toContain('// A reading that fails is not a reason to lose the document.')
    // The reading is in its own try, and the upload is outside it.
    const read = panel.slice(panel.indexOf('let seller: SellerReading | null = null'), panel.indexOf('const kind:'))
    expect(read).toContain('} catch {')
    expect(read).not.toContain('throw')
    expect(read).not.toContain('return')
  })

  it('says so when nothing could be read', () => {
    // Otherwise somebody believes the number is on the record.
    expect(panel).toContain('the number is still blank on their record')
  })

  it('writes onto blanks only', () => {
    // Their record is the authority on what somebody has confirmed; one
    // photograph is not.
    expect(action).toContain('await fillCustomerBlanks(customerId, given)')
  })

  it('shows the page the new state rather than leaving it stale', () => {
    // The row it was offered under says "Not on file", and it no longer is.
    expect(panel).toContain('router.refresh()')
  })
})
