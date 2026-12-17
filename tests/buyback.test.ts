import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  dueDateFor, inBase, monthlyFor, periodsElapsed, periodsOnSettlement, rateFor, shareOut,
} from '@/server/services/buyback-service'
import { formatCurrency, RATE_SCALE, toBase } from '@/lib/currency'
import { parseMoneyInput } from '@/lib/money'

const read = (path: string) => readFileSync(path, 'utf8')
const AED = (major: number) => major * 100

/**
 * Lending against watches.
 *
 * The customer keeps ownership. We advance a sum, hold their watches, and
 * earn interest every month until they redeem. The arithmetic is small and
 * the ways it goes quietly wrong are not, which is what these are for.
 */
describe('what a month of interest comes to', () => {
  it('works the example out', () => {
    // 200,000 AED at two and a half percent a month is 5,000 a month.
    expect(monthlyFor(AED(200_000), 250)).toBe(AED(5_000))
  })

  it('reads the rate back off an amount somebody typed', () => {
    expect(rateFor(AED(200_000), AED(5_000))).toBe(250)
  })

  it('rounds once, to the minor unit', () => {
    // A third of a fil charged every month is a figure that drifts away
    // from the invoice, and nobody can say by how much a year later.
    expect(Number.isInteger(monthlyFor(AED(33_333), 333))).toBe(true)
  })

  it('does not divide by a principal of nothing', () => {
    expect(rateFor(0, AED(5_000))).toBe(0)
  })
})

describe('how many months have been earned', () => {
  const start = new Date('2026-01-10T00:00:00Z')

  it('is none on the day it is written', () => {
    // Interest is charged in arrears. Billing on day one charges somebody
    // who redeems the same week for a month they never had.
    expect(periodsElapsed(start, start)).toBe(0)
    expect(periodsElapsed(start, new Date('2026-01-31T00:00:00Z'))).toBe(0)
  })

  it('is one on the anniversary, not the day before', () => {
    expect(periodsElapsed(start, new Date('2026-02-09T23:00:00Z'))).toBe(0)
    expect(periodsElapsed(start, new Date('2026-02-10T00:00:00Z'))).toBe(1)
  })

  it('counts whole months, not thirty-day blocks', () => {
    // February is not a short month to somebody paying by the month.
    expect(periodsElapsed(start, new Date('2026-06-10T00:00:00Z'))).toBe(5)
    expect(periodsElapsed(start, new Date('2027-01-10T00:00:00Z'))).toBe(12)
  })

  it('stops the day the loan closes', () => {
    // A loan redeemed in March does not keep earning through April
    // because nobody opened the screen until June.
    const closed = new Date('2026-03-10T00:00:00Z')
    expect(periodsElapsed(start, new Date('2026-06-10T00:00:00Z'), closed)).toBe(2)
  })

  it('handles a loan written on the 31st', () => {
    // The 31st of January plus a month is the 28th of February, not the
    // 3rd of March — which is where naive date arithmetic lands and where
    // an extra month of interest comes from.
    const endOfMonth = new Date('2026-01-31T00:00:00Z')
    expect(dueDateFor(endOfMonth, 1).toISOString().slice(0, 10)).toBe('2026-02-28')
    expect(periodsElapsed(endOfMonth, new Date('2026-02-28T00:00:00Z'))).toBe(1)
  })
})

describe('splitting the loan across the watches that secured it', () => {
  it('weighs by what each was valued at', () => {
    expect(shareOut(AED(200_000), [AED(150_000), AED(50_000)]))
      .toEqual([AED(150_000), AED(50_000)])
  })

  it('splits evenly when nothing was valued', () => {
    expect(shareOut(AED(200_000), [null, null])).toEqual([AED(100_000), AED(100_000)])
  })

  it('always adds up to exactly what was lent', () => {
    // A cost basis a fil short of the loan is a rounding error that never
    // stops being visible once it is in the ledger.
    for (const weights of [[1, 1, 1], [2, 3, 7], [null, null, null]]) {
      const parts = shareOut(100_000, weights as Array<number | null>)
      expect(parts.reduce((a, b) => a + b, 0)).toBe(100_000)
    }
  })

  it('falls back to an even split when only some were valued', () => {
    // Weighting by a list with holes in it would quietly give the
    // unvalued ones a cost of nothing.
    expect(shareOut(AED(90_000), [AED(60_000), null])).toEqual([AED(45_000), AED(45_000)])
  })
})

