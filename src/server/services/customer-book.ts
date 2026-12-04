import { and, eq, isNull, sql } from 'drizzle-orm'
import { db } from '../db/client'
import { customers } from '../db/schema'
import { recordAudit } from './audit'
import { logger } from '@/lib/logger'
import {
  companyKey, contradicts, emailKey, idKey, personKey, phoneKey, splitName,
} from '@/lib/customer-matching'
import type { SessionUser } from '@/server/auth/session'

/**
 * One door into the customer book, for every screen that names somebody.
 *
 * Before this, a sale, a brokered deal and a purchase each decided for
 * themselves whether the person in front of them was already in the book.
 * A purchase looked them up by identity document; a sale looked them up by
 * email and gave up if there wasn't one; a commission didn't look at all.
 * So the ledger filled with names that were only ever text — "Trend
 * Sourcing" in one row, "Trendsourcing Dubai" in another, and a dash where
 * somebody hadn't typed anything — and none of them had a customer page,
 * a history, or a second purchase to their name.
 *
 * Alex: "These customers should always be logged to somebody in the book
 * or created if new, if they are the same they should always be linked to
 * the same account."
 *
 * So: one resolver, one set of rules, used by all of them. A name that
 * reaches this is either matched to the account it belongs to or given
 * one.
 */

export interface BookDetails {
  /** An explicit pick from the book. Nothing beats being told. */
  customerId?: string | null
  firstName?: string | null
  lastName?: string | null
  /** A name typed into a single box, which is what most screens ask for. */
  fullName?: string | null
  company?: string | null
  email?: string | null
  phone?: string | null
  idNumber?: string | null
  country?: string | null
  /** The deal was struck on trade terms, so the account is a trade account. */
  trade?: boolean
}

/** The identity columns, which are all the matching needs to see. */
const IDENTITY = {
  id: customers.id,
  firstName: customers.firstName,
  lastName: customers.lastName,
  company: customers.company,
  email: customers.email,
  phone: customers.phone,
  idNumber: customers.idNumber,
  customerType: customers.customerType,
}

/** The names as this resolver will use them, whichever boxes were filled. */
function namesOf(details: BookDetails): { firstName: string; lastName: string } {
  const first = details.firstName?.trim() ?? ''
  const last = details.lastName?.trim() ?? ''
  if (first || last) return { firstName: first, lastName: last }
  return splitName(details.fullName)
}

/**
 * The account this person already has, if they have one.
 *
 * In order of how much a key can be trusted. An identity document is the
 * person; an email address is very nearly; a phone number is close enough
 * that a dealer would say yes. Those three link on their own.
 *
 * A company name links too, because a company's name is what a company is
 * — but only once the legal dress is off it, and never across places.
 *
 * A person's name comes last and never links alone: it has to survive
 * `contradicts`, and it has to be the only candidate. Two Davids with
 * nothing to tell them apart stay two Davids. Filing somebody twice can be
 * undone; merging two people's histories cannot, so the doubt breaks that
 * way.
 */
export async function findInBook(details: BookDetails): Promise<string | null> {
  if (details.customerId) return details.customerId

  const digits = idKey(details.idNumber)
  if (digits) {
    const [row] = await db.select({ id: customers.id }).from(customers)
      .where(and(
        isNull(customers.deletedAt),
        sql`regexp_replace(coalesce(${customers.idNumber}, ''), '\D', '', 'g') = ${digits}`,
      ))
      .limit(1)
    if (row) return row.id
  }

  const email = emailKey(details.email)
  if (email) {
    const [row] = await db.select({ id: customers.id }).from(customers)
      .where(and(isNull(customers.deletedAt), sql`lower(${customers.email}) = ${email}`))
      .limit(1)
    if (row) return row.id
  }

  const phone = phoneKey(details.phone)
  if (phone) {
    const [row] = await db.select({ id: customers.id }).from(customers)
      .where(and(
        isNull(customers.deletedAt),
        // The last nine digits, compared the same way both sides.
        sql`right(regexp_replace(coalesce(${customers.phone}, ''), '\D', '', 'g'), 9) = ${phone}`,
        sql`length(regexp_replace(coalesce(${customers.phone}, ''), '\D', '', 'g')) >= 7`,
      ))
      .limit(1)
    if (row) return row.id
  }

  const company = companyKey(details.company)
  if (company) {
    /*
     * Narrowed in SQL on the first word, finished in TypeScript.
     *
     * The suffix rule is a list of words, not an expression, and putting
     * it in SQL would mean maintaining it twice. The first word is enough
     * to make the candidate set small, and the real comparison then runs
     * on the key both sides agree on.
     */
    const firstWord = (details.company ?? '').toLowerCase().split(/[^a-z0-9]+/i).filter(Boolean)[0]
    if (firstWord) {
      const rows = await db.select(IDENTITY).from(customers)
        .where(and(
          isNull(customers.deletedAt),
          sql`lower(coalesce(${customers.company}, '')) like ${`${firstWord}%`}`,
        ))
        .limit(50)
      const hit = rows.find((row) => companyKey(row.company) === company)
      if (hit) return hit.id
    }
  }

  const { firstName, lastName } = namesOf(details)
  const person = personKey(firstName, lastName)
  if (person && lastName) {
    const rows = await db.select(IDENTITY).from(customers)
      .where(and(
        isNull(customers.deletedAt),
        sql`lower(${customers.lastName}) = ${lastName.toLowerCase()}`,
      ))
      .limit(50)
    const candidates = rows.filter((row) =>
      personKey(row.firstName, row.lastName) === person && !contradicts(details, row))
    // Exactly one, or it is a guess, and a guess here merges two people.
    if (candidates.length === 1) return candidates[0].id
    if (candidates.length > 1) {
      logger.info('customer name matched more than one account, left unlinked', {
        lastName: lastName.toLowerCase(), candidates: candidates.length,
      })
    }
  }

  return null
}

