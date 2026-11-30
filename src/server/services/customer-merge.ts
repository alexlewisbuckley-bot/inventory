import { and, eq, isNull, sql } from 'drizzle-orm'
import { db, withTransaction } from '../db/client'
import { customers } from '../db/schema'
import { recordAudit } from './audit'
import { ConflictError, NotFoundError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import type { SessionUser } from '../auth/session'

/**
 * Putting two records of the same person back together.
 *
 * The book collects duplicates honestly: somebody is entered by phone in
 * the morning and by email in the afternoon, a company is typed with its
 * suffix once and without it the next time, and the matching rules refuse
 * — correctly — to guess across a name alone. The resolver's job is to
 * stop making new ones. This is the other half: a person deciding that two
 * records are one, and the system doing the moving.
 *
 * It is deliberately a human's decision. Nothing in here infers that two
 * customers are the same; it is told, and it carries out the consequence.
 */

/**
 * Every table that points at a customer, and how a merge moves it.
 *
 * Written out rather than discovered at runtime, because a merge that
 * quietly skips a table leaves a customer who cannot be deleted and a
 * history split across two records — and the failure is invisible until
 * somebody goes looking for a sale that isn't there.
 *
 * `collides` marks the tables where the same row can already exist on
 * both sides. A customer's brand interests are keyed on (customer, brand),
 * so moving "likes Rolex" onto somebody who already likes Rolex is a
 * primary key violation rather than a merge.
 */
export const MOVES: Array<{
  table: string
  /** What one of them is called, and what several are. */
  one: string
  many: string
  collides?: boolean
}> = [
  { table: 'sales', one: 'sale', many: 'sales' },
  { table: 'brokerages', one: 'brokered deal', many: 'brokered deals' },
  { table: 'buybacks', one: 'buy-back', many: 'buy-backs' },
  { table: 'watch_purchases', one: 'purchase', many: 'purchases' },
  { table: 'deals', one: 'deal', many: 'deals' },
  { table: 'offers', one: 'offer', many: 'offers' },
  { table: 'watch_requests', one: 'wanted item', many: 'wanted items' },
  { table: 'activities', one: 'activity entry', many: 'activity entries' },
  { table: 'tasks', one: 'task', many: 'tasks' },
  { table: 'supplier_documents', one: 'document', many: 'documents' },
  { table: 'customer_aliases', one: 'Xero name match', many: 'Xero name matches' },
  { table: 'wallet_counterparties', one: 'wallet counterparty', many: 'wallet counterparties' },
  { table: 'customer_brands', one: 'brand interest', many: 'brand interests', collides: true },
]

export interface MergeSide {
  id: string
  reference: string
  name: string
  company: string | null
  email: string | null
  phone: string | null
  idNumber: string | null
  customerType: string
  createdAt: Date
}

export interface MergePreview {
  keep: MergeSide
  lose: MergeSide
  /** What moves across, by name, so the person can see the size of it. */
  moving: Array<{ what: string; count: number }>
  /** Fields the loser would fill in on the keeper, which are never overwritten. */
  filling: Array<{ field: string; value: string }>
}

const SIDE = {
  id: customers.id,
  reference: customers.reference,
  firstName: customers.firstName,
  lastName: customers.lastName,
  company: customers.company,
  email: customers.email,
  phone: customers.phone,
  idNumber: customers.idNumber,
  customerType: customers.customerType,
  createdAt: customers.createdAt,
}

async function sideOf(id: string): Promise<MergeSide & { firstName: string; lastName: string }> {
  const [row] = await db.select(SIDE).from(customers)
    .where(and(eq(customers.id, id), isNull(customers.deletedAt))).limit(1)
  if (!row) throw new NotFoundError('Customer')
  return { ...row, name: `${row.firstName} ${row.lastName}`.trim() }
}

/**
 * The blanks one record can fill on the other.
 *
 * Only blanks. The whole reason there are two records is that each knows
 * something the other does not — one has the phone number, the other the
 * email — and a merge should end with both. What it must never do is
 * overwrite a value the surviving record already holds, because then the
 * merge is not a merge, it is a choice nobody was asked to make.
 */
export function fillable(
  keep: Record<string, unknown>,
  lose: Record<string, unknown>,
): Array<{ field: string; value: string }> {
  const fields = [
    'company', 'email', 'phone', 'altPhone', 'idNumber', 'idKind', 'idIssuer',
    'country', 'city', 'addressLine1', 'addressLine2', 'postcode', 'birthday',
    'language', 'notes', 'riskNotes',
  ]
  const out: Array<{ field: string; value: string }> = []
  for (const field of fields) {
    const held = keep[field]
    const offered = lose[field]
    if (held !== null && held !== undefined && String(held).trim() !== '') continue
    if (offered === null || offered === undefined || String(offered).trim() === '') continue
    out.push({ field, value: String(offered) })
  }
  return out
}

/** What a merge would do, before anybody commits to it. */
export async function mergePreview(keepId: string, loseId: string): Promise<MergePreview> {
  if (keepId === loseId) throw new ConflictError('That is the same customer twice.')

  const [keep, lose] = await Promise.all([sideOf(keepId), sideOf(loseId)])

  const moving: Array<{ what: string; count: number }> = []
  for (const move of MOVES) {
    const [row] = await db.execute(
      sql`select count(*)::int as n from ${sql.raw(move.table)} where customer_id = ${loseId}`,
    )
    const count = Number(row?.n ?? 0)
    // "1 deals" is the sort of thing that makes a screen look unfinished.
    if (count > 0) moving.push({ what: count === 1 ? move.one : move.many, count })
  }

  const [keepFull] = await db.select().from(customers).where(eq(customers.id, keepId)).limit(1)
  const [loseFull] = await db.select().from(customers).where(eq(customers.id, loseId)).limit(1)

  return { keep, lose, moving, filling: fillable(keepFull, loseFull) }
}

/**
 * Merge them, and say what moved.
 *
 * In one transaction, because a merge that stops halfway is worse than
 * one that never ran: the history would be split across a record that
 * still exists and one that no longer does.
 *
 * The record that loses is soft-deleted rather than destroyed. Its
 * reference — C-0042 — may be written on paper somewhere, and somebody
 * reading that paper in two years should be able to find out what happened
 * to it. So it stays, emptied of its history and pointing at the survivor.
 */
export async function mergeCustomers(
  keepId: string,
  loseId: string,
  actor: SessionUser,
): Promise<{ moved: number; keepReference: string; loseReference: string }> {
  if (keepId === loseId) throw new ConflictError('That is the same customer twice.')

  const [keep, lose] = await Promise.all([sideOf(keepId), sideOf(loseId)])

  let moved = 0
  await withTransaction(async () => {
    for (const move of MOVES) {
      if (move.collides) {
        /*
         * Move what does not collide, then drop the rest.
         *
         * The alternative — ON CONFLICT DO NOTHING on an UPDATE — is not
         * something Postgres offers, so the row that would collide is
         * deleted instead. It is not lost: the surviving customer already
         * has exactly that row, which is what "collides" means.
         */
        const result = await db.execute(sql`
          update ${sql.raw(move.table)} as t set customer_id = ${keepId}
          where t.customer_id = ${loseId}
            and not exists (
              select 1 from ${sql.raw(move.table)} as k
              where k.customer_id = ${keepId} and k.brand_id = t.brand_id
            )`)
        moved += result.count ?? 0
        await db.execute(
          sql`delete from ${sql.raw(move.table)} where customer_id = ${loseId}`,
        )
        continue
      }

      const result = await db.execute(
        sql`update ${sql.raw(move.table)} set customer_id = ${keepId} where customer_id = ${loseId}`,
      )
      moved += result.count ?? 0
    }

    const [keepFull] = await db.select().from(customers).where(eq(customers.id, keepId)).limit(1)
    const [loseFull] = await db.select().from(customers).where(eq(customers.id, loseId)).limit(1)
    const fills = fillable(keepFull, loseFull)

    const patch: Record<string, unknown> = { updatedAt: new Date() }
    for (const fill of fills) patch[fill.field] = (loseFull as Record<string, unknown>)[fill.field]

    /*
     * Trade survives a merge. If either record was a trade account then
     * the person buys on trade terms, and the merge is not the moment to
     * take that away.
     */
    if (keep.customerType !== 'TRADE' && lose.customerType === 'TRADE') {
      patch.customerType = 'TRADE'
    }

    /*
     * The old reference, written on the record that kept it.
     *
     * Somebody holding an invoice that says C-0042 has to be able to find
     * out where C-0042 went, and the deleted record is not what the
     * Customers screen shows them.
     */
    const trail = `Merged in ${lose.reference}${lose.name ? ` (${lose.name})` : ''}.`
    const notes = String(patch.notes ?? keepFull.notes ?? '').trim()
    patch.notes = notes ? `${notes}\n${trail}` : trail

    await db.update(customers).set(patch).where(eq(customers.id, keepId))

    await db.update(customers).set({
      deletedAt: new Date(),
      updatedAt: new Date(),
      // Said on the record itself, so the reason survives the audit log.
      notes: `Merged into ${keep.reference}${keep.name ? ` (${keep.name})` : ''}.`,
    }).where(eq(customers.id, loseId))
  })

  await recordAudit({
    entityType: 'Customer', entityId: keepId, action: 'UPDATE', actorId: actor.id,
    summary: `${lose.reference} merged into this record, moving ${moved} linked record${moved === 1 ? '' : 's'}`,
  })
  await recordAudit({
    entityType: 'Customer', entityId: loseId, action: 'DELETE', actorId: actor.id,
    summary: `Merged into ${keep.reference}`,
  })

  logger.info('customers merged', { keepId, loseId, moved, actorId: actor.id })
  return { moved, keepReference: keep.reference, loseReference: lose.reference }
}