describe('converting what was agreed', () => {
  it('leaves the base currency alone', () => {
    expect(inBase(AED(200_000), 'AED', {})).toEqual({ base: AED(200_000), fxRate: RATE_SCALE })
  })

  it('converts anything else through the rate table', () => {
    const { base } = inBase(1_000, 'USD', { USD: RATE_SCALE / 4 })
    expect(base).toBe(4_000)
  })
})

/**
 * The principal is not income and not a cost.
 *
 * Lending it is not an expense and getting it back is not a windfall, so
 * putting either in the ledger would make a month read as a disaster or a
 * triumph purely on which way the cash happened to move that week. Only
 * the interest and the fees are earnings.
 */
describe('where the money lands', () => {
  const ledger = read('src/server/services/sales-ledger.ts')
  const pnl = read('src/server/services/pnl-service.ts')
  const service = read('src/server/services/buyback-service.ts')

  it('puts only the charges in the ledger', () => {
    expect(ledger).toMatch(/kind: 'BUYBACK'/)
    expect(ledger).toMatch(/channel: 'BUYBACK'/)
    // The whole charge is the profit: nothing was bought.
    expect(ledger).toMatch(/profitGbp: row\.amountBase/)
    // The principal is never one of the figures on a row — only
    // mentioned in the comment saying why it is not.
    const rows = ledger.slice(ledger.indexOf('const buybackRows'))
    expect(rows.slice(0, 2000)).not.toMatch(/principalBase|principalAmount/)
  })

  it('adds the charges after gross profit, on their own line', () => {
    expect(pnl).toMatch(/trading\.grossProfit \+ brokered\.total \+ interest\.total - totalCosts/)
    expect(pnl).toMatch(/buyback: interest\.total/)
  })

  it('totals the charges and never the principal', () => {
    const from = service.indexOf('export async function buybackTotals')
    // To the end of that function, not into the next one: what is still
    // out on loan is counted elsewhere, and from the principal.
    const totals = service.slice(from, service.indexOf('\nexport ', from + 1))
    expect(totals).toMatch(/buybackCharges\.amountBase/)
    expect(totals).not.toMatch(/principalBase/)
  })

  it('counts what is lent as capital out, separately', () => {
    const reports = read('src/app/(app)/reports/page.tsx')
    expect(reports).toMatch(/inventory\.totalCostGbp \+ lent/)
  })
})

describe('the watches held as security', () => {
  const schema = read('src/server/db/migrations/0049_buybacks.sql')
  const service = read('src/server/services/buyback-service.ts')

  it('are described, not put in stock', () => {
    // Somebody else's property has no business in our inventory, in the
    // capital-deployed figure, or on the website.
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS buyback_items/)
    expect(schema).toMatch(/watch_id\s+TEXT REFERENCES watches\(id\)/)
  })

  it('become stock only on a default, at the loan value', () => {
    const fn = service.slice(service.indexOf('export async function defaultBuyback'))
    expect(fn.slice(0, 4000)).toMatch(/purchasePriceGbp: costs\[index\]/)
    expect(fn.slice(0, 4000)).toMatch(/status: 'IN_STOCK'/)
  })
})

describe('accrual', () => {
  const schema = read('src/server/db/migrations/0049_buybacks.sql')
  const service = read('src/server/services/buyback-service.ts')

  it('cannot bill the same month twice', () => {
    // Two requests landing together both find month four missing. The
    // index refuses the second; a check in JavaScript would not.
    expect(schema).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS buyback_charge_period_idx/)
    expect(service).toMatch(/isDuplicatePeriod/)
  })

  it('runs on read rather than on a schedule', () => {
    // A cron that has not fired since Friday leaves the screen lying
    // about what is owed.
    expect(service).toMatch(/export async function accrueAllOpen/)
    const list = service.slice(service.indexOf('export async function listBuybacks'))
    expect(list.slice(0, 600)).toMatch(/await accrueAllOpen\(\)/)
  })
})

/**
 * Going round again.
 *
 * Alex: "He's agreed to pay the interest again for another month, but there
 * doesn't seem to be a way to really easily record that that's happening
 * again for the month after... it should automatically renew but if we know
 * sooner we should also be able to click a button."
 *
 * The billing never needed the button — a month open is a month earned. What
 * needed it was the agreement, which had nowhere to live, so a loan ran past
 * its redemption date with nothing on the screen acknowledging it.
 */
