import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm'
import { db, withTransaction } from '../db/client'
import {
  buybackCharges, buybackItems, buybackRenewals, buybacks, customers, salesPeople,
} from '../db/schema'
import { newId } from '@/lib/ids'
import { buyerName } from '../db/predicates'
import { addMonths } from '@/lib/checks'
import { BASE_CURRENCY, type BuybackChargeKind, type BuybackStatus, type CurrencyCode } from '@/lib/enums'
import { RATE_SCALE, type RateTable } from '@/lib/currency'
// Shared with the dialog that writes a loan, so a preview and a charge are
// the same arithmetic rather than two copies of it. See buyback-math.
import { monthlyFor, rateFor } from '@/lib/buyback-math'
export { monthlyFor, rateFor }
import { getRateTable } from './fx-service'
import { recordAudit } from './audit'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors'
import type { SessionUser } from '../auth/session'

/**
 * Buy-backs: money lent against watches we hold as security.
 *
 * The customer keeps ownership. We advance a sum, hold their watches, and
 * earn interest every month until they redeem. Three things follow from
 * that, and they are the whole design:
 *
 * The principal is not a cost. It is capital out that we expect back, so
 * it never reaches profit — booking it as an expense would read as a loss
 * every time we wrote a loan, and booking the redemption as income would
 * read as a windfall when the money came back. Only the interest and the
 * fees are earnings.
 *
 * The watches are not stock. They are somebody else's property, so they
 * stay out of inventory, out of capital deployed and off the website until
 * a default makes them ours.
 *
 * And the interest is a series, not a total. "They have paid four of six
 * months" is the question this exists to answer, and one running figure
 * cannot answer it.
 */

/* ================= the arithmetic ================= */

/**
 * How many whole months of interest a loan has earned.
 *
 * Interest is charged in arrears: a loan written on the 3rd earns its
 * first month on the 3rd of the following month, not on the day it is
 * written. Charging on day one would bill a customer who redeemed the same
 * week for a month they never had.
 *
 * Counted in whole months rather than by dividing days, because a month is
 * what was agreed and February is not a short month to somebody paying by
 * the month.
 */
export function periodsElapsed(startedOn: Date, now: Date, closedOn?: Date | null): number {
  // Interest stops the day the loan closes. A loan redeemed in March does
  // not keep earning through April because nobody opened the screen.
  const end = closedOn && closedOn < now ? closedOn : now
  if (end <= startedOn) return 0

  let months = (end.getUTCFullYear() - startedOn.getUTCFullYear()) * 12
    + (end.getUTCMonth() - startedOn.getUTCMonth())
  // The last month is only earned once its anniversary has actually passed.
  const anniversary = addMonths(startedOn, months)
  if (anniversary && anniversary > end) months -= 1
  return Math.max(0, months)
}

/** When the nth month of interest falls due. */
export function dueDateFor(startedOn: Date, period: number): Date {
  return addMonths(startedOn, period) ?? startedOn
}

/**
 * How many months a loan owes when it is settled.
 *
 * Interest accrues in arrears while a loan runs, which is right: a month
 * that has not happened has not been earned, and billing it would charge
 * somebody for time they might not use.
 *
 * Settling is the other end of the same rule and it had been missed
 * entirely. Alex, on a loan of $50,000 at 2% that ran from 28 November to
 * its agreed date of 27 December and showed Earned $0: "once redeemed a
 * buy-back this means it's been paid back interest and should add to
 * sales."
 *
 * He is right, and the arithmetic was worse than one rounding. The first
 * anniversary of a loan written on the 28th falls on the 28th, so a loan
 * due back on the 27th was ALWAYS one day short of earning anything.
 * Redeeming exactly on the agreed date earned nothing, every time, for
 * every loan whose term was set to the day before its anniversary.
 *
 * So: the month a loan is in is a month it owes. The same unit the rest of
 * this file works in — "a month is what was agreed and February is not a
 * short month to somebody paying by the month" — applied at the end as
 * well as in the middle. A loan redeemed on day one owes its first month;
 * a loan redeemed a day after its second anniversary owes a third.
 */
export function periodsOnSettlement(startedOn: Date, closedOn: Date): number {
  // Lent and returned the same day is still a month's agreement.
  if (closedOn <= startedOn) return 1
  const whole = periodsElapsed(startedOn, closedOn)
  // Exactly on an anniversary owes that month and not the next one.
  return dueDateFor(startedOn, whole) < closedOn ? whole + 1 : whole
}

/** An amount as agreed, converted to the base the reports add up. */
export function inBase(amount: number, currency: CurrencyCode, rates: RateTable): {
  base: number
  fxRate: number
} {
  const rate = currency === BASE_CURRENCY ? RATE_SCALE : rates[currency] ?? RATE_SCALE
  return {
    base: currency === BASE_CURRENCY ? amount : Math.round((amount * RATE_SCALE) / rate),
    fxRate: rate,
  }
}

/* ================= writing one down ================= */

export interface BuybackItemInput {
  description: string
  brand?: string | null
  model?: string | null
  serial?: string | null
  year?: number | null
  /** What this one was valued at, in the loan's currency, minor units. */
  agreedAmount?: number | null
}

export interface BuybackInput {
  reference?: string | null
  customerId?: string | null
  customerName: string
  principalAmount: number
  principalCurrency: CurrencyCode
  /** The monthly rate in basis points: 250 is two and a half percent. */
  rateBps: number
  startedOn: Date
  dueOn?: Date | null
  soldById?: string | null
  notes?: string | null
  items: BuybackItemInput[]
}

