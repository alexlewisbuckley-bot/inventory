import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm'
import { db, withTransaction } from '../db/client'
import { customers, suppliers } from '../db/schema'
import { recordAudit } from './audit'
import { newId } from '@/lib/ids'
import { NotFoundError, ValidationError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { fillCustomerBlanks, linkCustomer } from './customer-book'
import type { SessionUser } from '../auth/session'

/**
 * Where a watch came from, when that is not always a company.
 *
 * `watches.supplierId` is NOT NULL and means "where this watch came
 * from", so every watch has to name one. That was fine while every watch
 * was bought from the trade. It stopped being fine the moment the
 * business started buying over the counter: the only way to add such a
 * watch was to invent a supplier called "Daniel Buckley", and the supplier
 * list — which is a list of businesses the firm trades with — filled up
 * with private individuals.
 *
 * Alex: "supplier has now linked several cases of retail customers to
 * suppliers which is B2B, we need to consider this the same way we have
 * the purchases tab and to have options for both supplier (B2B) and also
 * retail (B2C customers)."
 *
 * So buying is one question asked two ways. From the trade, the answer is
 * a supplier and there is nothing else to record. From a person, the
 * answer is a customer — which is where this system already keeps a
 * person — and the supplier row behind it is bookkeeping, created here,
 * marked as what it is, and tied to the customer so the two can never
 * drift apart.
 *
 * The type already existed and nothing had ever set it. PRIVATE_SELLER has
 * been in the enum since the beginning; every supplier in the book reads
 * UNKNOWN.
 */

export type SourceKind = 'TRADE' | 'RETAIL'

export interface SourceInput {
  kind: SourceKind
  /** Trade: the supplier picked from the list. */
  supplierId?: string | null
  /** Retail: an account already in the book, picked rather than typed. */
  customerId?: string | null
  /** Retail: what was typed, when they are not in the book yet. */
  customerFirstName?: string | null
  customerLastName?: string | null
  customerEmail?: string | null
  customerPhone?: string | null
  customerAddressLine1?: string | null
  customerCity?: string | null
  customerCountry?: string | null
}

export interface Source {
  /** What goes on the watch, always. */
  supplierId: string
  /** The person, where the watch came from one. */
  customerId: string | null
}

/**
 * The supplier row standing behind a private seller.
 *
 * One per customer, reused. The alternative — matching on the name every
 * time, which is what the purchase screen did — makes a second row the
 * first time somebody's name is typed differently, and then the book has
 * two suppliers for one person again.
 *
 * Marked PRIVATE_SELLER so that every list of suppliers can tell the
 * difference between a business the firm trades with and a row that only
 * exists because a column is NOT NULL.
 */
export async function privateSellerFor(
  customerId: string,
  actor: SessionUser,
): Promise<string> {
  const [customer] = await db
    .select({
      id: customers.id,
      supplierId: customers.supplierId,
      firstName: customers.firstName,
      lastName: customers.lastName,
      company: customers.company,
      email: customers.email,
      phone: customers.phone,
      country: customers.country,
    })
    .from(customers)
    .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)))
    .limit(1)
  if (!customer) throw new NotFoundError('Customer')

  if (customer.supplierId) {
    const [existing] = await db.select({ id: suppliers.id }).from(suppliers)
      .where(and(eq(suppliers.id, customer.supplierId), isNull(suppliers.deletedAt))).limit(1)
    if (existing) return existing.id
  }

  const name = [customer.firstName, customer.lastName].filter(Boolean).join(' ').trim()
    || customer.company
    || 'Private seller'

  /*
   * A row of that name may already be there.
   *
   * Supplier names are unique, so inserting blindly turns an ordinary
   * purchase into a database constraint error on the screen — which is
   * what happens when somebody was entered as a supplier by hand before
   * this existed, or when their customer record was removed and the
   * supplier row behind it stayed. Adopting the row is also the right
   * answer: it is the same person, and the watches already point at it.
   */
  const [sameName] = await db.select({ id: suppliers.id }).from(suppliers)
    .where(and(eq(suppliers.name, name), isNull(suppliers.deletedAt))).limit(1)
  if (sameName) {
    await db.update(suppliers)
      .set({ entityType: 'PRIVATE_SELLER', updatedAt: new Date() })
      .where(eq(suppliers.id, sameName.id))
    await db.update(customers).set({ supplierId: sameName.id, updatedAt: new Date() })
      .where(eq(customers.id, customerId))
    return sameName.id
  }

  return withTransaction(async () => {
    const id = newId('sup')
    await db.insert(suppliers).values({
      id,
      name,
      entityType: 'PRIVATE_SELLER',
      // Carried over so the supplier row is not a name with nothing on it;
      // it is the same person and the same contact details.
      email: customer.email,
      phone: customer.phone,
      country: customer.country,
    })
    // Both ways, so neither can be found without the other.
    await db.update(customers).set({ supplierId: id, updatedAt: new Date() })
      .where(eq(customers.id, customerId))

    await recordAudit({
      entityType: 'Supplier', entityId: id, action: 'CREATE', actorId: actor.id,
      summary: `${name} recorded as a private seller, for stock bought from them`,
    })
    logger.info('private seller created', { supplierId: id, customerId })
    return id
  })
}

/**
 * Answer "where did this come from", whichever way it was asked.
 *
 * Returns the supplier the watch will carry and, where there was one, the
 * person behind it — so the caller can put both on the record and they
 * cannot drift apart.
 */
