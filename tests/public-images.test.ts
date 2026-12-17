import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { IMAGE_KINDS, IMAGE_ORIGINS, IMAGE_ORIGIN_LABELS, PUBLISHABLE_ORIGIN, type ImageOrigin } from '@/lib/enums'
import { filedKind } from '@/lib/photo-match'

/**
 * Where a photograph came from, and therefore whether the public may see it.
 *
 * Alex, with a storefront page open on a phone snap of a gold Rolex sitting
 * in its box beside its green warranty card, a handwritten note on the card:
 * "please make sure these images scanned dont make therself shown on website
 * at any costs this is private confiential images used for scanning
 * information that public should never see".
 *
 * The gate had been `kind = 'WATCH'`, in eleven places. That is a question
 * about what is in the picture, and it was answered correctly: a photograph
 * dropped into an intake form to be read *does* contain a watch, so it was
 * classified WATCH and published on the strength of it. No better classifier
 * fixes this, because the classification was never wrong. The question was.
 *
 * So the gate now asks where the image came from. UPLOAD means a person put
 * it on this watch on purpose; SCAN means it arrived through a reading flow
 * and is never public. The write side is inverted to match — a caller that
 * says nothing gets SCAN — because the cost of a wrong default is a leak in
 * one direction and a missing product shot in the other.
 */
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

/**
 * One function's body, bounded by its own closing brace.
 *
 * Slicing a fixed number of characters reads into whatever is declared
 * next, which made a test about `setImageKind` pass or fail on the
 * contents of `setImageOrigin` below it.
 */
function bodyOf(source: string, declaration: string): string {
  const start = source.indexOf(declaration)
  if (start === -1) return ''
  const end = source.indexOf('\n}', start)
  return source.slice(start, end === -1 ? undefined : end)
}

/** Every outward-facing query, named here so an absence can be checked. */
const PUBLIC_READERS = [
  'src/app/api/storefront-image/[id]/route.ts',
  'src/server/services/shopify-service.ts',
  'src/server/services/catalogue-link-service.ts',
  'src/server/services/catalogue-service.ts',
  'src/server/services/partner-portal-service.ts',
  'src/server/services/reseller-service.ts',
  'src/server/services/leaderboard-service.ts',
  'src/server/services/partner-campaign-service.ts',
  'src/server/services/partner-programme-stock.ts',
]

describe('the rule itself', () => {
  it('publishes one origin and withholds the rest', () => {
    expect(PUBLISHABLE_ORIGIN).toBe('UPLOAD')
    expect(IMAGE_ORIGINS).toContain('SCAN')
    expect(IMAGE_ORIGINS).toContain('UNKNOWN')
  })

  it('does not publish what predates the column', () => {
    // Every row written before migration 0082 is UNKNOWN, and there is no
    // signal in those rows separating a product shot from a scan — not one a
    // migration could read, which is the whole reason the column exists. So
    // they are withheld until somebody looks at them, which deliberately
    // takes photographs off the catalogue until the gallery is used. That is
    // the cost of "at any costs", and it is the right way round.
    const unknown: ImageOrigin = 'UNKNOWN'
    expect(unknown).not.toBe(PUBLISHABLE_ORIGIN)
  })

  it('names each origin for somebody who has to choose', () => {
    for (const origin of IMAGE_ORIGINS) expect(IMAGE_ORIGIN_LABELS[origin], origin).toBeTruthy()
    expect(Object.keys(IMAGE_ORIGIN_LABELS).sort()).toEqual([...IMAGE_ORIGINS].sort())
  })

  it('asks both halves of the question in one place', () => {
    // Both the kind and the origin, in the shared predicate, so that a door
    // which names the predicate cannot get half the rule.
    const source = read('src/server/db/predicates.ts')
    const fn = source.slice(source.indexOf('export function publiclyVisibleImage'))
    const body = fn.slice(0, fn.indexOf('\n}'))
    expect(body).toMatch(/watchImages\.kind/)
    expect(body).toMatch(/eq\(watchImages\.origin, PUBLISHABLE_ORIGIN\)/)

    // And in the raw-SQL twin, for the queries written as text.
    const raw = source.slice(source.indexOf('PUBLIC_IMAGE_SQL'))
    expect(raw.slice(0, 200)).toMatch(/i\.kind = 'WATCH'/)
    expect(raw.slice(0, 200)).toMatch(/i\.origin = \$\{PUBLISHABLE_ORIGIN\}/)
  })
})