export async function recordBuyback(input: BuybackInput, actor: SessionUser): Promise<string> {
  if (input.principalAmount <= 0) {
    throw new ValidationError('The amount advanced must be more than nothing.', {
      principalAmount: 'Enter what you lent.',
    })
  }
  if (input.items.length === 0) {
    throw new ValidationError('A buy-back is secured on at least one watch.', {
      items: 'Add what is securing it.',
    })
  }

  const rates = await getRateTable()
  const { base: principalBase, fxRate } = inBase(input.principalAmount, input.principalCurrency, rates)

  return withTransaction(async () => {
    const id = newId('bbk')
    await db.insert(buybacks).values({
      id,
      reference: input.reference?.trim() || null,
      customerId: input.customerId || null,
      customerName: input.customerName.trim(),
      principalAmount: input.principalAmount,
      principalCurrency: input.principalCurrency,
      principalFxRate: fxRate,
      principalBase,
      rateBps: input.rateBps,
      monthlyBase: monthlyFor(principalBase, input.rateBps),
      startedOn: input.startedOn,
      dueOn: input.dueOn ?? null,
      soldById: input.soldById || null,
      notes: input.notes?.trim() || null,
      recordedById: actor.id,
    })

    for (const item of input.items) {
      const agreed = item.agreedAmount
        ? inBase(item.agreedAmount, input.principalCurrency, rates).base
        : null
      await db.insert(buybackItems).values({
        id: newId('bbi'),
        buybackId: id,
        description: item.description.trim(),
        brand: item.brand?.trim() || null,
        model: item.model?.trim() || null,
        serial: item.serial?.trim() || null,
        year: item.year ?? null,
        agreedBase: agreed,
      })
    }

    await recordAudit({
      entityType: 'Buyback', entityId: id, action: 'CREATE', actorId: actor.id,
      summary: `${actor.name} wrote a buy-back for ${input.customerName}`,
    })
    return id
  })
}

/* ================= the interest that builds up ================= */

/**
 * Add any months of interest that have fallen due and are not yet raised.
 *
 * Run on read rather than on a schedule. A cron that has not fired since
 * Friday leaves the screen lying about what is owed, and the one moment
 * somebody needs the figure to be right is the moment they are looking at
 * it. Inserting what is missing is idempotent — the unique index on
 * (buyback_id, period_index) means two requests racing cannot bill the
 * same month twice, and the loser is refused by the database rather than
 * by a check that raced.
 *
 * Returns how many charges it raised, which is zero almost every time.
 */
export async function accrueInterest(buybackId: string, now: Date = new Date()): Promise<number> {
  const rows = await db.select().from(buybacks)
    .where(and(eq(buybacks.id, buybackId), isNull(buybacks.deletedAt))).limit(1)
  const loan = rows[0]
  if (!loan) return 0

  const periods = periodsElapsed(loan.startedOn, now, loan.closedOn)
  if (periods <= 0) return 0

  const existing = await db.select({ periodIndex: buybackCharges.periodIndex })
    .from(buybackCharges)
    .where(and(
      eq(buybackCharges.buybackId, buybackId),
      eq(buybackCharges.kind, 'INTEREST'),
      isNull(buybackCharges.voidedAt),
    ))
  const raised = new Set(existing.map((row) => row.periodIndex))

  let added = 0
  for (let period = 1; period <= periods; period += 1) {
    if (raised.has(period)) continue
    try {
      await db.insert(buybackCharges).values({
        id: newId('bbc'),
        buybackId,
        kind: 'INTEREST',
        periodIndex: period,
        dueOn: dueDateFor(loan.startedOn, period),
        // The figures as they stood when the month was earned. A rate
        // changed later moves future months, never ones already billed.
        amount: monthlyFor(loan.principalAmount, loan.rateBps),
        currency: loan.principalCurrency,
        fxRate: loan.principalFxRate,
        amountBase: loan.monthlyBase,
      })
      added += 1
    } catch (error) {
      // The unique index refused it: another request raised this month
      // between the read above and this insert. That is the index doing
      // its job, not a failure to report.
      if (!isDuplicatePeriod(error)) throw error
    }
  }
  return added
}

function isDuplicatePeriod(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && (error as { code?: string }).code === '23505'
}

/** Accrue across every open loan, so a list is right the moment it loads. */
export async function accrueAllOpen(now: Date = new Date()): Promise<number> {
  const open = await db.select({ id: buybacks.id }).from(buybacks)
    .where(and(eq(buybacks.status, 'OPEN'), isNull(buybacks.deletedAt)))
  let added = 0
  for (const loan of open) added += await accrueInterest(loan.id, now)
  return added
}

/**
 * Charge an extension fee.
 *
 * Its own charge rather than an adjustment to the interest: an extension is
 * a separate thing that was agreed on a day, and rolling it into a month's
 * interest makes both figures unexplainable to the customer holding the
 * paperwork.
 */
