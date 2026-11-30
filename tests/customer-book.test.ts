import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  companyKey, contradicts, emailKey, idKey, personKey, phoneKey, splitName,
} from '@/lib/customer-matching'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('deciding when two names are one customer', () => {
  it('reads a phone number as the number, not as it was typed', () => {
    /*
     * The same UAE mobile, written by three people who each had their own
     * idea about the country code. If these are three customers then the
     * book is a list of typing styles.
     */
    const same = ['+971 50 123 4567', '00971501234567', '0501234567']
    const keys = new Set(same.map(phoneKey))
    expect(keys.size).toBe(1)
  })

  it('keeps two different numbers apart, however they end', () => {
    /*
     * The other half of the rule, and the one that decides how many
     * digits are enough. Two unrelated Dubai mobiles share a four-digit
     * ending surprisingly often; matching on a short tail would hand one
     * customer another customer's history.
     */
    expect(phoneKey('+971 50 123 4567')).not.toBe(phoneKey('+971 55 999 4567'))
    expect(phoneKey('+971501234567')).not.toBe(phoneKey('+971501239999'))
  })

  it('refuses to match on a number too short to be one', () => {
    // An extension, a half-typed number, a "123" somebody put in to get
    // past a required field. Matching on these would join strangers.
    expect(phoneKey('123')).toBe('')
    expect(phoneKey('4567')).toBe('')
    expect(phoneKey('')).toBe('')
    expect(phoneKey(null)).toBe('')
  })

  it('takes the legal dress off a company name', () => {
    // "Boneta Inc" and "Boneta" are one account; nobody types the suffix
    // the same way twice and nobody means a different firm by it.
    expect(companyKey('Boneta Inc')).toBe(companyKey('Boneta'))
    expect(companyKey('Trend Sourcing L.L.C.')).toBe(companyKey('trend sourcing'))
    expect(companyKey('Al Futtaim Trading')).toBe(companyKey('Al-Futtaim'))
  })

  it('does not take a place off a company name', () => {
    /*
     * The case that decides how careful this is allowed to be. "Acme
     * Dubai" and "Acme London" may well be two businesses, and nothing
     * here can tell. Guessing would merge two sets of books.
     */
    expect(companyKey('Acme Dubai')).not.toBe(companyKey('Acme London'))
    expect(companyKey('Trendsourcing Dubai')).not.toBe(companyKey('Trend Sourcing'))
  })

  it('keeps a name that is only a legal word', () => {
    // "Trading" on its own is the whole name, not a suffix to strip, and
    // stripping it would leave an empty key that matches everything.
    expect(companyKey('Trading')).toBe('trading')
    expect(companyKey('LLC')).toBe('llc')
  })

  it('files a single typed name the way a dealer would', () => {
    expect(splitName('Boneta')).toEqual({ firstName: '', lastName: 'Boneta' })
    expect(splitName('Adam Barnes')).toEqual({ firstName: 'Adam', lastName: 'Barnes' })
    // The surname is the last word, so this files under Rashid.
    expect(splitName('Mohammed bin Rashid'))
      .toEqual({ firstName: 'Mohammed bin', lastName: 'Rashid' })
    expect(splitName('  Ben   Reed  ')).toEqual({ firstName: 'Ben', lastName: 'Reed' })
    expect(splitName(null)).toEqual({ firstName: '', lastName: '' })
  })

  it('reads the same person through spelling and case', () => {
    expect(personKey('Adam', 'Barnes')).toBe(personKey('adam', ' BARNES '))
    expect(emailKey(' Alex@Example.com ')).toBe('alex@example.com')
    expect(idKey('784-1990-1234567-1')).toBe('784199012345671')
  })

  it('lets a held identity say two people are not one', () => {
    /*
     * The whole protection on name matching. A book of Dubai customers has
     * more than one David, and a name is not evidence.
     */
    expect(contradicts({ email: 'a@x.com' }, { email: 'b@x.com' })).toBe(true)
    expect(contradicts({ phone: '+971501234567' }, { phone: '+971509999999' })).toBe(true)
    expect(contradicts({ idNumber: '784-1990-1111111-1' }, { idNumber: '784199022222221' }))
      .toBe(true)
  })

  it('treats a blank as unknown, not as different', () => {
    /*
     * Most of the book has no email. If "no email" counted as a
     * contradiction then nothing would ever match and this would be an
     * elaborate way of creating duplicates.
     */
    expect(contradicts({ email: 'a@x.com' }, {})).toBe(false)
    expect(contradicts({}, { phone: '+971501234567' })).toBe(false)
    expect(contradicts({}, {})).toBe(false)
    // The same number punctuated differently is agreement, not conflict.
    expect(contradicts({ phone: '0501234567' }, { phone: '+971 50 123 4567' })).toBe(false)
  })
})

