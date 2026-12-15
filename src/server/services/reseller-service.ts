import { randomBytes } from 'node:crypto'
import { PUBLIC_IMAGE_SQL, publiclyVisibleImage } from '../db/predicates'
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { z } from 'zod'
import { db, withTransaction } from '../db/client'
import { brands, locations, resellerEnquiries, resellers, watchImages, watches } from '../db/schema'
import { recordAudit } from './audit'
import { diff } from '@/lib/diff'
import { newId, slugify } from '@/lib/ids'
import { checkDomain } from '@/lib/domains'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors'
import { fromBase, type RateTable } from '@/lib/currency'
import { sendMail } from './mailer'
import { parseNavLinks, type NavLink } from '@/lib/validation'
import type { resellerSchema } from '@/lib/validation'
import type { SessionUser } from '../auth/session'
import { hashPassword } from '../auth/password'

type ResellerInput = z.infer<typeof resellerSchema>

/**
 * The secret in the shop-window URL.
 *
 * 32 random characters from a 256-bit source. This is the whole of the access
 * control on a page that lists live stock, so it is generated the way a session
 * token is rather than derived from the reseller's name — a URL somebody can
 * guess from the company is not access control, it is an invitation.
 */
export function newPublicToken(): string {
  return randomBytes(24).toString('base64url')
}

/** Reseller list for the management page, with how much stock each can show. */
export async function listResellers() {
  const rows = await db
    .select({
      id: resellers.id,
      name: resellers.name,
      displayName: resellers.displayName,
      headline: resellers.headline,
      intro: resellers.intro,
      contactName: resellers.contactName,
      contactEmail: resellers.contactEmail,
      contactPhone: resellers.contactPhone,
      website: resellers.website,
      brandColor: resellers.brandColor,
      accentColor: resellers.accentColor,
      displayCurrency: resellers.displayCurrency,
      publicToken: resellers.publicToken,
      customDomain: resellers.customDomain,
      customDomainSeenAt: resellers.customDomainSeenAt,
      tradeToken: resellers.tradeToken,
      isActive: resellers.isActive,
      notes: resellers.notes,
      navLinks: resellers.navLinks,
      hasLogo: sql<boolean>`${resellers.logoData} is not null`,
      updatedAt: resellers.updatedAt,
    })
    .from(resellers)
    .where(isNull(resellers.deletedAt))
    .orderBy(asc(resellers.sortOrder))

  // One count for everybody rather than one query each: the number is the same
  // for every reseller, because they all see the same available stock.
  const available = await countAvailableStock()
  return rows.map((row) => ({ ...row, availableCount: available }))
}

/**
 * Stock a reseller may be shown, and may enquire about.
 *
 * In stock, not deleted, and held somewhere we actually sell from.
 *
 * The third condition is the one that was missing. "In transit" is not a
 * status — it is a location, and a watch in a courier's bag stays IN_STOCK
 * the whole way — so every one of these reads was offering pieces that are
 * not in the building. A shop window promising a watch nobody can show is
 * the same failure as offering a reserved one, which these queries already
 * took care to avoid.
 *
 * The switch is the location's own `publishToStorefront`, the same one the
 * Shopify sync reads, rather than a test on location type: transit is only
 * the case that got noticed, and a bonded warehouse or a piece away at
 * service asks the identical question. See sellableFrom() in shopify-map.
 *
 * Applied to the image and enquiry doors too, not just the listings. Those
 * are reachable with any id at all and defend themselves on their own
 * terms; a watch that has left the listing should not still serve its
 * photograph or accept an enquiry.
 */
function onOffer() {
  return [
    eq(watches.status, 'IN_STOCK'),
    isNull(watches.deletedAt),
    eq(locations.publishToStorefront, true),
    /*
     * And on the books here at all.
     *
     * Held-away stock is off every outward channel whatever its location's
     * own switches say, so three settings cannot drift into disagreeing —
     * which is exactly how Hong Kong ended up off the trade list and still
     * on the website. Alex: "These should not be shown on the website, in
     * trade acounts or to the sales staff only watches in the UAE active
     * should be within that."
     */
    eq(locations.isOnHand, true),
  ]
}

/** How many watches a shop window would show right now. */
export async function countAvailableStock(): Promise<number> {
  const rows = await db.select({ value: count() }).from(watches)
    .innerJoin(locations, eq(locations.id, watches.locationId))
    .where(and(...onOffer()))
  return Number(rows[0]?.value ?? 0)
}