export async function addExtensionFee(
  input: { buybackId: string; amount: number; currency: CurrencyCode; dueOn: Date; newDueOn?: Date | null; notes?: string | null },
  actor: SessionUser,
): Promise<string> {
  if (input.amount <= 0) {
    throw new ValidationError('An extension fee has to be more than nothing.', {
      amount: 'Enter the fee.',
    })
  }
  const rates = await getRateTable()
  const { base, fxRate } = inBase(input.amount, input.currency, rates)

  return withTransaction(async () => {
    const rows = await db.select().from(buybacks)
      .where(and(eq(buybacks.id, input.buybackId), isNull(buybacks.deletedAt))).limit(1)
    const loan = rows[0]
    if (!loan) throw new NotFoundError('Buy-back')

    const id = newId('bbc')
    await db.insert(buybackCharges).values({
      id,
      buybackId: input.buybackId,
      kind: 'EXTENSION',
      periodIndex: null,
      dueOn: input.dueOn,
      amount: input.amount,
      currency: input.currency,
      fxRate,
      amountBase: base,
      notes: input.notes?.trim() || null,
    })

    // An extension that moves the redemption date says so on the loan, or
    // the screen goes on showing it overdue while the fee for extending it
    // sits right beneath.
    if (input.newDueOn) {
      await db.update(buybacks)
        .set({ dueOn: input.newDueOn, updatedAt: new Date() })
        .where(eq(buybacks.id, input.buybackId))
    }

    await recordAudit({
      entityType: 'Buyback', entityId: input.buybackId, action: 'UPDATE', actorId: actor.id,
      summary: `${actor.name} charged an extension fee on ${loan.customerName}'s buy-back`,
    })
    return id
  })
}

/**
 * Record that a buy-back is going round again.
 *
 * Alex: "it should automatically renew but if we know sooner we should also
 * be able to click a button."
 *
 * And invoices it. Alex: "when we click the button to confirm an additional
 * month we can push it to sale as it's now been invoiced too on this
 * specific day."
 *
 * That is the thing the first version got wrong. It recorded the agreement
 * and left the billing to the monthly accrual, so a renewal put nothing in
 * the sales ledger and the money appeared weeks later on the anniversary —
 * which is not how the business works. The invoice goes out the day the
 * customer agrees, so the charge is raised that day and carries that date.
 *
 * It cannot double-bill. A month of interest is identified by its period
 * number, the unique index on (buyback_id, period_index) refuses a second
 * row for one, and the monthly accrual skips any period already raised. So
 * the charge this raises today is the same charge the accrual would have
 * raised on the anniversary — raised early and dated honestly, not an extra
 * one alongside it.
 */
export async function renewBuyback(
  input: {
    buybackId: string
    months?: number
    /** When they agreed, where that is not today. */
    agreedOn?: Date | null
    /** An extension fee, where one is charged for rolling on. */
    fee?: { amount: number; currency: CurrencyCode } | null
    note?: string | null
  },
  actor: SessionUser,
): Promise<{
  id: string
  newDueOn: Date
  /** Months of interest this renewal actually invoiced. */
  invoicedCount: number
  invoicedBase: number
  invoicedOn: Date
}> {
  const months = Math.trunc(input.months ?? 1)
  if (months < 1 || months > 24) {
    throw new ValidationError('Renew for between one and twenty-four months.', {
      months: 'One to twenty-four.',
    })
  }

  return withTransaction(async () => {
    const rows = await db.select().from(buybacks)
      .where(and(eq(buybacks.id, input.buybackId), isNull(buybacks.deletedAt))).limit(1)
    const loan = rows[0]
    if (!loan) throw new NotFoundError('Buy-back')
    /*
     * A redeemed or defaulted loan is finished. Renewing one would start it
     * billing again against watches that have gone back to the customer or
     * become ours, and neither is a thing anybody meant to do.
     */
    if (loan.status !== 'OPEN') {
      throw new ConflictError('That buy-back is closed. Only an open one can be renewed.')
    }

    /*
     * From the date it was already due, not from today.
     *
     * A loan due on the 14th that is renewed on the 2nd runs to the 14th of
     * next month. Counting from today would quietly give away the twelve
     * days between — and counting from today on a loan already past its date
     * would quietly take a fortnight back.
     */
    const from = loan.dueOn ?? dueDateFor(loan.startedOn, periodsElapsed(loan.startedOn, new Date()) + 1)
    const newDueOn = addMonths(from, months) ?? from

    const invoicedOn = input.agreedOn ?? new Date()

    /*
     * Which months these are.
     *
     * From whichever is further along: the months already earned, or the
     * last period already on the loan. Renewing twice in one month must not
     * re-raise a period that is already invoiced, and renewing a loan whose
     * accrual has run ahead must not go back and fill a gap behind it.
     */
    const raised = await db
      .select({ periodIndex: buybackCharges.periodIndex })
      .from(buybackCharges)
      .where(and(
        eq(buybackCharges.buybackId, loan.id),
        eq(buybackCharges.kind, 'INTEREST'),
        isNull(buybackCharges.voidedAt),
      ))
    const highest = raised.reduce(
      (top, row) => Math.max(top, row.periodIndex ?? 0), 0,
    )
    const lastBilled = Math.max(highest, periodsElapsed(loan.startedOn, invoicedOn, loan.closedOn))

    const invoiced: string[] = []
    for (let month = 1; month <= months; month += 1) {
      const period = lastBilled + month
      try {
        const chargeId = newId('bbc')
        await db.insert(buybackCharges).values({
          id: chargeId,
          buybackId: loan.id,
          kind: 'INTEREST',
          periodIndex: period,
          // The day it was invoiced, which is what puts it in the sales
          // ledger today rather than on an anniversary weeks away.
          dueOn: invoicedOn,
          // The figures as they stand now. A rate changed later moves
          // future months and never one already billed.
          amount: monthlyFor(loan.principalAmount, loan.rateBps),
          currency: loan.principalCurrency,
          fxRate: loan.principalFxRate,
          amountBase: loan.monthlyBase,
        })
        invoiced.push(chargeId)
      } catch (error) {
        // Already invoiced, by an accrual or by an earlier press of this
        // button. The index refusing it is the index doing its job.
        if (!isDuplicatePeriod(error)) throw error
      }
    }

    let chargeId: string | null = null
    if (input.fee && input.fee.amount > 0) {
      const rates = await getRateTable()
      const { base, fxRate } = inBase(input.fee.amount, input.fee.currency, rates)
      chargeId = newId('bbc')
      await db.insert(buybackCharges).values({
        id: chargeId,
        buybackId: loan.id,
        kind: 'EXTENSION',
        periodIndex: null,
        // Due when it was agreed, not when the extension ends: it is a fee
        // for extending, payable now, not another month of interest.
        dueOn: invoicedOn,
        amount: input.fee.amount,
        currency: input.fee.currency,
        fxRate,
        amountBase: base,
        notes: input.note?.trim() || null,
      })
    }

    const id = newId('bbr')
    await db.insert(buybackRenewals).values({
      id,
      buybackId: loan.id,
      agreedOn: invoicedOn,
      previousDueOn: loan.dueOn,
      newDueOn,
      months,
      chargeId,
      note: input.note?.trim() || null,
      recordedById: actor.id,
    })

    await db.update(buybacks)
      .set({ dueOn: newDueOn, updatedAt: new Date() })
      .where(eq(buybacks.id, loan.id))

    await recordAudit({
      entityType: 'Buyback',
      entityId: loan.id,
      action: 'UPDATE',
      actorId: actor.id,
      summary: `${actor.name} renewed ${loan.customerName}'s buy-back for `
        + `${months} ${months === 1 ? 'month' : 'months'}, to ${newDueOn.toISOString().slice(0, 10)}`,
    })

    /*
     * What was invoiced, so the confirmation can say it.
     *
     * "Updated but not showing in sales" was the question this answers:
     * somebody renewed a loan and went looking for the money. Now it is
     * there the moment they look, and the message says so with the figure.
     */
    return {
      id,
      newDueOn,
      invoicedCount: invoiced.length,
      invoicedBase: invoiced.length * loan.monthlyBase,
      invoicedOn,
    }
  })
}

