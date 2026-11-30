import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('what the ledger calls the buyer', () => {
  const repo = read('src/server/repositories/sale-repository.ts')

  it('prefers the account over whatever was typed that day', () => {
    /*
     * `sales.customerName` is free text saved per sale, so the same person
     * read differently on every row depending on who was at the keyboard:
     * Alex found one sale under a man's name and the rest under his
     * company's, with nothing to say they were one buyer.
     *
     * The typed name is the fallback, not the answer.
     */
    const expr = repo.slice(repo.indexOf('const BUYER_NAME'), repo.indexOf('export async function findSales'))
    expect(expr).toContain('coalesce(')
    expect(expr.indexOf('customers.firstName')).toBeLessThan(expr.indexOf('sales.customerName'))
    expect(expr.indexOf('customers.company')).toBeLessThan(expr.indexOf('sales.customerName'))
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
