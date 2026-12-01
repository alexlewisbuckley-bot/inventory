import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const lib = read('src/lib/copy-text.ts')

describe('putting text on the clipboard', () => {
  it('tries the real API first', () => {
    expect(lib.indexOf('navigator.clipboard?.writeText'))
      .toBeLessThan(lib.indexOf("document.execCommand('copy')"))
  })

  it('does not assume the clipboard API is there', () => {
    /*
     * It is undefined outside a secure context, refused inside some
     * embedded views, and switchable off by a permissions policy. A
     * button that only tries that route is a button that does nothing,
     * silently, on somebody's machine and not on yours.
     */
    // Guarded, so a browser without it falls through instead of
    // throwing a TypeError on the first line of the handler.
    expect(lib).toContain('if (navigator.clipboard?.writeText) {')
  })

  it('falls through on a refusal rather than giving up', () => {
    // A thrown permission error is exactly what the old route is for.
    const first = lib.slice(lib.indexOf('try {'), lib.indexOf("document.createElement('textarea')"))
    expect(first).toContain('} catch {')
    expect(first).not.toContain('return false')
  })

  it('keeps the textarea selectable', () => {
    /*
     * `display: none` cannot be selected, and an unselected textarea
     * copies nothing — which is the classic way this fallback is
     * written so that it never works.
     */
    expect(lib).toContain("area.style.position = 'fixed'")
    expect(lib).toContain('area.select()')
    expect(lib).toContain('area.setSelectionRange(0, text.length)')
    expect(lib).not.toContain("display = 'none'")
  })

  it('does not open a keyboard on a phone', () => {
    expect(lib).toContain("area.setAttribute('readonly', '')")
  })

  it('tidies up after itself', () => {
    expect(lib).toContain('document.body.removeChild(area)')
  })

  it('says whether it worked, rather than throwing', () => {
    // The caller has something different to say in each case.
    expect(lib).toContain('Promise<boolean>')
    expect(lib).toContain('return copied')
  })
})

describe('when the clipboard cannot be used at all', () => {
  const component = read('src/components/inventory/PurchaseShare.tsx')

  it('puts the note on screen instead of an apology', () => {
    /*
     * A browser that will not let a page touch the clipboard is a
     * browser somebody is still standing in front of, and the note is
     * the thing they came for.
     */
    expect(component).toContain('setFallback(true)')
    expect(component).toContain('readOnly')
    expect(component).toContain('node?.select()')
  })

  it('only after the real attempt has failed', () => {
    const copy = component.slice(component.indexOf('const copy = async'))
    expect(copy.indexOf('await copyText(message)')).toBeLessThan(copy.indexOf('setFallback(true)'))
  })
})