export async function createReseller(input: ResellerInput, actor: SessionUser): Promise<string> {
  return withTransaction(async () => {
    const slug = slugify(input.name)
    const clash = await db.select({ id: resellers.id }).from(resellers)
      .where(and(eq(resellers.slug, slug), isNull(resellers.deletedAt))).limit(1)
    if (clash[0]) throw new ConflictError('A reseller with that name already exists.', { name: 'Already in use.' })

    // A deleted reseller keeps its row, and its slug with it. Uniqueness is
    // scoped to the living, but a database that has not had that change
    // applied yet would refuse this insert on an index rather than on the
    // check above — which reaches the user as a save that will not save, with
    // no way to work out that the name is being held by something they
    // deleted. Standing the old slug aside costs one statement and makes the
    // outcome the same either way.
    await db.update(resellers)
      .set({ slug: sql`${resellers.slug} || '-deleted-' || ${resellers.id}` })
      .where(and(eq(resellers.slug, slug), isNotNull(resellers.deletedAt)))

    const highest = await db.select({ max: sql<number>`coalesce(max(${resellers.sortOrder}), 0)` }).from(resellers)
    const id = newId('rsl')
    const { navLinks, ...rest } = input
    await db.insert(resellers).values({
      id,
      slug,
      publicToken: newPublicToken(),
      sortOrder: Number(highest[0]?.max ?? 0) + 1,
      createdById: actor.id,
      ...rest,
      // Serialised at the boundary: validated objects go in, a string is what
      // the column holds.
      navLinks: navLinks && navLinks.length > 0 ? JSON.stringify(navLinks) : null,
    })
    await recordAudit({
      entityType: 'Reseller', entityId: id, action: 'CREATE', actorId: actor.id,
      summary: `Reseller ${input.name} added`,
    })
    return id
  })
}

export async function updateReseller(id: string, input: Partial<ResellerInput>, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(resellers).where(eq(resellers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Reseller')

    const { navLinks, ...rest } = input
    const patch: Record<string, unknown> = { ...rest, updatedAt: new Date() }
    if (input.name && input.name !== existing.name) patch.slug = slugify(input.name)
    if (navLinks !== undefined) {
      patch.navLinks = navLinks.length > 0 ? JSON.stringify(navLinks) : null
    }

    await db.update(resellers).set(patch).where(eq(resellers.id, id))
    await recordAudit({
      entityType: 'Reseller', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `Reseller ${existing.name} updated`,
      // Compared against the patch rather than the input, so the navigation
      // reads as the string that was stored rather than as an object the
      // audit log cannot render.
      changes: diff(existing, patch, [
        'name', 'displayName', 'headline', 'intro', 'contactName', 'contactEmail',
        'contactPhone', 'website', 'brandColor', 'accentColor', 'displayCurrency',
        'navLinks', 'notes', 'isActive',
      ]),
    })
  })
}

/**
 * Issue a new shop-window link and invalidate the old one.
 *
 * The only way to take back a link that has been forwarded somewhere it should
 * not have been. Audited loudly, because it breaks a URL somebody else is
 * relying on and the reason wants to be findable later.
 */
