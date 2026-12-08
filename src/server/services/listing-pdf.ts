import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib'
import { LISTING_BASIS_LABELS, listingTotal, type ListingDocument } from '@/lib/listing'
import { logger } from '@/lib/logger'

/**
 * A list of watches, as a document somebody can send.
 *
 * Alex: "multi select watches and generate a PDF format product listing
 * based on either trade or retail with margin modification where
 * applicable."
 *
 * Drawn rather than rendered from HTML, for the reason the purchase
 * invoice is: this application cannot run a headless browser where it is
 * deployed, and a list of rows is not what a layout engine was invented
 * for.
 *
 * The basis is printed on the page, under the title. A trade list that
 * reaches a retail customer is the expensive mistake here, and a document
 * that says which it is can at least be caught by the person holding it.
 */

/** A4 in points, which is what pdf-lib measures in. */
const PAGE = { width: 595.28, height: 841.89 }
const MARGIN = 48
const INK = rgb(0, 0, 0)
const QUIET = rgb(0.42, 0.42, 0.42)
const RULE = rgb(0.86, 0.86, 0.86)

/** The photograph's box. A row is as tall as this plus its padding. */
const THUMB = 64
const ROW_HEIGHT = THUMB + 16
/** Stop drawing a page here and start another. */
const FOOT = MARGIN + 54

interface Pen {
  page: PDFPage
  regular: PDFFont
  bold: PDFFont
  serif: PDFFont
  y: number
}

function draw(pen: Pen, text: string, options: {
  x?: number
  size?: number
  font?: PDFFont
  colour?: ReturnType<typeof rgb>
  centred?: boolean
  rightAt?: number
} = {}): void {
  const { size = 10, font = pen.regular, colour = INK, centred = false } = options
  const width = font.widthOfTextAtSize(text, size)
  const x = centred
    ? (PAGE.width - width) / 2
    : options.rightAt !== undefined
      ? options.rightAt - width
      : options.x ?? MARGIN
  pen.page.drawText(text, { x, y: pen.y, size, font, color: colour })
}

function rule(pen: Pen, colour = RULE): void {
  pen.page.drawLine({
    start: { x: MARGIN, y: pen.y },
    end: { x: PAGE.width - MARGIN, y: pen.y },
    thickness: 0.75,
    color: colour,
  })
}

/**
 * Text cut to fit a width, with an ellipsis where it was cut.
 *
 * A reference that runs under the price column is worse than one that
 * stops short: the figure is the thing being read.
 */
function fit(text: string, font: PDFFont, size: number, width: number): string {
  if (font.widthOfTextAtSize(text, size) <= width) return text
  let cut = text
  while (cut.length > 1 && font.widthOfTextAtSize(`${cut}…`, size) > width) {
    cut = cut.slice(0, -1)
  }
  return `${cut}…`
}

/** The house name, set rather than embedded — see the purchase invoice. */
function header(pen: Pen, document: ListingDocument): void {
  draw(pen, 'ONE STREET', { size: 30, font: pen.serif, centred: true })
  pen.y -= 20
  draw(pen, 'WATCHES', { size: 15, font: pen.serif, centred: true })
  pen.y -= 34

  draw(pen, document.title, { size: 17, font: pen.bold })
  pen.y -= 16

  /*
   * The basis, said out loud on the document.
   *
   * Two lists of the same watches differ only in their figures, and the
   * figures are the part somebody acts on. Naming the audience on the
   * page is the one cheap guard against a trade sheet reaching a retail
   * customer.
   */
  const basis = `${LISTING_BASIS_LABELS[document.basis]} list`
  draw(pen, document.preparedFor ? `${basis} · prepared for ${document.preparedFor}` : basis, {
    size: 10, colour: QUIET,
  })
  draw(pen, new Date().toLocaleDateString('en-GB'), { size: 10, colour: QUIET, rightAt: PAGE.width - MARGIN })
  pen.y -= 18
  rule(pen)
  // Down to the baseline of the first row's reference.
  pen.y -= 28
}

/** Where each column starts, measured from the left margin. */
const COL = {
  thumb: MARGIN,
  text: MARGIN + THUMB + 14,
  price: PAGE.width - MARGIN,
}

function money(minor: number, currency: string): string {
  return `${currency} ${(minor / 100).toLocaleString('en-GB', {
    minimumFractionDigits: 0, maximumFractionDigits: 2,
  })}`
}

export interface ListingPdf {
  bytes: Uint8Array
  /** How many photographs could not be placed, for the log rather than the page. */
  imagesSkipped: number
}