/** The money for one charge is in. */
export async function markChargePaid(chargeId: string, actor: SessionUser): Promise<void> {
  const updated = await db.update(buybackCharges)
    .set({ paymentStatus: 'PAID', paidOn: new Date(), updatedAt: new Date() })
    .where(and(eq(buybackCharges.id, chargeId), isNull(buybackCharges.voidedAt)))
    .returning({ id: buybackCharges.id, buybackId: buybackCharges.buybackId })
  if (!updated[0]) throw new NotFoundError('Charge')

  await recordAudit({
    entityType: 'Buyback', entityId: updated[0].buybackId, action: 'UPDATE', actorId: actor.id,
    summary: `${actor.name} marked a buy-back charge paid`,
  })
}

/**
 * Void a charge.
 *
 * Voided rather than deleted, as a sale is: a month billed and then waived
 * is a fact, and the reports exclude it while the correction stays
 * explicable. Voiding also frees the month, so accrual will raise it again
 * if it genuinely was owed — which is what makes waiving a month and
 * re-billing it possible without touching the database by hand.
 */
export async function voidCharge(chargeId: string, reason: string, actor: SessionUser): Promise<void> {
  const updated = await db.update(buybackCharges)
    .set({ voidedAt: new Date(), voidedById: actor.id, voidReason: reason.trim() || null, updatedAt: new Date() })
    .where(and(eq(buybackCharges.id, chargeId), isNull(buybackCharges.voidedAt)))
    .returning({ id: buybackCharges.id, buybackId: buybackCharges.buybackId })
  if (!updated[0]) throw new NotFoundError('Charge')

  await recordAudit({
    entityType: 'Buyback', entityId: updated[0].buybackId, action: 'UPDATE', actorId: actor.id,
    summary: `${actor.name} voided a buy-back charge: ${reason.trim() || 'no reason given'}`,
  })
}

/* ================= closing one ================= */

/**
 * They paid the principal back and took their watches.
 *
 * The principal leaving again is not income, the same way advancing it was
 * not a cost: it is the same money coming home. Only the interest and the
 * fees were ever earnings.
 *
 * What redemption settles, and why it used to settle nothing:
 *
 *  - the month the loan is in. Accrual raises only whole months, so a loan
 *    closing mid-month left its last month unbilled, and a loan closing
 *    before its first anniversary left every month unbilled. See
 *    `periodsOnSettlement`.
 *  - the charges themselves. Redemption is the customer paying up and
 *    taking their watches back; a closed loan carrying unpaid interest
 *    describes money still owed by somebody who has settled and gone. Only
 *    a hand-pressed button had ever marked a charge paid, so every
 *    redeemed loan's interest sat pending for good — counted as billed by
 *    the reports and never as collected.
 *
 * Returns what it settled, so the screen can say so rather than leaving
 * somebody to notice a figure moved.
 */
