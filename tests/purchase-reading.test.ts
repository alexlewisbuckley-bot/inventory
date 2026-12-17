import { describe, expect, it } from 'vitest'
import { coerceSeller, foundIn, kindsFor } from '@/lib/purchase-reading'

/*
 * Every number here is invented, with its check digit computed.
 *
 * This file tests what happens to what a vision model says it read. The
 * live call cannot run in this environment — there is no API key — so
 * this is where the guarantees have to be: `coerceSeller` is handed
 * exactly what the tool would return, and what it does with it is the
 * part that can be wrong in a way that reaches a record.
 */
const VALID = '784199012345007'

const said = (over: Record<string, unknown> = {}) => ({
  firstName: 'Jordan',
  lastName: 'Fairweather',
  idNumber: VALID,
  nationality: 'United Kingdom',
  expiresOn: '2029-04-10',
  documentKind: 'EMIRATES_ID',
  ...over,
})

describe('what the identity document gave up', () => {
  it('takes a clean reading', () => {
    const seller = coerceSeller(said())
    expect(seller.firstName).toBe('Jordan')
    expect(seller.lastName).toBe('Fairweather')
    expect(seller.nationality).toBe('United Kingdom')
    expect(seller.documentKind).toBe('EMIRATES_ID')
    expect(seller.idNumberSuspect).toBe(false)
  })

  it('groups the number as the card groups it', () => {
    // Presentation only. Grouping fifteen digits is reading them back the
    // way they are printed; it is not a change to what they say.
    expect(coerceSeller(said()).idNumber).toBe('784-1990-1234500-7')
  })

  it('never repairs a number, only flags it', () => {
    /*
     * The line this whole feature stands on. A reader that misreads one
     * digit must not have that quietly corrected into a different real
     * person's number — and must not be silently accepted either. It is
     * offered as read, marked, with the dealer holding the card.
     */
    const swapped = '784199013245007'
    const seller = coerceSeller(said({ idNumber: swapped }))
    expect(seller.idNumber).toBe('784-1990-1324500-7')
    expect(seller.idNumberSuspect).toBe(true)
  })

  it('treats a 784 number as an Emirates ID even when the kind came back wrong', () => {
    // The number is the part that matters, and fifteen digits beginning
    // 784 are not ambiguous. A reader that fumbles the kind but reads the
    // digits should still have them grouped and checked.
    const seller = coerceSeller(said({ documentKind: '' }))
    expect(seller.documentKind).toBe('EMIRATES_ID')
    expect(seller.idNumber).toBe('784-1990-1234500-7')
  })

  it('leaves a passport number exactly as printed', () => {
    /*
     * Emirates ID grouping applied to a passport would invent dashes that
     * are not on the document, and a passport number is not fifteen
     * digits in four groups.
     */
    const seller = coerceSeller(said({ documentKind: 'PASSPORT', idNumber: '123456789' }))
    expect(seller.idNumber).toBe('123456789')
    expect(seller.idNumberSuspect).toBe(false)
  })

  it('says nothing rather than something when the document was not there', () => {
    /*
     * A dealer photographing the watch before the customer has handed
     * their card over is a normal way to start, not a failure.
     */
    const seller = coerceSeller(said({
      firstName: '', lastName: '', idNumber: '', nationality: '',
      expiresOn: '', documentKind: '',
    }))
    expect(seller.firstName).toBeNull()
    expect(seller.idNumber).toBeNull()
    expect(seller.documentKind).toBeNull()
    expect(seller.idNumberSuspect).toBe(false)
  })

  it('survives nonsense without throwing', () => {
    expect(coerceSeller(null).lastName).toBeNull()
    expect(coerceSeller('a string').lastName).toBeNull()
    expect(coerceSeller({ idNumber: 42 }).idNumber).toBeNull()
  })
})