export async function rotateResellerToken(id: string, actor: SessionUser): Promise<string> {
  return withTransaction(async () => {
    const rows = await db.select().from(resellers).where(eq(resellers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Reseller')

    const publicToken = newPublicToken()
    await db.update(resellers).set({ publicToken, updatedAt: new Date() }).where(eq(resellers.id, id))
    await recordAudit({
      entityType: 'Reseller', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `Reseller ${existing.name}: shop link reissued, the previous one stopped working`,
    })
    return publicToken
  })
}

/**
 * Point a hostname of the reseller's at their shop.
 *
 * Two halves, and only one of them is ours. This records the claim and refuses
 * the obvious mistakes — a hostname that is not one, one that is this
 * application's own, one already serving somebody else's stock. The other half
 * is the reseller's DNS and the platform's certificate, neither of which can be
 * done from here, so nothing is marked as working: the row waits until a
 * request actually arrives on that hostname, which is the only proof that
 * exists.
 *
 * Clearing it is immediate and total: the shop stops answering on that address
 * and reverts to the token link, which never stopped working.
 */
export async function setResellerDomain(
  id: string,
  raw: string,
  ourHosts: readonly string[],
  actor: SessionUser,
): Promise<string | null> {
  const checked = checkDomain(raw, ourHosts)
  if (!checked.ok) throw new ValidationError(checked.error ?? 'That domain cannot be used.', { customDomain: checked.error ?? '' })
  const domain = checked.value ?? null

  return withTransaction(async () => {
    const rows = await db.select().from(resellers).where(eq(resellers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Reseller')
    if ((existing.customDomain ?? null) === domain) return domain

    if (domain) {
      const clash = await db.select({ id: resellers.id, name: resellers.name })
        .from(resellers)
        .where(and(
          eq(sql`lower(${resellers.customDomain})`, domain),
          isNull(resellers.deletedAt),
        ))
        .limit(1)
      if (clash[0] && clash[0].id !== id) {
        throw new ConflictError(`${clash[0].name} is already using that domain.`, {
          customDomain: 'That domain is already pointed at another shop.',
        })
      }
    }

    await db.update(resellers)
      .set({
        customDomain: domain,
        // A new hostname has not been seen yet, whatever the old one had done.
        customDomainSeenAt: null,
        updatedAt: new Date(),
      })
      .where(eq(resellers.id, id))

    await recordAudit({
      entityType: 'Reseller', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: domain
        ? `Reseller ${existing.name}: shop pointed at ${domain}`
        : `Reseller ${existing.name}: custom domain removed, back to the token link`,
      changes: { customDomain: { from: existing.customDomain, to: domain } },
    })

    return domain
  })
}

export async function setResellerLogo(
  id: string,
  logo: { data: Buffer; mimeType: string } | null,
  actor: SessionUser,
): Promise<void> {
  const rows = await db.select({ name: resellers.name, deletedAt: resellers.deletedAt })
    .from(resellers).where(eq(resellers.id, id)).limit(1)
  const existing = rows[0]
  if (!existing || existing.deletedAt) throw new NotFoundError('Reseller')

  await db.update(resellers).set({
    logoData: logo?.data ?? null,
    logoMime: logo?.mimeType ?? null,
    logoByteSize: logo?.data.byteLength ?? null,
    updatedAt: new Date(),
  }).where(eq(resellers.id, id))

  await recordAudit({
    entityType: 'Reseller', entityId: id, action: 'UPDATE', actorId: actor.id,
    summary: `Reseller ${existing.name}: logo ${logo ? 'updated' : 'removed'}`,
  })
}

export async function getResellerLogo(id: string) {
  const rows = await db
    .select({ data: resellers.logoData, mime: resellers.logoMime })
    .from(resellers)
    .where(and(eq(resellers.id, id), isNull(resellers.deletedAt)))
    .limit(1)
  const row = rows[0]
  if (!row?.data || !row.mime) return null
  return { data: row.data, mimeType: row.mime }
}

export async function deleteReseller(id: string, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(resellers).where(eq(resellers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Reseller')

    // The name goes back into circulation with the row, rather than being
    // reserved by something nobody can see any more.
    await db.update(resellers)
      .set({
        deletedAt: new Date(),
        isActive: false,
        slug: `${existing.slug}-deleted-${existing.id}`,
      })
      .where(eq(resellers.id, id))
    await recordAudit({
      entityType: 'Reseller', entityId: id, action: 'DELETE', actorId: actor.id,
      summary: `Reseller ${existing.name} removed, and their shop link stopped working`,
    })
  })
}

/** What a shop window shows about one watch. */
export interface ShopWindowItem {
  id: string
  brandName: string
  model: string
  modelName: string | null
  year: number | null
  condition: string
  boxPapers: string
  productType: string
  /** In the reseller's display currency, minor units. Null when unpriced. */
  price: number | null
  imageId: string | null
  /** Every photograph, so the detail view can show more than the first. */
  imageIds: string[]
  caseSizeMm: number | null
  caseMaterial: string | null
  dial: string | null
  bracelet: string | null
  movement: string | null
  waterResistanceM: number | null
  description: string | null
}

export interface ShopWindow {
  reseller: {
    id: string
    name: string
    headline: string | null
    intro: string | null
    contactName: string | null
    contactEmail: string | null
    contactPhone: string | null
    website: string | null
    brandColor: string
    accentColor: string
    displayCurrency: string
    navLinks: NavLink[]
    hasLogo: boolean
  }
  items: ShopWindowItem[]
}

/**
 * The shop window behind one key.
 *
 * The key is the reseller's token, or a hostname of theirs pointed at this
 * deployment — the same shop reached two ways. Both are looked up in one
 * statement rather than two, because the page cannot know which it was given:
 * the route segment carries whichever the request arrived with.
 *
 * Deliberately not a filtered version of the inventory query. The columns a
 * customer may see are named here and nothing else is fetched, so cost, margin,
 * supplier, serial, location and owner cannot reach the page even by mistake —
 * not hidden in the markup, not present in a payload somebody can read. The
 * safest way to not leak a figure is to never select it.
 *
 * Returns null for an unknown, deleted or deactivated reseller, so a revoked
 * link is indistinguishable from one that never existed.
 */
export async function getShopWindow(key: string, rates: RateTable): Promise<ShopWindow | null> {
  // A token is 32 characters; a hostname is at least four and shaped like one.
  // Anything that is neither cannot match a row, and saying so here saves a
  // query on every stray request for a path under /s.
  const token = key ?? ''
  const domain = checkDomain(token)
  if (unusableKey(token)) return null

  const rows = await db
    .select({
      id: resellers.id,
      customDomain: resellers.customDomain,
      customDomainSeenAt: resellers.customDomainSeenAt,
      name: resellers.name,
      displayName: resellers.displayName,
      headline: resellers.headline,
      intro: resellers.intro,
      contactName: resellers.contactName,
      contactEmail: resellers.contactEmail,
      contactPhone: resellers.contactPhone,
      website: resellers.website,
      brandColor: resellers.brandColor,
      accentColor: resellers.accentColor,
      displayCurrency: resellers.displayCurrency,
      navLinks: resellers.navLinks,
      hasLogo: sql<boolean>`${resellers.logoData} is not null`,
    })
    .from(resellers)
    .where(and(
      matchesKey(token),
      eq(resellers.isActive, true),
      isNull(resellers.deletedAt),
    ))
    .limit(1)

  const reseller = rows[0]
  if (!reseller) return null

  // Proof that their DNS is right, which is otherwise not checkable from here:
  // a request on their hostname could not have arrived any other way. Stamped
  // once and never again, so this stays a read path.
  if (
    domain.value
    && reseller.customDomain?.toLowerCase() === domain.value
    && !reseller.customDomainSeenAt
  ) {
    await db.update(resellers)
      .set({ customDomainSeenAt: new Date() })
      .where(and(eq(resellers.id, reseller.id), isNull(resellers.customDomainSeenAt)))
  }

  const currency = reseller.displayCurrency

  const stock = await db
    .select({
      id: watches.id,
      brandName: brands.name,
      model: watches.model,
      modelName: watches.modelName,
      year: watches.year,
      condition: watches.condition,
      boxPapers: watches.boxPapers,
      productType: watches.productType,
      estSaleGbp: watches.estSaleGbp,
      caseSizeMm: watches.caseSizeMm,
      caseMaterial: watches.caseMaterial,
      dial: watches.dial,
      bracelet: watches.bracelet,
      movement: watches.movement,
      waterResistanceM: watches.waterResistanceM,
      description: watches.description,
      // Photographs of the watch only, in the order they were arranged. One
      // query rather than one per watch: a shop window is a page of them.
      //
      // The kind filter is the whole of the access control here. This asked
      // for every photograph a watch had, which is every kind: a reseller's
      // shop is a public page, and a warranty card carries a serial, a date
      // and a dealer's stamp. Trade photographs would have gone the same way
      // the moment they existed. A dealer's own pictures and a customer's
      // paperwork are both one `kind` away from a stranger's browser, so the
      // query names the one kind that is meant to be seen.
      imageIds: sql<string[]>`coalesce((
        SELECT array_agg(i.id ORDER BY i.sort_order, i.created_at)
        FROM watch_images i WHERE i.watch_id = watches.id AND ${PUBLIC_IMAGE_SQL}
      ), ARRAY[]::text[])`,
      imageId: sql<string | null>`(
        SELECT i.id FROM watch_images i
        WHERE i.watch_id = watches.id AND ${PUBLIC_IMAGE_SQL}
        ORDER BY i.sort_order, i.created_at
        LIMIT 1
      )`,
    })
    .from(watches)
    .innerJoin(brands, eq(brands.id, watches.brandId))
    .innerJoin(locations, eq(locations.id, watches.locationId))
    // Available means available. Reserved and sale-agreed stock is spoken for,
    // and showing it is how a reseller promises a customer a watch that is
    // already going to somebody else — as is a piece still in transit.
    .where(and(...onOffer()))
    .orderBy(asc(brands.name), asc(watches.model))

  return {
    reseller: {
      id: reseller.id,
      name: reseller.displayName || reseller.name,
      headline: reseller.headline,
      intro: reseller.intro,
      contactName: reseller.contactName,
      contactEmail: reseller.contactEmail,
      contactPhone: reseller.contactPhone,
      website: reseller.website,
      brandColor: reseller.brandColor,
      accentColor: reseller.accentColor,
      displayCurrency: currency,
      navLinks: parseNavLinks(reseller.navLinks),
      hasLogo: reseller.hasLogo,
    },
    items: stock.map((row) => ({
      id: row.id,
      brandName: row.brandName,
      model: row.model,
      modelName: row.modelName,
      year: row.year,
      condition: row.condition,
      boxPapers: row.boxPapers,
      productType: row.productType,
      price: row.estSaleGbp === null ? null : fromBase(row.estSaleGbp, currency, rates),
      imageId: row.imageId,
      imageIds: row.imageIds ?? [],
      caseSizeMm: row.caseSizeMm,
      caseMaterial: row.caseMaterial,
      dial: row.dial,
      bracelet: row.bracelet,
      movement: row.movement,
      waterResistanceM: row.waterResistanceM,
      description: row.description,
    })),
  }
}

/** Guard for logo uploads. */
export function assertLogoAcceptable(mimeType: string, byteSize: number): void {
  const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']
  if (!allowed.includes(mimeType)) {
    throw new ValidationError('A logo must be a PNG, JPEG, WebP or SVG file.')
  }
  if (byteSize > 2 * 1024 * 1024) {
    throw new ValidationError('That logo is larger than 2MB. Please use a smaller file.')
  }
}

/**
 * A photograph, for a shop window.
 *
 * The signed-in image route is not reachable from a public page, and pointing
 * one at the other would have made every stock photograph public. So this is a
 * separate door with its own lock: the token is checked again here, and the
 * image must belong to a watch that is actually on sale. An id alone opens
 * nothing, which matters because ids appear in the markup of the page.
 */
/**
 * Match a shop by whichever key the request carried.
 *
 * The page and both asset routes take the same segment, and after a reseller
 * points a hostname here that segment is a hostname on some requests and a
 * token on others — the browser uses whatever was in the address bar. Each of
 * the three asked only about the token, which is how a shop on a custom domain
 * would have rendered perfectly and shown not one photograph.
 */
function matchesKey(key: string) {
  const domain = checkDomain(key)
  return domain.value
    ? or(eq(resellers.publicToken, key), eq(sql`lower(${resellers.customDomain})`, domain.value))
    : eq(resellers.publicToken, key)
}

/** A key that could not match anything, so no query is worth making. */
function unusableKey(key: string): boolean {
  return (!key || key.length < 16) && !checkDomain(key ?? '').value
}

export async function getShopImage(key: string, imageId: string) {
  if (unusableKey(key) || !imageId) return null

  const rows = await db
    .select({ data: watchImages.data, mime: watchImages.mimeType, size: watchImages.byteSize })
    .from(watchImages)
    .innerJoin(watches, eq(watches.id, watchImages.watchId))
    .innerJoin(locations, eq(locations.id, watches.locationId))
    .innerJoin(resellers, and(
      matchesKey(key),
      eq(resellers.isActive, true),
      isNull(resellers.deletedAt),
    ))
    .where(and(
      eq(watchImages.id, imageId),
      // The listing only ever offers WATCH ids, but this door is reachable
      // with any id at all, so it refuses on its own terms rather than
      // trusting the page that linked to it.
      publiclyVisibleImage(['WATCH']),
      ...onOffer(),
    ))
    .limit(1)

  const row = rows[0]
  if (!row) return null
  return { data: row.data, mimeType: row.mime, byteSize: row.size }
}

/** The reseller's own logo, behind the same token as their page. */
export async function getShopLogo(key: string) {
  if (unusableKey(key)) return null
  const rows = await db
    .select({ data: resellers.logoData, mime: resellers.logoMime })
    .from(resellers)
    .where(and(
      matchesKey(key),
      eq(resellers.isActive, true),
      isNull(resellers.deletedAt),
    ))
    .limit(1)
  const row = rows[0]
  if (!row?.data || !row.mime) return null
  return { data: row.data, mimeType: row.mime }
}

/**
 * Record an enquiry, then try to deliver it.
 *
 * In that order, and deliberately. The row is the thing that must not be lost:
 * a customer who fills in a form has done their part, and whether a mail
 * provider is configured on this deployment is not their problem. The send is
 * attempted afterwards and its outcome written back, so an enquiry nobody
 * received is visible in the application rather than gone.
 *
 * The token is checked here rather than trusted from the caller: this is the
 * one write in the application reachable without a session.
 */
export async function recordEnquiry(
  token: string,
  watchId: string,
  input: { name: string; email: string; phone: string | null; message: string | null },
): Promise<{ ok: boolean; delivered: boolean }> {
  if (!token || token.length < 16) return { ok: false, delivered: false }

  const rows = await db
    .select({
      id: resellers.id,
      name: resellers.name,
      displayName: resellers.displayName,
      contactEmail: resellers.contactEmail,
    })
    .from(resellers)
    .where(and(
      eq(resellers.publicToken, token),
      eq(resellers.isActive, true),
      isNull(resellers.deletedAt),
    ))
    .limit(1)
  const reseller = rows[0]
  if (!reseller) return { ok: false, delivered: false }

  // The piece has to be one this shop is actually showing, or an id from
  // anywhere would attach an enquiry to any watch in the book.
  const watches_ = await db
    .select({ id: watches.id, model: watches.model, modelName: watches.modelName, brandId: watches.brandId })
    .from(watches)
    .innerJoin(locations, eq(locations.id, watches.locationId))
    .where(and(eq(watches.id, watchId), ...onOffer()))
    .limit(1)
  const watch = watches_[0]
  if (!watch) return { ok: false, delivered: false }

  const brand = await db.select({ name: brands.name }).from(brands)
    .where(eq(brands.id, watch.brandId)).limit(1)
  const subject = `${brand[0]?.name ?? ''} ${watch.modelName || watch.model}`.trim()

  const id = newId('enq')
  await db.insert(resellerEnquiries).values({
    id,
    resellerId: reseller.id,
    watchId: watch.id,
    subject,
    name: input.name,
    email: input.email,
    phone: input.phone,
    message: input.message,
  })

  if (!reseller.contactEmail) {
    await db.update(resellerEnquiries)
      .set({ delivery: 'FAILED', deliveryNote: 'This reseller has no contact email set, so there was nowhere to send it.' })
      .where(eq(resellerEnquiries.id, id))
    return { ok: true, delivered: false }
  }

  const result = await sendMail({
    to: reseller.contactEmail,
    replyTo: input.email,
    subject: `Enquiry: ${subject}`,
    text: [
      `${input.name} has enquired about ${subject}.`,
      '',
      `Reference: ${watch.model}`,
      `Email: ${input.email}`,
      input.phone ? `Phone: ${input.phone}` : null,
      '',
      input.message ? input.message : '(No message left.)',
      '',
      '—',
      `Sent from the ${reseller.displayName || reseller.name} stock list.`,
    ].filter((line) => line !== null).join('\n'),
  })

  await db.update(resellerEnquiries)
    .set({ delivery: result.sent ? 'SENT' : 'FAILED', deliveryNote: result.note })
    .where(eq(resellerEnquiries.id, id))

  return { ok: true, delivered: result.sent }
}

/** Enquiries for the management page, newest first. */
export async function listEnquiries(resellerId: string, limit = 50) {
  return db
    .select()
    .from(resellerEnquiries)
    .where(eq(resellerEnquiries.resellerId, resellerId))
    .orderBy(desc(resellerEnquiries.createdAt))
    .limit(limit)
}

/** How many enquiries each reseller has taken. */
export async function enquiryCounts(): Promise<Record<string, number>> {
  const rows = await db
    .select({ resellerId: resellerEnquiries.resellerId, value: count() })
    .from(resellerEnquiries)
    .groupBy(resellerEnquiries.resellerId)
  return Object.fromEntries(rows.map((row) => [row.resellerId, Number(row.value)]))
}

// ---------------------------------------------------------------------------
// The trade room
// ---------------------------------------------------------------------------

/**
 * What a dealer sees, which is the opposite of what a customer sees.
 *
 * The shop window shows the catalogue photograph and the retail price. A
 * dealer wants neither: they want the picture of the actual watch, taken on a
 * desk with the papers beside it, and they do not want a retail figure in
 * front of them, because the number they will pay is the one agreed on the
 * phone and a price on the screen has already made the first offer.
 *
 * So no money crosses this boundary at all. Not hidden by the component —
 * never selected. A page cannot leak a number its query never asked for, and
 * the next person to add a field to this list should have to notice.
 */
export interface TradeItem {
  id: string
  brandName: string
  /** The reference, which is what the model column actually holds. */
  model: string
  /** "Submariner Date \"Hulk\" Green 40" — what anybody calls it out loud. */
  modelName: string | null
  year: number | null
  condition: string
  boxPapers: string
  caseSizeMm: number | null
  caseMaterial: string | null
  dial: string | null
  bracelet: string | null
  /** The website photographs, in the order they were arranged. */
  imageIds: string[]
  /** The trade shots, offered behind a tap rather than led with. */
  tradeImageIds: string[]
}

export interface TradeRoom {
  reseller: {
    name: string
    brandColor: string
    accentColor: string
    hasLogo: boolean
  }
  items: TradeItem[]
}

/** The secret in a trade URL. Generated exactly as the shop window's is. */
export function newTradeToken(): string {
  return randomBytes(24).toString('base64url')
}

/**
 * The door itself: is there a trade room here, and what opens it.
 *
 * Separate from loading the stock so that the password page costs one small
 * query rather than the whole book, and so the image route can check the same
 * thing without reading a catalogue to serve one picture.
 */
export async function getTradeDoor(token: string): Promise<{
  name: string
  brandColor: string
  accentColor: string
  hasLogo: boolean
  publicToken: string
  passwordHash: string
  passwordSetAt: Date | null
} | null> {
  // A trade token is only ever a token — never a hostname. The shop window
  // accepts both because a reseller may point their own domain at it; a
  // hostname cannot be a secret, and this door is nothing but a secret.
  if (!token || token.length < 16) return null

  const rows = await db
    .select({
      name: resellers.displayName,
      fallbackName: resellers.name,
      brandColor: resellers.brandColor,
      accentColor: resellers.accentColor,
      hasLogo: sql<boolean>`${resellers.logoData} is not null`,
      publicToken: resellers.publicToken,
      passwordHash: resellers.tradePasswordHash,
      passwordSetAt: resellers.tradePasswordSetAt,
    })
    .from(resellers)
    .where(and(
      eq(resellers.tradeToken, token),
      eq(resellers.isActive, true),
      isNull(resellers.deletedAt),
    ))
    .limit(1)

  const row = rows[0]
  // A door with no passphrase is not a door. Issuing a token and setting a
  // passphrase are two steps, and between them the link must open nothing —
  // otherwise the gap is a public page showing trade photographs.
  if (!row || !row.passwordHash) return null

  return {
    name: row.name || row.fallbackName,
    brandColor: row.brandColor,
    accentColor: row.accentColor,
    hasLogo: row.hasLogo,
    publicToken: row.publicToken,
    passwordHash: row.passwordHash,
    passwordSetAt: row.passwordSetAt,
  }
}

/**
 * The stock behind the door.
 *
 * Only watches that have a trade photograph. A dealer list exists to show the
 * watch as it is; an entry with no picture of it is a line of text claiming
 * we have something, which is what a spreadsheet is for and is the thing this
 * page is meant to replace. Asked for plainly as a join rather than filtered
 * afterwards, so the count on the page and the rows on the page agree.
 */
export async function getTradeRoom(token: string): Promise<TradeRoom | null> {
  const door = await getTradeDoor(token)
  if (!door) return null

  const stock = await db
    .select({
      id: watches.id,
      brandName: brands.name,
      model: watches.model,
      modelName: watches.modelName,
      year: watches.year,
      condition: watches.condition,
      boxPapers: watches.boxPapers,
      caseSizeMm: watches.caseSizeMm,
      caseMaterial: watches.caseMaterial,
      dial: watches.dial,
      bracelet: watches.bracelet,
      /*
       * The photograph the website uses, which is the one that shows the
       * watch properly. This used to be the trade shot and only the trade
       * shot — a quick record picture, taken to prove a piece is in hand
       * rather than to show it — so a dealer scrolling the list was judging
       * stock by its worst image while the good one sat unused.
       */
      imageIds: sql<string[]>`coalesce((
        SELECT array_agg(i.id ORDER BY i.sort_order, i.created_at)
        FROM watch_images i WHERE i.watch_id = watches.id AND ${PUBLIC_IMAGE_SQL}
      ), ARRAY[]::text[])`,
      /*
       * And the trade shots, carried separately rather than mixed in. A
       * dealer still wants them — they are the watch as it actually is,
       * marks and all — but as something asked for, not as the first thing
       * seen.
       */
      tradeImageIds: sql<string[]>`coalesce((
        SELECT array_agg(i.id ORDER BY i.sort_order, i.created_at)
        -- The origin here too: a scan of somebody's paperwork is no more
        -- the trade's to see than the website's, so there is one rule
        -- rather than a map of which rooms are exempt.
        FROM watch_images i WHERE i.watch_id = watches.id
          AND i.kind = 'TRADE' AND i.origin = 'UPLOAD'
      ), ARRAY[]::text[])`,
    })
    .from(watches)
    .innerJoin(brands, eq(brands.id, watches.brandId))
    .innerJoin(locations, eq(locations.id, watches.locationId))
    .where(and(
      // Stock we hold and could sell today. Reserved and sale-agreed pieces
      // are spoken for, and a piece in transit is not here at all; offering
      // either to a dealer is a call that ends in taking it back.
      ...onOffer(),
      /*
       * A photograph of some kind. The requirement used to name the trade
       * shot specifically, which quietly set the list's membership: a watch
       * photographed for the website but never for the trade was missing
       * from the dealer list entirely. Either kind is a picture, and a
       * picture is all this ever needed.
       */
      sql`EXISTS (
        SELECT 1 FROM watch_images i
        WHERE i.watch_id = watches.id AND i.kind IN ('WATCH', 'TRADE') AND i.origin = 'UPLOAD'
      )`,
    ))
    .orderBy(asc(brands.name), asc(watches.model))

  return {
    reseller: {
      name: door.name,
      brandColor: door.brandColor,
      accentColor: door.accentColor,
      hasLogo: door.hasLogo,
    },
    items: stock.map((row) => ({
      ...row,
      imageIds: row.imageIds ?? [],
      tradeImageIds: row.tradeImageIds ?? [],
    })),
  }
}

/**
 * A trade photograph, behind the same door as the page that listed it.
 *
 * The kind filter is the access control, exactly as it is on the shop window
 * and for the mirror image of the reason. There it names the one kind that
 * may be seen in public; here it names the one kind this room is for, so that
 * a warranty card — a serial, a date and a dealer's stamp — cannot be fetched
 * by guessing at the route with an id from somewhere else.
 */
export async function getTradeImage(token: string, imageId: string) {
  if (!token || token.length < 16 || !imageId) return null

  const rows = await db
    .select({ data: watchImages.data, mime: watchImages.mimeType, size: watchImages.byteSize })
    .from(watchImages)
    .innerJoin(watches, eq(watches.id, watchImages.watchId))
    .innerJoin(locations, eq(locations.id, watches.locationId))
    .innerJoin(resellers, and(
      eq(resellers.tradeToken, token),
      isNotNull(resellers.tradePasswordHash),
      eq(resellers.isActive, true),
      isNull(resellers.deletedAt),
    ))
    .where(and(
      eq(watchImages.id, imageId),
      // Both kinds: the room leads with the website photograph and offers
      // the trade shot behind it, so the door has to pass either. Still a
      // closed list — anything else on a watch stays unreachable here.
      inArray(watchImages.kind, ['WATCH', 'TRADE']),
      ...onOffer(),
    ))
    .limit(1)

  const row = rows[0]
  if (!row) return null
  return { data: row.data, mimeType: row.mime, byteSize: row.size }
}

/**
 * Open a trade room, or change the passphrase on one.
 *
 * Both at once, because they are the same decision: a token with no
 * passphrase opens nothing, so issuing one without setting the other would
 * leave a half-made door and a screen that has to explain it. The token is
 * minted on the first call and kept on every call after, so changing the
 * passphrase does not break a link that dealers already have — that is what
 * `rotateTradeToken` is for, and the two are different acts with different
 * consequences.
 *
 * The passphrase is never read back. It is stored hashed and shown to nobody
 * again, including us: what gets handed to a dealer is whatever was typed
 * here, and if that is lost the answer is to set a new one, not to recover
 * the old.
 */
export async function setTradeAccess(
  id: string,
  passphrase: string,
  actor: SessionUser,
): Promise<string> {
  // Shared secrets get written on a pad and read down a phone, so the staff
  // password policy — uppercase, digit, no repeats — is the wrong test here;
  // length is the one that survives being spoken. Long enough not to be
  // guessable, short enough to dictate.
  const value = passphrase.trim()
  if (value.length < 12) {
    throw new ValidationError('A trade passphrase needs at least 12 characters.')
  }
  if (value.length > 200) {
    throw new ValidationError('That passphrase is longer than anybody will type.')
  }

  return withTransaction(async () => {
    const rows = await db.select().from(resellers).where(eq(resellers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Reseller')

    const tradeToken = existing.tradeToken ?? newTradeToken()
    await db.update(resellers)
      .set({
        tradeToken,
        tradePasswordHash: await hashPassword(value),
        tradePasswordSetAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(resellers.id, id))

    await recordAudit({
      entityType: 'Reseller', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: existing.tradeToken
        ? `Reseller ${existing.name}: trade passphrase changed, everyone signed out of the trade room`
        : `Reseller ${existing.name}: trade room opened`,
    })
    return tradeToken
  })
}

/**
 * Shut the trade room.
 *
 * Both halves, because either on its own leaves something that reads as
 * working. Clearing the token alone leaves a passphrase guarding nothing;
 * clearing the passphrase alone leaves a live-looking URL that now opens
 * nothing — and somebody would reasonably read that URL still existing as the
 * access still existing.
 */
export async function closeTradeRoom(id: string, actor: SessionUser): Promise<void> {
  await withTransaction(async () => {
    const rows = await db.select().from(resellers).where(eq(resellers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Reseller')
    if (!existing.tradeToken) return

    await db.update(resellers)
      .set({
        tradeToken: null,
        tradePasswordHash: null,
        tradePasswordSetAt: null,
        updatedAt: new Date(),
      })
      .where(eq(resellers.id, id))

    await recordAudit({
      entityType: 'Reseller', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `Reseller ${existing.name}: trade room closed, the link stopped working`,
    })
  })
}

/**
 * Issue a new trade link and kill the old one.
 *
 * The answer to a link forwarded somewhere it should not have been. Keeps the
 * passphrase: the thing that leaked is the URL, and making somebody re-learn
 * a passphrase they still have is a second piece of bad news for no reason.
 */
export async function rotateTradeToken(id: string, actor: SessionUser): Promise<string> {
  return withTransaction(async () => {
    const rows = await db.select().from(resellers).where(eq(resellers.id, id)).limit(1)
    const existing = rows[0]
    if (!existing || existing.deletedAt) throw new NotFoundError('Reseller')
    if (!existing.tradeToken) throw new ValidationError('This reseller has no trade room yet.')

    const tradeToken = newTradeToken()
    await db.update(resellers)
      .set({ tradeToken, updatedAt: new Date() })
      .where(eq(resellers.id, id))

    await recordAudit({
      entityType: 'Reseller', entityId: id, action: 'UPDATE', actorId: actor.id,
      summary: `Reseller ${existing.name}: trade link reissued, the previous one stopped working`,
    })
    return tradeToken
  })
}

/**
 * The reseller's mark, found by the trade token rather than the public one.
 *
 * The first version of this reused `getShopLogo`, which matches on the shop
 * window's token or the reseller's own hostname — neither of which is what a
 * trade URL carries. So it matched nothing and the page drew a broken image
 * next to the name.
 *
 * Passing the public token through to the page to fix that would have been
 * worse than the bug: it would put the shop window's secret in the markup of
 * a page shown to dealers, which is the one audience with no business
 * holding it.
 */
export async function getTradeLogo(token: string) {
  if (!token || token.length < 16) return null
  const rows = await db
    .select({ data: resellers.logoData, mime: resellers.logoMime })
    .from(resellers)
    .where(and(
      eq(resellers.tradeToken, token),
      isNotNull(resellers.tradePasswordHash),
      eq(resellers.isActive, true),
      isNull(resellers.deletedAt),
    ))
    .limit(1)

  const row = rows[0]
  if (!row?.data) return null
  return { data: row.data, mimeType: row.mime }
}