export async function redeemBuyback(
  id: string,
  actor: SessionUser,
  when: Date = new Date(),
): Promise<{ raised: number; settledBase: number }> {
  return withTransaction(async () => {
    const rows = await db.select().from(buybacks)
      .where(and(eq(buybacks.id, id), isNull(buybacks.deletedAt))).limit(1)
    const loan = rows[0]
    if (!loan) throw new NotFoundError('Buy-back')
    if (loan.status !== 'OPEN') {
      throw new ValidationError('This buy-back is already closed.')
    }

    // Every whole month first, each dated on the anniversary it was earned.
    await accrueInterest(id, when)

    /*
     * Then the month being closed in, dated today.
     *
     * Today rather than its anniversary, which has not happened: the
     * charge is settled now, so it belongs in now's ledger. Renewal dates
     * its months the same way and for the same reason.
     */
    const owed = periodsOnSettlement(loan.startedOn, when)
    const already = await db.select({ periodIndex: buybackCharges.periodIndex })
      .from(buybackCharges)
      .where(and(
        eq(buybackCharges.buybackId, id),
        eq(buybackCharges.kind, 'INTEREST'),
        isNull(buybackCharges.voidedAt),
      ))
    const raisedPeriods = new Set(already.map((row) => row.periodIndex))

    let raised = 0
    for (let period = 1; period <= owed; period += 1) {
      if (raisedPeriods.has(period)) continue
      try {
        await db.insert(buybackCharges).values({
          id: newId('bbc'),
          buybackId: id,
          kind: 'INTEREST',
          periodIndex: period,
          dueOn: when,
          amount: monthlyFor(loan.principalAmount, loan.rateBps),
          currency: loan.principalCurrency,
          fxRate: loan.principalFxRate,
          amountBase: loan.monthlyBase,
        })
        raised += 1
      } catch (error) {
        // The unique index refused it, which is the index doing its job.
        if (!isDuplicatePeriod(error)) throw error
      }
    }

    /*
     * And everything outstanding is now paid.
     *
     * Voided charges are left alone: a month billed and then waived is not
     * a month collected, and writing it paid here would undo the waiver.
     */
    const settled = await db.update(buybackCharges)
      .set({ paymentStatus: 'PAID', paidOn: when, updatedAt: new Date() })
      .where(and(
        eq(buybackCharges.buybackId, id),
        isNull(buybackCharges.voidedAt),
        ne(buybackCharges.paymentStatus, 'PAID'),
      ))
      .returning({ amountBase: buybackCharges.amountBase })
    const settledBase = settled.reduce((sum, row) => sum + row.amountBase, 0)

    await db.update(buybacks)
      .set({ status: 'REDEEMED', closedOn: when, updatedAt: new Date() })
      .where(eq(buybacks.id, id))

    await recordAudit({
      entityType: 'Buyback', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `${actor.name} redeemed ${loan.customerName}'s buy-back`
        + `, settling ${owed} month${owed === 1 ? '' : 's'} of interest`,
    })

    return { raised, settledBase }
  })
}

/**
 * They did not redeem, so the watches are ours.
 *
 * Each one becomes a stock record costing its share of what we lent, which
 * is exactly what it cost us: the loan was the price of acquiring it, and
 * nothing else changed hands. From that moment it is ordinary stock — it
 * ages, it reaches the website, and the margin it eventually sells at is
 * measured against the money that bought it.
 *
 * The share is each item's own valuation where one was recorded, because
 * two watches securing one loan are rarely worth the same. Where none
 * were, the principal is split evenly and the rounding remainder lands on
 * the first, so the costs always add up to exactly what was lent rather
 * than to a fil more or less.
 */
export async function defaultBuyback(id: string, actor: SessionUser, when: Date = new Date()): Promise<string[]> {
  const { nextStockNo } = await import('../repositories/watch-repository')
  const { createOrFindBrand, createOrFindSupplier } = await import('./reference-service')
  const { watches, locations, userPreferences } = await import('../db/schema')

  const rows = await db.select().from(buybacks)
    .where(and(eq(buybacks.id, id), isNull(buybacks.deletedAt))).limit(1)
  const loan = rows[0]
  if (!loan) throw new NotFoundError('Buy-back')
  if (loan.status !== 'OPEN') throw new ValidationError('This buy-back is already closed.')

  const items = await db.select().from(buybackItems)
    .where(eq(buybackItems.buybackId, id)).orderBy(asc(buybackItems.createdAt))
  if (items.length === 0) throw new ValidationError('There is nothing securing this buy-back.')

  // Where the watches go. The same answer the intake form gives: the
  // person's own default location, or the first one on the list.
  const preference = await db.select({ locationId: userPreferences.defaultLocationId })
    .from(userPreferences).where(eq(userPreferences.userId, actor.id)).limit(1)
  let locationId = preference[0]?.locationId ?? null
  if (!locationId) {
    const first = await db.select({ id: locations.id }).from(locations)
      .where(isNull(locations.deletedAt)).orderBy(asc(locations.sortOrder)).limit(1)
    locationId = first[0]?.id ?? null
  }
  if (!locationId) {
    throw new ValidationError('Add a location before taking watches into stock.')
  }

  // Where they came from, on the stock record. The customer who pledged
  // them is the supplier of that watch in every sense the book means it.
  const supplier = await createOrFindSupplier(loan.customerName, actor)
  const costs = shareOut(loan.principalBase, items.map((item) => item.agreedBase ?? null))

  return withTransaction(async () => {
    const created: string[] = []
    for (const [index, item] of items.entries()) {
      const brand = await createOrFindBrand(item.brand?.trim() || 'Unknown', actor)
      const watchId = newId('wch')
      await db.insert(watches).values({
        id: watchId,
        stockNo: await nextStockNo(),
        brandId: brand.id,
        model: item.model?.trim() || item.description.trim(),
        serial: item.serial?.trim() || null,
        year: item.year ?? null,
        supplierId: supplier.id,
        purchaseDate: when,
        purchasePriceGbp: costs[index] ?? 0,
        locationId,
        status: 'IN_STOCK',
        createdById: actor.id,
        notes: `Taken into stock on a defaulted buy-back${loan.reference ? ` (${loan.reference})` : ''}.`,
      })
      await db.update(buybackItems).set({ watchId }).where(eq(buybackItems.id, item.id))
      created.push(watchId)
    }

    await db.update(buybacks)
      .set({ status: 'DEFAULTED', closedOn: when, updatedAt: new Date() })
      .where(eq(buybacks.id, id))

    await recordAudit({
      entityType: 'Buyback', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `${actor.name} defaulted ${loan.customerName}'s buy-back; ${created.length} watch(es) taken into stock`,
    })
    return created
  })
}

