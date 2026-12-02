import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const card = read('src/lib/purchase-card.ts')
const route = read('src/app/api/purchases/[id]/identity/route.ts')

/*
 * The card is drawn on a canvas, which does not exist here — so what it
 * draws is proved in a real browser, by copying it and reading back what
 * a paste delivers. These guard the decisions a browser cannot show:
 * what the sheet refuses to do, and who is allowed to see the ID.
 */
describe('the purchase card', () => {
  it('comes out as a PNG, the only picture a clipboard takes', () => {
    expect(card).toContain("canvas.toBlob(resolve, 'image/png')")
  })

  it('does not let one unreadable photograph lose the whole card', () => {
    /*
     * A HEIC off somebody's phone, a document that has gone missing:
     * the card is still worth sending without it.
     */
    expect(card).toContain('async function load(url: string): Promise<HTMLImageElement | null>')
    expect(card).toContain('return null')
    expect(card).toContain("photos.filter((photo): photo is HTMLImageElement => photo !== null)")
  })

  it('says on the card when there is no identity document', () => {
    // The purchase a dealer has to fix before anybody asks for it.
    expect(card).toContain("'NO IDENTITY DOCUMENT ON FILE'")
  })

  it('caps the photographs, so a card stays a card', () => {
    expect(card).toMatch(/const PHOTO_LIMIT = \d/)
    expect(card).toContain('input.photoUrls.slice(0, PHOTO_LIMIT)')
  })

  it('measures before it sizes, because sizing a canvas wipes it', () => {
    /*
     * The height depends on how the address wraps and how tall the
     * photographs are. Setting width or height clears the bitmap, so
     * the layout has to be known before a single pixel is drawn.
     */
    expect(card.indexOf('let height = MARGIN')).toBeLessThan(card.indexOf('canvas.width = WIDTH'))
    expect(card.indexOf('canvas.height = Math.round(height)'))
      .toBeLessThan(card.indexOf("context.fillStyle = '#ffffff'"))
  })

  it('lets go of the identity document once it is drawn', () => {
    // An object URL for somebody's passport is a handle worth closing.
    expect(card).toContain('URL.revokeObjectURL(object)')
  })
})

describe('the route that serves the seller ID', () => {
  it('is behind the same door as the invoice', () => {
    /*
     * Reading it is reading what the business paid and whose document
     * it was. Same session check, same permission, same audit.
     */
    expect(route).toContain('const user = await getSessionUser()')
    expect(route).toContain("if (!user) return new Response('Unauthorised', { status: 401 })")
    expect(route).toContain("if (!can(user.role, 'cost:read')) return new Response('Forbidden', { status: 403 })")
    expect(route).toContain('await recordAudit(')
  })

  it('refuses the permission check before it reads anything', () => {
    // An audit entry for a read that should not have happened is not a
    // consolation.
    expect(route.indexOf("can(user.role, 'cost:read')"))
      .toBeLessThan(route.indexOf('purchaseForInvoice(params.id)'))
  })

  it('is never cached', () => {
    expect(route).toContain("'Cache-Control': 'private, no-store'")
  })

  it('serves the same document the invoice binds in', () => {
    // Otherwise the card and the PDF could disagree about who sold us
    // the watch.
    expect(route).toContain('eq(supplierDocuments.customerId, purchase.customerId)')
    expect(route).toContain('isNull(supplierDocuments.deletedAt)')
    expect(route).toContain('.orderBy(desc(supplierDocuments.createdAt))')
  })
})