/**
 * Trade on the deal means trade on the account.
 *
 * Alex: "if marked as trade the customer should show as trade in the
 * customer book too." It only ever moves one way. Somebody who has once
 * bought on trade terms is a trade customer, and a later retail sale to
 * the same account — a watch for themselves rather than for stock — is not
 * a reason to demote them and lose the terms they buy on.
 */
export async function markTrade(customerId: string, actor: SessionUser): Promise<void> {
  const [existing] = await db.select({ customerType: customers.customerType })
    .from(customers).where(eq(customers.id, customerId)).limit(1)
  if (!existing || existing.customerType === 'TRADE') return

  await db.update(customers)
    .set({ customerType: 'TRADE', updatedAt: new Date() })
    .where(eq(customers.id, customerId))

  await recordAudit({
    entityType: 'Customer', entityId: customerId, action: 'UPDATE', actorId: actor.id,
    summary: 'Marked as a trade account, from a deal recorded on trade terms',
    changes: { customerType: { from: existing.customerType, to: 'TRADE' } },
  })
}

/**
 * The account for this deal: found, or opened.
 *
 * Returns null only when there is genuinely nobody to file — no name, no
 * company, nothing typed at all. That is the cash walk-in, and inventing
 * "Unnamed buyer" as a customer record would put a person in the book who
 * does not exist and can never be contacted.
 */
export async function linkCustomer(
  details: BookDetails,
  actor: SessionUser,
): Promise<string | null> {
  const { firstName, lastName } = namesOf(details)
  const company = details.company?.trim() ?? ''
  if (!firstName && !lastName && !company && !emailKey(details.email)) return null

  const found = await findInBook(details)
  if (found) {
    if (details.trade) await markTrade(found, actor)
    return found
  }

  const { createCustomer } = await import('./crm-service')
  const id = await createCustomer({
    /*
     * A company with nobody named on it is still an account, and it is
     * filed under its own name. This used to return null instead, which
     * is why every trade buyer in the ledger was text.
     */
    firstName,
    lastName: lastName || company,
    company: company || null,
    email: details.email?.trim() || null,
    phone: details.phone?.trim() || null,
    altPhone: null,
    country: details.country?.trim() || null,
    city: null,
    addressLine1: null,
    addressLine2: null,
    postcode: null,
    preferredChannel: 'EMAIL',
    tier: 'STANDARD',
    customerType: details.trade ? 'TRADE' : 'RETAIL',
    status: 'ACTIVE',
    paymentTerms: 'UNKNOWN',
    creditLimitGbp: null,
    vatNo: null,
    registrationNo: null,
    supplierId: null,
    leadSource: 'UNKNOWN',
    budgetMinGbp: null,
    budgetMaxGbp: null,
    birthday: null,
    idKind: null,
    idIssuer: null,
    idNumber: details.idNumber?.trim() || null,
    idExpiresOn: null,
    notes: null,
    riskNotes: null,
    marketingConsent: false,
    ownerId: null,
    // No watch interests expressed: they bought one, they did not ask for one.
    brandIds: [],
  }, actor)

  logger.info('customer opened from a deal', { customerId: id })
  return id
}

/**
 * Write what was just learned onto their record, into blanks only.
 *
 * Every screen that names a customer also collects things about them —
 * a phone number at the counter, an address for a delivery — and before
 * this, picking somebody from the book threw all of it away: the sale
 * knew the buyer's phone number and the buyer's record stayed empty.
 *
 * Only blanks, and only what was given. A form that does not ask for
 * somebody's address must not erase their address, and writing the whole
 * form over the record does exactly that for every field it has no box
 * for. A blank means "not asked", never "no longer true" — the same rule
 * the purchase screen has always followed.
 */
