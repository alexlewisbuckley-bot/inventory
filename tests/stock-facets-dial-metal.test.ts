import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultedFilters, WATCH_FIELDS, type FilterClause } from '@/lib/filters'
import { withoutDescription } from '@/lib/shopify-metafields'
import { inventoryViews } from '@/components/inventory/views'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('filtering by dial and metal', () => {
  it('offers both as questions the list can be asked', () => {
    const keys = WATCH_FIELDS.map((field) => field.key)
    expect(keys).toContain('dial')
    expect(keys).toContain('material')
  })

  it('offers them as references rather than enums', () => {
    // An enum's values are checked against a closed list, and these are
    // whatever is in the case this morning. Declared as an enum the filter
    // passes every check and then has its values stripped on the way to the
    // query, which silently returns the whole book — it happened to `family`.
    for (const key of ['dial', 'material']) {
      expect(WATCH_FIELDS.find((field) => field.key === key)?.type).toBe('reference')
    }
  })

  it('counts and matches on the same coarsened value', () => {
    // Two expressions for "the thing itself" would mean a menu offering
    // Pink and a filter finding nothing: the facet is grouped by one and
    // the clause matched by the other.
    // The fragments live in watch-sql.ts now: the trade catalogue needed
    // the same answers, and a second copy would have drifted the first
    // time one was tuned.
    const shared = read('src/server/repositories/watch-sql.ts')
    expect(shared).toMatch(/const DIAL_SQL = headOf\(watches\.dial\)/)
    expect(shared).toMatch(/const MATERIAL_SQL = headOf\(watches\.caseMaterial\)/)
    const repo = read('src/server/repositories/watch-repository.ts')
    expect(repo).toMatch(/match: \(value\) => sql`\$\{DIAL_SQL\} = \$\{value\}`/)
    expect(repo).toMatch(/\.groupBy\(DIAL_SQL\)/)
    expect(repo).toMatch(/\.groupBy\(MATERIAL_SQL\)/)
  })

  it('cuts where the storefront cuts', () => {
    // The Postgres and the TypeScript are stated separately because neither
    // can call the other. These are the cases that have to agree.
    expect(withoutDescription('Pink, diamond-set')).toBe('Pink')
    expect(withoutDescription('Oyster (72419)')).toBe('Oyster')
    expect(withoutDescription('Black with grey subdials')).toBe('Black')
    expect(withoutDescription('Champagne')).toBe('Champagne')
    const shared = read('src/server/repositories/watch-sql.ts')
    // The same three delimiters, case-insensitively, and never down to blank.
    expect(shared).toMatch(/'\(,\|\\\\\(\| with \)\.\*\$', '', 'i'/)
    expect(shared).toMatch(/>= 2/)
  })

  it('hides a menu with nothing to choose between', () => {
    const bar = read('src/components/inventory/FindBar.tsx')
    expect(bar).toMatch(/facets\.dials\.length > 1 &&/)
    expect(bar).toMatch(/facets\.materials\.length > 1 &&/)
  })
})