/**
 * Build the document.
 *
 * Photographs are embedded where they decode and skipped where they do
 * not — a HEIC somebody's phone produced, a file that has gone missing.
 * A list of twenty watches with nineteen pictures is still the list; a
 * list that refuses to generate because of one is not.
 */
export async function buildListingPdf(
  document: ListingDocument,
  images: Map<string, { mimeType: string; bytes: Uint8Array }>,
): Promise<ListingPdf> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(document.title)
  pdf.setProducer('One Street Watches')

  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const serif = await pdf.embedFont(StandardFonts.TimesRoman)

  const newPage = (): Pen => ({
    page: pdf.addPage([PAGE.width, PAGE.height]),
    regular,
    bold,
    serif,
    y: PAGE.height - MARGIN - 24,
  })

  let pen = newPage()
  header(pen, document)

  let imagesSkipped = 0
  /** Decoded once each, because the same reference can repeat down a list. */
  const embedded = new Map<string, PDFImage | null>()

  for (const line of document.lines) {
    if (pen.y < FOOT + ROW_HEIGHT) {
      pen = newPage()
      pen.y -= 10
    }

    /*
     * The row's own baseline, and everything placed against it.
     *
     * This read `pen.y + THUMB - 10` and advanced the page by 26 points
     * a row instead of 80, so six watches printed on top of each other
     * with only the last one's stock number legible. Caught by rendering
     * the PDF and looking at it, which nothing in the test suite does.
     */
    const top = pen.y

    if (line.imageId && images.has(line.imageId)) {
      if (!embedded.has(line.imageId)) {
        const picture = images.get(line.imageId)!
        try {
          embedded.set(line.imageId, picture.mimeType === 'image/png'
            ? await pdf.embedPng(picture.bytes)
            : await pdf.embedJpg(picture.bytes))
        } catch {
          embedded.set(line.imageId, null)
        }
      }
      const image = embedded.get(line.imageId) ?? null
      if (image) {
        // Contained, not stretched: a watch squashed into a square is a
        // worse advertisement than no picture at all.
        const scale = Math.min(THUMB / image.width, THUMB / image.height)
        const drawn = { width: image.width * scale, height: image.height * scale }
        // Centred in a square whose top sits level with the cap of the
        // reference beside it.
        pen.page.drawImage(image, {
          x: COL.thumb + (THUMB - drawn.width) / 2,
          y: top + 10 - THUMB + (THUMB - drawn.height) / 2,
          width: drawn.width,
          height: drawn.height,
        })
      } else {
        imagesSkipped += 1
      }
    }

    const textWidth = COL.price - COL.text - 110
    pen.y = top
    draw(pen, fit(line.description, bold, 12, textWidth), { x: COL.text, size: 12, font: bold })
    draw(pen, line.priceMinor === null ? 'On application' : money(line.priceMinor, document.currency), {
      size: 12, font: bold, rightAt: COL.price,
    })

    pen.y -= 14
    const spec = [
      line.year ? String(line.year) : null,
      line.serial ? `Serial ${line.serial}` : null,
      line.condition,
      line.boxPapers,
    ].filter(Boolean).join(' · ')
    if (spec) draw(pen, fit(spec, regular, 9, textWidth + 90), { x: COL.text, size: 9, colour: QUIET })

    pen.y -= 12
    draw(pen, `Stock ${line.stockNo}`, { x: COL.text, size: 8, colour: QUIET })

    pen.y = top + 10 - THUMB - 8
    rule(pen)
    pen.y = top - ROW_HEIGHT
  }

  const priced = document.lines.filter((line) => line.priceMinor !== null).length
  if (document.showTotal) {
    pen.y -= 6
    /*
     * A total of nothing is noise. Where every line is quoted on
     * application the figure would read "AED 0", which is not what the
     * list says and is the one number on the page somebody might act on.
     */
    if (priced > 0) {
      draw(pen, `${priced} ${priced === 1 ? 'watch' : 'watches'}`, { size: 11, font: bold })
      draw(pen, money(listingTotal(document.lines), document.currency), {
        size: 13, font: bold, rightAt: COL.price,
      })
    } else {
      draw(pen, `${document.lines.length} ${document.lines.length === 1 ? 'watch' : 'watches'}`, {
        size: 11, font: bold,
      })
    }
    /*
     * Said where it is true. A total that silently leaves three watches
     * out is a total somebody quotes back at you.
     */
    if (priced < document.lines.length) {
      pen.y -= 13
      draw(pen, `${document.lines.length - priced} further on application, not in this total`, {
        size: 9, colour: QUIET,
      })
    }
  }

  if (imagesSkipped > 0) {
    logger.warn('listing photographs skipped', { count: imagesSkipped, title: document.title })
  }

  return { bytes: await pdf.save(), imagesSkipped }
}