describe('the expiry date', () => {
  it('takes an unambiguous ISO date', () => {
    expect(coerceSeller(said({ expiresOn: '2029-04-10' })).expiresOn).toBe('2029-04-10')
  })

  it('refuses anything it would have to guess the order of', () => {
    /*
     * "10/04/2028" is the tenth of April in Dubai and the fourth of
     * October in New York. An expiry silently six months out is worse
     * than an empty box somebody fills in from the card in their hand.
     */
    expect(coerceSeller(said({ expiresOn: '10/04/2028' })).expiresOn).toBeNull()
    expect(coerceSeller(said({ expiresOn: '10 April 2028' })).expiresOn).toBeNull()
  })

  it('refuses a date that could not be an expiry', () => {
    /*
     * Found by a mutation test. The format check and the round-trip
     * between them reject every malformed string, and both happily
     * accepted "0000-01-01" — which is a reader mangling the digits, not
     * a date. An identity document expires within a human lifetime of
     * now.
     */
    expect(coerceSeller(said({ expiresOn: '0000-01-01' })).expiresOn).toBeNull()
    expect(coerceSeller(said({ expiresOn: '1803-04-10' })).expiresOn).toBeNull()
    const far = `${new Date().getUTCFullYear() + 80}-04-10`
    expect(coerceSeller(said({ expiresOn: far })).expiresOn).toBeNull()
    // And an ID that lapsed last year is a real thing to record.
    const lapsed = `${new Date().getUTCFullYear() - 1}-04-10`
    expect(coerceSeller(said({ expiresOn: lapsed })).expiresOn).toBe(lapsed)
  })

  it('refuses a date that does not exist', () => {
    // Date's own arithmetic rolls 31 February forward into March, which
    // would put a confident wrong expiry on the record.
    expect(coerceSeller(said({ expiresOn: '2026-02-31' })).expiresOn).toBeNull()
    expect(coerceSeller(said({ expiresOn: '2026-13-01' })).expiresOn).toBeNull()
  })
})

describe('filing the photographs', () => {
  it('keeps one kind per image, in the order they were sent', () => {
    // Paperwork as read; a photograph of the watch filed among the trade
    // shots rather than in the section the website leads with.
    expect(kindsFor(3, ['DOCUMENT', 'WATCH', 'CARD'])).toEqual(['DOCUMENT', 'TRADE', 'CARD'])
  })

  it('calls anything it was not told about a trade shot', () => {
    /*
     * This used to default to WATCH, under a comment arguing that WATCH
     * "is the one default that is never wrong in a damaging way" — and
     * then naming the exact damage: "an identity document filed as one
     * would put somebody's passport in the gallery that feeds the public
     * catalogue."
     *
     * That is what happened. The reasoning was right and the conclusion
     * did not follow from it: the safe default is the section nothing is
     * published from, not the one everything is published from. TRADE is
     * that section, and it is where a picture taken to be read belongs
     * anyway. See `filedKind`.
     */
    expect(kindsFor(3, ['DOCUMENT'])).toEqual(['DOCUMENT', 'TRADE', 'TRADE'])
    expect(kindsFor(2, undefined)).toEqual(['TRADE', 'TRADE'])
    expect(kindsFor(2, ['PASSPORT', 'CARD'])).toEqual(['TRADE', 'CARD'])
  })

  it('never returns more or fewer than the images it was given', () => {
    // The caller files by position without checking the length first.
    expect(kindsFor(2, ['WATCH', 'CARD', 'DOCUMENT'])).toHaveLength(2)
    expect(kindsFor(0, ['WATCH'])).toEqual([])
  })
})

describe('what to show somebody who just dropped three photographs', () => {
  const watch = { brand: 'Rolex', model: '126710BLRO', serial: 'ABC123', year: 2021 }

  it('lists only what was actually found', () => {
    // A list padded with "Dial: not found" is a list nobody reads to the
    // bottom of.
    const found = foundIn({ ...watch, serial: null, year: null }, coerceSeller(said()))
    expect(found.map((item) => item.field))
      .toEqual(['Seller', 'ID number', 'Nationality', 'ID expires', 'Brand', 'Reference'])
  })

  it('carries the warning to where somebody is still looking', () => {
    const found = foundIn(watch, coerceSeller(said({ idNumber: '784199013245007' })))
    expect(found.find((item) => item.field === 'ID number')?.suspect).toBe(true)
  })

  it('says nothing at all when nothing was read', () => {
    const empty = coerceSeller({})
    const found = foundIn({ brand: null, model: null, serial: null, year: null }, empty)
    expect(found).toEqual([])
  })

  it('puts the seller first, because that is what the ID is for', () => {
    const found = foundIn(watch, coerceSeller(said()))
    expect(found[0]?.field).toBe('Seller')
    expect(found[0]?.value).toBe('Jordan Fairweather')
  })
})
