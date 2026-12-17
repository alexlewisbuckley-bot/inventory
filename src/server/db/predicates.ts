import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import type { AnyColumn } from 'drizzle-orm'
import { customers, sales, watchImages } from './schema'
import { PUBLISHABLE_ORIGIN, type ImageKind } from '@/lib/enums'

/**
 * A sale that still counts.
 *
 * There are now two ways a sale can stop counting — soft deletion and voiding —
 * and a query that remembers only the first silently reports revenue from an
 * invoice that was cancelled. Keeping the predicate in one place means adding a
 * third condition later is a single edit rather than a hunt, and the guard in
 * tests/sale-filters.test.ts fails the build if a query is written by hand
 * instead of using this.
 */
export function liveSale(): SQL {
  return and(isNull(sales.deletedAt), isNull(sales.voidedAt))!
}

/**
 * What a ledger row calls the buyer.
 *
 * The account's name where the row is filed against one, and whatever was
 * typed on the day where it is not.
 *
 * Here rather than in one repository because there are three ledgers and
 * they each had their own answer. Every row on the sales screen carries a
 * name from a different column — a sale's `customerName`, a brokered
 * deal's `soldTo`, a buy-back's `customerName` — all of them free text
 * saved at the moment of recording. So one buyer read differently
 * depending on which kind of deal the row was and who was at the
 * keyboard: Alex had a single account in the book and a ledger showing
 * his sale under his name and his commission under his company's.
 *
 * Fixing that for sales alone was fixing a third of it, which is how he
 * came to report the same fault twice. One rule, passed the column to
 * fall back to.
 *
 * The typed name is not lost: it stays on the row and is still what the
 * correction dialog opens on. It is simply no longer what the ledger
 * prints when the book knows better.
 */
export function buyerName(fallback: AnyColumn | SQL) {
  return sql<string | null>`coalesce(
    nullif(trim(coalesce(${customers.firstName}, '') || ' ' || coalesce(${customers.lastName}, '')), ''),
    nullif(trim(coalesce(${customers.company}, '')), ''),
    ${fallback}
  )`
}

/**
 * Stock you can put your hands on.
 *
 * Alex: "Please ensure the hidden / inactive watches do not show up on search
 * for staff, they are seeing various watches that are in inactive locations."
 *
 * A location carries a switch the Locations screen calls Active, which is the
 * `is_on_hand` column: off for a courier's bag and for another country. Stock
 * standing somewhere that is off is still ours and still counted in capital
 * and in the reports, and it is deliberately absent from the stock list —
 * trackable only from the location itself.
 *
 * This existed as the same sub-select written out by hand in a dozen queries,
 * which is why two of them did not have it: the palette's search returned
 * watches the stock list hides, and Today counted 294 held beside a sidebar
 * reading 198. One predicate, and a guard in tests/stock-visibility.test.ts
 * that fails the build if the thirteenth query writes it out again.
 *
 * A sub-select on the id rather than a condition on a joined `locations` row,
 * because several of the callers join brands alone and a WHERE naming a table
 * that is not in the FROM is a 500.
 */
export function onHandStock(column = 'watches.location_id'): SQL {
  return sql.raw(`${column} IN (SELECT l.id FROM locations l WHERE l.is_on_hand)`)
}

/**
 * The images a public surface may serve.
 *
 * Alex: "please make sure these images scanned dont make themselves shown
 * on website at any costs this is private confidential images used for
 * scanning information that public should never see."
 *
 * Both halves, in one place. The kind says what is in the picture and
 * keeps warranty cards and identity documents off a public URL. The
 * origin says whether anybody ever chose to publish it, and is the half
 * that was missing: a photograph taken to be read — a tray on a desk, a
 * guarantee card held beside the piece — contains a watch, is classified
 * WATCH quite correctly, and was published on the strength of it.
 *
 * Written here rather than at each of the seven queries that gate a
 * public surface, because seven places that must each remember a rule is
 * six places that can forget it. A new surface gets the rule by using
 * this; `tests/public-images.test.ts` fails if one does not.
 */
export function publiclyVisibleImage(kinds: readonly ImageKind[] = ['WATCH']) {
  return and(
    inArray(watchImages.kind, [...kinds]),
    eq(watchImages.origin, PUBLISHABLE_ORIGIN),
  )
}

/** The same rule, for the raw SQL the sync and the portals are built from. */
export const PUBLIC_IMAGE_SQL = sql`i.kind = 'WATCH' AND i.origin = ${PUBLISHABLE_ORIGIN}`