/**
 * Split one sum across several things, exactly.
 *
 * Weighted by each item's own valuation where there are any, evenly where
 * there are none. The remainder goes on the first rather than being
 * dropped, so the parts add up to the whole — a cost basis that is a fil
 * short of what was lent is a rounding error that never stops being
 * visible once it is in the ledger.
 */
export function shareOut(total: number, weights: Array<number | null>): number[] {
  const usable = weights.every((weight) => weight !== null && weight > 0)
    ? (weights as number[])
    : weights.map(() => 1)
  const sum = usable.reduce((a, b) => a + b, 0)
  if (sum <= 0) return weights.map(() => 0)

  const parts = usable.map((weight) => Math.floor((total * weight) / sum))
  const allocated = parts.reduce((a, b) => a + b, 0)
  parts[0] += total - allocated
  return parts
}

/* ================= reading them back ================= */

/** A charge is live unless it was voided. */
function liveCharge() {
  return isNull(buybackCharges.voidedAt)
}

export interface BuybackSummary {
  id: string
  reference: string | null
  customerId: string | null
  customerName: string
  principalAmount: number
  principalCurrency: CurrencyCode
  principalBase: number
  rateBps: number
  monthlyBase: number
  startedOn: Date
  dueOn: Date | null
  status: BuybackStatus
  closedOn: Date | null
  soldByName: string | null
  notes: string | null
  /** Interest and fees raised so far, and how much of it is in. */
  chargedBase: number
  paidBase: number
  items: number
  /*
   * What is coming, worked out rather than stored.
   *
   * The billing was always automatic and never said so, which is why it
   * looked as though nothing was happening: a loan showed what it had been
   * charged and left you to work out whether anything more was due. Saying
   * "next charge 14 December, 500.00" is the difference between trusting it
   * and going looking for a button to press.
   */
  nextChargeOn: Date | null
  nextChargeBase: number | null
  /** Months it has run past the date it was agreed to be redeemed on. */
  rolledPastDue: boolean
  renewals: number
  lastRenewedOn: Date | null
}

/**
 * Every buy-back, with its money alongside it.
 *
 * Accrual runs first, so the figures are right the moment the page loads
 * rather than right the last time somebody remembered to press something.
 */
export async function listBuybacks(status?: BuybackStatus[]): Promise<BuybackSummary[]> {
  await accrueAllOpen()

  const where = [isNull(buybacks.deletedAt)]
  if (status?.length) where.push(inArray(buybacks.status, status))

  const rows = await db
    .select({
      id: buybacks.id,
      reference: buybacks.reference,
      customerId: buybacks.customerId,
      customerName: buybacks.customerName,
      principalAmount: buybacks.principalAmount,
      principalCurrency: buybacks.principalCurrency,
      principalBase: buybacks.principalBase,
      rateBps: buybacks.rateBps,
      monthlyBase: buybacks.monthlyBase,
      startedOn: buybacks.startedOn,
      dueOn: buybacks.dueOn,
      status: buybacks.status,
      closedOn: buybacks.closedOn,
      soldByName: salesPeople.name,
      notes: buybacks.notes,
      chargedBase: sql<number>`(
        SELECT coalesce(sum(c.amount_base), 0) FROM buyback_charges c
        WHERE c.buyback_id = buybacks.id AND c.voided_at IS NULL
      )`.mapWith(Number),
      paidBase: sql<number>`(
        SELECT coalesce(sum(c.amount_base), 0) FROM buyback_charges c
        WHERE c.buyback_id = buybacks.id AND c.voided_at IS NULL
          AND c.payment_status = 'PAID'
      )`.mapWith(Number),
      items: sql<number>`(
        SELECT count(*) FROM buyback_items i WHERE i.buyback_id = buybacks.id
      )`.mapWith(Number),
      renewals: sql<number>`(
        SELECT count(*) FROM buyback_renewals r WHERE r.buyback_id = buybacks.id
      )`.mapWith(Number),
      lastRenewedOn: sql<Date | null>`(
        SELECT max(r.agreed_on) FROM buyback_renewals r WHERE r.buyback_id = buybacks.id
      )`,
    })
    .from(buybacks)
    .leftJoin(salesPeople, eq(salesPeople.id, buybacks.soldById))
    .where(and(...where))
    // Open first and oldest first within that: the one that has been
    // running longest is the one most likely to need chasing.
    .orderBy(asc(buybacks.status), asc(buybacks.startedOn))

  const now = new Date()
  return rows.map((row) => {
    const open = row.status === 'OPEN'
    /*
     * The month after the last one earned. Interest is in arrears, so the
     * next charge falls on the next anniversary — and on a closed loan
     * there is no next charge, however the arithmetic falls.
     */
    const next = periodsElapsed(row.startedOn, now, row.closedOn) + 1
    return {
      ...row,
      nextChargeOn: open ? dueDateFor(row.startedOn, next) : null,
      nextChargeBase: open ? row.monthlyBase : null,
      // Past the date it was agreed to be redeemed on, and still running.
      rolledPastDue: open && Boolean(row.dueOn) && row.dueOn! < now,
      lastRenewedOn: row.lastRenewedOn ? new Date(row.lastRenewedOn) : null,
    }
  }) as BuybackSummary[]
}