describe('every door that faces outward', () => {
  it.each(PUBLIC_READERS)('goes through the shared rule: %s', (path) => {
    const source = read(path)
    expect(source).toMatch(/publiclyVisibleImage|PUBLIC_IMAGE_SQL/)
  })

  it.each(PUBLIC_READERS)('spells no half-rule of its own: %s', (path) => {
    const source = read(path)
    // The exact shape of the leak: a kind named with no origin beside it.
    // Allowed only where the reader is a signed-in dealer, which is why the
    // trade room's two-kind select lives behind `hasTradePass` and is
    // checked by image-audience.test.ts rather than here.
    for (const clause of source.split(/FROM\s+watch_images/i).slice(1)) {
      const window = clause.slice(0, 240)
      if (!/kind/.test(window)) continue
      expect(
        /origin/.test(window) || /PUBLIC_IMAGE_SQL/.test(window),
        `${path}: ${window.trim().slice(0, 90)}`,
      ).toBe(true)
    }
  })
})

describe('the write side', () => {
  it('makes every caller say where the image came from', () => {
    // Not optional, and not defaulted in the service. A new call site that
    // forgets is a type error at the point of forgetting, which is the only
    // place the answer is actually known.
    const source = read('src/server/services/image-service.ts')
    const fn = source.slice(source.indexOf('export async function addImage'))
    expect(fn.slice(0, 1000)).toMatch(/origin: ImageOrigin/)
    expect(fn.slice(0, 1000)).not.toMatch(/origin\?:/)
    expect(fn.slice(0, 1000)).not.toMatch(/origin: ImageOrigin = /)
  })

  it('treats an upload with nothing said as private', () => {
    // The inversion. The old route took a kind and published on it; this one
    // publishes only when the caller declares a person chose the picture.
    // A forgotten parameter now costs a missing product shot, not a leak.
    const source = read('src/app/api/images/upload/route.ts')
    // Both fallbacks, pinned separately. A first pass asserted only that the
    // word appeared somewhere, and a mutation that published a silent caller
    // slipped through it on the strength of the *other* fallback.
    expect(source).toMatch(/form\.get\('origin'\) \?\? 'SCAN'/)
    // And a declared origin that is not one of ours — a stale client, a
    // typo — falls the same way rather than being trusted.
    expect(source).toMatch(/\)\n\s*\? \(rawOrigin as ImageOrigin\)\n\s*: 'SCAN'/)
    expect(source).not.toMatch(/'UPLOAD'/)
  })

  it('publishes what somebody put on the watch on purpose', () => {
    const gallery = read('src/components/inventory/ImageGallery.tsx')
    expect(gallery).toMatch(/body\.set\('origin', 'UPLOAD'\)/)
  })

  it.each([
    ['src/components/inventory/WatchForm.tsx', 'the intake form reads a photograph'],
    ['src/components/inventory/PhotoIntake.tsx', 'the photo reader'],
    ['src/components/inventory/PurchaseForm.tsx', 'the purchase reader'],
  ])('keeps a scanning photograph off the website: %s', (path) => {
    const source = read(path)
    expect(source).toMatch(/'SCAN'/)
    expect(source).not.toMatch(/origin', 'UPLOAD'|origin: 'UPLOAD'/)
  })

  it('publishes a library photograph, which was chosen by hand', () => {
    // Different from an upload and the same answer: somebody looked at a
    // shelf of pictures of this reference and picked one.
    const source = read('src/server/services/image-service.ts')
    expect(source.slice(source.indexOf('useLibraryImage'))).toMatch(/origin: 'UPLOAD'/)
  })

  it('keeps a tray photograph off the website until somebody looks', () => {
    // A tray row's picture is a phone snap of a watch on a desk, taken to be
    // read. It becomes the watch's photograph because that is better than a
    // stock shot of the reference — but better for us, not for the shop.
    const source = read('src/server/services/import-service.ts')
    expect(bodyOf(source, 'attachOwnPhotographs')).toMatch(/origin: 'SCAN'/)
  })
})

