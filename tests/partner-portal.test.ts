import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PARTNER_ORDER_STATUSES, PARTNER_ORDER_STATUS_LABELS } from '@/lib/enums'
import { partnerPrice } from '@/lib/partner-rate'
import {
  activeCount, applyFilters, buildGroups, priceBands, sizeBands, wearsOf, NO_FILTERS,
} from '@/components/portal/filters'
import { can } from '@/lib/permissions'

const read = (path: string) => readFileSync(path, 'utf8')
const migration = read('src/server/db/migrations/0061_partner_portal_and_orders.sql')
const service = read('src/server/services/partner-portal-service.ts')
const orders = read('src/server/services/partner-order-service.ts')
const action = read('src/app/actions/partner-portal.ts')
const staffAction = read('src/app/actions/partners.ts')
const page = read('src/app/p/[token]/page.tsx')
const imageRoute = read('src/app/p/[token]/image/[id]/route.ts')
const room = read('src/components/portal/PortalRoom.tsx')
const rail = read('src/components/portal/FilterRail.tsx')
const card = read('src/components/portal/WatchCard.tsx')
const gate = read('src/components/portal/PortalGate.tsx')
const held = read('src/components/reference/HeldStock.tsx')
const partnersPage = read('src/app/(app)/partners/page.tsx')
const doorPass = read('src/server/auth/door-pass.ts')
const portalPass = read('src/server/auth/portal-pass.ts')

/**
 * The partner portal: the door a company comes through, and what happens when
 * they take something.
 *
 * Alex: "a portal similar to the resellers for purchasing, aquiring and
 * running incentives within their respective businesses." Step two of three.
 * The door is the trade room's, because it is the same problem and that one
 * has already met reality; what is new here is a price per company and an
 * order that takes a watch off the market.
 */

describe('the door', () => {
  it('is a token and a passphrase, not an account', () => {
    /*
     * The people using this are buyers at another company.
     *
     * Giving them user rows would mean a role, a password reset flow and a
     * seat in this system for somebody who needs to look at a list twice a
     * month — and every one of those is a thing that can be got wrong in a
     * way that reaches our stock.
     */
    expect(migration).toContain('portal_token text')
    expect(migration).toContain('portal_password_hash text')
    expect(service).toContain('hashPassword(value)')
    expect(service).not.toMatch(/insert\(users\)/)
  })

  it('opens nothing until both halves exist', () => {
    /*
     * Issuing a token and setting a passphrase are two steps, and between
     * them the link must open nothing. Otherwise the gap is a public page
     * showing live stock and what we are prepared to take for it.
     */
    expect(service).toContain('if (!row || !row.passwordHash) return null')
  })

  it('answers a bad passphrase and a dead link the same way', () => {
    // Otherwise this is a way to find out which partner links are real.
    expect(action).toContain("message: 'That passphrase was not recognised.'")
    const missing = action.slice(action.indexOf('if (!door)'))
    expect(missing.slice(0, 300)).toMatch(/await verifyPassword/)
  })

  it('is a different door from the trade room', () => {
    // Different companies, different stock, different prices. A shared cookie
    // is the only thing needed to hand one of them the other's.
    expect(portalPass).toContain("prefix: 'osw_portal'")
    expect(portalPass).toMatch(/path: \(token\) => `\/p\/\$\{token\}`/)
  })

  it('shares one implementation with the trade room rather than a copy', () => {
    /*
     * Two copies of a sign-in dance is how the browser harnesses drifted —
     * one waiting for the wrong event, another hard-coding a path that moved.
     * A second copy of THIS one would drift in a place where drifting means
     * somebody stays signed in after a passphrase changes.
     */
    expect(portalPass).toContain("from './door-pass'")
    expect(read('src/server/auth/trade-pass.ts')).toContain("from './door-pass'")
    expect(doorPass).toMatch(/payload\.fp === fingerprint\(token, passwordHash, setAt\)/)
  })

  it('does not let a forwarded image link be the whole room', () => {
    // The passphrase has to guard the pictures as well as the page, or it
    // guards the page and nothing on it.
    expect(imageRoute).toContain('hasPortalPass(params.token')
    expect(imageRoute).toContain("'X-Robots-Tag': 'noindex, nofollow'")
    expect(imageRoute).toContain("'Cache-Control': 'private, max-age=3600'")
  })

  it('does not cost a stock query to answer a wrong passphrase', () => {
    expect(page.indexOf('await hasPortalPass(')).toBeLessThan(page.indexOf('await getPortalRoom('))
  })

  it('tells a search engine and a link preview nothing', () => {
    expect(page).toContain('robots: { index: false, follow: false, nocache: true }')
    expect(page).toContain("title: 'Partner access'")
  })
})

