import { and, asc, count, eq, isNull, sql } from 'drizzle-orm'
import { db, withTransaction } from '../db/client'
import { alias } from 'drizzle-orm/pg-core'
import { brands, locations, owners, sales, suppliers, users, watches } from '../db/schema'
import { recordAudit } from './audit'
import { diff } from '@/lib/diff'
import { newId, slugify } from '@/lib/ids'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors'
import type { SessionUser } from '../auth/session'
import type { z } from 'zod'
import type { supplierSchema, locationSchema, ownerSchema } from '@/lib/validation'

type SupplierInput = z.infer<typeof supplierSchema>
type LocationInput = z.infer<typeof locationSchema>
type OwnerInput = z.infer<typeof ownerSchema>

// --- Suppliers -------------------------------------------------------------

/** Supplier list with the trading history that makes the row useful. */
/** A handle on `users` for whoever accepted the director's identity document. */
const idChecker = alias(users, 'id_checker')

export async function listSuppliers() {
  return db
    .select({
      id: suppliers.id,
      name: suppliers.name,
      legalName: suppliers.legalName,
      entityType: suppliers.entityType,
      registrationNo: suppliers.registrationNo,
      vatNo: suppliers.vatNo,
      website: suppliers.website,
      contactName: suppliers.contactName,
      contactRole: suppliers.contactRole,
      contactEmail: suppliers.contactEmail,
      contactPhone: suppliers.contactPhone,
      addressLine1: suppliers.addressLine1,
      addressLine2: suppliers.addressLine2,
      city: suppliers.city,
      postcode: suppliers.postcode,
      country: suppliers.country,
      paymentTerms: suppliers.paymentTerms,
      defaultCurrency: suppliers.defaultCurrency,
      isActive: suppliers.isActive,
      notes: suppliers.notes,
      vatCheckStatus: suppliers.vatCheckStatus,
      vatCheckedAt: suppliers.vatCheckedAt,
      vatCheckName: suppliers.vatCheckName,
      vatCheckAddress: suppliers.vatCheckAddress,
      vatCheckReference: suppliers.vatCheckReference,
      vatCheckMessage: suppliers.vatCheckMessage,
      directorName: suppliers.directorName,
      directorRole: suppliers.directorRole,
      directorDob: suppliers.directorDob,
      idCheckStatus: suppliers.idCheckStatus,
      idCheckedAt: suppliers.idCheckedAt,
      idCheckNotes: suppliers.idCheckNotes,
      idDocumentExpiresOn: suppliers.idDocumentExpiresOn,
      idCheckedByName: idChecker.name,
      watchCount: count(watches.id),
      totalCostGbp: sql<number>`coalesce(sum(${watches.purchasePriceGbp}), 0)`,
      inStockCount: sql<number>`coalesce(sum(case when ${watches.status} in ('IN_STOCK','RESERVED','SALE_AGREED') then 1 else 0 end), 0)`,
      soldCount: sql<number>`coalesce(sum(case when ${watches.status} = 'SOLD' then 1 else 0 end), 0)`,
    })
    .from(suppliers)
    .leftJoin(watches, and(eq(watches.supplierId, suppliers.id), isNull(watches.deletedAt)))
    .leftJoin(idChecker, eq(idChecker.id, suppliers.idCheckedById))
    .where(isNull(suppliers.deletedAt))
    // The joined name has to be grouped too: Postgres only lets you select
    // ungrouped columns that hang off the grouped table's own primary key.
    .groupBy(suppliers.id, idChecker.name)
    .orderBy(suppliers.name)
}

export async function createSupplier(input: SupplierInput, actor: SessionUser): Promise<string> {
  return withTransaction(async () => {
    const clash = await db.select({ id: suppliers.id }).from(suppliers)
      .where(and(eq(suppliers.name, input.name), isNull(suppliers.deletedAt))).limit(1)
    if (clash[0]) throw new ConflictError('A supplier with that name already exists.', { name: 'Already in use.' })

    const id = newId('sup')
    await db.insert(suppliers).values({ id, ...input })
    await recordAudit({
      entityType: 'Supplier', entityId: id, action: 'CREATE', actorId: actor.id,
      summary: `Supplier ${input.name} added`,
    })
    return id
  })
}

export async function updateSupplier(id: string, input: Partial<SupplierInput>, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Supplier')

    await db.update(suppliers).set({ ...input, updatedAt: new Date() }).where(eq(suppliers.id, id))
    await recordAudit({
      entityType: 'Supplier', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `Supplier ${existing.name} updated`,
      changes: diff(existing, input, [
        'name', 'legalName', 'entityType', 'registrationNo', 'vatNo', 'website',
        'contactName', 'contactRole', 'contactEmail', 'contactPhone',
        'addressLine1', 'addressLine2', 'city', 'postcode', 'country',
        'directorName', 'directorRole', 'directorDob',
        'paymentTerms', 'defaultCurrency', 'notes', 'isActive',
      ]),
    })
  })
}