export interface BuybackCharge {
  id: string
  kind: BuybackChargeKind
  periodIndex: number | null
  dueOn: Date
  amount: number
  currency: CurrencyCode
  amountBase: number
  paymentStatus: string
  paidOn: Date | null
  notes: string | null
}

/** One loan, with what secures it and every charge on it. */
export async function getBuyback(id: string): Promise<{
  loan: BuybackSummary
  items: Array<typeof buybackItems.$inferSelect>
  charges: BuybackCharge[]
} | null> {
  await accrueInterest(id)

  const [loan] = await listBuybacks().then((all) => all.filter((row) => row.id === id))
  if (!loan) return null

  const [items, charges] = await Promise.all([
    db.select().from(buybackItems).where(eq(buybackItems.buybackId, id))
      .orderBy(asc(buybackItems.createdAt)),
    db.select({
      id: buybackCharges.id,
      invoiceNo: buybackCharges.invoiceNo,
      xeroSeenImportId: buybackCharges.xeroSeenImportId,
      kind: buybackCharges.kind,
      periodIndex: buybackCharges.periodIndex,
      dueOn: buybackCharges.dueOn,
      amount: buybackCharges.amount,
      currency: buybackCharges.currency,
      amountBase: buybackCharges.amountBase,
      paymentStatus: buybackCharges.paymentStatus,
      paidOn: buybackCharges.paidOn,
      notes: buybackCharges.notes,
    }).from(buybackCharges)
      .where(and(eq(buybackCharges.buybackId, id), liveCharge()))
      .orderBy(asc(buybackCharges.dueOn)),
  ])

  return { loan, items, charges: charges as BuybackCharge[] }
}

/**
 * What buy-backs earned in a window.
 *
 * Interest and fees only. The principal is not in here and never will be:
 * lending it is not a cost and getting it back is not income, so including
 * either would make a month look like a windfall or a disaster depending
 * on which way the money happened to move that week.
 */
export async function buybackTotals(from?: Date, to?: Date, soldById?: string): Promise<{
  paid: number
  pending: number
  total: number
  count: number
}> {
  const window = [liveCharge()]
  // See brokerageTotals: the cards answer for the rows under them.
  if (soldById) window.push(eq(buybacks.soldById, soldById))
  if (from) window.push(gte(buybackCharges.dueOn, from))
  if (to) window.push(lte(buybackCharges.dueOn, to))

  const [row] = await db
    .select({
      paid: sql<number>`coalesce(sum(${buybackCharges.amountBase}) filter (where ${buybackCharges.paymentStatus} = 'PAID'), 0)`,
      pending: sql<number>`coalesce(sum(${buybackCharges.amountBase}) filter (where ${buybackCharges.paymentStatus} <> 'PAID'), 0)`,
      count: sql<number>`count(*)`,
    })
    .from(buybackCharges)
    .innerJoin(buybacks, eq(buybacks.id, buybackCharges.buybackId))
    // Left: a loan with nobody filed against it is still a loan.
    .where(and(...window))

  const paid = Number(row?.paid ?? 0)
  const pending = Number(row?.pending ?? 0)
  return { paid, pending, total: paid + pending, count: Number(row?.count ?? 0) }
}

