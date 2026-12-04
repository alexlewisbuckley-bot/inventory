import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const page = read('src/app/(app)/locations/[id]/page.tsx')
const list = read('src/components/inventory/InventoryList.tsx')

/*
 * Alex: "It does not let us click into inactive locations, in transit for
 * example I cannot click into the watch to update it."
 *
 * The rows were links the whole time — the stock list builds `?watch=<id>`
 * against whatever page it is drawn on — but only the stock list ever drew
 * the drawer that `watch=` opens. So on a location page the click changed
 * the URL and nothing happened, and held-away stock, which is deliberately
 * off the stock list, had no way in from anywhere at all.
 */
describe('opening a watch from a location page', () => {
  it('draws the drawer the rows link to', () => {
    expect(page).toContain('<WatchDrawer watchId={watchId} capabilities={capabilities} />')
  })

  it('reads the watch the same way the stock list does', () => {
    // Two readings of one URL is how they drift apart.
    const reader = "typeof searchParams.watch === 'string' ? searchParams.watch : null"
    expect(page).toContain(reader)
    expect(read('src/app/(app)/inventory/page.tsx')).toContain(reader)
  })

  it('links against the page it is on, not a hardcoded one', () => {
    /*
     * This is why the fix is one line on the page and not a change to the
     * list: the list was already doing the right thing.
     */
    expect(list).toContain("href={`${pathname}?${withParam(params, 'watch', watch.id)}`}")
  })

  it('is reachable for held-away stock, which has nowhere else', () => {
    // The page that says this stock is off every list is the page that has
    // to be able to open it.
    expect(page).toContain('Held away.')
    expect(page.indexOf('Held away.')).toBeLessThan(page.indexOf('<WatchDrawer'))
  })
})
