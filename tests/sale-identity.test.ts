import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { coerceSeller } from '@/lib/purchase-reading'

const read = (path: string) => readFileSync(path, 'utf8')
const service = read('src/server/services/identity-ai.ts')
const route = read('src/app/api/customers/read-id/route.ts')
const modal = read('src/components/inventory/QuickSellModal.tsx')
const book = read('src/server/services/customer-book.ts')
const sale = read('src/server/services/watch-service.ts')
const purchase = read('src/server/services/purchase-intake-ai.ts')

/*
 * Alex: "Need to be able to add a customer ID against a sale that scans the
 * information and adds them to the customer book", and then, of the Mark as
 * sold dialog: "Mark as sold should also have this ID feature."
 *
 * The fields were already on that screen, and so was the upload that files
 * the document against the buyer. What was missing was the reading — so
 * somebody stood at the counter typing fifteen digits off a card they were
 * holding up to a camera.
 */

describe('reading a customer ID', () => {
  it('asks only about the document, with no watch beside it', () => {
    /*
     * A sale has no watch to read. Sending the stock intake's schema would
     * spend tokens on questions with no answers, and a reader given fields
     * it cannot fill is a reader looking for somewhere to put a number.
     */
    expect(service).toContain("name: 'record_identity'")
    expect(service).not.toContain('WATCH_TOOL')
    expect(service).not.toContain('coerceReading')
  })

  it('shares the purchase reader wording rather than copying it', () => {
    // Two copies would drift, and what they would drift about is whether
    // to guess an obscured digit.
    expect(service).toContain("await import('./purchase-intake-ai')")
    expect(service).toContain('ID_PROPERTIES')
    expect(service).toContain('ID_GUIDANCE')
    expect(purchase).toContain('export const ID_PROPERTIES')
    expect(purchase).toContain('export const ID_GUIDANCE')
  })

  it('still tells it not to guess a digit', () => {
    // The one rule that matters: a number nearly right cannot be matched to
    // anybody and looks as though it can.
    expect(purchase).toMatch(/leave the whole number empty/)
  })

  it('checks the budget before it encodes anything', () => {
    // A ceiling checked after the money is spent is a report.
    expect(service.indexOf('spendingAllowed()')).toBeLessThan(service.indexOf('toString(\'base64\')'))
  })

  it('never writes the number it read into a log', () => {
    /*
     * This is read precisely because it is the fact worth protecting, and
     * a number in a log is a number in every copy of that log.
     */
    const logged = service.slice(service.indexOf("logger.info('identity document read'"))
    expect(logged).toContain('gotIdNumber: Boolean(seller.idNumber)')
    expect(logged).not.toMatch(/idNumber: seller\.idNumber/)
  })

  it('is behind adding to the book, not merely reading it', () => {
    // Looking somebody up is not the same act as photographing their card.
    expect(route).toContain("requireCapability('customer:create')")
  })

  it('writes nothing of its own', () => {
    /*
     * A reader that wrote to the customer book would create a person from
     * a blurry photograph nobody had looked at.
     */
    expect(route).not.toContain('db.insert')
    expect(route).not.toContain('db.update')
  })
})

describe('what the sale screen does with the reading', () => {
  it('reads the document the moment it is staged', () => {
    expect(modal).toContain('onStage={readDocument}')
  })

  it('fills blanks and overwrites nothing', () => {
    /*
     * A number already typed is somebody reading the card in their hand,
     * which beats a photograph of it.
     */
    expect(modal).toContain("current.trim() !== '' || !next ? current : next")
  })

  it('leaves a picked customer their own name', () => {
    // Their record is the authority on what they are called; one document
    // is not.
    expect(modal).toContain('if (!customerId) {')
    expect(modal).toContain('setBuyerFirst((current) => fill(current, seller.firstName))')
  })

  it('passes on a number that fails its own check digit', () => {
    // Offered with a warning rather than quietly filled in as though read
    // cleanly — the dealer is holding the card and can see which is wrong.
    expect(modal).toContain('seller.idNumberSuspect')
    expect(modal).toContain('does not check out as an Emirates ID')
  })

  it('is never a gate', () => {
    // The fields are on screen and the card is in their hand.
    expect(modal).toContain("setReadNote(payload.configured === false")
    expect(modal).toContain('type it in.')
  })
})

describe('getting it onto the customer record', () => {
  it('files the identification against somebody already in the book', () => {
    /*
     * The gap this found. A new buyer's identification was written onto
     * their record; a buyer picked from the book had theirs typed into the
     * sale and dropped — so the one case where the book was incomplete was
     * the one case that could not be completed.
     */
    expect(sale).toContain('idNumber: input.buyerIdNumber,')
    expect(sale).toContain('idExpiresOn: input.buyerIdExpiresOn,')
    const learned = sale.slice(sale.indexOf('const learned = {'), sale.indexOf('if (input.customerId) {'))
    expect(learned).toContain('idKind: input.buyerIdKind')
    expect(learned).toContain('idIssuer: input.buyerIdIssuer')
  })

  it('still only fills blanks', () => {
    // An expiry somebody confirmed is not overwritten by a photograph.
    expect(book).toContain('idNumber?: string | null')
    expect(book).toContain("if (held !== null && held !== undefined && String(held).trim() !== '') continue")
  })

  it('logs which fields were filled, never what they said', () => {
    expect(book).toContain('fields: Object.keys(patch)')
  })
})

describe('the reading itself', () => {
  it('takes a well-formed Emirates ID and says it is sound', () => {
    const seller = coerceSeller({
      firstName: 'Jordan', lastName: 'Fairweather',
      idNumber: '784-1990-1234567-1', nationality: 'United Kingdom',
      expiresOn: '2031-06-18', documentKind: 'EMIRATES_ID',
    })
    expect(seller.lastName).toBe('Fairweather')
    expect(seller.documentKind).toBe('EMIRATES_ID')
    expect(seller.expiresOn).toBe('2031-06-18')
  })

  it('leaves an unreadable number empty rather than nearly right', () => {
    const seller = coerceSeller({
      firstName: 'Jordan', lastName: 'Fairweather', idNumber: '',
      nationality: '', expiresOn: '', documentKind: '',
    })
    expect(seller.idNumber).toBeNull()
    expect(seller.expiresOn).toBeNull()
  })
})
