import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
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
const MARGIN = 46

/*
 * The house palette, as `src/styles/globals.css` holds it.
 *
 * Taken from the tokens rather than picked to match on screen, so a
 * document and the application it came out of are the same ink. Pure
 * black is not in the palette and is not used here: the darkest thing
 * on the page is INK, #1C1B19.
 */
const INK = rgb(0.110, 0.106, 0.098)
const QUIET = rgb(0.357, 0.337, 0.306)
const MUTED = rgb(0.541, 0.522, 0.486)
const SAGE = rgb(0.165, 0.380, 0.251)
const RULE = rgb(0.890, 0.871, 0.835)
const SAND = rgb(0.937, 0.922, 0.894)

/** The photograph's box. A row is as tall as this plus its padding. */
const THUMB = 84
const ROW_HEIGHT = THUMB + 22
/** Stop drawing a page here and start another. */
const FOOT = MARGIN + 46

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

/**
 * The supplied wordmark, as a raster.
 *
 * `public/brand/wordmark.svg` is the artwork and pdf-lib cannot place an
 * SVG, so a PNG of the same file sits beside it. That is a format
 * conversion, not a redrawing — the brand README's rule is that the mark
 * is never retyped or redrawn, and rasterising the supplied paths is
 * neither.
 *
 * Read from `public/` at request time, which works because this runs on
 * the server where the repository is checked out. Null where the file is
 * absent, and the caller typesets the name instead, exactly as the
 * application does when artwork is missing.
 */
async function wordmark(pdf: PDFDocument): Promise<PDFImage | null> {
  try {
    const bytes = await readFile(join(process.cwd(), 'public', 'brand', 'wordmark.png'))
    return await pdf.embedPng(bytes)
  } catch {
    return null
  }
}

/**
 * The top of the document.
 *
 * The mark, then the title, then one line saying who the list is for and
 * when it was made. The order is deliberate: the first thing read should
 * be whose list it is, and the last thing in the block should be the one
 * fact that decides whether the prices still stand.
 */
function header(pen: Pen, document: ListingDocument, mark: PDFImage | null): void {
  if (mark) {
    // 132pt across, which is about a fifth of the page and the width the
    // same lockup takes in the application's own sidebar.
    const width = 132
    const height = (mark.height / mark.width) * width
    pen.page.drawImage(mark, { x: MARGIN, y: pen.y - height + 16, width, height })
    pen.y -= height - 6
  } else {
    draw(pen, 'ONE STREET', { size: 24, font: pen.serif })
    pen.y -= 15
    draw(pen, 'WATCHES', { size: 12, font: pen.serif })
    pen.y -= 10
  }

  /*
   * The basis, set in the house sage and in capitals, at the top right.
   *
   * Two lists of the same watches differ only in their figures, and the
   * figures are the part somebody acts on. Naming the audience where the
   * eye lands first is the one cheap guard against a trade sheet
   * reaching a retail customer.
   */
  const basis = `${LISTING_BASIS_LABELS[document.basis].toUpperCase()} LIST`
  const was = pen.y
  pen.y = was + 8
  draw(pen, basis, { size: 9, font: pen.bold, colour: SAGE, rightAt: PAGE.width - MARGIN })
  pen.y = was

  pen.y -= 34
  draw(pen, document.title, { size: 22, font: pen.serif })

  pen.y -= 16
  const made = new Date().toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric',
  })
  draw(pen, document.preparedFor ? `Prepared for ${document.preparedFor} · ${made}` : made, {
    size: 9.5, colour: QUIET,
  })

  pen.y -= 16
  // A heavier rule than the ones between rows: this one closes the block.
  pen.page.drawLine({
    start: { x: MARGIN, y: pen.y },
    end: { x: PAGE.width - MARGIN, y: pen.y },
    thickness: 1.4,
    color: INK,
  })
  pen.y -= 30
}

/**
 * The top of a page that is not the first.
 *
 * A list goes out as paper and gets separated: a second page with
 * nothing but rows on it is a sheet of watches belonging to nobody. One
 * line is enough, because the footer already carries the basis and the
 * page number.
 */
function runningHead(pen: Pen, document: ListingDocument): void {
  draw(pen, document.title, { size: 9.5, font: pen.bold, colour: QUIET })
  draw(pen, 'continued', { size: 9.5, colour: MUTED, rightAt: PAGE.width - MARGIN })
  pen.y -= 12
  rule(pen)
  pen.y -= 26
}

/**
 * The line along the bottom of every page.
 *
 * A list is read as paper, often a page at a time, and a page with no
 * number on it is a page that gets filed on its own.
 */
function footer(page: PDFPage, regular: PDFFont, label: string): void {
  const y = MARGIN - 6
  page.drawLine({
    start: { x: MARGIN, y: y + 16 },
    end: { x: PAGE.width - MARGIN, y: y + 16 },
    thickness: 0.5,
    color: RULE,
  })
  page.drawText('One Street Watches · Dubai', {
    x: MARGIN, y, size: 8, font: regular, color: MUTED,
  })
  page.drawText(label, {
    x: PAGE.width - MARGIN - regular.widthOfTextAtSize(label, 8),
    y,
    size: 8,
    font: regular,
    color: MUTED,
  })
}