/** What is still out on loan: capital lent that has not come back. */
export async function principalOutstanding(): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${buybacks.principalBase}), 0)` })
    .from(buybacks)
    .where(and(eq(buybacks.status, 'OPEN'), isNull(buybacks.deletedAt)))
  return Number(row?.total ?? 0)
}

/** Buy-back earnings by the person who wrote the loan. */
export async function buybackByPerson(from?: Date, to?: Date): Promise<
  Array<{ soldById: string | null; name: string; total: number; count: number }>
> {
  const window = [liveCharge()]
  if (from) window.push(gte(buybackCharges.dueOn, from))
  if (to) window.push(lte(buybackCharges.dueOn, to))

  const rows = await db
    .select({
      soldById: buybacks.soldById,
      name: salesPeople.name,
      total: sql<number>`coalesce(sum(${buybackCharges.amountBase}), 0)`,
      count: sql<number>`count(*)`,
    })
    .from(buybackCharges)
    .innerJoin(buybacks, eq(buybacks.id, buybackCharges.buybackId))
    .leftJoin(salesPeople, eq(salesPeople.id, buybacks.soldById))
    .where(and(isNull(buybacks.deletedAt), ...window))
    .groupBy(buybacks.soldById, salesPeople.name)

  return rows.map((row) => ({
    soldById: row.soldById,
    name: row.name ?? 'Not recorded',
    total: Number(row.total),
    count: Number(row.count),
  }))
}

/**
 * Charges as rows for the sales ledger.
 *
 * Buy-back income sits in the one list with sales and commissions, because
 * that is how the month's earnings are thought about — asking somebody to
 * look in three places and add up is how a figure gets missed.
 */
export async function listBuybackCharges(from?: Date, to?: Date, cap = 2000, soldById?: string): Promise<Array<{
  id: string
  buybackId: string
  kind: BuybackChargeKind
  periodIndex: number | null
  dueOn: Date
  amount: number
  currency: CurrencyCode
  amountBase: number
  paymentStatus: string
  /** When it was settled, where it has been. */
  paidOn: Date | null
  /** Its own Xero invoice, not the loan's. */
  invoiceNo: string | null
  xeroSeenImportId: string | null
  reference: string | null
  /** The account's name, or what was typed where there is no account. */
  customerName: string | null
  /** The account the loan is against, so the ledger can open it. */
  customerId: string | null
  soldByName: string | null
}>> {
  await accrueAllOpen()

  const window = [liveCharge(), isNull(buybacks.deletedAt)]
  if (from) window.push(gte(buybackCharges.dueOn, from))
  if (to) window.push(lte(buybackCharges.dueOn, to))
  // One person's charges, so the ledger can answer the sales-by-person
  // report's own question. See listBrokerages for the same addition.
  if (soldById) window.push(eq(buybacks.soldById, soldById))

  const rows = await db
    .select({
      id: buybackCharges.id,
      buybackId: buybackCharges.buybackId,
      kind: buybackCharges.kind,
      periodIndex: buybackCharges.periodIndex,
      dueOn: buybackCharges.dueOn,
      amount: buybackCharges.amount,
      currency: buybackCharges.currency,
      amountBase: buybackCharges.amountBase,
      paymentStatus: buybackCharges.paymentStatus,
      // Redemption settles every outstanding charge on the loan, so this
      // is no longer only set by somebody pressing the button on one.
      paidOn: buybackCharges.paidOn,
      // The charge's own Xero invoice, and which import accounted for it.
      // Both were declared on the return type above and never selected,
      // so they arrived undefined: the ledger showed "—" for a charge
      // that had an invoice number, and called it "Not in Xero" when an
      // import had just accounted for it.
      invoiceNo: buybackCharges.invoiceNo,
      xeroSeenImportId: buybackCharges.xeroSeenImportId,
      reference: buybacks.reference,
      // The account's name where the loan is filed against one, by the
      // same rule the other two ledgers use.
      customerName: buyerName(buybacks.customerName),
      // Same reason: the ledger prints this name and had nothing to open.
      customerId: buybacks.customerId,
      soldByName: salesPeople.name,
    })
    .from(buybackCharges)
    .innerJoin(buybacks, eq(buybacks.id, buybackCharges.buybackId))
    .leftJoin(salesPeople, eq(salesPeople.id, buybacks.soldById))
    // The account whose name this row prints. Left, because a loan with
    // nobody filed against it is still a loan.
    .leftJoin(customers, eq(customers.id, buybacks.customerId))
    .where(and(...window))
    .orderBy(desc(buybackCharges.dueOn))
    .limit(cap)

  /*
   * Returned unCAST, on purpose.
   *
   * This was `rows as Awaited<ReturnType<typeof listBuybackCharges>>`,
   * which is a cast to the function's own promise — so it asserted that
   * the query returns whatever the signature claims, whatever the query
   * actually selects. That turned a compile error into a runtime one: two
   * fields were added to the type, never added to the select, and nothing
   * said a word until a buy-back on the ledger was missing its invoice
   * number.
   *
   * Without it the compiler checks the two against each other, which is
   * the only thing that was ever going to catch this.
   */
  return rows
}

/** Buy-back earnings per person, with the name and the latest date. */
export async function buybackByPersonDetailed(from?: Date, to?: Date, onlyPersonId?: string): Promise<
  Array<{ personId: string | null; personName: string | null; count: number; total: number; lastAt: Date | null }>
> {
  const window = [liveCharge(), isNull(buybacks.deletedAt)]
  if (from) window.push(gte(buybackCharges.dueOn, from))
  if (to) window.push(lte(buybackCharges.dueOn, to))
  if (onlyPersonId) window.push(eq(buybacks.soldById, onlyPersonId))

  const rows = await db
    .select({
      personId: buybacks.soldById,
      personName: salesPeople.name,
      count: sql<number>`count(*)`,
      total: sql<number>`coalesce(sum(${buybackCharges.amountBase}), 0)`,
      lastAt: sql<Date | null>`max(${buybackCharges.dueOn})`,
    })
    .from(buybackCharges)
    .innerJoin(buybacks, eq(buybacks.id, buybackCharges.buybackId))
    .leftJoin(salesPeople, eq(salesPeople.id, buybacks.soldById))
    // The account whose name this row prints. Left, because a loan with
    // nobody filed against it is still a loan.
    .leftJoin(customers, eq(customers.id, buybacks.customerId))
    .where(and(...window))
    .groupBy(buybacks.soldById, salesPeople.name)

  return rows.map((row) => ({
    personId: row.personId,
    personName: row.personName,
    count: Number(row.count),
    total: Number(row.total),
    lastAt: row.lastAt ? new Date(row.lastAt) : null,
  }))
}
