import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { PUBLIC_IMAGE_SQL } from '../db/predicates'
import { db } from '../db/client'
import { brands, locations, watchImages, watches } from '../db/schema'
import { getRateTable } from './fx-service'
import { logger } from '@/lib/logger'
import { ValidationError } from '@/lib/errors'
import {
  descriptionHtmlFor, fingerprintFor, mediaFilesFor, planSync, priceFor, quantityFor,
  seoDescriptionFor, seoIsOurs,
  seoTitleFor, skuFor, statusFor, titleFor, titleIsOurs,
  type SyncPlan, type SyncProduct, type SyncWatch, type WatchPhotograph,
} from '@/lib/shopify-map'
import {
  creatableName, desiredMetaobjects, indexMetaobjects, isCreatable, MATERIAL_GROUPS,
  METAOBJECT_TYPES, nameFieldFor,
  normalise, resolveMetafields, type MetaobjectIndex,
} from '@/lib/shopify-metafields'
import { HELD_STATUSES, type CurrencyCode } from '@/lib/enums'

/**
 * The storefront, kept in step with the book.
 *
 * One direction only. The inventory system decides what exists, at what price,
 * in what state; Shopify is told. Nothing read from Shopify is ever written
 * back into a watch, which is the rule that keeps this a difference to apply
 * rather than a merge to adjudicate — and it is sound here because the site
 * takes enquiries rather than payments, so there is no sale happening over
 * there that this side does not already know about.
 *
 * Everything that decides *what* to do lives in `shopify-map`, where it can be
 * tested without a token. This file is the part that talks.
 */

const API_VERSION = '2025-01'

interface ShopifyConfig {
  domain: string
  locationId: string
  currency: CurrencyCode
  /** Where Shopify fetches photographs from, which must be reachable publicly. */
  origin: string
}

export function shopifyIsConfigured(): boolean {
  if (!process.env.SHOPIFY_STORE_DOMAIN) return false
  return Boolean(
    process.env.SHOPIFY_ADMIN_TOKEN
    || (process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET),
  )
}

/**
 * The access token, fetched rather than pasted.
 *
 * Shopify retired the custom app that handed over a permanent token at the
 * start of 2026. What a store app is given now is a client id and a secret,
 * which are exchanged for a token that expires — so the exchange belongs in
 * the application, where it can be repeated, rather than in somebody's
 * terminal history and then in an environment variable nobody can re-read.
 *
 * Cached in module memory and refreshed a minute before it lapses. A serverless
 * instance that is recycled simply fetches another; the exchange is one request
 * and costs nothing worth optimising.
 */
let cachedToken: { value: string; expiresAt: number } | null = null

async function accessToken(domain: string): Promise<string> {
  const direct = process.env.SHOPIFY_ADMIN_TOKEN
  if (direct) return direct

  const clientId = process.env.SHOPIFY_CLIENT_ID
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    throw new ValidationError('The shop is not connected. Set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET.')
  }

  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value

  const response = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
    }),
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(
      `The shop refused the credentials (${response.status}). `
      + `Check the client id and secret, and that the app is installed on ${domain}. ${body.slice(0, 200)}`,
    )
  }

  const payload = await response.json() as { access_token?: string; expires_in?: number }
  if (!payload.access_token) throw new Error('The shop returned no access token.')

  cachedToken = {
    value: payload.access_token,
    // A minute's margin, so a token is never used in the second it lapses.
    expiresAt: Date.now() + Math.max(60, (payload.expires_in ?? 3600) - 60) * 1000,
  }
  return cachedToken.value
}

function config(): ShopifyConfig {
  const domain = process.env.SHOPIFY_STORE_DOMAIN
  const locationId = process.env.SHOPIFY_LOCATION_ID
  if (!domain || !shopifyIsConfigured()) {
    throw new ValidationError(
      'The shop is not connected. Set SHOPIFY_STORE_DOMAIN, and either SHOPIFY_ADMIN_TOKEN '
      + 'or the pair SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET.',
    )
  }
  if (!locationId) {
    throw new ValidationError('No storefront location is set. SHOPIFY_LOCATION_ID names the one stock sits at.')
  }
  return {
    domain,
    locationId,
    currency: (process.env.SHOPIFY_CURRENCY ?? 'AED') as CurrencyCode,
    // Where Shopify will come to collect photographs. Falls back to the
    // platform's own name for the production deployment, so the common case
    // needs no configuring and a preview build does not hand the live store
    // URLs that stop working when the preview is torn down.
    origin: process.env.APP_ORIGIN
      || (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : ''),
  }
}

/**
 * One call to the Admin API.
 *
 * GraphQL answers 200 to a request it has refused, with the refusal in the
 * body, so a transport-level check alone would report every failed push as a
 * success. Both shapes are read: `errors` for a query the server would not
 * run, and `userErrors` for one it ran and declined.
 */