/** Where each column starts, measured from the left margin. */
const COL = {
  thumb: MARGIN,
  text: MARGIN + THUMB + 20,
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

  const mark = await wordmark(pdf)
  let pages = 1

  let pen = newPage()
  header(pen, document, mark)

  let imagesSkipped = 0
  /** Decoded once each, because the same reference can repeat down a list. */
  const embedded = new Map<string, PDFImage | null>()

  for (const line of document.lines) {
    if (pen.y < FOOT + ROW_HEIGHT) {
      pen = newPage()
      pages += 1
      runningHead(pen, document)
    }

    const top = pen.y

    /*
     * The photograph in a sand-filled square.
     *
     * A watch shot on white against a white page has no edge, and half
     * the rows on a list have no picture at all — without the square
     * those rows read as a mistake rather than as a watch not yet
     * photographed.
     */
    pen.page.drawRectangle({
      x: COL.thumb,
      y: top + 12 - THUMB,
      width: THUMB,
      height: THUMB,
      color: SAND,
    })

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
        pen.page.drawImage(image, {
          x: COL.thumb + (THUMB - drawn.width) / 2,
          y: top + 12 - THUMB + (THUMB - drawn.height) / 2,
          width: drawn.width,
          height: drawn.height,
        })
      } else {
        imagesSkipped += 1
      }
    }

    const priceText = line.priceMinor === null
      ? 'On application'
      : money(line.priceMinor, document.currency)
    const priceSize = line.priceMinor === null ? 10 : 14
    const textWidth = COL.price - COL.text
      - bold.widthOfTextAtSize(priceText, priceSize) - 24

    pen.y = top
    draw(pen, fit(line.description, bold, 13.5, textWidth), { x: COL.text, size: 13.5, font: bold })
    draw(pen, priceText, {
      size: priceSize,
      font: bold,
      colour: line.priceMinor === null ? MUTED : INK,
      rightAt: COL.price,
    })

    /*
     * The specification on its own line, and the stock number below it
     * in the quietest ink on the page. Somebody reading a list is
     * choosing a watch; the stock number matters only once they have.
     */
    pen.y -= 16
    const spec = [
      line.year ? String(line.year) : null,
      line.condition,
      line.boxPapers,
    ].filter(Boolean).join('  ·  ')
    if (spec) draw(pen, fit(spec, regular, 9.5, textWidth + 60), { x: COL.text, size: 9.5, colour: QUIET })

    if (line.serial) {
      pen.y -= 13
      draw(pen, `Serial ${line.serial}`, { x: COL.text, size: 8.5, colour: MUTED })
    }

    pen.y -= 13
    draw(pen, `Stock ${line.stockNo}`, { x: COL.text, size: 8.5, colour: MUTED })

    pen.y = top + 12 - THUMB - 10
    rule(pen)
    pen.y = top - ROW_HEIGHT
  }

  const priced = document.lines.filter((line) => line.priceMinor !== null).length
  if (document.showTotal) {
    if (pen.y < FOOT + 60) {
      pen = newPage()
      pages += 1
      runningHead(pen, document)
    }
    pen.y -= 4
    pen.page.drawLine({
      start: { x: MARGIN, y: pen.y + 16 },
      end: { x: PAGE.width - MARGIN, y: pen.y + 16 },
      thickness: 1.4,
      color: INK,
    })
    /*
     * A total of nothing is noise. Where every line is quoted on
     * application the figure would read "AED 0", which is not what the
     * list says and is the one number on the page somebody might act on.
     */
    if (priced > 0) {
      draw(pen, `${priced} ${priced === 1 ? 'watch' : 'watches'}`, {
        size: 10, font: bold, colour: QUIET,
      })
      draw(pen, money(listingTotal(document.lines), document.currency), {
        size: 17, font: bold, rightAt: COL.price,
      })
    } else {
      draw(pen, `${document.lines.length} ${document.lines.length === 1 ? 'watch' : 'watches'}`, {
        size: 10, font: bold, colour: QUIET,
      })
    }

    if (priced < document.lines.length) {
      pen.y -= 14
      draw(pen, `${document.lines.length - priced} further on application, not in this total`, {
        size: 8.5, colour: MUTED,
      })
    }
  }

  /*
   * The footers last, once the page count is known.
   *
   * A list is read as paper and often a page at a time, so each one says
   * which list it belongs to and where it sits — a page with neither
   * gets filed on its own.
   */
  const basisLabel = `${LISTING_BASIS_LABELS[document.basis]} list`
  pdf.getPages().forEach((page, index) => {
    footer(page, regular, pages > 1
      ? `${basisLabel} · page ${index + 1} of ${pages}`
      : basisLabel)
  })

  if (imagesSkipped > 0) {
    logger.warn('listing photographs skipped', { count: imagesSkipped, title: document.title })
  }

  return { bytes: await pdf.save(), imagesSkipped }
}
