import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('what the ledger calls the buyer', () => {
  const repo = read('src/server/repositories/sale-repository.ts')

  it('prefers the account over whatever was typed that day', () => {
    /*
     * The typed name is free text saved at the moment of recording, so
     * the same person read differently on every row depending on who was
     * at the keyboard. It is the fallback, not the answer.
     */
    const predicates = read('src/server/db/predicates.ts')
    const expr = predicates.slice(predicates.indexOf('export function buyerName'))
    expect(expr).toContain('coalesce(')
    expect(expr.indexOf('customers.firstName')).toBeLessThan(expr.indexOf('${fallback}'))
    expect(expr.indexOf('customers.company')).toBeLessThan(expr.indexOf('${fallback}'))
  })

  it('answers the same way on all three ledgers', () => {
    /*
     * The regression this exists to stop, because it already happened.
     *
     * The sales screen is three ledgers merged, and each carried its own
     * free-text name column — a sale's `customerName`, a brokered deal's
     * `soldTo`, a buy-back's `customerName`. Fixing sales alone fixed a
     * third of it, so Alex had one account in the book and still saw his
     * sale under his name and his commission under his company's, and
     * reported the same fault twice.
     */
    /*
     * The join is checked inside the query that reads the columns, not
     * anywhere in the file — which is how this went out broken. The
     * first version of this test looked for the text, found it in a
     * neighbouring query it had been added to by mistake, and passed
     * while the Sales screen died on "missing FROM-clause entry for
     * table customers".
     */
    const usesTheBook = (source: string, column: string) => {
      const at = source.indexOf(`buyerName(${column})`)
      expect(at).toBeGreaterThan(-1)
      // From the select, to the end of that one query.
      const query = source.slice(at, source.indexOf('.where(', at))
      expect(query).toContain('leftJoin(customers')
    }

    usesTheBook(repo, 'sales.customerName')
    usesTheBook(read('src/server/services/brokerage-service.ts'), 'brokerages.soldTo')
    usesTheBook(read('src/server/services/buyback-service.ts'), 'buybacks.customerName')
  })

  it('joins the book without dropping the unfiled rows', () => {
    // A sale filed against nobody is still a sale; an inner join would
    // take every one of them out of the ledger.
    expect(repo).toContain('.leftJoin(customers, eq(customers.id, sales.customerId))')
    expect(repo).not.toContain('.innerJoin(customers')
  })

  it('searches the account name as well as the typed one', () => {
    /*
     * Or searching for the person finds only the sales somebody happened
     * to file under their name rather than their company's — which is the
     * same fault one layer down.
     */
    const clause = repo.slice(repo.indexOf('function filters'), repo.indexOf('const NORMALISED_INVOICE_NO'))
    expect(clause).toContain('customers.firstName')
    expect(clause).toContain('customers.company')
  })
})

describe('a brokered deal on the customer it belongs to', () => {
  const repo = read('src/server/repositories/crm-repository.ts')
  const context = repo.slice(
    repo.indexOf('export async function getCustomerContext'),
    repo.indexOf('export async function', repo.indexOf('export async function getCustomerContext') + 10),
  )

  it('counts towards what they have bought', () => {
    /*
     * A brokered deal is still this customer buying a watch. Before this
     * their page said "Watches bought 0" about somebody the sales ledger
     * showed buying a Richard Mille that morning.
     */
    expect(context).toContain('.from(brokerages)')
    expect(context).toContain("kind: 'COMMISSION' as const")
    expect(context).toContain("kind: 'SALE' as const")
  })

  it('leaves out the ones that were voided or deleted', () => {
    // A commission that was taken back is not a purchase, and a page that
    // counts it is a page that disagrees with the ledger.
    expect(context).toContain('isNull(brokerages.voidedAt)')
    expect(context).toContain('isNull(brokerages.deletedAt)')
  })

  it('reaches a watch that was never ours', () => {
    // The whole point of brokering: a left join, or every fee on somebody
    // else's watch vanishes from the customer it was earned from.
    expect(context).toContain('.leftJoin(watches, eq(watches.id, brokerages.watchId))')
  })

  it('shows one list, newest first, whichever table a row came from', () => {
    // Which of our two tables it came out of is our bookkeeping, not the
    // customer's.
    expect(repo).toContain('.sort((a, b) => b.saleDate.getTime() - a.saleDate.getTime())')
  })

  it('says the figure is a fee, so it is not read as a price', () => {
    /*
     * On a brokered deal the business never knew what the customer paid
     * the owner — only what it earned arranging it.
     */
    const page = read('src/app/(app)/customers/[id]/page.tsx')
    expect(page).toContain("'Our fee · brokered'")
    expect(page).toContain('includes ${brokered} brokered')
  })

  it('does not try to open a watch that is not ours', () => {
    const page = read('src/app/(app)/customers/[id]/page.tsx')
    expect(page).toContain('purchase.watchId\n                        ? <Link')
  })
})