/**
 * Soft-delete a supplier.
 *
 * Refused while stock still references it — orphaning a watch's provenance
 * would break the audit chain the business depends on.
 */
export async function deleteSupplier(id: string, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Supplier')

    const held = await db.select({ value: count() }).from(watches)
      .where(and(eq(watches.supplierId, id), isNull(watches.deletedAt)))
    if (Number(held[0]?.value ?? 0) > 0) {
      throw new ValidationError(
        `${existing.name} still has ${held[0]!.value} watches against it. Deactivate the supplier instead of deleting it.`,
      )
    }

    await db.update(suppliers).set({ deletedAt: new Date() }).where(eq(suppliers.id, id))
    await recordAudit({
      entityType: 'Supplier', entityId: id, action: 'DELETE', actorId: actor.id,
      summary: `Supplier ${existing.name} deleted`,
    })
  })
}

// --- Locations -------------------------------------------------------------

/** Location list with live stock counts and capital held. */
export async function listLocations() {
  return db
    .select({
      id: locations.id,
      name: locations.name,
      type: locations.type,
      city: locations.city,
      country: locations.country,
      addressLine: locations.addressLine,
      notes: locations.notes,
      isActive: locations.isActive,
      publishToStorefront: locations.publishToStorefront,
      showInTradeCatalogue: locations.showInTradeCatalogue,
      isOnHand: locations.isOnHand,
      sortOrder: locations.sortOrder,
      watchCount: sql<number>`coalesce(sum(case when ${watches.status} in ('IN_STOCK','RESERVED','SALE_AGREED') then 1 else 0 end), 0)`,
      valueGbp: sql<number>`coalesce(sum(case when ${watches.status} in ('IN_STOCK','RESERVED','SALE_AGREED') then ${watches.purchasePriceGbp} else 0 end), 0)`,
    })
    .from(locations)
    .leftJoin(watches, and(eq(watches.locationId, locations.id), isNull(watches.deletedAt)))
    .where(isNull(locations.deletedAt))
    .groupBy(locations.id)
    .orderBy(locations.sortOrder)
}

export async function createLocation(input: LocationInput, actor: SessionUser): Promise<string> {
  return withTransaction(async () => {
    const slug = slugify(input.name)
    const clash = await db.select({ id: locations.id }).from(locations)
      .where(and(eq(locations.slug, slug), isNull(locations.deletedAt))).limit(1)
    if (clash[0]) throw new ConflictError('A location with that name already exists.', { name: 'Already in use.' })

    const highest = await db.select({ max: sql<number>`coalesce(max(${locations.sortOrder}), 0)` }).from(locations)
    const id = newId('loc')
    await db.insert(locations).values({ id, slug, sortOrder: Number(highest[0]?.max ?? 0) + 1, ...input })
    await recordAudit({
      entityType: 'Location', entityId: id, action: 'CREATE', actorId: actor.id,
      summary: `Location ${input.name} added`,
    })
    return id
  })
}

export async function updateLocation(id: string, input: Partial<LocationInput>, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(locations).where(eq(locations.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Location')

    const patch: Record<string, unknown> = { ...input, updatedAt: new Date() }
    if (input.name && input.name !== existing.name) patch.slug = slugify(input.name)

    await db.update(locations).set(patch).where(eq(locations.id, id))
    await recordAudit({
      entityType: 'Location', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `Location ${existing.name} updated`,
      // Both switches included: who may be shown the stock in a place is
      // exactly the sort of change somebody asks about afterwards, and a
      // change absent from the audit is a change nobody can account for.
      changes: diff(existing, input, [
        'name', 'type', 'addressLine', 'city', 'country', 'notes', 'isActive',
        'publishToStorefront', 'showInTradeCatalogue', 'isOnHand',
      ]),
    })
  })
}

/** Soft-delete a location. Refused while it still holds stock. */
export async function deleteLocation(id: string, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(locations).where(eq(locations.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Location')

    const held = await db.select({ value: count() }).from(watches)
      .where(and(eq(watches.locationId, id), isNull(watches.deletedAt)))
    if (Number(held[0]?.value ?? 0) > 0) {
      throw new ValidationError(
        `${existing.name} still holds ${held[0]!.value} watches. Move them elsewhere before deleting it.`,
      )
    }

    await db.update(locations).set({ deletedAt: new Date() }).where(eq(locations.id, id))
    await recordAudit({
      entityType: 'Location', entityId: id, action: 'DELETE', actorId: actor.id,
      summary: `Location ${existing.name} deleted`,
    })
  })
}

