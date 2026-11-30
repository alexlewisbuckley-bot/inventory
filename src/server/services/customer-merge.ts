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
  /** Every record folding in, in the order they were picked. */
  loses: MergeSide[]
  /** What moves across, by name, so the person can see the size of it. */
  moving: Array<{ what: string; count: number }>
  /** Fields the loser would fill in on the keeper, which are never overwritten. */
  filling: Array<{ field: string; value: string }>
}

/**
 * An `in (...)` list, with every id its own bound parameter.
 *
 * Not `= any($1)`. Drizzle hands a JavaScript array to the driver as one
 * parameter and Postgres refuses it — "op ANY/ALL (array) requires array
 * on right side" — which typechecks perfectly and fails on the first real
 * merge. Found by running it against a database rather than by reading it.
 */
function idList(ids: string[]) {
  return sql.join(ids.map((id) => sql`${id}`), sql`, `)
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

/**
 * What a merge would do, before anybody commits to it.
 *
 * Several records can fold into one, because duplicates do not arrive in
 * pairs. A company gets entered twice and the person who works there a
 * third time, and being made to merge them two at a time means doing the
 * same careful reading twice and holding the result in your head.
 */
export async function mergePreview(keepId: string, loseIds: string[]): Promise<MergePreview> {
  if (loseIds.includes(keepId)) throw new ConflictError('That is the same customer twice.')
  if (loseIds.length === 0) throw new ConflictError('Nothing to merge in.')

  const keep = await sideOf(keepId)
  const loses = await Promise.all(loseIds.map(sideOf))

  /*
   * Counted per table across all of them, then named once.
   *
   * "3 sales" reads as the size of the job. Three lines each saying one
   * sale, one per record being folded in, does not.
   */
  const totals = new Map<string, number>()
  for (const move of MOVES) {
    const [row] = await db.execute(sql`
      select count(*)::int as n from ${sql.raw(move.table)}
      where customer_id in (${idList(loseIds)})`)
    const count = Number(row?.n ?? 0)
    if (count > 0) totals.set(move.table, count)
  }
  const moving = MOVES
    .filter((move) => totals.has(move.table))
    .map((move) => {
      const count = totals.get(move.table) as number
      // "1 deals" is the sort of thing that makes a screen look unfinished.
      return { what: count === 1 ? move.one : move.many, count }
    })

  const [keepFull] = await db.select().from(customers).where(eq(customers.id, keepId)).limit(1)
  const loseFulls = await Promise.all(loseIds.map(async (id) => {
    const [row] = await db.select().from(customers).where(eq(customers.id, id)).limit(1)
    return row
  }))

  return { keep, loses, moving, filling: fillableFrom(keepFull, loseFulls) }
}

/**
 * The blanks, filled from several records in the order given.
 *
 * First one to offer a value wins, and only for a field still blank. The
 * order is the order the records were picked, which is the only ordering
 * the person has expressed any opinion about.
 */
export function fillableFrom(
  keep: Record<string, unknown>,
  loses: Array<Record<string, unknown>>,
): Array<{ field: string; value: string }> {
  const filled: Record<string, unknown> = { ...keep }
  const out: Array<{ field: string; value: string }> = []
  for (const lose of loses) {
    for (const fill of fillable(filled, lose)) {
      out.push(fill)
      filled[fill.field] = fill.value
    }
  }
  return out
}

/**
 * Merge them, and say what moved.
 *
 * Several records into one, in a single transaction, because a merge that
 * stops halfway is worse than one that never ran: the history would be
 * split across records that still exist and ones that no longer do.
 *
 * The records that lose are soft-deleted rather than destroyed. Their
 * references — C-0031, C-0032 — may be written on paper somewhere, and
 * somebody reading that paper in two years should be able to find out
 * what happened to them. So they stay, emptied of their history and
 * pointing at the survivor.
 */
export async function mergeCustomers(
  keepId: string,
  loseIds: string[],
  actor: SessionUser,
): Promise<{ moved: number; merged: number; keepReference: string; loseReferences: string[] }> {
  if (loseIds.includes(keepId)) throw new ConflictError('That is the same customer twice.')
  if (loseIds.length === 0) throw new ConflictError('Nothing to merge in.')
  // The same record picked twice would be merged away and then looked for.
  if (new Set(loseIds).size !== loseIds.length) {
    throw new ConflictError('That is the same customer twice.')
  }

  const keep = await sideOf(keepId)
  const loses = await Promise.all(loseIds.map(sideOf))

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
         *
         * One record at a time, because two of the records folding in can
         * both like a brand the survivor does not — and moving them in one
         * statement would collide them with each other.
         */
        for (const loseId of loseIds) {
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
        }
        continue
      }

      const result = await db.execute(
        sql`update ${sql.raw(move.table)} set customer_id = ${keepId}
            where customer_id in (${idList(loseIds)})`,
      )
      moved += result.count ?? 0
    }

    const [keepFull] = await db.select().from(customers).where(eq(customers.id, keepId)).limit(1)
    const loseFulls = await Promise.all(loseIds.map(async (id) => {
      const [row] = await db.select().from(customers).where(eq(customers.id, id)).limit(1)
      return row
    }))
    const fills = fillableFrom(keepFull, loseFulls)

    const patch: Record<string, unknown> = { updatedAt: new Date() }
    for (const fill of fills) patch[fill.field] = fill.value

    /*
     * Trade survives a merge. If any record was a trade account then the
     * person buys on trade terms, and the merge is not the moment to take
     * that away.
     */
    if (keep.customerType !== 'TRADE' && loses.some((lose) => lose.customerType === 'TRADE')) {
      patch.customerType = 'TRADE'
    }

    /*
     * The old references, written on the record that kept them.
     *
     * Somebody holding an invoice that says C-0032 has to be able to find
     * out where C-0032 went, and the deleted record is not what the
     * Customers screen shows them.
     */
    const trail = loses
      .map((lose) => `Merged in ${lose.reference}${lose.name ? ` (${lose.name})` : ''}.`)
      .join('\n')
    const notes = String(patch.notes ?? keepFull.notes ?? '').trim()
    patch.notes = notes ? `${notes}\n${trail}` : trail

    await db.update(customers).set(patch).where(eq(customers.id, keepId))

    for (const lose of loses) {
      await db.update(customers).set({
        deletedAt: new Date(),
        updatedAt: new Date(),
        // Said on the record itself, so the reason survives the audit log.
        notes: `Merged into ${keep.reference}${keep.name ? ` (${keep.name})` : ''}.`,
      }).where(eq(customers.id, lose.id))
    }
  })

  await recordAudit({
    entityType: 'Customer', entityId: keepId, action: 'UPDATE', actorId: actor.id,
    summary: `${loses.map((l) => l.reference).join(', ')} merged into this record, `
      + `moving ${moved} linked record${moved === 1 ? '' : 's'}`,
  })
  for (const lose of loses) {
    await recordAudit({
      entityType: 'Customer', entityId: lose.id, action: 'DELETE', actorId: actor.id,
      summary: `Merged into ${keep.reference}`,
    })
  }

  logger.info('customers merged', { keepId, loseIds, moved, actorId: actor.id })
  return {
    moved,
    merged: loses.length,
    keepReference: keep.reference,
    loseReferences: loses.map((lose) => lose.reference),
  }
}
