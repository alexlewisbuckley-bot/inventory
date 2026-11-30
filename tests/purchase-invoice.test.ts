import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SEQUENCE_STARTS_AFTER, nextInvoiceNo, numericPart,
} from '@/lib/purchase-numbering'
import {
  MARGIN_SCHEME_LINE, bankLines, describeWatch, invoiceDate, invoiceMoney, paymentLine,
  type InvoiceData,
} from '@/lib/purchase-invoice'
import { refusalFor, totalOf, type PurchaseInput } from '@/server/services/purchase-service'
import { idKey } from '@/lib/customer-matching'

/*
 * Every name, address and number in this file is invented.
 *
 * The feature was specified from a real invoice and a real Emirates ID,
 * and this repository is public. Nothing off either document is here, and
 * nothing off either document should ever be added — a fixture is forever
 * and an identity number cannot be taken back.
 */
const invoice = (over: Partial<InvoiceData> = {}): InvoiceData => ({
  invoiceNo: '81',
  invoiceDate: new Date(Date.UTC(2026, 10, 30)),
  sellerName: 'Jordan Fairweather',
  addressLines: ['22 Example Villas', 'Dubai'],
  lines: [{ brand: 'Rolex', model: '126710BLRO', serial: 'TEST0001', amount: 21_000_000 }],
  amount: 21_000_000,
  vatScheme: 'MARGIN',
  currency: 'AED',
  paymentMethod: 'CASH',
  ...over,
})

describe('carrying on a sequence this system did not start', () => {
  it('issues 81 first, because the business is at 80', () => {
    /*
     * The number on the invoice Alex sent. Starting at 1 would leave two
     * sequences both claiming to be the purchase ledger, and the one on
     * the customer's copy would be the wrong one.
     */
    expect(SEQUENCE_STARTS_AFTER).toBe(80)
    expect(nextInvoiceNo([])).toBe('81')
  })

  it('follows the highest issued, not the most recent', () => {
    /*
     * A Word-era invoice typed in afterwards must not pull the sequence
     * backwards onto numbers already sitting in customers' inboxes.
     */
    expect(nextInvoiceNo(['81', '95', '82'])).toBe('96')
    expect(nextInvoiceNo(['95', '82'])).toBe('96')
  })

  it('reads a number out of whatever somebody typed', () => {
    // The field is editable, so sooner or later it will not be bare digits.
    expect(numericPart('84')).toBe(84)
    expect(numericPart(' 84 ')).toBe(84)
    expect(numericPart('OSW-84')).toBe(84)
    // The LAST run of digits, or "OSW-2026-84" carries on from 2026.
    expect(numericPart('OSW-2026-84')).toBe(84)
    expect(nextInvoiceNo(['OSW-2026-84'])).toBe('85')
  })

  it('ignores something with no number in it at all', () => {
    expect(numericPart('draft')).toBeNull()
    // And does not let it drag the sequence back to the start.
    expect(nextInvoiceNo(['draft', '90'])).toBe('91')
  })
})

describe('the figures on the customer’s copy', () => {
  it('prints the amount the way the business already prints it', () => {
    /*
     * "210,000 AED", not "AED 210,000". The product's own formatter puts
     * the code first and is right everywhere else; this one line has to
     * match eighty invoices already sent, so somebody comparing an old
     * copy against a new one finds them identical.
     */
    expect(invoiceMoney(21_000_000, 'AED')).toBe('210,000 AED')
    expect(invoiceMoney(1_500_000, 'USD')).toBe('15,000 USD')
  })

  it('dates it day first, as the attached invoice does', () => {
    expect(invoiceDate(new Date(Date.UTC(2026, 10, 27)))).toBe('27/11/2026')
    expect(invoiceDate(new Date(Date.UTC(2026, 0, 5)))).toBe('05/01/2026')
  })

  it('says which watch, by serial, because that is the whole point', () => {
    /*
     * A document about a model is evidence of nothing. A document about
     * one serial number is evidence about one watch.
     */
    expect(describeWatch({ brand: 'Rolex', model: '126719BLRO', serial: 'T1234567' }))
      .toBe('Rolex 126719BLRO SN: T1234567')
  })

  it('reads shorter rather than wrong when there is no serial', () => {
    expect(describeWatch({ brand: 'Rolex', model: '126710BLRO', serial: null }))
      .toBe('Rolex 126710BLRO')
    expect(describeWatch({ brand: 'Rolex', model: '126710BLRO', serial: '  ' }))
      .toBe('Rolex 126710BLRO')
  })

  it('states the VAT treatment on its face', () => {
    // Not decoration: it is what makes the margin scheme defensible later.
    expect(MARGIN_SCHEME_LINE).toContain('margin scheme')
  })
})