// --- Owners ----------------------------------------------------------------

/** Owner list with the stock each one holds and what it cost. */
export async function listOwners() {
  return db
    .select({
      id: owners.id,
      name: owners.name,
      type: owners.type,
      legalName: owners.legalName,
      registrationNo: owners.registrationNo,
      contactName: owners.contactName,
      contactEmail: owners.contactEmail,
      contactPhone: owners.contactPhone,
      notes: owners.notes,
      isActive: owners.isActive,
      sortOrder: owners.sortOrder,
      watchCount: sql<number>`coalesce(sum(case when ${watches.status} in ('IN_STOCK','RESERVED','SALE_AGREED') then 1 else 0 end), 0)`,
      valueGbp: sql<number>`coalesce(sum(case when ${watches.status} in ('IN_STOCK','RESERVED','SALE_AGREED') then ${watches.purchasePriceGbp} else 0 end), 0)`,
    })
    .from(owners)
    .leftJoin(watches, and(eq(watches.ownerId, owners.id), isNull(watches.deletedAt)))
    .where(isNull(owners.deletedAt))
    .groupBy(owners.id)
    .orderBy(owners.sortOrder)
}

/** How much stock has no owner recorded — the worklist, not an error. */
export async function countUnowned(): Promise<number> {
  const rows = await db.select({ value: count() }).from(watches)
    .where(and(isNull(watches.ownerId), isNull(watches.deletedAt)))
  return Number(rows[0]?.value ?? 0)
}

export async function createOwner(input: OwnerInput, actor: SessionUser): Promise<string> {
  return withTransaction(async () => {
    const slug = slugify(input.name)
    const clash = await db.select({ id: owners.id }).from(owners)
      .where(and(eq(owners.slug, slug), isNull(owners.deletedAt))).limit(1)
    if (clash[0]) throw new ConflictError('An owner with that name already exists.', { name: 'Already in use.' })

    const highest = await db.select({ max: sql<number>`coalesce(max(${owners.sortOrder}), 0)` }).from(owners)
    const id = newId('own')
    await db.insert(owners).values({ id, slug, sortOrder: Number(highest[0]?.max ?? 0) + 1, ...input })
    await recordAudit({
      entityType: 'Owner', entityId: id, action: 'CREATE', actorId: actor.id,
      summary: `Owner ${input.name} added`,
    })
    return id
  })
}

export async function updateOwner(id: string, input: Partial<OwnerInput>, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(owners).where(eq(owners.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Owner')

    const patch: Record<string, unknown> = { ...input, updatedAt: new Date() }
    if (input.name && input.name !== existing.name) patch.slug = slugify(input.name)

    await db.update(owners).set(patch).where(eq(owners.id, id))
    await recordAudit({
      entityType: 'Owner', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `Owner ${existing.name} updated`,
      changes: diff(existing, input, [
        'name', 'type', 'legalName', 'registrationNo',
        'contactName', 'contactEmail', 'contactPhone', 'notes', 'isActive',
      ]),
    })
  })
}

/**
 * Soft-delete an owner. Refused while stock is still recorded against them.
 *
 * Deleting anyway would leave watches pointing at a removed owner, which reads
 * on screen as unowned — the same as stock nobody has got to yet, and
 * indistinguishable from it afterwards.
 */
export async function deleteOwner(id: string, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(owners).where(eq(owners.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Owner')

    const held = await db.select({ value: count() }).from(watches)
      .where(and(eq(watches.ownerId, id), isNull(watches.deletedAt)))
    if (Number(held[0]?.value ?? 0) > 0) {
      throw new ValidationError(
        `${existing.name} still owns ${held[0]!.value} watches. Reassign them before deleting this owner.`,
      )
    }

    await db.update(owners).set({ deletedAt: new Date() }).where(eq(owners.id, id))
    await recordAudit({
      entityType: 'Owner', entityId: id, action: 'DELETE', actorId: actor.id,
      summary: `Owner ${existing.name} deleted`,
    })
  })
}

export { sales }

// --- Find-or-create, for inline creation from the watch form ---------------

/**
 * Return the brand with this name, creating it if absent.
 *
 * Matching is case-insensitive so "Rolex" typed twice with different casing
 * cannot split one brand into two.
 */
