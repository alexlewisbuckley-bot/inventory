import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyWithPicture } from '@/lib/copy-picture'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

/*
 * What a clipboard will and will not take is the browser's answer, not
 * ours, and these are the answers a real Chromium gave when asked:
 *
 *   text/plain + image/png in one item   OK
 *   two ClipboardItems                   "not implemented"
 *   image/jpeg                           "not supported on write"
 *   application/pdf                      "not supported on write"
 *
 * And a real paste of that one item hands the receiver both parts:
 * `clipboardData.files` holds `image.png` and `getData('text/plain')`
 * holds the note. That pair is the whole mechanism, so these tests are
 * about what we hand the clipboard, and the browser check that proves
 * the paste lives in the journey harness.
 */

/** The clipboard, replaced by something that remembers what it was given. */
function stubClipboard({ writeFails = false } = {}) {
  const written: Record<string, unknown>[] = []
  const texts: string[] = []

  class FakeItem {
    constructor(public readonly parts: Record<string, unknown>) {}
  }
  vi.stubGlobal('ClipboardItem', FakeItem)
  vi.stubGlobal('navigator', {
    clipboard: {
      write: async (items: FakeItem[]) => {
        if (writeFails) throw new Error('refused')
        // The real one resolves the promises; so must this, or a test
        // would pass on a blob that never arrived.
        for (const item of items) {
          const settled: Record<string, unknown> = {}
          for (const [type, value] of Object.entries(item.parts)) {
            settled[type] = await value
          }
          written.push(settled)
        }
      },
      writeText: async (text: string) => { texts.push(text) },
    },
  })
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    // Already a PNG, so no canvas is needed: the conversion itself is a
    // browser matter and is proved in the browser.
    blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
  }))
  return { written, texts }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('copying the note with a photograph', () => {
  it('puts the words and the picture in one item, which one paste delivers', async () => {
    const { written } = stubClipboard()
    expect(await copyWithPicture('PURCHASE · Invoice 81', '/api/images/img_1')).toBe('with-picture')
    expect(written).toHaveLength(1)
    expect(Object.keys(written[0]).sort()).toEqual(['image/png', 'text/plain'])
    expect(written[0]['text/plain']).toBe('PURCHASE · Invoice 81')
    expect((written[0]['image/png'] as Blob).type).toBe('image/png')
  })

  it('writes one item, because a second is refused outright', async () => {
    /*
     * "Support for multiple ClipboardItems is not implemented" — so a
     * second picture is a second press, and asking for two at once
     * would lose both.
     */
    const { written } = stubClipboard()
    await copyWithPicture('note', '/api/images/img_1')
    expect(written).toHaveLength(1)
  })

  it('sends a later photograph on its own, without the caption again', async () => {
    // Three pictures should not be three copies of the same paragraph.
    const { written } = stubClipboard()
    expect(await copyWithPicture(null, '/api/images/img_2')).toBe('with-picture')
    expect(Object.keys(written[0])).toEqual(['image/png'])
  })

  it('falls back to the words when the clipboard will not take a picture', async () => {
    // Half the update beats a button that did nothing.
    const { texts } = stubClipboard({ writeFails: true })
    expect(await copyWithPicture('the note', '/api/images/img_1')).toBe('words-only')
    expect(texts).toEqual(['the note'])
  })

  it('reports a failure when a picture was the whole point', async () => {
    // Nothing to fall back to: the caller must say so rather than claim
    // a copy that did not happen.
    stubClipboard({ writeFails: true })
    expect(await copyWithPicture(null, '/api/images/img_2')).toBe('failed')
  })

  it('writes the words alone where there is no photograph', async () => {
    const { texts, written } = stubClipboard()
    expect(await copyWithPicture('the note', null)).toBe('words-only')
    expect(written).toEqual([])
    expect(texts).toEqual(['the note'])
  })

  it('does not hand the clipboard a type the browser refuses', () => {
    /*
     * Asked of a real Chromium: image/jpeg and application/pdf are both
     * "not supported on write". Our photographs are JPEG, so every one
     * goes through a canvas; the invoice cannot go at all.
     */
    const source = read('src/lib/copy-picture.ts')
    expect(source).not.toMatch(/'image\/jpeg'\s*:/)
    expect(source).not.toMatch(/'application\/pdf'\s*:/)
    expect(source).toContain("canvas.toBlob(resolve, 'image/png')")
  })

  it('hands the item a promise, so Safari keeps the gesture', () => {
    /*
     * Safari counts the user's gesture as spent the moment anything is
     * awaited before `write`. A ClipboardItem takes a promise, which is
     * what keeps the fetch and the canvas work legal.
     */
    const source = read('src/lib/copy-picture.ts')
    const call = source.slice(source.indexOf('const picture ='), source.indexOf('return \'with-picture\''))
    expect(call).toContain('const picture = (async () =>')
    expect(call).toContain("'image/png': picture")
    expect(call).not.toContain('await picture')
  })
})