describe('the bank block', () => {
  it('appears for a transfer, with only the lines that were filled in', () => {
    const lines = bankLines(invoice({
      paymentMethod: 'BANK_TRANSFER',
      bankAccountName: 'J Fairweather',
      bankIban: 'AE000000000000000000000',
      // No bank name, no account number, no SWIFT.
    }))
    expect(lines.map((line) => line.label)).toEqual(['Account Name:', 'IBAN:'])
  })

  it('is absent for cash and for USDT', () => {
    /*
     * The attached template prints this block always, with the lines
     * blank. Blank lines invite the question "was this meant to be filled
     * in?" — which is exactly the question a document handed over as
     * evidence must never raise.
     */
    expect(bankLines(invoice({ paymentMethod: 'CASH', bankIban: 'AE00' }))).toEqual([])
    expect(bankLines(invoice({ paymentMethod: 'USDT', bankIban: 'AE00' }))).toEqual([])
  })

  it('says how cash and USDT were paid instead', () => {
    // The seller's only record of being paid is this piece of paper.
    expect(paymentLine('CASH')).toBe('Paid in cash')
    expect(paymentLine('USDT')).toBe('Paid in USDT')
    // A transfer needs no line: the account block below says it.
    expect(paymentLine('BANK_TRANSFER')).toBeNull()
  })
})