describe('the one door into the customer book', () => {
  const book = read('src/server/services/customer-book.ts')

  it('tries the keys in the order of what they are worth', () => {
    const finder = book.slice(book.indexOf('export async function findInBook'))
    const at = (needle: string) => finder.indexOf(needle)
    expect(at('idKey(details.idNumber)')).toBeLessThan(at('emailKey(details.email)'))
    expect(at('emailKey(details.email)')).toBeLessThan(at('phoneKey(details.phone)'))
    expect(at('phoneKey(details.phone)')).toBeLessThan(at('companyKey(details.company)'))
    // The weakest key is asked last, and only then.
    expect(at('companyKey(details.company)')).toBeLessThan(at('personKey(firstName, lastName)'))
  })

  it('will not link on a name that matches more than one account', () => {
    /*
     * Where the doubt breaks, and why. Filing somebody twice is untidy and
     * can be put right. Merging two people's purchase histories cannot be
     * undone, because nothing in the data says where to cut.
     */
    const finder = book.slice(book.indexOf('export async function findInBook'))
    expect(finder).toContain('if (candidates.length === 1) return candidates[0].id')
    expect(finder).toContain('!contradicts(details, row)')
  })

  it('never demotes a trade account back to retail', () => {
    /*
     * Trade only moves one way. Somebody who has once bought on trade
     * terms is a trade customer, and a later watch for themselves is not
     * a reason to take their terms away.
     */
    const trade = book.slice(
      book.indexOf('export async function markTrade'),
      book.indexOf('export async function linkCustomer'),
    )
    expect(trade).toContain("existing.customerType === 'TRADE'")
    expect(trade).toContain("customerType: 'TRADE'")
    expect(trade).not.toContain("'RETAIL'")
  })

  it('leaves the cash walk-in unfiled rather than inventing somebody', () => {
    // An account called "Unnamed buyer" is a person in the book who does
    // not exist and can never be contacted.
    const link = book.slice(book.indexOf('export async function linkCustomer'))
    expect(link).toMatch(/if \(!firstName && !lastName && !company && !emailKey\(details\.email\)\) return null/)
  })

  it('files a company with nobody named on it under its own name', () => {
    // This returned null before, which is why every trade buyer in the
    // ledger was text with no account behind it.
    const link = book.slice(book.indexOf('export async function linkCustomer'))
    expect(link).toContain('lastName: lastName || company')
  })
})

describe('every screen that names somebody files them', () => {
  it('links the buyer on a sale, from whichever box was filled', () => {
    const service = read('src/server/services/watch-service.ts')
    const resolver = service.slice(
      service.indexOf('async function resolveBuyer'),
      service.indexOf('Which statuses a watch can move to from where it is now'),
    )
    // The single "customer" box is what the quick-sell screen offers, and
    // ignoring it is why most sales linked to nobody.
    expect(resolver).toContain('splitName(input.customerName)')
    expect(resolver).toContain('await findInBook(details)')
    // A trade sale makes a trade account, whichever way it was marked.
    expect(resolver).toMatch(/input\.channel === 'TRADE' \|\| input\.buyerType === 'TRADE'/)
    expect(resolver).toContain('await markTrade(found, actor)')
  })

  it('links the buyer on a brokered deal, which used to not look at all', () => {
    const service = read('src/server/services/brokerage-service.ts')
    expect(service).toContain('linkCustomer({ fullName: input.soldTo, trade: true }, actor)')
  })

  it('files a company we bought from as a company, and as trade', () => {
    const service = read('src/server/services/purchase-service.ts')
    // It wrote the company away entirely and filed every business as a
    // private individual.
    expect(service).toMatch(/company: input\.sellerKind === 'COMPANY'/)
    expect(service).toMatch(/customerType: input\.sellerKind === 'COMPANY' \? 'TRADE' : 'RETAIL'/)
  })
})