describe('renewing a buy-back', () => {
  const service = read('src/server/services/buyback-service.ts')
  const renew = service.slice(
    service.indexOf('export async function renewBuyback'),
    service.indexOf('/** The money for one charge is in. */'),
  )

  it('is its own function, bounded', () => {
    // Guards below read this slice; if it ever stops being the real body
    // they would pass against nothing.
    expect(renew.length).toBeGreaterThan(400)
    expect(renew).toMatch(/buybackRenewals/)
  })

  it('invoices the month, dated the day it was agreed', () => {
    /*
     * Alex: "when we click the button to confirm an additional month we can
     * push it to sale as it's now been invoiced too on this specific day."
     *
     * The first version recorded the agreement and left the billing to the
     * monthly accrual, so a renewal put nothing in the sales ledger and the
     * money turned up weeks later on the anniversary. The invoice goes out
     * the day they agree, so the charge is raised then and carries that date.
     */
    expect(renew).toMatch(/kind: 'INTEREST'/)
    /*
     * Bounded to the interest insert itself. Matching `dueOn: invoicedOn`
     * anywhere in the function passed while the interest charge was dated
     * on its anniversary, because the extension fee a few lines below is
     * dated that way too — a guard that was reading the wrong row.
     */
    const interest = renew.slice(
      renew.indexOf("kind: 'INTEREST'"),
      renew.indexOf('amountBase: loan.monthlyBase'),
    )
    expect(interest).toMatch(/dueOn: invoicedOn/)
    expect(interest).not.toMatch(/dueDateFor/)
  })

  it('cannot bill a month that is already invoiced', () => {
    /*
     * The guard that makes invoicing early safe. A month is identified by
     * its period number; the unique index refuses a second row for one, and
     * the accrual skips any period already raised. So the charge raised
     * today is the one the anniversary would have raised, not an extra.
     */
    expect(renew).toMatch(/isDuplicatePeriod/)
    // From whichever is further along: months earned, or months already on
    // the loan. Neither renewing twice in a day nor an accrual that has run
    // ahead may re-raise a period.
    expect(renew).toMatch(/Math\.max\(highest, periodsElapsed\(/)
  })

  it('counts from the date already agreed, not from today', () => {
    // A loan due on the 14th, renewed on the 2nd, runs to the 14th of next
    // month. From today it would quietly give away the twelve days between.
    expect(renew).toMatch(/loan\.dueOn \?\?/)
    expect(renew).toMatch(/addMonths\(from, months\)/)
  })

  it('refuses a loan that is already closed', () => {
    // Renewing a redeemed loan starts it billing against watches that have
    // gone back to the customer.
    expect(renew).toMatch(/loan\.status !== 'OPEN'/)
    expect(renew).toMatch(/ConflictError/)
  })

  it('only charges a fee when one was actually agreed', () => {
    // A prefilled fee is a fee charged by accident.
    expect(renew).toMatch(/if \(input\.fee && input\.fee\.amount > 0\)/)
    const modal = read('src/components/buybacks/RenewBuybackModal.tsx')
    expect(modal).toMatch(/useState\(''\)/)
    expect(modal).toMatch(/Leave blank unless you charged one/)
  })

  it('writes the agreement down rather than only moving a date', () => {
    // "He has rolled on four times, most recently on the 2nd" is the
    // question this exists to answer, and a moved date cannot answer it.
    const schema = read('src/server/db/migrations/0077_buyback_renewals.sql')
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS buyback_renewals/)
    expect(schema).toMatch(/previous_due_on/)
    expect(schema).toMatch(/agreed_on/)
    expect(renew).toMatch(/previousDueOn: loan\.dueOn/)
  })

  it('says what it invoiced, so nobody goes looking for it', () => {
    // "Updated but not showing in sales" was somebody renewing a loan and
    // going to look for the money. It is there now, and the message says so.
    const actions = read('src/app/actions/buybacks.ts')
    const renewAction = actions.slice(
      actions.indexOf('export async function renewBuybackAction'),
      actions.indexOf('export async function redeemBuybackAction'),
    )
    expect(renewAction).toMatch(/invoiced and on the sales/)
    // And says plainly when a second press charged nothing.
    expect(renewAction).toMatch(/already invoiced, so nothing was charged again/)
  })

  it('says what it is about to charge before it charges it', () => {
    // The one control on the page that puts money on the ledger. The figure
    // it is about to put there should not be a surprise.
    const modal = read('src/components/buybacks/RenewBuybackModal.tsx')
    expect(modal).toMatch(/This invoices/)
    expect(modal).toMatch(/Renew and invoice/)
    expect(modal).toMatch(/will not charge\s*\n?\s*them twice/)
  })

  it('lets a charge raised in error be voided', () => {
    // Raising one is now a single press, so undoing one has to be too.
    const manager = read('src/components/buybacks/BuybackManager.tsx')
    expect(manager).toMatch(/voidBuybackChargeAction/)
  })

  it('tells the screen what is coming, so nobody goes looking for a button', () => {
    /*
     * The billing was always automatic and never said so, which is why it
     * looked as though nothing was happening.
     */
    const list = service.slice(service.indexOf('export async function listBuybacks'))
    expect(list).toMatch(/nextChargeOn/)
    expect(list).toMatch(/rolledPastDue/)
    // And no next charge on a loan that is finished.
    expect(list).toMatch(/open \? dueDateFor/)
    expect(list).toMatch(/const open = row\.status === 'OPEN'/)
  })
})

/**
 * The figure the dialog shows while a loan is being written.
 *
 * Alex, with $50,000 advanced at 1% a month: "$136 a month ... these
 * numbers don't add up right."
 *
 * One per cent of fifty thousand dollars is five hundred dollars. The
 * dialog multiplied correctly and then handed the answer to the display
 * formatter, which takes a figure in dirhams and converts it — so five
 * hundred was read as five hundred dirhams and divided by the exchange
 * rate on its way to the screen. 500 / 3.6725 = 136. The number had never
 * been multiplied by that rate; it was divided by it once, from nowhere.
 */
describe('one month of interest', () => {
  const USD_TO_AED = 3.6725

  it('comes back in the currency the principal was in', () => {
    // Fifty thousand dollars, in cents, at one per cent.
    expect(monthlyFor(5_000_000, 100)).toBe(50_000)
    // And the same rate on the same money in dirhams, which is a different
    // number of a different currency rather than the same one converted.
    expect(monthlyFor(18_362_100, 100)).toBe(183_621)
  })

  it('is not the number that was on the screen', () => {
    /*
     * The bug, stated as the arithmetic that produced it: take the dollar
     * answer and divide by the rate, as a dirham-to-display conversion
     * would, and you get what Alex was shown.
     */
    const shown = Math.round(monthlyFor(5_000_000, 100) / USD_TO_AED)
    expect(shown).toBe(13_615)
    expect(shown).not.toBe(monthlyFor(5_000_000, 100))
  })

  it('reaches the screen as $500, which is what the dialog will print', () => {
    /*
     * The whole chain, in the numbers from the screenshot, because every
     * piece of it was individually right and the result was still wrong:
     * parse what was typed, apply the rate, format in the currency it was
     * typed in.
     */
    const principal = parseMoneyInput('50,000') ?? 0
    expect(principal).toBe(5_000_000)
    const monthly = monthlyFor(principal, 100)
    expect(formatCurrency(monthly, 'USD')).toBe('$500')
    // And the dirham figure shown beside it.
    const rates = { AED: RATE_SCALE, USD: Math.round(RATE_SCALE / 3.6725) } as never
    expect(toBase(monthly, 'USD', rates)).toBe(183_621)
  })

  it('is the same function the charge rows use', () => {
    /*
     * The dialog could not call it — `buyback-service` imports the
     * database — so it reproduced the arithmetic inline and got the
     * currency wrong. Moving the sum to a lib is what stops a preview and
     * a bill being two implementations of one rule.
     */
    const dialog = readFileSync('src/components/buybacks/BuybackManager.tsx', 'utf8')
    expect(dialog).toMatch(/import \{ monthlyFor \} from '@\/lib\/buyback-math'/)
    expect(dialog).not.toMatch(/Math\.round\(\(principal \* rateBps\) \/ 10_000\)/)

    const service = readFileSync('src/server/services/buyback-service.ts', 'utf8')
    expect(service).toMatch(/from '@\/lib\/buyback-math'/)
    expect(service).not.toMatch(/export function monthlyFor/)
  })

  it('shows the dirham figure too when they are not the same currency', () => {
    // What the customer is asked for, and what the book records. One
    // without the other is the half that happened to be on screen.
    const dialog = readFileSync('src/components/buybacks/BuybackManager.tsx', 'utf8')
    expect(dialog).toMatch(/formatCurrency\(monthly, currency\)/)
    expect(dialog).toMatch(/currency === BASE_CURRENCY \? '' : ` · \$\{money\(monthlyBase\)\} recorded`/)
  })
})

/**
 * Closing one out.
 *
 * Alex, looking at a loan of $50,000 at 2% a month that ran from 28
 * November to its agreed date of 27 December and showed Earned $0: "once
 * redeemed a buy-back this means it's been paid back interest and should
 * add to sales."
 *
 * Two separate faults, and the first is the serious one. Interest accrues
 * in whole months in arrears, so the first anniversary of a loan written
 * on the 28th falls on the 28th — and a loan whose agreed date was the
 * 27th was always one day short of earning anything at all. Redeeming
 * exactly on the day agreed earned nothing, every time. Not a rounding:
 * no charge was ever written, so there was nothing for the sales ledger
 * to show and nothing for anybody to notice was missing.
 *
 * The second is that redemption left whatever charges did exist unpaid,
 * for good. Only a hand-pressed button ever marked one paid, so a closed
 * loan went on describing money owed by a customer who had settled and
 * gone, and the reports counted it as billed but never as collected.
 */
describe('what a loan owes when it is settled', () => {
  const start = new Date('2026-11-28T00:00:00Z')
  const on = (iso: string) => new Date(`${iso}T00:00:00Z`)

  it('charges the month a loan is redeemed in', () => {
    // The case in front of Alex. Arrears says nought; the month they were
    // in is a month they had.
    expect(periodsElapsed(start, on('2026-12-16'))).toBe(0)
    expect(periodsOnSettlement(start, on('2026-12-16'))).toBe(1)
  })

  it('earns something on a loan redeemed on the day agreed', () => {
    // The bug, stated as the thing it broke. A term set to the day before
    // the anniversary is an ordinary way to write a one-month loan, and it
    // earned nothing.
    expect(periodsOnSettlement(start, on('2026-12-27'))).toBe(1)
  })

  it('does not charge a second month on the anniversary itself', () => {
    // Exactly one month is one month. The boundary matters: a loan closed
    // on its anniversary must not be billed for the month it is not in.
    expect(periodsElapsed(start, on('2026-12-28'))).toBe(1)
    expect(periodsOnSettlement(start, on('2026-12-28'))).toBe(1)
  })

  it('charges the second month a day into it', () => {
    expect(periodsOnSettlement(start, on('2026-12-29'))).toBe(2)
    expect(periodsOnSettlement(start, on('2027-01-28'))).toBe(2)
    expect(periodsOnSettlement(start, on('2027-01-29'))).toBe(3)
  })

  it('charges a month on a loan taken and returned the same day', () => {
    // A month is the unit the agreement is written in. Lending against
    // somebody's watch for free because they came back that afternoon is
    // not a thing anybody agreed to.
    expect(periodsOnSettlement(start, start)).toBe(1)
    expect(periodsOnSettlement(start, on('2026-11-20'))).toBe(1)
  })
})

describe('redeeming a buy-back', () => {
  const redeem = read('src/server/services/buyback-service.ts').match(
    /export async function redeemBuyback[\s\S]*?\n}\n/,
  )?.[0] ?? ''

  it('bills the months the loan ran, not only the whole ones', () => {
    expect(redeem).toMatch(/periodsOnSettlement\(loan\.startedOn, when\)/)
    // The whole months first, each on the anniversary it was earned.
    expect(redeem).toMatch(/accrueInterest\(id, when\)/)
  })

  it('dates the closing month today, not on an anniversary that has not come', () => {
    // Otherwise the charge lands in a future month's ledger — or, for a
    // loan closed early, on a date after the loan itself ended.
    const insert = redeem.slice(redeem.indexOf("kind: 'INTEREST'"))
    expect(insert.slice(0, 300)).toMatch(/dueOn: when/)
    expect(insert.slice(0, 300)).not.toMatch(/dueDateFor/)
  })

  it('cannot bill a month twice', () => {
    // Accrual may already have raised it, and so may a renewal. The period
    // index is the identity and the unique index is the guard.
    expect(redeem).toMatch(/raisedPeriods\.has\(period\)/)
    expect(redeem).toMatch(/isDuplicatePeriod/)
  })

  it('marks what is outstanding paid, because they have settled', () => {
    expect(redeem).toMatch(/paymentStatus: 'PAID'/)
    expect(redeem).toMatch(/paidOn: when/)
  })

  it('leaves a waived month waived', () => {
    // A month billed and then voided is not a month collected, and writing
    // it paid here would quietly undo the waiver.
    const settle = redeem.slice(redeem.indexOf("paymentStatus: 'PAID'"))
    expect(settle).toMatch(/isNull\(buybackCharges\.voidedAt\)/)
  })

  it('does all of it or none of it', () => {
    // Charges raised, charges settled and the status itself are one event.
    // Half of it is a loan that reads closed and still owes money, or
    // interest billed against a loan that is somehow still running.
    expect(redeem).toMatch(/withTransaction/)
  })

  it('says what it settled', () => {
    // In months, not money: the server would have to pick one currency and
    // the reader has their own chosen on the screen beside it.
    expect(redeem).toMatch(/settledBase/)
    const action = read('src/app/actions/buybacks.ts')
    const fn = action.slice(action.indexOf('export async function redeemBuybackAction'))
    expect(fn.slice(0, 1200)).toMatch(/month\$\{raised === 1 \? '' : 's'\}/)
  })
})
