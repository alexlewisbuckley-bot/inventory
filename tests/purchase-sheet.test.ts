import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  WITHHELD, sheetHeader, sheetRow, spreadsheetIdFrom, type SheetPurchase,
} from '@/lib/purchase-sheet'

const purchase = (over: Partial<SheetPurchase> = {}): SheetPurchase => ({
  invoiceNo: '83',
  invoiceDate: new Date(Date.UTC(2026, 10, 30)),
  sellerName: 'Jordan Fairweather',
  sellerPhone: '+971500000000',
  sellerEmail: 'jordan@example.test',
  stockNo: 1406,
  brand: 'Rolex',
  reference: '126710BLRO',
  serial: 'TEST0001',
  amount: 21_000_000,
  currency: 'AED',
  amountBase: 21_000_000,
  paymentMethod: 'BANK_TRANSFER',
  vatScheme: 'MARGIN',
  recordedBy: 'Alex Buckley',
  ...over,
})

describe('what a purchase looks like in a spreadsheet', () => {
  it('writes the columns its headings promise', () => {
    /*
     * Generated from one list so they cannot drift. A spreadsheet whose
     * headings stopped matching its columns is worse than one with no
     * headings at all, because it is quietly read as though they match.
     */
    expect(sheetRow(purchase())).toHaveLength(sheetHeader().length)
  })

  it('puts figures in as numbers, not as "210,000 AED"', () => {
    /*
     * A spreadsheet is a thing people total. A formatted string with a
     * comma and a currency code in it is text, and a column of text sums
     * to zero — silently, with no error anywhere, which is the worst way
     * for a number to be wrong.
     */
    const row = sheetRow(purchase())
    const amount = row[sheetHeader().indexOf('Amount')]
    expect(amount).toBe('210000.00')
    expect(Number(amount)).toBe(210_000)
    expect(amount).not.toContain(',')
    expect(amount).not.toContain('AED')
  })

  it('dates it so a spreadsheet can sort it', () => {
    expect(sheetRow(purchase())[sheetHeader().indexOf('Date')]).toBe('2026-11-30')
  })

  it('leaves a blank where there is nothing, rather than "null"', () => {
    const row = sheetRow(purchase({ serial: null, sellerEmail: null, brand: null }))
    expect(row[sheetHeader().indexOf('Serial')]).toBe('')
    expect(row[sheetHeader().indexOf('Email')]).toBe('')
    expect(row.join('|')).not.toContain('null')
  })
})

describe('what the sheet is deliberately not given', () => {
  /*
   * Alex was asked what should go in the sheet and chose: everything
   * except the Emirates ID number and the home address.
   *
   * A sheet is one link away from everybody it has ever been shared
   * with; the system is behind a login and an audit trail. Those two
   * fields are the difference between a bookkeeping record and a copy of
   * somebody's identity, so the exclusion is a tested property rather
   * than a good intention in a service three hundred lines long.
   */
  it('has no column for an identity number or an address', () => {
    const headings = sheetHeader().join(' ').toLowerCase()
    expect(headings).not.toContain('emirates')
    expect(headings).not.toContain('id number')
    expect(headings).not.toContain('address')
    expect(WITHHELD).toContain('idNumber')
    expect(WITHHELD).toContain('addressLine1')
  })

  it('cannot carry one even if somebody hands it one', () => {
    /*
     * The guard that matters. `SheetPurchase` has no field for either, so
     * a caller passing one is a type error — and a caller forcing one
     * past the types still gets a row with no slot for it.
     */
    const smuggled = {
      ...purchase(),
      idNumber: '784-1990-1234500-7',
      addressLine1: '22 Example Villas',
    } as SheetPurchase
    const row = sheetRow(smuggled).join('|')
    expect(row).not.toContain('784')
    expect(row).not.toContain('Example Villas')
  })

  it('is assembled only from fields the sheet has, at the call site too', () => {
    // The row is built in purchase-service, and that is where a future
    // edit would most plausibly add an ID number "while we are here".
    const service = readFileSync(
      join(process.cwd(), 'src/server/services/purchase-service.ts'), 'utf8',
    )
    /*
     * Bounded to the function. An unbounded slice runs to the end of the
     * file and sweeps in `purchaseForInvoice`, which reads an address on
     * purpose because the invoice prints one — so the guard passed on
     * somebody else's code and would have gone on passing.
     */
    const start = service.indexOf('async function copyToSheet')
    const copy = service.slice(start, service.indexOf('\n}', service.indexOf('appendPurchase({', start)))
    expect(copy).not.toContain('idNumber')
    expect(copy).not.toContain('addressLine1')
  })
})

describe('taking the sheet id out of what somebody pasted', () => {
  const ID = '1uj9tOy2WoresihqIlLQYn9ZgdLXyLCjZISl1P3bjkq8'

  it('reads a link, because a link is what anybody sends', () => {
    /*
     * Alex sent a link rather than an id, which is what anybody would do
     * — the id is a thing in the middle of a URL and nobody thinks of a
     * spreadsheet as having one.
     */
    expect(spreadsheetIdFrom(`https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing`)).toBe(ID)
    expect(spreadsheetIdFrom(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`)).toBe(ID)
  })

  it('takes a bare id too, for somebody who knows', () => {
    expect(spreadsheetIdFrom(ID)).toBe(ID)
    expect(spreadsheetIdFrom(`  ${ID}  `)).toBe(ID)
  })

  it('refuses something that is neither', () => {
    // Better an error on the settings screen than a 404 per purchase,
    // logged where nobody is looking.
    expect(spreadsheetIdFrom('')).toBeNull()
    expect(spreadsheetIdFrom('my sheet')).toBeNull()
    expect(spreadsheetIdFrom('https://example.com/nothing')).toBeNull()
  })
})

describe('the copy never breaks the record', () => {
  const service = readFileSync(
    join(process.cwd(), 'src/server/services/purchase-service.ts'), 'utf8',
  )
  const sheets = readFileSync(
    join(process.cwd(), 'src/server/services/google-sheets.ts'), 'utf8',
  )

  it('writes the row outside the transaction', () => {
    /*
     * Inside it, a slow response from Google would hold a database
     * transaction open across a call to a third party — and a failure
     * would roll back a purchase that had already happened, telling a
     * dealer their watch did not save while the seller stands there.
     */
    const transactionEnds = service.indexOf('  return result\n}')
    const sheetCall = service.indexOf('await copyToSheet(')
    expect(sheetCall).toBeGreaterThan(-1)
    expect(sheetCall).toBeLessThan(transactionEnds)
    expect(service.indexOf('withTransaction')).toBeLessThan(sheetCall)
  })

  it('swallows its own failures, twice over', () => {
    // Once where the row is appended, and again where it is assembled.
    expect(sheets).toContain('return { sent: false, reason }')
    expect(service.slice(service.indexOf('async function copyToSheet'))).toContain('catch')
  })

  it('says nothing at all when no sheet is connected', () => {
    // Most deployments will never set this up, and a log line per
    // purchase saying so would be noise.
    expect(sheets).toContain('if (!settings) return { sent: false, reason: null }')
  })
})