describe('putting it right', () => {
  it('can change an image back, and says who did', () => {
    // The only honest way to tell a product shot from a scan is to look at
    // it, so the control lives where the pictures are on the screen. It is
    // a change of what the public can see, so it is audited.
    const source = read('src/server/services/image-service.ts')
    const fn = source.slice(source.indexOf('export async function setImageOrigin'))
    expect(fn.slice(0, 900)).toMatch(/recordAudit/)
    expect(fn.slice(0, 900)).toMatch(/origin/)
  })

  it('does not let a reader of the gallery change it', () => {
    const source = read('src/app/actions/watches.ts')
    const fn = source.slice(source.indexOf('export async function setImageOriginAction'))
    expect(fn.slice(0, 500)).toMatch(/requireCapability\('watch:update'\)/)
  })

  it('offers the control on the pictures it decides', () => {
    const gallery = read('src/components/inventory/ImageGallery.tsx')
    // Per picture, both ways.
    expect(gallery).toMatch(/publish\(\[image\.id\], 'SCAN'\)/)
    expect(gallery).toMatch(/publish\(\[image\.id\], 'UPLOAD'\)/)
    // And in bulk, because every row in the book predates the column and
    // one picture at a time is not a remedy.
    expect(gallery).toMatch(/Publish all/)
    // Never on the paperwork, which is not public whatever its origin — a
    // control there would imply it could be.
    expect(gallery).toMatch(/image\.kind !== 'CARD'/)
  })

  it('says plainly which pictures are not on the website', () => {
    const gallery = read('src/components/inventory/ImageGallery.tsx')
    expect(gallery).toMatch(/not on the website/i)
  })
})

/**
 * What the website leads with, and what it does when there is nothing.
 *
 * Alex, on a Shopify card showing a phone snap of a Patek Philippe in its
 * box beside its handwritten papers, priced at Dhs. 466,500: "The image
 * scan still goes as the main image instead of trade image if no gallery
 * image do not display anything as this goes on site."
 *
 * Two things. A scan must never be the cover, and a watch with no
 * published photograph shows no photograph at all — no trade shot
 * standing in, no picture of a warranty card, nothing.
 */
describe('the cover the website uses', () => {
  it('picks a published photograph, by the same rule as every public query', () => {
    const source = read('src/server/repositories/watch-repository.ts')
    const field = source.slice(source.indexOf('publicImageId: sql'))
    const body = field.slice(0, field.indexOf('`,'))
    expect(body).toMatch(/wi\.kind = 'WATCH'/)
    expect(body).toMatch(/wi\.origin = \$\{PUBLISHABLE_ORIGIN\}/)
  })

  it('is not the gallery cover, which leads with any picture of the watch', () => {
    // `primaryImageId` orders a scan ahead of nothing and is right to: a
    // stock list wants to show the watch. It is the wrong answer for the
    // website and was being used as it.
    const source = read('src/server/repositories/watch-repository.ts')
    const primary = source.slice(source.indexOf('primaryImageId: sql'))
    expect(primary.slice(0, primary.indexOf('`,'))).not.toMatch(/origin/)
  })

  it('shows the shop screen what the shop will show, with nothing standing in', () => {
    // This screen previews the website. It used to read
    // `primaryImageId ?? tradeImageId`: the first put scans on the
    // preview, and the second previewed a trade photograph, which no
    // public surface has ever sent anywhere.
    const page = read('src/app/(app)/inventory/content/page.tsx')
    expect(page).toMatch(/imageId: watch\.publicImageId,/)
    expect(page).not.toMatch(/primaryImageId \?\? watch\.tradeImageId/)
  })

  it('counts the watches that would go up with no photograph', () => {
    // Nothing is the right thing to show and an invisible thing to notice.
    const page = read('src/app/(app)/inventory/content/page.tsx')
    expect(page).toMatch(/rows\.filter\(\(row\) => !row\.imageId\)/)
    expect(page).toMatch(/no photograph/)
  })
})