export async function createOrFindBrand(
  name: string,
  actor: SessionUser,
): Promise<{ id: string; name: string; created: boolean }> {
  const slug = slugify(name)
  const existing = await db.select({ id: brands.id, name: brands.name }).from(brands)
    .where(eq(brands.slug, slug)).limit(1)
  if (existing[0]) return { ...existing[0], created: false }

  return withTransaction(async () => {
    const id = newId('brd')
    await db.insert(brands).values({ id, name, slug })
    await recordAudit({
      entityType: 'Brand', entityId: id, action: 'CREATE', actorId: actor.id,
      summary: `Brand ${name} added`,
    })
    return { id, name, created: true }
  })
}

/** Return the supplier with this name, creating it if absent. */
export async function createOrFindSupplier(
  name: string,
  actor: SessionUser,
): Promise<{ id: string; name: string; created: boolean }> {
  /*
   * Matched without regard to case or surrounding space.
   *
   * Found by recording the same dealer twice on purpose: "Dad Dad
   * Watches" chosen from the book and "DAD DAD WATCHES" typed by hand
   * produced two supplier rows, with that dealer's stock and balances
   * split between them and nothing on any screen to say so. An exact
   * match is the right rule for a key and the wrong one for a name
   * somebody types, and this is the second kind.
   *
   * The name is still stored exactly as it was first given; only the
   * comparison is relaxed, so nobody's trading name gets rewritten by
   * the next person who types it in a hurry.
   */
  const wanted = name.trim()
  const existing = await db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers)
    .where(and(
      sql`lower(trim(${suppliers.name})) = lower(trim(${wanted}))`,
      isNull(suppliers.deletedAt),
    ))
    .limit(1)
  if (existing[0]) return { ...existing[0], created: false }

  return withTransaction(async () => {
    const id = newId('sup')
    await db.insert(suppliers).values({ id, name: wanted })
    await recordAudit({
      entityType: 'Supplier', entityId: id, action: 'CREATE', actorId: actor.id,
      summary: `Supplier ${wanted} added`,
    })
    return { id, name: wanted, created: true }
  })
}

/**
 * The people who sell, for a dropdown.
 *
 * Active ones only and in their own order: a leaver stops being offered
 * without their past sales vanishing from a report, which is the whole reason
 * the list carries `isActive` rather than being deleted from.
 */
export async function listSalesPeople(): Promise<Array<{ id: string; name: string }>> {
  const { salesPeople } = await import('../db/schema')
  return db
    .select({ id: salesPeople.id, name: salesPeople.name })
    .from(salesPeople)
    .where(and(eq(salesPeople.isActive, true), isNull(salesPeople.deletedAt)))
    .orderBy(asc(salesPeople.sortOrder), asc(salesPeople.name))
}

/**
 * The salesperson this account is, if it is one.
 *
 * The link is optional in both directions: plenty of people who sell have no
 * login, and plenty of logins — a bookkeeper, the owner's second account —
 * are nobody on the shop floor. A reader with no link sees an empty report
 * and a sentence saying why, which is a better answer than somebody else's
 * figures or a blank page.
 */
export async function salesPersonForUser(
  userId: string,
): Promise<{ id: string; name: string; retainer: number; commissionBps: number } | null> {
  const { salesPeople } = await import('../db/schema')
  const rows = await db
    .select({
      id: salesPeople.id,
      name: salesPeople.name,
      // Their own terms, so the page can show them what they have earned
      // against them. Nobody else's terms are read here.
      retainer: salesPeople.retainer,
      commissionBps: salesPeople.commissionBps,
    })
    .from(salesPeople)
    .where(and(
      eq(salesPeople.userId, userId),
      eq(salesPeople.isActive, true),
      isNull(salesPeople.deletedAt),
    ))
    .limit(1)
  return rows[0] ?? null
}

export interface SalesPersonInput {
  name: string
  userId: string | null
  isActive: boolean
  /** Base minor units, paid monthly whatever they sell. */
  retainer: number
  /** Their share above it, in basis points. */
  commissionBps: number
}

/** Every salesperson, active or not, with what they have sold. */
export async function listSalesPeopleAdmin() {
  const { salesPeople, sales, users } = await import('../db/schema')
  const { liveSale } = await import('../db/predicates')
  return db
    .select({
      id: salesPeople.id,
      name: salesPeople.name,
      isActive: salesPeople.isActive,
      retainer: salesPeople.retainer,
      commissionBps: salesPeople.commissionBps,
      sortOrder: salesPeople.sortOrder,
      userId: salesPeople.userId,
      userName: users.name,
      userEmail: users.email,
      soldCount: sql<number>`count(${sales.id})`,
    })
    .from(salesPeople)
    .leftJoin(users, eq(users.id, salesPeople.userId))
    .leftJoin(sales, and(eq(sales.soldById, salesPeople.id), liveSale()))
    .where(isNull(salesPeople.deletedAt))
    .groupBy(salesPeople.id, users.name, users.email)
    .orderBy(asc(salesPeople.sortOrder), asc(salesPeople.name))
}