export async function resolveSource(input: SourceInput, actor: SessionUser): Promise<Source> {
  if (input.kind === 'TRADE') {
    const supplierId = input.supplierId?.trim()
    if (!supplierId) {
      throw new ValidationError('Choose a supplier.', { supplierId: 'Choose a supplier.' })
    }
    const [supplier] = await db.select({ id: suppliers.id }).from(suppliers)
      .where(and(eq(suppliers.id, supplierId), isNull(suppliers.deletedAt))).limit(1)
    if (!supplier) throw new NotFoundError('Supplier')
    return { supplierId: supplier.id, customerId: null }
  }

  /*
   * A person, found or opened through the same door as every other name
   * in this system. Picking them from the book is better than typing
   * them, but typing them must work: the watch is on the counter and the
   * person adding it should not have to go and make a customer first.
   */
  const customerId = input.customerId?.trim()
    || await linkCustomer({
      firstName: input.customerFirstName,
      lastName: input.customerLastName,
      email: input.customerEmail,
      phone: input.customerPhone,
      country: input.customerCountry,
      trade: false,
    }, actor)

  if (!customerId) {
    throw new ValidationError('Say who you bought it from.', {
      sellerLastName: 'Enter their name.',
    })
  }

  /*
   * What was typed, written onto their record — but only into blanks.
   *
   * Somebody picked from the book who now gives a phone number should end
   * up with that phone number on file. Somebody picked from the book who
   * leaves the boxes empty must not have their address erased, which is
   * what writing the whole form over the record would do. A blank here
   * means "not asked", exactly as it does on the purchase screen.
   */
  await fillCustomerBlanks(customerId, {
    email: input.customerEmail,
    phone: input.customerPhone,
    addressLine1: input.customerAddressLine1,
    city: input.customerCity,
    country: input.customerCountry,
  })

  return { supplierId: await privateSellerFor(customerId, actor), customerId }
}

/**
 * Suppliers that are really private individuals, misfiled as businesses.
 *
 * Every one of these was made because a watch had to name a supplier and
 * the only field on offer was a business. They are found by having stock
 * against them and a customer of the same name already in the book —
 * which is the evidence, not a guess about the shape of the name.
 */
export async function misfiledSuppliers(): Promise<Array<{
  supplierId: string
  supplierName: string
  customerId: string
  reference: string
  watches: number
}>> {
  const rows = await db.execute(sql`
    select s.id as supplier_id, s.name as supplier_name,
           c.id as customer_id, c.reference,
           (select count(*)::int from watches w where w.supplier_id = s.id) as watches
    from suppliers s
    join customers c
      on c.deleted_at is null
     and lower(trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, ''))) = lower(trim(s.name))
    where s.deleted_at is null
      and s.entity_type = 'UNKNOWN'
      and c.supplier_id is null
      and trim(s.name) <> ''
    order by s.name`)

  return rows.map((row) => ({
    supplierId: String(row.supplier_id),
    supplierName: String(row.supplier_name),
    customerId: String(row.customer_id),
    reference: String(row.reference),
    watches: Number(row.watches ?? 0),
  }))
}

/**
 * Mark them, and tie them to the person they are.
 *
 * Nothing is deleted and no stock moves: the supplier row stays exactly
 * where it is, because watches point at it. All that changes is that the
 * book now says what the row is, and which customer it belongs to — which
 * is enough to keep it out of the list of businesses to buy from.
 */
export async function markPrivateSellers(
  actor: SessionUser,
): Promise<{ marked: number }> {
  const found = await misfiledSuppliers()
  if (found.length === 0) return { marked: 0 }

  await withTransaction(async () => {
    for (const row of found) {
      await db.update(suppliers)
        .set({ entityType: 'PRIVATE_SELLER', updatedAt: new Date() })
        .where(eq(suppliers.id, row.supplierId))
      await db.update(customers)
        .set({ supplierId: row.supplierId, updatedAt: new Date() })
        .where(eq(customers.id, row.customerId))
    }
  })

  await recordAudit({
    entityType: 'Supplier', entityId: 'book', action: 'UPDATE', actorId: actor.id,
    summary: `${found.length} supplier${found.length === 1 ? '' : 's'} marked as private sellers`,
  })
  logger.info('private sellers marked', { marked: found.length, actorId: actor.id })
  return { marked: found.length }
}

/**
 * The two lists the intake and edit forms offer, in one place.
 *
 * They were written into the intake page and nowhere else, and the edit
 * page — which renders the same form — got an empty customer list and a
 * supplier list that still included private sellers. The choice rendered
 * on both screens and only worked on one, which is the exact failure that
 * putting a query in a page instead of behind a name produces.
 */
export async function tradeSuppliers(): Promise<Array<{ id: string; name: string }>> {
  return db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers)
    .where(and(isNull(suppliers.deletedAt), ne(suppliers.entityType, 'PRIVATE_SELLER')))
    .orderBy(asc(suppliers.name))
}

/**
 * The customer book, labelled the way the Customers screen labels it.
 *
 * A company on a customer record is the trading name and belongs on the
 * label, because "Harley Trend" and "Harley Trend · Trend Sourcing" are
 * how somebody tells two people apart in a dropdown.
 */
export async function pickableCustomers(): Promise<Array<{ id: string; name: string }>> {
  const rows = await db
    .select({
      id: customers.id,
      firstName: customers.firstName,
      lastName: customers.lastName,
      company: customers.company,
    })
    .from(customers)
    .where(isNull(customers.deletedAt))
    .orderBy(asc(customers.lastName), asc(customers.firstName))

  return rows.map((row) => {
    const person = `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim()
    const company = row.company?.trim()
    if (person && company && person !== company) return { id: row.id, name: `${person} · ${company}` }
    return { id: row.id, name: person || company || '—' }
  })
}