describe('what a purchase will not go through without', () => {
  const buying = (over: Partial<PurchaseInput> = {}): PurchaseInput => ({
    invoiceDate: new Date(Date.UTC(2026, 10, 30)),
    firstName: 'Jordan',
    lastName: 'Fairweather',
    addressLine1: '22 Example Villas',
    sellerKind: 'INDIVIDUAL',
    selfBilled: true,
    vatScheme: 'MARGIN',
    watches: [{ brand: 'Rolex', model: '126710BLRO', amount: 21_000_000 }],
    currency: 'AED',
    paymentMethod: 'CASH',
    ...over,
  })

  it('takes a complete cash purchase', () => {
    expect(refusalFor(buying())).toBeNull()
  })

  it('refuses a purchase for nothing', () => {
    const free = [{ brand: 'Rolex', model: '126710BLRO', amount: 0 }]
    expect(refusalFor(buying({ watches: free }))?.fields).toHaveProperty('watches')
  })

  it('refuses a purchase of nothing at all', () => {
    expect(refusalFor(buying({ watches: [] }))?.fields).toHaveProperty('watches')
  })

  it('checks every line, not just the total', () => {
    /*
     * One watch on a three-watch invoice entered as nothing would pass a
     * check on the total and then carry a cost of zero into every margin
     * it ever appears in — a watch that looks like pure profit forever.
     */
    const mixed = [
      { brand: 'Rolex', model: '126710BLRO', amount: 21_000_000 },
      { brand: 'Rolex', model: '126610LV', amount: 0 },
    ]
    expect(refusalFor(buying({ watches: mixed }))?.fields).toHaveProperty('watches')
  })

  it('takes several watches, each with its own price', () => {
    const two = [
      { brand: 'Rolex', model: '126710BLRO', amount: 21_000_000 },
      { brand: 'Rolex', model: '126610LV', amount: 9_500_000 },
    ]
    expect(refusalFor(buying({ watches: two }))).toBeNull()
    expect(totalOf(two)).toBe(30_500_000)
  })

  it('refuses an invoice with nobody to make it out to', () => {
    // A self-billing invoice is issued on a named person's behalf. With no
    // name there is nobody it is on behalf of.
    expect(refusalFor(buying({ lastName: '  ' }))?.fields).toHaveProperty('lastName')
  })

  it('refuses one with no address, because the document prints one', () => {
    expect(refusalFor(buying({ addressLine1: '' }))?.fields).toHaveProperty('addressLine1')
  })

  it('does not ask again for details an existing seller already has', () => {
    /*
     * Picking somebody off the book means their address and name are on
     * their record. Demanding them a second time would be asking the
     * dealer to retype what the system is already holding.
     */
    const repeat = buying({ customerId: 'cus_1', firstName: '', lastName: '', addressLine1: '' })
    expect(refusalFor(repeat)).toBeNull()
  })

  it('refuses a transfer with nowhere to send the money', () => {
    /*
     * The one conditional part of the document. A transfer with no account
     * is a purchase nobody can complete, and the seller is handed a copy
     * with an empty block on it.
     */
    const noAccount = buying({ paymentMethod: 'BANK_TRANSFER', bankAccountName: 'J Fairweather' })
    expect(refusalFor(noAccount)?.fields).toHaveProperty('bankIban')

    const noName = buying({ paymentMethod: 'BANK_TRANSFER', bankIban: 'AE00' })
    expect(refusalFor(noName)?.fields).toHaveProperty('bankAccountName')

    const complete = buying({
      paymentMethod: 'BANK_TRANSFER', bankIban: 'AE00', bankAccountName: 'J Fairweather',
    })
    expect(refusalFor(complete)).toBeNull()
  })

  it('takes an account number where there is no IBAN', () => {
    // Not every account anywhere has one, and refusing the purchase over
    // it would be the software inventing a rule the business does not have.
    const byNumber = buying({
      paymentMethod: 'BANK_TRANSFER', bankAccountNumber: '0000000000', bankAccountName: 'J F',
    })
    expect(refusalFor(byNumber)).toBeNull()
  })

  it('asks nothing about bank details for cash or USDT', () => {
    expect(refusalFor(buying({ paymentMethod: 'CASH' }))).toBeNull()
    expect(refusalFor(buying({ paymentMethod: 'USDT' }))).toBeNull()
  })

  it('refuses an invoice number the sequence could never follow', () => {
    // "draft" would be issued, then the next purchase would be offered 81
    // again and collide with one already sent.
    expect(refusalFor(buying({ invoiceNo: 'draft' }))?.fields).toHaveProperty('invoiceNo')
    // And not when the number is not ours to issue.
    expect(refusalFor(buying({
      invoiceNo: 'draft', selfBilled: false, supplierInvoiceNo: 'INV-1',
    }))).toBeNull()
    expect(refusalFor(buying({ invoiceNo: 'OSW-84' }))).toBeNull()
    // Blank is not a bad number; it is a request for the next one.
    expect(refusalFor(buying({ invoiceNo: '' }))).toBeNull()
  })

  it('refuses a watch with no reference, because the invoice describes one', () => {
    const nameless = [{ brand: 'Rolex', model: '   ', amount: 21_000_000 }]
    expect(refusalFor(buying({ watches: nameless }))?.fields).toHaveProperty('watches')
  })

  it('makes a company purchase out to the company', () => {
    /*
     * A company has a trading name rather than a first and last one, so
     * demanding a surname would be asking for something that does not
     * exist on the document.
     */
    const anonymous = buying({ sellerKind: 'COMPANY', firstName: '', lastName: '' })
    expect(refusalFor(anonymous)?.fields).toHaveProperty('companyName')
    expect(refusalFor({ ...anonymous, companyName: 'Gulf Watch Trading LLC' })).toBeNull()
  })

  it('asks for their number when the invoice is theirs', () => {
    /*
     * A company that invoiced us has already issued the document for this
     * transaction. Ours is not written, so ours is not numbered — and
     * theirs is what ties the purchase to the paperwork.
     */
    const theirs = buying({ sellerKind: 'COMPANY', companyName: 'Gulf Watch Trading LLC', selfBilled: false })
    expect(refusalFor(theirs)?.fields).toHaveProperty('supplierInvoiceNo')
    expect(refusalFor({ ...theirs, supplierInvoiceNo: 'INV-5512' })).toBeNull()
  })

  it('does not demand an address for a purchase it is not documenting', () => {
    // A company invoicing us has put its own address on its own invoice.
    const theirs = buying({
      sellerKind: 'COMPANY',
      companyName: 'Gulf Watch Trading LLC',
      selfBilled: false,
      supplierInvoiceNo: 'INV-5512',
      addressLine1: '',
    })
    expect(refusalFor(theirs)).toBeNull()
  })
})