describe('filing a buyer after the fact', () => {
  it('files the corrected name on a sale', () => {
    /*
     * The correction dialog wrote the name as text and left `customerId`
     * alone, so a sale that said "No customer" still said it after
     * somebody had typed the customer in — the one thing they had just
     * done to fix it. Alex: "no way to add customer later down the line."
     */
    const service = read('src/server/services/watch-service.ts')
    const amend = service.slice(service.indexOf('const amendedCustomerId'))
    expect(amend.slice(0, 600)).toContain('await linkCustomer({')
    expect(amend).toContain('customerId: amendedCustomerId ?? sale.customerId')
  })

  it('will not re-point a sale at another buyer by id', () => {
    /*
     * That is not a typo, it is a different sale, and a void is the honest
     * way to say so. Filing a typed name is the consequence of correcting
     * the name; accepting an id would be a way round the rule.
     */
    const schema = read('src/lib/validation.ts')
    const block = schema.slice(schema.indexOf('export const saleAmendSchema'))
    const body = block.slice(0, block.indexOf('export type SaleAmendInput'))
    expect(body).not.toMatch(/^\s*customerId:/m)
  })

  it('files the corrected buyer on a commission too', () => {
    const service = read('src/server/services/brokerage-service.ts')
    expect(service).toContain('patch.customerId = await linkCustomer({ fullName: patch.soldTo, trade: true }, actor)')
  })
})

describe('what a sale learns about the buyer', () => {
  const service = read('src/server/services/watch-service.ts')
  const resolver = service.slice(
    service.indexOf('async function resolveBuyer'),
    service.indexOf('Which statuses a watch can move to from where it is now'),
  )

  it('completes the record for a customer picked from the list', () => {
    /*
     * The trap, and it caught me: there are two ways to reach an existing
     * record — picked explicitly, or matched from what was typed — and
     * the first returns immediately. Filling blanks on only the second
     * left the common case, choosing somebody from the list, throwing the
     * buyer's phone number away. A real sale against a real record is
     * what found it; the types were perfectly happy.
     */
    const early = resolver.slice(0, resolver.indexOf('const found'))
    expect(early).toContain('await fillCustomerBlanks(input.customerId, learned)')
    expect(resolver).toContain('await fillCustomerBlanks(found, learned)')
  })

  it('gathers what was learned once, so the two paths cannot disagree', () => {
    const learned = resolver.slice(resolver.indexOf('const learned = {'))
    for (const field of ['phone', 'addressLine1', 'city', 'postcode', 'country']) {
      expect(learned.slice(0, 400)).toContain(`${field}:`)
    }
  })

  it('never overwrites what the record already holds', () => {
    // A sale is not the place to replace an address somebody else
    // confirmed, and the form has no way of knowing it is wrong.
    const book = read('src/server/services/customer-book.ts')
    const fill = book.slice(book.indexOf('export async function fillCustomerBlanks'))
    expect(fill).toContain("if (held !== null && held !== undefined && String(held).trim() !== '') continue")
    expect(fill).toContain('if (Object.keys(patch).length === 0) return')
  })

  it('fills the name from the picker, not only from a round trip', () => {
    /*
     * Alex picked a customer and watched both name boxes stay empty. The
     * fetch was the only thing that filled them, and it can come back
     * with nothing — a record filed under a company, or a request that
     * simply failed — so the one fact the screen was already showing was
     * the one the form did not have.
     *
     * Anything the picker can answer, the picker answers.
     */
    const modal = read('src/components/inventory/QuickSellModal.tsx')
    const chooser = modal.slice(modal.indexOf('const chooseCustomer'))
    const pickerFill = chooser.indexOf('setBuyerFirst(shown.firstName)')
    const fetchFill = chooser.indexOf('void sellerDetailsAction(id)')
    expect(pickerFill).toBeGreaterThan(-1)
    expect(pickerFill).toBeLessThan(fetchFill)
    // And a failed fetch must leave what the picker gave.
    expect(chooser.slice(0, 2000)).toContain('.catch(() => {')
  })

  it('shows the buyer block for somebody picked, not only somebody new', () => {
    /*
     * It appeared only while adding a buyer, so choosing an existing
     * customer hid every box — and a sale to a known customer captured
     * nothing beyond their name.
     */
    const modal = read('src/components/inventory/QuickSellModal.tsx')
    expect(modal).toContain('{(newBuyer || customerId || buyerFirst || buyerLast || customerEmail) && (')
    expect(modal).toContain('From the customer book — anything blank here is saved against them')
  })
})