describe('what a partner is shown', () => {
  it('leaves held stock out entirely rather than marking it taken', () => {
    /*
     * Alex: "Competative landscape doesn't work as it could be held by a
     * retail customer so it should just dissapear if held / reserved."
     *
     * A hold says nothing about partner demand — it is just as likely a
     * walk-in with a deposit down — so a portal that showed "reserved" would
     * be inventing a story about scarcity out of our own shop floor.
     */
    expect(service).toContain("eq(watches.status, 'IN_STOCK')")
    expect(service).not.toMatch(/'RESERVED'[^\n]*onOffer|status IN \('IN_STOCK', 'RESERVED'/)
    expect(room).not.toMatch(/Reserved by|Taken|On hold for another/)
  })

  it('leaves out stock nobody has priced', () => {
    // A watch with no asking price cannot be discounted into one, and quoting
    // off a blank is how a piece leaves at a number nobody chose.
    expect(service).toContain('${watches.estSaleGbp} IS NOT NULL')
  })

  it('works the price out from the rate rather than reading one back', () => {
    // The floor travels with it now: the rate decides the price until it
    // would go below what another dealer is quoted, and then the trade price
    // does.
    expect(service).toContain('partnerPrice(row.askingGbp, door.discountBps, row.tradeGbp)')
  })

  it('shows them their own holds, so the portal has not eaten them', () => {
    /*
     * A partner reserves a watch and it vanishes from the list — which is the
     * rule above working. Without their own orders beside it, the page reads
     * as having swallowed the thing they just asked for.
     */
    expect(service).toContain('.from(partnerOrders)')
    expect(room).toContain('On hold for you')
    /*
     * Held now means the order says so AND the watch agrees. The order was
     * once the only word on it, and the two drifted the moment a watch came
     * off hold by any route but the Release button — leaving a partner told a
     * piece was theirs while it was back on sale to everybody.
     */
    expect(room).toContain("order.status === 'PLACED' && order.watchStatus === 'RESERVED'")
  })

  it('shows words rather than the values we store', () => {
    /*
     * A partner reading "BOX_ONLY" under a watch is being shown the inside of
     * a database. "Not recorded" is dropped as well: on a page that is
     * selling something, a line admitting we did not write it down adds
     * nothing a blank does not already say.
     */
    expect(room).toContain('BOX_PAPERS_LABELS[item.boxPapers as BoxPapers]')
    expect(room).toContain("item.boxPapers !== 'UNKNOWN'")
    expect(room).toContain('CONDITION_LABELS[item.condition as Condition]')
  })

  it('never shows a trade photograph', () => {
    /*
     * Alex: "do not use any trade images what so ever."
     *
     * A trade shot is a record picture — taken to prove a piece is in hand,
     * marks and all, on whatever surface was nearest. A dealer wants exactly
     * that. A partner is buying the watch for somebody's wrist, and a page
     * asking a negotiated price with a record picture on it undercuts the
     * price it is asking.
     */
    /*
     * Through the shared rule now, which carries the kind and where the
     * photograph came from. A scan of somebody's paperwork contains a
     * watch and was published on the strength of it; see migration 0082.
     */
    expect(service).toContain('${PUBLIC_IMAGE_SQL}')
    expect(service).not.toMatch(/kind IN \('WATCH', 'TRADE'\)/)
    expect(service).toContain("${watchImages.kind} = 'WATCH'")
  })

  it('lists nothing it cannot show a photograph of', () => {
    /*
     * Asked for in the query rather than filtered afterwards, so the count on
     * the page and the rows on the page agree. A card reading "no photograph"
     * is a line of text claiming we have something, and a partner cannot
     * judge a watch from it anyway.
     */
    expect(service).toContain('sql`EXISTS (\n        SELECT 1 FROM watch_images i')
  })

  it('can be filtered the way any shop can', () => {
    /*
     * Two hundred watches is past the point where a list is browsable. Alex:
     * "add filtering like it is any other website to find watch easily."
     *
     * The options come from the stock rather than from a fixed list: a brand
     * row offering Patek when there is none in the building returns nothing,
     * which reads as the page being broken rather than as us not having one.
     */
    const groups = buildGroups(
      [
        { ...BARE, brandName: 'Rolex', priceGbp: 1_000_000 },
        { ...BARE, brandName: 'Rolex', priceGbp: 3_000_000 },
        { ...BARE, brandName: 'Omega', priceGbp: 3_000_000 },
      ],
      NO_FILTERS,
    )
    const brands = groups.find((group) => group.key === 'brand')
    expect(brands?.options.map((option) => option.label)).toEqual(['Rolex', 'Omega'])
    // Biggest first: "Rolex 2" says how much of the case it is before anybody
    // taps it, and the one most people want belongs at the top of the rail
    // rather than wherever the alphabet left it.
    expect(brands?.options.map((option) => option.count)).toEqual([2, 1])
    expect(room).toContain("if (sort === 'priceUp')")
  })

  it('lays out five to a row with cards that cannot go ragged', () => {
    /*
     * One watch called "Royal Oak Offshore Chronograph" would otherwise drop
     * the button on its card below the four beside it, and the row reads as
     * broken.
     */
    expect(card).toContain('2xl:grid-cols-5')
    expect(card).toContain('flex h-full flex-col')
    expect(card).toContain('line-clamp-2 min-h-[2.6em]')
    expect(card).toContain('line-clamp-1 min-h-[1.3em]')
    // And the button is pushed to the bottom rather than landing wherever the
    // name above it finished.
    expect(card).toContain('mt-auto')
  })

  it('states the rate once rather than badging every row', () => {
    // A page that says "8.5% off" forty times reads as a sale. This is not a
    // sale; it is what this company always pays.
    expect(room).toContain('off our asking price')
    expect(room.match(/percentFromBps/g)).toHaveLength(2)
  })
})

describe('taking one off the market', () => {
  it('checks the watch again at the moment of the order', () => {
    /*
     * The list was true when it rendered. Between then and the button there
     * is a walk-in, another partner, and anybody on the shop floor marking
     * the piece sold — and the whole purpose of a hold is that the second
     * person to ask is told no.
     */
    expect(service).toContain("if (watch.status !== 'IN_STOCK')")
    expect(service).toContain('That watch has just gone')
  })

  it('cannot promise one watch to two companies', () => {
    /*
     * In the database, not in a check. Two partners reserving the same piece
     * seconds apart is a race that reading-then-writing does not win, and the
     * losing half of it is a watch sold twice.
     */
    expect(migration).toContain('CREATE UNIQUE INDEX IF NOT EXISTS partner_orders_live_watch_idx')
    expect(migration).toContain("ON partner_orders (watch_id) WHERE status = 'PLACED'")
  })

  it('puts the watch on hold and says who for', () => {
    expect(service).toContain("status: 'RESERVED'")
    expect(service).toContain('(partner order)')
  })

  it('attributes the audit to nobody rather than to a member of staff', () => {
    /*
     * There is no session here. Naming a person would be a lie in the one log
     * that has to be literally true, and the company's name is the fact that
     * actually answers "who did this".
     */
    expect(service).toContain('actorId: null')
    expect(service).toContain('held for ${door.name}')
  })

  it('checks the pass in the action as well as on the page', () => {
    /*
     * A server action is a route like any other. Without this the passphrase
     * guards the list and nothing on it, and anybody holding the link could
     * take stock off the market without ever getting through the door.
     */
    /*
     * Both of them, sliced out and checked separately.
     *
     * Asserting the string appears somewhere in the file passed happily with
     * the single order's guard removed, because the bulk one still had it —
     * a test that cannot tell which door it is looking at.
     */
    for (const name of ['placeOrderAction', 'placeOrdersAction']) {
      const start = action.indexOf(`export async function ${name}`)
      const end = action.indexOf('export ', start + 10)
      const body = action.slice(start, end === -1 ? undefined : end)
      expect(body, `${name} must check the pass`)
        .toContain('await hasPortalPass(token, door.passwordHash, door.passwordSetAt)')
    }
  })

  it('takes no money and says so', () => {
    /*
     * No card, no checkout, no integration. An order here is a hold and a
     * phone call; the invoice is raised on this side the ordinary way, which
     * is also where the money is actually agreed.
     */
    expect(room).toContain('Nothing is charged')
    expect(service).not.toMatch(/stripe|paypal|checkout\.|chargeCard|takePayment/i)
  })
})

describe('what an order remembers', () => {
  it('keeps the price that was agreed, not a live one', () => {
    /*
     * This is not the stored partner price the rate deliberately avoids. That
     * would be a price kept alongside a live one, which goes stale and then
     * quotes a figure we no longer offer. This is history: what was promised
     * at a moment that has already happened, and repricing the watch
     * afterwards must not move it.
     */
    expect(migration).toContain('asking_at_order integer NOT NULL')
    expect(migration).toContain('discount_bps_at_order integer NOT NULL')
    expect(migration).toContain('price_at_order integer NOT NULL')
    expect(service).toContain('askingAtOrder: watch.askingGbp')
    expect(service).toContain('discountBpsAtOrder: door.discountBps')
  })

  it('agrees with the arithmetic the page quoted', () => {
    // The same function on both sides, so what somebody clicked and what gets
    // written down cannot be two different numbers.
    expect(partnerPrice(12_000_000, 850)).toBe(10_980_000)
    expect(service).toContain('partnerPrice(watch.askingGbp, door.discountBps, watch.tradeGbp)')
  })
})

describe('a hold ends when a person ends it', () => {
  it('has no expiry anywhere', () => {
    /*
     * Alex: "If they reserve the watches they should go on hold and we have a
     * way to retract them if payment isn't made manually."
     *
     * A hold that aged out on its own would put a watch back on offer in the
     * middle of a conversation nobody here knew was still running — and the
     * piece would be sold twice before anybody noticed it had come back.
     */
    expect(PARTNER_ORDER_STATUSES).not.toContain('EXPIRED')
    // The column, not the word: the migration's own comment says why there is
    // no expiry, and a test that forbade the explanation would be asking for
    // the reasoning to be deleted.
    expect(migration).not.toMatch(/expires_at|expires timestamptz/)
    expect(orders).not.toMatch(/expires_at|setTimeout|cron/)
  })

  it('reads as a hold on the screen, because that is the word on the stock', () => {
    expect(PARTNER_ORDER_STATUS_LABELS.PLACED).toBe('On hold')
  })

  it('shows what is held, for whom and since when', () => {
    // A hold that never expires needs somewhere it is visible and ageing, or
    // a watch sits off the market for six weeks because a thread went quiet.
    expect(held).toContain('On hold for a partner')
    expect(held).toContain('function daysSince')
    expect(orders).toContain('.orderBy(partnerOrders.placedAt)')
  })

  it('puts that list above the register, not below it', () => {
    expect(partnersPage.indexOf('<HeldStock')).toBeLessThan(partnersPage.indexOf('<PartnerManager'))
  })

  it('returns the watch to stock, in the same transaction as the release', () => {
    /*
     * A released order over a reserved watch is a piece nobody can sell and
     * nobody can see the reason for; a watch back in stock under a live order
     * sells twice.
     */
    expect(orders).toContain('await withTransaction')
    expect(orders).toContain("status: 'RELEASED'")
    expect(orders).toContain("set({ status: 'IN_STOCK'")
  })

  it('does not un-sell a watch that moved on in the meantime', () => {
    // Being sold is the happy ending for a hold, not a conflict — and forcing
    // IN_STOCK would undo an invoice somebody has already raised.
    expect(orders).toContain("if (row.status === 'RESERVED')")
  })

  it('tells our team, not the partner', () => {
    /*
     * Alex was explicit. A company sitting on a hold for three weeks gets a
     * phone call from somebody here, not an automated email informing them
     * their reservation has lapsed.
     */
    expect(orders).toContain("eq(users.role, 'OWNER')")
    /*
     * Nothing leaves this building when a hold is released. The buyer's email
     * IS carried through to the held-stock list — that is how somebody here
     * rings the right person — but it is never written to, from here or from
     * the portal service.
     */
    expect(orders).not.toMatch(/sendMail\(|sendWhatsApp\(/)
    expect(service).not.toMatch(/sendMail\(/)
    expect(held).toContain('placedByEmail')
  })

  it('does not notify whoever just did it', () => {
    // Nobody needs telling what they did ten seconds ago, and an owner
    // working through a list of stale holds would otherwise be notifying
    // themselves once per release.
    expect(orders).toContain('if (person.id === notice.exceptUserId) continue')
    expect(orders).toContain('exceptUserId: actor.id')
  })
})

describe('buying several at once', () => {
  const action = read('src/app/actions/partner-portal.ts')

  it('reserves a basket rather than one dialog at a time', () => {
    /*
     * Alex: "think about more features like bulk select and order for
     * somebody trying to purchase multiple watches."
     *
     * A company buying for five directors was placing five orders through
     * five dialogs, typing its name into each. That is the ordinary case for
     * a partner, not an edge one — and doing it one at a time is also how
     * somebody gives up halfway and rings instead.
     */
    expect(service).toContain('export async function placeOrders')
    expect(room).toContain('placeOrdersAction.bind(null, token)')
    expect(room).toContain('name="watchIds"')
  })

  it('does not throw away four good reservations because a fifth has gone', () => {
    /*
     * Deliberately not one transaction. An all-or-nothing basket would lose
     * four watches a partner can have because a fifth sold this morning, and
     * leave them to work out which.
     */
    const bulk = service.slice(
      service.indexOf('export async function placeOrders('),
      service.indexOf('export const MAX_BULK_ORDER'),
    )
    // Each one placed on its own, inside a try, so a failure is recorded and
    // the loop carries on rather than taking the basket down with it.
    expect(bulk).toContain('for (const watchId of watchIds.slice(0, MAX_BULK_ORDER))')
    expect(bulk).toContain('await placeOrder(token, { watchId, ...details })')
    expect(bulk).toContain('} catch (error) {')
    expect(bulk).toContain('missed.push({')
    // And not wrapped in one transaction, which would undo the good ones.
    expect(bulk).not.toContain('withTransaction')
  })

  it('reports a partly full basket as a success, because it is', () => {
    // Four reserved and one gone is a good outcome. Calling the whole thing a
    // failure is the one way to make somebody think they have nothing.
    expect(action).toContain('${outcome.taken.length} reserved. ${outcome.missed.length} had already gone.')
    expect(action).toContain("if (outcome.taken.length === 0)")
  })

  it('stops counting the basket once it has been taken', () => {
    /*
     * The basket is drawn from the stock list, and reserved pieces leave it
     * immediately — so the header read "Reserve these 0 watches · AED 0"
     * above a message saying three were reserved.
     */
    expect(room).toContain("${state.taken} reserved for you")
    expect(room).toContain('state.ok ? (')
  })

  it('says which ones had gone rather than rolling them into a total', () => {
    // Hiding the miss is how somebody turns up expecting five.
    expect(room).toContain('state.missed && state.missed.length > 0')
  })

  it('checks the pass before taking stock off the market in bulk', () => {
    const bulk = action.slice(action.indexOf('export async function placeOrdersAction'))
    expect(bulk).toContain('await hasPortalPass(token, door.passwordHash, door.passwordSetAt)')
  })

  it('caps one basket, because the page could post any list it liked', () => {
    // Not a commercial limit — a partner may buy the whole case, one basket
    // after another. It is a guard on a loop that moves a watch each time.
    expect(service).toContain('export const MAX_BULK_ORDER = 25')
    expect(service).toContain('watchIds.slice(0, MAX_BULK_ORDER)')
  })
})
/**
 * A bare watch to vary one field of at a time.
 *
 * The filter rules care about five columns; writing the other twenty out on
 * every fixture would bury the one the test is actually about.
 */
const BARE = {
  brandName: 'Rolex',
  model: null,
  modelName: null,
  dial: null,
  year: null,
  caseSizeMm: null,
  boxPapers: null,
  priceGbp: 1_000_000,
}

describe('finding something in two hundred watches', () => {
  it('puts the filters down the side rather than behind a button', () => {
    /*
     * Alex, on the panel this replaces: "This does not look neat and
     * streamlined at all ... do you really think this is world class
     * e-commercing filtering for a watch company?"
     *
     * It was a disclosure holding a three-column grid, so the price sat in a
     * two-column cell with nothing beside it while thirteen millimetre chips
     * wrapped into three ragged rows on the other side. A shop puts the
     * filters down the side where they stay put, so changing your mind is one
     * tap from wherever you have scrolled to.
     */
    expect(room).toContain('<FilterRail')
    expect(rail).toContain('<aside')
    expect(rail).toContain('sticky')
    // And nothing is hidden behind a disclosure on a desktop any more.
    expect(room).not.toContain('setMore((open) => !open)')
  })

  it('counts every option against the filters already on', () => {
    /*
     * The count has to be what you would GET if you tapped it. A rail that
     * still says "40–42mm 88" after you have chosen a brand with four watches
     * in it is lying to somebody about to waste a tap.
     */
    const items = [
      { ...BARE, brandName: 'Rolex', caseSizeMm: 41 },
      { ...BARE, brandName: 'Rolex', caseSizeMm: 36 },
      { ...BARE, brandName: 'Omega', caseSizeMm: 41 },
    ]
    const open = buildGroups(items, NO_FILTERS)
    expect(open.find((group) => group.key === 'size')?.options.map((option) => option.count))
      .toEqual([1, 2])

    const rolexOnly = buildGroups(items, { ...NO_FILTERS, brands: ['Rolex'] })
    expect(rolexOnly.find((group) => group.key === 'size')?.options.map((option) => option.count))
      .toEqual([1, 1])
  })

  it('shows a row that would empty the page rather than hiding it', () => {
    // Hiding it makes the rail jump about under somebody's thumb as they
    // filter, and a greyed "Patek Philippe 0" is a straight answer to "have
    // you any".
    const groups = buildGroups(
      [
        { ...BARE, brandName: 'Rolex', caseSizeMm: 41 },
        { ...BARE, brandName: 'Patek Philippe', caseSizeMm: 36 },
      ],
      { ...NO_FILTERS, sizes: [0] },
    )
    const rolex = groups.find((group) => group.key === 'brand')?.options
      .find((option) => option.label === 'Rolex')
    expect(rolex?.count).toBe(0)
    expect(rail).toContain('const dead = option.count === 0 && !option.on')
    expect(rail).toContain('disabled={dead}')
  })

  it('offers no group that can only do nothing', () => {
    // If every watch in the campaign is a Rolex, a Brand heading with one row
    // under it is a control that can never change anything, and four of those
    // is the difference between a rail that helps and a rail that is
    // furniture.
    const groups = buildGroups(
      [{ ...BARE, brandName: 'Rolex' }, { ...BARE, brandName: 'Rolex' }],
      NO_FILTERS,
    )
    expect(groups.map((group) => group.key)).not.toContain('brand')
  })

  it('says what is applied, in things that come off one at a time', () => {
    /*
     * The worst state in a filtered list is an empty one whose cause is
     * off-screen: somebody sets a price band, scrolls, searches for a Daytona
     * and concludes we have none. On a desktop the rail itself says it; on a
     * phone, where the rail is a sheet, it is said in pills.
     */
    expect(rail).toContain('pills.map((pill)')
    expect(rail).toContain('Clear all')
    expect(rail).toContain('Show {resultCount}')
  })

  it('counts what is on for the button that opens the sheet', () => {
    // So a closed sheet with two filters in it does not look empty.
    expect(rail).toContain('const applied = activeCount(state)')
    expect(activeCount({ ...NO_FILTERS, brands: ['Rolex'], sizes: [1] })).toBe(2)
    expect(activeCount(NO_FILTERS)).toBe(0)
  })

  it('asks for a price as bands, not as a slider over a huge spread', () => {
    /*
     * Alex: "CHANGE TO MORE EASY CLICKS LIKE 0-25 25-50 50-100 100-200 250+
     * ... THIS SPREAD IS HUGE SLIDER DOESN'T WORK WELL."
     *
     * Right, and it is the spread that does it. Stock running from eight
     * thousand to half a million on one linear track puts nine watches in ten
     * inside the first tenth of the travel, so the handle somebody wants is a
     * pixel or two wide and dragging it is a guess. A band is one tap, says
     * what it is, and is the same size on a phone.
     */
    expect(room).not.toContain('<RangeSlider')
    expect(room).not.toContain('label="Price from"')
  })

  it('counts each band, and offers none that is empty', () => {
    // A band reading "200k–500k  0" is a tap that leads nowhere, and five of
    // those is a filter that lies about what is in the case.
    const bands = priceBands([
      { priceGbp: 1_000_000 },   // 10k
      { priceGbp: 3_000_000 },   // 30k
      { priceGbp: 3_500_000 },   // 35k
      { priceGbp: 60_000_000 },  // 600k
    ])
    expect(bands.map((band) => band.label)).toEqual(['Under 25k', '25k–50k', '500k+'])
    expect(bands.map((band) => band.count)).toEqual([1, 2, 1])
  })

  it('does not put a zero on the cheapest band', () => {
    // Nothing in this building costs nothing, so "0k–25k" was a number put
    // there by the loop rather than by anybody who would say it.
    expect(priceBands([{ priceGbp: 1_000_000 }])[0].label).toBe('Under 25k')
  })

  it('puts a watch on a boundary in one band and not two', () => {
    // Counts that do not add up to the total are the fastest way to lose
    // somebody's trust in a filter.
    const bands = priceBands([{ priceGbp: 2_500_000 }])
    expect(bands).toHaveLength(1)
    expect(bands[0].label).toBe('25k–50k')
  })

  it('leaves the top band open', () => {
    // The dearest watch in the case moves every week, and a ceiling would
    // exclude the piece people most want to look at.
    const bands = priceBands([{ priceGbp: 900_000_00 }])
    expect(bands[0].to).toBeNull()
    expect(bands[0].label).toBe('500k+')
  })

  it('groups case sizes the way somebody shops for one', () => {
    /*
     * Thirteen separate millimetre chips was what the stock happened to
     * contain, not a question anybody asks: nobody wants a 41 and refuses a
     * 42. Four bands covers the real decision and keeps the rail four rows
     * instead of thirteen.
     */
    const bands = sizeBands([
      { caseSizeMm: 26 }, { caseSizeMm: 36 }, { caseSizeMm: 41 }, { caseSizeMm: 44 },
    ])
    expect(bands.map((band) => band.label))
      .toEqual(['Under 36mm', '36–39mm', '40–42mm', '43mm and over'])
    expect(bands.map((band) => band.count)).toEqual([1, 1, 1, 1])
  })

  it('does not file an unmeasured watch under a size', () => {
    // A watch with no measurement recorded is not "under 36mm", it is
    // unknown, and putting it in a band would be us making the number up.
    const items = [{ ...BARE, caseSizeMm: null }, { ...BARE, caseSizeMm: 26 }]
    const bands = { price: priceBands(items), size: sizeBands(items) }
    expect(applyFilters(items, { ...NO_FILTERS, sizes: [0] }, bands)).toHaveLength(1)
    expect(applyFilters(items, NO_FILTERS, bands)).toHaveLength(2)
  })

  it('offers box and papers as its own group rather than a dropdown', () => {
    const groups = buildGroups(
      [
        { ...BARE, boxPapers: 'FULL_SET' },
        { ...BARE, boxPapers: 'WATCH_ONLY' },
        // Unknown is not an answer somebody filters by, so it is not offered.
        { ...BARE, boxPapers: 'UNKNOWN' },
      ],
      NO_FILTERS,
    )
    const box = groups.find((group) => group.key === 'boxPapers')
    expect(box?.options).toHaveLength(2)
    expect(box?.options.map((option) => option.label)).not.toContain('Unknown')
  })

  it('searches the words under the picture as well as the name', () => {
    // Somebody looking for a salmon dial is not looking for a model number.
    const items = [
      { ...BARE, model: '126610', dial: 'Salmon' },
      { ...BARE, model: '116500', dial: 'Panda' },
    ]
    const bands = { price: priceBands(items), size: sizeBands(items) }
    expect(applyFilters(items, { ...NO_FILTERS, q: 'salmon' }, bands)).toHaveLength(1)
    expect(applyFilters(items, { ...NO_FILTERS, q: '116500' }, bands)).toHaveLength(1)
  })
})

describe('a hold and its watch cannot drift apart', () => {
  const sync = read('src/server/services/partner-hold-sync.ts')
  const watchService = read('src/server/services/watch-service.ts')
  const orders = read('src/server/services/partner-order-service.ts')

  it('closes the order wherever the watch moves', () => {
    /*
     * Alex: "I removed this from hold and synced but still shows as on hold
     * on Partner portal."
     *
     * He was right and the portal was wrong. The order carried its own status
     * and the portal read that alone, so taking the watch off hold by any
     * route but the Release button left the order saying PLACED for ever —
     * the piece back on sale to everybody while the company that reserved it
     * was still being told it was theirs.
     */
    expect(sync).toContain('export async function closeHoldsForWatch')
    expect(watchService).toContain('await closeHoldsForWatch(id, status, actor.id, watch.stockNo)')
    expect(watchService).toContain("await closeHoldsForWatch(watch.id, 'SOLD', actor.id, watch.stockNo)")
  })

  it('leaves a hold alone while the watch is still held', () => {
    // A watch arriving at or staying at RESERVED is not a release.
    expect(sync).toContain("if (newStatus === 'RESERVED') return")
  })

  it('closes a sold one as sold, not as released', () => {
    /*
     * A partner order that ends in a sale is the happy ending. Filing it as
     * "released" would read on the campaign screen as somebody changing their
     * mind, which is a different conversation from the one that happened.
     */
    expect(sync).toContain("const completed = newStatus === 'SOLD'")
    expect(sync).toContain("completed ? 'COMPLETED' : 'RELEASED'")
  })

  it('says in the audit why the order closed', () => {
    // Otherwise a partner asks why their hold went and nobody can answer.
    expect(sync).toContain('so the partner order was released with it')
    expect(sync).toContain('so the partner order closed with it')
  })

  it('heals a row that drifted before any of this existed', () => {
    /*
     * The write path only helps from now on. Both screens check the watch as
     * well as the order, so a row that already drifted stops claiming the
     * watch the moment anybody loads the page — without anybody running
     * anything against the database.
     */
    expect(service).toContain('watchStatus: watches.status')
    expect(room).toContain("order.watchStatus === 'RESERVED'")
    expect(orders).toContain("eq(watches.status, 'RESERVED')")
  })
})

describe('who may do any of this', () => {
  it('keeps the portal and the holds behind partner:manage', () => {
    /*
     * Releasing a hold is a commercial decision about a company we have an
     * arrangement with, not a stock movement, so it sits with whoever could
     * have agreed the hold rather than with anyone who can edit a watch.
     */
    expect(staffAction.match(/requireCapability\('partner:manage'\)/g)?.length).toBeGreaterThanOrEqual(6)
    expect(can('MANAGER', 'partner:manage')).toBe(true)
    expect(can('SALES', 'partner:manage')).toBe(false)
  })

  it('shows the passphrase once and never reads it back', () => {
    /*
     * It is stored hashed, so the dialog that set it is the only moment the
     * link and the word exist in the same place. It stays open with both on
     * screen rather than closing with a toast — a toast that vanishes after
     * four seconds is how somebody sets a second passphrase ten minutes
     * later.
     */
    const manager = read('src/components/reference/PartnerManager.tsx')
    expect(manager).toContain('cannot be shown again')
    expect(service).not.toMatch(/select[^\n]*portalPassword(?!Hash|SetAt)/)
  })

  it('closes both halves of the door at once', () => {
    // Clearing the token alone leaves a passphrase guarding nothing; clearing
    // the passphrase alone leaves a live-looking URL that opens nothing — and
    // somebody would read that URL existing as the access existing.
    expect(service).toContain('portalToken: null')
    expect(service).toContain('portalPasswordHash: null')
    expect(service).toContain('portalPasswordSetAt: null')
  })

  it('does not put the token in the page body', () => {
    // The browser already has it — it is in the address bar — but a hidden
    // input would also put it where a copied snippet of markup carries the
    // door with it.
    expect(gate).toContain('enterPortalAction.bind(null, token)')
    expect(gate).not.toMatch(/type="hidden"[^>]*token/)
  })
})

describe('multi-select and who it is for', () => {
  const base = { model: null, modelName: null, dial: null, year: null, boxPapers: null, priceGbp: 1 }
  const items = [
    { ...base, brandName: 'Rolex', caseSizeMm: 41 },
    { ...base, brandName: 'Patek Philippe', caseSizeMm: 36 },
    { ...base, brandName: 'Cartier', caseSizeMm: 31 },
    { ...base, brandName: 'Omega', caseSizeMm: null },
  ]
  const bands = { price: priceBands(items), size: sizeBands(items) }

  it('widens within a group', () => {
    expect(applyFilters(items, { ...NO_FILTERS, brands: ['Rolex', 'Cartier'] }, bands)).toHaveLength(2)
  })

  it("splits men's and women's by case size, with an overlap", () => {
    expect(wearsOf(41)).toEqual(['MENS'])
    expect(wearsOf(36)).toEqual(['WOMENS', 'MENS'])
    expect(wearsOf(31)).toEqual(['WOMENS'])
    expect(wearsOf(null)).toEqual([])
    expect(applyFilters(items, { ...NO_FILTERS, wears: ['WOMENS'] }, bands).map((i) => i.brandName))
      .toEqual(['Patek Philippe', 'Cartier'])
  })

  it('narrows across groups', () => {
    expect(applyFilters(items, { ...NO_FILTERS, wears: ['MENS'], brands: ['Cartier'] }, bands)).toHaveLength(0)
  })

  it("keeps a ticked option's own count rather than zeroing it", () => {
    const groups = buildGroups(items, { ...NO_FILTERS, brands: ['Rolex'] })
    const brand = groups.find((g) => g.key === 'brand')!
    expect(brand.options.find((o) => o.label === 'Cartier')!.count).toBe(1)
    expect(brand.options.find((o) => o.label === 'Rolex')!.on).toBe(true)
  })

  it('counts every tick on the badge', () => {
    expect(activeCount({ ...NO_FILTERS, brands: ['Rolex', 'Cartier'], wears: ['MENS'] })).toBe(3)
  })
})