describe('taking a photograph off the website', () => {
  // The call site that sends `files: []` — the only thing that withdraws a
  // picture already on the shop — is guarded in `shopify-media.test.ts`,
  // beside the rest of what a push sends.

  it('leaves the shop alone only when there is nothing to say', () => {
    // Null is "no opinion" — no public origin to fetch from, or a product
    // that is archived. Not "no photographs", which is an opinion.
    const map = read('src/lib/shopify-map.ts')
    const fn = map.slice(map.indexOf('export function mediaFilesFor'))
    const body = fn.slice(0, fn.indexOf('\n}'))
    expect(body).toMatch(/if \(!origin\) return null/)
    expect(body).toMatch(/ARCHIVED'\) return null/)
    // And no third null for an empty gallery, which would mean a scan
    // already on the shop could never be taken off it.
    expect(body).not.toMatch(/images\.length === 0/)
  })

  it('notices that a watch lost a photograph', () => {
    // A push only happens when the fingerprint moves, so withdrawing a
    // picture has to move it or nothing is ever taken off the site.
    const map = read('src/lib/shopify-map.ts')
    const fn = map.slice(map.indexOf('export function fingerprintFor'))
    expect(fn.slice(0, 900)).toMatch(/watch\.images\.map\(/)
  })
})

/**
 * Which drawer a photograph goes in.
 *
 * Alex, three times. The last one with a gold Day-Date photographed beside
 * its Rolex warranty card, sitting in the Watch section: "Image here is
 * still going to the main image and not the trade image / warranty image
 * which is really frustrating now."
 *
 * The first two answers fixed whether a scan could be published. He was
 * describing where it lands, which is a different thing and the one he
 * could see. A reading classifies what is in the picture and is not wrong
 * to call that photograph a watch; the Watch section is simply not for
 * pictures nobody chose to put there.
 */
describe('where a photograph taken to be read is filed', () => {
  it('files a photograph of the watch as a trade shot', () => {
    expect(filedKind('WATCH')).toBe('TRADE')
  })

  it('leaves paperwork where the reading put it', () => {
    // A warranty card is a warranty card, and moving it would lose the one
    // classification worth having.
    expect(filedKind('CARD')).toBe('CARD')
    expect(filedKind('DOCUMENT')).toBe('DOCUMENT')
    expect(filedKind('TRADE')).toBe('TRADE')
  })

  it('never returns the section the website leads with', () => {
    // The whole rule, stated as the thing it guarantees.
    for (const kind of IMAGE_KINDS) expect(filedKind(kind), kind).not.toBe('WATCH')
  })

  it.each([
    ['src/components/inventory/ReadFromPhotos.tsx', 'adding an item from photographs'],
    ['src/lib/purchase-reading.ts', 'buying one from photographs'],
    ['src/server/services/import-service.ts', 'booking in a tray'],
  ])('goes through the one rule: %s', (path) => {
    const source = read(path)
    expect(source).toMatch(/filedKind\(/)
    // And no hand-written 'WATCH' left behind it, which is what three
    // separate copies of this decision looked like.
    expect(source).not.toMatch(/kind: 'WATCH'/)
  })
})

describe('moving a photograph that is already filed wrong', () => {
  it('can be moved without being thrown away', () => {
    // Every scan predating the filing rule is under Watch. Delete and
    // re-upload is the only other route and it loses the picture.
    const service = read('src/server/services/image-service.ts')
    expect(service).toMatch(/export async function setImageKind/)
    const fn = bodyOf(service, 'export async function setImageKind')
    expect(fn).toMatch(/recordAudit/)
    // And the entry says which section it went to. "Moved" on its own
    // records that something happened and not what, which is the one
    // question somebody opens a history to ask.
    expect(fn).toMatch(/IMAGE_KIND_LABELS\[kind\]/)
  })

  it('cannot publish anything on its own', () => {
    // Which section a picture is in and whether the public may see it are
    // two questions. Answering both with one control is how a scan reached
    // the storefront to begin with.
    const service = read('src/server/services/image-service.ts')
    expect(bodyOf(service, 'export async function setImageKind')).not.toMatch(/origin/)
  })

  it('is behind the same gate as any other change to a watch', () => {
    const action = read('src/app/actions/watches.ts')
    const fn = action.slice(action.indexOf('export async function setImageKindAction'))
    expect(fn.slice(0, 600)).toMatch(/requireCapability\('watch:update'\)/)
    // A section that does not exist is refused rather than written.
    expect(fn.slice(0, 600)).toMatch(/IMAGE_KINDS as readonly string\[\]/)
  })

  it('offers the move on the picture somebody is looking at', () => {
    const gallery = read('src/components/inventory/ImageGallery.tsx')
    expect(gallery).toMatch(/moveTo\(\[image\.id\], event\.target\.value as ImageKind\)/)
  })
})