describe('where the stock list opens', () => {
  it('opens on the stock you hold, and says nothing about where it is', () => {
    /*
     * There was a "Stock to hand" view here carrying a clause that excluded
     * the locations marked away. Alex, the next day: "if you make a way to
     * hide from inventory (main dashboard) but trackable only from locations
     * that will be better so it doesn't show the filter toggle at all and the
     * only way to view them is through the location itself."
     *
     * A filter is the list doing something for you that it will stop doing if
     * you ask — so "All locations" sat one click from exactly the stock he
     * had just said should not be there. Held away is now a fact about the
     * stock rather than a clause on the list, so there is no chip, no toggle,
     * and nothing to forget is switched on.
     */
    const labels = inventoryViews().map((view) => view.label)
    expect(labels).not.toContain('Stock to hand')
    expect(labels).not.toContain('All locations')
    expect(inventoryViews()[0]).toMatchObject({ id: 'all', label: 'Stock you hold' })
  })

  it('does not promise every location in a list that no longer has them all', () => {
    // A chip saying "All locations" over a list missing five watches is the
    // one thing worse than not offering it.
    const all = inventoryViews().find((view) => view.id === 'all')
    expect(all?.description).toContain('held away is on its location')
    /*
     * And it is the bare page now, not `AVAILABLE_QUERY`. Alex: "There is
     * no need for this status is not sold - let's just have this as
     * default." Saying the exclusion out loud in the view's query would
     * put the chip straight back on the screen.
     */
    expect(all?.query).toBe('')
  })

  it('lands on the view it lights, without rewriting the address bar', () => {
    /*
     * ViewBar compares the URL against each view's query as a set, so the
     * landing URL and the first view have to agree or the page you arrive
     * on has no chip lit at all. They used to agree by the page
     * redirecting a bare URL to the view's query; they agree now by the
     * view's query being the bare URL, which costs the reader nothing.
     */
    const page = read('src/app/(app)/inventory/page.tsx')
    expect(page).not.toContain('redirect(`/inventory?${AVAILABLE_QUERY}`)')
    expect(inventoryViews().find((view) => view.id === 'all')?.query).toBe('')

    // The exclusion still happens — where the URL becomes a query, rather
    // than in the URL itself.
    expect(page).toMatch(/f: defaultedFilters\(parseFilters\(/)

    // And it no longer computes which locations to exclude, because the list
    // is not excluding them — it never had them.
    expect(page).not.toContain('awayLocations')
    expect(page).not.toContain('toHandQuery')
  })

  it('still means stock you hold, and yields to anything you say about status', () => {
    /*
     * The whole of the rule, which is two lines and one of them is the
     * exception: a question that mentions status is answered as asked —
     * the Sold view, a filter added by hand, a link somebody sent.
     */
    expect(defaultedFilters([])).toEqual([
      { field: 'status', operator: 'isNot', values: ['SOLD'] },
    ])
    const sold: FilterClause[] = [{ field: 'status', operator: 'is', values: ['SOLD'] }]
    expect(defaultedFilters(sold)).toEqual(sold)
    // A clause about something else does not count as mentioning status.
    const brand: FilterClause[] = [{ field: 'brandId', operator: 'is', values: ['b1'] }]
    expect(defaultedFilters(brand)).toHaveLength(2)
  })

  it('leaves held-away stock off the list whatever the URL asks for', () => {
    /*
     * The toggle is gone, so this must not be reachable by typing. The
     * clause is in the repository, keyed off a scope the query schema cannot
     * carry — a field there is a field a salesperson can put in a link.
     */
    const repo = read('src/server/repositories/watch-repository.ts')
    expect(repo).toContain('if (!scope.heldAway) {')
    // The rule now lives in one predicate — `onHandStock` in
    // src/server/db/predicates.ts — because it had been written out by
    // hand in a dozen queries and two of them forgot it. What this guard
    // is about is that this query applies it, however it is spelled.
    expect(repo).toContain('onHandStock()')
    const validation = read('src/lib/validation.ts')
    expect(validation).not.toContain('heldAway')
  })

  it('counts the same stock in the tiles as it lists underneath them', () => {
    // Tiles totalling watches the list below cannot show is a page arguing
    // with itself about what the book is.
    const repo = read('src/server/repositories/watch-repository.ts')
    for (const fn of ['findWatches', 'summariseInventory', 'stockFacets']) {
      expect(repo).toMatch(new RegExp(`export async function ${fn}\\(query: WatchQuery, scope: StockScope`))
    }
  })

  it('has already said Hong Kong is not within reach', () => {
    /*
     * The switch was right and leaving it unticked was not. Alex had already
     * made the call, in the sentence that started the whole change — "ALL
     * EXCEPT IN TRANSIT AND OVERSEAS FOR EXAMPLE HONG KONG" — and then had
     * to go and find a checkbox to say it a second time. He didn't, and the
     * stock list spent a day offering him watches in another country.
     */
    const migration = read('src/server/db/migrations/0066_hong_kong_is_not_to_hand.sql')
    expect(migration).toMatch(/UPDATE locations/)
    expect(migration).toMatch(/is_on_hand = false/)
    expect(migration).toMatch(/lower\(name\) LIKE '%hong kong%'/)
    // The switch stays: a location that starts being somewhere people fly to
    // and back from in a day is a tick away from counting as to hand again.
    expect(migration).not.toMatch(/DROP COLUMN/)
  })

  it('has said H&M is not within reach either', () => {
    // "Set default to not show H&M as well" — set once from what Alex said,
    // matched on the name he gave it, with the switch left in place.
    const migration = read('src/server/db/migrations/0067_h_and_m_is_not_to_hand.sql')
    expect(migration).toMatch(/UPDATE locations/)
    expect(migration).toMatch(/is_on_hand = false/)
    expect(migration).toMatch(/'h&m'/)
    expect(migration).not.toMatch(/DROP COLUMN/)
  })

  it('asks the question once, in the words it was asked in', () => {
    /*
     * Alex: "there is so many ticks for no reason what so ever. Either they
     * are in Dubai and on our website, trade portals, inventory main view or
     * they aren't."
     *
     * Four boxes asked that one question, and the fourth was read nowhere in
     * the application at all. One box now, labelled the way he says it.
     */
    const form = read('src/components/reference/LocationManager.tsx')
    expect(form).toMatch(/name="isOnHand" label="Active"/)
    expect(form).toContain('the inventory, the website, the trade catalogue and the partner portal')
    expect(form).toContain('tracked from this location')
  })

  it('has said the same about America', () => {
    // Alex, the day after: "Also make USA not shown in default." Overseas
    // from a Dubai shop by any reading of it.
    const migration = read('src/server/db/migrations/0068_america_is_not_to_hand.sql')
    expect(migration).toMatch(/is_on_hand = false/)
    expect(migration).toMatch(/united states/)
    /*
     * On whole words, so a location that merely contains those letters is
     * left alone. A bare '%usa%' would quietly take "Thousand Oaks" off the
     * stock list, and nobody would connect the two.
     */
    expect(migration).toMatch(/\(\^\|\[\^a-z\]\)/)
    expect(migration).not.toMatch(/LIKE '%usa%'/)
  })

  it('shows on the location card which it is', () => {
    /*
     * It was the one of the settings with nothing on the card, so the only
     * way to see it was to open the row and look — which is why it kept
     * being asked for rather than ticked. And it is read off the switch that
     * decides it, not the decorative `isActive` column of the same name.
     */
    const manager = read('src/components/reference/LocationManager.tsx')
    expect(manager).toContain('location.isOnHand ? \'Active\' : \'Inactive\'')
    expect(manager).not.toContain("location.isActive ? 'Active' : 'Inactive'")
  })
})

describe('stock held away is off every outward channel', () => {
  const read2 = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

  it('is off the website and the shop mirror', () => {
    expect(read2('src/server/services/catalogue-service.ts')).toContain('eq(locations.isOnHand, true)')
    const shopify = read2('src/server/services/shopify-service.ts')
    expect(shopify).toContain('AND coalesce(${locations.isOnHand}, true)')
    // And it is counted in what the mirror reports as withheld, so the number
    // on that screen and the stock actually missing from the shop agree.
    expect(shopify).toContain('or(eq(locations.publishToStorefront, false), eq(locations.isOnHand, false))')
  })

  it('is off the trade catalogue and the trade room', () => {
    expect(read2('src/server/services/catalogue-link-service.ts')).toContain('eq(locations.isOnHand, true)')
    expect(read2('src/server/services/reseller-service.ts')).toContain('eq(locations.isOnHand, true)')
    // An enquiry cannot start on it either, or the trade room would refuse a
    // watch it had just shown somebody.
    expect(read2('src/server/services/trade-enquiry-service.ts')).toContain('eq(locations.isOnHand, true)')
  })

  it('is off the partner portal, which had no location rule at all', () => {
    /*
     * This was a real leak rather than a missing nicety: `onOffer` asked for
     * IN_STOCK and not deleted and nothing else, so a partner signing in was
     * being shown the Hong Kong vault and whatever was in a courier's bag.
     */
    const portal = read2('src/server/services/partner-portal-service.ts')
    // The rule now lives in one predicate — `onHandStock` in
    // src/server/db/predicates.ts — because it had been written out by
    // hand in a dozen queries and two of them forgot it. What this guard
    // is about is that this query applies it, however it is spelled.
    expect(portal).toContain('onHandStock()')
  })

  it('is off a reward campaign, where the promise is worse', () => {
    // A campaign is a watch promised to a named person, so offering one in
    // another country is a promise against stock nobody here can reach.
    const campaign = read2('src/server/services/partner-campaign-service.ts')
    // The rule now lives in one predicate — `onHandStock` in
    // src/server/db/predicates.ts — because it had been written out by
    // hand in a dozen queries and two of them forgot it. What this guard
    // is about is that this query applies it, however it is spelled.
    expect(campaign).toContain('onHandStock()')
  })
})

describe('the location is the one way in', () => {
  const page = readFileSync(join(process.cwd(), 'src/app/(app)/locations/[id]/page.tsx'), 'utf8')

  it('asks for more than the capability a salesperson has', () => {
    /*
     * Sales holds `location:read` so the Locations page can tell them where a
     * watch is. Opening the Hong Kong vault off the same capability would put
     * the stock back in front of the one role Alex said should not see it.
     */
    expect(page).toContain("requireCapability('location:manage')")
    expect(page).not.toContain("requireCapability('location:read')")
  })

  it('is the only list allowed to see held-away stock', () => {
    expect(page).toContain('findWatches(query, { heldAway: true })')
    expect(page).toContain('summariseInventory(query, { heldAway: true })')
  })

  it('pins the location whatever the URL says', () => {
    // Sorting and paging still work; which stock the page may show does not
    // come from the query string.
    expect(page).toContain('locationId: [location.id],')
  })

  it('says why these watches were not on the stock list', () => {
    expect(page).toContain('{!location.isOnHand && (')
    expect(page).toContain('not on the main stock list')
  })

  it('opens on what is there, not on what has ever been there', () => {
    /*
     * Alex, on a sold Richard Mille still standing in "In transit": "If sold
     * remove from location and move out from view." Its £120,279 was inside
     * "Capital held" — the figure somebody reads to know what is tied up in
     * that place — so this page disagreed with the locations index beside it,
     * which has always counted live stock only.
     *
     * A redirect rather than a hidden default, for the reason the stock list
     * gives: a default applied in silence makes the URL stop describing the
     * screen, and the chips decide which one is lit by reading the URL.
     */
    expect(page).toContain('redirect(`/locations/${params.id}?${AVAILABLE_QUERY}`)')
    expect(page).toContain('Object.keys(searchParams).length === 0')
  })

  it('keeps a way back to what left', () => {
    /*
     * Hiding is only honest if there is a way back. Taking sold stock off
     * this page takes it off the last list that showed it: held-away stock is
     * not on the main stock list at all, so its "Sold" view cannot answer
     * "what went out of Hong Kong this year" either.
     */
    expect(page).toContain('builtIn={locationViews()}')
    const views = readFileSync(join(process.cwd(), 'src/components/inventory/views.ts'), 'utf8')
    expect(views).toContain("label: 'Sold from here'")
    expect(views).toContain('query: SOLD_QUERY')
  })

  it('does not call a sold watch capital held', () => {
    // Over a list of sold watches that is not a smaller truth, it is a wrong
    // one: the money came back. And "Asking" is what we were asking, which is
    // not what any of them made.
    expect(page).toContain("label={showingSold ? 'What they cost' : 'Capital held'}")
    expect(page).toContain("capabilities['revenue:read'] && !showingSold")
    expect(page).toContain("value=\"On the sales ledger\"")
  })

  it('cannot save a view that would empty the stock list', () => {
    // A view saved here carries this location in its query and would then
    // offer itself on the stock list, where held-away stock does not appear
    // at all — a chip that empties the page.
    expect(page).toContain('canSave={false}')
  })

  it('is where the Locations card sends somebody who may open it', () => {
    // Otherwise "View stock →" on Hong Kong leads to an empty table: the card
    // saying nine watches and the list it points at showing none.
    const manager = readFileSync(join(process.cwd(), 'src/components/reference/LocationManager.tsx'), 'utf8')
    expect(manager).toContain('`/locations/${location.id}`')
    expect(manager).toContain('canManage')
  })
})

describe('the form does not promise what it cannot deliver', () => {
  const form = readFileSync(join(process.cwd(), 'src/components/reference/LocationManager.tsx'), 'utf8')

  it('says what being off actually costs, where the switch is', () => {
    /*
     * The previous version of this screen showed "Sell this location's stock
     * on the website" ticked over stock that was off the website, because
     * three switches were being kept in step by hand and were not. There is
     * one now, so instead of a notice explaining which ticks are overruled,
     * it says plainly what turning it off does.
     */
    expect(form).toContain('{!active && (')
    expect(form).toContain('Held here, sold nowhere')
    expect(form).toContain('only way to see it is this location')
  })

  it('no longer carries the switches it used to have to reconcile', () => {
    expect(form).not.toContain('have no effect while this is off')
    expect(form).not.toContain('setPublishes')
    expect(form).not.toContain('setOnTradeList')
  })
})