describe('the brand on the document is the brand, not the seller', () => {
  /*
   * A bug that typechecked, passed every test, and was visible only by
   * looking at the printed document.
   *
   * `purchaseForInvoice` joined `suppliers` for the brand name — and the
   * supplier of a retail purchase IS the seller, by design. So the first
   * invoice this system ever produced described the watch as "Jordan
   * Fairweather 126710BLRO SN: TEST0001". Two tables, each with a `name`
   * column, each holding a plausible string, standing in the same place.
   *
   * Nothing about the types can tell those apart, so the guard is on the
   * join itself.
   */
  const source = readFileSync(
    join(process.cwd(), 'src/server/services/purchase-service.ts'), 'utf8',
  )
  const reader = source.slice(source.indexOf('export async function purchaseForInvoice'))

  it('reads the brand off the brands table', () => {
    expect(reader).toContain('brandName: brands.name')
    expect(reader).toMatch(/innerJoin\(brands, eq\(brands\.id, watches\.brandId\)\)/)
  })

  it('does not take it off the supplier, who is the person selling', () => {
    expect(reader).not.toContain('brandName: suppliers.name')
  })
})

describe('a seller who has been here before', () => {
  /*
   * Alex: "It doesn't let you use the same email twice it should because
   * it could be a repeat customer it should log against the same customer
   * / update any details or create a new profile if they dont exist
   * already."
   *
   * The first version went straight to `createCustomer`, which refuses a
   * duplicate email — right for somebody typing a new contact into the
   * CRM, and wrong here: a dealer buying a second watch from the same
   * person was told their own customer already exists, with no way
   * forward but to invent an email. The refusal was protecting against
   * exactly the thing the feature is for.
   *
   * Guards on the source, because the behaviour lives in two database
   * lookups and an update that a unit test cannot reach without a
   * connection. What they pin is the ORDER and the non-destructiveness,
   * which are the two things that would be wrong if this were rewritten
   * carelessly.
   */
  const source = readFileSync(
    join(process.cwd(), 'src/server/services/purchase-service.ts'), 'utf8',
  )
  const finder = source.slice(
    source.indexOf('async function findSeller'),
    source.indexOf('async function refreshSeller'),
  )
  const refresher = source.slice(
    source.indexOf('async function refreshSeller'),
    source.indexOf('async function sellerRecord'),
  )

  it('looks for them before writing a new record', () => {
    const chooser = source.slice(
      source.indexOf('async function sellerRecord'),
      source.indexOf('What a purchase will not go through without'),
    )
    expect(chooser).toContain('const found = await findSeller(input)')
    // Found means used, not refused.
    expect(chooser).toMatch(/if \(found\) \{/)
    expect(chooser).toContain('return found')
  })

  it('hands the looking-up to the one book every screen shares', () => {
    /*
     * This used to do its own matching, on an identity document and an
     * email and nothing else. So somebody who had bought a watch from us
     * by phone, and came back to sell one, opened a second account — the
     * two halves of their history filed apart because they had arrived at
     * a different screen.
     *
     * The rules now live in `customer-book`, where the sale and commission
     * screens read them too. What this still owes the shared rule is
     * everything it knows that the others do not: the company name when we
     * are buying from a business, which is how the same supplier is one
     * account across purchases.
     */
    expect(finder).toContain('findInBook({')
    expect(finder).toContain('idNumber: input.idNumber')
    expect(finder).toContain('phone: input.phone')
    expect(finder).toMatch(/company: input\.sellerKind === 'COMPANY'/)
  })

  it('matches the Emirates ID before the email, because one is a person', () => {
    /*
     * An ID number is one person by construction. An email is one mailbox,
     * which is usually one person and is sometimes a household or a company
     * address two people share. Where the stronger identifier is present it
     * decides.
     */
    const book = readFileSync(
      join(process.cwd(), 'src/server/services/customer-book.ts'), 'utf8',
    )
    const order = book.slice(book.indexOf('export async function findInBook'))
    expect(order.indexOf('idKey(details.idNumber)'))
      .toBeLessThan(order.indexOf('emailKey(details.email)'))
  })

  it('compares ID numbers on their digits, however each was typed', () => {
    // Stored formatted. "784-1990-…" and "7841990…" are the same person,
    // and this is now a fact about the key rather than about a query.
    expect(idKey('784-1990-1234567-1')).toBe('784199012345671')
    expect(idKey('784199012345671')).toBe(idKey('784-1990-1234567-1'))
    const book = readFileSync(
      join(process.cwd(), 'src/server/services/customer-book.ts'), 'utf8',
    )
    // And the comparison reaches the stored side too, which is where it
    // was punctuated by whoever typed it in.
    expect(book).toContain('regexp_replace')
  })

  it('never empties a field it was not asked about', () => {
    /*
     * The failure mode of the obvious implementation. A purchase form that
     * does not ask for somebody's birthday must not erase their birthday,
     * and writing the whole input over the record does exactly that for
     * every field it has no box for. A blank means "not asked", not "no
     * longer true".
     */
    expect(refresher).toMatch(/if \(!given \|\| given === \(current \?\? ''\)\) return/)
    expect(refresher).toContain('if (Object.keys(patch).length === 0) return')
  })

  it('records that the document was seen again', () => {
    // The difference between "checked in 2026" and "checked when we first
    // met them in 2021".
    expect(refresher).toContain('idCheckedAt')
  })
})

describe('striking a purchase off', () => {
  const source = readFileSync(
    join(process.cwd(), 'src/server/services/purchase-service.ts'), 'utf8',
  )
  const remover = source.slice(
    source.indexOf('export async function deletePurchase'),
    source.indexOf('Everything the invoice document needs'),
  )

  it('takes the watch with it', () => {
    /*
     * The two are one event. A watch in stock with no purchase behind it
     * is stock the business cannot prove it owns — as true of a purchase
     * deleted out from under a watch as of one never written.
     */
    expect(remover).toContain('.update(watchPurchases)')
    expect(remover).toContain('.update(watches)')
    expect(remover).toContain('withTransaction')
  })

  it('is soft, because the seller is holding a copy', () => {
    // "It never happened" is not something the database gets to say on
    // its own about a document handed to a member of the public.
    expect(remover).toContain('deletedAt: now')
    expect(remover).not.toMatch(/\.delete\(watchPurchases\)/)
  })

  it('refuses once the watch has been sold', () => {
    expect(remover).toContain("line.status === 'SOLD'")
    expect(remover).toContain('.from(sales)')
    expect(remover).toContain('Void the sale first')
  })

  it('is the owner’s alone', () => {
    /*
     * Not folded into `watch:delete`, which managers hold. Deleting a
     * purchase unmakes a document somebody outside the business is
     * holding, which is a different act from tidying the stock list.
     */
    const actions = readFileSync(join(process.cwd(), 'src/app/actions/purchases.ts'), 'utf8')
    expect(actions).toContain("requireCapability('purchase:delete')")

    const permissions = readFileSync(join(process.cwd(), 'src/lib/permissions.ts'), 'utf8')
    const manager = permissions.slice(
      permissions.indexOf('const MANAGER'), permissions.indexOf('const OWNER'),
    )
    expect(manager).not.toContain('purchase:delete')
    expect(permissions.slice(permissions.indexOf('const OWNER'))).toContain('purchase:delete')
  })
})