/**
 * Add or rename somebody who sells.
 *
 * One account links to at most one salesperson, enforced here rather than by
 * a unique index so the message can say who it is already taken by — a
 * constraint violation surfacing as "duplicate key" is a dead end for
 * whoever is trying to do the linking.
 */
export async function saveSalesPerson(
  id: string | null, input: SalesPersonInput, actor: SessionUser,
): Promise<void> {
  const { salesPeople } = await import('../db/schema')
  const name = input.name.trim()
  if (!name) throw new ValidationError('A name is required.', { name: 'Enter a name.' })

  await withTransaction(async () => {
    if (input.userId) {
      const taken = await db.select({ id: salesPeople.id, name: salesPeople.name })
        .from(salesPeople)
        .where(and(eq(salesPeople.userId, input.userId), isNull(salesPeople.deletedAt)))
        .limit(1)
      if (taken[0] && taken[0].id !== id) {
        throw new ValidationError(`That account is already linked to ${taken[0].name}.`, {
          userId: `Already linked to ${taken[0].name}.`,
        })
      }
    }

    if (id) {
      const before = await db.select().from(salesPeople).where(eq(salesPeople.id, id)).limit(1)
      if (!before[0] || before[0].deletedAt) throw new NotFoundError('Salesperson')
      await db.update(salesPeople)
        .set({
          name, slug: slugify(name), userId: input.userId, isActive: input.isActive,
          retainer: input.retainer, commissionBps: input.commissionBps, updatedAt: new Date(),
        })
        .where(eq(salesPeople.id, id))
      await recordAudit({
        entityType: 'SalesPerson', entityId: id, action: 'UPDATE', actorId: actor.id,
        summary: `${before[0].name} updated`,
        changes: diff(
          before[0],
          { name, userId: input.userId, isActive: input.isActive, retainer: input.retainer, commissionBps: input.commissionBps },
          ['name', 'userId', 'isActive', 'retainer', 'commissionBps'],
        ),
      })
      return
    }

    // Appended rather than sorted in: the order is the order they were added,
    // which is the only order that means anything until somebody says
    // otherwise.
    const last = await db.select({ max: sql<number>`coalesce(max(${salesPeople.sortOrder}), 0)` }).from(salesPeople)
    const newIdent = newId('slp')
    await db.insert(salesPeople).values({
      id: newIdent,
      name,
      slug: slugify(name),
      userId: input.userId,
      isActive: input.isActive,
      retainer: input.retainer,
      commissionBps: input.commissionBps,
      sortOrder: Number(last[0]?.max ?? 0) + 10,
    })
    await recordAudit({
      entityType: 'SalesPerson', entityId: newIdent, action: 'CREATE', actorId: actor.id,
      summary: `${name} added to the sales team`,
    })
  })
}

/**
 * Remove somebody who has never sold anything.
 *
 * Anybody who has is deactivated instead, whatever was asked: deleting them
 * would orphan the attribution on every sale they closed, and a report that
 * silently loses a quarter's sales because somebody tidied up a leaver is
 * worse than a list with a name on it nobody uses.
 */
export async function deleteSalesPerson(id: string, actor: SessionUser): Promise<void> {
  const { salesPeople, sales } = await import('../db/schema')
  await withTransaction(async () => {
    const rows = await db.select().from(salesPeople).where(eq(salesPeople.id, id)).limit(1)
    const person = rows[0]
    if (!person || person.deletedAt) throw new NotFoundError('Salesperson')

    const sold = await db.select({ id: sales.id }).from(sales).where(eq(sales.soldById, id)).limit(1)
    if (sold[0]) {
      await db.update(salesPeople).set({ isActive: false, updatedAt: new Date() }).where(eq(salesPeople.id, id))
      await recordAudit({
        entityType: 'SalesPerson', entityId: id, action: 'UPDATE', actorId: actor.id,
        summary: `${person.name} deactivated — they have sales against them and cannot be deleted`,
      })
      return
    }

    await db.update(salesPeople).set({ deletedAt: new Date() }).where(eq(salesPeople.id, id))
    await recordAudit({
      entityType: 'SalesPerson', entityId: id, action: 'DELETE', actorId: actor.id,
      summary: `${person.name} removed from the sales team`,
    })
  })
}