async function admin<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const { domain } = config()
  const token = await accessToken(domain)
  const response = await fetch(`https://${domain}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': token,
    },
    body: JSON.stringify({ query, variables }),
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`Shopify answered ${response.status}: ${body.slice(0, 300)}`)
  }

  const payload = await response.json() as { data?: T; errors?: Array<{ message: string }> }
  if (payload.errors?.length) {
    throw new Error(payload.errors.map((e) => e.message).join('; '))
  }
  if (!payload.data) throw new Error('Shopify returned no data.')
  return payload.data
}

/** A refusal the server made after agreeing to run the mutation. */
function assertNoUserErrors(errors: Array<{ field?: string[] | null; message: string }> | undefined): void {
  if (!errors?.length) return
  throw new Error(errors.map((e) => `${e.field?.join('.') ?? ''} ${e.message}`.trim()).join('; '))
}

// ---------------------------------------------------------------------------
// Reading the two sides
// ---------------------------------------------------------------------------

/** Every watch the sync has an opinion about. */
export async function syncableWatches(): Promise<SyncWatch[]> {
  const rows = await db
    .select({
      id: watches.id,
      stockNo: watches.stockNo,
      brandName: brands.name,
      model: watches.model,
      serial: watches.serial,
      modelName: watches.modelName,
      year: watches.year,
      status: watches.status,
      locationName: locations.name,
      // Coalesced, because the join is a left one and a watch whose location
      // somehow cannot be read should behave the way every location behaved
      // before this switch existed — on the shop. A null here taking stock
      // off the website would be a database join quietly closing the shop.
      /*
       * Both switches, as one answer.
       *
       * A location that is not on the books here never publishes, whatever
       * its own website switch says — otherwise the Hong Kong vault, which
       * is off our stock list and off the trade catalogue, goes on being
       * mirrored to the shop because nobody thought to untick a third box.
       */
      locationPublishes: sql<boolean>`coalesce(${locations.publishToStorefront}, true)
        AND coalesce(${locations.isOnHand}, true)`,
      estSaleGbp: watches.estSaleGbp,
      caseSizeMm: watches.caseSizeMm,
      caseMaterial: watches.caseMaterial,
      dial: watches.dial,
      dialStyle: watches.dialStyle,
      bracelet: watches.bracelet,
      movement: watches.movement,
      waterResistanceM: watches.waterResistanceM,
      condition: watches.condition,
      boxPapers: watches.boxPapers,
      description: watches.description,
      shopifyProductId: watches.shopifyProductId,
      shopifyFingerprint: watches.shopifyFingerprint,
      // Photographs of the watch only. A warranty card carries a serial, a
      // date and a dealer's stamp, and the storefront is the last place any of
      // that should appear.
      // Each photograph with the media row the shop is already holding for
      // it, so a sync can tell what it has to upload from what is simply
      // already there. Shaped here rather than joined, because a watch with
      // six photographs must not arrive as six copies of itself.
      images: sql<Array<{ id: string; mediaId: string | null }>>`coalesce((
        SELECT json_agg(json_build_object('id', i.id, 'mediaId', i.shopify_media_id)
                        ORDER BY i.sort_order, i.created_at)
        FROM watch_images i WHERE i.watch_id = ${watches.id} AND ${PUBLIC_IMAGE_SQL}
      ), '[]'::json)`,
    })
    .from(watches)
    .innerJoin(brands, eq(brands.id, watches.brandId))
    .leftJoin(locations, eq(locations.id, watches.locationId))
    .where(isNull(watches.deletedAt))
  return rows
}

/** Every product the store currently has. */
export async function storeProducts(): Promise<SyncProduct[]> {
  const found: SyncProduct[] = []
  let cursor: string | null = null

  // Paged rather than asked for in one go: a store grows, and a sync that
  // silently stops at the first page would start archiving everything past it.
  do {
    const data: {
      products: {
        edges: Array<{ node: {
          id: string
          title: string
          status: string
          publishedAt: string | null
          seo: { title: string | null }
          variants: { edges: Array<{ node: { sku: string | null } }> }
        } }>
        pageInfo: { hasNextPage: boolean; endCursor: string | null }
      }
    } = await admin(`
      query Products($cursor: String) {
        products(first: 100, after: $cursor) {
          edges {
            node {
              id title status publishedAt
              seo { title }
              variants(first: 1) { edges { node { sku } } }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    `, { cursor })

    for (const edge of data.products.edges) {
      found.push({
        id: edge.node.id,
        title: edge.node.title,
        status: edge.node.status,
        publishedAt: edge.node.publishedAt ?? null,
        seoTitle: edge.node.seo?.title ?? null,
        sku: edge.node.variants.edges[0]?.node.sku ?? null,
      })
    }
    cursor = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null
  } while (cursor)

  return found
}


/**
 * The shop's own taxonomy, read once.
 *
 * Fetched per run rather than cached between them: these lists are edited by
 * hand in Shopify, and a sync holding a stale copy would silently stop filling
 * in a dial colour somebody added that morning.
 */
export async function loadMetaobjects(): Promise<MetaobjectIndex> {
  return indexMetaobjects(await metaobjectEntries())
}

/**
 * The shop's own words, as it writes them.
 *
 * `loadMetaobjects` folds these into an index keyed by a normalised name,
 * which is right for matching and useless for offering: "mother of pearl" is
 * not a thing to show somebody filling in a dial colour. The editor needs the
 * display names, so the entries are kept whole here and indexed there.
 */
async function metaobjectEntries(): Promise<Array<{ type: string; displayName: string; id: string }>> {
  const entries: Array<{ type: string; displayName: string; id: string }> = []

  for (const type of METAOBJECT_TYPES) {
    let cursor: string | null = null
    do {
      const data: {
        metaobjects: {
          edges: Array<{ node: { id: string; displayName: string } }>
          pageInfo: { hasNextPage: boolean; endCursor: string | null }
        }
      } = await admin(`
        query Entries($type: String!, $cursor: String) {
          metaobjects(type: $type, first: 100, after: $cursor) {
            edges { node { id displayName } }
            pageInfo { hasNextPage endCursor }
          }
        }
      `, { type, cursor })

      for (const edge of data.metaobjects.edges) {
        entries.push({ type, id: edge.node.id, displayName: edge.node.displayName })
      }
      cursor = data.metaobjects.pageInfo.hasNextPage ? data.metaobjects.pageInfo.endCursor : null
    } while (cursor)
  }

  return entries
}

/**
 * Add the entries the shop is simply missing.
 *
 * Only for the types where a missing value is a gap rather than a judgement,
 * and only for names that are names: see CREATABLE_TYPES for the list and
 * `creatableName` for the gate every value passes through. The shop's own
 * wording still wins for brands, grades and box-and-papers, where a value we
 * do not recognise means we have spelled something differently rather than
 * that the shop is short of one.
 *
 * Needs `write_metaobjects`. Without it every create is refused, which is not
 * a failure of the sync: the values are reported as unmatched exactly as they
 * were before, and somebody adds them by hand.
 */
export async function createMissing(
  watches: SyncWatch[],
  index: MetaobjectIndex,
): Promise<{ created: Array<{ type: string; name: string }>; blocked: string | null }> {
  const wanted = new Map<string, { type: string; name: string }>()

  for (const watch of watches) {
    for (const want of desiredMetaobjects(watch)) {
      if (!isCreatable(want)) continue
      // The name the shop should get, which is not always the one we hold:
      // a family has to be a family and not a whole variant. Null means
      // report it instead, and isCreatable has already said as much.
      const name = creatableName(want)
      if (!name) continue
      if (index.get(want.type)?.has(normalise(name))) continue
      // One entry per distinct name, however many watches want it.
      wanted.set(`${want.type}:${normalise(name)}`, { ...want, name })
    }
  }

  const created: Array<{ type: string; name: string }> = []
  let blocked: string | null = null

  for (const want of wanted.values()) {
    try {
      const data = await admin<{
        metaobjectCreate: {
          metaobject: { id: string } | null
          userErrors: Array<{ field?: string[] | null; message: string }>
        }
      }>(`
        mutation Add($metaobject: MetaobjectCreateInput!) {
          metaobjectCreate(metaobject: $metaobject) {
            metaobject { id }
            userErrors { field message }
          }
        }
      `, {
        metaobject: {
          type: want.type,
          fields: [{ key: nameFieldFor(want.type), value: want.name }],
          // Entries the storefront cannot see are entries the filters cannot
          // use, which would look exactly like not having created them.
          capabilities: { publishable: { status: 'ACTIVE' } },
        },
      })

      assertNoUserErrors(data.metaobjectCreate.userErrors)
      const id = data.metaobjectCreate.metaobject?.id
      if (!id) continue

      // Into the index, so the rest of this run finds it.
      const byName = index.get(want.type) ?? new Map<string, string>()
      byName.set(normalise(want.name), id)
      index.set(want.type, byName)
      created.push(want)
    } catch (error) {
      const message = (error as Error).message
      // One refusal is every refusal: it is the same permission each time.
      blocked = message.slice(0, 300)
      break
    }
  }

  return { created, blocked }
}

/** What it would take to make the store match the book. */
export async function plan(): Promise<SyncPlan> {
  const [stock, products] = await Promise.all([syncableWatches(), storeProducts()])
  return planSync(stock, products, await fingerprinter())
}

/**
 * What a push would say about a watch, as the plan needs to ask it.
 *
 * Built once per plan and handed in, rather than computed inside planSync,
 * which is a pure function of two lists and is tested as one. The price needs
 * the day's rates and the structured fields need the shop's own taxonomy, so
 * both are network reads and neither belongs in there.
 *
 * If either read fails the plan falls back to no fingerprint at all, and
 * every page is offered for update exactly as it was before this existed. A
 * sync that re-sends too much is wasteful; one that skips a watch because it
 * could not read the rate table is wrong.
 */
async function fingerprinter(): Promise<((watch: SyncWatch) => string) | undefined> {
  try {
    const { currency } = config()
    const [rates, taxonomy] = await Promise.all([getRateTable(), loadMetaobjects()])
    return (watch: SyncWatch) => fingerprintFor(
      watch,
      priceFor(watch.estSaleGbp, currency, rates),
      metafieldsFor(watch, taxonomy).map((field) => `${field.key}=${field.value}`),
    )
  } catch (error) {
    logger.info('sync fingerprint unavailable, planning a full push', {
      reason: (error as Error).message?.slice(0, 200),
    })
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

const PRODUCT_SET = `
  mutation Push($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
    productSet(input: $input, identifier: $identifier, synchronous: true) {
      product {
        id
        media(first: 50) { nodes { id status } }
        variants(first: 1) { edges { node { id sku } } }
      }
      userErrors { field message }
    }
  }
`

const PRODUCT_DELETE = `
  mutation Remove($input: ProductDeleteInput!) {
    productDelete(input: $input) { deletedProductId userErrors { field message } }
  }
`

/**
 * One watch, pushed.
 *
 * `productSet` is an upsert keyed on the SKU, which means this does not need
 * to know whether the product already exists — and more usefully, that a
 * product somebody made by hand with the right stock number is adopted rather
 * than duplicated.
 */
export async function pushWatch(
  watch: SyncWatch,
  rates: Record<string, number>,
  taxonomy?: MetaobjectIndex,
  /** The title the shop has now, so one somebody wrote is never overwritten. */
  existingTitle?: string,
  /** And the search title, which is protected on exactly the same terms. */
  existingSeoTitle?: string | null,
): Promise<{ productId: string; warning: string | null; fingerprint: string | null }> {
  const { currency, locationId, origin } = config()
  const sku = skuFor(watch.stockNo)
  const price = priceFor(watch.estSaleGbp, currency, rates)
  const isNew = !watch.shopifyProductId
  // A title is written when there is none, or when the one there is one this
  // system wrote before it knew the shop's convention. Anything somebody chose
  // is left exactly as they chose it.
  const setTitle = isNew || (existingTitle ? titleIsOurs(existingTitle, watch) : false)
  // The search title and description are derived facts — the maison, the
  // reference, the metal, the grade — so they are rewritten on every push and
  // stay true as the record changes. Unless somebody has written their own, in
  // which case they are never touched again.
  const setSeo = isNew || seoIsOurs(existingSeoTitle)

  // Photographs, on every push rather than only on the one that created the
  // page. Sending them once meant a photograph replaced here never reached
  // the shop: the first push carried the pictures and every push afterwards
  // carried none, so the shop kept whatever it was given on the day the
  // product was made. See mediaFilesFor for what is sent and when nothing is.
  const files = mediaFilesFor(watch, origin)

  const data = await admin<{
    productSet: {
      product: {
        id: string
        media: { nodes: Array<{ id: string; status: string }> }
      } | null
      userErrors: Array<{ field?: string[] | null; message: string }>
    }
  }>(PRODUCT_SET, {
    // Exactly one field, or none. `ProductSetIdentifiers` is a oneOf input and
    // rejects a payload naming the others as null — which looks like a tidy
    // way to write "no handle, no custom id" and fails every single call.
    ...(watch.shopifyProductId ? { identifier: { id: watch.shopifyProductId } } : {}),
    input: {
      // Title and description are written ONCE, when the page is created, and
      // never touched again.
      //
      // They are editorial. "Datejust II Fluted 41" is better than "Rolex
      // 116334", and the paragraph underneath it was written to sell the watch
      // — neither is a fact this system holds a better version of. A mirror
      // that overwrites them every time somebody edits a price would quietly
      // undo the shop's own work, which is the surest way to have the sync
      // turned off.
      //
      // What this system does own is stock: the price, the quantity, whether
      // the page should be up at all, and the reference and serial that
      // identify the piece.
      ...(setTitle ? { title: titleFor(watch) } : {}),
      ...(setSeo ? {
        seo: { title: seoTitleFor(watch), description: seoDescriptionFor(watch) },
      } : {}),
      ...(isNew ? {
        descriptionHtml: descriptionHtmlFor(watch),
        vendor: watch.brandName,
        productType: 'Watch',
      } : {}),
      status: statusFor(watch),
      // No metafields here, ever.
      //
      // `productSet` treats the list it is given as the complete set and
      // deletes everything not in it. Sending the two fields this system owns
      // therefore removed the other seventeen — the dial, the material, the
      // location that drives the shop's own filters, the copy somebody wrote —
      // from every product it touched. They go through `metafieldsSet` below,
      // which writes the fields it is given and leaves the rest alone.

      /*
       * The photographs, and the empty list that takes them away.
       *
       * `files` is null only when there is nothing to say — no public
       * origin to fetch from, or an archived product — and then it is
       * left out and the shop keeps whatever it has. An EMPTY LIST is a
       * different statement and must still be sent: by the same rule
       * quoted above, Shopify removes every file not in the list it is
       * given, so `files: []` is how a photograph comes off the website.
       *
       * That is the only mechanism there is. A picture withdrawn in the
       * gallery stops being selected, the list it was in gets shorter,
       * and the next push takes it off the shop. Written as an explicit
       * null check rather than `files ?` — which happens to work, since
       * [] is truthy — because the difference between "say nothing" and
       * "say nothing is published" is the whole of it, and a tidy-up to
       * `files.length > 0` would silently strand every scan already on
       * the site. `tests/public-images.test.ts` fails if it changes.
       */
      ...(files !== null ? { files } : {}),
      productOptions: [{ name: 'Title', values: [{ name: 'Default Title' }] }],
      variants: [{
        sku,
        ...(price ? { price } : {}),
        optionValues: [{ optionName: 'Title', name: 'Default Title' }],
        inventoryItem: { sku, tracked: true },
        inventoryQuantities: [{
          locationId,
          name: 'available',
          quantity: quantityFor(watch),
        }],
      }],
    },
  })

  assertNoUserErrors(data.productSet.userErrors)
  const id = data.productSet.product?.id
  if (!id) throw new Error('Shopify accepted the product but returned no id.')

  const images = await rememberMedia(
    watch, data.productSet.product?.media.nodes ?? [], files !== null,
  )

  await writeMetafields(id, watch, taxonomy)

  /**
   * What this push said, for the next plan to compare against.
   *
   * Taken from the photographs as they now stand rather than as they stood a
   * moment ago. This push is where a picture first gets a media row, so
   * recording the state we arrived with would leave a fingerprint that never
   * matches again — and a watch that offers itself for update on every run
   * for ever, which is the exact fault this column was added to end.
   *
   * Null when the taxonomy could not be read, because then the structured
   * fields are not part of what was sent and the string would understate it,
   * and null when the photographs that went out could not be matched to the
   * rows that came back. Null reads as "we do not know", so the watch is
   * simply pushed again.
   */
  const fingerprint = taxonomy && images
    ? fingerprintFor(
      { ...watch, images },
      price,
      metafieldsFor(watch, taxonomy).map((field) => `${field.key}=${field.value}`),
    )
    : null

  // Live means visible. A product that is ACTIVE but attached to no sales
  // channel is in the admin and nowhere else, which looks from the outside
  // exactly like the sync having silently failed.
  //
  // It is also the one step here that can fail without the watch being wrong,
  // so it reports rather than throws.
  const warning = statusFor(watch) === 'ACTIVE'
    ? await publishToOnlineStore(id)
    : null

  return { productId: id, warning, fingerprint }
}

/**
 * Write down which media row the shop made for each photograph.
 *
 * Without this the next push has no way of knowing the shop already holds a
 * picture, so it uploads all of them again — every sync, for ever. The
 * column has existed since the storefront link was added and was never
 * filled in, which is the other half of why photographs never updated.
 *
 * Matched by position. `productSet` is synchronous here and the file list is
 * declarative, so what comes back is the list that was sent, in order. If
 * the counts disagree then that assumption is wrong for a reason worth not
 * guessing about, and nothing is written: the next push re-uploads, which is
 * wasteful but never wrong.
 *
 * A row the shop could not make sense of is skipped rather than written
 * down. Shopify fetches the bytes itself and in its own time, so a push can
 * come back holding a media row that failed — and remembering that row would
 * make the failure permanent: every later push would point at the broken
 * media by id and never try the upload again. Left unrecorded, the next push
 * sends the URL once more.
 */
async function rememberMedia(
  watch: SyncWatch,
  media: Array<{ id: string; status: string }>,
  sentFiles: boolean,
): Promise<WatchPhotograph[] | null> {
  // Nothing was sent, so what the record already says is what the shop has.
  if (!sentFiles) return watch.images
  // Pictures went out and could not be matched to what came back. Null, so
  // the caller declines to fingerprint this push: the state is genuinely
  // unknown and the next run should send them again, which is what happened
  // before fingerprints existed and is still the right answer here.
  if (media.length !== watch.images.length) return null

  const paired = watch.images.map((photograph, index) => ({
    ...photograph,
    mediaId: media[index]!.status === 'FAILED' ? null : media[index]!.id,
  }))

  const changed = watch.images
    .map((photograph, index) => ({
      photograph,
      // A failed row is forgotten rather than recorded, including one we had
      // already written down: the id is what stops the next push re-sending
      // the URL, so holding onto a broken one is how a picture stays missing.
      mediaId: media[index]!.status === 'FAILED' ? null : media[index]!.id,
    }))
    .filter(({ photograph, mediaId }) => photograph.mediaId !== mediaId)
  if (changed.length === 0) return paired

  await Promise.all(changed.map(({ photograph, mediaId }) => db.update(watchImages)
    .set({ shopifyMediaId: mediaId })
    .where(eq(watchImages.id, photograph.id))))
  return paired
}

/**
 * What the shop will accept in each field.
 *
 * Several definitions carry a fixed list of choices — `location` takes "Dubai"
 * or "United Kingdom" and nothing else — and a value outside it is refused.
 * Read once per run so the sync can leave a field alone rather than have it
 * rejected, which matters more than it sounds: one bad value failed the whole
 * write, so a location this system could not express cost the watch its dial,
 * its material and its model too.
 */
let cachedChoices: Map<string, string[]> | null = null

async function allowedChoices(): Promise<Map<string, string[]>> {
  if (cachedChoices) return cachedChoices

  const data = await admin<{
    metafieldDefinitions: {
      edges: Array<{ node: {
        key: string
        validations: Array<{ name: string; value: string | null }>
      } }>
    }
  }>(`
    {
      metafieldDefinitions(first: 100, ownerType: PRODUCT, namespace: "custom") {
        edges { node { key validations { name value } } }
      }
    }
  `, {})

  const choices = new Map<string, string[]>()
  for (const edge of data.metafieldDefinitions.edges) {
    const rule = edge.node.validations.find((v) => v.name === 'choices')
    if (!rule?.value) continue
    try {
      const list = JSON.parse(rule.value) as string[]
      if (Array.isArray(list) && list.length) choices.set(edge.node.key, list)
    } catch {
      // A validation we cannot read is one we do not enforce.
    }
  }
  cachedChoices = choices
  return choices
}

/**
 * The fields this system knows, written without disturbing the rest.
 *
 * `metafieldsSet` is an upsert per field: what is named is written, what is
 * not named is untouched. That is the only safe way to put anything on a
 * product somebody else also edits, and the difference between this and
 * passing the same list to `productSet` is seventeen fields.
 *
 * Written on every push, not only on creation. They are derived from the
 * record, so re-asserting them costs one call and repairs anything that has
 * drifted or been lost.
 */
/**
 * Every field this system would write for a watch, before the shop's own
 * validation has a say.
 *
 * One definition because two things need the same answer: the write below,
 * and the fingerprint that decides whether the write is worth making. Those
 * two drifting apart is not a cosmetic bug — a fingerprint that leaves out a
 * field somebody edits is a field that silently stops reaching the shop.
 */
export function metafieldsFor(
  watch: SyncWatch,
  taxonomy?: MetaobjectIndex,
): Array<{ namespace: string; key: string; type: string; value: string }> {
  return [
    { namespace: 'custom', key: 'reference', type: 'single_line_text_field', value: watch.model },
    ...(watch.serial
      ? [{ namespace: 'custom', key: 'serial', type: 'single_line_text_field', value: watch.serial }]
      : []),
    // No location. It used to be sent for the storefront's region filter,
    // which is switched off, and it was not arriving anyway: the shop's field
    // takes "Dubai" or "United Kingdom" and this system's locations are rooms
    // — One Street Watches, Own inventory, In transit — so every value was
    // being dropped by the filter below. Where a watch sits is this system's
    // business and decides one thing about the shop, which is whether the
    // watch is there at all. The shop does not need to know the room.
    ...(taxonomy ? resolveMetafields(watch, taxonomy).metafields : []),
  ]
}

async function writeMetafields(
  productId: string,
  watch: SyncWatch,
  taxonomy?: MetaobjectIndex,
): Promise<void> {
  const choices = await allowedChoices()

  const metafields = metafieldsFor(watch, taxonomy)
    // A field with a fixed list of choices takes one of them or nothing. This
    // system's own vocabulary is not the shop's — a location here is a room,
    // and over there it is a country — so a value the field will not accept is
    // left unsaid rather than sent to be refused.
    .filter((field) => {
      const allowed = choices.get(field.key)
      return !allowed || allowed.includes(field.value)
    })
    .map((field) => ({ ...field, ownerId: productId }))

  if (metafields.length === 0) return

  const FIELDS = `
    mutation Fields($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { field message } }
    }
  `

  const data = await admin<{
    metafieldsSet: { userErrors: Array<{ field?: string[] | null; message: string }> }
  }>(FIELDS, { metafields })

  if (!data.metafieldsSet.userErrors?.length) return

  /**
   * One refused field must not lose the other ten.
   *
   * `metafieldsSet` takes the batch or nothing, so a single value the shop
   * will not accept cost a watch everything else the sync knew about it — and
   * with one such value on every watch, the whole run wrote nothing at all.
   * Sent one at a time, the good ones land and only the refusal is reported.
   */
  const refusals: string[] = []
  for (const field of metafields) {
    try {
      const one = await admin<{
        metafieldsSet: { userErrors: Array<{ field?: string[] | null; message: string }> }
      }>(FIELDS, { metafields: [field] })
      assertNoUserErrors(one.metafieldsSet.userErrors)
    } catch (error) {
      refusals.push(`${field.key}: ${(error as Error).message}`)
    }
  }

  if (refusals.length) throw new Error(refusals.join('; '))
}

/** A product with no watch behind it, removed outright. */
export async function removeProduct(productId: string): Promise<void> {
  const data = await admin<{
    productDelete: { userErrors: Array<{ field?: string[] | null; message: string }> }
  }>(PRODUCT_DELETE, { input: { id: productId } })
  assertNoUserErrors(data.productDelete.userErrors)
}

/** A product whose watch has left the book: hidden, not destroyed. */
export async function archiveProduct(productId: string): Promise<void> {
  const data = await admin<{
    productUpdate: { userErrors: Array<{ field?: string[] | null; message: string }> }
  }>(`
    mutation Archive($product: ProductUpdateInput!) {
      productUpdate(product: $product) { product { id } userErrors { field message } }
    }
  `, { product: { id: productId, status: 'ARCHIVED' } })
  assertNoUserErrors(data.productUpdate.userErrors)
}

/**
 * Put the product in the shop window.
 *
 * A product created through the API exists and is not for sale. It has to be
 * attached to a sales channel as a separate act, which is why a first sync
 * leaves a hundred correct products that nobody browsing the site can see —
 * they are in the admin, and only in the admin.
 *
 * Found by name rather than configured, because "Online Store" is the channel
 * on every shop that has one and an id in an environment variable is one more
 * thing to get wrong. Cached for the run; a shop does not gain a storefront
 * halfway through a sync.
 */
interface ChannelLookup {
  id: string | null
  denied: string | null
  /** Every channel the shop named, which is the whole of the evidence. */
  seen: string[]
}

let cachedPublication: ChannelLookup | null = null

/**
 * Forget what the shop last said this app was allowed to do.
 *
 * Called at the top of a run, so that a scope granted in Shopify a minute ago
 * is in force the next time somebody presses Apply.
 */
export function forgetCredentials(): void {
  cachedToken = null
  cachedPublication = null
}

async function onlineStorePublication(): Promise<ChannelLookup> {
  if (cachedPublication) return cachedPublication
  try {
    const data = await admin<{
      publications: { edges: Array<{ node: { id: string; name: string } }> }
    }>(`{ publications(first: 20) { edges { node { id name } } } }`, {})

    const seen = data.publications.edges.map((e) => e.node.name)
    const found = data.publications.edges.find((e) => e.node.name === 'Online Store')
    cachedPublication = found
      ? { id: found.node.id, denied: null, seen }
      // An app sees the sales channels it has been given, and an app with no
      // `read_publications` scope is handed an empty list rather than an
      // error — so "there is no Online Store here" and "you may not be told
      // about it" arrive as the same answer, and the old code read it as the
      // first and quietly published nothing. Every push after that reported
      // success, because every step that could fail had succeeded. Ten watches
      // were live in the admin and invisible on the website for a day.
      //
      // A shop with a storefront and no Online Store channel does not exist,
      // so the honest reading of an empty list is that this app cannot see it.
      : {
        id: null,
        seen,
        denied: seen.length === 0
          ? 'Shopify listed no sales channels for this app, so nothing could be published to the Online Store. The app needs the read_publications and write_publications permissions.'
          : `Shopify listed ${seen.length} sales channels for this app — ${seen.join(', ')} — and none of them is called "Online Store", so nothing could be published.`,
      }
  } catch (error) {
    // Reading the list of sales channels needs the `read_publications` scope,
    // and an app without it is refused rather than handed an empty list. That
    // refusal is a fact about this app's permissions, not about the watch being
    // pushed — so it is remembered, reported once, and not allowed to discredit
    // the work that had already succeeded.
    cachedPublication = { id: null, seen: [], denied: (error as Error).message.slice(0, 300) }
  }
  return cachedPublication
}

/**
 * Publish, idempotently.
 *
 * Publishing something already published is not an error, so this is safe to
 * repeat — which matters, because the commonest way to reach this code is a
 * second run after the first was cut short.
 *
 * Hands back what went wrong instead of throwing it. This is the last and the
 * least consequential step of a push: by the time it runs, the product, its
 * price, its stock, its status and its seventeen structured fields have all
 * been written, and a product already in the shop window gains nothing from
 * it. Letting it throw reported a hundred and thirty-one watches as failing
 * when every one of them was on the shop and right — which is worse than
 * useless, because it hides the failures that are real.
 */
export async function publishToOnlineStore(productId: string): Promise<string | null> {
  const { id: publicationId, denied } = await onlineStorePublication()
  if (!publicationId) return denied

  try {
    const data = await admin<{
      publishablePublish: { userErrors: Array<{ field?: string[] | null; message: string }> }
    }>(`
      mutation Publish($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) { userErrors { field message } }
      }
    `, { id: productId, input: [{ publicationId }] })

    assertNoUserErrors(data.publishablePublish.userErrors)
    return null
  } catch (error) {
    return (error as Error).message.slice(0, 300)
  }
}

export interface SyncOutcome {
  created: number
  updated: number
  archived: number
  removed: number
  /**
   * Pages that existed but were in no sales channel, and now are.
   *
   * Counted separately from `updated` because it is a different kind of good
   * news: those watches were not changed by this run, they were revealed by
   * it. A run that fixes nothing else and this reads as "0 updated", which is
   * exactly wrong about the only thing it did.
   */
  published: number
  failed: Array<{ what: string; error: string }>
  /**
   * Structured fields the shop has no entry for.
   *
   * Not a failure — the product is live and correct without them — but the
   * theme filters on these, so a watch missing one is a watch that will not
   * appear when somebody browses by dial colour. Worth saying out loud rather
   * than leaving to be noticed.
   */
  unmatched: Array<{ stockNo: number; field: string; value: string }>
  /** Entries added to the shop's own lists, where it allows that. */
  added: Array<{ type: string; name: string }>
  /**
   * What the shop refused this app permission to do.
   *
   * Kept apart from `failed` on purpose. A missing scope is one line of setup
   * that affects every watch identically; listing it against each of them in
   * turn produces a hundred identical failures and buries the one that is
   * really a watch's own problem.
   */
  denied: string[]
  /**
   * The stock number to carry on after, or null when there is none left.
   *
   * A hundred and thirty-one watches is several minutes of somebody else's
   * API, which is longer than a web request is allowed to live. Run whole, it
   * reached the platform's ceiling and was killed — leaving a button that span
   * for five minutes and then said nothing at all, which is worse than a
   * failure, because a failure can be read.
   *
   * So the run is taken in batches, and this is where the next one starts.
   */
  nextCursor: number | null
  /** How many watches were pushed in this batch. */
  pushed: number
  /** How many were left to push when this batch began. */
  total: number
}

/**
 * How long one batch may spend pushing before it hands back.
 *
 * Forty-five seconds, because the smallest ceiling a deployment of this is
 * likely to sit under is sixty, and a batch has to finish the watch it is
 * holding and write the outcome after the clock runs out. Where the ceiling is
 * higher the deadline simply never bites: the count runs out first.
 */
const BATCH_SECONDS = 45

/**
 * Make the store match the book.
 *
 * Deliberately not atomic, and it could not be: there is no transaction
 * spanning a database and somebody else's API. So each item is applied on its
 * own and a failure is recorded against that item rather than abandoning the
 * run — nineteen watches correctly listed and one failure named is a better
 * outcome than twenty left as they were.
 *
 * `apply` is false by default. The destructive half of this plan deletes live
 * product pages, and the shape of that should be read by a person before it
 * happens.
 */
export async function runSync({ apply = false, after = null, limit }: {
  apply?: boolean
  /** The stock number the last batch finished on. Null starts from the top. */
  after?: number | null
  /** How many watches to push before handing control back to the caller. */
  limit?: number
} = {}): Promise<{
  plan: SyncPlan
  outcome: SyncOutcome | null
}> {
  // A fresh run asks the shop what this app may do, rather than trusting what
  // it was told yesterday. Both of the things it would otherwise remember are
  // answers to that question: the access token carries the scopes that were
  // granted when it was minted, and a refused sales channel is remembered so
  // it is reported once per run instead of once per watch.
  //
  // Together they made granting a permission look like it had not worked. The
  // token lasts a day, the instance lives as long as it lives, and the obvious
  // next move after changing a setting in Shopify — press Apply again — went
  // on using the credentials from before the change. The fix for "I granted
  // it and nothing happened" should not be "redeploy and wait".
  //
  // Only on the first batch: a run of a hundred and thirty-one watches is
  // seven presses of Apply, and re-minting on each of them would be asking
  // the same question six more times with nothing able to have changed.
  if (after === null) forgetCredentials()

  /**
   * When this batch must stop pushing and report, whatever is left.
   *
   * A batch was bounded by a count — twenty watches — on the assumption that
   * twenty is comfortably inside the time a request is allowed to live. That
   * is an assumption about somebody else's API on a day nobody has had yet. On
   * a slow one, or a batch full of first-time photograph uploads, twenty runs
   * past the platform's ceiling, the function is killed mid-flight, and what
   * the browser gets is not an error but a dropped connection: the button goes
   * on spinning, the progress bar sits at nothing, and the work that did
   * finish is invisible. Which is precisely the failure the batching was
   * introduced to end.
   *
   * A count cannot fix that, because the unit of work is not a constant. A
   * deadline can: whole watches are pushed until the clock says stop, and the
   * cursor carries the rest to the next batch. Every watch already finished is
   * saved before the check, so stopping early costs nothing but another round
   * trip. The ceiling it sits under is the smallest anyone is likely to have.
   */
  const deadline = Date.now() + BATCH_SECONDS * 1000

  const computed = await plan()
  if (!apply) return { plan: computed, outcome: null }

  const rates = await getRateTable()
  // Needed for every push now, not only for creations: the structured fields
  // are re-asserted each time so that anything lost is put back.
  const taxonomy = await loadMetaobjects()
  const outcome: SyncOutcome = {
    created: 0, updated: 0, archived: 0, removed: 0, published: 0,
    failed: [], unmatched: [], added: [], denied: [],
    nextCursor: null, pushed: 0, total: 0,
  }
  // The same refusal arrives once per watch; it is worth saying once.
  const refused = new Set<string>()

  // Fill the gaps the shop will accept being filled, before anything is
  // pushed, so the watches that wanted them find them.
  //
  // On the first batch only, and across every watch in the plan rather than
  // the twenty in hand — so the entries exist before any of them is pushed,
  // and the six batches that follow are not each re-scanning the whole book to
  // discover there is nothing left to create. It is the most expensive thing
  // this function does on the run where it does anything at all, and running
  // it seven times put that cost in front of every press of Apply.
  if (after === null) {
    const all = [...computed.create, ...computed.update.map((u) => u.watch)]
    const additions = await createMissing(all, taxonomy)
    outcome.added = additions.created
    if (additions.blocked) {
      logger.info('metaobject creation unavailable', { reason: additions.blocked })
      refused.add(additions.blocked)
    }
  }

  if (taxonomy) {
    for (const watch of [...computed.create, ...computed.update.map((u) => u.watch)]) {
      for (const miss of resolveMetafields(watch, taxonomy).unmatched) {
        outcome.unmatched.push({ stockNo: watch.stockNo, field: miss.type, value: miss.name })
      }
    }
  }

  // A page that already exists and is in no sales channel goes back in the
  // window now, before any pushing. Each push publishes what it sends, so in
  // a healthy shop this list is empty; when it is not, it is a handful of
  // watches that have been invisible for days, and it is one cheap call each
  // — no plan to build, no photographs to upload. Making them wait out six
  // batches of re-pushing the whole book to reach them is not a fix anybody
  // would sit through.
  if (after === null) {
    for (const item of computed.publish) {
      const warning = await publishToOnlineStore(item.productId)
      if (warning) refused.add(warning)
      else outcome.published += 1
    }
  }

  // Ordered by stock number so that "carry on after 1143" means the same thing
  // on every batch. The plan is recomputed each time — the store may have moved
  // under us — and a stable order is what makes that safe.
  const everything: Array<{
    watch: SyncWatch
    productId: string | null
    title?: string
    seoTitle?: string | null
  }> = [
    ...computed.create.map((watch) => ({ watch, productId: null as string | null })),
    ...computed.update.map((u) => ({
      watch: u.watch, productId: u.productId as string | null, title: u.title,
      seoTitle: u.seoTitle,
    })),
  ].sort((a, b) => a.watch.stockNo - b.watch.stockNo)

  const left = after === null
    ? everything
    : everything.filter((p) => p.watch.stockNo > after)
  const pushes = limit ? left.slice(0, limit) : left
  outcome.total = left.length
  /** The last watch this batch actually got to, which is where the next starts. */
  let reached: number | null = null
  /** Whether the clock, rather than the count, ended this batch. */
  let ranLong = false

  for (const { watch, productId: existing, title, seoTitle } of pushes) {
    // Checked before a watch rather than after, so the batch never starts work
    // it has no time to finish, and never leaves a half-written product.
    if (reached !== null && Date.now() > deadline) { ranLong = true; break }
    try {
      // The plan's product id wins over the one cached on the row: the plan
      // was built from what the store has now, and the cache may be pointing
      // at a page somebody deleted by hand.
      const { productId, warning, fingerprint } = await pushWatch(
        { ...watch, shopifyProductId: existing }, rates, taxonomy, title, seoTitle,
      )
      if (warning) refused.add(warning)
      await db.update(watches)
        .set({
          shopifyProductId: productId,
          shopifySyncedAt: new Date(),
          shopifyFingerprint: fingerprint,
          shopifyError: null,
        })
        .where(eq(watches.id, watch.id))
      if (existing) outcome.updated += 1
      else outcome.created += 1
    } catch (error) {
      const message = (error as Error).message.slice(0, 500)
      await db.update(watches).set({ shopifyError: message }).where(eq(watches.id, watch.id))
      outcome.failed.push({ what: `Stock ${watch.stockNo}`, error: message })
    }
    reached = watch.stockNo
    outcome.pushed += 1
  }

  // Whatever the batch actually reached, not whatever it set out to do. The
  // two were the same while only the count could end a batch.
  outcome.nextCursor = reached !== null && outcome.pushed < left.length ? reached : null

  // Hiding and deleting happen once per run, on the batch that finishes it,
  // rather than on the one that starts it. They are the irreversible half and
  // they are small — but they used to sit at the front, where they competed
  // for time with the heaviest batch of the run: the one that also has to
  // build the plan and fill in the shop's own lists. At the back they are the
  // only thing left, and if that batch is killed anyway the next press
  // re-plans and finds them still to do.
  if (outcome.nextCursor === null) {
    for (const item of computed.archive) {
      try {
        await archiveProduct(item.productId)
        outcome.archived += 1
      } catch (error) {
        outcome.failed.push({ what: item.title, error: (error as Error).message.slice(0, 500) })
      }
    }

    for (const item of computed.remove) {
      try {
        await removeProduct(item.productId)
        outcome.removed += 1
      } catch (error) {
        outcome.failed.push({ what: item.title, error: (error as Error).message.slice(0, 500) })
      }
    }
  }

  outcome.denied = [...refused]
  logger.info('storefront synced', { ...outcome, failed: outcome.failed.length })
  return { plan: computed, outcome }
}

/**
 * One watch, pushed as soon as it changes.
 *
 * Called from the mutations rather than from a schedule, because the point of
 * this is that marking a watch sold takes it off the website — and "within the
 * hour" is not that. It never throws: a storefront that cannot be reached must
 * not stop a sale being recorded, so the failure is written to the row and the
 * next reconcile picks it up.
 */
export async function pushWatchById(watchId: string): Promise<void> {
  if (!shopifyIsConfigured()) return
  try {
    const [row] = await db
      .select({
        id: watches.id,
        deletedAt: watches.deletedAt,
        shopifyProductId: watches.shopifyProductId,
      })
      .from(watches).where(eq(watches.id, watchId)).limit(1)
    if (!row) return

    /*
     * A deleted watch is taken down, not skipped.
     *
     * This used to filter deleted watches out of the lookup and return,
     * which made the push a no-op in the one case it was most needed:
     * deleting a watch calls straight into here to take its page down,
     * and instead nothing happened. The product stayed live, for sale,
     * until somebody happened to run a full sync — where it would turn
     * up as a page answering to no watch. A record deleted in the book
     * and still on the website is the worst version of this bug, because
     * every screen here agrees the watch is gone.
     *
     * Archived rather than deleted, as everywhere else: the page stops
     * being public and its history survives.
     */
    if (row.deletedAt) {
      if (row.shopifyProductId) await archiveProduct(row.shopifyProductId)
      return
    }

    const all = await syncableWatches()
    const watch = all.find((w) => w.id === watchId)
    /*
     * Not syncable any more, but it has a page. Same reasoning: whatever
     * took it out of the syncable set — a location that no longer
     * publishes, a status that is not listed — is a reason to take the
     * page down rather than to leave it exactly as it was.
     */
    if (!watch) {
      if (row.shopifyProductId) await archiveProduct(row.shopifyProductId)
      return
    }

    const rates = await getRateTable()
    const { productId, warning } = await pushWatch(watch, rates)
    if (warning) logger.warn('storefront push incomplete', { watchId, warning })
    await db.update(watches)
      .set({ shopifyProductId: productId, shopifySyncedAt: new Date(), shopifyError: null })
      .where(eq(watches.id, watchId))
  } catch (error) {
    const message = (error as Error).message.slice(0, 500)
    logger.warn('storefront push failed', { watchId, error: message })
    await db.update(watches).set({ shopifyError: message })
      .where(eq(watches.id, watchId)).catch(() => undefined)
  }
}

/** Which watches the storefront is currently out of step with. */
export async function syncHealth(): Promise<{
  configured: boolean
  listed: number
  failing: number
  lastSyncedAt: Date | null
  /** What the failures actually say, which is the only useful part of a count. */
  errors: Array<{ stockNo: number; message: string }>
  /** Values the shop has no entry for, so they can be added rather than missed. */
  unmatched: Array<{ field: string; value: string; count: number }>
  /** Places whose stock is deliberately kept off the shop, and how much. */
  withheld: Array<{ name: string; count: number }>
  /**
   * Pages that exist, are meant to be live, and are in no sales channel.
   *
   * The counterpart to `withheld`: that one is stock held back on purpose,
   * this one is stock held back by accident, and from the website the two look
   * identical. Named here because this is the page somebody opens to ask why a
   * watch is not on the site, and until now the answer to the commonest cause
   * was not on it — the push knew, said so in a toast, and the toast went.
   */
  invisible: Array<{ sku: string | null; title: string }>
  /**
   * What the shop says this app may put in its window, asked plainly.
   *
   * Publishing is the last step of a push and the one that can fail while
   * leaving the watch entirely correct, so it reports rather than throws — and
   * a report that only ever reached a toast was a report nobody had twenty
   * minutes later. Worse, the commonest failure was silent: an app that may
   * not see the sales channels is handed an empty list rather than an error.
   *
   * So the page asks the question directly, on load, with no push involved.
   * One cheap query, and the answer is either the name of the channel or the
   * reason there isn't one — which is the difference between a day of
   * guessing and a sentence.
   */
  channel: { name: string | null; refusal: string | null; seen: string[]; granted: string[] }
}> {
  const rows = await db
    .select({
      listed: sql<number>`count(*) filter (where ${watches.shopifyProductId} is not null)`,
      failing: sql<number>`count(*) filter (where ${watches.shopifyError} is not null)`,
      lastSyncedAt: sql<Date | null>`max(${watches.shopifySyncedAt})`,
    })
    .from(watches)
    .where(isNull(watches.deletedAt))
  const row = rows[0]
  // Four readings, three of which are somebody else's API. Taken together
  // rather than one after another: the page is one page and it should not take
  // four round trips' worth of waiting to draw.
  const [errors, unmatched, withheld, invisible, channel] = await Promise.all([
    recentErrors(), unmatchedValues(), withheldLocations(), invisibleProducts(), channelHealth(),
  ])
  return {
    configured: shopifyIsConfigured(),
    // Aggregates come back from the driver as strings, not numbers.
    listed: Number(row?.listed ?? 0),
    failing: Number(row?.failing ?? 0),
    // And a timestamp out of a raw `max()` is whatever the driver decided to
    // make of it — a Date on one path, a string on another. The caller formats
    // it, so handing it something that only sometimes has `toISOString` is how
    // a settings page renders perfectly until the first sync has run and then
    // starts throwing.
    lastSyncedAt: asDate(row?.lastSyncedAt),
    errors,
    unmatched,
    withheld,
    invisible,
    channel,
  }
}

/**
 * Which sales channel the shop will let this app publish to.
 *
 * Read fresh, not from the run's cache: somebody reading this page has
 * usually just changed a permission in Shopify and wants to know whether it
 * took.
 */
async function channelHealth(): Promise<{
  name: string | null
  refusal: string | null
  seen: string[]
  granted: string[]
}> {
  if (!shopifyIsConfigured()) return { name: null, refusal: null, seen: [], granted: [] }
  try {
    // Both caches, not just the publication one. The token carries the scopes
    // it was minted with and lasts a day, so a page that dropped only the
    // refusal would re-ask the same question with the same stale credentials
    // and print the same stale answer — to somebody who has just changed a
    // permission and is looking at this page to find out whether it worked.
    forgetCredentials()
    const [channel, granted] = await Promise.all([
      onlineStorePublication(),
      grantedScopes(),
    ])
    return {
      name: channel.id ? 'Online Store' : null,
      refusal: channel.denied,
      seen: channel.seen,
      granted,
    }
  } catch (error) {
    return { name: null, refusal: (error as Error).message.slice(0, 300), seen: [], granted: [] }
  }
}

/**
 * What the shop has actually granted this app, as opposed to what it asks for.
 *
 * Shopify's own words: declaring a scope is not the same as having it. A
 * scope takes effect when the store approves it, which for an app in your own
 * organisation happens when the app is opened — not when the version carrying
 * it is released. So the list in the Dev Dashboard and the list the token
 * carries can disagree for days, and every screen on both sides looks right
 * while they do.
 *
 * This is the one question that settles it, and it needs no scope of its own.
 * Without it the only evidence was a refusal that named one missing
 * permission at a time, which answers "why did this fail" and never "what
 * have I actually got".
 */
async function grantedScopes(): Promise<string[]> {
  try {
    const data = await admin<{
      currentAppInstallation: { accessScopes: Array<{ handle: string }> }
    }>(`{ currentAppInstallation { accessScopes { handle } } }`, {})
    return data.currentAppInstallation.accessScopes.map((scope) => scope.handle).sort()
  } catch {
    // Not worth failing the reading over: the refusal above is the headline,
    // and this is the detail underneath it.
    return []
  }
}

/**
 * Stock the shop is holding out of its own window.
 *
 * Asked of Shopify rather than of this database, because the fault being
 * looked for is precisely the one where this side believes everything went
 * well. The push writes the product, its price, its stock and its seventeen
 * structured fields, and then attaches it to the Online Store as a last and
 * separate act; when only that last act fails, every record here says the
 * watch is listed and synced, and it is — in the admin, and nowhere a
 * customer can reach.
 *
 * Capped, like the other readings on this page: the useful information is
 * that it is happening and to roughly how much, and a list of a hundred
 * titles is a list nobody reads.
 */
async function invisibleProducts(): Promise<Array<{ sku: string | null; title: string }>> {
  if (!shopifyIsConfigured()) return []
  try {
    const computed = await plan()
    return computed.publish.slice(0, 25).map((item) => ({ sku: item.sku, title: item.title }))
  } catch {
    // A reading that cannot be taken is not worth failing the page over.
    return []
  }
}

/**
 * Where stock is being held back from the shop on purpose.
 *
 * Here because this is the page somebody opens to ask why a watch is not on
 * the website, and the answer is now sometimes "because of where it is" — a
 * setting that lives on another page entirely. Without this the page shows a
 * count of what IS on the shop and says nothing whatsoever about the rest,
 * so the only way to find the switch is to already know it exists.
 *
 * Counted rather than listed: the point is to name the place and send
 * somebody to it, not to reproduce the stock list.
 */
async function withheldLocations(): Promise<Array<{ name: string; count: number }>> {
  const rows = await db
    .select({ name: locations.name, count: sql<number>`count(*)` })
    .from(watches)
    .innerJoin(locations, eq(locations.id, watches.locationId))
    .where(and(
      isNull(watches.deletedAt),
      // Either switch keeps it off the shop, so either belongs in the count
      // of what is being withheld and where to go and look at it.
      or(eq(locations.publishToStorefront, false), eq(locations.isOnHand, false)),
      inArray(watches.status, [...HELD_STATUSES]),
    ))
    .groupBy(locations.name)
    .orderBy(locations.name)

  return rows.map((row) => ({ name: row.name, count: Number(row.count) }))
}

/**
 * Values this system holds that the shop has no entry for.
 *
 * Computed rather than remembered, so it is true now rather than true at the
 * end of the last run. These are not errors — the watch is listed, priced and
 * correct without them — but the shop filters on them, so a material with no
 * entry is a material nobody can browse by. Naming them is the difference
 * between a gap somebody can close and one they will never find.
 */
async function unmatchedValues(): Promise<Array<{ field: string; value: string; count: number }>> {
  if (!shopifyIsConfigured()) return []
  try {
    const [stock, taxonomy] = await Promise.all([syncableWatches(), loadMetaobjects()])
    const tally = new Map<string, { field: string; value: string; count: number }>()

    for (const watch of stock) {
      if (!HELD_FOR_SHOP.has(watch.status)) continue
      for (const miss of resolveMetafields(watch, taxonomy).unmatched) {
        const key = `${miss.type}:${normalise(miss.name)}`
        const seen = tally.get(key)
        if (seen) seen.count += 1
        else tally.set(key, { field: miss.type, value: miss.name, count: 1 })
      }
    }

    return [...tally.values()].sort((a, b) => b.count - a.count).slice(0, 25)
  } catch {
    // A reading that cannot be taken is not worth failing the page over.
    return []
  }
}

const HELD_FOR_SHOP = new Set(['IN_STOCK', 'RESERVED', 'SALE_AGREED'])

/**
 * The failures, in the shop's own words.
 *
 * A page that says "131 failing" and nothing else tells somebody only that
 * they cannot fix it. The message Shopify refused with is the whole of the
 * useful information, so it belongs on the screen rather than in a log nobody
 * can reach. Distinct messages only: a hundred and thirty-one copies of one
 * sentence is the same sentence.
 */
async function recentErrors(): Promise<Array<{ stockNo: number; message: string }>> {
  const rows = await db
    .select({ stockNo: watches.stockNo, message: watches.shopifyError })
    .from(watches)
    .where(and(isNull(watches.deletedAt), isNotNull(watches.shopifyError)))
    .orderBy(watches.stockNo)
    .limit(200)

  const seen = new Set<string>()
  const distinct: Array<{ stockNo: number; message: string }> = []
  for (const row of rows) {
    const message = (row.message ?? '').trim()
    if (!message || seen.has(message)) continue
    seen.add(message)
    distinct.push({ stockNo: row.stockNo, message })
    if (distinct.length >= 5) break
  }
  return distinct
}

function asDate(value: unknown): Date | null {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  const parsed = new Date(String(value))
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/**
 * Forget the storefront's ids, so the next sync re-matches from scratch.
 *
 * Scoped the same way for photographs as for products. Forgetting one
 * watch's link used to clear every media id in the table, which was harmless
 * while nothing read that column and is not now: it would make the next push
 * upload every photograph of every watch in the book again.
 */
export async function forgetLinks(watchIds?: string[]): Promise<void> {
  const scope = watchIds?.length ? watchIds : null
  await db.update(watches)
    .set({ shopifyProductId: null, shopifySyncedAt: null, shopifyError: null })
    .where(scope ? inArray(watches.id, scope) : sql`true`)
  await db.update(watchImages)
    .set({ shopifyMediaId: null })
    .where(scope ? inArray(watchImages.watchId, scope) : sql`true`)
}

/**
 * What the editor needs to know about the shop: its vocabulary, and the gaps.
 *
 * Two things that have to agree, so they are computed together from the same
 * two reads rather than twice over.
 *
 * `choices` is the shop's own wording per field, to be offered as somebody
 * types. This is the whole point of the screen: a dial typed as "Aubergine"
 * is a field filled in and a watch nobody can filter to, because the shop has
 * no Aubergine. Offering the list turns filling fields in into filling them
 * in usefully.
 *
 * `unmatched` is the same question asked backwards — which values already
 * recorded have no entry in the shop — and it is deliberately computed by
 * `resolveMetafields`, the function the push itself uses. Reimplementing the
 * match here with `normalise` and a Set would have been fewer lines and would
 * have disagreed with the push the first time somebody added an alias: the
 * aliases say "Olive green" is the shop's Green, and a second matcher that
 * did not know would flag a value that pushes perfectly well.
 */
export async function shopVocabulary(): Promise<{
  choices: Record<string, string[]>
  unmatched: Record<string, string[]>
}> {
  const empty = { choices: {}, unmatched: {} }
  if (!shopifyIsConfigured()) return empty
  try {
    const [entries, stock] = await Promise.all([metaobjectEntries(), syncableWatches()])
    const index = indexMetaobjects(entries)

    const choices: Record<string, string[]> = {}
    for (const entry of entries) {
      const list = choices[entry.type] ?? (choices[entry.type] = [])
      if (!list.includes(entry.displayName)) list.push(entry.displayName)
    }
    for (const list of Object.values(choices)) list.sort((a, b) => a.localeCompare(b))

    /**
     * Material is this system's list now, not the shop's.
     *
     * Everything written to a product goes through `materialGroup` and comes
     * out as one of nine, so suggesting the shop's own entries here would
     * offer words that cannot survive a push: pick "Oystersteel" off the list
     * and the product ends up filed under Steel, which is right and is not
     * what the editor said would happen. The nine are offered instead, in the
     * order they are declared rather than alphabetically — the golds together,
     * then the single metals, then the two-tones.
     *
     * Suggestions, not a rule. The field is still free text, and anything
     * typed into it is grouped on the way out exactly as before.
     */
    choices.material = [...MATERIAL_GROUPS]

    const unmatched: Record<string, string[]> = {}
    for (const watch of stock) {
      const missing = resolveMetafields(watch, index).unmatched.map((miss) => miss.type)
      if (missing.length) unmatched[watch.id] = missing
    }

    return { choices, unmatched }
  } catch {
    // The shop being unreachable makes the editor less helpful, not unusable:
    // every field still saves, there is simply nothing to suggest.
    return empty
  }
}
