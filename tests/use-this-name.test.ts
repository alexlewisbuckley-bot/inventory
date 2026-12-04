import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const combo = read('src/components/ui/ComboSelect.tsx')
const form = read('src/components/inventory/WatchForm.tsx')

/*
 * Alex, having typed a name into the customer box and pressed "Use this
 * name": "this feature doesn't work."
 *
 * It did not, in two places at once, and either alone was enough to lose
 * the name. Both are here because a test for one would have gone green
 * while the screen stayed broken.
 */

describe('a name typed into the picker', () => {
  it('survives the parent re-rendering its own options', () => {
    /*
     * The first half. The created option went into `localOptions`; the
     * create handler called `setValues` on the form; the form re-rendered
     * and passed a freshly mapped `options` array; the effect replaced
     * `localOptions` with it, taking the new option with it. The box fell
     * back to its placeholder before the person had let go of the mouse.
     */
    expect(combo).toContain('const [created, setCreated] = useState<ComboOption | null>(null)')
    expect(combo).toContain('setCreated(added)')
  })

  it('is shown even though it carries no id', () => {
    /*
     * An empty value matches nothing in a list of real ids, which is how
     * this form says "no customer yet — file them by name". Looking the
     * value up in the options alone can never find it.
     */
    expect(combo).toContain('?? (created && created.value === value ? created : undefined)')
  })

  it('gives way the moment somebody real is chosen', () => {
    // Otherwise the typed name waits as a fallback and reappears when the
    // real choice stops matching, which is the sort of thing that happens
    // once and is never reproduced.
    expect(combo).toContain('const choose = (next: string) => {')
    expect(combo).toContain('setCreated(null)')
    expect(combo).toContain('onClick={() => choose(option.value)}')
  })

  it('does not stack the same option twice', () => {
    // Pressing it again for the same name should not grow the list.
    expect(combo).toContain('current.some((option) => option.value === added.value && option.label === added.label)')
  })
})

describe('what the form does when nobody is chosen', () => {
  it('keeps the typed name instead of clearing it', () => {
    /*
     * The second half, and the one that actually lost the data. The
     * create handler writes the typed name into the two name fields and
     * leaves the id empty on purpose. The picker then reports that empty
     * value, and this handler used to run its "look the customer up and
     * fill the boxes from their record" path against it: no record, no
     * name, both boxes cleared a frame after they were filled.
     */
    const handler = form.slice(form.indexOf('onChange={(v) => {'), form.indexOf('placeholder="Search the customer book'))
    expect(handler).toContain('if (!v) {')
    expect(handler).toContain("setValues((c) => ({ ...c, sellerCustomerId: '' }))")
    expect(handler).toContain('return')
    // And the early return comes before anything that reads a record.
    expect(handler.indexOf('if (!v) {')).toBeLessThan(handler.indexOf('customers.find'))
  })

  it('still files them by name rather than opening an account here', () => {
    /*
     * The empty id is the point, not an oversight: the server files the
     * name through the same door as every other, so a returning seller
     * joins the account they already have.
     */
    expect(form).toContain("sellerCustomerId: ''")
    expect(form).toContain('const split = splitName(label)')
    expect(form).toContain('return { value: \'\', label }')
  })
})