export async function fillCustomerBlanks(
  customerId: string,
  given: {
    email?: string | null
    phone?: string | null
    addressLine1?: string | null
    addressLine2?: string | null
    city?: string | null
    postcode?: string | null
    country?: string | null
    company?: string | null
    /*
     * Identification, which arrives the same way the rest of this does:
     * at the till, off a document somebody is holding. A customer already
     * in the book with no ID on file gets one the first time they buy
     * something and hand their card over — and, as with every other field
     * here, only where the record has nothing. An expiry already confirmed
     * by somebody is not overwritten by a reading of a photograph.
     */
    idKind?: string | null
    idNumber?: string | null
    idIssuer?: string | null
    idExpiresOn?: string | null
  },
): Promise<void> {
  const [existing] = await db.select().from(customers)
    .where(eq(customers.id, customerId)).limit(1)
  if (!existing) return

  const patch: Record<string, string> = {}
  for (const [field, value] of Object.entries(given)) {
    const offered = value?.trim()
    if (!offered) continue
    const held = (existing as Record<string, unknown>)[field]
    if (held !== null && held !== undefined && String(held).trim() !== '') continue
    patch[field] = offered
  }

  if (Object.keys(patch).length === 0) return
  await db.update(customers).set({ ...patch, updatedAt: new Date() })
    .where(eq(customers.id, customerId))
  logger.info('customer record completed from a deal', {
    customerId, fields: Object.keys(patch),
  })
}

/**
 * Names in the ledger that belong to nobody.
 *
 * Everything above stops the book filling with loose text from here on.
 * It does nothing for what is already there — the sales and brokered
 * deals recorded before any of this, which is most of them, and which is
 * what Alex was looking at when he said these should always be logged to
 * somebody.
 *
 * Counted rather than fixed on sight. Filing a few hundred deals creates
 * a few hundred customer records, and that is not something to do to
 * somebody's book because they happened to open a page.
 */
export async function unfiledDeals(): Promise<{ sales: number; commissions: number }> {
  const [sale] = await db.execute(sql`
    select count(*)::int as n from sales
    where deleted_at is null and customer_id is null
      and coalesce(nullif(trim(customer_name), ''), nullif(trim(customer_company), '')) is not null`)
  const [fee] = await db.execute(sql`
    select count(*)::int as n from brokerages
    where deleted_at is null and voided_at is null and customer_id is null
      and nullif(trim(sold_to), '') is not null`)
  return { sales: Number(sale?.n ?? 0), commissions: Number(fee?.n ?? 0) }
}

/**
 * File them, using the same rules a new deal goes through.
 *
 * Deliberately the same `linkCustomer`, not a SQL approximation of it.
 * Two sets of rules for who is who is how the book gets into this state
 * in the first place.
 *
 * Oldest first, so the account is opened by the earliest deal that names
 * the person and every later one finds it — which also makes the
 * customer's history start where it actually started.
 */
export async function fileUnfiledDeals(
  actor: SessionUser,
  limit = 500,
): Promise<{ filed: number; left: number }> {
  let filed = 0

  const saleRows = await db.execute(sql`
    select id, customer_name, customer_company, customer_email, customer_phone, customer_country, channel
    from sales
    where deleted_at is null and customer_id is null
      and coalesce(nullif(trim(customer_name), ''), nullif(trim(customer_company), '')) is not null
    order by sale_date asc limit ${limit}`)

  for (const row of saleRows) {
    const id = await linkCustomer({
      fullName: row.customer_name as string | null,
      company: row.customer_company as string | null,
      email: row.customer_email as string | null,
      phone: row.customer_phone as string | null,
      country: row.customer_country as string | null,
      trade: row.channel === 'TRADE',
    }, actor)
    if (!id) continue
    await db.execute(sql`update sales set customer_id = ${id} where id = ${row.id}`)
    filed += 1
  }

  const feeRows = await db.execute(sql`
    select id, sold_to from brokerages
    where deleted_at is null and voided_at is null and customer_id is null
      and nullif(trim(sold_to), '') is not null
    order by brokered_on asc limit ${limit}`)

  for (const row of feeRows) {
    const id = await linkCustomer({ fullName: row.sold_to as string, trade: true }, actor)
    if (!id) continue
    await db.execute(sql`update brokerages set customer_id = ${id} where id = ${row.id}`)
    filed += 1
  }

  const after = await unfiledDeals()
  const left = after.sales + after.commissions

  await recordAudit({
    entityType: 'Customer', entityId: 'book', action: 'UPDATE', actorId: actor.id,
    summary: `Filed ${filed} deal${filed === 1 ? '' : 's'} against customer records`,
  })
  logger.info('unfiled deals filed', { filed, left, actorId: actor.id })

  return { filed, left }
}
